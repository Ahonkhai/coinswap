# coinswap on AWS: the high-security setup

Everything here is done in a web browser: the AWS console, AWS CloudShell (a terminal
inside the AWS console) and GitHub. Nothing to install on your computer.

## What gets built

```
  customers ──HTTPS──▶  EDGE (public)                        SIGNER (private)
                        • website API, HTTPS (Caddy)   ◀───  • holds the seed phrase
                        • NO keys, talks to no chain   sync  • watches chains, pays out
                        • quotes, takes orders               • NO incoming connections, at all
                                                             • outgoing: HTTPS + the edge only
```

- **The public machine holds no keys.** Breaking into it does not give anyone the hot wallet.
- **The signer accepts no incoming connections.** It reaches out to the edge every few seconds; nothing can reach in.
- **Tamper alarm.** The signer prepares every deposit address in advance and checks each new order against its own list. An order with an address it never issued, a coin it doesn't offer or a bad recipient **pauses all payouts and new orders at once** and alerts you on Telegram.
- **Secrets are encrypted** in AWS Parameter Store with a key only the signer may use for its secrets. Even with full control of the edge, the seed phrase cannot be decrypted. The seed exists only in the signer's memory: never in a file, a disk snapshot, or the container settings.
- **No SSH anywhere.** You get a terminal through Session Manager in the browser.
- **GitHub can build, not deploy.** GitHub Actions may only push server images, and image versions can't be overwritten. Running a version is something you start in AWS.
- **Self-healing and backups.** Daily disk snapshots (kept 14 days), automatic restart on AWS hardware failure, weekly security updates, network logs, and app logs in CloudWatch.

**Cost:** roughly $60–70 a month in US East (two small servers, disks, two public IP
addresses, the key, logs and snapshots). Check the AWS pricing calculator for your region.

## 1. Lock your accounts down first

Your AWS account controls everything below, so protect it like the hot wallet itself.

- **AWS root user:** add **two hardware security keys** (YubiKey or similar) as MFA. Use the root
  user only for billing and emergencies. Create an everyday admin user (IAM Identity Center),
  also with a hardware key.
- **GitHub:** hardware security key as two-factor. Whoever controls GitHub controls the website.
- **The email accounts** behind AWS and GitHub: hardware keys too.
- **Telegram:** turn on two-step verification (a password).

## 2. Create the stack (about 10 minutes)

1. In GitHub, open `infra/aws/coinswap.yaml` and click **Download raw file**.
2. In the AWS console, choose a **region** at the top right (for example *US East (N. Virginia)*
   or *Europe (Frankfurt)*) and stay in it for every step.
3. **CloudFormation → Create stack → With new resources**, **Upload a template file**, pick
   `coinswap.yaml`, **Next**.
4. Stack name: `coinswap`. Keep the defaults: Name `coinswap`, Network `testnet`, ApiDomain empty
   (a temporary `…sslip.io` address is used until you own a domain). If this AWS account already
   connected GitHub before, set CreateGitHubOidcProvider to `false`.
5. **Next**, **Next**, tick *I acknowledge that AWS CloudFormation might create IAM resources*,
   **Submit**. Wait for `CREATE_COMPLETE`.
6. **Stack actions → Edit termination protection → Activated.**
7. Keep the **Outputs** tab open. You need it below.

## 3. Let GitHub build the server image

1. GitHub → the repository → **Settings → Secrets and variables → Actions → Variables** →
   **New repository variable**, twice:
   - `AWS_IMAGE_ROLE_ARN` = the `ImageBuildRoleArn` output
   - `AWS_REGION` = the `Region` output
2. **Actions → Server tests → Run workflow** (branch `main`). When it is green, open the run: the
   summary says **Server image ready** and shows the **version** (a long commit id). Copy it.

From now on every change pushed to `main` is tested and, if the tests pass, built as a new
version. Nothing runs until you deploy it.

## 4. Make the two random secrets (AWS CloudShell)

