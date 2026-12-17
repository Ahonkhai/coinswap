// Solana adapter against a simulated RPC connection: payouts of SOL and an
// SPL token, sweeps, valid signatures, safe re-signing after expiry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, PublicKey, SystemProgram, Transaction, ComputeBudgetProgram } from '@solana/web3.js';
import { getAssociatedTokenAddressSync, TOKEN_PROGRAM_ID, ASSOCIATED_TOKEN_PROGRAM_ID } from '@solana/spl-token';
import bs58 from 'bs58';
import { makeKeyring } from '../src/chains/hd.js';
import { SolAdapter } from '../src/chains/sol.js';
import { assetsFor } from '../src/assets.js';
import { TEST_MNEMONIC } from './helpers.js';

const assets = assetsFor('testnet');
const sol = assets.find((a) => a.id === 'sol:solana')!;
const usdc = assets.find((a) => a.id === 'usdc:solana')!;
const MINT = new PublicKey(usdc.token!);

function fakeConnection(opts: { balances?: Record<string, number>; tokens?: Record<string, { pubkey: PublicKey; amount: string }[]>; existingAccounts?: Set<string>; status?: unknown; height?: number; sigs?: Record<string, number> } = {}) {
  const sent: Buffer[] = [];
  const conn = {
    sent,
    getBalance: async (pk: PublicKey) => opts.balances?.[pk.toBase58()] ?? 0,
    getParsedTokenAccountsByOwner: async (owner: PublicKey) => ({
      value: (opts.tokens?.[owner.toBase58()] ?? []).map((t) => ({ pubkey: t.pubkey, account: { data: { parsed: { info: { tokenAmount: { amount: t.amount } } } } } })),
    }),
    getLatestBlockhash: async () => ({ blockhash: bs58.encode(Buffer.alloc(32, 7)), lastValidBlockHeight: 500 }),
    getAccountInfo: async (pk: PublicKey) => (opts.existingAccounts?.has(pk.toBase58()) ? { lamports: 1 } : null),
    sendRawTransaction: async (raw: Buffer) => {
      sent.push(raw);
      return 'sig';
    },
    getSignatureStatus: async () => ({ value: opts.status ?? null }),
    getBlockHeight: async () => opts.height ?? 100,
    getSignaturesForAddress: async (pk: PublicKey) => Array(opts.sigs?.[pk.toBase58()] ?? 0).fill({}),
  };
  return conn;
}

const keys = makeKeyring(TEST_MNEMONIC, 'testnet');
const make = (c: ReturnType<typeof fakeConnection>) => new SolAdapter('', keys, c as never);
const decode = (raw: string) => Transaction.from(Buffer.from(JSON.parse(raw).tx, 'base64'));

test('recipient validation: wallet addresses only, not token accounts', () => {
  const a = make(fakeConnection());
  const wallet = Keypair.generate().publicKey;
  assert.equal(a.isValidRecipient(wallet.toBase58()), true);
  const ata = getAssociatedTokenAddressSync(MINT, wallet); // off-curve program address
  assert.equal(a.isValidRecipient(ata.toBase58()), false);
  assert.equal(a.isValidRecipient('0xabc'), false);
});

test('deposits: confirmed vs finalized', async () => {
  const dep = keys.solDeposit(4).publicKey;
  const c = fakeConnection({ balances: { [dep.toBase58()]: 2_000_000_000 } });
  c.getBalance = async (_pk: PublicKey, commitment?: unknown) => (commitment === 'finalized' ? 0 : 2_000_000_000);
  const a = make(c);
  assert.deepEqual(await a.checkDeposit(sol, dep.toBase58()), { seen: 2_000_000_000n, confirmed: 0n });
  assert.equal(await a.isFresh(dep.toBase58()), true);
});

