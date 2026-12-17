# coinswap: cross-chain crypto exchange

React + TypeScript + Vite website, plus the swap server in [`server/`](server/README.md)
(orders, deposit watching and automatic hot-wallet payouts).

Swaps switch on when the website is built with the server's address: set the repository
variable `API_URL` (Settings → Secrets and variables → Actions → Variables) to
`https://<your API domain>` and re-run the Pages deploy. Without it the site only shows quotes.

```bash
npm install
npm run dev     # local dev server
npm run build   # production build in dist/
```

## Where things live

- `src/config/brand.ts`: name, fee, quote window, Telegram link, support email. Rename the brand here.
- `src/data/assets.ts`: supported coins and networks.
- `src/lib/prices.ts`: live USD prices (CoinGecko public API, refreshed every quote window).
- `src/lib/address.ts`: receiving-address format checks per network.
- `src/lib/swapProvider.ts`: **the swap backend hook-up.** It is currently "not connected" on purpose: it never shows a deposit address, so nobody can send funds until a real backend is wired in.

## Before launch

1. Connect a swap backend in `swapProvider.ts` (your own server holding provider API keys or wallet keys; never put keys in the frontend).
2. Replace the placeholder Help / Privacy / Terms / Legal text in `src/components/InfoPage.tsx`.
3. Deploy `dist/` to hosting in your own name and point your own domain at it.

## Credits

- Round coin icons in `public/icons/tokens/classic/` come from [cryptocurrency-icons](https://github.com/spothq/cryptocurrency-icons) (CC0, public domain); the Solana icon there is composed from the official Solana mark.
- Other coin icons, network badges and single-colour logos in `public/icons/` come from [@web3icons/core](https://web3icons.io) (MIT license).

Logos remain the trademarks of their respective projects and are used only to identify each coin.
