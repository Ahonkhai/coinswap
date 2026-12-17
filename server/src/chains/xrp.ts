// XRP Ledger.
//
// Deposits: one shared address (the hot wallet) + a random DESTINATION TAG per
// order, the standard exchange setup (every XRP address must lock a reserve, so
// one address per order would strand funds). Deposit "addresses" are stored as
// "rHot…?dt=<tag>". Only `delivered_amount` is ever counted, never `Amount`, so
// the partial-payment trick cannot inflate a deposit.
//
// Payouts are signed locally; the RPC server only reads and submits.
// A customer's receiving address may carry its own tag the same way: "r…?dt=123".
import { randomInt } from 'node:crypto';
import { Wallet, isValidClassicAddress } from 'xrpl';
import type { Asset } from '../assets.js';
import type { Keyring } from './hd.js';
import type { ChainAdapter, DepositState, PayoutState, SignedPayout, SweepResult } from './types.js';

type Fetch = typeof fetch;
const MAX_TAG = 4_294_967_295;

/** "rAddr?dt=123" → { address, tag } */
export function splitTag(s: string): { address: string; tag?: number } {
  const [address, q] = s.split('?dt=');
  if (q === undefined) return { address };
  if (!/^\d{1,10}$/.test(q) || Number(q) > MAX_TAG) return { address, tag: Number.NaN };
  return { address, tag: Number(q) };
}

interface Payload {
  blob: string;
  lastLedger: number;
}

interface TxEntry {
  hash?: string;
  validated?: boolean;
  tx?: Record<string, unknown>;
  tx_json?: Record<string, unknown>;
  meta?: { TransactionResult?: string; delivered_amount?: unknown };
}

export class XrpAdapter implements ChainAdapter {
  readonly chain = 'xrp' as const;
  private hot: Wallet;
  private lastSentSeq: number | undefined;
  private txCache: { at: number; list: TxEntry[] } | null = null;

  constructor(private url: string, keys: Keyring, private fetchFn: Fetch = fetch) {
    this.hot = keys.xrpHot();
  }

