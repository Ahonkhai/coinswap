// Cardano (ADA) against a simulated Blockfrost API. Every signed transaction
// is decoded: inputs, outputs, change, fee, TTL and each input's signature.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as C from '@emurgo/cardano-serialization-lib-nodejs';
import { openDb } from '../src/db.js';
import { makeKeyring } from '../src/chains/hd.js';
import { CardanoAdapter, blockfrostApi, type CardanoApi, type CardanoParams, type CardanoUtxo } from '../src/chains/cardano.js';
import { assetsFor } from '../src/assets.js';
import { TEST_MNEMONIC } from './helpers.js';

const ada = assetsFor('mainnet').find((a) => a.id === 'ada:cardano')!;
const PARAMS: CardanoParams = {
  minFeeA: 44n, minFeeB: 155_381n, maxTxSize: 16_384, maxValSize: 5_000, coinsPerUtxoByte: 4_310n, keyDeposit: 2_000_000n, poolDeposit: 500_000_000n,
};
const hash = (n: number) => n.toString(16).padStart(64, '0');

const keyCred = (seed: number) => C.Credential.from_keyhash(C.PrivateKey.from_normal_bytes(Buffer.alloc(32, seed)).to_public().hash());
const scriptCred = () => C.Credential.from_scripthash(C.ScriptHash.from_bytes(Buffer.alloc(28, 1)));
const base = (net: number, pay: C.Credential, stake = keyCred(99)) => C.BaseAddress.new(net, pay, stake).to_address().to_bech32();
const CUSTOMER = base(1, keyCred(7));

function fakeApi() {
  const utxos = new Map<string, CardanoUtxo[]>();
  const heights = new Map<string, number>();
  const mempool = new Set<string>();
  const submitted: Buffer[] = [];
  const state = { tip: { height: 1000, slot: 50_000 }, submitError: null as Error | null };
  let n = 0;
  const api: CardanoApi = {
    tip: async () => state.tip,
    utxos: async (a) => utxos.get(a) ?? [],
    isUnused: async (a) => !utxos.has(a),
    params: async () => PARAMS,
    submit: async (cbor) => {
      if (state.submitError) throw state.submitError;
      submitted.push(Buffer.from(cbor));
    },
    txHeight: async (h) => heights.get(h) ?? null,
    inMempool: async (h) => mempool.has(h),
  };
  const fund = (address: string, lovelace: bigint, height = 900, tokens = false) => {
    const u = { txHash: hash(++n), index: 0, lovelace, tokens };
    utxos.set(address, [...(utxos.get(address) ?? []), u]);
    heights.set(u.txHash, height);
    return u;
  };
  return { api, utxos, heights, mempool, submitted, state, fund };
}

function setup(mode: 'mainnet' | 'testnet' = 'mainnet', mnemonic = TEST_MNEMONIC) {
  const f = fakeApi();
  const db = openDb(':memory:');
  const adapter = new CardanoAdapter(makeKeyring(mnemonic, mode).entropy(), mode, f.api, 15, db);
  return { ...f, db, adapter };
}

function decode(raw: string) {
  const { cbor, ttl } = JSON.parse(raw) as { cbor: string; ttl: number };
  const tx = C.FixedTransaction.from_hex(cbor);
  const body = tx.body();
  const ins = Array.from({ length: body.inputs().len() }, (_, i) => body.inputs().get(i));
  const outs = Array.from({ length: body.outputs().len() }, (_, i) => body.outputs().get(i)).map((o) => ({
    address: o.address().to_bech32(),
    lovelace: BigInt(o.amount().coin().to_str()),
    tokens: !!o.amount().multiasset(),
  }));
  const wits = tx.witness_set().vkeys()!;
  const signers = Array.from({ length: wits.len() }, (_, i) => wits.get(i)).map((w) => ({
    keyHash: w.vkey().public_key().hash().to_hex(),
    ok: w.vkey().public_key().verify(tx.transaction_hash().to_bytes(), w.signature()),
  }));
  return { tx, cbor, ttl, body, ins, outs, signers, fee: BigInt(body.fee().to_str()), bodyTtl: Number(body.ttl_bignum()!.to_str()) };
}
const paymentKeyHash = (address: string) => C.Address.from_bech32(address).payment_cred()!.to_keyhash()!.to_hex();

test('keys match Eternl/Yoroi/Lace: the standard CIP-1852 test vector', () => {
  const abandon = `${'abandon '.repeat(11)}about`;
  const { adapter } = setup('mainnet', abandon);
  assert.equal(adapter.hotAddress(), 'addr1qy8ac7qqy0vtulyl7wntmsxc6wex80gvcyjy33qffrhm7sh927ysx5sftuw0dlft05dz3c7revpf7jx0xnlcjz3g69mq4afdhv');
});

