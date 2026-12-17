import { assets } from '../data/assets';

export interface PriceInfo {
  usd: number;
  change24h: number;
}
export type PriceMap = Record<string, PriceInfo>; // keyed by coingeckoId

const allIds = [...new Set(assets.map((a) => a.coingeckoId))];

// Placeholder until the first live fetch lands: all zero, so nothing is quoted without live prices.
export const initialPrices: PriceMap = Object.fromEntries(allIds.map((id) => [id, { usd: 0, change24h: 0 }]));

/**
 * Fetch current USD prices. Pass `ids` to check only those coins (e.g. the
 * selected pair); otherwise every listed coin is fetched. Returns only the
 * coins it fetched, so callers merge it into what they already have.
 */
export async function fetchPrices(ids: string[] = allIds, signal?: AbortSignal): Promise<PriceMap> {
  const url = `https://api.coingecko.com/api/v3/simple/price?ids=${[...new Set(ids)].join(',')}&vs_currencies=usd&include_24hr_change=true`;
  const res = await fetch(url, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error(`Price API ${res.status}`);
  const data = (await res.json()) as Record<string, { usd?: number; usd_24h_change?: number }>;
  const out: PriceMap = {};
  for (const [id, v] of Object.entries(data)) {
    if (typeof v.usd === 'number') out[id] = { usd: v.usd, change24h: v.usd_24h_change ?? 0 };
  }
  return out;
}
