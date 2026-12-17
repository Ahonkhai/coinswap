// Monero (XMR) through monero-wallet-rpc (the official wallet, run as a
// separate service next to the API; see docker-compose.yml).
//
// The wallet's keys come from the server's seed phrase (Ledger-compatible,
// see moneroKeys.ts); the server creates the wallet file itself on first start
// and checks at every start that the wallet-rpc wallet really is ours. Each
// order gets its own subaddress, computed locally and cross-checked with the
// wallet. All subaddresses belong to one wallet, so deposits need no sweep.
//
// Payouts are created with do_not_relay, stored, then relayed: a crash can
// never lead to paying twice. Monero payouts are never re-signed
// automatically; one that fails goes to review.
import type { Asset } from '../assets.js';
import type { Db, OrderRow } from '../db.js';
import type { NetworkMode } from '../config.js';
import type { ChainAdapter, DepositState, PayoutState, SignedPayout, SweepResult } from './types.js';
import { moneroKeysFromSeed, parseAddress, primaryAddress, subaddress, type MoneroKeys, type MoneroNet } from './moneroKeys.js';

const FEE_ESTIMATE = 200_000_000n; // 0.0002 XMR: a normal payout costs about 0.00003-0.0001 XMR
const MAX_FEE = 2_000_000_000n; // 0.002 XMR: refuse anything above this
const CREATE_CHUNK = 256;

export class MoneroRpcError extends Error {
  constructor(message: string, readonly code: number) {
    super(message);
  }
}

export interface MoneroRpc {
  call<T>(method: string, params?: Record<string, unknown>): Promise<T>;
}

/** Amounts in piconero can exceed 2^53: keep long integers exact in both directions. */
export const bigJson = {
  stringify: (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? `\u0000big:${x}` : x)).replace(/"\\u0000big:(\d+)"/g, '$1'),
  parse: (s: string) => JSON.parse(s.replace(/([:[,]\s*)(\d{16,})(?=\s*[,}\]])/g, '$1"$2"')),
};

/** JSON-RPC client for monero-wallet-rpc (run it with --disable-rpc-login on a private network only). */
export function walletRpc(url: string, fetchFn: typeof fetch = fetch): MoneroRpc {
  const endpoint = url.replace(/\/+$/, '').replace(/\/json_rpc$/, '') + '/json_rpc';
  return {
    async call<T>(method: string, params: Record<string, unknown> = {}) {
      const r = await fetchFn(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: bigJson.stringify({ jsonrpc: '2.0', id: '0', method, params }),
        signal: AbortSignal.timeout(method === 'transfer' || method === 'relay_tx' ? 180_000 : 60_000),
      });
      if (!r.ok) throw new Error(`monero-wallet-rpc ${method}: HTTP ${r.status}`);
      const body = bigJson.parse(await r.text()) as { result?: T; error?: { code: number; message: string } };
      if (body.error) throw new MoneroRpcError(`monero-wallet-rpc ${method}: ${body.error.message}`, body.error.code);
      return body.result as T;
    },
  };
}

const NOT_OPEN = -13;
const ALREADY_EXISTS = -21;
const NOT_ENOUGH_MONEY = -17;
const NOT_ENOUGH_UNLOCKED = -37;

type Num = number | string;
interface Transfer {
  txid: string;
  type: 'in' | 'out' | 'pending' | 'failed' | 'pool';
  amount: Num;
  confirmations?: number;
  unlock_time?: Num;
  double_spend_seen?: boolean;
  subaddr_index?: { major: number; minor: number };
}

interface Payload {
  metadata: string; // wallet-rpc tx_metadata: the signed transaction, ready to relay
  fee: string;
}

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const retryLater = (msg: string) => Object.assign(new Error(msg), { retryLater: true });

export interface MoneroWalletFile {
  name: string;
  password: string;
  /** Block height to start scanning from when the wallet file is first created. */
  restoreHeight: number;
}

export class MoneroAdapter implements ChainAdapter {
  readonly chain = 'monero' as const;
  private keys: MoneroKeys;
  private net: MoneroNet;
  private opening: Promise<void> | undefined;
  private checked = new Set<number>(); // subaddress indexes confirmed to exist in the wallet
  private indexes = new Map<string, number>(); // deposit address → order index

  constructor(
    seed: Uint8Array,
    mode: NetworkMode,
    private rpc: MoneroRpc,
    private confirmations: number,
    private db: Db,
    private wallet: MoneroWalletFile,
  ) {
    this.keys = moneroKeysFromSeed(seed);
    this.net = mode === 'mainnet' ? 'mainnet' : 'stagenet';
  }

