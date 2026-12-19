import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createUtxoWatch } from '../bot/utxo-watch.mjs';
import {
  deriveBtc,
  deriveDoge,
  deriveLtc,
  isBtcAddress,
  isDogeAddress,
  isLtcAddress,
  seedFrom,
} from '../chains/keys.mjs';

const seed = seedFrom('abandon '.repeat(11) + 'about');

test('legacy addresses match the published BIP-44 vectors and reject other coins and typos', () => {
  // m/44'/coin'/0'/0/0 of the all-"abandon" test phrase, as listed by iancoleman.io/bip39.
  assert.equal(deriveBtc(seed, 0).address, '1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA');
  assert.equal(deriveLtc(seed, 0).address, 'LUWPbpM43E2p7ZSh8cyTBEkvpHmr3cB8Ez');
  assert.equal(deriveDoge(seed, 0).address, 'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC');
  assert.equal(deriveBtc(seed, 0).privateKey, 'L4p2b9VAf8k5aUahF1JCJUzZkgNEAqLfq8DDdQiyAprQAKSbu8hf');
  assert.match(deriveLtc(seed, 0).privateKey, /^T/);
  assert.match(deriveDoge(seed, 0).privateKey, /^Q/);
  const btc = deriveBtc(seed, 1).address;
  assert.ok(isBtcAddress(btc) && !isLtcAddress(btc) && !isDogeAddress(btc));
  assert.ok(!isBtcAddress(btc.slice(0, -1) + (btc.endsWith('a') ? 'b' : 'a')));
});

// One fake chain behind every explorer of a coin, each in its own response format. `down` hosts answer 429 and the
// `liar` host invents a payment.
function chain({ address, tip, payments, down = [], liar = null }) {
  const id = (n) => n.toString(16).padStart(64, '0');
  return async (url) => {
    const { host, pathname } = new URL(url);
    if (down.includes(host)) return new Response('slow down', { status: 429 });
    const rows = host === liar ? [...payments, { n: 99, units: 10 ** 12, block: tip - 500 }] : payments;
    if (pathname.endsWith('/blocks/tip/height') || pathname.endsWith('/q/getblockcount')) return Response.json(tip);
    if (pathname.endsWith('/block/tip')) return Response.json({ height: tip });
    if (pathname.endsWith('/main')) return Response.json({ height: tip });
    if (pathname.endsWith('/txs') && host !== 'api.bitcore.io')
      return Response.json(
        rows.map((p) => ({
          txid: id(p.n),
          vin: [{ prevout: { scriptpubkey_address: 'sender' } }],
          vout: [
            { scriptpubkey_address: address, value: p.units },
            { scriptpubkey_address: 'change', value: 5 },
          ],
          status: p.block ? { confirmed: true, block_height: p.block } : { confirmed: false },
        })),
      );
    if (host === 'api.bitcore.io')
      return Response.json(
        rows.map((p) => ({ address, mintTxid: id(p.n), value: p.units, mintHeight: p.block ?? -1 })),
      );
    if (host === 'api.blockcypher.com')
      return Response.json({
        address,
        txrefs: rows
          .filter((p) => p.block)
          .map((p) => ({ tx_hash: id(p.n), tx_output_n: 0, value: p.units, block_height: p.block })),
        unconfirmed_txrefs: rows
          .filter((p) => !p.block)
          .map((p) => ({ tx_hash: id(p.n), tx_output_n: 0, value: p.units })),
      });
    if (host === 'dogechain.com')
      return Response.json({
        success: 1,
        transactions: [
          ...rows.map((p) => ({ hash: id(p.n), value: (p.units / 1e8).toFixed(8), block: p.block ?? 0 })),
          { hash: id(7), value: '-1.00000000', block: tip - 1 },
        ],
      });
    return new Response('not found', { status: 404 });
  };
}

for (const [coin, derive, depth] of [
  ['BTC', deriveBtc, 2],
  ['LTC', deriveLtc, 6],
  ['DOGE', deriveDoge, 20],
]) {
  test(`${coin}: seen in the mempool, credited only when deep enough, and one dishonest explorer cannot add to it`, async () => {
    const address = derive(seed, 1).address;
    const order = { address, createdAt: 0 };
    const payments = [];
    const net = { address, tip: 1000, payments };
    const watch = createUtxoWatch(coin, { fetcher: (url) => chain(net)(url), now: () => 0 });
    assert.deepEqual([(await watch.check(order)).seen, (await watch.check(order)).confirmed], [0n, 0n]);
    payments.push({ n: 1, units: 150_000_000, block: null });
    let r = await watch.check(order);
    assert.deepEqual([r.seen, r.confirmed], [150_000_000n, 0n]);
    payments[0].block = 1000;
    net.tip = 1000 + depth - 2; // one block short
    assert.equal((await watch.check(order)).confirmed, 0n);
    net.tip++;
    r = await watch.check(order);
    assert.equal(r.confirmed, 150_000_000n);
    assert.equal(r.txs[0].units, '150000000');
    assert.ok(r.sources.length >= 3);
    const lied = createUtxoWatch(coin, { fetcher: chain({ ...net, liar: 'api.bitcore.io' }), now: () => 0 });
    assert.equal((await lied.check(order)).confirmed, 150_000_000n);
  });
}

test('one reachable explorer raises the alert but never credits', async () => {
  const address = deriveBtc(seed, 1).address;
  const fetcher = chain({
    address,
    tip: 1000,
    payments: [{ n: 1, units: 5000, block: 900 }],
    down: ['blockstream.info', 'api.bitcore.io', 'api.blockcypher.com'],
  });
  const r = await createUtxoWatch('BTC', { fetcher, now: () => 0 }).check({ address, createdAt: 0 });
  assert.deepEqual([r.seen, r.confirmed, r.sources], [5000n, null, ['mempool.space']]);
});
