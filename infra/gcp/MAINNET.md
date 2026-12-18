# Going live on mainnet (real money)

Your exact checklist for project **coinswap-518020**. About 30–45 minutes once the domain works.
Commands marked **Cloud Shell** go in Cloud Shell. Commands marked **signer** or **edge** go on that
server. To open a server, from Cloud Shell:

```bash
gcloud compute ssh coinswap-signer --zone us-central1-a --tunnel-through-iap
```

(or `coinswap-edge`), and `exit` to leave.

## Do now, while waiting for the domain

None of this needs coinswap.co, and none of it touches the test setup. Done ahead, go-live day is ~30 minutes.

1. **Run the latest version on both servers.** On the **edge** and on the **signer**:
   `sudo coinswap-deploy 010c4e5280d36552b2f6a1a7cf57ccd7735be781`
2. **Get the free API keys** and create every secret in **step 1** below (limits, CoinGecko, TronGrid, TON,
   and Blockfrost **Mainnet** if you want ADA on day one). They're only read at start, so testnet keeps working.
3. **Lock your accounts:** two-factor (security key or authenticator app, not SMS) on Google, GitHub,
   Namecheap, your Gmail and your exchange accounts. Change the Namecheap password.
4. **Pick day-one coins.** Fewer is safer: e.g. BTC, ETH, USDT/USDC on Ethereum + TRON, SOL. Every coin
   you offer needs a funded hot wallet; leave the rest for week two.
5. **Prepare the float, don't send it.** Have it ready on your exchange: ~$20 USDC (Solana) + 0.05 SOL for
   the first test, then a day or two of payouts per day-one coin plus fee coins (step 9). The hot-wallet
   addresses only exist after step 5, so nothing can be sent before go-live day.
6. **Paper and two safe places** ready for the new 24-word seed (step 5). Never a photo, cloud note or chat.
7. **A cold wallet** (hardware wallet) set up, for profits and reserves.
8. **Licence / KYC check** for where you and your customers are.
9. **Check the domain once a day:** registry WHOIS for coinswap.co must no longer show `clientHold`.
   When it's gone, start at step 0.

## 0. Before you start

- [ ] **The domain works.** dnschecker.org shows `coinswap.co` → `185.199.108–111.153` and `api.coinswap.co` →
      `136.114.130.45`. GitHub **Settings → Pages** shows *DNS check successful* and **Enforce HTTPS** is ticked.
- [ ] **Test swaps succeeded** on the test network for each coin you'll offer on day one.
- [ ] **Telegram alerts arrive** on your phone.
- [ ] **Hardware security keys** on Google, GitHub, Namecheap and your email.
- [ ] **A cold wallet** (hardware wallet) for profits and reserves above the working float.
- [ ] **Running an exchange may need a licence** (money transmission, KYC/AML rules) where you or your
      customers are. Check before taking real customers.

## 1. Settings for real money (Secret Manager, any time before step 4)

Console → **Security → Secret Manager → Create secret**. Start careful; raise limits later.

| Secret name | Value | Why |
|---|---|---|
| `coinswap-signer-MAX_PAYOUT_USD` | `250` | Payouts above this wait for your OK (`coinswap-admin retry`) |
| `coinswap-signer-DAILY_PAYOUT_USD` | `2000` | Automatic payouts stop for the day above this total |
| `coinswap-signer-LOW_BALANCE_ALERT_USD` | `50` | Telegram tells you when a hot wallet drops below this |
| `coinswap-signer-COINGECKO_API_KEY` | free Demo key from coingecko.com/en/api | Reliable prices |
| `coinswap-edge-COINGECKO_API_KEY` | the same key | Quotes on the website |
| `coinswap-signer-TRON_API_KEY` | free key from trongrid.io | USDT on TRON |
| `coinswap-signer-TON_API_KEY` | free key from @tonapibot in Telegram | Gram (TON) |

Optional coins, off until set: `coinswap-signer-BLOCKFROST_PROJECT_ID` (a **Mainnet** project at blockfrost.io)
for **ADA**; `coinswap-signer-DOGECOIN_BLOCKBOOK_URL` (+ `…_API_KEY`) for **DOGE**; Monero needs its own node
(see the main guide). The other coins work with the built-in public servers. For higher volume later, get
your own endpoints (Alchemy, QuickNode, etc.) and set `ETHEREUM_RPC_URL` and similar.

## 2. Pause, and let any test payout finish (signer)

