// [FBP] fbp-backend · Providers on one chain are shared by its token and native routes. Keep their
// scans sequential and spaced, but don't make an independent chain wait behind a slow provider.
import { chains } from './evm-watch.mjs';
import { routes } from './networks.mjs';
export async function scanBatch(orders, check, pause, signal) {
  const groups = Map.groupBy(orders, (o) => chains[o.network]?.name ?? routes[o.network].family ?? o.network);
  const pending = groups.values();
  async function worker() {
    for (const group of pending) {
      for (const [i, order] of group.entries()) {
        if (signal.aborted) return;
        if (i) await pause(1000);
        if (!signal.aborted) await check(order);
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, groups.size) }, worker));
}
