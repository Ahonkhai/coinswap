# The Telegram bot (manual-settlement desk)

The bot from `telegram-bot/` runs on its **own private server** (`coinswap-bot`), apart from the
exchange. It has its **own wallet vault**: a brand-new seed, made by the bot on its first start and
stored encrypted on the bot's disk. It never sees the exchange's seed or settings.

How it works: customers swap inside Telegram. Each order gets its own deposit address from the
bot's vault. When a deposit confirms, **the bot sends you (the admin) that address's private key in
Telegram**, and you pay the customer by hand. So:

- Only **your** Telegram account may be the admin. Anyone who reads that chat can take the deposits.
- Turn on Telegram **two-step verification** (Settings → Privacy and Security → Two-Step Verification).
- Pay customers promptly, then move the deposit to your own wallet.

## 1. A new bot in Telegram

Open **@BotFather** → `/newbot` → give it a name (e.g. *Coinswap Exchange*) and a username ending in
`bot`. Copy the **token** it gives you. Make a new bot: never reuse the old developer's bot (he has its
token) or your alerts bot.

Your own Telegram user number: open **@userinfobot** and press Start. It shows your **Id**.

## 2. The vault passphrase

In **Cloud Shell**:

```bash
openssl rand -base64 24
```

Save it in your password manager **and** on paper. It unlocks the bot's vault (its seed and every
key). If it's lost, the vault can't be opened.

## 3. Secret Manager

Console → **Security → Secret Manager → Create secret**:

| Name | Value |
|---|---|
| `coinswap-bot-TELEGRAM_BOT_TOKEN` | the token from @BotFather |
| `coinswap-bot-ADMIN_USER_ID` | your Id from @userinfobot (a number) |
| `coinswap-bot-VAULT_PASSPHRASE` | the passphrase from step 2 |

Optional:

| Name | Value | What it does |
|---|---|---|
| `coinswap-bot-COINSWAP_SKIP_GRAM_ACTIVATION` | `1` | No GRAM (TON) deposits. Without it, the bot makes a GRAM wallet and asks you to send it a little GRAM once to activate it. |
| `coinswap-bot-LOGS_CHAT_ID` | a group id (negative number) | Activity log in a private Telegram group |

## 4. Create the server (Cloud Shell)

Put `bot.tf` (from `infra/gcp/` on GitHub) next to `main.tf` in `~/coinswap`, then:

```bash
cd ~/coinswap && export GOOGLE_OAUTH_ACCESS_TOKEN=$(gcloud auth print-access-token)
```

```bash
terraform apply -var project=coinswap-518020 -var network=mainnet -var api_domain=api.coinswap.co -var cors_origins=https://coinswap.co,https://www.coinswap.co
```

The plan must only **add** things (the bot's server, disk, network and firewall rules): **0 to change,
0 to destroy**. If it wants to change or destroy anything else, type `no` and ask.

## 5. Deploy the bot

GitHub → **Actions → Telegram bot**: wait for the green tick (it shows the version to deploy). Then:

```bash
gcloud compute ssh coinswap-bot --zone us-central1-a --tunnel-through-iap
```

```bash
sudo coinswap-deploy <commit id>
```

```bash
sudo coinswap-bot-logs
```

You should see `bot-starting`, then `desk-ready`. In Telegram the bot sends you the **encrypted vault
backup** (`coinswap-recovery.vault`): keep that message (or save the file offline). With the passphrase it
restores everything. Then open your bot, press **Start**, and try a quote.

## Everyday use

- Logs: `sudo coinswap-bot-logs` (or `sudo coinswap-bot-logs 200`).
- New version: `sudo coinswap-deploy <commit id>`.
- In Telegram, as admin: `/admin` shows open orders; `/seed` sends the encrypted vault backup again.
- The bot's disk is snapshotted every day (kept 14 days).
