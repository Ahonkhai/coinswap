// One lifecycle alarm per chat. Only an explicitly rate-limited alert gets a separate retry.
import { REFRESH } from '../quote-settings.js';
import { log } from '../core/log.mjs';

export const tracksDraft = (s) => s.step === 'draft' || s.step === 'recipient' || s.resumeDraft === true;
export const lifetime = 30 * 60_000;
const alarm = (delay, run) => {
  const timer = setTimeout(run, delay).unref();
  return () => clearTimeout(timer);
};

export function liveSessions({ now, tick, idle, signal, after = alarm }) {
  const sessions = new Map(),
    pending = new Map();
  // A timer update and a user's tap must not both commit from the same previous revision.
  function serial(id, run) {
    const last = pending.get(id) ?? Promise.resolve();
    const result = last.then(() => (signal?.aborted ? undefined : run()));
    const release = () => {
      if (pending.get(id) === tail) pending.delete(id);
    };
    const tail = result.then(release, release); // Caller sees the error; the next update must still run.
    pending.set(id, tail);
    return result;
  }
  function forget(id) {
    sessions.get(id)?.cancel();
    sessions.get(id)?.cancelAlert?.();
    sessions.delete(id);
  }
  function arm(id, entry, retry) {
    const time = now();
    const next = !entry.track
      ? Infinity
      : entry.state.resumeDraft
        ? time + REFRESH
        : entry.expiredShown
          ? Infinity
          : entry.state.quote.expiresAt;
    entry.cancel = after(Math.max(0, Math.min(entry.expires, retry ?? next) - time), () =>
      serial(id, async () => {
        if (sessions.get(id) !== entry) return;
        if (now() >= entry.expires) {
          forget(id);
          return idle(id, entry);
        }
        if (now() < (retry ?? next)) return arm(id, entry, retry);
        try {
          // A quiet recovery check doesn't replace the session or extend its lifetime.
          await tick(id, entry);
          if (sessions.get(id) === entry) arm(id, entry);
        } catch (error) {
          if (sessions.get(id) !== entry || signal?.aborted) return;
          log('status-update-failed', 'warn', { status: error.status ?? 0 });
          // Only retry an explicit flood rejection. A lost sendPhoto reply may already be visible in chat.
          const retryAt =
            error.status === 429 ? now() + Math.max(REFRESH, (error.retryAfter || 0) * 1000) : entry.expires;
          arm(id, entry, retryAt);
        }
      }),
    );
  }
  function deferAlert(id, entry, delay, run) {
    if (sessions.get(id) !== entry || now() + delay >= entry.expires) return;
    entry.cancelAlert = after(delay, () =>
      serial(id, () => {
        if (sessions.get(id) === entry && now() < entry.expires) return run();
      }),
    );
  }
  function put(id, entry) {
    forget(id);
    if (signal?.aborted) return;
    if (sessions.size >= 2048) forget(sessions.keys().next().value);
    sessions.set(id, entry);
    arm(id, entry);
  }
  signal?.addEventListener(
    'abort',
    () => {
      for (const id of sessions.keys()) forget(id);
    },
    { once: true },
  );
  return { serial, get: (id) => sessions.get(id), forget, put, deferAlert };
}
