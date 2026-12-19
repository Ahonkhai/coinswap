// All settings come from environment variables (see .env.example).
// Nothing secret is ever written in the code.

function env(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === '') throw new Error(`Missing required setting ${name}`);
  return v;
}
const num = (name: string, fallback: number) => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Setting ${name} must be a number`);
  return n;
};
const bool = (name: string, fallback: boolean) => {
  const raw = process.env[name];
  return raw === undefined || raw === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(raw.toLowerCase());
};

export type NetworkMode = 'mainnet' | 'testnet';

export function loadConfig() {
  const network = env('NETWORK', 'testnet') as NetworkMode;
  if (network !== 'mainnet' && network !== 'testnet') throw new Error('NETWORK must be mainnet or testnet');
  return {
    network,
    port: num('PORT', 8787),
    dbPath: env('DB_PATH', './data/coinswap.sqlite'),
    corsOrigins: env('CORS_ORIGINS', 'http://localhost:5173').split(',').map((s) => s.trim()),

    // The hot wallet. Generate a NEW one with `npm run new-wallet`; never reuse an old seed.
    mnemonic: env('HOT_WALLET_MNEMONIC'),

    rpc: {
      ethereum: env('ETHEREUM_RPC_URL', network === 'mainnet' ? 'https://ethereum-rpc.publicnode.com' : 'https://ethereum-sepolia-rpc.publicnode.com'),
      arbitrum: env('ARBITRUM_RPC_URL', network === 'mainnet' ? 'https://arbitrum-one-rpc.publicnode.com' : 'https://arbitrum-sepolia-rpc.publicnode.com'),
      solana: env('SOLANA_RPC_URL', network === 'mainnet' ? 'https://api.mainnet-beta.solana.com' : 'https://api.devnet.solana.com'),
      // Esplora-compatible Bitcoin API (mempool.space or blockstream.info, or your own).
      bitcoin: env('BITCOIN_ESPLORA_URL', network === 'mainnet' ? 'https://mempool.space/api' : 'https://mempool.space/testnet4/api'),
      polygon: env('POLYGON_RPC_URL', network === 'mainnet' ? 'https://polygon-bor-rpc.publicnode.com' : 'https://polygon-amoy-bor-rpc.publicnode.com'),
      bsc: env('BSC_RPC_URL', network === 'mainnet' ? 'https://bsc-rpc.publicnode.com' : 'https://bsc-testnet-rpc.publicnode.com'),
      // Esplora-compatible Litecoin API.
      litecoin: env('LITECOIN_ESPLORA_URL', network === 'mainnet' ? 'https://litecoinspace.org/api' : 'https://litecoinspace.org/testnet/api'),
      // Dogecoin needs a Blockbook API (your own, or a provider such as NOWNodes/GetBlock).
      // Dogecoin swaps stay off until this is set.
      dogecoin: process.env.DOGECOIN_BLOCKBOOK_URL ?? '',
      dogecoinApiKey: process.env.DOGECOIN_BLOCKBOOK_API_KEY ?? '',
      // TRON HTTP API (TronGrid or your own java-tron node). An API key is strongly recommended.
      tron: env('TRON_API_URL', network === 'mainnet' ? 'https://api.trongrid.io' : 'https://nile.trongrid.io'),
      tronApiKey: process.env.TRON_API_KEY ?? '',
      // XRP Ledger JSON-RPC (any rippled/Clio server).
      xrp: env('XRPL_RPC_URL', network === 'mainnet' ? 'https://xrplcluster.com/' : 'https://s.altnet.rippletest.net:51234/'),
      // Sui full node JSON-RPC.
      sui: env('SUI_RPC_URL', network === 'mainnet' ? 'https://fullnode.mainnet.sui.io:443' : 'https://fullnode.testnet.sui.io:443'),
      // TON HTTP API (toncenter v2 or compatible). Without a key toncenter allows about 1 request/second.
      ton: env('TON_API_URL', network === 'mainnet' ? 'https://toncenter.com/api/v2/jsonRPC' : 'https://testnet.toncenter.com/api/v2/jsonRPC'),
      tonApiKey: process.env.TON_API_KEY ?? '',
      // Cardano via Blockfrost (blockfrost.io, or your own blockfrost-backend-ryo).
      // Cardano swaps stay off until BLOCKFROST_PROJECT_ID is set.
      cardano: env('BLOCKFROST_URL', network === 'mainnet' ? 'https://cardano-mainnet.blockfrost.io/api/v0' : 'https://cardano-preprod.blockfrost.io/api/v0'),
      cardanoProjectId: process.env.BLOCKFROST_PROJECT_ID ?? '',
      // Monero: URL of monero-wallet-rpc (see docker-compose.yml). Monero swaps stay off until this is set.
      monero: process.env.MONERO_WALLET_RPC_URL ?? '',
    },

    monero: {
      walletName: env('MONERO_WALLET_NAME', 'coinswap'),
      walletPassword: process.env.MONERO_WALLET_PASSWORD ?? '',
      // Where the wallet starts scanning the first time it is created. Lower is only slower; never set it
      // above the current height. Default for mainnet: block 3,500,000 (mid-2025).
      restoreHeight: num('MONERO_RESTORE_HEIGHT', network === 'mainnet' ? 3_500_000 : 0),
    },

    // Business rules
    feePercent: num('FEE_PERCENT', 0.3),
    minSwapUsd: num('MIN_SWAP_USD', 10),
    maxSwapUsd: num('MAX_SWAP_USD', 100_000),
    depositWindowMinutes: num('DEPOSIT_WINDOW_MINUTES', 60),

    // Payout safety
    payoutsPaused: bool('PAYOUTS_PAUSED', false),
    // Careful defaults: if a setting is missing, automatic payouts stay small. Raise them on purpose.
    maxPayoutUsd: num('MAX_PAYOUT_USD', 250), // per order; larger orders go to review
    dailyPayoutUsd: num('DAILY_PAYOUT_USD', 2_000), // rolling 24h cap across all orders
    autoPayoutWithoutCrossCheckUsd: num('AUTO_PAYOUT_WITHOUT_CROSSCHECK_USD', 500),
    maxPriceDeviationPercent: num('MAX_PRICE_DEVIATION_PERCENT', 2),
    lowBalanceAlertUsd: num('LOW_BALANCE_ALERT_USD', 1_000),

    // Confirmations before a deposit counts
    confirmations: {
      ethereum: num('CONFIRMATIONS_ETHEREUM', 12),
      arbitrum: num('CONFIRMATIONS_ARBITRUM', 60),
      bitcoin: num('CONFIRMATIONS_BITCOIN', 2),
      polygon: num('CONFIRMATIONS_POLYGON', 64),
      bsc: num('CONFIRMATIONS_BSC', 20),
      litecoin: num('CONFIRMATIONS_LITECOIN', 4),
      dogecoin: num('CONFIRMATIONS_DOGECOIN', 6),
      cardano: num('CONFIRMATIONS_CARDANO', 15),
      monero: num('CONFIRMATIONS_MONERO', 10),
      // Solana uses the 'finalized' commitment level instead of a count.
    },

    pollSeconds: num('POLL_SECONDS', 15),

    coingeckoApiKey: process.env.COINGECKO_API_KEY ?? '',
    coingeckoPlan: (process.env.COINGECKO_API_PLAN === 'pro' ? 'pro' : 'demo') as 'demo' | 'pro',
    // TEST ONLY: fixed prices instead of live feeds, e.g. {"ethereum":3000,"usd-coin":1}. Refused on mainnet.
    devFixedPrices: (() => {
      const raw = process.env.DEV_FIXED_PRICES;
      if (!raw) return null;
      if (network === 'mainnet') throw new Error('DEV_FIXED_PRICES is for testing only and cannot be used on mainnet');
      return JSON.parse(raw) as Record<string, number>;
    })(),
    adminToken: env('ADMIN_TOKEN'),
    telegram: {
      botToken: process.env.TELEGRAM_BOT_TOKEN ?? '',
      chatId: process.env.TELEGRAM_CHAT_ID ?? '',
    },
  };
}

export type Config = ReturnType<typeof loadConfig>;
