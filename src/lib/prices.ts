import { assets } from '../data/assets';

export interface PriceInfo {
  usd: number;
  change24h: number;
}
export type PriceMap = Record<string, PriceInfo>; // keyed by coingeckoId

// Placeholder until the first live fetch lands: all zero, so nothing is quoted without live prices.
const fallback: PriceMap = {
  bitcoin: { usd: 0, change24h: 0 },
  ethereum: { usd: 0, change24h: 0 },
  solana: { usd: 0, change24h: 0 },
  tether: { usd: 0, change24h: 0 },
  'usd-coin': { usd: 0, change24h: 0 },
  binancecoin: { usd: 0, change24h: 0 },
  tron: { usd: 0, change24h: 0 },
  litecoin: { usd: 0, change24h: 0 },
  dogecoin: { usd: 0, change24h: 0 },
  'avalanche-2': { usd: 0, change24h: 0 },
  cardano: { usd: 0, change24h: 0 },
  monero: { usd: 0, change24h: 0 },
  'shiba-inu': { usd: 0, change24h: 0 },
  sui: { usd: 0, change24h: 0 },
  ripple: { usd: 0, change24h: 0 },
  dai: { usd: 0, change24h: 0 },
  'the-open-network': { usd: 0, change24h: 0 },
};

export async function fetchPrices(signal?: AbortSignal): Promise<PriceMap> {
  const ids = [...new Set(assets.map((a) => a.coingeckoId))].join(',');
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${ids}&vs_currencies=usd&include_24hr_change=true`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Price API ${res.status}`);
  const data = (await res.json()) as Record<string, { usd: number; usd_24h_change?: number }>;
  const out: PriceMap = { ...fallback };
  for (const [id, v] of Object.entries(data)) {
    out[id] = { usd: v.usd, change24h: v.usd_24h_change ?? 0 };
  }
  return out;
}

export const initialPrices = fallback;
