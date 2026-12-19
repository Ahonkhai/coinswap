// Request only an estimate for the current intent. Nothing in the tab can update provider prices.
import { MAX_AGE, REFRESH } from './quote-settings.js';

const unavailable = { state: 'unavailable', message: 'No current quote for this pair.' };
const loading = { state: 'loading', message: '' };
const money = (s) =>
  typeof s === 'string' && s.length <= 112 && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s) && /[1-9]/.test(s);
const cents = (s) => typeof s === 'string' && /^(?:0|[1-9]\d{0,111})$/.test(s);
function matches(q, intent) {
  return (
    q &&
    q.from === intent.from &&
    q.to === intent.to &&
    q.send === intent.amount &&
    [q.receive, q.gross, q.fee, q.feeUsd, q.rate].every(money) &&
    cents(q.sendCents) &&
    cents(q.receiveCents) &&
    ['ready', 'limited', 'cached'].includes(q.state) &&
    typeof q.basis === 'string' &&
    q.basis.length > 0 &&
    q.basis.length <= 80 &&
    [q.observedAt, q.serverTime, q.expiresAt].every(Number.isSafeInteger) &&
    q.observedAt > 0 &&
    q.observedAt <= q.serverTime &&
    q.serverTime < q.expiresAt &&
    q.expiresAt < 8.64e15 &&
    q.expiresAt - q.observedAt <= MAX_AGE
  );
}

export function watchQuote(render) {
  let intent,
    current = null,
    controller,
    poll,
    expiry,
    generation = 0;
  let wall, tick, ttl;
  // Count transit time against validity. Moving the system clock back cannot extend a quote.
  const remaining = () => ttl - Math.max(0, Date.now() - wall, performance.now() - tick);
  function clear(status) {
    clearTimeout(expiry);
    current = null;
    render(null, status);
  }
  function schedule(delay) {
    clearTimeout(poll);
    if (intent && !document.hidden && navigator.onLine) poll = setTimeout(fetchQuote, delay);
  }
  async function fetchQuote() {
    if (controller || !intent || document.hidden || !navigator.onLine) return;
    const id = generation,
      request = intent,
      abort = new AbortController();
    controller = abort;
    const timeout = setTimeout(() => abort.abort(), 7000);
    const startWall = Date.now(),
      startTick = performance.now();
    let delay = 5000;
    try {
      const response = await fetch('./api/quote', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        body: JSON.stringify(request),
        signal: abort.signal,
      });
      if (id !== generation) return;
      if (!response.ok) {
        if (response.status === 422) {
          const problem = await response.json();
          if (id !== generation) return;
          clear({ state: 'invalid', message: problem.title });
          delay = REFRESH;
        } else {
          clear(unavailable);
          if (response.status === 429) delay = 60000;
        }
        return;
      }
      const q = await response.json();
      if (id !== generation) return;
      if (!matches(q, request)) throw new Error('Invalid quote');
      wall = startWall;
      tick = startTick;
      ttl = q.expiresAt - q.serverTime;
      if (remaining() <= 0) throw new Error('Expired quote');
      clearTimeout(expiry);
      current = q;
      render(q, q);
      expiry = setTimeout(() => clear(unavailable), remaining());
      delay = Math.min(REFRESH, Math.max(1000, remaining()));
    } catch {
      if (id === generation) clear(unavailable);
    } finally {
      clearTimeout(timeout);
      if (id === generation) {
        controller = null;
        schedule(delay);
      }
    }
  }
  function cancel() {
    generation++;
    clearTimeout(poll);
    controller?.abort();
    controller = null;
  }
  function reconnect() {
    if (!intent) return;
    cancel();
    clear(navigator.onLine ? loading : unavailable);
    schedule(0);
  }
  window.addEventListener('offline', reconnect);
  window.addEventListener('online', reconnect);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) reconnect();
    else if (intent) {
      cancel();
      clear(loading);
    }
  });
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) reconnect();
  });
  return {
    change(next, error, delay = 0) {
      cancel();
      intent = next;
      clear(error ? { state: 'invalid', message: error } : navigator.onLine ? loading : unavailable);
      schedule(delay);
    },
    current() {
      if (current && remaining() <= 0) clear(unavailable);
      return current;
    },
  };
}
