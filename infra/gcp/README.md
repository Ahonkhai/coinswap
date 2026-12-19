# coinswap on Google Cloud: the high-security setup

Everything happens in a web browser: the Google Cloud console, **Cloud Shell** (a terminal inside the
console, with Terraform already installed) and GitHub. Nothing to install on your computer.

## What gets built

```
  customers ──HTTPS──▶  EDGE (public)                        SIGNER (private)
                        • website API, HTTPS (Caddy)   ◀───  • holds the seed phrase
                        • NO keys, talks to no chain   sync  • watches chains, pays out
                        • quotes, takes orders               • no public address, no inbound at all
                                                             • outbound: web ports + the edge only
```

- **The public machine holds no keys.** Breaking into it does not give anyone the hot wallet.
- **The signer has no public address.** It reaches out through Google's NAT, and nothing can connect in.
- **Tamper alarm.** The signer prepares every deposit address and checks each new order against its own
  list. Anything unexpected pauses all payouts and new orders and alerts you on Telegram.
- **Secrets in Secret Manager.** Each server may read only its own secrets plus the shared ones, so the edge
  can never read the seed phrase. The seed lives only in the signer's memory.
- **No SSH keys.** You open a terminal through Google's Identity-Aware Proxy, signed in with your Google account.
- **GitHub can build, not deploy.** Image versions can't be overwritten; you choose what runs.
- **Upkeep:** daily disk snapshots (kept 14 days), Shielded VMs (secure boot), automatic restart, automatic
  security updates, network logs, and app logs in Cloud Logging.

**Cost:** roughly $50–60 a month in `us-central1`. New Google Cloud customers usually get free trial credits.

## 1. Lock your accounts down first

- **Google account** (the one that will own the project): 2-Step Verification with **hardware security
  keys** (passkeys). Whoever controls this account controls everything.
- **GitHub:** a hardware security key as two-factor. Whoever controls GitHub controls the website.
- **Telegram:** turn on two-step verification (a password).

## 2. Create the project (5 minutes)

1. Go to **console.cloud.google.com** with your VPN **off**. Accept the terms and start the free trial, or set
   up billing; Google asks for a card in your name.
2. Top bar → project picker → **New project**. Name: `coinswap`. Note the **Project ID** it shows; it may
   have numbers added, like `coinswap-482913`.
3. Make sure billing is linked: **Billing → My projects**, the project should show a billing account.

## 3. Build the servers (about 10 minutes)

1. In GitHub, download `infra/gcp/main.tf` (**Download raw file**).
2. In the console, click the **Activate Cloud Shell** icon (`>_`, top right). A terminal opens at the bottom.
3. In Cloud Shell's menu (⋮) → **Upload** → choose `main.tf`. Then type, with your Project ID:
   ```bash
   mkdir -p coinswap && mv main.tf coinswap/ && cd coinswap
   gcloud config set project YOUR_PROJECT_ID
   gcloud services enable cloudresourcemanager.googleapis.com compute.googleapis.com secretmanager.googleapis.com artifactregistry.googleapis.com iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com logging.googleapis.com iap.googleapis.com oslogin.googleapis.com
   export GOOGLE_OAUTH_ACCESS_TOKEN=$(gcloud auth print-access-token)
   terraform init
   terraform apply -var project=YOUR_PROJECT_ID
   ```
   If `terraform` is not found, install it first (it stays in your home folder):
   `curl -sSfLO https://releases.hashicorp.com/terraform/1.17.3/terraform_1.17.3_linux_amd64.zip && mkdir -p ~/bin && unzip -o terraform_1.17.3_linux_amd64.zip terraform -d ~/bin && echo 'export PATH="$HOME/bin:$PATH"' >> ~/.bashrc && export PATH="$HOME/bin:$PATH"`.
   If `gcloud auth list` shows no account, run `gcloud auth login --no-launch-browser` first.
4. Read the plan, type `yes`. If it stops with "API not enabled", wait two minutes and run the same
   `terraform apply` again. If it says the token expired, repeat the `export GOOGLE_OAUTH_ACCESS_TOKEN=...` line.
5. At the end it prints `api_url`, `edge_ip` and `github_variables`. Keep them.

Keep the `coinswap` folder in Cloud Shell. It holds Terraform's record of what it built (`terraform.tfstate`).

