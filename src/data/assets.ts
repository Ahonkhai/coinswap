export type NetworkId = 'bitcoin' | 'ethereum' | 'solana' | 'tron' | 'bsc' | 'litecoin' | 'dogecoin';

export interface Network {
  id: NetworkId;
  name: string;
  addressHint: string;
}

export interface Asset {
  key: string; // unique: symbol + network
  symbol: string;
  name: string;
  network: NetworkId;
  coingeckoId: string;
  color: string;
  decimals: number; // display precision
}

export const networks: Record<NetworkId, Network> = {
  bitcoin: { id: 'bitcoin', name: 'Bitcoin', addressHint: 'bc1… or 1… / 3…' },
  ethereum: { id: 'ethereum', name: 'Ethereum', addressHint: '0x…' },
  solana: { id: 'solana', name: 'Solana', addressHint: 'Base58 address' },
  tron: { id: 'tron', name: 'Tron', addressHint: 'T…' },
  bsc: { id: 'bsc', name: 'BNB Chain', addressHint: '0x…' },
  litecoin: { id: 'litecoin', name: 'Litecoin', addressHint: 'ltc1… or L… / M…' },
  dogecoin: { id: 'dogecoin', name: 'Dogecoin', addressHint: 'D…' },
};

export const assets: Asset[] = [
  { key: 'BTC', symbol: 'BTC', name: 'Bitcoin', network: 'bitcoin', coingeckoId: 'bitcoin', color: '#d9874c', decimals: 8 },
  { key: 'ETH', symbol: 'ETH', name: 'Ether', network: 'ethereum', coingeckoId: 'ethereum', color: '#7d8cf0', decimals: 8 },
  { key: 'SOL', symbol: 'SOL', name: 'Solana', network: 'solana', coingeckoId: 'solana', color: '#a77cf2', decimals: 6 },
  { key: 'USDT-ETH', symbol: 'USDT', name: 'Tether', network: 'ethereum', coingeckoId: 'tether', color: '#3fae8c', decimals: 2 },
  { key: 'USDT-TRX', symbol: 'USDT', name: 'Tether', network: 'tron', coingeckoId: 'tether', color: '#3fae8c', decimals: 2 },
  { key: 'USDC-ETH', symbol: 'USDC', name: 'USD Coin', network: 'ethereum', coingeckoId: 'usd-coin', color: '#4a8fe0', decimals: 2 },
  { key: 'USDC-SOL', symbol: 'USDC', name: 'USD Coin', network: 'solana', coingeckoId: 'usd-coin', color: '#4a8fe0', decimals: 2 },
  { key: 'BNB', symbol: 'BNB', name: 'BNB', network: 'bsc', coingeckoId: 'binancecoin', color: '#e8b93b', decimals: 6 },
  { key: 'TRX', symbol: 'TRX', name: 'Tron', network: 'tron', coingeckoId: 'tron', color: '#e0524a', decimals: 2 },
  { key: 'DOGE', symbol: 'DOGE', name: 'Dogecoin', network: 'dogecoin', coingeckoId: 'dogecoin', color: '#c9a640', decimals: 4 },
  { key: 'LTC', symbol: 'LTC', name: 'Litecoin', network: 'litecoin', coingeckoId: 'litecoin', color: '#9aa7b8', decimals: 6 },
];

export const assetByKey = (key: string) => assets.find((a) => a.key === key)!;
