// USDT on TRON. Transactions are built locally, so they are checked here
// byte-for-byte against TronWeb (TRON's official library): same encoding,
// same transaction ID, same signature. The adapter's API use is tested
// against a simulated TronGrid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TronWeb, utils as tw } from 'tronweb';
import { recoverAddress } from 'ethers';
import { makeKeyring } from '../src/chains/hd.js';
import { TronAdapter, decodeTronAddress, signTron, trc20TransferRaw, trxTransferRaw, tronAddressFromEvm, type TxParams } from '../src/chains/tron.js';
import { assetsFor } from '../src/assets.js';
import { TEST_MNEMONIC } from './helpers.js';

const ABOUT = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const usdt = assetsFor('mainnet').find((a) => a.id === 'usdt:tron')!;
const params: TxParams = {
  refBlockBytes: Buffer.from('a1b2', 'hex'),
  refBlockHash: Buffer.from('0102030405060708', 'hex'),
  expiration: 1_765_000_060_000,
  timestamp: 1_765_000_000_000,
  feeLimit: 30_000_000n,
};
const hex41 = (a: string) => decodeTronAddress(a)!.toString('hex');
// TronWeb prints hex in upper case; compare case-insensitively.
const lc = (x: unknown) => String(x).toLowerCase().replace(/^0x/, '');

test('addresses match TronWeb / TronLink derivation (m/44\'/195\')', () => {
  const k = makeKeyring(ABOUT, 'mainnet');
  const hot = tronAddressFromEvm(k.tronHot().address);
  assert.equal(hot, 'TUEZSdKsoDHQMeZwihtdoBiN46zxhGWYdH');
  assert.equal(hot, TronWeb.fromMnemonic(ABOUT, "m/44'/195'/0'/0/0").address);
  assert.equal(tronAddressFromEvm(k.tronDeposit(3).address), TronWeb.fromMnemonic(ABOUT, "m/44'/195'/1'/0/3").address);
  for (const a of [hot, USDT]) assert.ok(decodeTronAddress(a) && TronWeb.isAddress(a));
  assert.equal(decodeTronAddress('TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6x'), null, 'bad checksum');
  assert.equal(decodeTronAddress('0x6b175474e89094c44da98b954eedeac495271d0f'), null);
});

test('USDT transfer: our encoding equals TronWeb’s byte for byte, same txID and signature', () => {
  const k = makeKeyring(ABOUT, 'mainnet');
  const owner = tronAddressFromEvm(k.tronHot().address);
  const to = 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7';
  const amount = 123_456_789n; // 123.456789 USDT
  const raw = trc20TransferRaw(params, decodeTronAddress(owner)!, decodeTronAddress(USDT)!, decodeTronAddress(to)!, amount);

  const data = 'a9059cbb' + hex41(to).slice(2).padStart(64, '0') + amount.toString(16).padStart(64, '0');
  const json = {
    raw_data: {
      contract: [{ parameter: { value: { owner_address: hex41(owner), contract_address: hex41(USDT), data }, type_url: 'type.googleapis.com/protocol.TriggerSmartContract' }, type: 'TriggerSmartContract' }],
      ref_block_bytes: 'a1b2', ref_block_hash: '0102030405060708', expiration: params.expiration, timestamp: params.timestamp, fee_limit: 30_000_000,
    },
  };
  const pb = tw.transaction.txJsonToPb(json as never);
  assert.equal(raw.toString('hex'), lc(tw.transaction.txPbToRawDataHex(pb)), 'identical bytes');

  const s = signTron(raw, k.tronHot().privateKey);
  assert.equal(s.txid, lc(tw.transaction.txPbToTxID(pb)), 'identical transaction ID');
  const theirs = tw.crypto.ECKeySign(Buffer.from(s.txid, 'hex'), Buffer.from(k.tronHot().privateKey.slice(2), 'hex'));
  assert.equal(s.signature, lc(theirs), 'identical signature');
  assert.equal(tronAddressFromEvm(recoverAddress(`0x${s.txid}`, `0x${s.signature}`)), owner, 'signature recovers to the hot wallet');

  const decoded = tw.deserializeTx.deserializeTransaction('TriggerSmartContract', raw.toString('hex')) as { contract: { parameter: { value: { data: string; contract_address: string } } }[]; fee_limit: number };
  assert.equal(lc(decoded.contract[0].parameter.value.data), data);
  assert.equal(decoded.fee_limit, 30_000_000);
});

