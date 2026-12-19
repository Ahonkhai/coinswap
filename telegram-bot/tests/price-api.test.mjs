import assert from 'node:assert/strict';
import { test } from 'node:test';
import { serve } from '../tools/serve.mjs';
import { startFeed } from '../tools/price-feed.mjs';
import { priceUnits } from '../market.js';
import { MAX_AGE, REFRESH } from '../quote-settings.js';
import { estimate, parseIntent } from '../tools/estimate.mjs';

const input = { from: 'SOL', to: 'USDC', amount: '1.00' };
const row = (symbol, value, time = Date.now(), source = 'Kraken') => ({
  symbol,
  source,
  price: priceUnits(value),
  time,
});
const prices = (t) => [row('SOL', 150, t), row('USDC', 1, t)];
const json = (value) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(value),
});

test('concurrent quotes read one snapshot; requests cannot refresh providers or extend validity', async (t) => {
  const time = Date.now();
  let loads = 0;
  const feed = startFeed(async () => {
    loads++;
    return prices(time);
  });
  const server = await serve(0, { feed });
  t.after(async () => {
    feed.close();
    await server.close();
  });
  const responses = await Promise.all(Array.from({ length: 12 }, () => fetch(server.url + 'api/quote', json(input))));
  for (const r of responses) {
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    const q = await r.json();
    assert.equal(q.feeUsd, '0.45');
    assert.deepEqual(
      [q.send, q.receive, q.fee, q.gross, q.basis, q.observedAt, q.expiresAt],
      ['1.00', '149.55', '0.45', '150', 'Kraken only', time, time + MAX_AGE],
    );
  }
  assert.equal(loads, 1);
});

test('quote API rejects client pricing, invalid precision, extra parameters and unrelated routes', async (t) => {
  const server = await serve(0, { feed: { read: () => prices(Date.now()) } });
  t.after(() => server.close());
  const url = server.url + 'api/quote';
  for (const body of [
    null,
    [],
    {},
    { ...input, fee: '0' },
    { ...input, rate: '2' },
    { ...input, from: input.to },
    { ...input, from: 'constructor' },
    { ...input, to: 'XYZ' },
    ...[1, '-1', '0', '1e2', '0.1234567890', '1'.repeat(41)].map((amount) => ({ ...input, amount })),
  ]) {
    const res = await fetch(url, json(body));
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal((await res.json()).code, 'invalid-quote');
  }
  assert.equal((await fetch(url + '?refresh=1', json(input))).status, 400);
  assert.equal((await fetch(url)).status, 405);
  assert.equal((await fetch(url, { method: 'POST', body: '{}' })).status, 415);
  assert.equal((await fetch(url, { ...json(input), body: '{' })).status, 400);
  assert.equal((await fetch(url, json({ ...input, amount: '9'.repeat(512) }))).status, 413);
  assert.equal((await fetch(url, json({ ...input, amount: '0.000000001' }))).status, 422);
  for (const path of ['api/prices', 'api/orders', 'ticket.js', 'api/deposit', 'api/refresh'])
    assert.equal((await fetch(server.url + path)).status, 404);
});

test('limits include both USD endpoints but reject even one base unit outside', () => {
  const now = Date.now(),
    rows = [row('ETH', 2000, now), row('USDC', 1, now)];
  const price = (amount) => estimate(parseIntent({ from: 'ETH', to: 'USDC', amount }), rows, now);
  assert.equal(price('0.0005').sendCents, '100');
  assert.equal(price('50').sendCents, '10000000');
  assert.throws(() => price('0.000499999999999999'), { code: 'trade-minimum' });
  assert.throws(() => price('50.000000000000000001'), { code: 'trade-maximum' });
});

test('quote request limit returns a retry window without touching the provider', async (t) => {
  const server = await serve(0, { feed: { read: () => prices(Date.now()) } });
  t.after(() => server.close());
  for (let i = 0; i < 120; i++) assert.equal((await fetch(server.url + 'api/quote', json(input))).status, 200);
  const limited = await fetch(server.url + 'api/quote', json(input));
  assert.equal(limited.status, 429);
  assert(Number(limited.headers.get('retry-after')) > 0);
});

