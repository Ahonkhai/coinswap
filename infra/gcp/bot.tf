# The Telegram bot (telegram-bot/): its own private machine, apart from the exchange.
#
# It holds its OWN wallet vault (a separate seed), never the exchange's. Its identity can
# read only the <name>-bot-* secrets: never the exchange's seed or settings. No public
# address and no open ports; it only connects out (Telegram, blockchains, price feeds),
# through Cloud NAT, on the few ports it needs.

variable "bot_machine_type" {
  type    = string
  default = "e2-small"
}

resource "google_service_account" "bot" {
  account_id   = "${var.name}-bot"
  display_name = "coinswap Telegram bot (own vault, separate from the exchange)"
  depends_on   = [google_project_service.apis]
}
resource "google_project_iam_member" "bot_secrets" {
  project = var.project
  role    = "roles/secretmanager.secretAccessor"
  member  = "serviceAccount:${google_service_account.bot.email}"
  condition {
    title      = "bot-secrets-only"
    expression = "resource.name.startsWith(\"${local.secret_prefix}-bot-\")"
  }
}
resource "google_project_iam_member" "bot_logs" {
  project = var.project
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.bot.email}"
}
resource "google_artifact_registry_repository_iam_member" "bot_reader" {
  repository = google_artifact_registry_repository.images.name
  location   = var.region
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.bot.email}"
}

resource "google_compute_subnetwork" "bot" {
  name                     = "${var.name}-bot"
  network                  = google_compute_network.vpc.id
  ip_cidr_range            = "10.20.3.0/24"
  private_ip_google_access = true
  log_config {
    aggregation_interval = "INTERVAL_5_MIN"
  }
}
resource "google_compute_router_nat" "bot" {
  name                               = "${var.name}-bot"
  router                             = google_compute_router.router.name
  nat_ip_allocate_option             = "AUTO_ONLY"
  source_subnetwork_ip_ranges_to_nat = "LIST_OF_SUBNETWORKS"
  subnetwork {
    name                    = google_compute_subnetwork.bot.id
    source_ip_ranges_to_nat = ["ALL_IP_RANGES"]
  }
}

# In: SSH through the console's SSH button only. Out: web ports plus the XRP and Monero node ports.
resource "google_compute_firewall" "bot_iap_ssh" {
  name                    = "${var.name}-bot-iap-ssh"
  network                 = google_compute_network.vpc.id
  direction               = "INGRESS"
  source_ranges           = ["35.235.240.0/20"]
  target_service_accounts = [google_service_account.bot.email]
  allow {
    protocol = "tcp"
    ports    = ["22"]
  }
}
resource "google_compute_firewall" "bot_egress_deny" {
  name                    = "${var.name}-bot-egress-deny"
  network                 = google_compute_network.vpc.id
  direction               = "EGRESS"
  priority                = 65000
  destination_ranges      = ["0.0.0.0/0"]
  target_service_accounts = [google_service_account.bot.email]
  deny {
    protocol = "all"
  }
}
resource "google_compute_firewall" "bot_egress_allowed" {
  name                    = "${var.name}-bot-egress-allowed"
  network                 = google_compute_network.vpc.id
  direction               = "EGRESS"
  priority                = 1000
  destination_ranges      = ["0.0.0.0/0"]
  target_service_accounts = [google_service_account.bot.email]
  allow {
    protocol = "tcp"
    ports    = ["443", "80", "51234", "18081", "18089"]
  }
}

# The vault and the bot's databases: kept, and snapshotted daily (14 days).
resource "google_compute_disk" "bot_data" {
  depends_on = [google_project_service.apis]
  name       = "${var.name}-bot-data"
  type       = "pd-balanced"
  size       = 10
  lifecycle {
    prevent_destroy = true
  }
}
resource "google_compute_disk_resource_policy_attachment" "bot_daily" {
  name = google_compute_resource_policy.daily.name
  disk = google_compute_disk.bot_data.name
}