## 4. Let GitHub build the server image

1. GitHub → the repository → **Settings → Secrets and variables → Actions → Variables** → create the three
   variables from the `github_variables` output: `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_IMAGE_BUILDER`,
   `GCP_REGISTRY`.
2. **Actions → Server tests → Run workflow** (branch `main`). When it's green, open the run. The summary
   shows **Server image ready** and the version (a long commit id). Copy it.

## 5. Make the two random secrets (Cloud Shell)

```bash
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create coinswap-shared-INTERNAL_SECRET --data-file=-
openssl rand -hex 32 | tr -d '\n' | gcloud secrets create coinswap-signer-ADMIN_TOKEN --data-file=-
```

Nobody ever needs to see them. The first links the two servers; the second protects the admin commands.

## 6. Start both servers

Open a terminal on each server from Cloud Shell:

```bash
gcloud compute ssh coinswap-edge --zone us-central1-a --tunnel-through-iap
```

The first time, it asks to make an SSH key for your Google account: press Enter twice. Then run, with your version:

```bash
sudo coinswap-deploy YOUR_COMMIT_ID
exit
```

Do the same on the signer (`coinswap-signer` instead of `coinswap-edge`). The signer keeps restarting
until it has a seed phrase, which is the next step.

## 7. Make the hot wallet's seed phrase

1. Open a terminal on the signer (as in step 6) and run:
   ```bash
   sudo coinswap-new-wallet
   ```
   It makes a brand-new 24-word seed phrase inside a container with no network. **Write the words on paper,
   twice**, and keep the copies in two safe places. No photos, no screenshots, no cloud notes. Then type
   `clear` and `exit`.
2. Console → **Security → Secret Manager → Create secret**:
   - Name: `coinswap-signer-HOT_WALLET_MNEMONIC`
   - Secret value: the 24 words separated by single spaces → **Create secret**
3. Restart the signer: in a signer terminal, run `sudo systemctl restart coinswap-signer`.

## 8. Alerts on Telegram (strongly recommended)

Create a bot with **@BotFather**, send it a message, and get your chat id (for example from **@userinfobot**).
In **Secret Manager**, create `coinswap-signer-TELEGRAM_BOT_TOKEN` (the bot token) and
`coinswap-signer-TELEGRAM_CHAT_ID` (your chat id). Then restart the signer.

Any other setting from `server/.env.example` works the same way. Create a secret named `coinswap-signer-<NAME>`
for the signer or `coinswap-edge-<NAME>` for the edge, then restart. For example `TRON_API_KEY`,
`BLOCKFROST_PROJECT_ID`, `TON_API_KEY`, `DOGECOIN_BLOCKBOOK_URL` or `MAX_PAYOUT_USD`. `COINGECKO_API_KEY`
goes in both. To change a setting, add a **new version** of its secret and restart.

## 8b. Live chat (optional)

Customers chat with you from a bubble on the website, and your team answers **on the website**, in the
private **Support Desk** page (`/#/desk`, not linked anywhere). Telegram is optional and only *tells* you a
new message arrived, with a link straight to that chat in the desk. Answers are never sent from Telegram,
and the desk key is never sent to Telegram.

1. Make the **desk key** in Cloud Shell (it prints a random 32-character key; save it in your password
   manager, it is the only way into the desk):

   ```bash
   openssl rand -hex 16
   ```

2. In **Secret Manager**, create these **edge** secrets (chat runs on the public server and never touches
   the wallet keys):
   - `coinswap-edge-SUPPORT_AGENT_TOKEN`: the desk key from step 1.
   - `coinswap-edge-SUPPORT_DESK_URL`: the desk address, used in the Telegram links:
     `https://ahonkhai.github.io/coinswap/#/desk` for now, `https://coinswap.co/#/desk` once the domain is live.
   - Optional, for Telegram pings: `coinswap-edge-SUPPORT_BOT_TOKEN` and `coinswap-edge-SUPPORT_CHAT_ID`.
     You can reuse the alerts bot's token and chat id, or make a separate bot / group for the support team.
3. Deploy the new version to the edge, or if it is already deployed restart it:
   `sudo systemctl restart coinswap-edge` on `coinswap-edge`.