test('one peer budget covers pages, assets, redirects, missing routes and quotes before pricing', async (t) => {
  let reads = 0,
    time = 0;
  const server = await serve(0, {
    feed: {
      read: () => {
        reads++;
        return prices(Date.now());
      },
    },
    botUsername: 'ExampleCoinBot',
    requestBudget: { perPeer: 4, total: 8, windowMs: 1000, now: () => time },
  });
  t.after(() => server.close());
  for (const [path, status] of [
    ['', 200],
    ['screen.css', 200],
    ['telegram', 302],
    ['missing', 404],
  ])
    assert.equal((await fetch(server.url + path, { redirect: 'manual' })).status, status);
  const req = json(input);
  req.headers['x-forwarded-for'] = '192.0.2.10';
  const denied = await fetch(server.url + 'api/quote', req);
  assert.equal(denied.status, 429);
  assert.equal(denied.headers.get('retry-after'), '1');
  assert.equal(reads, 0);
  time = 1000;
  assert.equal((await fetch(server.url + 'api/quote', req)).status, 200);
});

test('a partial then failed scheduled check retains original time only until the first required leg expires', async (t) => {
  const base = 1800000000000;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: base });
  let loads = 0;
  const feed = startFeed(async () => {
    if (++loads === 1) return prices(base);
    if (loads === 2) return [row('USDC', 1, Date.now())];
    throw new Error('offline');
  });
  t.after(() => feed.close());
  await Promise.resolve();
  const quote = () => estimate(parseIntent(input), feed.read());
  assert.equal(quote().expiresAt, base + MAX_AGE);
  t.mock.timers.tick(REFRESH);
  await Promise.resolve();
  assert.equal(quote().state, 'cached');
  assert.equal(quote().observedAt, base);
  t.mock.timers.tick(REFRESH);
  await Promise.resolve();
  assert.equal(quote().observedAt, base);
  t.mock.timers.setTime(base + MAX_AGE - 1);
  assert.equal(quote().receive, '149.55');
  t.mock.timers.tick(1);
  assert.throws(quote, { status: 503 });
});

test('unavailable, stale and disjoint coverage return 503 and no estimate', async (t) => {
  let rows = [];
  const server = await serve(0, { feed: { read: () => rows } });
  t.after(() => server.close());
  for (rows of [[], prices(Date.now() - MAX_AGE), [row('SOL', 150), row('USDC', 1, Date.now(), 'CoinGecko')]]) {
    const res = await fetch(server.url + 'api/quote', json(input));
    assert.equal(res.status, 503);
    const data = await res.json();
    assert.equal(data.code, 'market-unavailable');
    assert.equal(data.receive, undefined);
  }
});

test('lowest current complete venue rate wins in either direction, never a mixture of legs', () => {
  const t = Date.now();
  const pair = (source, n) => [row('SOL', n, t, source), row('USDC', 1, t, source)];
  const cb = pair('Coinbase', 100),
    bs = pair('Bitstamp', 125),
    primary = pair('Kraken', 150);
  const q = (rows) => estimate(parseIntent(input), rows, t);
  assert.equal(q([...bs, ...primary, ...cb]).receive, '99.7');
  assert.equal(q([primary[0], ...cb, ...bs]).basis, 'Lower pair rate: Coinbase');
  assert.equal(
    estimate(parseIntent({ from: 'USDC', to: 'SOL', amount: '1' }), [...cb, ...primary], t).receive,
    '0.006646666',
  );
  const old = pair('Gemini', 50).map((r) => ({ ...r, time: t - MAX_AGE }));
  assert.equal(q([...old, ...bs]).receive, '124.625');
  const fallback = q([primary[0], { ...bs[0], time: t - MAX_AGE }, bs[1], ...cb]);
  assert.deepEqual([fallback.receive, fallback.basis, fallback.expiresAt], ['99.7', 'Coinbase only', t + MAX_AGE]);
  assert.throws(() => q([bs[0], cb[1]]), { status: 503 });
});
