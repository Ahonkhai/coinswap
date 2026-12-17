# coinswap server

The swap backend: creates orders, gives each one its own deposit address,
watches the blockchains for the deposit, and **pays the customer
automatically from your hot wallet**.

| Network | Coins |
|---|---|
| Ethereum | ETH, USDT, USDC, SHIB, DAI |
| Arbitrum | ETH, USDT, USDC |
| Polygon | USDT, USDC (the hot wallet also needs POL for fees) |
| BNB Chain | USDT (the hot wallet also needs BNB for fees) |
| Bitcoin | BTC |
| Litecoin | LTC |
| Dogecoin | DOGE (needs a Blockbook API; see `.env.example`) |
| Solana | SOL, USDT, USDC |
| TRON | USDT (the hot wallet also needs TRX for fees; see below) |
| XRP Ledger | XRP (deposits use destination tags; see below) |
| Sui | SUI |
| TON | GRAM (Gram is the June 2026 new name of Toncoin) |
| Cardano | ADA (needs a Blockfrost project ID; see below) |
| Monero | XMR (needs `monero-wallet-rpc` and a Monero node; see below) |

### Cardano (ADA)

Set `BLOCKFROST_PROJECT_ID` (free at blockfrost.io: a *Mainnet* project for mainnet, *Preprod* for
testnet); ADA stays off until it is set. Each order gets its own address, and like Bitcoin, confirmed
deposits are spent directly by later payouts. A deposit counts after **15 blocks** (about 5 minutes).
The seed phrase opens the same hot wallet in Eternl, Yoroi or Lace: it is the first address of the
first account (deposits are account #1, but wallets only scan its first few addresses). Only plain-ADA
coins are spent automatically: if someone sends tokens or NFTs to a deposit address, that output stays
put until you move it with one of those wallets. Every Cardano output must hold about 1 ADA, so smaller
ADA payouts go to review. Blockfrost's free plan allows 50,000 requests a day, enough for light use;
take a paid plan or run your own Blockfrost instance for volume.

### Monero (XMR)

Monero runs through the official `monero-wallet-rpc`, as an optional extra container:

1. **A Monero node.** Best is your own `monerod` (a pruned node needs about 100 GB of disk and a day or
   two to sync); otherwise a remote node you trust. Set `MONERO_DAEMON_ADDRESS=host:port` (18081, or
   38081 on stagenet).
2. **In `.env`:** `MONERO_VERSION` and `MONERO_SHA256` from getmonero.org/downloads (`hashes.txt`; the
   image downloads the official release and refuses to build if the hash differs),
   `MONERO_WALLET_RPC_URL=http://monero-wallet-rpc:18083`, a `MONERO_WALLET_PASSWORD` (encrypts the
   wallet file), and `MONERO_RESTORE_HEIGHT`: the current block height when you made the seed (default
   3,500,000; a lower number is only slower, never set it higher than the real height).
3. `docker compose --profile monero up -d --build`

On first start the server creates the Monero wallet from the seed phrase, with the same keys a Ledger's
Monero app derives from those words, and it refuses to run if wallet-rpc holds any other wallet. Each
order gets its own subaddress. The first sync from the restore height can take a while; deposits show up
once the wallet has caught up. A deposit counts after **10 confirmations** (about 20 minutes).
**Monero coins can only be spent 10 blocks after they arrive**, the change of every payout included, so
fund the hot wallet with several separate transfers rather than one: payouts wait (they don't fail) while
coins are locked. Payouts are created, stored, then relayed; one the network rejects goes to review and is
never re-sent automatically. **Coinbase has no XMR price**, so like Gram, XMR payouts above
`AUTO_PAYOUT_WITHOUT_CROSSCHECK_USD` ($500) wait for your review. Test mode uses Monero's stagenet.

### Gram (TON)

Each order gets its own TON wallet address, shown in the non-bounceable `UQ…` form so customers' wallets
send to it before it exists on chain. It deploys itself when swept into the hot wallet. Payouts are
always sent non-bounceable, and never with TON's "ignore errors" mode, so a failed transfer can't pass as
a success. A TON wallet handles one outgoing message at a time, so payouts in Gram go out one after
another, a few seconds apart. Customers receiving Gram can add a comment (memo); exchanges often need one.
**Coinbase has no Gram price**, so Gram payouts have no second price check: with the default settings,
Gram payouts above `AUTO_PAYOUT_WITHOUT_CROSSCHECK_USD` ($500) wait for your review.

### XRP: destination tags

Every XRP address must keep a 1 XRP reserve, so instead of one address per order, all XRP deposits go
to the hot wallet with a **destination tag** unique to each order. The order page shows the tag
prominently. Only the amount actually delivered counts, so the "partial payment" trick can't inflate a
deposit. **One-time setup:** send the hot wallet at least 1 XRP to activate it, then run
`npm run xrp-require-tag` so payments without a tag are rejected instead of lost. The server warns at
startup until this is done. Customers receiving XRP can add their own destination tag (exchanges need it).

### USDT on TRON: fees

TRON charges "energy" for token transfers, paid by burning TRX: roughly **6.5 TRX** per USDT transfer,
about **13 TRX** when the recipient has never held USDT. Keep TRX in the hot wallet for payouts. The
customer pays the payout's fee, which is deducted like on other networks. Moving each customer's USDT
deposit into the hot wallet costs about the same again, plus about 1 TRX to activate the deposit
address; that cost is yours. To cut it a lot, stake TRX for energy on the hot wallet later. TRON
transactions are built and signed on the server; the TRON API is only used to read balances and broadcast.

## How a swap works

1. The customer picks a pair and an address; the API creates an order with a **fresh deposit address**
   (derived from your seed and checked on chain to be unused).
2. The server watches that address. A deposit counts after **12 confirmations** on Ethereum,
   **60** on Arbitrum, **2** on Bitcoin, or **finalized** on Solana.
3. The payout is computed **on the server** from the amount that actually arrived, at the current
   price (floating rate), minus the 0.3% fee and the payout's network fee.
4. Safety checks run. If they pass, the hot wallet signs and sends the payout; otherwise the order goes to **review**.
5. The deposit is then **swept** into the hot wallet so the liquidity can be reused (Bitcoin, Litecoin,
   Dogecoin and Cardano deposits are spent directly by later payouts instead; XRP and Monero deposits
   arrive in the hot wallet already).

## Safety built in

- **No double payouts.** Each order can have only one payout record, and the signed transaction is
  saved before it is broadcast. After a crash the *same* transaction is re-sent, never a new one.
- **Two price sources.** CoinGecko prices every payout and Coinbase cross-checks it. More than 2%
  apart sends the order to review. If the second source is down, only payouts under $500 go out automatically.
- **Limits.** Per-order maximum, a 24-hour total cap, and a check that the hot wallet holds enough
  before signing. Anything else (late deposits, deposits far above the declared amount, payout
  failures) goes to **review** with a Telegram alert.
- **Kill switch.** `PAYOUTS_PAUSED=true`, or `POST /api/admin/pause`, stops all payouts and new orders.
- **Unused deposit addresses only.** Even after a database restore, an address that was used before is skipped.
- **The hot wallet is a single point of risk.** Keep only a working float in it and move the rest to
  cold storage. Anyone who gets the seed phrase or the server can take what's in it.

## Set up

```bash
npm install
npm run new-wallet               # testnet seed + addresses; add -- --mainnet for real money
cp .env.example .env             # then fill it in (seed, admin token, domain…)
npm test                         # 81 tests: local EVM chains, every coin, the two-server split, money math
npm run dev                      # local run
```

**Most secure: AWS, two servers.** A public edge that holds no keys, and a private signer with
the keys that accepts no incoming connections. Secrets in Parameter Store, no SSH. Step-by-step
browser-only guides: [`infra/gcp/README.md`](../infra/gcp/README.md) (Google Cloud) or [`infra/aws/README.md`](../infra/aws/README.md) (AWS). The same code runs as
`ROLE=edge` / `ROLE=signer`; locally everything runs in one process (`ROLE=all`, the default).

Simpler alternative, on any Linux server with Docker (point `API_DOMAIN`'s DNS at the server first):

```bash
docker compose up -d --build
docker compose logs -f api       # shows the hot-wallet addresses to fund
```

Fund the printed hot-wallet addresses with the coins you want to offer, plus a little of each
network's fee coin: ETH on Ethereum and Arbitrum, POL on Polygon, BNB on BNB Chain, SOL on Solana,
TRX on TRON, SUI on Sui, GRAM on TON.
The same address is used on all four Ethereum-style networks. Then set the website's `VITE_API_URL` to
`https://<API_DOMAIN>`.

**Back up** the `data` volume (the SQLite database) regularly. The seed phrase recovers the funds;
the database records which orders were paid.

## Admin API

Every call needs `Authorization: Bearer $ADMIN_TOKEN`.

```bash
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://$API_DOMAIN/api/admin/orders?status=review
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://$API_DOMAIN/api/admin/orders/42
curl -H "Authorization: Bearer $ADMIN_TOKEN" https://$API_DOMAIN/api/admin/balances
# send a reviewed order back to automatic payout (refused if a payout already exists)
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://$API_DOMAIN/api/admin/orders/42/retry
# record a refund or manual payout you made yourself
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"outcome":"refunded","txid":"0x…"}' https://$API_DOMAIN/api/admin/orders/42/resolve
# emergency stop / resume
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" -H 'content-type: application/json' \
  -d '{"paused":true}' https://$API_DOMAIN/api/admin/pause
```

## What has been tested

- **Ethereum-style networks (Ethereum, Arbitrum, Polygon, BNB Chain):** full end-to-end on local chains,
  covering real deposits, ETH and token payouts (6- and 18-decimal tokens, including SHIB's tiny price),
  cross-chain swaps, sweeps with gas top-up, crash recovery and every safety rule. Read-only checks also
  ran against live Sepolia.
- **Bitcoin, Litecoin, Dogecoin, Solana, TRON, XRP, Sui, TON and Cardano:** transaction building, signing
  (SegWit and Dogecoin's legacy format), fees, dust limits and state handling, against simulated chain APIs.
  TRON transactions are also checked byte-for-byte against TronWeb, XRP transactions are verified with
  xrpl.js, Sui transactions are decoded and verified with the official Sui SDK, TON messages are decoded
  and their wallet signatures verified, and Cardano transactions are decoded with the Cardano
  serialization library and every input's signature verified. Cardano keys match the standard CIP-1852
  test vector, i.e. the addresses Eternl, Yoroi and Lace show for the same words.
- **Monero:** keys, addresses and subaddresses are checked against monero-ts (the reference Monero wallet
  library), and the wallet-rpc flow (wallet creation, subaddresses, confirmations, locked coins, payouts
  created then relayed) runs against a simulated wallet-rpc.
- **None of the chains above have been run against a live network yet.** Test on each coin's test
  network with small amounts before mainnet.
- **Not tested:** mainnet, the Docker image builds (including the wallet-rpc image, which downloads the
  official Monero release and needs your version and hash), and Telegram delivery.

## Before real money

- Run on `NETWORK=testnet` first and complete real test swaps on every chain.
- Use paid RPC providers for mainnet; the public endpoints are rate-limited.
- Check the legal side for your country: running an exchange can require a licence and
  sanctions screening.

## Try the whole system locally (no real money)

Three terminals, all using a throwaway local chain, the public TEST seed and fixed TEST prices:

```bash
npm run local-chain     # terminal 1 (in server/): local Ethereum chain + mock USDC
npm run local-server    # terminal 2 (in server/): the swap server on http://localhost:8787
```

Terminal 3, in the website folder (PowerShell: `$env:VITE_API_URL="http://localhost:8787"; npm run dev`):

```bash
VITE_API_URL=http://localhost:8787 npm run dev
```

Open http://localhost:5173, choose **ETH → USD Coin (Ethereum)** or **USD Coin (Ethereum) → ETH**,
use the test customer address `0x70997970C51812dc3A010C7d01b50e0d17dc79C8`, and click Swap.
Then pay the order as the customer (in server/):

```bash
npm run send-deposit -- <deposit address> 0.5          # ETH
npm run send-deposit -- <deposit address> 600 usdc     # mock USDC
```

The order page moves through Confirming → Exchanging → Sending → Complete by itself.
