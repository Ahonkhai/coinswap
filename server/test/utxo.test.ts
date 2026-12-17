// Bitcoin, Litecoin (Esplora API) and Dogecoin (Blockbook API) against
// simulated services: confirmations, coin selection, fees, change, valid
// signatures, legacy inputs, and no double-spending of reserved coins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { openDb } from '../src/db.js';
import { makeKeyring } from '../src/chains/hd.js';
import { UtxoAdapter, selectUtxos } from '../src/chains/utxo.js';
import { EsploraBackend, BlockbookBackend } from '../src/chains/utxoBackends.js';
import { utxoCoin, txSize, type UtxoChain } from '../src/chains/utxoCoins.js';
import { assetsFor } from '../src/assets.js';
import { TEST_MNEMONIC } from './helpers.js';

bitcoin.initEccLib(ecc);
const asset = (id: string) => assetsFor('mainnet').find((a) => a.id === id)!;
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });

/** A tiny fake chain: funding transactions are real, decodable transactions paying our addresses. */
function fakeChain(network: bitcoin.Network) {
  const utxos = new Map<string, { txid: string; vout: number; value: bigint; height?: number }[]>();
  const txs = new Map<string, string>();
  const broadcasts: string[] = [];
  let tip = 1000;
  return {
    utxos, txs, broadcasts,
    setTip: (h: number) => (tip = h),
    tip: () => tip,
    /** Create a real transaction paying `value` to `address` and register it. */
    fund(address: string, value: bigint, height?: number) {
      const tx = new bitcoin.Transaction();
      tx.version = 1;
      tx.addInput(Buffer.from(bitcoin.crypto.sha256(Buffer.from(`${address}${value}${txs.size}`))), 0);
      tx.addOutput(bitcoin.address.toOutputScript(address, network), value);
      const txid = tx.getId();
      txs.set(txid, tx.toHex());
      const list = utxos.get(address) ?? [];
      list.push({ txid, vout: 0, value, height });
      utxos.set(address, list);
    },
  };
}