locals {
  bot_setup = <<-EOT
    ${local.common_setup}
    echo "IMAGE_REPO=${local.registry}/telegram-bot" >> /etc/coinswap/env

    # Reads the bot's settings from Secret Manager into a short-lived file in memory (/run),
    # starts the bot with them, then deletes the file.
    cat > /usr/local/bin/coinswap-run-bot <<'EOF'
    #!/bin/bash
    set -euo pipefail
    . /etc/coinswap/env
    docker network inspect botnet >/dev/null 2>&1 || docker network create --subnet 172.31.252.0/24 botnet
    # The bot's container cannot reach the metadata API, so it can never borrow the machine's identity.
    iptables -C DOCKER-USER -s 172.31.252.0/24 -d 169.254.169.254/32 -p tcp --dport 80 -j DROP 2>/dev/null || iptables -I DOCKER-USER -s 172.31.252.0/24 -d 169.254.169.254/32 -p tcp --dport 80 -j DROP
    umask 077
    ENVF=$(mktemp /run/coinswap-bot.XXXXXX)
    for K in TELEGRAM_BOT_TOKEN ADMIN_USER_ID VAULT_PASSPHRASE LOGS_CHAT_ID GRAM_MAIN_WALLET COINSWAP_SKIP_GRAM_ACTIVATION SUI_GRAPHQL_ENDPOINTS; do
      if V=$(gcloud secrets versions access latest --secret="$NAME-bot-$K" --project="$PROJECT" 2>/dev/null); then
        printf '%s=%s\n' "$K" "$(printf '%s' "$V" | tr -d '\r\n')" >> "$ENVF"
      fi
    done
    for K in TELEGRAM_BOT_TOKEN ADMIN_USER_ID VAULT_PASSPHRASE; do
      grep -q "^$K=" "$ENVF" || { rm -f "$ENVF"; echo "Create the secret $NAME-bot-$K first"; exit 1; }
    done
    docker rm -f coinswap-bot >/dev/null 2>&1 || true
    (sleep 30; rm -f "$ENVF") &
    exec docker run --rm --name coinswap-bot --network botnet --log-driver gcplogs \
      --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges --pids-limit 256 --memory 1g \
      --env-file "$ENVF" -v /var/lib/coinswap/data:/data \
      "$IMAGE_REPO:$(cat /var/lib/coinswap/tag)"
    EOF

    cat > /usr/local/bin/coinswap-deploy <<'EOF'
    #!/bin/bash
    # sudo coinswap-deploy <full commit id>: run that version of the bot (built by GitHub Actions).
    set -euo pipefail
    . /etc/coinswap/env
    TAG=$1
    [[ "$TAG" =~ ^[0-9a-f]{40}$ ]] || { echo "Give the full 40-character commit id"; exit 1; }
    docker pull "$IMAGE_REPO:$TAG"
    echo "$TAG" > /var/lib/coinswap/tag
    systemctl enable coinswap-bot
    systemctl restart coinswap-bot
    docker image prune -af --filter until=720h >/dev/null 2>&1 || true
    echo "Bot now runs $TAG"
    EOF

    cat > /usr/local/bin/coinswap-bot-logs <<'EOF'
    #!/bin/bash
    exec docker logs --tail "$${1:-40}" coinswap-bot
    EOF

    ln -sf /var/lib/coinswap/tag /etc/coinswap/tag
    echo '${replace(replace(local.unit, "SVC", "bot"), "CONTAINER", "coinswap-bot")}' > /etc/systemd/system/coinswap-bot.service
    chmod 755 /usr/local/bin/coinswap-*
    systemctl daemon-reload
    systemctl enable --now coinswap-firewall
    if [ -s /var/lib/coinswap/tag ]; then systemctl restart coinswap-bot; else echo "Bot server ready. Deploy a version: sudo coinswap-deploy <commit id>"; fi
  EOT
}

resource "google_compute_instance" "bot" {
  name                = "${var.name}-bot"
  machine_type        = var.bot_machine_type
  tags                = ["coinswap-bot"]
  deletion_protection = true
  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
      size  = 20
      type  = "pd-balanced"
    }
  }
  attached_disk {
    source      = google_compute_disk.bot_data.id
    device_name = "data"
  }
  network_interface {
    subnetwork = google_compute_subnetwork.bot.id
    # no access_config: no public address at all
  }
  service_account {
    email  = google_service_account.bot.email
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
    startup-script         = local.bot_setup
  }
  scheduling {
    automatic_restart   = true
    on_host_maintenance = "MIGRATE"
  }
  depends_on = [google_compute_router_nat.bot, google_artifact_registry_repository_iam_member.bot_reader, google_project_iam_member.bot_secrets]
}

output "bot_secrets" {
  description = "Create these in Secret Manager before deploying the bot (see infra/gcp/BOT.md)."
  value       = ["${var.name}-bot-TELEGRAM_BOT_TOKEN", "${var.name}-bot-ADMIN_USER_ID", "${var.name}-bot-VAULT_PASSPHRASE"]
}
