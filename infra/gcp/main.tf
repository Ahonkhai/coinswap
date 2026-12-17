# coinswap on Google Cloud: a public edge that holds NO keys, and a private
# signer that holds the keys, with no public address and no incoming
# connections. Secrets live in Secret Manager, and each server may read only its
# own. No SSH keys: you get a terminal through the console's SSH button (IAP + OS
# Login). GitHub can build images but cannot deploy.
#
# Run in Cloud Shell:  terraform init && terraform apply -var project=YOUR_PROJECT_ID

terraform {
  required_version = ">= 1.5"
  required_providers {
    google = { source = "hashicorp/google", version = ">= 6.0, < 8.0" }
  }
}

variable "project" {
  type        = string
  description = "Your Google Cloud project id."
}
variable "region" {
  type    = string
  default = "us-central1"
}
variable "zone" {
  type    = string
  default = "us-central1-a"
}
variable "name" {
  type        = string
  default     = "coinswap"
  description = "Prefix for every resource and secret (coinswap-signer-..., coinswap-edge-...)."
  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,18}$", var.name))
    error_message = "Lower-case letters, digits and hyphens, up to 19 characters."
  }
}
variable "network" {
  type    = string
  default = "testnet"
  validation {
    condition     = contains(["testnet", "mainnet"], var.network)
    error_message = "testnet or mainnet."
  }
}
variable "api_domain" {
  type        = string
  default     = ""
  description = "e.g. api.coinswap.co (DNS A record → edge_ip). Empty while testing: <ip>.sslip.io is used. Required on mainnet."
}
variable "cors_origins" {
  type    = string
  default = "https://ahonkhai.github.io"
}
variable "github_repository" {
  type    = string
  default = "Ahonkhai/coinswap"
}
variable "edge_machine_type" {
  type    = string
  default = "e2-small"
}
variable "signer_machine_type" {
  type    = string
  default = "e2-medium"
}
variable "monero_daemon_port" {
  type        = number
  default     = 0
  description = "Port of your Monero node, if you use Monero (18081 mainnet, 38081 stagenet). 0 = none."
}

provider "google" {
  project = var.project
  region  = var.region
  zone    = var.zone
}

data "google_project" "this" {}

locals {
  edge_ip_internal = "10.20.1.10"
  registry         = "${var.region}-docker.pkg.dev/${var.project}/${google_artifact_registry_repository.images.repository_id}"
  domain           = var.api_domain != "" ? var.api_domain : "${replace(google_compute_address.edge.address, ".", "-")}.sslip.io"
  secret_prefix    = "projects/${data.google_project.this.number}/secrets/${var.name}"
}

check "mainnet_needs_domain" {
  assert {
    condition     = var.network == "testnet" || var.api_domain != ""
    error_message = "On mainnet, set api_domain to a domain you own (e.g. api.coinswap.co)."
  }
}

resource "google_project_service" "apis" {
  for_each = toset([
    "compute.googleapis.com", "secretmanager.googleapis.com", "artifactregistry.googleapis.com", "iam.googleapis.com",
    "iamcredentials.googleapis.com", "sts.googleapis.com", "logging.googleapis.com", "iap.googleapis.com", "oslogin.googleapis.com",
  ])
  service            = each.value
  disable_on_destroy = false
}

# ---------------------------------------------------------------- identities
resource "google_service_account" "edge" {
  account_id   = "${var.name}-edge"
  display_name = "coinswap edge (public, no keys)"
  depends_on   = [google_project_service.apis]
}
resource "google_service_account" "signer" {
  account_id   = "${var.name}-signer"
  display_name = "coinswap signer (keys, no inbound)"
  depends_on   = [google_project_service.apis]
}
resource "google_service_account" "builder" {
  account_id   = "${var.name}-image-builder"
  display_name = "GitHub Actions: may push server images, nothing else"
  depends_on   = [google_project_service.apis]
}