  // ---------- wallet ----------

  /** Open our wallet in wallet-rpc (creating it from our keys the first time) and check it is ours. */
  private open(): Promise<void> {
    this.opening ??= (async () => {
      const { name: filename, password } = this.wallet;
      try {
        await this.rpc.call('open_wallet', { filename, password });
      } catch (openError) {
        try {
          await this.rpc.call('generate_from_keys', {
            filename, password, address: this.hotAddress(), spendkey: hex(this.keys.spendSecret), viewkey: hex(this.keys.viewSecret),
            restore_height: this.wallet.restoreHeight, autosave_current: true,
          });
        } catch (e) {
          // The file exists but would not open (wrong password?): report the original problem.
          throw (e as MoneroRpcError).code === ALREADY_EXISTS ? openError : e;
        }
      }
      const r = await this.rpc.call<{ address: string }>('get_address', { account_index: 0, address_index: [0] });
      if (r.address !== this.hotAddress()) throw new Error('The wallet open in monero-wallet-rpc is not this server\'s Monero wallet');
      this.checked.clear();
    })().catch((e) => {
      this.opening = undefined;
      throw e;
    });
    return this.opening;
  }

  /** Call wallet-rpc with our wallet open; reopens once if wallet-rpc was restarted. */
  private async call<T>(method: string, params?: Record<string, unknown>): Promise<T> {
    await this.open();
    try {
      return await this.rpc.call<T>(method, params);
    } catch (e) {
      if ((e as MoneroRpcError).code !== NOT_OPEN) throw e;
      this.opening = undefined;
      await this.open();
      return this.rpc.call<T>(method, params);
    }
  }

  /** Make sure wallet-rpc tracks subaddress `minor` (so it sees payments to it) and that it matches ours. */
  private async ensureSubaddress(minor: number) {
    if (this.checked.has(minor)) return;
    const get = () => this.call<{ addresses: { address: string; address_index: number }[] }>('get_address', { account_index: 0, address_index: [minor] });
    let r;
    try {
      r = await get();
    } catch (e) {
      if ((e as MoneroRpcError).code !== -15) throw e; // anything but "address index out of bounds"
      for (let i = 0; i < 100_000 / CREATE_CHUNK; i++) {
        const c = await this.call<{ address_indices: number[] }>('create_address', { account_index: 0, count: CREATE_CHUNK });
        if (Math.max(...c.address_indices) >= minor) break;
      }
      await this.call('store'); // keep the new subaddresses even if wallet-rpc restarts
      r = await get();
    }
    const expected = subaddress(this.keys, this.net, 0, minor);
    if (r.addresses[0]?.address !== expected) throw new Error(`Monero subaddress ${minor} does not match the wallet`);
    this.checked.add(minor);
  }

  /** Deposit index → subaddress index. Index 0 is the hot wallet's own address. */
  private async minorOf(address: string) {
    let i = this.indexes.get(address);
    if (i === undefined) {
      const row = this.db.raw.prepare('SELECT deposit_index FROM orders WHERE deposit_address = ?').get(address) as { deposit_index: number } | undefined;
      if (!row) throw new Error('Unknown Monero deposit address');
      i = row.deposit_index;
    }
    await this.ensureSubaddress(i + 1);
    return i + 1;
  }

  // ---------- ChainAdapter ----------

  depositAddress(index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error('Bad derivation index');
    const a = subaddress(this.keys, this.net, 0, index + 1);
    this.indexes.set(a, index);
    return a;
  }
  hotAddress() {
    return primaryAddress(this.keys, this.net);
  }

  /** Standard (4…), subaddress (8…) or integrated addresses of this network; never our own. */
  isValidRecipient(address: string) {
    return isValidMoneroRecipient(address, this.net === 'mainnet' ? 'mainnet' : 'testnet', this.hotAddress()) && !this.indexes.has(address);
  }

  private async transfers(minor: number) {
    const r = await this.call<{ in?: Transfer[]; pool?: Transfer[] }>('get_transfers', { in: true, pool: true, account_index: 0, subaddr_indices: [minor] });
    const mine = (t: Transfer) => t.subaddr_index?.major === 0 && t.subaddr_index.minor === minor;
    return { in: (r.in ?? []).filter(mine), pool: (r.pool ?? []).filter(mine) };
  }

  async isFresh(address: string) {
    const t = await this.transfers(await this.minorOf(address));
    return t.in.length === 0 && t.pool.length === 0;
  }

