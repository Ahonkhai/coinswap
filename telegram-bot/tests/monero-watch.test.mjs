import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ed25519 } from '@noble/curves/ed25519.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { base58xmr } from '@scure/base';
import { createMoneroWatch, ownedOutputs, providers } from '../bot/monero-watch.mjs';
import {
  deriveXmr,
  hashToScalar,
  isXmrAddress,
  moneroSpendKey,
  moneroViewKey,
  scalarBytes,
  seedFrom,
} from '../chains/keys.mjs';

const seed = seedFrom('abandon '.repeat(11) + 'about');
const Point = ed25519.Point;
const G = Point.BASE;
const H = Point.fromBytes(Buffer.from('8b655970153799af2aeadc9ff1add0ea6c7251d54154cfa92c173a0dd39c1f94', 'hex'));
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const scalar = (h) => BigInt('0x' + Buffer.from(h, 'hex').reverse().toString('hex'));
const main = deriveXmr(seed, 0);
const viewKey = moneroViewKey(main.privateKey);
const view = scalar(viewKey);

test('the main address carries the wallet keys; subaddresses follow the rule checked against a public wallet', () => {
  const bytes = Buffer.from(base58xmr.decode(main.address));
  assert.equal(bytes[0], 18);
  assert.equal(hex(G.multiply(scalar(main.privateKey)).toBytes()), hex(bytes.subarray(1, 33)));
  assert.equal(hex(G.multiply(view).toBytes()), hex(bytes.subarray(33, 65)));
  // The Monero General Fund publishes its view key. Its donation subaddress is index 0/70 of its main address:
  // spend = B + Hs("SubAddr\0" | view | 0 | 70)·G, view = a·spend.
  const fund = Buffer.from(
    base58xmr.decode('44AFFq5kSiGBoZ4NMDwYtN18obc8AemS33DBLWs3H7otXft3XjrpDtQGv7SqSsaBYBb98uNbr2VBBEt7f2wfn3RVGQBEP3A'),
  );
  const fundView = Buffer.from('f359631075708155cc3d92a32b75a7d02a5dcf27756707b47a2b31b21c389501', 'hex');
  const index = Buffer.alloc(8);
  index.writeUInt32LE(70, 4);
  const spend = Point.fromBytes(fund.subarray(1, 33)).add(
    G.multiply(hashToScalar(Buffer.from('SubAddr\0'), fundView, index)),
  );
  const body = Buffer.concat([Buffer.of(42), spend.toBytes(), spend.multiply(scalar(hex(fundView))).toBytes()]);
  assert.equal(
    base58xmr.encode(Buffer.concat([body, keccak_256(body).subarray(0, 4)])),
    '888tNkZrPN6JsEgekjMnABU4TBzc2Dt29EPAvkRxbANsAnjyPbb3iQ1YBRk1UXcdRsiKc9dhwMVgN5S9cQUiyoogDavup3H',
  );
  const deposit = deriveXmr(seed, 3);
  assert.match(deposit.address, /^8/);
  assert.equal(deposit.privateKey, main.privateKey);
  assert.ok(isXmrAddress(deposit.address) && deposit.address !== deriveXmr(seed, 4).address);
  assert.ok(!isXmrAddress(deposit.address.slice(0, -1) + (deposit.address.endsWith('a') ? 'b' : 'a')));
});

// A transaction paying `amount` to output 1 of a subaddress, built the way a sending wallet does. `claimed` is the
// amount the commitment really holds: a sender can encrypt any number it likes next to it.
function payment(address, amount, { claimed = amount, perOutputKey = false } = {}) {
  const bytes = Buffer.from(base58xmr.decode(address));
  const D = Point.fromBytes(bytes.subarray(1, 33));
  const C = Point.fromBytes(bytes.subarray(33, 65));
  const s = 987654321n;
  const tail = Buffer.concat([C.multiply(s).multiply(8n).toBytes(), Buffer.of(1)]);
  const shared = scalarBytes(hashToScalar(tail));
  const pad = keccak_256(Buffer.concat([Buffer.from('amount'), shared]));
  const plain = Buffer.alloc(8);
  plain.writeBigUInt64LE(amount);
  const R = [...D.multiply(s).toBytes()];
  const decoy = [...G.multiply(5n).toBytes()];
  return {
    version: 2,
    vout: [
      { amount: 0, target: { tagged_key: { key: hex(G.multiply(77n).toBytes()), view_tag: '00' } } },
      {
        amount: 0,
        target: {
          tagged_key: {
            key: hex(G.multiply(hashToScalar(tail)).add(D).toBytes()),
            view_tag: hex(keccak_256(Buffer.concat([Buffer.from('view_tag'), tail])).subarray(0, 1)),
          },
        },
      },
    ],
    extra: perOutputKey ? [1, ...decoy, 2, 3, 0, 0, 0, 4, 2, ...decoy, ...R] : [1, ...R, 2, 3, 0, 0, 0],
    rct_signatures: {
      type: 6,
      ecdhInfo: [{ amount: '00'.repeat(8) }, { amount: hex(plain.map((b, k) => b ^ pad[k])) }],
      outPk: [
        hex(G.multiply(9n).toBytes()),
        hex(
          G.multiply(hashToScalar(Buffer.from('commitment_mask'), shared))
            .add(H.multiply(claimed))
            .toBytes(),
        ),
      ],
    },
  };
}