test('TRX transfer (used for fee top-ups) also matches TronWeb exactly', () => {
  const k = makeKeyring(ABOUT, 'mainnet');
  const owner = tronAddressFromEvm(k.tronHot().address);
  const to = tronAddressFromEvm(k.tronDeposit(1).address);
  const p = { ...params, feeLimit: undefined };
  const raw = trxTransferRaw(p, decodeTronAddress(owner)!, decodeTronAddress(to)!, 15_000_000n);
  const json = {
    raw_data: {
      contract: [{ parameter: { value: { owner_address: hex41(owner), to_address: hex41(to), amount: 15_000_000 }, type_url: 'type.googleapis.com/protocol.TransferContract' }, type: 'TransferContract' }],
      ref_block_bytes: 'a1b2', ref_block_hash: '0102030405060708', expiration: p.expiration, timestamp: p.timestamp,
    },
  };
  assert.equal(raw.toString('hex'), lc(tw.transaction.txPbToRawDataHex(tw.transaction.txJsonToPb(json as never))));
});

/** A simulated TronGrid. */
function fakeTron(state: { trx?: Record<string, number>; usdtLatest?: Record<string, bigint>; usdtSolid?: Record<string, bigint>; energy?: number; info?: Record<string, unknown>; known?: Set<string>; broadcastResult?: unknown } = {}) {
  const calls: { path: string; body: Record<string, unknown> }[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const path = new URL(String(url)).pathname;
    const body = JSON.parse(String(init?.body ?? '{}'));
    calls.push({ path, body });
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'content-type': 'application/json' } });
    if (path.endsWith('/getaccount')) {
      const bal = state.trx?.[body.address];
      return json(bal === undefined ? {} : { address: body.address, balance: bal });
    }
    if (path.endsWith('/triggerconstantcontract')) {
      if (body.function_selector === 'balanceOf(address)') {
        const who = Object.keys({ ...state.usdtLatest, ...state.usdtSolid }).find((a) => decodeTronAddress(a)!.subarray(1).toString('hex').padStart(64, '0') === body.parameter);
        const v = (path.startsWith('/walletsolidity') ? state.usdtSolid : state.usdtLatest)?.[who ?? ''] ?? 0n;
        return json({ constant_result: [v.toString(16).padStart(64, '0')] });
      }
      return json({ energy_used: state.energy ?? 65_000, result: { result: true } });
    }
    if (path === '/wallet/getchainparameters') return json({ chainParameter: [{ key: 'getEnergyFee', value: 100 }, { key: 'getTransactionFee', value: 1000 }, { key: 'getCreateAccountFee', value: 100000 }] });
    if (path === '/wallet/getnowblock') return json({ blockID: '0000000004c4b40a0102030405060708090a0b0c0d0e0f101112131415161718', block_header: { raw_data: { number: 80_000_010, timestamp: Date.now() } } });
    if (path === '/wallet/broadcasthex') return json(state.broadcastResult ?? { result: true, txid: 'x' });
    if (path === '/walletsolidity/gettransactioninfobyid') return json(state.info?.[body.value] ?? {});
    if (path === '/wallet/gettransactionbyid') return json(state.known?.has(body.value) ? { txID: body.value } : {});
    return new Response('?', { status: 404 });
  }) as typeof fetch;
  return { fetchFn, calls };
}

