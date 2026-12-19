import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sha256 } from '@noble/hashes/sha2.js';
import { createBase58check } from '@scure/base';
import { createTronWatch, USDT_TRC20 } from '../bot/tron-watch.mjs';
import { deriveTron, seedFrom } from '../chains/keys.mjs';

const seed = seedFrom('abandon '.repeat(11) + 'about');
const b58 = createBase58check(sha256);
const hex20 = (address) => Buffer.from(b58.decode(address)).subarray(1).toString('hex');
const topic = (address) => '0x' + hex20(address).padStart(64, '0');
const USDT_HEX = '0x' + hex20(USDT_TRC20);
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';
const deposit = deriveTron(seed, 1).address;
const sender = deriveTron(seed, 9).address;
const start = Date.UTC(2026, 10, 30, 12);

// One fake TRON network behind every provider URL. `down` hosts answer 429, the `liar` host reports a huge balance,
// and `swept` means the money was moved out again: balances drop, transfer history stays.
function network({ head, transfers, down = [], liar = null, swept = false }) {
  const net = { head, hits: [] };
  const into = (address, solid) =>
    transfers.filter((t) => t.to === address && t.block <= (solid ? net.head - 20 : net.head));
  net.fetcher = async (url, init) => {
    const { host, pathname, searchParams } = new URL(url);
    net.hits.push(host);
    if (down.includes(host)) return new Response('slow down', { status: 429 });
    const body = init?.body ? JSON.parse(init.body) : null;
    if (pathname.startsWith('/v1/accounts/')) {
      const rows = into(pathname.split('/')[3], searchParams.get('only_confirmed') === 'true');
      return Response.json({
        success: true,
        data: rows.map((t) => ({
          transaction_id: t.id,
          to: t.to,
          from: sender,
          type: 'Transfer',
          value: String(t.units),
          token_info: { address: USDT_TRC20 },
        })),
      });
    }
    if (body?.method === 'eth_blockNumber')
      return Response.json({ jsonrpc: '2.0', id: 1, result: '0x' + net.head.toString(16) });
    if (body?.method === 'eth_getLogs') {
      const [{ address, topics, fromBlock, toBlock }] = body.params;
      const from = parseInt(fromBlock, 16);
      const to = parseInt(toBlock, 16);
      if (to - from >= 5000)
        return Response.json({
          jsonrpc: '2.0',
          id: 1,
          error: { code: -32602, message: 'exceed max block range: 5000' },
        });
      const rows = transfers.filter(
        (t) =>
          address === USDT_HEX &&
          topics[0] === TRANSFER &&
          topic(t.to) === topics[2] &&
          t.block >= from &&
          t.block <= to,
      );
      return Response.json({
        jsonrpc: '2.0',
        id: 1,
        result: rows.map((t, i) => ({
          address: USDT_HEX,
          topics: [TRANSFER, topic(sender), topic(t.to)],
          data: '0x' + t.units.toString(16).padStart(64, '0'),
          blockNumber: '0x' + t.block.toString(16),
          transactionHash: '0x' + t.id,
          logIndex: '0x' + i.toString(16),
          removed: false,
        })),
      });
    }
    if (pathname.endsWith('/triggerconstantcontract')) {
      const owner = body.parameter.slice(24) === hex20(deposit) ? deposit : null;
      let units =
        swept || !owner ? 0n : into(owner, pathname.startsWith('/walletsolidity')).reduce((n, t) => n + t.units, 0n);
      if (host === liar) units = 10n ** 15n;
      return Response.json({ result: { result: true }, constant_result: [units.toString(16).padStart(64, '0')] });
    }
    return new Response('not found', { status: 404 });
  };
  return net;
}

test('money is seen at once and credited only when two providers vouch for the solid amount', async () => {
  let time = start;
  const net = network({
    head: 50_000,
    transfers: [{ to: deposit, units: 100_000_000n, block: 49_995, id: 'a'.repeat(64) }],
  });
  const watch = createTronWatch({ fetcher: net.fetcher, now: () => time });
  // Twenty hours old: the log scan must split into windows below the 5000-block cap.
  const order = { address: deposit, createdAt: time - 20 * 3_600_000 };
  const early = await watch.check(order);
  assert.equal(early.seen, 100_000_000n);
  assert.equal(early.confirmed, null);
  assert.equal((await watch.check(order, { confirm: true })).confirmed, 0n);
  net.head = 50_020;
  time += 6_000;
  const solid = await watch.check(order, { confirm: true });
  assert.equal(solid.confirmed, 100_000_000n);
  assert.deepEqual(
    solid.txs.map((t) => [t.id, t.from, t.units]),
    [['a'.repeat(64), sender, '100000000']],
  );
  assert.deepEqual(solid.sources.sort(), ['Pocket', 'PublicNode', 'TronGrid', 'TronStack', 'ZAN']);
});

test('rate limits and dead nodes fail over and back off; one dishonest node cannot inflate a deposit', async () => {
  const net = network({
    head: 50_000,
    transfers: [{ to: deposit, units: 100_000_000n, block: 49_000, id: 'b'.repeat(64) }],
    down: ['api.trongrid.io', 'tron.api.pocket.network'],
    liar: 'api.zan.top',
  });
  const watch = createTronWatch({ fetcher: net.fetcher, now: () => start });
  const order = { address: deposit, createdAt: start - 3_600_000 };
  const r = await watch.check(order, { confirm: true });
  assert.equal(r.confirmed, 100_000_000n);
  assert.deepEqual(r.sources.sort(), ['PublicNode', 'TronStack', 'ZAN']);
  const limited = net.hits.filter((h) => h === 'api.trongrid.io').length;
  await watch.check(order, { confirm: true });
  assert.equal(net.hits.filter((h) => h === 'api.trongrid.io').length, limited);
});

test('money moved out after the key alert still credits from transfer history', async () => {
  const net = network({
    head: 50_000,
    transfers: [{ to: deposit, units: 100_000_000n, block: 49_000, id: 'c'.repeat(64) }],
    swept: true,
  });
  const watch = createTronWatch({ fetcher: net.fetcher, now: () => start });
  const r = await watch.check({ address: deposit, createdAt: start - 3_600_000 }, { confirm: true });
  assert.equal(r.confirmed, 100_000_000n);
});

test('a single reachable provider can raise the key alert but never credits', async () => {
  const net = network({
    head: 50_000,
    transfers: [{ to: deposit, units: 100_000_000n, block: 49_000, id: 'd'.repeat(64) }],
    down: ['api.trongrid.io', 'tron-rpc.publicnode.com', 'tron.api.pocket.network', 'api.zan.top'],
  });
  const watch = createTronWatch({ fetcher: net.fetcher, now: () => start });
  const r = await watch.check({ address: deposit, createdAt: start - 3_600_000 }, { confirm: true });
  assert.equal(r.seen, 100_000_000n);
  assert.equal(r.confirmed, null);
  assert.deepEqual(r.sources, ['TronStack']);
});