test('addresses: one per order (second account), testnet prefix, recipients validated', () => {
  const { adapter } = setup();
  const d1 = adapter.depositAddress(1);
  const d2 = adapter.depositAddress(2);
  assert.match(d1, /^addr1q[02-9ac-hj-np-z]{50,}$/);
  assert.notEqual(d1, d2);
  assert.notEqual(d1, adapter.hotAddress());
  const stake = (a: string) => C.BaseAddress.from_address(C.Address.from_bech32(a))!.stake_cred().to_keyhash()!.to_hex();
  assert.equal(stake(d1), stake(d2), 'deposits share one stake key (one wallet account)');
  assert.notEqual(stake(d1), stake(adapter.hotAddress()));
  assert.match(setup('testnet').adapter.depositAddress(1), /^addr_test1q/);

  assert.ok(adapter.isValidRecipient(CUSTOMER), 'base address');
  assert.ok(adapter.isValidRecipient(C.EnterpriseAddress.new(1, keyCred(8)).to_address().to_bech32()), 'enterprise address');
  assert.ok(!adapter.isValidRecipient(C.RewardAddress.new(1, keyCred(8)).to_address().to_bech32()), 'stake address cannot receive');
  assert.ok(!adapter.isValidRecipient(base(1, scriptCred())), 'script address: could lock coins');
  assert.ok(!adapter.isValidRecipient(base(0, keyCred(7))), 'testnet address on mainnet');
  assert.ok(!adapter.isValidRecipient(adapter.hotAddress()), 'never pay ourselves');
  const hotPay = C.Credential.from_keyhash(C.Ed25519KeyHash.from_hex(paymentKeyHash(adapter.hotAddress())));
  assert.ok(!adapter.isValidRecipient(base(1, hotPay)), 'our payment key with another stake key');
  assert.ok(!adapter.isValidRecipient(CUSTOMER.slice(0, -1) + (CUSTOMER.endsWith('q') ? 'p' : 'q')), 'bad checksum');
  assert.ok(!adapter.isValidRecipient('0x6b175474e89094c44da98b954eedeac495271d0f'));
  assert.ok(!adapter.isValidRecipient('DdzFFzCqrhsw3prhfMFDNFowbzUku3QmrMwarfjUbWXRisodn97R436SHc1rimp4MhPNmbdYb1aTdqtGSJixMVMi5MkArDQJ6Sc1n3Ez'), 'Byron');
});

test('deposits: seen at once, confirmed after 15 blocks; fresh-address check', async () => {
  const { adapter, fund, state } = setup();
  const dep = adapter.depositAddress(3);
  assert.equal(await adapter.isFresh(dep), true);
  fund(dep, 40_000_000n, 990); // 11 confirmations at height 1000
  fund(dep, 2_000_000n, 980); // 21 confirmations
  assert.equal(await adapter.isFresh(dep), false);
  assert.deepEqual(await adapter.checkDeposit(ada, dep), { seen: 42_000_000n, confirmed: 2_000_000n });
  state.tip = { height: 1004, slot: 50_100 };
  (adapter as unknown as { cachedTip: unknown }).cachedTip = undefined; // the tip is cached for 5 seconds
  assert.deepEqual(await adapter.checkDeposit(ada, dep), { seen: 42_000_000n, confirmed: 42_000_000n });
});

