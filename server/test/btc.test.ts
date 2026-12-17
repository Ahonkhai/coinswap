// Bitcoin adapter against a simulated Esplora API. Checks deposit
// confirmations, coin selection, fees, change, valid signatures, and that
// coins already used by a pending payout are never spent twice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import { openDb } from '../src/db.js';
import { makeKeyring } from '../src/chains/hd.js';
import { BtcAdapter, selectUtxos, vsize, DUST } from '../src/chains/btc.js';
import { assetsFor } from '../src/assets.js';
import { TEST_MNEMONIC } from './helpers.js';

bitcoin.initEccLib(ecc);
const NET = bitcoin.networks.testnet;
const btc = assetsFor('testnet').find((a) => a.id === 'btc:bitcoin')!;

interface FakeUtxo { txid: string; vout: number; value: number; status: { confirmed: boolean; block_height?: number } }

function fakeEsplora() {
  const utxos = new Map<string, FakeUtxo[]>();
  const txCount = new Map<string, number>();
  const broadcasts: string[] = [];
  let tip = 1000;
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    const p = u.pathname.replace(/^\/api/, '');
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
    if (p === '/blocks/tip/height') return new Response(String(tip), { headers: { 'content-type': 'text/plain' } });
    if (p === '/fee-estimates') return json({ '2': 12.4, '6': 5 });
    let m = p.match(/^\/address\/([^/]+)\/utxo$/);
    if (m) return json(utxos.get(m[1]) ?? []);
    m = p.match(/^\/address\/([^/]+)$/);
    if (m) return json({ chain_stats: { tx_count: txCount.get(m[1]) ?? 0 }, mempool_stats: { tx_count: 0 } });
    if (p === '/tx' && init?.method === 'POST') {
      broadcasts.push(String(init.body));
      return new Response(bitcoin.Transaction.fromHex(String(init.body)).getId());
    }
    if (/^\/tx\/[0-9a-f]+\/status$/.test(p)) return json({ confirmed: false });
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return {
    fetchFn, broadcasts,
    setTip: (h: number) => (tip = h),
    fund(address: string, value: number, height?: number) {
      const list = utxos.get(address) ?? [];
      list.push({ txid: Buffer.from(bitcoin.crypto.sha256(Buffer.from(`${address}${list.length}${value}`))).toString('hex'), vout: 0, value, status: height ? { confirmed: true, block_height: height } : { confirmed: false } });
      utxos.set(address, list);
      txCount.set(address, (txCount.get(address) ?? 0) + 1);
    },
  };
}

function setup() {
  const db = openDb(':memory:');
  const keys = makeKeyring(TEST_MNEMONIC, 'testnet');
  const esplora = fakeEsplora();
  const adapter = new BtcAdapter('https://esplora.test/api', keys, 'testnet', 2, db, esplora.fetchFn);
  return { db, keys, esplora, adapter };
}

test('addresses: valid testnet bech32 deposit addresses; recipients validated per network', () => {
  const { adapter } = setup();
  assert.match(adapter.depositAddress(1), /^tb1q[0-9a-z]{38}$/);
  assert.notEqual(adapter.depositAddress(1), adapter.depositAddress(2));
  assert.equal(adapter.isValidRecipient('tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx'), true);
  assert.equal(adapter.isValidRecipient('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4'), false, 'mainnet address on testnet');
  assert.equal(adapter.isValidRecipient('nonsense'), false);
});

test('deposit counts only after the required confirmations', async () => {
  const { adapter, esplora } = setup();
  const addr = adapter.depositAddress(1);
  esplora.fund(addr, 50_000); // in mempool
  assert.deepEqual(await adapter.checkDeposit(btc, addr), { seen: 50_000n, confirmed: 0n });
  esplora.fund(addr, 20_000, 1000); // 1 confirmation at tip 1000
  assert.deepEqual(await adapter.checkDeposit(btc, addr), { seen: 70_000n, confirmed: 0n });
  esplora.setTip(1001); // now 2 confirmations
  assert.deepEqual(await adapter.checkDeposit(btc, addr), { seen: 70_000n, confirmed: 20_000n });
  assert.equal(await adapter.isFresh(addr), false);
  assert.equal(await adapter.isFresh(adapter.depositAddress(99)), true);
});

