// [FBP] fbp-backend · One in-memory admission window per budget; no waiting queue or per-client timers.
// A denied peer spends no aggregate capacity. Forget all identities at rollover, including one-off visitors.
export function admission({ perPeer, total, windowMs, maxPeers = 4096, now = () => performance.now() }) {
  const counts = new Map();
  let end = 0,
    used = 0;
  return (peer) => {
    const time = now();
    if (time >= end) {
      end = time + windowMs;
      used = 0;
      counts.clear();
    }
    const count = counts.get(peer) ?? 0;
    if (count >= perPeer || used >= total || (!count && counts.size >= maxPeers)) return Math.ceil((end - time) / 1000);
    counts.set(peer, count + 1);
    used++;
    return 0;
  };
}
