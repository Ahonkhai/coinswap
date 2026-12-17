// Starts the server against the local chain from `npm run local-chain`.
// Uses the public TEST seed and fixed TEST prices: never use this for real money.
import { readFileSync } from 'node:fs';

const info = JSON.parse(readFileSync(new URL('../data/local-chain.json', import.meta.url), 'utf8'));
Object.assign(process.env, {
  NETWORK: 'testnet',
  HOT_WALLET_MNEMONIC: 'test test test test test test test test test test test junk',
  ADMIN_TOKEN: 'local',
  DB_PATH: './data/local.sqlite',
  PORT: '8787',
  CORS_ORIGINS: 'http://localhost:5173',
  ETHEREUM_RPC_URL: info.rpc,
  ARBITRUM_RPC_URL: info.rpc,
  TOKEN_USDC_ETHEREUM: info.token,
  CONFIRMATIONS_ETHEREUM: '3',
  POLL_SECONDS: '3',
  DEV_FIXED_PRICES: JSON.stringify({ ethereum: 3000, 'usd-coin': 1, tether: 1, bitcoin: 90000, solana: 150 }),
});
await import('../src/index.js');