test('payout: spends hot + deposit coins, exact amount, change home, fee and TTL, every input signed', async () => {
  const { adapter, fund, db, submitted } = setup();
  const hot = adapter.hotAddress();
  const dep = adapter.depositAddress(4);
  fund(hot, 50_000_000n);
  fund(hot, 30_000_000n);
  fund(dep, 100_000_000n);
  fund(hot, 500_000_000n, 900, true); // holds tokens: never spent automatically
  await adapter.sweep({ deposit_address: dep, deposit_index: 4 } as never);
  assert.equal(await adapter.hotBalance(), 180_000_000n, 'token output excluded');

  const amount = 120_000_000n;
  assert.ok((await adapter.estimatePayoutFee()) >= 170_000n);
  const signed = await adapter.signPayout(ada, CUSTOMER, amount);
  const d = decode(signed.raw);
  assert.equal(signed.txid, d.tx.transaction_hash().to_hex());
  assert.equal(d.ins.length, 2, 'largest first: the 100 ADA deposit and the 50 ADA hot coin');
  assert.deepEqual(d.outs[0], { address: CUSTOMER, lovelace: amount, tokens: false });
  assert.equal(d.outs.length, 2);
  assert.equal(d.outs[1].address, hot, 'change goes to the hot wallet');
  assert.equal(150_000_000n, d.outs[0].lovelace + d.outs[1].lovelace + d.fee, 'balanced');
  const minFee = BigInt(C.min_fee(C.Transaction.from_bytes(d.tx.to_bytes()), C.LinearFee.new(C.BigNum.from_str('44'), C.BigNum.from_str('155381'))).to_str());
  assert.ok(d.fee >= minFee && d.fee < minFee + 5_000n, `fee ${d.fee} close to the minimum ${minFee}`);
  assert.equal(d.ttl, 50_000 + 3600);
  assert.equal(d.bodyTtl, d.ttl);
  assert.equal(d.signers.length, 2);
  assert.ok(d.signers.every((s) => s.ok), 'signatures valid');
  assert.deepEqual(new Set(d.signers.map((s) => s.keyHash)), new Set([paymentKeyHash(hot), paymentKeyHash(dep)]));

  await adapter.broadcast(signed);
  assert.equal(submitted[0].toString('hex'), d.cbor);

  // Coins used by a pending payout are reserved for it.
  db.raw.prepare(`INSERT INTO orders (id, token_hash, status, from_asset, to_asset, send_amount, quoted_receive, recipient, deposit_address, deposit_index, created_at, expires_at, updated_at)
    VALUES (1, 'x', 'paying', 'eth:ethereum', 'ada:cardano', '1', '1', ?, 'addr-x', 1, 0, 0, 0)`).run(CUSTOMER);
  db.raw.prepare(`INSERT INTO payouts (order_id, chain, asset, to_address, amount, status, txid, raw_tx, usd_value, created_at, updated_at)
    VALUES (1, 'cardano', 'ada:cardano', ?, ?, 'broadcast', ?, ?, 1, 0, 0)`).run(CUSTOMER, amount.toString(), signed.txid, signed.raw);
  assert.equal(await adapter.hotBalance(), 30_000_000n);
  const next = decode((await adapter.signPayout(ada, CUSTOMER, 10_000_000n)).raw);
  assert.equal(next.ins.length, 1);
  assert.equal(next.ins[0].transaction_id().to_hex(), (await adapter['api'].utxos(hot))[1].txHash, 'only the unreserved 30 ADA coin');
  await assert.rejects(adapter.signPayout(ada, CUSTOMER, 40_000_000n), /Not enough confirmed ADA/);
});

test('small leftovers: adds another coin rather than burn it; burns only a trifle when nothing else is left', async () => {
  const { adapter, fund } = setup();
  const hot = adapter.hotAddress();
  fund(hot, 10_300_000n);
  fund(hot, 5_000_000n);
  // 10.3 ADA alone would leave ~0.12 ADA: too little for a change output (min ~1 ADA). Add the 5 ADA coin.
  const d = decode((await adapter.signPayout(ada, CUSTOMER, 10_000_000n)).raw);
  assert.equal(d.ins.length, 2);
  assert.equal(d.outs.length, 2);
  assert.ok(d.outs[1].lovelace > 5_000_000n);

  const one = setup();
  one.fund(one.adapter.hotAddress(), 10_180_000n);
  const e = decode((await one.adapter.signPayout(ada, CUSTOMER, 10_000_000n)).raw);
  assert.equal(e.outs.length, 1, 'no change output');
  assert.equal(e.fee, 180_000n, 'the few thousand lovelace left over go to the fee');
});

test('minimum output: tiny payouts go to review instead of failing', async () => {
  const { adapter, fund } = setup();
  fund(adapter.hotAddress(), 50_000_000n);
  assert.match((await adapter.checkPayout(ada, CUSTOMER, 500_000n))!, /minimum of 0\.\d+ ADA/);
  assert.equal(await adapter.checkPayout(ada, CUSTOMER, 2_000_000n), null);
  await assert.rejects(adapter.signPayout(ada, CUSTOMER, 500_000n), /minimum/);
  await assert.rejects(adapter.signPayout(ada, base(1, scriptCred()), 5_000_000n), /Invalid Cardano address/);
});