test('SOL payout: one signed transfer of the exact amount from the hot wallet', async () => {
  const c = fakeConnection();
  const a = make(c);
  const to = Keypair.generate().publicKey;
  const signed = await a.signPayout(sol, to.toBase58(), 1_234_567n);
  const tx = decode(signed.raw);
  assert.ok(tx.verifySignatures(), 'signature valid');
  assert.equal(bs58.encode(tx.signature!), signed.txid);
  assert.equal(tx.feePayer!.toBase58(), a.hotAddress());
  const transfer = tx.instructions.find((i) => i.programId.equals(SystemProgram.programId))!;
  const lamports = transfer.data.readBigUInt64LE(4);
  assert.equal(lamports, 1_234_567n);
  assert.equal(transfer.keys[1].pubkey.toBase58(), to.toBase58());
  assert.ok(tx.instructions[0].programId.equals(ComputeBudgetProgram.programId), 'priority fee set');
});

test('USDC payout: opens the recipient token account if needed and transfers with decimals check', async () => {
  const to = Keypair.generate().publicKey;
  const toAta = getAssociatedTokenAddressSync(MINT, to);
  const c = fakeConnection();
  const a = make(c);
  const feeNew = await a.estimatePayoutFee(usdc, to.toBase58());
  const feeExisting = await make(fakeConnection({ existingAccounts: new Set([toAta.toBase58()]) })).estimatePayoutFee(usdc, to.toBase58());
  assert.ok(feeNew > feeExisting + 2_000_000n, 'includes the rent to open the account');

  const signed = await a.signPayout(usdc, to.toBase58(), 25_000_000n);
  const tx = decode(signed.raw);
  assert.ok(tx.verifySignatures());
  assert.ok(tx.instructions.some((i) => i.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID)), 'idempotent account creation');
  const t = tx.instructions.find((i) => i.programId.equals(TOKEN_PROGRAM_ID))!;
  assert.equal(t.data[0], 12, 'TransferChecked');
  assert.equal(t.data.readBigUInt64LE(1), 25_000_000n);
  assert.equal(t.data[9], 6, 'decimals checked');
  assert.equal(t.keys[2].pubkey.toBase58(), toAta.toBase58());
});

test('payout state: confirmed, failed, and expired blockhash (safe to re-sign)', async () => {
  const to = Keypair.generate().publicKey.toBase58();
  const signed = await make(fakeConnection()).signPayout(sol, to, 1n);
  assert.equal(await make(fakeConnection({ status: { err: null, confirmationStatus: 'finalized' } })).payoutState(signed), 'confirmed');
  assert.equal(await make(fakeConnection({ status: { err: { x: 1 }, confirmationStatus: 'confirmed' } })).payoutState(signed), 'failed');
  assert.equal(await make(fakeConnection({ height: 100 })).payoutState(signed), 'not_found', 'still could land: re-send, never re-sign');
  assert.equal(await make(fakeConnection({ height: 501 })).payoutState(signed), 'expired', 'can never land now');
});

test('USDC sweep: moves tokens to the hot wallet, closes the account, hot wallet pays the fee', async () => {
  const dep = keys.solDeposit(7);
  const depAta = getAssociatedTokenAddressSync(MINT, dep.publicKey);
  const c = fakeConnection({ tokens: { [dep.publicKey.toBase58()]: [{ pubkey: depAta, amount: '600000000' }] } });
  const a = make(c);
  const r = await a.sweep({ deposit_index: 7 } as never, usdc);
  assert.equal(r.status, 'done');
  const tx = Transaction.from(c.sent[0]);
  assert.ok(tx.verifySignatures(), 'signed by hot wallet and deposit key');
  assert.equal(tx.signatures.length, 2);
  assert.equal(tx.feePayer!.toBase58(), a.hotAddress());
  const tokenIx = tx.instructions.filter((i) => i.programId.equals(TOKEN_PROGRAM_ID));
  assert.deepEqual(tokenIx.map((i) => i.data[0]), [12, 9], 'TransferChecked then CloseAccount');
  assert.equal(tokenIx[0].data.readBigUInt64LE(1), 600_000_000n);
});
