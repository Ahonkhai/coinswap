import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chains, createEvmWatch } from '../bot/evm-watch.mjs';
import { deriveEvm, seedFrom } from '../chains/keys.mjs';
import { createSources } from '../bot/sources.mjs';

const seed = seedFrom('abandon '.repeat(11) + 'about');
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const deposit = deriveEvm(seed, 1).address;
const sender = deriveEvm(seed, 9).address;
const topic = (address) => '0x' + address.slice(2).toLowerCase().padStart(64, '0');
const start = Date.UTC(2026, 10, 30, 12);
const hosts = (id) => chains[id].providers.map((p) => new URL(p.url).host);

// One fake chain behind every provider URL. Each host refuses log ranges wider than its `caps` entry, `down` hosts
// answer 429, the `liar` host reports a huge balance, and `swept` means the money was moved out again: balances
// drop, logs stay.
function network(id, { head, transfers, caps = {}, down = [], liar = null, swept = false }) {
  const { token } = chains[id];
  const net = { head, hits: [], widest: {} };
  net.fetcher = async (url, init) => {
    const { host } = new URL(url);
    const { method, params } = JSON.parse(init.body);
    net.hits.push(`${host} ${method}`);
    if (down.includes(host)) return new Response('slow down', { status: 429 });
    const reply = (result) => Response.json({ jsonrpc: '2.0', id: 1, result });
    if (method === 'eth_blockNumber') return reply('0x' + net.head.toString(16));
    if (method === 'eth_getLogs') {
      const [{ address, topics, fromBlock, toBlock }] = params;
      const from = parseInt(fromBlock, 16);
      const to = parseInt(toBlock, 16);
      net.widest[host] = Math.max(net.widest[host] ?? 0, to - from + 1);
      if (to - from + 1 > (caps[host] ?? 1000))
        return Response.json({ jsonrpc: '2.0', id: 1, error: { code: -32602, message: 'block range too wide' } });
      const rows = transfers.filter(
        (t) =>
          address === token && topics[0] === TRANSFER && topic(t.to) === topics[2] && t.block >= from && t.block <= to,
      );
      return reply(
        rows.map((t, i) => ({
          address: token,
          topics: [TRANSFER, topic(sender), topic(t.to)],
          data: '0x' + t.units.toString(16).padStart(64, '0'),
          blockNumber: '0x' + t.block.toString(16),
          transactionHash: '0x' + t.id,
          logIndex: '0x' + i.toString(16),
          removed: false,
        })),
      );
    }
    if (method === 'eth_getBalance') {
      const [address, block] = params;
      const at = block === 'latest' ? net.head : parseInt(block, 16);
      let wei = transfers.filter((t) => t.to === address && t.block <= at).reduce((n, t) => n + t.units, 0n);
      if (host === liar) wei = 10n ** 30n;
      return reply('0x' + wei.toString(16));
    }
    if (method === 'eth_call') {
      const [call, block] = params;
      const at = block === 'latest' ? net.head : parseInt(block, 16);
      let units = 0n;
      if (!swept && call.to === token && call.data === '0x70a08231' + topic(deposit).slice(2))
        units = transfers.filter((t) => t.to === deposit && t.block <= at).reduce((n, t) => n + t.units, 0n);
      if (host === liar) units = 10n ** 30n;
      return reply('0x' + units.toString(16).padStart(64, '0'));
    }
    return new Response('not found', { status: 404 });
  };
  return net;
}

test('concurrent head readers share one provider request; failures retry and heights expire', async () => {
  let time = start,
    calls = 0;
  const { head } = createSources({
    chain: 'test',
    timeout: 5000,
    now: () => time,
    fetcher: async () => Response.json({ result: ++calls === 1 ? null : `0x${calls}` }),
  });
  const url = 'https://provider.invalid';
  const failed = await Promise.allSettled([head(url), head(url)]);
  assert.ok(failed.every((r) => r.status === 'rejected'));
  assert.deepEqual(await Promise.all(Array.from({ length: 8 }, () => head(url))), Array(8).fill(2));
  assert.equal(calls, 2);
  assert.equal(await head(url), 2);
  time += 5000;
  assert.equal(await head(url), 3);
  assert.equal(await head('https://independent.invalid'), 4);
});

test('a provider cools down for either Retry-After format without delaying other providers', async () => {
  for (const header of ['90', new Date(start + 90_000).toUTCString()]) {
    let time = start,
      calls = 0;
    const { request, attempt } = createSources({
      chain: 'test',
      now: () => time,
      timeout: 5000,
      fetcher: async () =>
        ++calls === 1 ? new Response(null, { status: 503, headers: { 'retry-after': header } }) : Response.json(12),
    });
    const read = (provider) => attempt(provider, undefined, () => request(`https://${provider}.invalid`));
    assert.equal(await read('one'), null);
    time += 89_999;
    assert.equal(await read('one'), null);
    assert.equal(await read('two'), 12);
    time++;
    assert.equal(await read('one'), 12);
    assert.equal(calls, 3);
  }
});

test('native confirmation reads the deep balance without waiting for the latest balance response', async () => {
  const pending = Promise.withResolvers(),
    deep = [];
  const watch = createEvmWatch('ETH', {
    list: chains.ETH.providers.slice(0, 2),
    fetcher: async (_, req) => {
      const { method, params } = JSON.parse(req.body);
      if (method === 'eth_blockNumber') return Response.json({ result: '0x64' });
      if (params[1] === 'latest') await pending.promise;
      else deep.push(params[1]);
      return Response.json({ result: '0x1' });
    },
  });
  const result = watch.check({ address: deposit }, { confirm: true });
  await new Promise((resolve) => setImmediate(resolve));
  pending.resolve();
  assert.deepEqual(deep, ['0x58', '0x58']);
  assert.equal((await result).confirmed, 1n);
});

