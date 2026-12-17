// Gram (TON) against a simulated TON API. Every signed message is decoded:
// wallet signature, seqno, expiry, recipient, amount, non-bounceable flag,
// memo, send mode, and wallet deployment on first send.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Address, Cell, SendMode, beginCell, loadMessage, loadMessageRelaxed } from '@ton/core';
import { WalletContractV4 } from '@ton/ton';
import { signVerify } from '@ton/crypto';
import { mnemonicToSeedSync } from '@scure/bip39';
import { TonAdapter, splitMemo, type TonApi } from '../src/chains/ton.js';
import { assetsFor } from '../src/assets.js';
import { TEST_MNEMONIC } from './helpers.js';

const gram = assetsFor('mainnet').find((a) => a.id === 'gram:ton')!;
const SEED = mnemonicToSeedSync(TEST_MNEMONIC);
const CUSTOMER = WalletContractV4.create({ workchain: 0, publicKey: Buffer.alloc(32, 7) }).address;
const CUSTOMER_UQ = CUSTOMER.toString({ bounceable: false });

type State = { balance: bigint; state: 'active' | 'uninitialized' | 'frozen'; hasHistory: boolean };
function fakeApi(opts: { states?: Record<string, State>; seqno?: number; txs?: unknown[][] } = {}) {
  const sent: Buffer[] = [];
  let page = 0;
  const api: TonApi = {
    getState: async (a) => opts.states?.[a.toRawString()] ?? { balance: 0n, state: 'uninitialized', hasHistory: false },
    getSeqno: async () => opts.seqno ?? 0,
    sendBoc: async (b) => void sent.push(b),
    getTransactions: async () => (opts.txs?.[page++] ?? []) as never,
  };
  return { api, sent };
}
const make = (o?: Parameters<typeof fakeApi>[0], mode: 'mainnet' | 'testnet' = 'mainnet') => {
  const f = fakeApi(o);
  return { a: new TonAdapter(SEED, mode, f.api), ...f };
};
const raw = (friendly: string) => Address.parse(friendly).toRawString();

/** Decode a wallet v4 external message: signature, header fields and the single internal message. */
function decodeExternal(boc: Buffer, publicKey: Buffer) {
  const msg = loadMessage(Cell.fromBoc(boc)[0].beginParse());
  assert.equal(msg.info.type, 'external-in');
  const body = msg.body.beginParse();
  const signature = body.loadBuffer(64);
  const signed = body.asCell();
  const ok = signVerify(signed.hash(), signature, publicKey);
  const walletId = body.loadUint(32);
  const validUntil = body.loadUint(32);
  const seqno = body.loadUint(32);
  const op = body.loadUint(8);
  const mode = body.loadUint(8);
  const inner = loadMessageRelaxed(body.loadRef().beginParse());
  return { msg, ok, walletId, validUntil, seqno, op, mode, inner };
}

test('addresses: non-bounceable UQ (mainnet) / 0Q (testnet), one per order; recipients validated', () => {
  const { a } = make();
  assert.match(a.depositAddress(1), /^UQ[A-Za-z0-9_-]{46}$/);
  assert.notEqual(a.depositAddress(1), a.depositAddress(2));
  assert.match(make({}, 'testnet').a.depositAddress(1), /^0Q/);
  assert.ok(a.isValidRecipient(CUSTOMER_UQ));
  assert.ok(a.isValidRecipient(CUSTOMER.toString()), 'bounceable EQ form');
  assert.ok(a.isValidRecipient(CUSTOMER.toRawString()), 'raw 0:… form');
  assert.ok(a.isValidRecipient(`${CUSTOMER_UQ}?memo=${encodeURIComponent('Order 55 / Binance')}`));
  assert.ok(!a.isValidRecipient(CUSTOMER.toString({ testOnly: true })), 'test-network address on mainnet');
  assert.ok(!a.isValidRecipient(`${CUSTOMER_UQ}?memo=${'x'.repeat(121)}`), 'memo too long');
  assert.ok(!a.isValidRecipient(a.hotAddress()), 'never pay ourselves');
  assert.ok(!a.isValidRecipient('0x6b175474e89094c44da98b954eedeac495271d0f'));
  assert.deepEqual(splitMemo(`${CUSTOMER_UQ}?memo=hi%20there`), { address: CUSTOMER_UQ, memo: 'hi there' });
});

