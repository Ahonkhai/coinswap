import type { NetworkMode } from './config.js';

export type EvmChain = 'ethereum' | 'arbitrum' | 'polygon' | 'bsc';
export type Chain = EvmChain | 'bitcoin' | 'litecoin' | 'dogecoin' | 'solana' | 'tron' | 'xrp' | 'sui' | 'ton' | 'cardano' | 'monero';
export const EVM_CHAINS: EvmChain[] = ['ethereum', 'arbitrum', 'polygon', 'bsc'];
export const isEvm = (c: Chain): c is EvmChain => (EVM_CHAINS as string[]).includes(c);

/** One coin on one network. `id` is "<coin>:<network>", matching the website's coin ids and network names. */
export interface Asset {
  id: string;
  coin: string; // website coin id: eth, usdt, usdc, btc, sol, doge, ltc, shib, dai, …
  symbol: string;
  chain: Chain;
  decimals: number;
  coingeckoId: string;
  /** ERC-20 contract address or SPL mint; undefined for the chain's native coin. */
  token?: string;
  /** Coinbase spot ticker used to cross-check the price; omitted for stablecoins. */
  coinbase?: string;
  stable?: boolean;
  /** Only used to pay network fees (e.g. POL, BNB); not offered on the website. */
  gasOnly?: boolean;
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
  // --- More Ethereum tokens ---
  {
    coin: 'shib', symbol: 'SHIB', chain: 'ethereum', decimals: 18, coingeckoId: 'shiba-inu', coinbase: 'SHIB-USD',
    token: { mainnet: '0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE' },
  },
  {
    coin: 'dai', symbol: 'DAI', chain: 'ethereum', decimals: 18, coingeckoId: 'dai', stable: true,
    token: { mainnet: '0x6B175474E89094C44Da98b954EedeAC495271d0F' },
  },
  // --- Polygon (POL pays the gas) ---
  { coin: 'pol', symbol: 'POL', chain: 'polygon', decimals: 18, coingeckoId: 'polygon-ecosystem-token', coinbase: 'POL-USD', gasOnly: true },
  {
    coin: 'usdt', symbol: 'USDT', chain: 'polygon', decimals: 6, coingeckoId: 'tether', stable: true,
    token: { mainnet: '0xc2132D05D31c914a87C6611C10748AEb04B58e8F' },
  },
  {
    coin: 'usdc', symbol: 'USDC', chain: 'polygon', decimals: 6, coingeckoId: 'usd-coin', stable: true,
    token: { mainnet: '0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359' },
  },
  // --- BNB Chain (BNB pays the gas). Note: USDT has 18 decimals here, not 6. ---
  { coin: 'bnb', symbol: 'BNB', chain: 'bsc', decimals: 18, coingeckoId: 'binancecoin', coinbase: 'BNB-USD', gasOnly: true },
  {
    coin: 'usdt', symbol: 'USDT', chain: 'bsc', decimals: 18, coingeckoId: 'tether', stable: true,
    token: { mainnet: '0x55d398326f99059fF775485246999027B3197955' },
  },
  // --- TRON (TRX pays the energy/bandwidth fees) ---
  { coin: 'trx', symbol: 'TRX', chain: 'tron', decimals: 6, coingeckoId: 'tron', gasOnly: true },
  {
    coin: 'usdt', symbol: 'USDT', chain: 'tron', decimals: 6, coingeckoId: 'tether', stable: true,
    token: { mainnet: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t' },
  },
  // --- XRP Ledger (deposits use destination tags) and Sui ---
  { coin: 'xrp', symbol: 'XRP', chain: 'xrp', decimals: 6, coingeckoId: 'ripple', coinbase: 'XRP-USD' },
  { coin: 'sui', symbol: 'SUI', chain: 'sui', decimals: 9, coingeckoId: 'sui', coinbase: 'SUI-USD' },
  // --- TON: Gram is the renamed Toncoin (June 2026); CoinGecko kept its id. No Coinbase cross-check. ---
  { coin: 'gram', symbol: 'GRAM', chain: 'ton', decimals: 9, coingeckoId: 'the-open-network' },
  // --- Cardano ---
  { coin: 'ada', symbol: 'ADA', chain: 'cardano', decimals: 6, coingeckoId: 'cardano', coinbase: 'ADA-USD' },
  // --- Monero (through monero-wallet-rpc) ---
  { coin: 'xmr', symbol: 'XMR', chain: 'monero', decimals: 12, coingeckoId: 'monero' },
  // --- Bitcoin family ---
  { coin: 'ltc', symbol: 'LTC', chain: 'litecoin', decimals: 8, coingeckoId: 'litecoin', coinbase: 'LTC-USD' },
  { coin: 'doge', symbol: 'DOGE', chain: 'dogecoin', decimals: 8, coingeckoId: 'dogecoin', coinbase: 'DOGE-USD' },
];

/**
 * Assets available on this network. A token without a contract on the
 * selected network (e.g. USDT on testnets) is simply left out.
 * Extra/override token contracts can be given as TOKEN_<COIN>_<CHAIN>=address,
 * e.g. TOKEN_USDC_ETHEREUM=0x… for a local test token.
 */
export function assetsFor(network: NetworkMode, enabledChains?: Chain[]): Asset[] {
  const out: Asset[] = [];
  for (const d of DEFS) {
    if (enabledChains && !enabledChains.includes(d.chain)) continue;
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
