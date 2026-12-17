// Monero (XMR) against a simulated monero-wallet-rpc, over the real JSON-RPC
// client. Key and address vectors were checked against monero-ts (the
// reference Monero wallet library compiled to WebAssembly).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mnemonicToSeedSync } from '@scure/bip39';
import { keccak_256 } from '@noble/hashes/sha3.js';
import { openDb } from '../src/db.js';
import { MoneroAdapter, bigJson, walletRpc } from '../src/chains/monero.js';
import {
  base58Decode, base58Encode, moneroKeysFromSeed, moneroKeysFromSpendKey, parseAddress, primaryAddress, subaddress, type MoneroKeys, type MoneroNet,
} from '../src/chains/moneroKeys.js';
import { assetsFor } from '../src/assets.js';
import { TEST_MNEMONIC } from './helpers.js';

const xmr = assetsFor('mainnet').find((a) => a.id === 'xmr:monero')!;
const SEED = mnemonicToSeedSync(TEST_MNEMONIC);
const OTHER = moneroKeysFromSeed(mnemonicToSeedSync(`${'abandon '.repeat(11)}about`));
const CUSTOMER = subaddress(OTHER, 'mainnet', 0, 3);
const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');

// Reference values (monero-ts 0.11.23) for the test seed phrase.
const VECTORS = {
  spend: 'a32c2cb1eacc5ab4c7a83935ec5447cff500f7a5c43b4104259f36babfed9105',
  view: 'a92226dfdb87cc49ffcc5d9ae27a82591afdd3d039f537758df6ee8cd4590f06',
  primary: '48Xucn75vn7aEEPSksVh3VY1SZEToLh56gbiHKEybgkAMgxr4ehqxaeSF7HzX9e1rAbCXV4Snr8Vwicae6kgX58fHnidf65',
  sub1: '84TU7rA8spqDqAuAFKpEzKGc7sNxmViwDLzFqUrWEJjr5iLFTJgRW6AGEBbKg7juTAeKGvQ1rvxeLiapS385yVUPSFf8Erj',
  sub7: '872sZbLRLPdELcw8a1rJCNiMENyhVTSq3j6edYKppMUjcy3rihHWpZ62pv6vwmrEH7A9r4gfWtjheep76ztB8HJWCVJeT8B',
  sub1000: '84jmgiBGjchNeif9aWADsdhAJ5kw9jfe8b56JsqFa56LLmKTfFzPkAxN9eo43ydMkPHamQDfTTtGmEDF8hi7V1ZdK7dLbVd',
  acct1: '8A2GnAiBLz6j8Vk5zCe97iYdM3tFVaKv7V4zKopNetivRwTmfNQEXAH9cE8AstgvtcHKhPfsteUyG944M2LABRj74PfKyjz',
  stagenet: '58jwhd23aPDaEEPSksVh3VY1SZEToLh56gbiHKEybgkAMgxr4ehqxaeSF7HzX9e1rAbCXV4Snr8Vwicae6kgX58fHkdSoT9',
  stagenetSub3: '7AGNqygzEsig5ULXPQXSLC9UzS6CnsanqbJgyMDDSo6xCVxpEcRT2XscEGHFRcXHyfJc1oZL8YFkKDB8e5ca4qMaRVhx6MD',
  integrated: '4JEadavaY3daEEPSksVh3VY1SZEToLh56gbiHKEybgkAMgxr4ehqxaeSF7HzX9e1rAbCXV4Snr8Vwicae6kgX58fRmUZmmhMZKSU3JUtqj',
};

type T = { txid: string; type: string; amount: bigint; confirmations?: number; unlock_time?: number; double_spend_seen?: boolean; subaddr_index: { major: number; minor: number } };

