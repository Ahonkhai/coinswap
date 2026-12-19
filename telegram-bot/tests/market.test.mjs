import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fetchMarket, observations, priceUnits, reference } from '../market.js';
import { MAX_AGE } from '../quote-settings.js';
import { convert } from '../quote.js';
import { parseIntent, estimate } from '../tools/estimate.mjs';

const now = 2_000_000_000_000;
const gecko = (usd, time = now) =>
  observations('CoinGecko', { solana: { usd, last_updated_at: time / 1000, usd_24h_change: -0.25 } }, now);
const kraken = (last) => observations('Kraken', { error: [], result: { SOLUSD: { c: [last, '2'] } } }, now);
const combined = (a, b) => reference([...gecko(a), ...kraken(b)], 'SOL', now);

test('close feeds use a downward-rounded six-significant-digit mean, including exactly 1%', () => {
  assert.equal(combined(100, '101').method, 'average');
  assert.equal(combined(100, '101').price, priceUnits('100.5'));
  assert.equal(combined(0.9981237, '0.9981254').price, priceUnits('0.998124'));
  assert.equal(combined(0.09999999, '0.10000004').price, priceUnits('0.1'));
});
test('one tick beyond the threshold uses the lower feed, independent of its order', () => {
  for (const [a, b] of [
    [1, '1.010000000001'],
    [1.010000000001, '1'],
  ]) {
    const ref = combined(a, b);
    assert.equal(ref.method, 'lowest');
    assert.equal(ref.price, priceUnits(1));
  }
});
test('expired, future, missing, non-positive and malformed market rows cannot make a price', () => {
  for (const value of [0, null, '', true, -1, Infinity, NaN, '0x10', '1.2.3', '1e-99', {}, []]) {
    assert.equal(gecko(value).length, 0, String(value));
  }
  assert.deepEqual(observations('Kraken', { error: [], result: { SOLUSD: { c: '70.50' } } }, now), []);
  assert.equal(priceUnits(1.239e-7), 123900n);
  assert.equal(reference(gecko(1, now - MAX_AGE), 'SOL', now), null);
  assert.equal(reference(gecko(1, now + 20_000), 'SOL', now), null);
  assert.equal(reference(gecko(1), 'BTC', now), null);
  const ref = reference([...gecko(150, now - MAX_AGE), ...kraken('70.12345678')], 'SOL', now);
  assert.equal(ref.method, 'single');
  assert.equal(ref.price, priceUnits('70.12345678'));
  assert.equal(ref.sources[0].source, 'Kraken');
});
test('one failed provider cannot erase the other; total failure never fabricates a fallback', async () => {
  const response = async (url) =>
    url.includes('kraken')
      ? new Response(JSON.stringify({ error: [], result: { XXBTZUSD: { c: ['63755.99', '1'] } } }))
      : new Response('', { status: 429 });
  const rows = await fetchMarket(response);
  assert.equal(reference(rows, 'BTC').price, priceUnits('63755.99'));
  assert.equal(reference(rows, 'SOL'), null);
  assert.deepEqual(
    await fetchMarket(async () => {
      throw new Error('offline');
    }),
    [],
  );
});