function esploraFetch(chain: ReturnType<typeof fakeChain>) {
  return (async (url: string | URL, init?: RequestInit) => {
    const p = new URL(String(url)).pathname.replace(/^\/api/, '');
    if (p === '/blocks/tip/height') return new Response(String(chain.tip()));
    if (p === '/fee-estimates') return json({ '2': 12.4 });
    let m = p.match(/^\/address\/([^/]+)\/utxo$/);
    if (m) return json((chain.utxos.get(m[1]) ?? []).map((u) => ({ txid: u.txid, vout: u.vout, value: Number(u.value), status: u.height ? { confirmed: true, block_height: u.height } : { confirmed: false } })));
    m = p.match(/^\/address\/([^/]+)$/);
    if (m) return json({ chain_stats: { tx_count: chain.utxos.get(m[1])?.length ?? 0 }, mempool_stats: { tx_count: 0 } });
    m = p.match(/^\/tx\/([0-9a-f]+)\/hex$/);
    if (m) return new Response(chain.txs.get(m[1]) ?? '', { status: chain.txs.has(m[1]) ? 200 : 404 });
    if (p === '/tx' && init?.method === 'POST') {
      chain.broadcasts.push(String(init.body));
      return new Response(bitcoin.Transaction.fromHex(String(init.body)).getId());
    }
    if (/^\/tx\/[0-9a-f]+\/status$/.test(p)) return json({ confirmed: false });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
}

function blockbookFetch(chain: ReturnType<typeof fakeChain>) {
  return (async (url: string | URL) => {
    const u = new URL(String(url));
    const p = u.pathname;
    let m = p.match(/^\/api\/v2\/utxo\/(.+)$/);
    if (m) return json((chain.utxos.get(m[1]) ?? []).map((x) => ({ txid: x.txid, vout: x.vout, value: x.value.toString(), confirmations: x.height ? chain.tip() - x.height + 1 : 0 })));
    m = p.match(/^\/api\/v2\/address\/(.+)$/);
    if (m) return json({ txs: chain.utxos.get(m[1])?.length ?? 0, unconfirmedTxs: 0 });
    m = p.match(/^\/api\/v2\/tx\/([0-9a-f]+)$/);
    if (m) return chain.txs.has(m[1]) ? json({ hex: chain.txs.get(m[1]), confirmations: 0 }) : json({ error: 'not found' });
    if (p === '/api/v2/estimatefee/2') return json({ result: '0.012' }); // DOGE per kB
    m = p.match(/^\/api\/v2\/sendtx\/([0-9a-f]+)$/);
    if (m) {
      chain.broadcasts.push(m[1]);
      return json({ result: bitcoin.Transaction.fromHex(m[1]).getId() });
    }
    return json({ error: 'not found' });
  }) as typeof fetch;
}

function setup(chainName: UtxoChain) {
  const db = openDb(':memory:');
  const keys = makeKeyring(TEST_MNEMONIC, 'mainnet');
  const coin = utxoCoin(chainName, 'mainnet');
  const chain = fakeChain(coin.network);
  const backend = chainName === 'dogecoin' ? new BlockbookBackend('https://bb.test', '', blockbookFetch(chain)) : new EsploraBackend('https://esplora.test/api', esploraFetch(chain));
  const adapter = new UtxoAdapter(coin, backend, keys, chainName === 'dogecoin' ? 6 : 2, db);
  return { db, keys, coin, chain, adapter };
}

const decode = (hex: string, network: bitcoin.Network) => {
  const tx = bitcoin.Transaction.fromHex(hex);
  return { tx, outs: tx.outs.map((o) => ({ address: bitcoin.address.fromOutputScript(o.script, network), value: o.value })) };
};

test('addresses: Bitcoin bc1, Litecoin ltc1, Dogecoin D…; recipients validated per coin', () => {
  const btc = setup('bitcoin').adapter, ltc = setup('litecoin').adapter, doge = setup('dogecoin').adapter;
  assert.match(btc.depositAddress(1), /^bc1q[0-9a-z]{38}$/);
  assert.match(ltc.depositAddress(1), /^ltc1q[0-9a-z]{38}$/);
  assert.match(doge.depositAddress(1), /^D[1-9A-HJ-NP-Za-km-z]{33}$/);
  assert.equal(doge.isValidRecipient('DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC'), true);
  assert.equal(doge.isValidRecipient('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'), false, 'bitcoin address is not a DOGE address');
  assert.equal(ltc.isValidRecipient('ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh'), true);
  assert.equal(ltc.isValidRecipient('DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC'), false);
  assert.equal(btc.isValidRecipient('ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh'), false);
});

for (const name of ['bitcoin', 'litecoin', 'dogecoin'] as const) {
  test(`${name}: deposit counts only after the required confirmations; fresh-address check`, async () => {
    const { adapter, chain } = setup(name);
    const need = name === 'dogecoin' ? 6 : 2;
    const addr = adapter.depositAddress(1);
    assert.equal(await adapter.isFresh(addr), true);
    chain.fund(addr, 50_000_000n); // in mempool
    assert.deepEqual(await adapter.checkDeposit(asset('btc:bitcoin'), addr), { seen: 50_000_000n, confirmed: 0n });
    chain.fund(addr, 20_000_000n, 1000);
    chain.setTip(1000 + need - 2);
    assert.equal((await adapter.checkDeposit(asset('btc:bitcoin'), addr)).confirmed, 0n);
    chain.setTip(1000 + need - 1);
    assert.equal((await adapter.checkDeposit(asset('btc:bitcoin'), addr)).confirmed, 20_000_000n);
    assert.equal(await adapter.isFresh(addr), false);
  });
}

test('coin selection respects each coin’s dust limit', () => {
  const btc = utxoCoin('bitcoin', 'mainnet'), doge = utxoCoin('dogecoin', 'mainnet');
  const sel = selectUtxos([{ value: 30_000n }, { value: 100_000n }], 110_000n, 10, btc)!;
  assert.equal(sel.chosen.length, 2);
  assert.equal(sel.fee, BigInt(Math.ceil(txSize('p2wpkh', 2, 2) * 10)));
  // DOGE: 1 input + 2 outputs = 226 bytes × 1,000 = 0.00226 DOGE fee. Leaving 0.005 DOGE of
  // change would be dust there (limit 0.01 DOGE), so it is dropped and goes to the fee.
  const amount = 200_000_000n - 226_000n - 500_000n;
  const d = selectUtxos([{ value: 200_000_000n }], amount, 1000, doge)!;
  assert.equal(d.change, 0n);
  assert.equal(d.fee, 200_000_000n - amount);
  // …whereas 0.0127 DOGE of change is above the limit and is kept.
  assert.equal(selectUtxos([{ value: 200_000_000n }], 198_500_000n, 1000, doge)!.change, 1_274_000n);
});

for (const name of ['bitcoin', 'litecoin'] as const) {
  test(`${name}: SegWit payout spends hot + confirmed deposits, exact amount, change home, all signed`, async () => {
    const { adapter, chain, keys, coin } = setup(name);
    const hot = keys.utxoHot(coin).address;
    const dep = adapter.depositAddress(3);
    chain.fund(hot, 40_000n, 990);
    chain.fund(dep, 80_000n, 990);
    chain.fund(hot, 9_999_999n); // unconfirmed: must not be spent
    await adapter.sweep({ deposit_address: dep, deposit_index: 3 } as never);
    const to = name === 'bitcoin' ? 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' : 'ltc1qjmxnz78nmc8nq77wuxh25n2es7rzm5c2rkk4wh';
    const signed = await adapter.signPayout(asset('btc:bitcoin'), to, 100_000n);
    const { tx, outs } = decode(signed.raw, coin.network);
    assert.equal(tx.getId(), signed.txid);
    assert.equal(tx.ins.length, 2);
    assert.deepEqual(outs[0], { address: to, value: 100_000n });
    assert.equal(outs[1].address, hot);
    assert.equal(120_000n - 100_000n - outs[1].value, BigInt(Math.ceil(txSize('p2wpkh', 2, 2) * 12.4)));
    assert.ok(tx.ins.every((i) => i.witness.length === 2), 'SegWit signatures present');
  });
}

test('dogecoin: legacy payout includes previous transactions, pays exactly, respects DOGE fee floor', async () => {
  const { adapter, chain, keys, coin, db } = setup('dogecoin');
  const hot = keys.utxoHot(coin).address;
  const dep = adapter.depositAddress(4);
  chain.fund(hot, 50_000_000_000n, 990); // 500 DOGE
  chain.fund(dep, 120_000_000_000n, 990); // 1,200 DOGE from a customer
  chain.setTip(1000);
  await adapter.sweep({ deposit_address: dep, deposit_index: 4 } as never);
  const to = 'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC';
  const amount = 150_000_000_000n; // 1,500 DOGE
  const signed = await adapter.signPayout(asset('doge:dogecoin'), to, amount);
  const { tx, outs } = decode(signed.raw, coin.network);
  assert.equal(tx.ins.length, 2);
  assert.ok(tx.ins.every((i) => i.script.length > 100 && i.witness.length === 0), 'legacy scriptSig signatures, no witness');
  assert.deepEqual(outs[0], { address: to, value: amount });
  assert.equal(outs[1].address, hot);
  const fee = 170_000_000_000n - amount - outs[1].value;
  assert.equal(fee, BigInt(Math.ceil(txSize('p2pkh', 2, 2) * 1200)), '0.012 DOGE/kB estimate → 1,200 koinu/byte');
  assert.ok(fee >= BigInt(txSize('p2pkh', 2, 2) * 1000), 'at least the 0.01 DOGE/kB minimum');

  // Coins used by a pending payout are reserved.
  db.raw.prepare(`INSERT INTO orders (id, token_hash, status, from_asset, to_asset, send_amount, quoted_receive, recipient, deposit_address, deposit_index, created_at, expires_at, updated_at)
    VALUES (1, 'x', 'paying', 'eth:ethereum', 'doge:dogecoin', '1', '1', ?, 'addr-x', 1, 0, 0, 0)`).run(to);
  db.raw.prepare(`INSERT INTO payouts (order_id, chain, asset, to_address, amount, status, txid, raw_tx, usd_value, created_at, updated_at)
    VALUES (1, 'dogecoin', 'doge:dogecoin', ?, ?, 'broadcast', ?, ?, 1, 0, 0)`).run(to, amount.toString(), signed.txid, signed.raw);
  assert.equal(await adapter.hotBalance(), 0n);

  await adapter.broadcast(signed);
  assert.equal(chain.broadcasts.at(-1), signed.raw);
});

test('dogecoin: payouts below the dust limit are refused; deposits of other chains are never spent', async () => {
  const { adapter, chain, keys, coin, db } = setup('dogecoin');
  chain.fund(keys.utxoHot(coin).address, 10_000_000_000n, 990);
  chain.setTip(1000);
  await assert.rejects(adapter.signPayout(asset('doge:dogecoin'), 'DBus3bamQjgJULBJtYXpEzDWQRwF5iwxgC', 500_000n), /dust/);
  // A Bitcoin deposit in the shared table must not be treated as Dogecoin.
  db.raw.prepare(`INSERT INTO btc_spendable (address, derivation_index, chain) VALUES ('bc1qsomething', 9, 'bitcoin')`).run();
  assert.equal(await adapter.hotBalance(), 10_000_000_000n);
});