# Each server may read only its own secrets plus the shared ones. The edge can never read the seed phrase.
resource "google_project_iam_member" "edge_secrets" {
  project = var.project
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:${google_service_account.edge.email}"
  condition {
    title      = "edge-and-shared-secrets-only"
    expression = "resource.name.startsWith(\"${local.secret_prefix}-edge-\") || resource.name.startsWith(\"${local.secret_prefix}-shared-\")"
  }
}
resource "google_project_iam_member" "signer_secrets" {
  project = var.project
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:${google_service_account.signer.email}"
  condition {
    title      = "signer-and-shared-secrets-only"
    expression = "resource.name.startsWith(\"${local.secret_prefix}-signer-\") || resource.name.startsWith(\"${local.secret_prefix}-shared-\")"
  }
}
# Listing secret NAMES (never values), so a server finds its settings.
resource "google_project_iam_member" "list_secrets" {
  for_each = { edge = google_service_account.edge.email, signer = google_service_account.signer.email }
  project  = var.project
  role     = "roles/secretmanager.viewer"
  member   = "serviceAccount:${each.value}"
}
resource "google_project_iam_member" "logs" {
  for_each = { edge = google_service_account.edge.email, signer = google_service_account.signer.email }
  project  = var.project
  role     = "roles/logging.logWriter"
  member   = "serviceAccount:${each.value}"
}

# Non-secret settings, kept with the rest so everything is changed in one place.
resource "google_secret_manager_secret" "setting" {
  for_each  = { "shared-NETWORK" = var.network, "edge-CORS_ORIGINS" = var.cors_origins, "edge-API_DOMAIN" = local.domain }
  secret_id = "${var.name}-${each.key}"
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}
resource "google_secret_manager_secret_version" "setting" {
  for_each    = google_secret_manager_secret.setting
  secret      = each.value.id
  secret_data = { "shared-NETWORK" = var.network, "edge-CORS_ORIGINS" = var.cors_origins, "edge-API_DOMAIN" = local.domain }[each.key]
}

# ---------------------------------------------------------------- images
resource "google_artifact_registry_repository" "images" {
  repository_id = var.name
  location      = var.region
  format        = "DOCKER"
  docker_config {
    immutable_tags = true # a published version can never be swapped for another image
  }
  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 60
    }
  }
  depends_on = [google_project_service.apis]
}
resource "google_artifact_registry_repository_iam_member" "readers" {
  for_each   = { edge = google_service_account.edge.email, signer = google_service_account.signer.email }
  repository = google_artifact_registry_repository.images.name
  location   = var.region
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${each.value}"
}
resource "google_artifact_registry_repository_iam_member" "builder" {
  repository = google_artifact_registry_repository.images.name
  location   = var.region
  role       = "roles/artifactregistry.writer"
  member     = "serviceAccount:${google_service_account.builder.email}"
}

# GitHub Actions on the main branch of your repository may act as the image builder. No stored keys.
resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "${var.name}-github"
  display_name              = "GitHub Actions"
  depends_on                = [google_project_service.apis]
}
resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github"
  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.ref"        = "assertion.ref"
  }
  attribute_condition = "assertion.repository == '${var.github_repository}' && assertion.ref == 'refs/heads/main'"
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}
resource "google_service_account_iam_member" "builder_from_github" {
  service_account_id = google_service_account.builder.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principalSet://iam.googleapis.com/${google_iam_workload_identity_pool.github.name}/attribute.repository/${var.github_repository}"
}

# ---------------------------------------------------------------- network
resource "google_compute_network" "vpc" {
  name                    = var.name
  auto_create_subnetworks = false
  depends_on              = [google_project_service.apis]
}
resource "google_compute_subnetwork" "edge" {
  name                     = "${var.name}-edge"
  network                  = google_compute_network.vpc.id
  ip_cidr_range            = "10.20.1.0/24"
  private_ip_google_access = true
  log_config {
    aggregation_interval = "INTERVAL_5_MIN"
  }
}
resource "google_compute_subnetwork" "signer" {
  name                     = "${var.name}-signer"
  network                  = google_compute_network.vpc.id
  ip_cidr_range            = "10.20.2.0/24"
  private_ip_google_access = true
  log_config {
    aggregation_interval = "INTERVAL_5_MIN"
  }
}
# The signer has no public address: it reaches the internet outbound only, through NAT.
resource "google_compute_router" "router" {
  depends_on = [google_project_service.apis]
  name       = var.name
  network    = google_compute_network.vpc.id
}
resource "google_compute_router_nat" "signer" {
  name                               = "${var.name}-signer"
  router                             = google_compute_router.router.name
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "LIST_OF_SUBNETWORKS"
  subnetwork {
    name                    = google_compute_subnetwork.signer.id
    source_ip_ranges_to_nat = ["ALL_IP_RANGES"]
  }
}
resource "google_compute_address" "edge" {
  name       = "${var.name}-edge"
  depends_on = [google_project_service.apis]
}