```bash
sudo coinswap-admin pause
sudo coinswap-admin orders paying
```

Wait until `orders paying` shows no orders.

## 3. Switch the network and the domain (Cloud Shell)

```bash
cd ~/coinswap && export GOOGLE_OAUTH_ACCESS_TOKEN=$(gcloud auth print-access-token)
terraform apply -var project=coinswap-518020 -var network=mainnet -var api_domain=api.coinswap.co -var cors_origins=https://coinswap.co,https://www.coinswap.co
```

Type `yes`. This changes three settings (network, API domain, allowed websites); the servers stay as they are.

## 4. Stop both servers and put the test data aside

On the **edge**:

```bash
sudo systemctl stop coinswap-edge
sudo mkdir -p /var/lib/coinswap/testnet-backup && sudo sh -c 'mv /var/lib/coinswap/data/* /var/lib/coinswap/testnet-backup/'
```

On the **signer**:

```bash
sudo systemctl stop coinswap-signer
sudo mkdir -p /var/lib/coinswap/testnet-backup && sudo sh -c 'mv /var/lib/coinswap/data/* /var/lib/coinswap/testnet-backup/'
```

## 5. A brand-new seed phrase for real money (signer)

```bash
sudo coinswap-new-wallet
```

It now says **MAINNET**. Write the 24 words on paper, **twice**, and store the copies in two safe places. Then
type `clear`.

Console → **Secret Manager → coinswap-signer-HOT_WALLET_MNEMONIC → New version**. Paste the new words and
click **Add new version**. Then, in the **Versions** list, **disable** the old version (the test seed) and,
once you're sure the new one works, **destroy** it.

## 6. Start, and keep swaps paused until funded

On the **edge**:

```bash
sudo systemctl restart coinswap-caddy coinswap-edge
```

On the **signer**:

```bash
sudo systemctl start coinswap-signer
sleep 20
sudo coinswap-admin pause
sudo docker logs coinswap-signer 2>&1 | grep -A 14 "Hot wallet addresses"
```

The last command shows your **new mainnet hot-wallet addresses** (Ethereum `0x…`, Bitcoin `bc1…`, Solana…). Check
**https://api.coinswap.co/api/config** shows `"network":"mainnet"` with a padlock.

## 7. Connect the website (GitHub)

**Settings → Secrets and variables → Actions → Variables**: set `API_URL` to `https://api.coinswap.co`. Then
**Actions → Deploy to GitHub Pages → Run workflow**. **https://coinswap.co** is now the live exchange.

If live chat is on, add a new version of `coinswap-edge-SUPPORT_DESK_URL` with `https://coinswap.co/#/desk`
and restart the edge, so Telegram pings link to the desk on the real domain.

## 8. Fund small, then the real $10 swap

Pick a cheap pair for the first test, for example **SOL → USDC on Solana**:

- Send the hot wallet's **Solana** address about **$20 of USDC (Solana)** and **0.05 SOL** (fees).
- Then on the **signer**: `sudo coinswap-admin resume`
- On **coinswap.co**: swap **$10–12 of SOL → USDC (Solana)** to your own wallet (Phantom, SafePal…), and send
  exactly the amount shown.
- Watch it reach **Complete** and the USDC arrive. Check it on solscan.io from the order page link.

If anything goes on hold: `sudo coinswap-admin order <number>` shows why.

**XRP, once only:** send the XRP hot wallet at least **2 XRP** (1 XRP is locked as the account reserve), then on
the **signer**: `sudo docker exec coinswap-signer node dist/tools/xrp-require-tag.js`. It makes the wallet reject
payments without a destination tag, so customers can't lose deposits.

## 9. Open for business

- Fund each coin you offer with a **working float**: a day or two of expected payouts, not your reserves.
- Every hot wallet also needs its fee coin: ETH (Ethereum/Arbitrum), POL (Polygon), BNB (BNB Chain), SOL,
  TRX (about 30+ for USDT on TRON), SUI, GRAM.
- Raise `MAX_PAYOUT_USD` and `DAILY_PAYOUT_USD` gradually as you gain confidence (new secret version, then
  `sudo systemctl restart coinswap-signer`).
- Sweep profits to your cold wallet regularly.

## If something looks wrong

`sudo coinswap-admin pause` on the signer stops all payouts and new orders at once. Nothing is lost while paused.
Then look at `sudo coinswap-admin events` and `sudo coinswap-admin orders review`.