test('payout state: confirmed, pending in mempool, re-send while valid, expired only well past the TTL', async () => {
  const { adapter, fund, heights, mempool, state, submitted } = setup();
  fund(adapter.hotAddress(), 50_000_000n);
  const signed = await adapter.signPayout(ada, CUSTOMER, 10_000_000n);
  const { ttl } = JSON.parse(signed.raw);
  assert.equal(await adapter.payoutState(signed), 'not_found', 'dropped: the engine sends the same transaction again');
  mempool.add(signed.txid);
  assert.equal(await adapter.payoutState(signed), 'pending');
  mempool.clear();
  state.tip = { height: 1300, slot: ttl + 10 };
  assert.equal(await adapter.payoutState(signed), 'pending', 'just past the TTL: wait in case of a rollback');
  state.tip = { height: 1400, slot: ttl + 1201 };
  assert.equal(await adapter.payoutState(signed), 'expired', 'can never be included now: safe to sign a new one');
  heights.set(signed.txid, 1001);
  assert.equal(await adapter.payoutState(signed), 'confirmed');

  // Broadcasting a transaction that is already known is not an error.
  state.submitError = new Error('BadInputsUTxO');
  await adapter.broadcast(signed);
  heights.delete(signed.txid);
  await assert.rejects(adapter.broadcast(signed), /BadInputsUTxO/);
  assert.equal(submitted.length, 0);
});

test('deposits of other chains are never spent; empty deposits are dropped from the spendable set', async () => {
  const { adapter, fund, db, utxos } = setup();
  fund(adapter.hotAddress(), 20_000_000n);
  db.raw.prepare(`INSERT INTO btc_spendable (address, derivation_index, chain) VALUES ('bc1qsomething', 9, 'bitcoin')`).run();
  const dep = adapter.depositAddress(6);
  await adapter.sweep({ deposit_address: dep, deposit_index: 6 } as never);
  utxos.set(dep, [{ txHash: hash(77), index: 1, lovelace: 3_000_000n, tokens: true }]);
  assert.equal(await adapter.hotBalance(), 20_000_000n);
  assert.equal((db.raw.prepare('SELECT empty FROM btc_spendable WHERE address = ?').get(dep) as { empty: number }).empty, 1);
});

test('Blockfrost client: auth header, paging, 404s, CBOR submit', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
  const page = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => ({ tx_hash: hash(from + i), output_index: i, amount: [{ unit: 'lovelace', quantity: '1500000' }, ...(i === 0 ? [{ unit: `${'ab'.repeat(28)}4e4654`, quantity: '1' }] : [])] }));
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = new URL(String(url));
    calls.push({ url: u.pathname + u.search, init });
    const p = u.pathname.replace('/api/v0', '');
    if (p === '/blocks/latest') return json({ height: 11_000_000, slot: 150_000_000, hash: 'x' });
    if (p.endsWith('/utxos')) return json(u.searchParams.get('page') === '1' ? page(0, 100) : page(100, 3));
    if (p === '/addresses/addr1unused') return json({ status_code: 404, error: 'Not Found' }, 404);
    if (p === '/epochs/latest/parameters') return json({ min_fee_a: 44, min_fee_b: 155381, max_tx_size: 16384, max_val_size: '5000', coins_per_utxo_size: '4310', key_deposit: '2000000', pool_deposit: '500000000' });
    if (p === '/tx/submit') return json(hash(5));
    if (p === `/txs/${hash(1)}`) return json({ block_height: 10_999_990 });
    if (p.startsWith('/txs/') || p.startsWith('/mempool/')) return json({ error: 'Not Found' }, 404);
    if (p === '/fail') return json({ error: 'x' }, 500);
    return json({}, 418);
  }) as typeof fetch;
  const api = blockfrostApi('https://cardano-mainnet.blockfrost.io/api/v0/', 'mainnetSECRET', fetchFn);
  assert.deepEqual(await api.tip(), { height: 11_000_000, slot: 150_000_000 });
  const us = await api.utxos('addr1qxyz');
  assert.equal(us.length, 103, 'two pages');
  assert.equal(us[0].tokens, true);
  assert.equal(us[1].tokens, false);
  assert.equal(us[1].lovelace, 1_500_000n);
  assert.equal(await api.isUnused('addr1unused'), true);
  assert.deepEqual(await api.params(), PARAMS);
  assert.equal(await api.txHeight(hash(1)), 10_999_990);
  assert.equal(await api.txHeight(hash(2)), null);
  assert.equal(await api.inMempool(hash(2)), false);
  await api.submit(new Uint8Array([0x84, 0xa4]));
  const sub = calls.find((c) => c.url.endsWith('/tx/submit'))!;
  assert.equal(sub.init?.method, 'POST');
  assert.equal((sub.init?.headers as Record<string, string>)['content-type'], 'application/cbor');
  assert.ok(calls.every((c) => (c.init?.headers as Record<string, string>).project_id === 'mainnetSECRET'));
  assert.ok(calls.every((c) => c.url.startsWith('/api/v0/') && !c.url.includes('//')));
});