test('BNB Chain: 18-decimal amounts become order units; seen at once, credited once two providers see it deep enough', async () => {
  let time = start;
  const net = network('BEP20', {
    head: 500_000,
    transfers: [{ to: deposit, units: 100n * 10n ** 18n + 999n, block: 499_995, id: 'a'.repeat(64) }],
  });
  const watch = createEvmWatch('BEP20', { fetcher: net.fetcher, now: () => time });
  const order = { address: deposit, createdAt: time - 60_000 };
  const early = await watch.check(order);
  assert.equal(early.seen, 100_000_000n);
  assert.equal(early.confirmed, null);
  assert.equal((await watch.check(order, { confirm: true })).confirmed, 0n);
  net.head = 500_100;
  time += 30_000;
  const deep = await watch.check(order, { confirm: true });
  assert.equal(deep.seen, 100_000_000n);
  assert.equal(deep.confirmed, 100_000_000n);
  assert.deepEqual(deep.txs, [{ id: 'a'.repeat(64), from: sender, units: '100000000' }]);
  assert.equal(deep.sources.length, chains.BEP20.providers.length);
});

test('money moved out still credits from logs, a dishonest node cannot inflate it, and no endpoint is asked for a range it refuses', async () => {
  const caps = Object.fromEntries(chains.POLYGON.providers.map((p) => [new URL(p.url).host, p.span]));
  const net = network('POLYGON', {
    head: 90_000_000,
    transfers: [{ to: deposit, units: 100_000_000n, block: 89_999_000, id: 'b'.repeat(64) }],
    caps,
    liar: 'polygon.drpc.org',
    swept: true,
  });
  const watch = createEvmWatch('POLYGON', { fetcher: net.fetcher, now: () => start });
  // Twenty hours old: far more blocks than one check reads, so the scan catches up over several.
  const order = { address: deposit, createdAt: start - 20 * 3_600_000 };
  const first = await watch.check(order, { confirm: true });
  assert.equal(first.confirmed, 0n);
  assert.equal(first.seen, 10n ** 30n);
  let credited = first.confirmed;
  for (let pass = 0; pass < 10 && credited === 0n; pass++)
    credited = (await watch.check(order, { confirm: true })).confirmed;
  assert.equal(credited, 100_000_000n);
  for (const [host, cap] of Object.entries(caps)) assert.ok((net.widest[host] ?? 0) <= cap, host);
});

test('one reachable provider raises the alert but never credits', async () => {
  const [only, ...rest] = hosts('ERC20');
  const net = network('ERC20', {
    head: 20_000_000,
    transfers: [{ to: deposit, units: 100_000_000n, block: 19_999_900, id: 'c'.repeat(64) }],
    down: rest,
  });
  const watch = createEvmWatch('ERC20', { fetcher: net.fetcher, now: () => start });
  const order = { address: deposit, createdAt: start - 3_600_000 };
  const r = await watch.check(order, { confirm: true });
  assert.equal(r.seen, 100_000_000n);
  assert.equal(r.confirmed, null);
  assert.equal(r.sources.length, 1);
  // Rate-limited endpoints were tried once and are left alone on the next check.
  const before = net.hits.length;
  assert.ok(net.hits.some((hit) => !hit.startsWith(only)));
  await watch.check(order, { confirm: true });
  assert.ok(net.hits.length > before);
  assert.ok(net.hits.slice(before).every((hit) => hit.startsWith(only)));
});

test('ETH itself: read from the account balance, credited at depth, never from logs, and one liar cannot inflate it', async () => {
  const net = network('ETH', {
    head: 20_000_000,
    transfers: [{ to: deposit, units: 15n * 10n ** 17n, block: 19_999_995, id: 'e'.repeat(64) }],
    liar: hosts('ETH')[0],
  });
  let time = start;
  const watch = createEvmWatch('ETH', { fetcher: net.fetcher, now: () => time });
  const order = { address: deposit, createdAt: start - 600_000 };
  assert.equal((await watch.check(order)).confirmed, null);
  assert.equal((await watch.check(order, { confirm: true })).confirmed, 0n);
  net.head += chains.ETH.depth;
  time += 6_000; // The chain head is cached for a few seconds.
  assert.equal((await watch.check(order, { confirm: true })).confirmed, 15n * 10n ** 17n);
  assert.ok(!net.hits.some((hit) => hit.endsWith('eth_getLogs') || hit.endsWith('eth_call')));
});

for (const [route, contract] of [
  ['USDC_POLYGON', '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359'],
  ['USDC_ARB', '0xaf88d065e77c8cc2239327c5edb3a432268e5831'],
  ['ETH_ARB', null],
])
  test(`${route}: only the configured native asset at depth is credited`, async () => {
    const chain = chains[route];
    assert.equal(chain.token, contract);
    const units = contract ? 1_000_001n : 10n ** 18n + 1n;
    const net = network(route, {
      head: 80_000,
      transfers: [{ to: deposit, units, block: 80_000, id: 'a'.repeat(64) }],
    });
    let time = start;
    const watch = createEvmWatch(route, { fetcher: net.fetcher, now: () => time });
    const order = { address: deposit, createdAt: start - 60_000 };
    assert.equal((await watch.check(order)).seen, units);
    assert.equal((await watch.check(order, { confirm: true })).confirmed, 0n);
    net.head += chain.depth;
    time += 6000;
    assert.equal((await watch.check(order, { confirm: true })).confirmed, units);
  });