# Firewalls. Everything not allowed here is refused (inbound by default; the signer's outbound too).
resource "google_compute_firewall" "edge_https" {
  name                    = "${var.name}-edge-https"
  network                 = google_compute_network.vpc.id
  direction               = "INGRESS"
  source_ranges           = ["0.0.0.0/0"]
  target_service_accounts = [google_service_account.edge.email]
  allow {
    protocol = "tcp"
    ports    = ["80", "443"]
  }
  log_config {
    metadata = "EXCLUDE_ALL_METADATA"
  }
}
resource "google_compute_firewall" "signer_to_edge" {
  name                    = "${var.name}-signer-to-edge"
  network                 = google_compute_network.vpc.id
  direction               = "INGRESS"
  source_service_accounts = [google_service_account.signer.email]
  target_service_accounts = [google_service_account.edge.email]
  allow {
    protocol = "tcp"
    ports    = ["8790"]
  }
}
# The console's SSH button (Identity-Aware Proxy). Logging in also needs your Google account (OS Login).
resource "google_compute_firewall" "iap_ssh" {
  name                    = "${var.name}-iap-ssh"
  network                 = google_compute_network.vpc.id
  direction               = "INGRESS"
  source_ranges           = ["35.235.240.0/20"]
  target_service_accounts = [google_service_account.edge.email, google_service_account.signer.email]
  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}
resource "google_compute_firewall" "signer_egress_deny" {
  name                    = "${var.name}-signer-egress-deny"
  network                 = google_compute_network.vpc.id
  direction               = "EGRESS"
  priority                = 65000
  destination_ranges      = ["0.0.0.0/0"]
  target_service_accounts = [google_service_account.signer.email]
  deny {
    protocol = "all"
  }
}
resource "google_compute_firewall" "signer_egress_web" {
  name                    = "${var.name}-signer-egress-web"
  network                 = google_compute_network.vpc.id
  direction               = "EGRESS"
  priority                = 1000
  destination_ranges      = ["0.0.0.0/0"]
  target_service_accounts = [google_service_account.signer.email]
  allow {
    protocol = "tcp"
    ports    = concat(["443", "80"], var.monero_daemon_port > 0 ? [tostring(var.monero_daemon_port)] : [])
  }
}
resource "google_compute_firewall" "signer_egress_edge" {
  name                    = "${var.name}-signer-egress-edge"
  network                 = google_compute_network.vpc.id
  direction               = "EGRESS"
  priority                = 1000
  destination_ranges      = ["${local.edge_ip_internal}/32"]
  target_service_accounts = [google_service_account.signer.email]
  allow {
    protocol = "tcp"
    ports    = ["8790"]
  }
}

# ---------------------------------------------------------------- disks and snapshots
resource "google_compute_resource_policy" "daily" {
  name   = "${var.name}-daily-snapshots"
  region = var.region
  snapshot_schedule_policy {
    schedule {
      daily_schedule {
        days_in_cycle = 1
        start_time    = "03:00"
      }
    }
    retention_policy {
      max_retention_days    = 14
      on_source_disk_delete = "KEEP_AUTO_SNAPSHOTS"
    }
  }
  depends_on = [google_project_service.apis]
}
resource "google_compute_disk" "edge_data" {
  depends_on = [google_project_service.apis]
  name       = "${var.name}-edge-data"
  type       = "pd-balanced"
  size       = 10
  lifecycle {
    prevent_destroy = true
  }
}
resource "google_compute_disk" "signer_data" {
  depends_on = [google_project_service.apis]
  name       = "${var.name}-signer-data"
  type       = "pd-balanced"
  size       = 20
  lifecycle {
    prevent_destroy = true
  }
}