Open **CloudShell** (the `>_` icon in the AWS console's top bar) and paste:

```bash
for name in shared/INTERNAL_SECRET signer/ADMIN_TOKEN; do
  aws ssm put-parameter --name "/coinswap/$name" --type SecureString --key-id alias/coinswap-secrets --value "$(openssl rand -hex 32)"
done
```

Nobody ever needs to see them. The first links the two servers; the second protects the admin commands.

## 5. Start both servers

**Systems Manager → Run Command → Run command**, search for `coinswap-deploy`, select it, then:

- **Version:** the commit id from step 3
- **Targets:** *Choose instances manually*, tick **coinswap-edge** and **coinswap-signer**
- **Output options:** untick *Enable an S3 bucket*
- **Run.** Both turn *Success* within a couple of minutes.

The signer keeps restarting until it has a seed phrase. That's the next step.

## 6. Make the hot wallet's seed phrase

1. **Systems Manager → Session Manager → Start session**, choose **coinswap-signer**. A terminal
   opens in your browser. Type:
   ```bash
   sudo coinswap-new-wallet
   ```
   It makes a brand-new 24-word seed phrase inside a container with no network access at all.
   **Write the words on paper, twice**, and keep the copies in two safe places. No photos, no
   screenshots, no cloud notes. Then close the session tab.
2. **Systems Manager → Parameter Store → Create parameter:**
   - Name: `/coinswap/signer/HOT_WALLET_MNEMONIC`
   - Type: **SecureString**, KMS key: **My current account** → `alias/coinswap-secrets`
   - Value: the 24 words, separated by single spaces → **Create parameter**
3. Restart the signer: run **coinswap-deploy** again (same version), this time only on **coinswap-signer**.

Never turn on Session Manager *session logging*: it would record what the terminal shows.

## 7. Alerts on Telegram (strongly recommended)

Security alarms, orders needing review and low balances go to Telegram. Create a bot with
**@BotFather**, send your bot a message, then find your chat id (for example by forwarding a
message to **@userinfobot**). In **Parameter Store**, create:

| Name | Type | Value |
|---|---|---|
| `/coinswap/signer/TELEGRAM_BOT_TOKEN` | SecureString (key `alias/coinswap-secrets`) | the bot token |
| `/coinswap/signer/TELEGRAM_CHAT_ID` | String | your chat id |

Restart the signer (step 6.3). Any other setting from `server/.env.example` works the same way:
create `/coinswap/signer/<NAME>` (SecureString for keys and tokens, String for the rest), then
restart. For example `TRON_API_KEY`, `BLOCKFROST_PROJECT_ID`, `TON_API_KEY`, `DOGECOIN_BLOCKBOOK_URL`,
`MAX_PAYOUT_USD`, or your own RPC URLs. `COINGECKO_API_KEY` goes in both
`/coinswap/signer/` and `/coinswap/edge/`. The edge's own settings live under `/coinswap/edge/`.

## 8. Check it, then connect the website

1. **CloudWatch → Log groups → /coinswap/signer → signer:** you should see
   *Loaded … settings from AWS Parameter Store* and the list of hot-wallet addresses.
2. Open the `ApiUrl` output with `/api/config` added. It should show `"swapsOpen":true`.
3. GitHub → **Settings → Secrets and variables → Actions → Variables:** create `API_URL` = the
   `ApiUrl` output. Then **Actions → Deploy to GitHub Pages → Run workflow**.

Now run real test swaps on every chain's test network with test coins before mainnet.

## Everyday use

Open a Session Manager terminal on **coinswap-signer**, then:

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

**New version:** push to `main` → wait for the green build → run **coinswap-deploy** with the new
commit id on both servers. Logs are in **CloudWatch → Log groups → /coinswap/…**.

## If you get a SECURITY alert

Payouts and new orders are already paused. Don't resume until you know why.

1. `sudo coinswap-admin events` on the signer shows what the edge sent.
2. Treat the edge as compromised. Rotate the link secret in CloudShell:
   `aws ssm put-parameter --name /coinswap/shared/INTERNAL_SECRET --type SecureString --key-id alias/coinswap-secrets --overwrite --value "$(openssl rand -hex 32)"`.
   Then rebuild the edge from a version you trust and restart both servers.
3. The hot wallet itself is unaffected: the edge never had the keys.

## Your own domain, and moving to mainnet

**Domain:** add a DNS **A record** for your API name (for example `api.coinswap.co`) pointing at the
`EdgePublicIp` output. In Parameter Store, set `/coinswap/edge/API_DOMAIN` to that name and add
`https://coinswap.co` to `/coinswap/edge/CORS_ORIGINS`. Restart the edge with coinswap-deploy, then
set the GitHub variable `API_URL` to `https://api.coinswap.co` and redeploy Pages.

**Mainnet,** only after test swaps succeeded on every chain:

1. `sudo coinswap-admin pause` and wait until no payout is in progress.
2. CloudFormation → the stack → **Update** → *Use existing template* → Network `mainnet`, ApiDomain your domain.
3. Make a **new** seed phrase (step 6) and overwrite `/coinswap/signer/HOT_WALLET_MNEMONIC` with it.
4. Clear the test databases, in a Session Manager terminal on each server:
   `sudo systemctl stop coinswap-signer` (on the edge: `coinswap-edge`), then
   `sudo mkdir -p /var/lib/coinswap/testnet-backup && sudo mv /var/lib/coinswap/data/* /var/lib/coinswap/testnet-backup/`.
5. Run coinswap-deploy on both servers. Fund the printed hot-wallet addresses with a **working float only**.

## Honest limits

- **Whoever controls your AWS or GitHub account controls everything.** Hardware keys (step 1) are the most important protection.
- **Whoever controls the edge can show new customers wrong deposit addresses,** the same risk every website has. They cannot touch the hot wallet, and orders already taken keep their addresses. Orders the edge reports with addresses the signer didn't issue trigger the alarm.
- **A hot wallet is always at risk.** Keep only what you need for a day of payouts in it, and the rest in cold storage.
- **Known issues in third-party libraries:** a few have no fix yet (the TON SDK's `zod`, Solana's `bigint-buffer` and `stream-json`). They can at worst slow or crash the server on bad data from a blockchain API, not leak keys. The rest of the reported issues are only in test tools that are never shipped.
- **Not yet tested on a real AWS account.** The template passes AWS's linter, and the server scripts pass `bash -n` and shellcheck. The two-server setup also runs end to end against a local test chain. Try it on testnet first.