  async checkDeposit(_asset: Asset, address: string): Promise<DepositState> {
    const t = await this.transfers(await this.minorOf(address));
    let seen = 0n;
    let confirmed = 0n;
    for (const x of t.in) {
      const amount = BigInt(x.amount);
      seen += amount;
      // A payment locked until some future time can't be spent: it never counts as confirmed.
      if ((x.confirmations ?? 0) >= this.confirmations && BigInt(x.unlock_time ?? 0) === 0n) confirmed += amount;
    }
    for (const x of t.pool) if (!x.double_spend_seen) seen += BigInt(x.amount);
    return { seen, confirmed };
  }

  /** Everything in the wallet, including coins still locked for 10 blocks after they arrived. */
  async hotBalance(): Promise<bigint> {
    const b = await this.call<{ balance: Num }>('get_balance', { account_index: 0 });
    return BigInt(b.balance);
  }

  async estimatePayoutFee() {
    return FEE_ESTIMATE;
  }

  async signPayout(_asset: Asset, to: string, amount: bigint): Promise<SignedPayout> {
    if (!this.isValidRecipient(to)) throw new Error('Invalid Monero address');
    // Coins can only be spent 10 blocks (~20 minutes) after they arrive, change included: wait for them.
    const b = await this.call<{ unlocked_balance: Num }>('get_balance', { account_index: 0 });
    if (BigInt(b.unlocked_balance) < amount + FEE_ESTIMATE) throw retryLater('Waiting for XMR in the hot wallet to unlock (10 blocks)');
    let r: { tx_hash: string; amount: Num; fee: Num; tx_metadata: string };
    try {
      r = await this.call('transfer', {
        destinations: [{ amount, address: to }],
        account_index: 0, // and every subaddress in it
        priority: 0,
        do_not_relay: true,
        get_tx_metadata: true,
      });
    } catch (e) {
      const code = (e as MoneroRpcError).code;
      if (code === NOT_ENOUGH_UNLOCKED || code === NOT_ENOUGH_MONEY) throw retryLater((e as Error).message);
      throw e;
    }
    if (!/^[0-9a-f]{64}$/.test(r.tx_hash) || !r.tx_metadata) throw new Error('monero-wallet-rpc returned no transaction');
    if (BigInt(r.amount) !== amount) throw new Error(`Monero payout amount mismatch (${r.amount} != ${amount})`);
    if (BigInt(r.fee) > MAX_FEE) throw new Error(`Monero network fee too high (${Number(r.fee) / 1e12} XMR)`);
    const payload: Payload = { metadata: r.tx_metadata, fee: String(r.fee) };
    return { txid: r.tx_hash, raw: JSON.stringify(payload) };
  }

  private async lookup(txid: string): Promise<Transfer[] | null> {
    try {
      const r = await this.call<{ transfers?: Transfer[]; transfer?: Transfer }>('get_transfer_by_txid', { txid, account_index: 0 });
      return r.transfers ?? (r.transfer ? [r.transfer] : []);
    } catch (e) {
      if ((e as MoneroRpcError).code === -8) return null; // not found
      throw e;
    }
  }

  async broadcast(signed: SignedPayout) {
    const { metadata } = JSON.parse(signed.raw) as Payload;
    try {
      await this.call('relay_tx', { hex: metadata });
    } catch (e) {
      // Already relayed (the wallet knows it as pending or mined): fine.
      const known = await this.lookup(signed.txid);
      if (known?.some((t) => t.type === 'out' || t.type === 'pending')) return;
      throw e;
    }
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    const ts = (await this.lookup(signed.txid)) ?? [];
    if (ts.some((t) => t.type === 'out')) return 'confirmed';
    if (ts.some((t) => t.type === 'pending')) return 'pending';
    // The daemon rejected or dropped it. It might still be mined elsewhere, so never re-sign automatically.
    if (ts.some((t) => t.type === 'failed')) return 'failed';
    return 'not_found'; // never relayed (e.g. crash before relay): relay the same transaction
  }

  /** Nothing to sweep: every subaddress belongs to the hot wallet already. */
  async sweep(_order: OrderRow): Promise<SweepResult> {
    return { status: 'not_needed', note: 'subaddress of the hot wallet' };
  }
}

/** Standard, subaddress or integrated address of this network (stagenet in test mode); never our own wallet. */
export function isValidMoneroRecipient(address: string, mode: NetworkMode, hotAddress: string) {
  const p = parseAddress(address);
  if (!p || p.net !== (mode === 'mainnet' ? 'mainnet' : 'stagenet')) return false;
  return hex(p.spendPublic) !== hex(parseAddress(hotAddress)!.spendPublic);
}
