// TRON: USDT (TRC-20) with TRX for fees.
//
// Transactions are built and signed HERE (TRON's protobuf format, encoded
// below) instead of letting the API build them, so a compromised or wrong
// API can never swap in a different recipient or amount. The API (TronGrid
// or any java-tron node's HTTP API) is used only to read state and broadcast.
import { createHash } from 'node:crypto';
import bs58 from 'bs58';
import { SigningKey, type HDNodeWallet } from 'ethers';
import type { Asset } from '../assets.js';
import type { OrderRow } from '../db.js';
import type { Keyring } from './hd.js';
import { stillWaitingForGas, type ChainAdapter, type DepositState, type PayoutState, type SignedPayout, type SweepResult } from './types.js';

type Fetch = typeof fetch;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest();

// ---------- addresses (base58check of 0x41 + 20 bytes) ----------

export function tronAddressFromEvm(evmAddress: string): string {
  const raw = Buffer.concat([Buffer.from([0x41]), Buffer.from(evmAddress.slice(2), 'hex')]);
  return bs58.encode(Buffer.concat([raw, sha256(sha256(raw)).subarray(0, 4)]));
}

/** 21-byte address (0x41 + 20 bytes), or null if invalid. */
export function decodeTronAddress(address: string): Buffer | null {
  try {
    const all = Buffer.from(bs58.decode(address));
    if (all.length !== 25) return null;
    const raw = all.subarray(0, 21);
    if (raw[0] !== 0x41) return null;
    if (!sha256(sha256(raw)).subarray(0, 4).equals(all.subarray(21))) return null;
    return Buffer.from(raw);
  } catch {
    return null;
  }
}

// ---------- minimal protobuf encoding of TRON transactions ----------

function varint(n: bigint | number): Buffer {
  let v = BigInt(n);
  const out: number[] = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return Buffer.from(out);
}
const key = (field: number, wire: number) => varint((field << 3) | wire);
const fVarint = (field: number, v: bigint | number) => Buffer.concat([key(field, 0), varint(v)]);
const fBytes = (field: number, b: Uint8Array) => Buffer.concat([key(field, 2), varint(b.length), Buffer.from(b)]);

const TRANSFER = { type: 1, url: 'type.googleapis.com/protocol.TransferContract' };
const TRIGGER = { type: 31, url: 'type.googleapis.com/protocol.TriggerSmartContract' };

export interface TxParams {
  refBlockBytes: Buffer; // 2 bytes
  refBlockHash: Buffer; // 8 bytes
  expiration: number; // ms
  timestamp: number; // ms
  feeLimit?: bigint; // sun, for contract calls
}

function contract(kind: typeof TRANSFER, value: Buffer) {
  const any = Buffer.concat([fBytes(1, Buffer.from(kind.url)), fBytes(2, value)]);
  return Buffer.concat([fVarint(1, kind.type), fBytes(2, any)]);
}

function rawData(p: TxParams, c: Buffer): Buffer {
  return Buffer.concat([
    fBytes(1, p.refBlockBytes),
    fBytes(4, p.refBlockHash),
    fVarint(8, p.expiration),
    fBytes(11, c),
    fVarint(14, p.timestamp),
    ...(p.feeLimit ? [fVarint(18, p.feeLimit)] : []),
  ]);
}

/** raw_data of a TRX transfer. */
export function trxTransferRaw(p: TxParams, owner: Buffer, to: Buffer, amountSun: bigint) {
  return rawData(p, contract(TRANSFER, Buffer.concat([fBytes(1, owner), fBytes(2, to), fVarint(3, amountSun)])));
}

/** raw_data of a TRC-20 transfer(to, amount). */
export function trc20TransferRaw(p: TxParams, owner: Buffer, token: Buffer, to: Buffer, amount: bigint) {
  const data = Buffer.concat([
    Buffer.from('a9059cbb', 'hex'), // transfer(address,uint256)
    Buffer.alloc(12),
    to.subarray(1), // 20-byte address without the 0x41 prefix
    Buffer.from(amount.toString(16).padStart(64, '0'), 'hex'),
  ]);
  return rawData({ ...p }, contract(TRIGGER, Buffer.concat([fBytes(1, owner), fBytes(2, token), fBytes(4, data)])));
}

/** Sign raw_data: txID = sha256(raw_data); signature = r ‖ s ‖ v (v = 27/28). */
export function signTron(raw: Buffer, privateKey: string) {
  const txid = sha256(raw);
  const sig = new SigningKey(privateKey).sign(txid);
  const signature = Buffer.concat([Buffer.from(sig.r.slice(2), 'hex'), Buffer.from(sig.s.slice(2), 'hex'), Buffer.from([sig.v])]);
  const full = Buffer.concat([fBytes(1, raw), fBytes(2, signature)]);
  return { txid: txid.toString('hex'), hex: full.toString('hex'), signature: signature.toString('hex') };
}