test('the view key opens payments to its subaddresses and nothing else; a lied amount is refused', () => {
  const deposit = deriveXmr(seed, 5).address;
  const spend = moneroSpendKey(deposit);
  assert.deepEqual(ownedOutputs(payment(deposit, 1_230_000_000_000n), view), [{ spend, units: 1_230_000_000_000n }]);
  assert.deepEqual(ownedOutputs(payment(deposit, 5n, { perOutputKey: true }), view), [{ spend, units: 5n }]);
  assert.deepEqual(ownedOutputs(payment(deposit, 1_000_000n, { claimed: 1n }), view), []);
  assert.deepEqual(ownedOutputs(payment(deposit, 1_000_000n), view + 1n), []);
  assert.deepEqual(ownedOutputs({ vout: [], extra: 'junk' }, view), []);
});

// A fake chain on every node: block `height` holds the transactions in `blocks[height]`.
function nodes({ blocks, down = [] }) {
  const net = { tip: 0, blocks, requests: 0 };
  const blockHash = (height) => height.toString(16).padStart(64, '0');
  const txHash = (height, i) => (height * 1000 + i).toString(16).padStart(64, '0');
  net.fetcher = async (url, init) => {
    const { host, pathname } = new URL(url);
    net.requests++;
    if (down.includes(host)) return new Response('busy', { status: 503 });
    const body = JSON.parse(init.body);
    const ok = (result) => Response.json({ result: { status: 'OK', ...result } });
    if (pathname === '/get_transactions') {
      assert.equal(body.prune, true);
      return Response.json({
        status: 'OK',
        txs: body.txs_hashes.map((id) => {
          const n = parseInt(id.slice(-12), 16);
          return { tx_hash: id, in_pool: false, as_json: JSON.stringify(net.blocks[Math.floor(n / 1000)][n % 1000]) };
        }),
      });
    }
    if (body.method === 'get_last_block_header') return ok({ block_header: { height: net.tip } });
    if (body.method === 'get_block_headers_range') {
      const headers = [];
      for (let h = body.params.start_height; h <= body.params.end_height; h++)
        headers.push({ height: h, hash: blockHash(h) });
      return ok({ headers });
    }
    const { height } = body.params;
    return ok({
      block_header: { hash: blockHash(height) },
      tx_hashes: (net.blocks[height] ?? []).map((_, i) => txHash(height, i)),
    });
  };
  return net;
}

test('a deposit is seen in its first block and credited ten blocks deep, once two nodes have scanned it', async () => {
  const deposit = deriveXmr(seed, 5).address;
  const other = deriveXmr(seed, 6).address;
  const net = nodes({ blocks: { 102: [payment(other, 7n), payment(deposit, 2_500_000_000_000n)] } });
  net.tip = 101;
  const watch = createMoneroWatch({ viewKey, fetcher: (...a) => net.fetcher(...a), now: () => 0 });
  const order = { address: deposit, createdAt: 0 };
  assert.deepEqual([(await watch.check(order)).seen, (await watch.check(order)).confirmed], [0n, 0n]);
  net.tip = 102;
  let r = await watch.check(order);
  assert.deepEqual([r.seen, r.confirmed, r.sources.length], [2_500_000_000_000n, 0n, providers.length]);
  net.tip = 110;
  assert.equal((await watch.check(order)).confirmed, 0n);
  net.tip = 111;
  r = await watch.check(order);
  assert.equal(r.confirmed, 2_500_000_000_000n);
  assert.equal(r.txs[0].units, '2500000000000');
  // The other order's payment in the same block is its own.
  assert.equal((await watch.check({ address: other, createdAt: 0 })).confirmed, 7n);
  // Scanned blocks are not downloaded again.
  const before = net.requests;
  await watch.check(order);
  assert.ok(net.requests - before <= providers.length * 2);
});

test('one reachable node shows the deposit but cannot credit it', async () => {
  const deposit = deriveXmr(seed, 5).address;
  const [, ...rest] = providers.map((p) => new URL(p.url).host);
  const net = nodes({ blocks: { 102: [payment(deposit, 9n)] }, down: rest });
  net.tip = 105;
  const watch = createMoneroWatch({ viewKey, fetcher: net.fetcher, now: () => 0 });
  const r = await watch.check({ address: deposit, createdAt: 0 });
  assert.deepEqual([r.seen, r.confirmed, r.sources.length], [9n, null, 1]);
});