test('coin selection covers amount + fee, drops dust change', () => {
  const utxos = [{ value: 30_000n }, { value: 100_000n }, { value: 5_000n }];
  const sel = selectUtxos(utxos, 110_000n, 10)!;
  assert.equal(sel.chosen.length, 2);
  assert.equal(sel.chosen[0].value, 100_000n, 'largest first');
  assert.equal(sel.fee, BigInt(Math.ceil(vsize(2, 2) * 10)));
  assert.equal(sel.change, 130_000n - 110_000n - sel.fee);
  assert.equal(selectUtxos(utxos, 200_000n, 10), null, 'not enough funds');
  const tight = selectUtxos([{ value: 101_000n }], 100_000n, 2)!;
  assert.ok(tight.change === 0n || tight.change >= DUST);
});

test('payout spends hot + confirmed deposit coins, pays exactly, signs every input', async () => {
  const { adapter, esplora, keys, db } = setup();
  const hot = keys.btcHot().address;
  const dep = adapter.depositAddress(3);
  esplora.fund(hot, 40_000, 990);
  esplora.fund(dep, 80_000, 990);
  esplora.fund(hot, 999_999); // unconfirmed: must NOT be spent
  // The deposit becomes spendable once its order is confirmed (sweep step).
  await adapter.sweep({ deposit_address: dep, deposit_index: 3 } as never);

  const to = 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx';
  const signed = await adapter.signPayout(btc, to, 100_000n);
  const tx = bitcoin.Transaction.fromHex(signed.raw);
  assert.equal(tx.getId(), signed.txid);
  assert.equal(tx.ins.length, 2, 'both confirmed coins, not the unconfirmed one');
  const outs = tx.outs.map((o) => ({ address: bitcoin.address.fromOutputScript(o.script, NET), value: o.value }));
  assert.deepEqual(outs[0], { address: to, value: 100_000n });
  assert.equal(outs[1].address, hot, 'change returns to the hot wallet');
  const fee = 120_000n - 100_000n - outs[1].value;
  assert.equal(fee, BigInt(Math.ceil(vsize(2, 2) * 12.4)), 'fee from the 2-block estimate');
  assert.ok(tx.ins.every((i) => i.witness.length === 2), 'every input is signed');

  // While that payout is pending, its coins are reserved and cannot be spent again.
  db.raw.prepare(`INSERT INTO orders (id, token_hash, status, from_asset, to_asset, send_amount, quoted_receive, recipient, deposit_address, deposit_index, created_at, expires_at, updated_at)
    VALUES (1, 'x', 'paying', 'eth:ethereum', 'btc:bitcoin', '1', '1', ?, 'addr-x', 1, 0, 0, 0)`).run(to);
  db.raw.prepare(`INSERT INTO payouts (order_id, chain, asset, to_address, amount, status, txid, raw_tx, usd_value, created_at, updated_at)
    VALUES (1, 'bitcoin', 'btc:bitcoin', ?, '100000', 'broadcast', ?, ?, 1, 0, 0)`).run(to, signed.txid, signed.raw);
  await assert.rejects(adapter.signPayout(btc, to, 10_000n), /Not enough confirmed bitcoin/);
  assert.equal(await adapter.hotBalance(), 0n);
});

test('broadcast posts the raw transaction', async () => {
  const { adapter, esplora, keys } = setup();
  esplora.fund(keys.btcHot().address, 60_000, 990);
  const signed = await adapter.signPayout(btc, 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', 20_000n);
  await adapter.broadcast(signed);
  assert.equal(esplora.broadcasts[0], signed.raw);
});
