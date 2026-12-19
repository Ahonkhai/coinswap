import { loadConfig } from '../src/config.js';
import { Prices } from '../src/prices.js';

// Well-known BIP-39 test phrase. Never holds real funds.
export const TEST_MNEMONIC = 'test test test test test test test test test test test junk';

const setByTests = new Set<string>();

export function testConfig(overrides: Record<string, string> = {}) {
  // Start every test from a clean slate: settings from a previous test must not leak in.
  for (const k of setByTests) delete process.env[k];
  setByTests.clear();
  const env = {
    NETWORK: 'testnet',
    HOT_WALLET_MNEMONIC: TEST_MNEMONIC,
    ADMIN_TOKEN: 'admin-secret-for-tests',
    DB_PATH: ':memory:',
    MIN_SWAP_USD: '10',
    MAX_SWAP_USD: '100000',
    // The tests swap more than the careful production defaults ($250 / $2,000) allow automatically.
    MAX_PAYOUT_USD: '100000',
    DAILY_PAYOUT_USD: '250000',
    ...overrides,
  };
  for (const [k, v] of Object.entries(env)) {
    process.env[k] = v;
    setByTests.add(k);
  }
  return loadConfig();
}

/** Fake price feeds: CoinGecko answers `usd`; Coinbase answers `coinbase` (or fails). */
export function fakePrices(usd: Record<string, number>, coinbase: Record<string, number | null> = {}, maxDeviationPercent = 2) {
  const fetchFn = (async (url: string | URL) => {
    const u = String(url);
    if (u.includes('coingecko')) {
      const ids = new URL(u).searchParams.get('ids')!.split(',');
      return new Response(JSON.stringify(Object.fromEntries(ids.filter((i) => usd[i]).map((i) => [i, { usd: usd[i] }]))), { headers: { 'content-type': 'application/json' } });
    }
    const pair = u.match(/prices\/([A-Z]+-USD)\/spot/)?.[1];
    const v = pair ? coinbase[pair] : null;
    if (v === null || v === undefined) return new Response('nope', { status: 503 });
    return new Response(JSON.stringify({ data: { amount: String(v) } }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return new Prices({ maxDeviationPercent, maxAgeMs: 0 }, fetchFn);
}

export const silentAlerts = () => {
  const sent: string[] = [];
  return { sent, send: async (t: string) => void sent.push(t) } as unknown as import('../src/alerts.js').Alerts & { sent: string[] };
};
