import type { Asset } from '../data/assets';
import type { PriceMap } from './prices';

export interface Quote {
  rate: number; // units of `to` per 1 `from`, after fee
  receive: number;
  sendUsd: number;
  receiveUsd: number;
  feePercent: number;
}

export function buildQuote(from: Asset, to: Asset, amount: number, prices: PriceMap, feePercent: number): Quote | null {
  const pf = prices[from.coingeckoId]?.usd;
  const pt = prices[to.coingeckoId]?.usd;
  if (!pf || !pt || !(amount > 0)) return null;
  const rate = (pf / pt) * (1 - feePercent / 100);
  const receive = amount * rate;
  return { rate, receive, sendUsd: amount * pf, receiveUsd: receive * pt, feePercent };
}

export function fmtAmount(n: number, maxDecimals: number): string {
  if (!isFinite(n)) return '0';
  const digits = n >= 1000 ? 2 : n >= 1 ? Math.min(6, maxDecimals) : maxDecimals;
  return n.toLocaleString('en-US', { maximumFractionDigits: digits });
}

// Tiny prices (e.g. SHIB at $0.000013) keep 3 significant digits instead of showing $0.00.
export const fmtUsd = (n: number) =>
  n > 0 && n < 0.01
    ? n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumSignificantDigits: 3 })
    : n.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: n < 1 ? 4 : 2 });