test('deposits and fresh-address check', async () => {
  const { a: probe } = make();
  const dep = probe.depositAddress(3);
  const { a } = make({ states: { [raw(dep)]: { balance: 2_500_000_000n, state: 'uninitialized', hasHistory: true } } });
  assert.deepEqual(await a.checkDeposit(gram, dep), { seen: 2_500_000_000n, confirmed: 2_500_000_000n });
  assert.equal(await a.isFresh(dep), false);
  assert.equal(await make().a.isFresh(dep), true);
});

test('payout: signed by the hot wallet, exact amount, non-bounceable, memo, safe send mode', async () => {
  const { a: probe } = make();
  const hot = raw(probe.hotAddress());
  const { a, sent } = make({ states: { [hot]: { balance: 50_000_000_000n, state: 'active', hasHistory: true } }, seqno: 7 });
  assert.equal(await a.hotBalance(), 50_000_000_000n - 100_000_000n, 'keeps 0.1 GRAM in reserve');
  const signed = await a.signPayout(gram, `${CUSTOMER_UQ}?memo=${encodeURIComponent('deposit 12345')}`, 3_210_000_000n);
  await a.broadcast(signed);
  const pub = (a as unknown as { hot(): { contract: WalletContractV4 } }).hot().contract.publicKey;
  const d = decodeExternal(sent[0], pub);
  assert.ok(d.ok, 'wallet signature valid');
  assert.ok(!d.msg.init, 'already deployed: no state init');
  assert.equal(d.seqno, 7);
  assert.ok(d.validUntil > Date.now() / 1000 && d.validUntil <= Date.now() / 1000 + 61, 'expires within a minute');
  assert.equal(d.mode, SendMode.PAY_GAS_SEPARATELY, 'no IGNORE_ERRORS: a failed transfer cannot pass as success');
  assert.equal(d.inner.info.type, 'internal');
  if (d.inner.info.type !== 'internal') return;
  assert.ok(d.inner.info.dest.equals(CUSTOMER));
  assert.equal(d.inner.info.value.coins, 3_210_000_000n);
  assert.equal(d.inner.info.bounce, false, 'non-bounceable: coins cannot bounce back to us');
  const c = d.inner.body.beginParse();
  assert.equal(c.loadUint(32), 0, 'text comment');
  assert.equal(c.loadStringTail(), 'deposit 12345');
});

test('a hot wallet that has never sent deploys itself with its first payout', async () => {
  const { a: probe } = make();
  const { a, sent } = make({ states: { [raw(probe.hotAddress())]: { balance: 5_000_000_000n, state: 'uninitialized', hasHistory: true } } });
  await a.broadcast(await a.signPayout(gram, CUSTOMER_UQ, 1_000_000_000n));
  const pub = (a as unknown as { hot(): { contract: WalletContractV4 } }).hot().contract.publicKey;
  const d = decodeExternal(sent[0], pub);
  assert.ok(d.ok);
  assert.ok(d.msg.init, 'includes the wallet contract (state init)');
  assert.equal(d.seqno, 0);
});

test('one payout at a time: the next waits until the wallet has processed the previous', async () => {
  const { a: probe } = make();
  const hot = raw(probe.hotAddress());
  const states = { [hot]: { balance: 50_000_000_000n, state: 'active' as const, hasHistory: true } };
  const f = fakeApi({ states, seqno: 7 });
  const a = new TonAdapter(SEED, 'mainnet', f.api);
  await a.broadcast(await a.signPayout(gram, CUSTOMER_UQ, 1_000_000_000n));
  await assert.rejects(a.signPayout(gram, CUSTOMER_UQ, 1_000_000_000n), (e: Error & { retryLater?: boolean }) => e.retryLater === true);
  f.api.getSeqno = async () => 8; // processed
  const next = await a.signPayout(gram, CUSTOMER_UQ, 1_000_000_000n);
  assert.equal(JSON.parse(next.raw).seqno, 8);
});

