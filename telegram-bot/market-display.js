import { assets } from './assets.js';
import { routesFor } from './bot/networks.mjs';

const wholeDollars = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export const priceTime = (time) => new Date(time).toISOString().slice(11, 19) + ' UTC';
export const rateText = (q) => `1 ${q.from} ≈ ${q.rate} ${q.to}`;

export const depositNetwork = (symbol) =>
  routesFor[symbol].length > 1
    ? `${assets[symbol].network} + ${routesFor[symbol].length - 1} more`
    : assets[symbol].network;

// No coercion: an unavailable valuation is not zero, and never a value to feed to Intl.
export function fiatEstimate(cents) {
  if (typeof cents !== 'bigint' || cents < 0n) return '—';
  return `≈ $${wholeDollars.format(cents / 100n)}.${String(cents % 100n).padStart(2, '0')}`;
}
