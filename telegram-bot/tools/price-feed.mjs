// [FBP] fbp-backend · A process-owned feed. Reading the snapshot never schedules provider I/O.
import { fetchMarket } from '../market.js';
import { REFRESH } from '../quote-settings.js';
import { mergeRows } from '../market-snapshot.js';

export function startFeed(load = fetchMarket) {
  let rows = [],
    timer,
    stopped = false;
  async function update() {
    let incoming;
    try {
      incoming = await load();
    } catch {
      incoming = []; // Keep original observation times through provider outages.
    }
    if (stopped) return;
    rows = mergeRows(rows, incoming, Date.now()).map((row) => ({ ...row, price: BigInt(row.price) }));
    timer = setTimeout(update, REFRESH);
    timer.unref();
  }
  return {
    ready: update(),
    read: () => rows,
    close() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