To answer: open the desk link (or the link in a Telegram ping), sign in with the desk key, pick a chat
and reply. Your answer shows in the customer's chat within a few seconds. The key is kept only in that
browser tab and forgotten when it closes. Everyone on the team uses the same key; to change it, add a new
version of `coinswap-edge-SUPPORT_AGENT_TOKEN` and restart the edge.

## 8c. Telegram bot (optional)

A separate Telegram swap bot with its own wallet, on its own private server: see [BOT.md](BOT.md).

## 9. Check it, then connect the website

1. Console → **Logging → Logs Explorer**: the signer logs *Loaded … settings from Google Secret Manager*
   and its hot-wallet addresses.
2. Open the `api_url` output with `/api/config` added. It should show `"swapsOpen":true`.
3. GitHub → **Variables**: create `API_URL` = the `api_url` output. Then **Actions → Deploy to GitHub Pages
   → Run workflow**.

Now run real test swaps on every chain's test network before mainnet.

## Everyday use

On the signer (`gcloud compute ssh coinswap-signer --zone us-central1-a --tunnel-through-iap`):

```bash
sudo coinswap-admin orders review                      # orders waiting for you
sudo coinswap-admin order 42                           # one order, its payout and history
sudo coinswap-admin retry 42                           # send a reviewed order back to automatic payout
sudo coinswap-admin resolve 42 refunded <txid>         # record a refund or manual payout you made
sudo coinswap-admin pause                              # EMERGENCY STOP: payouts and new orders
sudo coinswap-admin resume
sudo coinswap-admin balances
sudo coinswap-admin events                             # security and system events
```

**New version:** push to `main` → wait for the green build → `sudo coinswap-deploy <new commit id>` on both servers.

## If you get a SECURITY alert

Payouts and new orders are already paused. Don't resume until you know why.

1. Run `sudo coinswap-admin events` on the signer.
2. Treat the edge as compromised. Rotate the link secret:
   `openssl rand -hex 32 | tr -d '\n' | gcloud secrets versions add coinswap-shared-INTERNAL_SECRET --data-file=-`.
   Then rebuild the edge from a version you trust and restart both.
3. The hot wallet itself is unaffected: the edge never had the keys.

## Your own domain, and moving to mainnet

**Domain:** add a DNS **A record** for your API name (for example `api.coinswap.co`) pointing at `edge_ip`.
Then in Cloud Shell, from the `coinswap` folder:
`terraform apply -var project=YOUR_PROJECT_ID -var api_domain=api.coinswap.co -var cors_origins=https://ahonkhai.github.io,https://coinswap.co`.
Then on the edge, run `sudo systemctl restart coinswap-caddy coinswap-edge`. Finally set the GitHub
variable `API_URL` to `https://api.coinswap.co` and redeploy Pages.

**Mainnet:** follow the step-by-step [`MAINNET.md`](MAINNET.md) (settings for real money, new seed, first $10 swap). In short, only after test swaps succeeded on every chain:

1. `sudo coinswap-admin pause` and wait until no payout is in progress.
2. `terraform apply -var project=YOUR_PROJECT_ID -var network=mainnet -var api_domain=api.coinswap.co`.
3. Make a **new** seed phrase (step 7). Add it as a new version of `coinswap-signer-HOT_WALLET_MNEMONIC`.
4. Clear the test databases on each server. Run `sudo systemctl stop coinswap-signer` (on the edge: `coinswap-edge`),
   then `sudo mkdir -p /var/lib/coinswap/testnet-backup && sudo mv /var/lib/coinswap/data/* /var/lib/coinswap/testnet-backup/`.
5. Run `sudo coinswap-deploy <commit id>` on both. Fund the printed hot-wallet addresses with a **working float only**.

## Honest limits

- **Whoever controls your Google or GitHub account controls everything.** Hardware keys (step 1) matter most.
- **Whoever controls the edge can show new customers wrong deposit addresses,** the same risk every website
  has. They cannot touch the hot wallet, and orders already taken keep their addresses.
- **A hot wallet is always at risk.** Keep a day's worth of payouts in it, and the rest in cold storage.
- **Not yet tested on a real Google Cloud project.** The setup file passes `terraform validate` against
  Google's provider, and the server scripts pass `bash -n` and shellcheck. The two-server design runs end to
  end against a local test chain. Try it on testnet first.