/** A small stand-in for monero-wallet-rpc: wallet files, subaddresses, transfers, balances. */
function fakeWalletRpc(net: MoneroNet = 'mainnet') {
  const s = {
    files: new Map<string, { password: string; keys: MoneroKeys; restoreHeight: number; subaddrs: number }>(),
    open: null as string | null,
    calls: [] as { method: string; params: Record<string, unknown>; raw: string }[],
    transfers: [] as T[],
    balance: 0n,
    unlocked: 0n,
    fee: 31_000_000n,
    transferError: null as { code: number; message: string } | null,
    relayError: null as { code: number; message: string } | null,
    byTxid: new Map<string, T[]>(),
  };
  const ok = (result: unknown) => new Response(bigJson.stringify({ jsonrpc: '2.0', id: '0', result }));
  const err = (code: number, message: string) => new Response(JSON.stringify({ jsonrpc: '2.0', id: '0', error: { code, message } }));
  const fetchFn = (async (_url: string | URL, init?: RequestInit) => {
    const raw = String(init!.body);
    const { method, params: p } = bigJson.parse(raw) as { method: string; params: Record<string, any> };
    s.calls.push({ method, params: p, raw });
    if (method === 'open_wallet') {
      const f = s.files.get(p.filename);
      if (!f || f.password !== p.password) return err(-1, 'Failed to open wallet');
      s.open = p.filename;
      return ok({});
    }
    if (method === 'generate_from_keys') {
      if (s.files.has(p.filename)) return err(-21, 'Wallet already exists.');
      const keys = moneroKeysFromSpendKey(Buffer.from(p.spendkey, 'hex'));
      if (hex(keys.viewSecret) !== p.viewkey || primaryAddress(keys, net) !== p.address) return err(-2, 'Address does not match the keys');
      s.files.set(p.filename, { password: p.password, keys, restoreHeight: p.restore_height, subaddrs: 1 });
      s.open = p.filename;
      return ok({ address: p.address, info: 'Wallet has been generated successfully.' });
    }
    const w = s.open ? s.files.get(s.open) : undefined;
    if (!w) return err(-13, 'No wallet file');
    switch (method) {
      case 'get_address': {
        const idx = p.address_index as number[];
        if (idx.some((i) => i >= w.subaddrs)) return err(-15, 'address index is out of bound');
        const addresses = idx.map((i) => ({ address: subaddress(w.keys, net, 0, i), address_index: i, label: '', used: false }));
        return ok({ address: addresses[0].address, addresses });
      }
      case 'create_address': {
        const indices = Array.from({ length: p.count }, (_, k) => w.subaddrs + k);
        w.subaddrs += p.count;
        return ok({ address_index: indices[0], address_indices: indices, address: '', addresses: [] });
      }
      case 'store': return ok({});
      case 'get_transfers': {
        const sel = (t: T) => (p.subaddr_indices as number[]).includes(t.subaddr_index.minor);
        return ok({ in: s.transfers.filter((t) => t.type === 'in' && sel(t)), pool: s.transfers.filter((t) => t.type === 'pool' && sel(t)) });
      }
      case 'get_balance': return ok({ balance: s.balance, unlocked_balance: s.unlocked });
      case 'transfer': {
        if (s.transferError) return err(s.transferError.code, s.transferError.message);
        const amount = p.destinations[0].amount as bigint;
        return ok({ tx_hash: hex(keccak_256(new TextEncoder().encode(raw))), amount, fee: s.fee, tx_metadata: `meta-${amount}`, tx_blob: '', tx_key: '' });
      }
      case 'relay_tx': {
        if (s.relayError) return err(s.relayError.code, s.relayError.message);
        return ok({ tx_hash: 'x' });
      }
      case 'get_transfer_by_txid': {
        const t = s.byTxid.get(p.txid);
        return t ? ok({ transfer: t[0], transfers: t }) : err(-8, 'Transaction not found.');
      }
    }
    return err(-32601, 'Method not found');
  }) as typeof fetch;
  return { s, rpc: walletRpc('http://monero-wallet-rpc:18083', fetchFn) };
}

function setup(mode: 'mainnet' | 'testnet' = 'mainnet') {
  const f = fakeWalletRpc(mode === 'mainnet' ? 'mainnet' : 'stagenet');
  const db = openDb(':memory:');
  const wallet = { name: 'coinswap', password: 'pw', restoreHeight: 3_500_000 };
  const adapter = new MoneroAdapter(SEED, mode, f.rpc, 10, db, wallet);
  return { ...f, db, adapter, make: () => new MoneroAdapter(SEED, mode, f.rpc, 10, db, wallet) };
}
const calls = (s: ReturnType<typeof fakeWalletRpc>['s'], m: string) => s.calls.filter((c) => c.method === m);

