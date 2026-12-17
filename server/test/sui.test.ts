// Sui against a simulated network: transactions are decoded back with the
// official SDK to check what they do, and every signature is verified.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Transaction } from '@mysten/sui/transactions';
import { verifyTransactionSignature } from '@mysten/sui/verify';
import { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import { bcs } from '@mysten/sui/bcs';
import { makeKeyring } from '../src/chains/hd.js';
import { SuiAdapter, type SuiCore } from '../src/chains/sui.js';
import { assetsFor } from '../src/assets.js';
import { TEST_MNEMONIC } from './helpers.js';

const ABOUT = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const sui = assetsFor('mainnet').find((a) => a.id === 'sui:sui')!;
const keys = makeKeyring(TEST_MNEMONIC, 'mainnet');
const CUSTOMER = '0x' + 'ab'.repeat(32);
const DIGEST = '4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi';
const coin = (id: number, balance: bigint, version = '10') => ({ objectId: '0x' + id.toString(16).padStart(64, '0'), version, digest: DIGEST, balance: balance.toString() });

function fakeSui(state: { coins?: Record<string, ReturnType<typeof coin>[]>; tx?: Record<string, unknown>; objects?: Record<string, string | null> } = {}) {
  const executed: { transaction: Uint8Array; signatures: string[] }[] = [];
  const core: SuiCore = {
    getBalance: async ({ owner }) => ({ balance: { balance: (state.coins?.[owner] ?? []).reduce((s, c) => s + BigInt(c.balance), 0n).toString() } }),
    listCoins: async ({ owner }) => ({ objects: state.coins?.[owner] ?? [], hasNextPage: false, cursor: null }),
    getReferenceGasPrice: async () => ({ referenceGasPrice: '750' }),
    executeTransaction: async (o) => {
      executed.push(o);
      return { $kind: 'Transaction', Transaction: { status: { success: true }, checkpoint: null } };
    },
    getTransaction: async ({ digest }) => {
      const t = state.tx?.[digest];
      if (!t) throw new Error('not found');
      return t as never;
    },
    getObjects: async ({ objectIds }) => ({ objects: objectIds.map((id) => (state.objects?.[id] === null ? new Error('deleted') : { objectId: id, version: state.objects?.[id] ?? '10' })) }),
  };
  return { core, executed };
}

const decode = async (raw: string) => {
  const p = JSON.parse(raw);
  const bytes = Buffer.from(p.bytes, 'base64');
  const data = Transaction.from(bytes).getData();
  const signer = await verifyTransactionSignature(bytes, p.signature, { offline: true } as never);
  return { p, data, signer: signer.toSuiAddress() };
};

test('keys follow the standard Sui wallet path', () => {
  const k = makeKeyring(ABOUT, 'mainnet');
  assert.equal(k.suiHot().toSuiAddress(), Ed25519Keypair.deriveKeypair(ABOUT, "m/44'/784'/0'/0'/0'").toSuiAddress());
  assert.equal(k.suiHot().toSuiAddress(), '0x5e93a736d04fbb25737aa40bee40171ef79f65fae833749e3c089fe7cc2161f1');
  assert.notEqual(k.suiDeposit(1).toSuiAddress(), k.suiDeposit(2).toSuiAddress());
});

test('recipients must be full 64-digit Sui addresses', () => {
  const a = new SuiAdapter('', keys, fakeSui().core);
  assert.ok(a.isValidRecipient(CUSTOMER));
  assert.ok(!a.isValidRecipient('0x2'), 'short form refused');
  assert.ok(!a.isValidRecipient('0x' + 'ab'.repeat(20)), 'an Ethereum address is not a Sui address');
});

test('deposits: balance at the deposit address; fresh-address check', async () => {
  const dep = keys.suiDeposit(1).toSuiAddress();
  const a = new SuiAdapter('', keys, fakeSui({ coins: { [dep]: [coin(1, 2_500_000_000n)] } }).core);
  assert.deepEqual(await a.checkDeposit(sui, dep), { seen: 2_500_000_000n, confirmed: 2_500_000_000n });
  assert.equal(await a.isFresh(dep), false);
  assert.equal(await new SuiAdapter('', keys, fakeSui().core).isFresh(dep), true);
});

test('payout: splits the exact amount to the customer, hot wallet signs, gas from its own coins', async () => {
  const hot = keys.suiHot().toSuiAddress();
  const f = fakeSui({ coins: { [hot]: [coin(1, 3_000_000_000n), coin(2, 9_000_000_000n), coin(3, 1_000n)] } });
  const a = new SuiAdapter('', keys, f.core);
  assert.equal(await a.hotBalance(), 12_000_001_000n - 50_000_000n, 'keeps 0.05 SUI for fees');
  const signed = await a.signPayout(sui, CUSTOMER, 4_000_000_000n);
  const { p, data, signer } = await decode(signed.raw);
  assert.equal(signer, hot, 'signature valid and from the hot wallet');
  assert.equal(data.sender, hot);
  assert.equal(data.gasData.budget, '5000000');
  assert.equal(data.gasData.price, '750');
  assert.deepEqual(p.gas.map((g: { objectId: string }) => g.objectId), [coin(2, 0n).objectId], 'one 9 SUI coin covers 4 SUI + gas');
  const [split, transfer] = data.commands;
  assert.equal(split.$kind, 'SplitCoins');
  assert.equal(transfer.$kind, 'TransferObjects');
  const inputs = data.inputs as { Pure?: { bytes: string } }[];
  const pures = inputs.filter((i) => i.Pure).map((i) => Buffer.from(i.Pure!.bytes, 'base64'));
  // Pure inputs are an 8-byte amount and a 32-byte address; decode each by its size.
  assert.ok(pures.some((b) => b.length === 8 && bcs.u64().parse(b) === '4000000000'), 'amount 4 SUI');
  assert.ok(pures.some((b) => b.length === 32 && bcs.Address.parse(b) === CUSTOMER), 'recipient is the customer');
  await a.broadcast(signed);
  assert.equal(f.executed.length, 1);
  await assert.rejects(new SuiAdapter('', keys, fakeSui({ coins: { [hot]: [coin(1, 1_000_000n)] } }).core).signPayout(sui, CUSTOMER, 4_000_000_000n), /Not enough SUI/);
});

test('payout state: confirmed, failed, pending, and expired only once gas coins have moved', async () => {
  const hot = keys.suiHot().toSuiAddress();
  const signed = await new SuiAdapter('', keys, fakeSui({ coins: { [hot]: [coin(7, 9_000_000_000n, '33')] } }).core).signPayout(sui, CUSTOMER, 1_000_000_000n);
  const st = (s: Parameters<typeof fakeSui>[0]) => new SuiAdapter('', keys, fakeSui(s).core).payoutState(signed);
  assert.equal(await st({ tx: { [signed.txid]: { $kind: 'Transaction', Transaction: { status: { success: true }, checkpoint: '123' } } } }), 'confirmed');
  assert.equal(await st({ tx: { [signed.txid]: { $kind: 'Transaction', Transaction: { status: { success: true }, checkpoint: null } } } }), 'pending');
  assert.equal(await st({ tx: { [signed.txid]: { $kind: 'FailedTransaction', FailedTransaction: {} } } }), 'failed');
  assert.equal(await st({ objects: { [coin(7, 0n).objectId]: '33' } }), 'not_found', 'gas coin unchanged: the same transaction could still run — re-send it');
  assert.equal(await st({ objects: { [coin(7, 0n).objectId]: '34' } }), 'expired', 'gas coin moved on: it can never run — safe to sign anew');
  assert.equal(await st({ objects: { [coin(7, 0n).objectId]: null } }), 'expired');
});

test('sweep: the deposit address sends all its SUI to the hot wallet and pays its own fee', async () => {
  const dep = keys.suiDeposit(5).toSuiAddress();
  const f = fakeSui({ coins: { [dep]: [coin(11, 1_500_000_000n), coin(12, 500_000_000n)] } });
  const a = new SuiAdapter('', keys, f.core);
  const r = await a.sweep({ deposit_index: 5 } as never);
  assert.equal(r.status, 'done');
  const bytes = f.executed[0].transaction;
  const data = Transaction.from(bytes).getData();
  const signer = await verifyTransactionSignature(bytes, f.executed[0].signatures[0], { offline: true } as never);
  assert.equal(signer.toSuiAddress(), dep);
  assert.equal(data.gasData.payment!.length, 2, 'both coins merged as gas');
  assert.equal(data.commands[0].$kind, 'TransferObjects');
  const pure = (data.inputs as { Pure?: { bytes: string } }[]).find((i) => i.Pure)!;
  assert.equal(bcs.Address.parse(Buffer.from(pure.Pure!.bytes, 'base64')), keys.suiHot().toSuiAddress());
  assert.equal((await new SuiAdapter('', keys, fakeSui({ coins: { [dep]: [coin(1, 1_000n)] } }).core).sweep({ deposit_index: 5 } as never)).status, 'not_needed');
});