test('standbys parse only USD spot prices, invert USD-base rates before rounding, and keep origin times', async () => {
  const tick = {
    market_type: 'SPOT',
    pair: 'SOL/USD',
    timestamp: String(now / 1000 - 10),
    last: '120.123',
    percent_change_24: '-1.2',
  };
  const stamp = observations(
    'Bitstamp',
    [tick, { ...tick, market_type: 'PERPETUAL' }, { ...tick, pair: 'SOL/EUR' }, { ...tick, timestamp: null }],
    now,
  );
  assert.deepEqual(stamp, [
    { symbol: 'SOL', price: priceUnits('120.123'), source: 'Bitstamp', time: now - 10000, change: -1.2 },
  ]);
  const data = { currency: 'USD', rates: { BTC: '0.0000100000000001', USDC: '0.8', ETH: '0', SOL: '100abc' } };
  assert.deepEqual(
    observations('Coinbase', { data }, now).map((r) => [r.symbol, r.price]),
    [
      ['BTC', 10n ** 28n / 100000000001n],
      ['USDC', priceUnits('1.25')],
    ],
  );
  assert.deepEqual(observations('Coinbase', { data: { ...data, currency: 'EUR' } }, now), []);
  const old = Date.now() - 2 * MAX_AGE;
  const load = (date) =>
    fetchMarket(async (url) =>
      url.includes('coinbase')
        ? Response.json({ data }, { headers: date ? { date } : {} })
        : new Response('', { status: 429 }),
    );
  const cached = await load(new Date(old).toUTCString());
  assert.equal(cached[0].time, Math.floor(old / 1000) * 1000);
  assert.equal(reference(cached, 'BTC'), null);
  assert.deepEqual(await load(null), []);
  assert.deepEqual(await load(new Date(Date.now() + MAX_AGE).toUTCString()), []);
});
test('conversion preserves sub-cent price precision and only floors the payout base unit', () => {
  const from = { places: 6, price: priceUnits('1.00000009') },
    to = { places: 9, price: priceUnits('0.9999998') };
  assert.equal(convert(1_000_000n, from, to), 1_000_000_290n);
});

test('Monero provider IDs resolve both ways down to a single piconero', () => {
  const rows = [
    ...observations('CoinGecko', { monero: { usd: 300, last_updated_at: now / 1000 } }, now),
    ...observations('Kraken', { error: [], result: { XXMRZUSD: { c: ['300'] }, XETHZUSD: { c: ['3000'] } } }, now),
  ];
  assert.equal(reference(rows, 'XMR', now).sources.length, 2);
  const quote = (from, to, amount) => estimate(parseIntent({ from, to, amount }), rows, now);
  assert.equal(quote('XMR', 'ETH', '0.000000000001').receive, '0.0000000000000997');
  assert.equal(quote('ETH', 'XMR', '0.0000000000002').receive, '0.000000000001');
  assert.throws(
    () => quote('XMR', 'ETH', '0.0000000000001'),
    (e) => e.status === 400,
  );
});

test('Bitfinex, KuCoin and Gemini parse only their own USD rows, and one standby can quote a pair alone', () => {
  const ticker = (symbol, last) => [symbol, 1, 1, 1, 1, 0, 0, last, 1, 1, 1];
  const bfx = observations(
    'Bitfinex',
    [ticker('tBTCUSD', 60000.5), ticker('tUDCUSD', '1.0007'), ticker('tXMRUSD', 0), ['error', 10020]],
    now,
  );
  assert.deepEqual(
    bfx.map((r) => [r.symbol, r.price, r.source, r.time]),
    [
      ['BTC', priceUnits('60000.5'), 'Bitfinex', now],
      ['USDC', priceUnits('1.0007'), 'Bitfinex', now],
    ],
  );
  const ku = observations('KuCoin', { code: '200000', data: { BTC: '58779.8927798391511746', XMR: 'n/a' } }, now);
  assert.deepEqual(
    ku.map((r) => [r.symbol, r.price]),
    [['BTC', priceUnits('58779.8927798391511746')]],
  );
  assert.deepEqual(observations('KuCoin', { code: '400100', data: { BTC: '1' } }, now), []);
  const gem = observations(
    'Gemini',
    [
      { pair: 'BTCUSD', price: '58791.38' },
      { pair: 'SOLRLUSD', price: '1' },
      { pair: 'ETHUSDC', price: '2' },
    ],
    now,
  );
  assert.deepEqual(
    gem.map((r) => [r.symbol, r.price]),
    [['BTC', priceUnits('58791.38')]],
  );
  const alone = observations('Bitfinex', [ticker('tUSTUSD', 1), ticker('tXMRUSD', 380)], now);
  assert.match(estimate(parseIntent({ from: 'USDT', to: 'XMR', amount: '100' }), alone, now).receive, /^0\.26\d+$/);
});