test('keys and addresses match the reference Monero library (Ledger-style derivation)', () => {
  const k = moneroKeysFromSeed(SEED);
  assert.equal(hex(k.spendSecret), VECTORS.spend);
  assert.equal(hex(k.viewSecret), VECTORS.view);
  assert.equal(primaryAddress(k, 'mainnet'), VECTORS.primary);
  assert.equal(subaddress(k, 'mainnet', 0, 1), VECTORS.sub1);
  assert.equal(subaddress(k, 'mainnet', 0, 7), VECTORS.sub7);
  assert.equal(subaddress(k, 'mainnet', 0, 1000), VECTORS.sub1000);
  assert.equal(subaddress(k, 'mainnet', 1, 0), VECTORS.acct1);
  assert.equal(primaryAddress(k, 'stagenet'), VECTORS.stagenet);
  assert.equal(subaddress(k, 'stagenet', 0, 3), VECTORS.stagenetSub3);

  const { adapter } = setup();
  assert.equal(adapter.hotAddress(), VECTORS.primary);
  assert.equal(adapter.depositAddress(0), VECTORS.sub1, 'order index i → subaddress i+1');
  assert.equal(adapter.depositAddress(6), VECTORS.sub7);
  assert.equal(setup('testnet').adapter.depositAddress(2), VECTORS.stagenetSub3, 'test mode uses stagenet');
});

test('address checks: base58, checksum, network, kind, valid keys; never our own wallet', () => {
  const bytes = Uint8Array.from({ length: 21 }, (_, i) => i * 11);
  assert.deepEqual(base58Decode(base58Encode(bytes)), bytes);
  assert.equal(base58Decode('zzzzzzzzzzz'), null, 'block overflow');
  assert.equal(parseAddress(VECTORS.primary)?.kind, 'standard');
  assert.equal(parseAddress(VECTORS.sub1)?.kind, 'subaddress');
  assert.equal(parseAddress(VECTORS.integrated)?.kind, 'integrated');
  assert.equal(parseAddress(VECTORS.stagenet)?.net, 'stagenet');

  const { adapter } = setup();
  assert.ok(adapter.isValidRecipient(CUSTOMER), 'subaddress (8…)');
  assert.ok(adapter.isValidRecipient(primaryAddress(OTHER, 'mainnet')), 'standard address (4…)');
  assert.ok(!adapter.isValidRecipient(primaryAddress(OTHER, 'stagenet')), 'stagenet address on mainnet');
  assert.ok(!adapter.isValidRecipient(VECTORS.primary), 'our own wallet');
  assert.ok(!adapter.isValidRecipient(VECTORS.integrated), 'our own wallet, integrated form');
  assert.ok(!adapter.isValidRecipient(adapter.depositAddress(4)), 'one of our deposit addresses');
  const flip = CUSTOMER.slice(0, 50) + (CUSTOMER[50] === 'a' ? 'b' : 'a') + CUSTOMER.slice(51);
  assert.ok(!adapter.isValidRecipient(flip), 'bad checksum');
  assert.ok(!adapter.isValidRecipient(CUSTOMER.slice(0, -1)), 'wrong length');
  assert.ok(!adapter.isValidRecipient('bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq'));
  // Correct checksum around a public key that is not a curve point.
  const body = Uint8Array.from([42, ...new Uint8Array(32).fill(0xff), ...OTHER.viewPublic]);
  const bogus = base58Encode(Uint8Array.from([...body, ...keccak_256(body).subarray(0, 4)]));
  assert.equal(bogus.length, 95);
  assert.equal(parseAddress(bogus), null, 'invalid public key');
});

test('JSON-RPC keeps piconero amounts above 2^53 exact', () => {
  const big = 12_345_678_901_234_567_890n;
  assert.equal(bigJson.stringify({ amount: big, n: 5 }), '{"amount":12345678901234567890,"n":5}');
  assert.equal(BigInt(bigJson.parse('{"balance": 12345678901234567890, "list":[9007199254740993,1]}').balance), big);
  assert.equal(BigInt(bigJson.parse('{"list":[9007199254740993,1]}').list[0]), 9_007_199_254_740_993n);
});

