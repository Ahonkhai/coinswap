import { endpoints, instruments } from './market.js';
import { MAX_AGE } from './quote-settings.js';

const owns = (object, key) => typeof key === 'string' && Object.prototype.hasOwnProperty.call(object, key);
export const fresh = (row, now) =>
  Number.isSafeInteger(row.time) && row.time > 0 && row.time <= now && now - row.time < MAX_AGE;

// One observation per provider/asset. A failed or partial refresh may preserve its
// previous observation, never its freshness. Return only public fields, in wire format.
export function mergeRows(previous, incoming, now) {
  const byKey = new Map();
  function add(row, cached) {
    if (!row || !owns(instruments, row.symbol) || !owns(endpoints, row.source) || !fresh(row, now)) return;
    const price = typeof row.price === 'bigint' ? String(row.price) : row.price;
    if (typeof price !== 'string' || !/^[1-9]\d{0,47}$/.test(price)) return;
    const key = `${row.source}/${row.symbol}`;
    const seen = byKey.get(key);
    if (seen && seen.time > row.time) return;
    const sample = {
      source: row.source,
      symbol: row.symbol,
      price,
      time: row.time,
      change: Number.isFinite(row.change) ? row.change : null,
    };
    if (cached || row.cached === true) sample.cached = true;
    byKey.set(key, sample);
  }
  for (const row of previous) add(row, true);
  for (const row of incoming) add(row, false);
  return [...byKey.values()];
}
