import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { scanBatch } from '../bot/scan-batch.mjs';
test('independent chains overlap; shared Arbitrum providers never do; one pause between adjacent orders only', async () => {
  const orders = ['USDC_ARB', 'ETH_ARB', 'ARB', 'BTC', 'SOL', 'XMR'].map((network) => ({ network }));
  let active = 0,
    peak = 0,
    arb = false,
    pauses = 0;
  const ran = [];
  await scanBatch(
    orders,
    async ({ network }) => {
      const shared = network.includes('ARB');
      if (shared) {
        assert.equal(arb, false);
        arb = true;
      }
      peak = Math.max(peak, ++active);
      await sleep(1);
      active--;
      ran.push(network);
      if (shared) arb = false;
    },
    async (ms) => {
      assert.equal(ms, 1000);
      pauses++;
    },
    new AbortController().signal,
  );
  assert.deepEqual(ran.sort(), orders.map((o) => o.network).sort());
  assert.equal(peak, 3);
  assert.equal(pauses, 2);
});
