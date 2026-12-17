// XRP Ledger: destination-tag deposits (partial-payment safe), reserves,
// locally signed payouts verified with xrpl.js, sequence handling, expiry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Wallet, decode, verifySignature, hashes } from 'xrpl';
import { makeKeyring } from '../src/chains/hd.js';
import { XrpAdapter, splitTag } from '../src/chains/xrp.js';
import { assetsFor } from '../src/assets.js';
import { TEST_MNEMONIC } from './helpers.js';

const ABOUT = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const xrp = assetsFor('mainnet').find((a) => a.id === 'xrp:xrp')!;
const keys = makeKeyring(TEST_MNEMONIC, 'mainnet');
const HOT = keys.xrpHot().classicAddress;
const CUSTOMER = 'rPT1Sjq2YGrBMTttX4GZHjKu9dyfzbpAYe';

type Handler = (params: Record<string, unknown>) => unknown;
function fakeXrpl(handlers: Record<string, Handler>) {
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const fetchFn = (async (_url: string | URL, init?: RequestInit) => {
    const { method, params } = JSON.parse(String(init?.body));
    calls.push({ method, params: params[0] });
    const h = handlers[method];
    const result = h ? h(params[0]) : { error: 'unknownCmd' };
    return new Response(JSON.stringify({ result }), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  return { fetchFn, calls };
}
const base: Record<string, Handler> = {
  server_info: () => ({ info: { validated_ledger: { reserve_base_xrp: 1, reserve_inc_xrp: 0.2 } } }),
  fee: () => ({ drops: { open_ledger_fee: '10', base_fee: '10' } }),
  ledger_current: () => ({ ledger_current_index: 90_000_000 }),
  account_info: (p) => (p.account === HOT ? { account_data: { Balance: '50000000', Sequence: 77, OwnerCount: 2, Flags: 0 } } : { error: 'actNotFound' }),
};
const make = (h: Record<string, Handler> = {}) => {
  const f = fakeXrpl({ ...base, ...h });
  return { a: new XrpAdapter('https://xrpl.test', keys, f.fetchFn), calls: f.calls };
};

test('hot wallet uses the standard XRP path (matches xrpl.js / Xaman)', () => {
  assert.equal(makeKeyring(ABOUT, 'mainnet').xrpHot().classicAddress, 'rHsMGQEkVNJmpGWs8XUBoTBiAAbwxZN5v3');
  assert.equal(makeKeyring(ABOUT, 'mainnet').xrpHot().classicAddress, Wallet.fromMnemonic(ABOUT, { derivationPath: "m/44'/144'/0'/0/0", mnemonicEncoding: 'bip39' }).classicAddress);
});

test('deposit addresses are the hot wallet plus a random destination tag; recipients validated', () => {
  const { a } = make();
  const d1 = a.depositAddress(1), d2 = a.depositAddress(2);
  assert.match(d1, new RegExp(`^${HOT}\\?dt=\\d+$`));
  assert.notEqual(d1, d2, 'every order gets its own tag');
  assert.ok(a.isValidRecipient(CUSTOMER));
  assert.ok(a.isValidRecipient(`${CUSTOMER}?dt=123456`), 'exchange address with a tag');
  assert.ok(!a.isValidRecipient(`${CUSTOMER}?dt=99999999999`), 'tag too large');
  assert.ok(!a.isValidRecipient(`${CUSTOMER}?dt=abc`));
  assert.ok(!a.isValidRecipient(HOT), 'never pay ourselves');
  assert.ok(!a.isValidRecipient('0x6b175474e89094c44da98b954eedeac495271d0f'));
  assert.deepEqual(splitTag(`${CUSTOMER}?dt=42`), { address: CUSTOMER, tag: 42 });
});

test('deposits count only delivered XRP for the right tag; partial payments, tokens and failures ignored', async () => {
  const pay = (tag: number | undefined, delivered: unknown, opts: { validated?: boolean; result?: string; amount?: unknown; to?: string } = {}) => ({
    validated: opts.validated ?? true,
    tx: { TransactionType: 'Payment', Account: CUSTOMER, Destination: opts.to ?? HOT, Amount: opts.amount ?? delivered, ...(tag !== undefined ? { DestinationTag: tag } : {}) },
    meta: { TransactionResult: opts.result ?? 'tesSUCCESS', delivered_amount: delivered },
  });
  const { a } = make({
    account_tx: () => ({
      transactions: [
        pay(111, '25000000'), // 25 XRP, final
        pay(111, '1000', { amount: '1000000000' }), // partial payment: claims 1,000 XRP, delivered 0.001
        pay(111, '5000000', { validated: false }), // 5 XRP, not yet validated
        pay(111, '9000000', { result: 'tecPATH_DRY' }), // failed
        pay(111, { currency: 'USD', issuer: CUSTOMER, value: '500' }), // an issued token, not XRP
        pay(222, '7000000'), // another order's tag
        pay(undefined, '3000000'), // no tag
        pay(111, '4000000', { to: CUSTOMER }), // outgoing, not to us
      ],
    }),
  });
  assert.deepEqual(await a.checkDeposit(xrp, `${HOT}?dt=111`), { seen: 30_001_000n, confirmed: 25_001_000n });
  assert.deepEqual(await a.checkDeposit(xrp, `${HOT}?dt=333`), { seen: 0n, confirmed: 0n });
  assert.equal(await a.isFresh(`${HOT}?dt=222`), false, 'tag already received a payment');
  assert.equal(await a.isFresh(`${HOT}?dt=333`), true);
});

test('spendable balance excludes the reserve; unfunded recipients below the reserve go to review', async () => {
  const { a } = make();
  assert.equal(await a.hotBalance(), 48_600_000n, '50 XRP − 1 base − 2 × 0.2 owner reserve');
  assert.match((await a.checkPayout(xrp, CUSTOMER, 500_000n))!, /not activated/);
  assert.equal(await a.checkPayout(xrp, CUSTOMER, 1_000_000n), null, 'at least the reserve: activates the account');
  const funded = make({ account_info: () => ({ account_data: { Balance: '1', Sequence: 1 } }) }).a;
  assert.equal(await funded.checkPayout(xrp, CUSTOMER, 1n), null);
});

test('payout is signed locally: exact fields, valid signature, destination tag carried over', async () => {
  const { a } = make();
  const signed = await a.signPayout(xrp, `${CUSTOMER}?dt=98765`, 12_345_678n);
  const { blob, lastLedger } = JSON.parse(signed.raw);
  const tx = decode(blob) as Record<string, unknown>;
  assert.equal(tx.TransactionType, 'Payment');
  assert.equal(tx.Account, HOT);
  assert.equal(tx.Destination, CUSTOMER);
  assert.equal(tx.DestinationTag, 98765);
  assert.equal(tx.Amount, '12345678');
  assert.equal(tx.Fee, '15', 'open-ledger fee × 1.5');
  assert.equal(tx.Sequence, 77);
  assert.equal(tx.LastLedgerSequence, 90_000_020);
  assert.equal(lastLedger, 90_000_020);
  assert.ok(verifySignature(blob), 'signature valid');
  assert.equal(signed.txid, hashes.hashSignedTx(blob));
  const noTag = decode(JSON.parse((await a.signPayout(xrp, CUSTOMER, 1n)).raw).blob) as Record<string, unknown>;
  assert.equal(noTag.DestinationTag, undefined);
});

test('sequence numbers never repeat, even if the server is slow to update', async () => {
  const { a } = make({ submit: () => ({ engine_result: 'tesSUCCESS', tx_json: { Sequence: 77 } }) });
  const first = await a.signPayout(xrp, CUSTOMER, 2_000_000n);
  await a.broadcast(first);
  const second = decode(JSON.parse((await a.signPayout(xrp, CUSTOMER, 2_000_000n)).raw).blob) as Record<string, unknown>;
  assert.equal(second.Sequence, 78, 'account_info still says 77, but 77 was just used');
});

test('submit results: queued and already-applied are fine, malformed is an error', async () => {
  const signed = await make().a.signPayout(xrp, CUSTOMER, 2_000_000n);
  for (const code of ['tesSUCCESS', 'terQUEUED', 'tefPAST_SEQ', 'tefALREADY']) {
    await make({ submit: () => ({ engine_result: code }) }).a.broadcast(signed);
  }
  await assert.rejects(make({ submit: () => ({ engine_result: 'temMALFORMED', engine_result_message: 'Malformed transaction.' }) }).a.broadcast(signed), /temMALFORMED/);
});

test('payout state: confirmed, failed, pending, expired after LastLedgerSequence', async () => {
  const signed = await make().a.signPayout(xrp, CUSTOMER, 2_000_000n);
  const st = (h: Record<string, Handler>) => make(h).a.payoutState(signed);
  assert.equal(await st({ tx: () => ({ validated: true, meta: { TransactionResult: 'tesSUCCESS' } }) }), 'confirmed');
  assert.equal(await st({ tx: () => ({ validated: true, meta: { TransactionResult: 'tecNO_DST_INSUF_XRP' } }) }), 'failed');
  assert.equal(await st({ tx: () => ({ validated: false }) }), 'pending');
  assert.equal(await st({ tx: () => ({ error: 'txnNotFound' }), ledger: () => ({ ledger_index: 90_000_010 }) }), 'not_found', 'could still apply: re-send');
  assert.equal(await st({ tx: () => ({ error: 'txnNotFound' }), ledger: () => ({ ledger_index: 90_000_021 }) }), 'expired', 'past LastLedgerSequence: safe to re-sign');
});
