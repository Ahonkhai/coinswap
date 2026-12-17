export type NetworkId =
  | 'bitcoin' | 'ethereum' | 'solana' | 'tron' | 'bsc' | 'litecoin' | 'dogecoin'
  | 'polygon' | 'arbitrum' | 'base' | 'avalanche' | 'cardano' | 'monero' | 'sui' | 'xrp' | 'ton';

export interface Network {
  id: NetworkId;
  name: string;
  tokenStandard?: string; // shown for tokens, e.g. "ERC-20"
  addressHint: string;
}

export interface Coin {
  id: string;
  symbol: string;
  name: string;
  coingeckoId: string;
  color: string;
  decimals: number;
  networks: NetworkId[]; // supported; first one is the default
  unavailable?: NetworkId[]; // listed but switched off for now
}

// One coin on one network: what the user actually sends or receives.
export interface Asset {
  key: string;
  coinId: string;
  symbol: string;
  name: string;
  network: NetworkId;
  coingeckoId: string;
  color: string;
  decimals: number;
}

export const networks: Record<NetworkId, Network> = {
  bitcoin: { id: 'bitcoin', name: 'Bitcoin', addressHint: 'bc1… or 1… / 3…' },
  ethereum: { id: 'ethereum', name: 'Ethereum', tokenStandard: 'ERC-20', addressHint: '0x…' },
  solana: { id: 'solana', name: 'Solana', addressHint: 'Base58 address' },
  tron: { id: 'tron', name: 'TRON', tokenStandard: 'TRC-20', addressHint: 'T…' },
  bsc: { id: 'bsc', name: 'BNB Chain', tokenStandard: 'BEP-20', addressHint: '0x…' },
  litecoin: { id: 'litecoin', name: 'Litecoin', addressHint: 'ltc1… or L… / M…' },
  dogecoin: { id: 'dogecoin', name: 'Dogecoin', addressHint: 'D…' },
  polygon: { id: 'polygon', name: 'Polygon', addressHint: '0x…' },
  arbitrum: { id: 'arbitrum', name: 'Arbitrum', addressHint: '0x…' },
  base: { id: 'base', name: 'Base', addressHint: '0x…' },
  avalanche: { id: 'avalanche', name: 'Avalanche C-Chain', addressHint: '0x…' },
  cardano: { id: 'cardano', name: 'Cardano', addressHint: 'addr1…' },
  monero: { id: 'monero', name: 'Monero', addressHint: '4… or 8…' },
  sui: { id: 'sui', name: 'Sui', addressHint: '0x… (64 hex)' },
  xrp: { id: 'xrp', name: 'XRP Ledger', addressHint: 'r…' },
  ton: { id: 'ton', name: 'TON', addressHint: 'UQ… / EQ…' },
};

export const coins: Coin[] = [
  { id: 'btc', symbol: 'BTC', name: 'Bitcoin', coingeckoId: 'bitcoin', color: '#d9874c', decimals: 8, networks: ['bitcoin'] },
  { id: 'ada', symbol: 'ADA', name: 'Cardano', coingeckoId: 'cardano', color: '#3d6fd9', decimals: 4, networks: ['cardano'] },
  { id: 'dai', symbol: 'DAI', name: 'Dai', coingeckoId: 'dai', color: '#f5ac37', decimals: 2, networks: ['ethereum'] },
  { id: 'doge', symbol: 'DOGE', name: 'Dogecoin', coingeckoId: 'dogecoin', color: '#c9a640', decimals: 4, networks: ['dogecoin'] },
  { id: 'eth', symbol: 'ETH', name: 'Ethereum', coingeckoId: 'ethereum', color: '#7d8cf0', decimals: 8, networks: ['ethereum', 'arbitrum'] },
  { id: 'gram', symbol: 'GRAM', name: 'Gram', coingeckoId: 'the-open-network', color: '#30a1f5', decimals: 4, networks: ['ton'] },
  { id: 'ltc', symbol: 'LTC', name: 'Litecoin', coingeckoId: 'litecoin', color: '#9aa7b8', decimals: 6, networks: ['litecoin'] },
  { id: 'xmr', symbol: 'XMR', name: 'Monero', coingeckoId: 'monero', color: '#f26822', decimals: 6, networks: ['monero'] },
  { id: 'shib', symbol: 'SHIB', name: 'Shiba Inu', coingeckoId: 'shiba-inu', color: '#e5733a', decimals: 2, networks: ['ethereum'] },
  { id: 'sol', symbol: 'SOL', name: 'Solana', coingeckoId: 'solana', color: '#a77cf2', decimals: 6, networks: ['solana'] },
  { id: 'sui', symbol: 'SUI', name: 'Sui', coingeckoId: 'sui', color: '#4da2ff', decimals: 4, networks: ['sui'] },
  { id: 'usdt', symbol: 'USDT', name: 'Tether', coingeckoId: 'tether', color: '#26a17b', decimals: 2, networks: ['ethereum', 'tron', 'bsc', 'solana', 'polygon', 'arbitrum', 'ton'] },
  { id: 'usdc', symbol: 'USDC', name: 'USD Coin', coingeckoId: 'usd-coin', color: '#2775ca', decimals: 6, networks: ['solana', 'ethereum', 'polygon', 'arbitrum'], unavailable: ['tron', 'bsc', 'ton'] },
  { id: 'xrp', symbol: 'XRP', name: 'XRP', coingeckoId: 'ripple', color: '#8a96a8', decimals: 4, networks: ['xrp'] },
];

// The coin's home chain is the network it is native to; anywhere else it is a token.
export const native: Partial<Record<string, NetworkId>> = {
  btc: 'bitcoin', ada: 'cardano', doge: 'dogecoin', eth: 'ethereum', gram: 'ton',
  ltc: 'litecoin', xmr: 'monero', sol: 'solana', sui: 'sui', xrp: 'xrp',
};

export const assets: Asset[] = coins.flatMap((c) =>
  c.networks.map((n, i) => ({
    key: i === 0 ? c.symbol : `${c.symbol}-${n}`,
    coinId: c.id,
    symbol: c.symbol,
    name: c.name,
    network: n,
    coingeckoId: c.coingeckoId,
    color: c.color,
    decimals: c.decimals,
  })),
);

// Smallest unit each coin can be split into on-chain (USDC 6, ETH 18…).
// Amounts are never shown with more digits than this.
const chainDecimals: Record<string, number> = {
  btc: 8, ada: 6, dai: 18, doge: 8, eth: 18, gram: 9, ltc: 8, xmr: 12, shib: 18, sol: 9, sui: 9, usdt: 6, usdc: 6, xrp: 6,
};
export const chainDecimalsOf = (coinId: string) => chainDecimals[coinId] ?? 8;

export const assetByKey = (key: string) => assets.find((a) => a.key === key)!;
export const coinById = (id: string) => coins.find((c) => c.id === id)!;
export const assetFor = (coinId: string, network: NetworkId) => assets.find((a) => a.coinId === coinId && a.network === network)!;

/** "Solana", "Ethereum (ERC-20)", "TRON (TRC-20)" */
export function networkName(coinId: string, network: NetworkId) {
  const n = networks[network];
  const isToken = native[coinId] !== network && n.tokenStandard;
  return `${n.name}${isToken ? ` (${n.tokenStandard})` : ''}`;
}

/** "Solana network", "Ethereum (ERC-20) network" */
export const networkLabel = (coinId: string, network: NetworkId) => `${networkName(coinId, network)} network`;