resource "google_compute_disk_resource_policy_attachment" "daily" {
  for_each = { edge = google_compute_disk.edge_data.name, signer = google_compute_disk.signer_data.name }
  name     = google_compute_resource_policy.daily.name
  disk     = each.value
}

# ---------------------------------------------------------------- the servers
locals {
  common_setup = <<-EOT
    #!/bin/bash
    # Runs at every boot. Idempotent.
    set -euo pipefail
    exec > >(tee -a /var/log/coinswap-setup.log) 2>&1
    export DEBIAN_FRONTEND=noninteractive
    if ! command -v docker >/dev/null; then
      apt-get update
      apt-get install -y docker.io unattended-upgrades
      systemctl enable --now unattended-upgrades
    fi
    systemctl enable --now docker
    gcloud auth configure-docker ${var.region}-docker.pkg.dev --quiet

    # Data disk (kept, snapshotted daily): /var/lib/coinswap
    DEV=/dev/disk/by-id/google-data
    for _ in $(seq 1 60); do [ -e $DEV ] && break; sleep 5; done
    blkid $DEV || mkfs.ext4 -F $DEV
    mkdir -p /var/lib/coinswap
    # Mounted early at every boot, before the app services start (they also wait for it).
    grep -q "^$DEV " /etc/fstab || echo "$DEV /var/lib/coinswap ext4 discard,defaults,nofail 0 2" >> /etc/fstab
    mountpoint -q /var/lib/coinswap || mount /var/lib/coinswap
    mkdir -p /etc/coinswap /var/lib/coinswap/data
    chown 1000:1000 /var/lib/coinswap/data

    cat > /etc/coinswap/env <<EOF
    NAME=${var.name}
    PROJECT=${var.project}
    IMAGE_REPO=${local.registry}/server
    XMR_REPO=${local.registry}/monero-wallet-rpc
    EDGE_IP=${local.edge_ip_internal}
    EOF

    # Containers on the "web" and "xmr" networks (Caddy, monero-wallet-rpc) cannot reach the
    # metadata API (HTTP), so they can never borrow the machine's identity to read secrets.
    # DNS, which Google also serves from that address, keeps working.
    cat > /usr/local/bin/coinswap-firewall <<'EOF'
    #!/bin/bash
    for net in 172.31.250.0/24 172.31.251.0/24; do
      iptables -C DOCKER-USER -s $net -d 169.254.169.254/32 -p tcp --dport 80 -j DROP 2>/dev/null || iptables -I DOCKER-USER -s $net -d 169.254.169.254/32 -p tcp --dport 80 -j DROP
    done
    EOF
    cat > /etc/systemd/system/coinswap-firewall.service <<'EOF'
    [Unit]
    After=docker.service
    Requires=docker.service
    [Service]
    Type=oneshot
    RemainAfterExit=yes
    ExecStart=/usr/local/bin/coinswap-firewall
    [Install]
    WantedBy=multi-user.target
    EOF
  EOT

  unit = <<-EOT
    [Unit]
    Description=coinswap SVC
    After=docker.service coinswap-firewall.service network-online.target
    Requires=docker.service coinswap-firewall.service
    Wants=network-online.target
    RequiresMountsFor=/var/lib/coinswap
    [Service]
    ExecStart=/usr/local/bin/coinswap-run-SVC
    ExecStop=/usr/bin/docker stop -t 30 CONTAINER
    Restart=always
    RestartSec=10
    TimeoutStopSec=60
    [Install]
    WantedBy=multi-user.target
  EOT

  edge_setup = <<-EOT
    ${local.common_setup}
    cat > /usr/local/bin/coinswap-run-edge <<'EOF'
    #!/bin/bash
    set -euo pipefail
    . /etc/coinswap/env
    docker network inspect web >/dev/null 2>&1 || docker network create --subnet 172.31.251.0/24 web
    docker rm -f coinswap-edge >/dev/null 2>&1 || true
    (sleep 5; docker network connect --alias edge web coinswap-edge 2>/dev/null || true) &
    exec docker run --rm --name coinswap-edge --log-driver gcplogs \
      --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 --memory 1g \
      -e ROLE=edge -e GCP_SECRET_PREFIXES=$NAME-shared-,$NAME-edge- -e GCP_PROJECT=$PROJECT \
      -e DB_PATH=/app/data/edge.sqlite -e PORT=8787 -e INTERNAL_PORT=8790 \
      -p $EDGE_IP:8790:8790 -v /var/lib/coinswap/data:/app/data \
      "$IMAGE_REPO:$(cat /etc/coinswap/tag)"
    EOF

    cat > /usr/local/bin/coinswap-run-caddy <<'EOF'
    #!/bin/bash
    set -euo pipefail
    . /etc/coinswap/env
    # The API domain is the secret <name>-edge-API_DOMAIN, read at every start.
    DOMAIN=$(gcloud secrets versions access latest --secret=$NAME-edge-API_DOMAIN --project=$PROJECT | tr -d '\r\n')
    [[ "$DOMAIN" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$ ]] || { echo "API_DOMAIN is not a domain name"; exit 1; }
    mkdir -p /var/lib/coinswap/caddy
    cat > /etc/coinswap/Caddyfile <<CADDY
    $DOMAIN {
      encode gzip
      header {
        Strict-Transport-Security "max-age=31536000"
        X-Content-Type-Options nosniff
        Referrer-Policy no-referrer
        -Server
      }
      respond /internal/* 404
      reverse_proxy edge:8787
    }
    CADDY
    docker network inspect web >/dev/null 2>&1 || docker network create --subnet 172.31.251.0/24 web
    docker rm -f coinswap-caddy >/dev/null 2>&1 || true
    exec docker run --rm --name coinswap-caddy --network web -p 80:80 -p 443:443 --log-driver gcplogs \
      --cap-drop ALL --cap-add NET_BIND_SERVICE --security-opt no-new-privileges --memory 256m \
      -v /etc/coinswap/Caddyfile:/etc/caddy/Caddyfile:ro -v /var/lib/coinswap/caddy:/data \
      caddy:2
    EOF

    cat > /usr/local/bin/coinswap-deploy <<'EOF'
    #!/bin/bash
    # sudo coinswap-deploy <full commit id>: run that version (built by GitHub Actions).
    set -euo pipefail
    . /etc/coinswap/env
    TAG=$1
    [[ "$TAG" =~ ^[0-9a-f]{40}$ ]] || { echo "Give the full 40-character commit id"; exit 1; }
    docker pull "$IMAGE_REPO:$TAG"
    docker pull caddy:2
    echo "$TAG" > /var/lib/coinswap/tag
    systemctl enable coinswap-edge coinswap-caddy
    systemctl restart coinswap-edge
    systemctl restart coinswap-caddy
    docker image prune -af --filter until=720h >/dev/null 2>&1 || true
    echo "Edge now runs $TAG"
    EOF

    ln -sf /var/lib/coinswap/tag /etc/coinswap/tag
    echo '${replace(replace(local.unit, "SVC", "edge"), "CONTAINER", "coinswap-edge")}' > /etc/systemd/system/coinswap-edge.service
    echo '${replace(replace(local.unit, "SVC", "caddy"), "CONTAINER", "coinswap-caddy")}' > /etc/systemd/system/coinswap-caddy.service
    chmod 755 /usr/local/bin/coinswap-*
    systemctl daemon-reload
    systemctl enable --now coinswap-firewall
    [ -s /var/lib/coinswap/tag ] && systemctl restart coinswap-edge coinswap-caddy || echo "Edge ready. Deploy a version: sudo coinswap-deploy <commit id>"
  EOT

  signer_setup = <<-EOT
    ${local.common_setup}
    mkdir -p /var/lib/coinswap/monero
    chown 1000:1000 /var/lib/coinswap/monero
    cat > /usr/local/bin/coinswap-run-signer <<'EOF'
    #!/bin/bash
    set -euo pipefail
    . /etc/coinswap/env
    docker network inspect xmr >/dev/null 2>&1 || docker network create --subnet 172.31.250.0/24 xmr
    docker rm -f coinswap-signer >/dev/null 2>&1 || true
    (sleep 5; docker network connect xmr coinswap-signer 2>/dev/null || true) &
    exec docker run --rm --name coinswap-signer --log-driver gcplogs \
      --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --pids-limit 512 --memory 2g \
      -e ROLE=signer -e GCP_SECRET_PREFIXES=$NAME-shared-,$NAME-signer- -e GCP_PROJECT=$PROJECT \
      -e DB_PATH=/app/data/coinswap.sqlite -e EDGE_INTERNAL_URL=http://$EDGE_IP:8790 \
      -v /var/lib/coinswap/data:/app/data \
      "$IMAGE_REPO:$(cat /etc/coinswap/tag)"
    EOF

    cat > /usr/local/bin/coinswap-run-monero <<'EOF'
    #!/bin/bash
    set -euo pipefail
    . /etc/coinswap/env
    NETWORK=$(gcloud secrets versions access latest --secret=$NAME-shared-NETWORK --project=$PROJECT | tr -d '\r\n')
    DAEMON=$(gcloud secrets versions access latest --secret=$NAME-signer-MONERO_DAEMON_ADDRESS --project=$PROJECT | tr -d '\r\n')
    docker network inspect xmr >/dev/null 2>&1 || docker network create --subnet 172.31.250.0/24 xmr
    docker rm -f monero-wallet-rpc >/dev/null 2>&1 || true
    exec docker run --rm --name monero-wallet-rpc --network xmr --log-driver gcplogs \
      --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 --memory 1500m \
      -e NETWORK=$NETWORK -e MONERO_DAEMON_ADDRESS=$DAEMON -v /var/lib/coinswap/monero:/wallets \
      "$XMR_REPO:$(cat /var/lib/coinswap/monero-tag)"
    EOF

    cat > /usr/local/bin/coinswap-deploy <<'EOF'
    #!/bin/bash
    # sudo coinswap-deploy <full commit id> [monero image tag]
    set -euo pipefail
    . /etc/coinswap/env
    TAG=$1
    XMR=""
    [ $# -ge 2 ] && XMR=$2
    [[ "$TAG" =~ ^[0-9a-f]{40}$ ]] || { echo "Give the full 40-character commit id"; exit 1; }
    docker pull "$IMAGE_REPO:$TAG"
    echo "$TAG" > /var/lib/coinswap/tag
    if [ -n "$XMR" ]; then
      [[ "$XMR" =~ ^[0-9A-Za-z._-]{1,80}$ ]] || { echo "Bad Monero image tag"; exit 1; }
      docker pull "$XMR_REPO:$XMR"
      echo "$XMR" > /var/lib/coinswap/monero-tag
      systemctl enable coinswap-monero
      systemctl restart coinswap-monero
    fi
    systemctl enable coinswap-signer
    systemctl restart coinswap-signer
    docker image prune -af --filter until=720h >/dev/null 2>&1 || true
    echo "Signer now runs $TAG"
    EOF

    # Operator helpers (open the console's SSH button on this machine first).
    cat > /usr/local/bin/coinswap-admin <<'EOF'
    #!/bin/bash
    exec docker exec coinswap-signer node dist/tools/admin.js "$@"
    EOF
    cat > /usr/local/bin/coinswap-new-wallet <<'EOF'
    #!/bin/bash
    # Makes a NEW seed phrase inside a container with no network at all. Write the words on
    # paper; never paste them anywhere except the Secret Manager form.
    set -euo pipefail
    . /etc/coinswap/env
    [ -s /var/lib/coinswap/tag ] || { echo "Deploy a version first"; exit 1; }
    NETWORK=$(gcloud secrets versions access latest --secret=$NAME-shared-NETWORK --project=$PROJECT | tr -d '\r\n')
    ARG=""
    [ "$NETWORK" = mainnet ] && ARG=--mainnet
    exec docker run --rm --network none --read-only --cap-drop ALL "$IMAGE_REPO:$(cat /var/lib/coinswap/tag)" node dist/tools/new-wallet.js $ARG
    EOF

    ln -sf /var/lib/coinswap/tag /etc/coinswap/tag
    echo '${replace(replace(local.unit, "SVC", "signer"), "CONTAINER", "coinswap-signer")}' > /etc/systemd/system/coinswap-signer.service
    echo '${replace(replace(local.unit, "SVC", "monero"), "CONTAINER", "monero-wallet-rpc")}' > /etc/systemd/system/coinswap-monero.service
    chmod 755 /usr/local/bin/coinswap-*
    systemctl daemon-reload
    systemctl enable --now coinswap-firewall
    if [ -s /var/lib/coinswap/tag ]; then systemctl restart coinswap-signer; else echo "Signer ready. Deploy a version: sudo coinswap-deploy <commit id>"; fi
    if [ -s /var/lib/coinswap/monero-tag ]; then systemctl restart coinswap-monero; fi
  EOT
}

resource "google_compute_instance" "edge" {
  name         = "${var.name}-edge"
  machine_type = var.edge_machine_type
  tags         = ["coinswap-edge"]
  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 20
      type  = "pd-balanced"
    }
  }
  attached_disk {
    source      = google_compute_disk.edge_data.id
    device_name = "data"
  }
  network_interface {
    subnetwork = google_compute_subnetwork.edge.id
    network_ip = local.edge_ip_internal
    access_config {
      nat_ip = google_compute_address.edge.address
    }
  }
  service_account {
    email  = google_service_account.edge.email
    scopes = ["cloud-platform"] # what it may do is decided by its roles above
  }
  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }
  metadata = {
    enable-oslogin         = "TRUE"
    block-project-ssh-keys = "TRUE"
    startup-script         = local.edge_setup
  }
  scheduling {
    automatic_restart   = true
    on_host_maintenance = "MIGRATE"
  }
  depends_on = [google_artifact_registry_repository_iam_member.readers, google_project_iam_member.edge_secrets]
}

resource "google_compute_instance" "signer" {
  name                = "${var.name}-signer"
  machine_type        = var.signer_machine_type
  tags                = ["coinswap-signer"]
  deletion_protection = true
  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 20
      type  = "pd-balanced"
    }
  }
  attached_disk {
    source      = google_compute_disk.signer_data.id
    device_name = "data"
  }
  network_interface {
    subnetwork = google_compute_subnetwork.signer.id
    # no access_config: no public address at all
  }
  service_account {
    email  = google_service_account.signer.email
    scopes = ["cloud-platform"]
  }
  shielded_instance_config {
    enable_secure_boot          = true
    enable_vtpm                 = true
    enable_integrity_monitoring = true
  }
  metadata = {
    enable-oslogin         = "TRUE"
    block-project-ssh-keys = "TRUE"
    startup-script         = local.signer_setup
  }
  scheduling {
    automatic_restart   = true
    on_host_maintenance = "MIGRATE"
  }
  depends_on = [google_compute_router_nat.signer, google_artifact_registry_repository_iam_member.readers, google_project_iam_member.signer_secrets, google_compute_instance.edge]
}

# ---------------------------------------------------------------- what you need next
output "api_url" {
  description = "Set the GitHub variable API_URL to this."
  value       = "https://${local.domain}"
}
output "edge_ip" {
  description = "Point your API domain's DNS A record here."
  value       = google_compute_address.edge.address
}
output "github_variables" {
  description = "Create these GitHub repository variables (Settings → Secrets and variables → Actions → Variables)."
  value = {
    GCP_WORKLOAD_IDENTITY_PROVIDER = google_iam_workload_identity_pool_provider.github.name
    GCP_IMAGE_BUILDER              = google_service_account.builder.email
    GCP_REGISTRY                   = local.registry
  }
}
