// [FBP] fbp-backend · Shared by the deposit watchers: keyless JSON endpoints that back off on their own, ERC-20 style
// transfer logs, and the vote rule. Any single provider may report money early (that only triggers the key alert).
// Crediting needs two independent providers to vouch for the amount, so one stale or dishonest node can neither
// block nor fake a deposit.
import { log } from '../core/log.mjs';
export const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

export const max = (values) => values.reduce((m, v) => (v > m ? v : m), 0n);
export const sum = (rows) => rows.reduce((n, t) => n + t.units, 0n);

// For providers that report a decimal string ("62235.38467666") instead of base units. Never through a float.
export function decimalToUnits(text, places) {
  if (typeof text !== 'string' || !/^\d{1,30}(?:\.\d{1,30})?$/.test(text)) throw new Error('amount shape');
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > places) throw new Error('amount precision');
  return BigInt(whole) * 10n ** BigInt(places) + BigInt(fraction.padEnd(places, '0') || '0');
}

// HTTP providers may give a delay in seconds or an absolute HTTP date.
function retryDelay(header, time, fallback) {
  if (/^\d+$/.test(header ?? '')) {
    const seconds = Number(header);
    return Number.isSafeInteger(seconds * 1000) ? seconds : fallback;
  }
  const at = header?.endsWith(' GMT') ? Date.parse(header) : NaN;
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - time) / 1000)) : fallback;
}

// `chain` names the log events (`tron-source-down`). Each endpoint cools down from 5 s up to 5 min after a failure.
export function createSources({ chain, fetcher, now, timeout }) {
  const cooling = new Map(); // endpoint -> { failures, until }
  const heads = new Map(); // rpc url -> { at, head }
  const reading = new Map(); // Same provider + cancellation scope: one in-flight block height request.

  async function attempt(endpoint, signal, task) {
    if ((cooling.get(endpoint)?.until ?? 0) > now()) return null;
    try {
      const result = await task();
      if (cooling.get(endpoint)?.failures) log(`${chain}-source-up`, 'info', { source: endpoint });
      cooling.delete(endpoint);
      return result;
    } catch (error) {
      if (signal?.aborted) return null;
      const failures = (cooling.get(endpoint)?.failures ?? 0) + 1;
      const backoff = Math.min(300_000, 5_000 * 2 ** Math.min(failures - 1, 6));
      cooling.set(endpoint, { failures, until: now() + Math.max(backoff, (error?.retryAfter ?? 0) * 1000) });
      if (failures === 1 || failures % 20 === 0)
        log(`${chain}-source-down`, 'warn', {
          source: endpoint,
          failures,
          reason: String(error?.message).slice(0, 100),
        });
      return null;
    }
  }
  async function request(url, body, signal, parse) {
    const deadline = AbortSignal.timeout(timeout);
    const res = await fetcher(url, {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      headers: body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!res.ok) {
      const error = new Error(`HTTP ${res.status}`);
      error.status = res.status;
      error.retryAfter = retryDelay(res.headers.get('retry-after'), now(), res.status === 429 ? 60 : 0);
      throw error;
    }
    return parse ? parse(await res.text()) : res.json();
  }
  async function rpc(url, method, params, signal) {
    const body = await request(url, { jsonrpc: '2.0', id: 1, method, params }, signal);
    if (!body || body.error || !Object.hasOwn(body, 'result'))
      throw new Error(`${method}: ${JSON.stringify(body?.error ?? body).slice(0, 80)}`);
    return body.result;
  }
  async function loadHead(url, signal) {
    const result = await rpc(url, 'eth_blockNumber', [], signal);
    if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{1,12}$/.test(result)) throw new Error('eth_blockNumber shape');
    const height = parseInt(result, 16);
    heads.set(url, { at: now(), head: height });
    return height;
  }
  async function head(url, signal) {
    signal?.throwIfAborted();
    const cached = heads.get(url);
    if (cached && now() >= cached.at && now() - cached.at < 5_000) return cached.head;
    const current = reading.get(url);
    if (current && current.signal === signal) return current.promise;
    const promise = loadHead(url, signal);
    reading.set(url, { promise, signal });
    try {
      return await promise;
    } finally {
      if (reading.get(url)?.promise === promise) reading.delete(url);
    }
  }
  return { attempt, request, rpc, head };
}

// One eth_getLogs entry as a transfer of `token` (0x-hex, lower case) to the padded `topic`, or null.
export function transferLog(entry, token, topic) {
  if (
    entry?.removed === true ||
    entry?.address?.toLowerCase() !== token ||
    entry.topics?.[0]?.toLowerCase() !== TRANSFER ||
    entry.topics[2]?.toLowerCase() !== topic ||
    !/^0x[0-9a-fA-F]{64}$/.test(entry.data ?? '') ||
    !/^0x[0-9a-fA-F]{64}$/.test(entry.transactionHash ?? '') ||
    !/^0x[0-9a-fA-F]{1,12}$/.test(entry.blockNumber ?? '')
  )
    return null;
  return {
    key: `${entry.transactionHash}:${entry.logIndex}`,
    id: entry.transactionHash.slice(2).toLowerCase(),
    sender: /^0x0{24}([0-9a-fA-F]{40})$/.exec(entry.topics[1] ?? '')?.[1] ?? '',
    units: BigInt(entry.data),
    block: parseInt(entry.blockNumber, 16),
  };
}

// Each answer is one provider: `{ name, pending, confirmed, txs }`. `seen`: the most any provider reports, pending
// included. `confirmed`: the second-highest settled report, so at least two providers vouch for it; null until two
// providers answered.
export function tally(answers) {
  const votes = answers
    .filter((a) => a.confirmed !== null)
    .sort((a, b) => (b.confirmed > a.confirmed ? 1 : b.confirmed < a.confirmed ? -1 : 0));
  const confirmed = votes.length >= 2 ? votes[1].confirmed : null;
  return {
    seen: max(answers.map((a) => a.pending)),
    confirmed,
    txs: votes.find((a) => a.confirmed === confirmed && a.txs.length)?.txs ?? [],
    sources: answers.map((a) => a.name),
  };
}

// Drops cached scans (keyed `${endpoint}|${address}`) of addresses that are no longer watched.
export function prune(cache, addresses) {
  const keep = new Set(addresses);
  for (const key of cache.keys()) if (!keep.has(key.slice(key.indexOf('|') + 1))) cache.delete(key);
}