  private async rpc<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    const res = await this.fetchFn(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method, params: [params] }),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) throw new Error(`XRPL ${method}: ${res.status}`);
    const body = (await res.json()) as { result: T & { status?: string; error?: string } };
    return body.result;
  }

  hotAddress() {
    return this.hot.classicAddress;
  }
  /** Random 32-bit tag; uniqueness is enforced by the database. */
  depositAddress(_index: number) {
    return `${this.hot.classicAddress}?dt=${randomInt(1, MAX_TAG)}`;
  }
  async isFresh(address: string) {
    const { tag } = splitTag(address);
    return !(await this.recentPayments()).some((p) => p.tag === tag);
  }
  isValidRecipient(s: string) {
    return isValidXrpRecipient(s, this.hot.classicAddress);
  }

  /** Recent incoming XRP payments to the hot wallet (cached for a few seconds per loop). */
  private async recentPayments(): Promise<{ tag?: number; drops: bigint; validated: boolean }[]> {
    if (!this.txCache || Date.now() - this.txCache.at > 4000) {
      const r = await this.rpc<{ transactions?: TxEntry[] }>('account_tx', { account: this.hot.classicAddress, ledger_index_min: -1, ledger_index_max: -1, limit: 400, forward: false });
      this.txCache = { at: Date.now(), list: r.transactions ?? [] };
    }
    const out: { tag?: number; drops: bigint; validated: boolean }[] = [];
    for (const e of this.txCache.list) {
      const tx = e.tx_json ?? e.tx ?? {};
      if (tx.TransactionType !== 'Payment' || tx.Destination !== this.hot.classicAddress) continue;
      if (e.meta?.TransactionResult !== 'tesSUCCESS') continue;
      // XRP is a string of drops; anything else (an issued token) is ignored.
      const delivered = e.meta.delivered_amount;
      if (typeof delivered !== 'string' || !/^\d+$/.test(delivered)) continue;
      out.push({ tag: typeof tx.DestinationTag === 'number' ? tx.DestinationTag : undefined, drops: BigInt(delivered), validated: !!e.validated });
    }
    return out;
  }

  async checkDeposit(_asset: Asset, address: string): Promise<DepositState> {
    const { tag } = splitTag(address);
    let seen = 0n;
    let confirmed = 0n;
    for (const p of await this.recentPayments()) {
      if (p.tag !== tag) continue;
      seen += p.drops;
      if (p.validated) confirmed += p.drops; // validated ledgers are final on the XRP Ledger
    }
    return { seen, confirmed };
  }

  private async reserves() {
    const r = await this.rpc<{ info?: { validated_ledger?: { reserve_base_xrp?: number; reserve_inc_xrp?: number } } }>('server_info');
    const v = r.info?.validated_ledger;
    return { base: BigInt(Math.round((v?.reserve_base_xrp ?? 1) * 1e6)), inc: BigInt(Math.round((v?.reserve_inc_xrp ?? 0.2) * 1e6)) };
  }

  private async account(address: string, ledger: 'validated' | 'current') {
    const r = await this.rpc<{ account_data?: { Balance: string; Sequence: number; OwnerCount?: number; Flags?: number }; error?: string }>('account_info', { account: address, ledger_index: ledger });
    return r.account_data ?? null;
  }

  /** Spendable XRP: balance minus the reserve the ledger locks on the account. */
  async hotBalance(): Promise<bigint> {
    const [a, res] = await Promise.all([this.account(this.hot.classicAddress, 'validated'), this.reserves()]);
    if (!a) return 0n;
    const spendable = BigInt(a.Balance) - res.base - res.inc * BigInt(a.OwnerCount ?? 0);
    return spendable > 0n ? spendable : 0n;
  }

  /** Whether incoming payments without a destination tag are rejected (should be ON). */
  async requiresDestinationTag(): Promise<boolean | null> {
    const a = await this.account(this.hot.classicAddress, 'validated');
    return a ? ((a.Flags ?? 0) & 0x00020000) !== 0 : null;
  }

  private async fee(): Promise<bigint> {
    const r = await this.rpc<{ drops?: { open_ledger_fee?: string; base_fee?: string } }>('fee');
    const f = BigInt(r.drops?.open_ledger_fee ?? r.drops?.base_fee ?? '12');
    const fee = (f * 3n) / 2n;
    return fee < 12n ? 12n : fee > 1_000n ? 1_000n : fee;
  }

  estimatePayoutFee() {
    return this.fee();
  }

  /** XRP refuses payments under the reserve to accounts that do not exist yet. */
  async checkPayout(_asset: Asset, to: string, amount: bigint) {
    const { address } = splitTag(to);
    const [dest, res] = await Promise.all([this.account(address, 'validated'), this.reserves()]);
    if (!dest && amount < res.base) {
      return `Recipient XRP account is not activated and the payout (${Number(amount) / 1e6} XRP) is below the ${Number(res.base) / 1e6} XRP reserve`;
    }
    return null;
  }

  private async sign(tx: Record<string, unknown>): Promise<SignedPayout> {
    const [cur, fee, ledger] = await Promise.all([
      this.account(this.hot.classicAddress, 'current'),
      this.fee(),
      this.rpc<{ ledger_current_index: number }>('ledger_current'),
    ]);
    if (!cur) throw new Error('Hot wallet XRP account is not activated');
    const seq = this.lastSentSeq !== undefined ? Math.max(cur.Sequence, this.lastSentSeq + 1) : cur.Sequence;
    const lastLedger = ledger.ledger_current_index + 20; // ~1 minute; after that it can never apply
    const { tx_blob, hash } = this.hot.sign({ ...tx, Account: this.hot.classicAddress, Fee: fee.toString(), Sequence: seq, LastLedgerSequence: lastLedger, Flags: 0 } as never);
    const payload: Payload = { blob: tx_blob, lastLedger };
    return { txid: hash, raw: JSON.stringify(payload) };
  }

  signPayout(_asset: Asset, to: string, amount: bigint) {
    const { address, tag } = splitTag(to);
    return this.sign({ TransactionType: 'Payment', Destination: address, Amount: amount.toString(), ...(tag !== undefined ? { DestinationTag: tag } : {}) });
  }

  /** One-time setup: reject incoming payments that have no destination tag. */
  signRequireDestinationTag() {
    return this.sign({ TransactionType: 'AccountSet', SetFlag: 1 });
  }

  async broadcast(signed: SignedPayout) {
    const { blob } = JSON.parse(signed.raw) as Payload;
    const r = await this.rpc<{ engine_result?: string; engine_result_message?: string; tx_json?: { Sequence?: number } }>('submit', { tx_blob: blob });
    const code = r.engine_result ?? '';
    // tes = applied; ter = queued/retrying; tefALREADY / tefPAST_SEQ = already in a ledger.
    if (code.startsWith('tes') || code.startsWith('ter') || code === 'tefALREADY' || code === 'tefPAST_SEQ') {
      const seq = r.tx_json?.Sequence;
      if (typeof seq === 'number' && (this.lastSentSeq === undefined || seq > this.lastSentSeq)) this.lastSentSeq = seq;
      return;
    }
    throw new Error(`XRP submit failed: ${code} ${r.engine_result_message ?? ''}`.trim());
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    const r = await this.rpc<{ validated?: boolean; meta?: { TransactionResult?: string }; error?: string }>('tx', { transaction: signed.txid });
    if (!r.error) {
      if (!r.validated) return 'pending';
      return r.meta?.TransactionResult === 'tesSUCCESS' ? 'confirmed' : 'failed';
    }
    // Not found: once the validated ledger passes LastLedgerSequence it can never apply.
    const { lastLedger } = JSON.parse(signed.raw) as Payload;
    const v = await this.rpc<{ ledger_index?: number }>('ledger', { ledger_index: 'validated' });
    return (v.ledger_index ?? 0) > lastLedger ? 'expired' : 'not_found';
  }

  /** Deposits arrive directly in the hot wallet: nothing to sweep. */
  async sweep(): Promise<SweepResult> {
    return { status: 'not_needed', note: 'XRP deposits arrive in the hot wallet' };
  }
}

/** Classic address, optional "?dt=<tag>"; never our own hot wallet. */
export function isValidXrpRecipient(s: string, hotAddress: string) {
  const { address, tag } = splitTag(s);
  if (tag !== undefined && !Number.isInteger(tag)) return false;
  return isValidClassicAddress(address) && address !== splitTag(hotAddress).address;
}