// ---------- adapter ----------

interface Payload {
  hex: string;
  expiration: number;
}

export class TronAdapter implements ChainAdapter {
  readonly chain = 'tron' as const;
  private hot: HDNodeWallet;

  constructor(
    private api: string,
    private keys: Keyring,
    private opts: { apiKey?: string } = {},
    private fetchFn: Fetch = fetch,
  ) {
    this.hot = keys.tronHot();
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    const res = await this.fetchFn(`${this.api}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.opts.apiKey ? { 'TRON-PRO-API-KEY': this.opts.apiKey } : {}) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`TRON API ${path}: ${res.status}`);
    return res.json() as Promise<T>;
  }

  private addr = (w: HDNodeWallet) => tronAddressFromEvm(w.address);
  depositAddress(index: number) {
    return this.addr(this.keys.tronDeposit(index));
  }
  hotAddress() {
    return this.addr(this.hot);
  }
  isValidRecipient(address: string) {
    return decodeTronAddress(address) !== null;
  }

  private async trxBalance(address: string, solid: boolean): Promise<bigint> {
    const a = await this.post<{ balance?: number }>(`/${solid ? 'walletsolidity' : 'wallet'}/getaccount`, { address, visible: true });
    return BigInt(a.balance ?? 0);
  }

  private async tokenBalance(token: string, address: string, solid: boolean): Promise<bigint> {
    const r = await this.post<{ constant_result?: string[] }>(`/${solid ? 'walletsolidity' : 'wallet'}/triggerconstantcontract`, {
      owner_address: address,
      contract_address: token,
      function_selector: 'balanceOf(address)',
      parameter: decodeTronAddress(address)!.subarray(1).toString('hex').padStart(64, '0'),
      visible: true,
    });
    return BigInt(`0x${r.constant_result?.[0] || '0'}`);
  }

  private balance(asset: Asset, address: string, solid: boolean) {
    return asset.token ? this.tokenBalance(asset.token, address, solid) : this.trxBalance(address, solid);
  }

  async isFresh(address: string, assets: Asset[]) {
    const acct = await this.post<Record<string, unknown>>('/wallet/getaccount', { address, visible: true });
    if (Object.keys(acct).length > 0) return false; // the account exists on chain
    for (const a of assets.filter((x) => x.chain === 'tron' && x.token)) {
      if ((await this.tokenBalance(a.token!, address, false)) !== 0n) return false;
    }
    return true;
  }

  /** "Seen" at the latest block; "confirmed" once the block is solidified (~1 minute). */
  async checkDeposit(asset: Asset, address: string): Promise<DepositState> {
    const [seen, confirmed] = await Promise.all([this.balance(asset, address, false), this.balance(asset, address, true)]);
    return { seen, confirmed };
  }

  hotBalance(asset: Asset) {
    return this.balance(asset, this.hotAddress(), false);
  }

  private async chainParams() {
    const r = await this.post<{ chainParameter: { key: string; value?: number }[] }>('/wallet/getchainparameters', {});
    const get = (k: string, d: number) => BigInt(r.chainParameter.find((p) => p.key === k)?.value ?? d);
    return { energyFee: get('getEnergyFee', 100), bandwidthFee: get('getTransactionFee', 1000), createAccountFee: get('getCreateAccountFee', 100_000) };
  }

  /** Energy a TRC-20 transfer needs (more when the recipient has never held the token). */
  private async energyFor(token: string, from: string, to: string, amount: bigint): Promise<bigint> {
    try {
      const r = await this.post<{ energy_used?: number; result?: { result?: boolean } }>('/wallet/triggerconstantcontract', {
        owner_address: from,
        contract_address: token,
        function_selector: 'transfer(address,uint256)',
        parameter: decodeTronAddress(to)!.subarray(1).toString('hex').padStart(64, '0') + amount.toString(16).padStart(64, '0'),
        visible: true,
      });
      if (r.energy_used && r.result?.result !== false) return (BigInt(r.energy_used) * 12n) / 10n; // +20%
    } catch {
      /* fall through */
    }
    return 140_000n; // worst case for a USDT transfer to a new holder
  }

  /** Fee in sun (upper bound: assumes no free bandwidth and no staked energy). */
  private async feeFor(asset: Asset, from: string, to: string, amount: bigint): Promise<bigint> {
    const p = await this.chainParams();
    if (!asset.token) {
      const active = Object.keys(await this.post<Record<string, unknown>>('/wallet/getaccount', { address: to, visible: true })).length > 0;
      return 300n * p.bandwidthFee + (active ? 0n : p.createAccountFee + 1_000_000n);
    }
    return (await this.energyFor(asset.token, from, to, amount)) * p.energyFee + 400n * p.bandwidthFee;
  }

  estimatePayoutFee(asset: Asset, to: string, amount: bigint) {
    return this.feeFor(asset, this.hotAddress(), to, amount);
  }

  private async txParams(feeLimit?: bigint): Promise<TxParams> {
    const b = await this.post<{ blockID: string; block_header: { raw_data: { number: number; timestamp: number } } }>('/wallet/getnowblock', {});
    const num = Buffer.alloc(8);
    num.writeBigUInt64BE(BigInt(b.block_header.raw_data.number));
    const ts = b.block_header.raw_data.timestamp;
    return {
      refBlockBytes: num.subarray(6, 8),
      refBlockHash: Buffer.from(b.blockID, 'hex').subarray(8, 16),
      expiration: ts + 60_000,
      timestamp: ts,
      feeLimit,
    };
  }

  private async signFrom(wallet: HDNodeWallet, asset: Asset, to: string, amount: bigint): Promise<SignedPayout> {
    const owner = decodeTronAddress(this.addr(wallet))!;
    const dest = decodeTronAddress(to);
    if (!dest) throw new Error('Invalid TRON address');
    let raw: Buffer;
    let params: TxParams;
    if (asset.token) {
      // fee_limit caps how much TRX the transfer may burn for energy.
      const fee = await this.feeFor(asset, this.addr(wallet), to, amount);
      const feeLimit = fee * 2n < 30_000_000n ? 30_000_000n : fee * 2n > 150_000_000n ? 150_000_000n : fee * 2n;
      params = await this.txParams(feeLimit);
      raw = trc20TransferRaw(params, owner, decodeTronAddress(asset.token)!, dest, amount);
    } else {
      params = await this.txParams();
      raw = trxTransferRaw(params, owner, dest, amount);
    }
    const s = signTron(raw, wallet.privateKey);
    const payload: Payload = { hex: s.hex, expiration: params.expiration };
    return { txid: s.txid, raw: JSON.stringify(payload) };
  }

  signPayout(asset: Asset, to: string, amount: bigint) {
    return this.signFrom(this.hot, asset, to, amount);
  }

  async broadcast(signed: SignedPayout) {
    const { hex } = JSON.parse(signed.raw) as Payload;
    const r = await this.post<{ result?: boolean; code?: string; message?: string }>('/wallet/broadcasthex', { transaction: hex });
    if (r.result || r.code === 'DUP_TRANSACTION_ERROR') return;
    const msg = r.message && /^[0-9a-f]+$/i.test(r.message) ? Buffer.from(r.message, 'hex').toString() : r.message;
    throw new Error(`TRON broadcast failed: ${r.code ?? ''} ${msg ?? ''}`.trim());
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    const info = await this.post<{ id?: string; result?: string; receipt?: { result?: string } }>('/walletsolidity/gettransactioninfobyid', { value: signed.txid });
    if (info.id) {
      if (info.result === 'FAILED' || (info.receipt?.result && info.receipt.result !== 'SUCCESS')) return 'failed';
      return 'confirmed';
    }
    const tx = await this.post<{ txID?: string }>('/wallet/gettransactionbyid', { value: signed.txid });
    if (tx.txID) return 'pending';
    // Never included: after its expiration it can never be, so signing a new one is safe.
    const { expiration } = JSON.parse(signed.raw) as Payload;
    return Date.now() > expiration + 30_000 ? 'expired' : 'not_found';
  }

  /** Move USDT from the deposit address: top up TRX for energy first, then transfer. */
  async sweep(order: OrderRow, asset: Asset): Promise<SweepResult> {
    if (!asset.token) return { status: 'not_needed', note: 'TRX is not swapped' };
    const dep = this.keys.tronDeposit(order.deposit_index);
    const depAddr = this.addr(dep);
    const bal = await this.tokenBalance(asset.token, depAddr, true);
    if (bal === 0n) return { status: 'not_needed', note: 'no tokens left at deposit address' };
    const fee = await this.feeFor(asset, depAddr, this.hotAddress(), bal);
    const trx = await this.trxBalance(depAddr, false);
    if (trx < fee) {
      if (stillWaitingForGas(order)) return { status: 'gas_sent', note: 'waiting for TRX top-up to arrive' };
      const native: Asset = { ...asset, token: undefined };
      const topUp = await this.signFrom(this.hot, native, depAddr, ((fee - trx) * 13n) / 10n);
      await this.broadcast(topUp);
      return { status: 'gas_sent', txid: topUp.txid };
    }
    const signed = await this.signFrom(dep, asset, this.hotAddress(), bal);
    await this.broadcast(signed);
    return { status: 'done', txid: signed.txid };
  }
}
