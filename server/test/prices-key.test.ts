// CoinGecko keys: a free Demo key goes to the public API with the demo header; a paid key to pro-api.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Prices } from '../src/prices.js';

function capture() {
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    seen.push({ url: String(url), headers: (init?.headers ?? {}) as Record<string, string> });
    return Response.json({ bitcoin: { usd: 50000 } });
  }) as typeof fetch;
  return { seen, fetchFn };
}

test('demo key (default), pro key, and no key each use the right endpoint and header', async () => {
  for (const [opts, host, header] of [
    [{ coingeckoApiKey: 'CG-demo' }, 'https://api.coingecko.com/', 'x-cg-demo-api-key'],
    [{ coingeckoApiKey: 'CG-paid', coingeckoPlan: 'pro' as const }, 'https://pro-api.coingecko.com/', 'x-cg-pro-api-key'],
    [{}, 'https://api.coingecko.com/', null],
  ] as const) {
    const { seen, fetchFn } = capture();
    const p = new Prices({ ...opts, maxDeviationPercent: 2 }, fetchFn);
    assert.equal((await p.primary(['bitcoin'])).bitcoin, 50000);
    assert.ok(seen[0].url.startsWith(host), seen[0].url);
    if (header) assert.equal(seen[0].headers[header], opts.coingeckoApiKey);
    else assert.deepEqual(seen[0].headers, {});
  }
});
