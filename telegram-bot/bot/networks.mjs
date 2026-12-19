// [FBP] fbp-backend · Every deposit route a customer can send on. The key is also the id of its watcher in
// bot/watchers.mjs. `family` is the vault key family that issues the address: routes that share one (the EVM
// chains, the Solana tokens) get the same address format but still one fresh address per order. `settles` is how
// long a detected deposit takes to be credited.
const route = (asset, label, family, settles) => ({ asset, label, family, settles });

export const routes = {
  TRC20: route('USDT', 'TRON (TRC-20)', 'tron', 'about a minute'),
  ERC20: route('USDT', 'Ethereum (ERC-20)', 'evm', 'about 3 minutes'),
  BEP20: route('USDT', 'BNB Chain (BEP-20)', 'evm', 'under a minute'),
  SPL: route('USDT', 'Solana', 'solana', 'under a minute'),
  USDT_TON: route('USDT', 'TON', 'ton', 'a few seconds'),
  POLYGON: route('USDT', 'Polygon', 'evm', 'about 4 minutes'),
  ARB: route('USDT', 'Arbitrum', 'evm', 'about 2 minutes'),
  USDC: route('USDC', 'Solana', 'solana', 'under a minute'),
  USDC_E: route('USDC', 'Ethereum (ERC-20)', 'evm', 'about 3 minutes'),
  USDC_POLYGON: route('USDC', 'Polygon', 'evm', 'about 4 minutes'),
  USDC_ARB: route('USDC', 'Arbitrum', 'evm', 'about 2 minutes'),
  SOL: route('SOL', 'Solana', 'solana', 'under a minute'),
  ETH: route('ETH', 'Ethereum', 'evm', 'about 3 minutes'),
  ETH_ARB: route('ETH', 'Arbitrum', 'evm', 'about 2 minutes'),
  GRAM: route('GRAM', 'TON', null, 'a few seconds'),
  BTC: route('BTC', 'Bitcoin', 'btc', 'about 20 minutes'),
  LTC: route('LTC', 'Litecoin', 'ltc', 'about 15 minutes'),
  DOGE: route('DOGE', 'Dogecoin', 'doge', 'about 20 minutes'),
  XRP: route('XRP', 'XRP Ledger', 'xrp', 'a few seconds'),
  ADA: route('ADA', 'Cardano', 'ada', 'about a minute'),
  XMR: route('XMR', 'Monero', 'xmr', 'about 20 minutes'),
  SHIB: route('SHIB', 'Ethereum (ERC-20)', 'evm', 'about 3 minutes'),
  DAI: route('DAI', 'Ethereum (ERC-20)', 'evm', 'about 3 minutes'),
  SUI: route('SUI', 'Sui', 'sui', 'a few seconds'),
};

// Routes credited from the address balance alone, because the chain has no keyless list of incoming payments.
// Money moved out before it is credited would never be counted, so the owner is told to leave it until then.
export const balanceOnly = new Set(['ETH', 'ETH_ARB', 'ADA', 'USDT_TON', 'SUI']);

// Routes per send coin, in menu order. A coin with one route skips the network question.
export const routesFor = Object.create(null);
for (const [id, route] of Object.entries(routes)) (routesFor[route.asset] ??= []).push({ id, ...route });

// Visible, but never accepted by the desk: Circle does not issue native USDC on these networks.
export const unavailableNetworks = { USDC: ['TRON (TRC-20)', 'BNB Chain (BEP-20)', 'TON'] };

// The smallest deposit a route accepts, in the coin's own units, where the chain itself sets one: an XRP address
// only exists once it holds the 1 XRP reserve, and Cardano refuses outputs under about 1 ADA.
export const floors = { XRP: '1', ADA: '1' };
