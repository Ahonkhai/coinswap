import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromUnits, toUnits, usdToUnits } from '../src/amount.js';
import { computeQuote } from '../src/quote.js';
import { assetsFor } from '../src/assets.js';

const A = assetsFor('mainnet');
const eth = A.find((a) => a.id === 'eth:ethereum')!;
const usdc = A.find((a) => a.id === 'usdc:ethereum')!;
const btc = A.find((a) => a.id === 'btc:bitcoin')!;

test('decimal ↔ base units are exact; extra digits are truncated, never rounded up', () => {
  assert.equal(toUnits('1.5', 18), 1_500_000_000_000_000_000n);
  assert.equal(toUnits('0.00000001', 8), 1n);
  assert.equal(toUnits('0.123456789', 6), 123_456n);
  assert.equal(fromUnits(1_500_000n, 6), '1.5');
  assert.equal(fromUnits(1n, 18), '0.000000000000000001');
  assert.equal(fromUnits(0n, 8), '0');
  assert.throws(() => toUnits('-1', 6));
  assert.throws(() => toUnits('1e5', 6));
  assert.throws(() => toUnits('abc', 6));
});

test('USD → units rounds down', () => {
  assert.equal(usdToUnits(100, 6, 1), 100_000_000n);
  assert.equal(usdToUnits(3000, 18, 3000), 1_000_000_000_000_000_000n);
  assert.equal(usdToUnits(1, 8, 3), 33_333_333n); // 0.333… BTC-units, rounded down
});

test('quote: fee rounds up, receive rounds down, limits enforced', () => {
  const q = computeQuote({ from: eth, to: usdc, sendUnits: toUnits('1', 18), fromUsd: 3000, toUsd: 1, feePercent: 0.3, minUsd: 10, maxUsd: 100_000 });
  assert.ok(q.ok);
  if (q.ok) {
    assert.equal(q.grossUnits, 3_000_000_000n);
    assert.equal(q.feeUnits, 9_000_000n);
    assert.equal(q.receiveUnits, 2_991_000_000n);
  }
  const fee = computeQuote({ from: eth, to: usdc, sendUnits: toUnits('1', 18), fromUsd: 3000, toUsd: 1, feePercent: 0.3, minUsd: 10, maxUsd: 100_000, networkFeeUnits: 2_500_000n });
  assert.ok(fee.ok && fee.receiveUnits === 2_988_500_000n, 'network fee deducted');

  const small = computeQuote({ from: btc, to: usdc, sendUnits: 1_000n, fromUsd: 50_000, toUsd: 1, feePercent: 0.3, minUsd: 10, maxUsd: 100_000 });
  assert.ok(!small.ok && small.reason === 'too_small');
  const big = computeQuote({ from: btc, to: usdc, sendUnits: toUnits('3', 8), fromUsd: 50_000, toUsd: 1, feePercent: 0.3, minUsd: 10, maxUsd: 100_000 });
  assert.ok(!big.ok && big.reason === 'too_large' && big.limitUnits === 200_000_000n);
  const eaten = computeQuote({ from: eth, to: usdc, sendUnits: toUnits('0.004', 18), fromUsd: 3000, toUsd: 1, feePercent: 0.3, minUsd: 10, maxUsd: 100_000, networkFeeUnits: 20_000_000n });
  assert.ok(!eaten.ok && eaten.reason === 'fee_exceeds_amount');
});
