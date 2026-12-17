import type { Asset } from './assets.js';
import { fromUnits, unitsToUsd, usdToUnits } from './amount.js';

export interface QuoteInput {
  from: Asset;
  to: Asset;
  sendUnits: bigint;
  fromUsd: number;
  toUsd: number;
  feePercent: number;
  minUsd: number;
  maxUsd: number;
  /** Estimated network fee for the payout, in base units of `to` (deducted). */
  networkFeeUnits?: bigint;
}

export type QuoteResult =
  | { ok: true; sendUsd: number; grossUnits: bigint; feeUnits: bigint; networkFeeUnits: bigint; receiveUnits: bigint; rate: string }
  | { ok: false; reason: 'too_small' | 'too_large' | 'fee_exceeds_amount'; sendUsd: number; limitUnits?: bigint };

/**
 * Floating-rate quote: value the deposit in USD, convert to the receive coin,
 * take the swap fee and the payout network fee. Everything rounds DOWN.
 */
export function computeQuote(q: QuoteInput): QuoteResult {
  const sendUsd = unitsToUsd(q.sendUnits, q.from.decimals, q.fromUsd);
  if (sendUsd < q.minUsd) return { ok: false, reason: 'too_small', sendUsd, limitUnits: usdToUnits(q.minUsd, q.from.decimals, q.fromUsd) + 1n };
  if (sendUsd > q.maxUsd) return { ok: false, reason: 'too_large', sendUsd, limitUnits: usdToUnits(q.maxUsd, q.from.decimals, q.fromUsd) };

  const grossUnits = usdToUnits(sendUsd, q.to.decimals, q.toUsd);
  // fee rounds UP (so the customer amount rounds down)
  const feeBps = BigInt(Math.round(q.feePercent * 100)); // 0.3% → 30 bps
  const feeUnits = (grossUnits * feeBps + 9_999n) / 10_000n;
  const networkFeeUnits = q.networkFeeUnits ?? 0n;
  const receiveUnits = grossUnits - feeUnits - networkFeeUnits;
  if (receiveUnits <= 0n) return { ok: false, reason: 'fee_exceeds_amount', sendUsd };

  // display rate: receive per 1 send, after the swap fee (before network fee)
  const rate = (q.fromUsd / q.toUsd) * (1 - q.feePercent / 100);
  return { ok: true, sendUsd, grossUnits, feeUnits, networkFeeUnits, receiveUnits, rate: rate.toPrecision(12) };
}

export const fmt = (units: bigint, asset: Asset) => fromUnits(units, asset.decimals);
