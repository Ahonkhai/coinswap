import type { NetworkMode } from './config.js';

export type Chain = 'ethereum' | 'arbitrum' | 'bitcoin' | 'solana';
export const EVM_CHAINS = ['ethereum', 'arbitrum'] as const;
export const isEvm = (c: Chain): c is 'ethereum' | 'arbitrum' => c === 'ethereum' || c === 'arbitrum';

/** One coin on one network. `id` is "<coin>:<network>", matching the website's coin ids and network names. */
export interface Asset {
  id: string;
  coin: string; // website coin id: eth, usdt, usdc, btc, sol
  symbol: string;
  chain: Chain;
  decimals: number;
  coingeckoId: string;
  /** ERC-20 contract address or SPL mint; undefined for the chain's native coin. */
  token?: string;
  /** Coinbase spot ticker used to cross-check the price; omitted for stablecoins. */
  coinbase?: string;
  stable?: boolean;
}

type Def = Omit<Asset, 'id' | 'token'> & { token?: { mainnet?: string; testnet?: string } };

const DEFS: Def[] = [
  { coin: 'eth', symbol: 'ETH', chain: 'ethereum', decimals: 18, coingeckoId: 'ethereum', coinbase: 'ETH-USD' },
  { coin: 'eth', symbol: 'ETH', chain: 'arbitrum', decimals: 18, coingeckoId: 'ethereum', coinbase: 'ETH-USD' },
  {
    coin: 'usdt', symbol: 'USDT', chain: 'ethereum', decimals: 6, coingeckoId: 'tether', stable: true,
    token: { mainnet: '0xdAC17F958D2ee523a2206206994597C13D831ec7' },
  },
  {
    coin: 'usdt', symbol: 'USDT', chain: 'arbitrum', decimals: 6, coingeckoId: 'tether', stable: true,
    token: { mainnet: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9' },
  },
  {
    coin: 'usdc', symbol: 'USDC', chain: 'ethereum', decimals: 6, coingeckoId: 'usd-coin', stable: true,
    token: { mainnet: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', testnet: '0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238' },
  },
  {
    coin: 'usdc', symbol: 'USDC', chain: 'arbitrum', decimals: 6, coingeckoId: 'usd-coin', stable: true,
    token: { mainnet: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', testnet: '0x75faf114eafb1BDbe2F0316DF893fd58CE46AA4d' },
  },
  { coin: 'btc', symbol: 'BTC', chain: 'bitcoin', decimals: 8, coingeckoId: 'bitcoin', coinbase: 'BTC-USD' },
  { coin: 'sol', symbol: 'SOL', chain: 'solana', decimals: 9, coingeckoId: 'solana', coinbase: 'SOL-USD' },
  {
    coin: 'usdc', symbol: 'USDC', chain: 'solana', decimals: 6, coingeckoId: 'usd-coin', stable: true,
    token: { mainnet: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', testnet: '4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU' },
  },
  {
    coin: 'usdt', symbol: 'USDT', chain: 'solana', decimals: 6, coingeckoId: 'tether', stable: true,
    token: { mainnet: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB' },
  },
];

/**
 * Assets available on this network. A token without a contract on the
 * selected network (e.g. USDT on testnets) is simply left out.
 * Extra/override token contracts can be given as TOKEN_<COIN>_<CHAIN>=address,
 * e.g. TOKEN_USDC_ETHEREUM=0x… for a local test token.
 */
export function assetsFor(network: NetworkMode): Asset[] {
  const out: Asset[] = [];
  for (const d of DEFS) {
    const override = process.env[`TOKEN_${d.coin.toUpperCase()}_${d.chain.toUpperCase()}`];
    const token = override || d.token?.[network];
    if (d.token && !token) continue;
    const { token: _t, ...rest } = d;
    out.push({ ...rest, id: `${d.coin}:${d.chain}`, ...(token ? { token } : {}) });
  }
  return out;
}

export function nativeAssetOf(assets: Asset[], chain: Chain): Asset {
  const a = assets.find((x) => x.chain === chain && !x.token);
  if (!a) throw new Error(`No native asset for ${chain}`);
  return a;
}
