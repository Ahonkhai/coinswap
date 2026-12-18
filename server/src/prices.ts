import type { Asset } from './assets.js';

export interface PriceCheck {
  usd: number; // primary price (CoinGecko)
  at: number; // when it was fetched
  crossCheck: 'ok' | 'unavailable' | 'mismatch';
  deviationPercent?: number;
}

type Fetch = typeof fetch;

/**
 * Server-side prices. The payout amount is always computed here, never
 * taken from the browser. CoinGecko is the primary source; Coinbase spot is
 * an independent cross-check so a bad or manipulated feed cannot trigger an
 * oversized automatic payout. Stablecoins are cross-checked against $1.
 */
export class Prices {
  private cache = new Map<string, { usd: number; at: number }>();

  constructor(
    private opts: { coingeckoApiKey?: string; coingeckoPlan?: 'demo' | 'pro'; maxAgeMs?: number; maxDeviationPercent: number; fixed?: Record<string, number> | null },
    private fetchFn: Fetch = fetch,
  ) {}

  /** Current USD price of each coingecko id (cached for maxAgeMs). */
  async primary(ids: string[]): Promise<Record<string, number>> {
    if (this.opts.fixed) {
      // Test-only fixed prices (config refuses them on mainnet).
      const out: Record<string, number> = {};
      for (const id of ids) {
        if (!this.opts.fixed[id]) throw new Error(`No price for ${id}`);
        out[id] = this.opts.fixed[id];
      }
      return out;
    }
    const maxAge = this.opts.maxAgeMs ?? 20_000;
    const now = Date.now();
    const missing = ids.filter((id) => !(this.cache.get(id) && now - this.cache.get(id)!.at < maxAge));
    if (missing.length) {
      // A free "Demo" key uses the public API with its own header; a paid plan uses pro-api.
      const key = this.opts.coingeckoApiKey;
      const pro = !!key && this.opts.coingeckoPlan === 'pro';
      const base = pro ? 'https://pro-api.coingecko.com/api/v3' : 'https://api.coingecko.com/api/v3';
      const headers: Record<string, string> = key ? { [pro ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key']: key } : {};
      const url = `${base}/simple/price?ids=${[...new Set(missing)].join(',')}&vs_currencies=usd`;
      const res = await this.fetchFn(url, { headers, signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`CoinGecko ${res.status}`);
      const data = (await res.json()) as Record<string, { usd?: number }>;
      for (const id of missing) {
        const usd = data[id]?.usd;
        if (typeof usd === 'number' && usd > 0) this.cache.set(id, { usd, at: now });
      }
    }
    const out: Record<string, number> = {};
    for (const id of ids) {
      const c = this.cache.get(id);
      if (!c) throw new Error(`No price for ${id}`);
      out[id] = c.usd;
    }
    return out;
  }

  private async coinbase(pair: string): Promise<number | null> {
    try {
      const res = await this.fetchFn(`https://api.coinbase.com/v2/prices/${pair}/spot`, { signal: AbortSignal.timeout(6000) });
      if (!res.ok) return null;
      const data = (await res.json()) as { data?: { amount?: string } };
      const n = Number(data.data?.amount);
      return n > 0 ? n : null;
    } catch {
      return null;
    }
  }

  /** Fresh price plus an independent cross-check, used before every payout. */
  async checked(asset: Asset): Promise<PriceCheck> {
    const { [asset.coingeckoId]: usd } = await this.primary([asset.coingeckoId]);
    if (this.opts.fixed) return { usd, at: Date.now(), crossCheck: 'ok' };
    const at = this.cache.get(asset.coingeckoId)!.at;
    const second = asset.stable ? 1 : asset.coinbase ? await this.coinbase(asset.coinbase) : null;
    if (second === null) return { usd, at, crossCheck: 'unavailable' };
    const deviationPercent = (Math.abs(usd - second) / second) * 100;
    return { usd, at, deviationPercent, crossCheck: deviationPercent <= this.opts.maxDeviationPercent ? 'ok' : 'mismatch' };
  }
}