test('payout state: confirmed, failed, re-send while valid, expired once seqno moved or time passed', async () => {
  const { a: probe } = make();
  const hot = raw(probe.hotAddress());
  const active = { [hot]: { balance: 50_000_000_000n, state: 'active' as const, hasHistory: true } };
  const signed = await make({ states: active, seqno: 7 }).a.signPayout(gram, CUSTOMER_UQ, 1_000_000_000n);
  const p = JSON.parse(signed.raw);
  const body = Cell.fromBoc(Buffer.from(p.boc, 'base64'))[0];
  const ourBody = loadMessage(body.beginParse()).body;
  const tx = (bodyCell: Cell, ok: boolean, out = 1, now = p.signedAt) => ({
    inMessage: { info: { type: 'external-in' }, body: bodyCell },
    description: { type: 'generic', computePhase: { type: 'vm', success: true }, actionPhase: { success: ok } },
    outMessagesCount: out, lt: 1n, now, hash: () => Buffer.alloc(32),
  });
  const other = beginCell().storeUint(1, 32).endCell();
  const st = (o: Parameters<typeof fakeApi>[0]) => make(o).a.payoutState(signed);
  assert.equal(await st({ states: active, seqno: 8, txs: [[tx(other, true), tx(ourBody, true)]] }), 'confirmed');
  assert.equal(await st({ states: active, seqno: 8, txs: [[tx(ourBody, false, 0)]] }), 'failed', 'action phase failed: nothing was sent');
  assert.equal(await st({ states: active, seqno: 7, txs: [[]] }), 'not_found', 'still valid and seqno unchanged: re-send the same message');
  assert.equal(await st({ states: active, seqno: 8, txs: [[]] }), 'expired', 'seqno moved on without it: can never apply');
  const old = { ...signed, raw: JSON.stringify({ ...p, validUntil: Math.floor(Date.now() / 1000) - 5 }) };
  assert.equal(await make({ states: active, seqno: 7, txs: [[]] }).a.payoutState(old), 'expired', 'past valid_until');
  // Found on a second page of history.
  const page1 = Array.from({ length: 50 }, () => tx(other, true));
  assert.equal(await st({ states: active, seqno: 9, txs: [page1, [tx(ourBody, true)]] }), 'confirmed');
});

test('sweep: deposit wallet deploys itself and sends everything to the hot wallet', async () => {
  const { a: probe } = make();
  const dep = probe.depositAddress(5);
  const { a, sent } = make({ states: { [raw(dep)]: { balance: 1_000_000_000n, state: 'uninitialized', hasHistory: true } } });
  const r = await a.sweep({ deposit_index: 5 } as never);
  assert.equal(r.status, 'done');
  const depPub = (a as unknown as { wallet(acc: number, i: number): { contract: WalletContractV4 } }).wallet(1, 5).contract.publicKey;
  const d = decodeExternal(sent[0], depPub);
  assert.ok(d.ok);
  assert.ok(d.msg.init, 'first send deploys the deposit wallet');
  assert.equal(d.mode, SendMode.CARRY_ALL_REMAINING_BALANCE + SendMode.DESTROY_ACCOUNT_IF_ZERO);
  if (d.inner.info.type === 'internal') assert.ok(d.inner.info.dest.equals(Address.parse(a.hotAddress())));
  assert.equal((await make({ states: { [raw(dep)]: { balance: 1_000n, state: 'uninitialized', hasHistory: true } } }).a.sweep({ deposit_index: 5 } as never)).status, 'not_needed');
});