test('deposits: seen at the latest block, confirmed once solidified; fresh-address check', async () => {
  const keys = makeKeyring(TEST_MNEMONIC, 'mainnet');
  const probe = new TronAdapter('https://tron.test', keys);
  const dep = probe.depositAddress(1);
  const t = fakeTron({ usdtLatest: { [dep]: 50_000_000n }, usdtSolid: {} });
  const a = new TronAdapter('https://tron.test', keys, {}, t.fetchFn);
  assert.deepEqual(await a.checkDeposit(usdt, dep), { seen: 50_000_000n, confirmed: 0n });
  const t2 = fakeTron({ usdtLatest: { [dep]: 50_000_000n }, usdtSolid: { [dep]: 50_000_000n } });
  assert.deepEqual(await new TronAdapter('https://tron.test', keys, {}, t2.fetchFn).checkDeposit(usdt, dep), { seen: 50_000_000n, confirmed: 50_000_000n });
  assert.equal(await new TronAdapter('https://tron.test', keys, {}, fakeTron().fetchFn).isFresh(dep, [usdt]), true);
  assert.equal(await new TronAdapter('https://tron.test', keys, {}, t.fetchFn).isFresh(dep, [usdt]), false, 'holds USDT');
  assert.equal(await new TronAdapter('https://tron.test', keys, {}, fakeTron({ trx: { [dep]: 1 } }).fetchFn).isFresh(dep, [usdt]), false, 'account exists');
});

test('payout: fee from energy × energy price, signed USDT transfer to the right address, broadcast', async () => {
  const keys = makeKeyring(TEST_MNEMONIC, 'mainnet');
  const t = fakeTron({ energy: 65_000 });
  const a = new TronAdapter('https://tron.test', keys, {}, t.fetchFn);
  const to = 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7';
  // 65,000 × 1.2 headroom × 100 sun + 400 bytes × 1,000 sun = 8.2 TRX
  assert.equal(await a.estimatePayoutFee(usdt, to, 1_000_000n), 8_200_000n);
  const signed = await a.signPayout(usdt, to, 99_700_000n);
  const { hex } = JSON.parse(signed.raw);
  // Decode the full signed transaction with TronWeb and check what will be executed.
  const decoded = tw.deserializeTx.deserializeTransaction('TriggerSmartContract', extractRaw(hex)) as { contract: { parameter: { value: { data: string; contract_address: string; owner_address: string } } }[] };
  const v = decoded.contract[0].parameter.value;
  assert.equal(lc(v.contract_address), hex41(USDT));
  assert.equal(lc(v.owner_address), hex41(a.hotAddress()));
  assert.equal(lc(v.data), 'a9059cbb' + hex41(to).slice(2).padStart(64, '0') + 99_700_000n.toString(16).padStart(64, '0'));
  await a.broadcast(signed);
  assert.equal(t.calls.at(-1)!.path, '/wallet/broadcasthex');
  // A rejected broadcast surfaces the node's message.
  const bad = new TronAdapter('https://tron.test', keys, {}, fakeTron({ broadcastResult: { result: false, code: 'CONTRACT_VALIDATE_ERROR', message: Buffer.from('balance is not sufficient').toString('hex') } }).fetchFn);
  await assert.rejects(bad.broadcast(signed), /balance is not sufficient/);
  // Already-known is fine.
  await new TronAdapter('https://tron.test', keys, {}, fakeTron({ broadcastResult: { result: false, code: 'DUP_TRANSACTION_ERROR' } }).fetchFn).broadcast(signed);
});

/** Field 1 (raw_data) of a signed Transaction protobuf. */
function extractRaw(hex: string) {
  const b = Buffer.from(hex, 'hex');
  assert.equal(b[0], 0x0a);
  let len = 0, shift = 0, i = 1;
  for (;;) {
    const byte = b[i++];
    len |= (byte & 0x7f) << shift;
    if (!(byte & 0x80)) break;
    shift += 7;
  }
  return b.subarray(i, i + len).toString('hex');
}