test('wallet: created from our keys on first start, reopened later, refused if it is not ours', async () => {
  const { adapter, s, make, db, rpc } = setup();
  assert.equal(await adapter.isFresh(adapter.depositAddress(0)), true);
  const gen = calls(s, 'generate_from_keys');
  assert.equal(gen.length, 1);
  assert.equal(gen[0].params.spendkey, VECTORS.spend);
  assert.equal(gen[0].params.viewkey, VECTORS.view);
  assert.equal(gen[0].params.address, VECTORS.primary);
  assert.equal(gen[0].params.restore_height, 3_500_000);

  // A restarted server opens the existing file instead of generating again.
  await make().hotBalance();
  assert.equal(calls(s, 'generate_from_keys').length, 1);
  assert.equal(calls(s, 'open_wallet').length, 2);

  // wallet-rpc restarted (no wallet open): reopen and carry on.
  s.open = null;
  await adapter.hotBalance();
  assert.equal(s.open, 'coinswap');

  // Someone else's wallet under our file name is refused.
  s.files.set('coinswap', { password: 'pw', keys: OTHER, restoreHeight: 0, subaddrs: 1 });
  s.open = null;
  await assert.rejects(make().hotBalance(), /not this server's Monero wallet/);
  // Wrong password: the open error is reported and the existing file is never replaced.
  await assert.rejects(new MoneroAdapter(SEED, 'mainnet', rpc, 10, db, { name: 'coinswap', password: 'nope', restoreHeight: 0 }).hotBalance(), /Failed to open wallet/);
  assert.equal(s.files.get('coinswap')!.keys, OTHER);
});

test('deposits: subaddresses created in the wallet as needed; 10 confirmations; locked and double-spent payments ignored', async () => {
  const { adapter, s, db, make } = setup();
  const dep = adapter.depositAddress(299); // subaddress 300: beyond the wallet's lookahead until created
  assert.equal(await adapter.isFresh(dep), true);
  assert.ok(calls(s, 'create_address').length >= 2, 'created subaddresses up to 300');
  assert.ok(s.files.get('coinswap')!.subaddrs > 300);
  assert.equal(calls(s, 'store').length, 1, 'saved so a wallet-rpc restart keeps them');

  const at = (minor: number) => ({ major: 0, minor });
  s.transfers.push(
    { txid: 'a', type: 'in', amount: 1_500_000_000_000n, confirmations: 12, unlock_time: 0, subaddr_index: at(300) },
    { txid: 'b', type: 'in', amount: 200_000_000_000n, confirmations: 3, unlock_time: 0, subaddr_index: at(300) },
    { txid: 'c', type: 'in', amount: 9_000_000_000_000n, confirmations: 50, unlock_time: 99_999_999, subaddr_index: at(300) },
    { txid: 'd', type: 'pool', amount: 100_000_000_000n, subaddr_index: at(300) },
    { txid: 'e', type: 'pool', amount: 7_000_000_000_000n, double_spend_seen: true, subaddr_index: at(300) },
    { txid: 'f', type: 'in', amount: 5_000_000_000_000n, confirmations: 99, unlock_time: 0, subaddr_index: at(12) },
  );
  assert.deepEqual(await adapter.checkDeposit(xmr, dep), { seen: 10_800_000_000_000n, confirmed: 1_500_000_000_000n });
  assert.equal(await adapter.isFresh(dep), false);

  // After a restart the index comes from the order record.
  db.raw.prepare(`INSERT INTO orders (id, token_hash, status, from_asset, to_asset, send_amount, quoted_receive, recipient, deposit_address, deposit_index, created_at, expires_at, updated_at)
    VALUES (1, 'x', 'awaiting_deposit', 'xmr:monero', 'btc:bitcoin', '1', '1', 'bc1q', ?, 299, 0, 0, 0)`).run(dep);
  const again = make();
  assert.equal((await again.checkDeposit(xmr, dep)).confirmed, 1_500_000_000_000n);
  await assert.rejects(again.checkDeposit(xmr, subaddress(OTHER, 'mainnet', 0, 1)), /Unknown Monero deposit address/);
});

test('payout: created without relaying, exact amount, then relayed; waits while coins are locked', async () => {
  const { adapter, s } = setup();
  s.balance = 50_000_000_000_000n;
  s.unlocked = 1_000_000_000n;
  await assert.rejects(adapter.signPayout(xmr, CUSTOMER, 2_000_000_000_000n), (e: Error & { retryLater?: boolean }) => e.retryLater === true);
  assert.equal(calls(s, 'transfer').length, 0);
  assert.equal(await adapter.hotBalance(), 50_000_000_000_000n, 'locked coins still count as liquidity');

  s.unlocked = 20_000_000_000_000_000n; // 20,000 XMR
  const amount = 12_345_678_901_234_567n; // 12,345 XMR: more than 2^53 piconero
  const signed = await adapter.signPayout(xmr, CUSTOMER, amount);
  const t = calls(s, 'transfer')[0];
  assert.match(t.raw, /"amount":12345678901234567,"address":"8/, 'amount sent as an exact JSON number');
  assert.equal(t.params.do_not_relay, true, 'not sent yet: stored first');
  assert.equal(t.params.get_tx_metadata, true);
  assert.equal(t.params.account_index, 0);
  assert.equal(t.params.subaddr_indices, undefined, 'spends from every subaddress');
  assert.equal(calls(s, 'relay_tx').length, 0);
  assert.deepEqual(JSON.parse(signed.raw), { metadata: `meta-${amount}`, fee: '31000000' });

  await adapter.broadcast(signed);
  assert.equal(calls(s, 'relay_tx')[0].params.hex, `meta-${amount}`);

  // Already relayed (wallet knows it): relaying again is fine. Unknown: the error stands.
  s.relayError = { code: -4, message: 'Failed to commit tx' };
  s.byTxid.set(signed.txid, [{ txid: signed.txid, type: 'pending', amount, subaddr_index: { major: 0, minor: 0 } }]);
  await adapter.broadcast(signed);
  s.byTxid.clear();
  await assert.rejects(adapter.broadcast(signed), /Failed to commit tx/);
});

test('payout safety: wallet errors, fee cap and amount mismatch', async () => {
  const { adapter, s } = setup();
  s.balance = s.unlocked = 10_000_000_000_000n;
  s.transferError = { code: -37, message: 'not enough unlocked money' };
  await assert.rejects(adapter.signPayout(xmr, CUSTOMER, 1_000_000_000_000n), (e: Error & { retryLater?: boolean }) => e.retryLater === true);
  s.transferError = { code: -2, message: 'WALLET_RPC_ERROR_CODE_WRONG_ADDRESS' };
  await assert.rejects(adapter.signPayout(xmr, CUSTOMER, 1_000_000_000_000n), (e: Error & { retryLater?: boolean }) => !e.retryLater);
  s.transferError = null;
  s.fee = 3_000_000_000n;
  await assert.rejects(adapter.signPayout(xmr, CUSTOMER, 1_000_000_000_000n), /fee too high/);
  await assert.rejects(adapter.signPayout(xmr, VECTORS.primary, 1_000_000_000_000n), /Invalid Monero address/);
});

test('payout state: mined, pending, failed (review, never re-signed), not relayed yet', async () => {
  const { adapter, s } = setup();
  const signed = { txid: 'ab'.repeat(32), raw: JSON.stringify({ metadata: 'm', fee: '1' }) };
  const set = (type?: string) => (type ? s.byTxid.set(signed.txid, [{ txid: signed.txid, type, amount: 1n, subaddr_index: { major: 0, minor: 0 } }]) : s.byTxid.clear());
  set('out');
  assert.equal(await adapter.payoutState(signed), 'confirmed');
  set('pending');
  assert.equal(await adapter.payoutState(signed), 'pending');
  set('failed');
  assert.equal(await adapter.payoutState(signed), 'failed');
  set();
  assert.equal(await adapter.payoutState(signed), 'not_found');
  assert.deepEqual(await adapter.sweep({} as never), { status: 'not_needed', note: 'subaddress of the hot wallet' });
});