test('payout state: confirmed, failed, pending, and expired (safe to re-sign)', async () => {
  const keys = makeKeyring(TEST_MNEMONIC, 'mainnet');
  const signed = await new TronAdapter('https://tron.test', keys, {}, fakeTron().fetchFn).signPayout(usdt, 'TLa2f6VPqDgRE67v1736s7bJ8Ray5wYjU7', 1_000_000n);
  const st = (s: Parameters<typeof fakeTron>[0]) => new TronAdapter('https://tron.test', keys, {}, fakeTron(s).fetchFn).payoutState(signed);
  assert.equal(await st({ info: { [signed.txid]: { id: signed.txid, receipt: { result: 'SUCCESS' } } } }), 'confirmed');
  assert.equal(await st({ info: { [signed.txid]: { id: signed.txid, result: 'FAILED', receipt: { result: 'OUT_OF_ENERGY' } } } }), 'failed');
  assert.equal(await st({ known: new Set([signed.txid]) }), 'pending');
  assert.equal(await st({}), 'not_found', 'within its 60-second window: re-send, never re-sign');
  const old = { ...signed, raw: JSON.stringify({ ...JSON.parse(signed.raw), expiration: Date.now() - 120_000 }) };
  assert.equal(await new TronAdapter('https://tron.test', keys, {}, fakeTron().fetchFn).payoutState(old), 'expired');
});

test('sweep: tops up TRX for energy first, then moves all USDT to the hot wallet', async () => {
  const keys = makeKeyring(TEST_MNEMONIC, 'mainnet');
  const probe = new TronAdapter('https://tron.test', keys);
  const dep = probe.depositAddress(5);
  const order = { deposit_index: 5, sweep_status: 'pending' } as never;
  // No TRX at the deposit address yet → top-up from the hot wallet.
  const t1 = fakeTron({ usdtSolid: { [dep]: 600_000_000n }, usdtLatest: { [dep]: 600_000_000n } });
  const r1 = await new TronAdapter('https://tron.test', keys, {}, t1.fetchFn).sweep(order, usdt);
  assert.equal(r1.status, 'gas_sent');
  const topUp = t1.calls.find((c) => c.path === '/wallet/broadcasthex')!;
  const topUpRaw = tw.deserializeTx.deserializeTransaction('TransferContract', extractRaw(topUp.body.transaction as string)) as { contract: { parameter: { value: { to_address: string; amount: number } } }[] };
  assert.equal(lc(topUpRaw.contract[0].parameter.value.to_address), hex41(dep));
  assert.equal(topUpRaw.contract[0].parameter.value.amount, 10_660_000, '(8.2 TRX fee) × 1.3');
  // TRX has arrived → the USDT moves.
  const t2 = fakeTron({ usdtSolid: { [dep]: 600_000_000n }, usdtLatest: { [dep]: 600_000_000n }, trx: { [dep]: 10_660_000 } });
  const r2 = await new TronAdapter('https://tron.test', keys, {}, t2.fetchFn).sweep({ deposit_index: 5, sweep_status: 'gas_sent' } as never, usdt);
  assert.equal(r2.status, 'done');
  const move = tw.deserializeTx.deserializeTransaction('TriggerSmartContract', extractRaw(t2.calls.find((c) => c.path === '/wallet/broadcasthex')!.body.transaction as string)) as { contract: { parameter: { value: { owner_address: string; data: string } } }[] };
  assert.equal(lc(move.contract[0].parameter.value.owner_address), hex41(dep));
  assert.equal(lc(move.contract[0].parameter.value.data), 'a9059cbb' + hex41(probe.hotAddress()).slice(2).padStart(64, '0') + 600_000_000n.toString(16).padStart(64, '0'));
});

test('a token sweep still short of gas after 30 minutes tops up again', async () => {
  const { stillWaitingForGas, GAS_RETOPUP_MS } = await import('../src/chains/types.js');
  const now = Date.now();
  assert.equal(stillWaitingForGas({ sweep_status: 'gas_sent', updated_at: now - 60_000 }, now), true, 'just sent: wait');
  assert.equal(stillWaitingForGas({ sweep_status: 'gas_sent', updated_at: now - GAS_RETOPUP_MS - 1 }, now), false, 'stuck: top up again');
  assert.equal(stillWaitingForGas({ sweep_status: 'pending', updated_at: now }, now), false, 'nothing sent yet');
});
