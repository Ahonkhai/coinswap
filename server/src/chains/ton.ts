// Gram (formerly Toncoin) on the TON blockchain.
//
// Each address is a wallet contract (v4R2) that is deployed the first time it
// sends. Deposits can arrive before that, so customers are shown the
// non-bounceable address form (UQ…). Payouts are signed locally and always
// sent non-bounceable, so coins can't bounce back while the order shows paid.
// Payouts use send mode PAY_GAS_SEPARATELY *without* IGNORE_ERRORS: a failed
// transfer shows up as a failed action phase instead of a silent "success".
// A customer's receiving address may carry a comment (memo), stored as
// "UQ…?memo=<url-encoded text>"; exchanges often require one.
import { Address, SendMode, beginCell, comment, external, internal, storeMessage, type Transaction } from '@ton/core';
import { TonClient, WalletContractV4 } from '@ton/ton';
import { keyPairFromSeed } from '@ton/crypto';
import { derivePath } from 'ed25519-hd-key';
import type { Asset } from '../assets.js';
import type { OrderRow } from '../db.js';
import type { NetworkMode } from '../config.js';
import type { ChainAdapter, DepositState, PayoutState, SignedPayout, SweepResult } from './types.js';

const PAYOUT_FEE = 20_000_000n; // 0.02 GRAM upper bound for a transfer (incl. first-time deploy)
const HOT_RESERVE = 100_000_000n; // keep 0.1 GRAM for storage and fees
const MIN_SWEEP = 50_000_000n;
const MAX_MEMO = 120;

/** "UQ…?memo=hello" → { address, memo } */
export function splitMemo(s: string): { address: string; memo?: string } {
  const i = s.indexOf('?memo=');
  if (i < 0) return { address: s };
  try {
    return { address: s.slice(0, i), memo: decodeURIComponent(s.slice(i + 6)) };
  } catch {
    return { address: s.slice(0, i), memo: '\u0000invalid' };
  }
}

/** The subset of the TON HTTP API this adapter uses (mocked in tests). */
export interface TonApi {
  getState(address: Address): Promise<{ balance: bigint; state: 'active' | 'uninitialized' | 'frozen'; hasHistory: boolean }>;
  getSeqno(address: Address): Promise<number>;
  sendBoc(boc: Buffer): Promise<void>;
  getTransactions(address: Address, opts: { limit: number; lt?: string; hash?: string }): Promise<Transaction[]>;
}

/** Production implementation over toncenter's API (or any compatible endpoint). */
export function toncenterApi(endpoint: string, apiKey?: string): TonApi {
  const client = new TonClient({ endpoint, apiKey: apiKey || undefined });
  return {
    async getState(address) {
      const s = await client.getContractState(address);
      return { balance: BigInt(s.balance), state: s.state, hasHistory: !!s.lastTransaction };
    },
    async getSeqno(address) {
      const r = await client.runMethod(address, 'seqno');
      return r.stack.readNumber();
    },
    async sendBoc(boc) {
      await client.sendFile(boc);
    },
    getTransactions(address, opts) {
      return client.getTransactions(address, { limit: opts.limit, lt: opts.lt, hash: opts.hash, archival: true });
    },
  };
}

interface Payload {
  boc: string; // base64 external message
  bodyHash: string; // hex, to find the resulting transaction
  seqno: number;
  validUntil: number; // unix seconds
  signedAt: number; // unix seconds
}

interface Wallet {
  contract: WalletContractV4;
  secretKey: Buffer;
}

export class TonAdapter implements ChainAdapter {
  readonly chain = 'ton' as const;
  private seedHex: string;
  private lastSent: { seqno: number; validUntil: number } | undefined;

  constructor(seed: Uint8Array, private mode: NetworkMode, private api: TonApi) {
    this.seedHex = Buffer.from(seed).toString('hex');
  }

  /** ed25519 keys on m/44'/607'/<account>'/0'/<index>'/0' (Ledger-style TON path). */
  private wallet(account: number, index: number): Wallet {
    const kp = keyPairFromSeed(Buffer.from(derivePath(`m/44'/607'/${account}'/0'/${index}'/0'`, this.seedHex).key));
    return { contract: WalletContractV4.create({ workchain: 0, publicKey: kp.publicKey }), secretKey: kp.secretKey };
  }
  private hot() {
    return this.wallet(0, 0);
  }
  private friendly(a: Address) {
    return a.toString({ bounceable: false, testOnly: this.mode === 'testnet' });
  }

  depositAddress(index: number) {
    return this.friendly(this.wallet(1, index).contract.address);
  }
  hotAddress() {
    return this.friendly(this.hot().contract.address);
  }

  isValidRecipient(s: string) {
    return isValidTonRecipient(s, this.mode, this.hotAddress());
  }

  async isFresh(address: string) {
    const s = await this.api.getState(Address.parse(address));
    return s.balance === 0n && s.state !== 'active' && !s.hasHistory;
  }

  /** TON finalizes in a few seconds; the API reports state at the latest masterchain block. */
  async checkDeposit(_asset: Asset, address: string): Promise<DepositState> {
    const { balance } = await this.api.getState(Address.parse(address));
    return { seen: balance, confirmed: balance };
  }

  async hotBalance() {
    const { balance } = await this.api.getState(this.hot().contract.address);
    return balance > HOT_RESERVE ? balance - HOT_RESERVE : 0n;
  }

  async estimatePayoutFee() {
    return PAYOUT_FEE;
  }

  /** Build and sign an external message from `w`; deploys the wallet if it has never sent. */
  private async signFrom(w: Wallet, message: ReturnType<typeof internal>, sendMode: SendMode): Promise<SignedPayout & { payload: Payload }> {
    const st = await this.api.getState(w.contract.address);
    const seqno = st.state === 'active' ? await this.api.getSeqno(w.contract.address) : 0;
    const signedAt = Math.floor(Date.now() / 1000);
    const validUntil = signedAt + 60;
    const body = w.contract.createTransfer({ seqno, secretKey: w.secretKey, messages: [message], sendMode, timeout: validUntil });
    const ext = external({ to: w.contract.address, init: seqno === 0 ? w.contract.init : undefined, body });
    const boc = beginCell().store(storeMessage(ext)).endCell().toBoc();
    // Normalized external-message hash (TEP-467): what TON explorers use to look a message up.
    const normalized = beginCell()
      .store(storeMessage({ info: { type: 'external-in', src: null, dest: w.contract.address, importFee: 0n }, init: null, body }, { forceRef: true }))
      .endCell()
      .hash()
      .toString('hex');
    const payload: Payload = { boc: boc.toString('base64'), bodyHash: body.hash().toString('hex'), seqno, validUntil, signedAt };
    return { txid: normalized, raw: JSON.stringify(payload), payload };
  }

  async signPayout(_asset: Asset, to: string, amount: bigint): Promise<SignedPayout> {
    const hot = this.hot();
    // TON wallets accept exactly one message per seqno: wait until the previous payout is
    // processed (or has expired) before signing the next. The engine retries shortly.
    if (this.lastSent && Math.floor(Date.now() / 1000) <= this.lastSent.validUntil + 10) {
      const st = await this.api.getState(hot.contract.address);
      const seqno = st.state === 'active' ? await this.api.getSeqno(hot.contract.address) : 0;
      if (seqno <= this.lastSent.seqno) throw Object.assign(new Error('Previous TON payout still processing'), { retryLater: true });
    }
    const { address, memo } = splitMemo(to);
    const msg = internal({ to: Address.parse(address), value: amount, bounce: false, body: memo ? comment(memo) : undefined });
    const s = await this.signFrom(hot, msg, SendMode.PAY_GAS_SEPARATELY);
    return { txid: s.txid, raw: s.raw };
  }

  async broadcast(signed: SignedPayout) {
    const p = JSON.parse(signed.raw) as Payload;
    await this.api.sendBoc(Buffer.from(p.boc, 'base64'));
    if (!this.lastSent || p.seqno >= this.lastSent.seqno) this.lastSent = { seqno: p.seqno, validUntil: p.validUntil };
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    const p = JSON.parse(signed.raw) as Payload;
    const hot = this.hot().contract.address;
    // Search the hot wallet's history back to when this payout was signed.
    let cursor: { lt?: string; hash?: string } = {};
    for (let page = 0; page < 20; page++) {
      const txs = await this.api.getTransactions(hot, { limit: 50, ...cursor });
      for (const tx of txs) {
        const m = tx.inMessage;
        if (m?.info.type === 'external-in' && m.body.hash().toString('hex') === p.bodyHash) {
          const d = tx.description;
          const ok = d.type === 'generic' && d.computePhase.type === 'vm' && d.computePhase.success && d.actionPhase?.success === true && tx.outMessagesCount >= 1;
          return ok ? 'confirmed' : 'failed';
        }
      }
      const last = txs.at(-1);
      if (!last || txs.length < 50 || last.now < p.signedAt - 60) break;
      cursor = { lt: last.lt.toString(), hash: last.hash().toString('base64') };
    }
    // Not processed. Once the wallet's seqno has moved past ours, or the message's
    // valid_until has passed, it can never be accepted: safe to sign a new one.
    const st = await this.api.getState(hot);
    const seqno = st.state === 'active' ? await this.api.getSeqno(hot) : 0;
    if (seqno > p.seqno || Math.floor(Date.now() / 1000) > p.validUntil) return 'expired';
    return 'not_found';
  }

  /** Send the deposit wallet's whole balance to the hot wallet (deploys it; it pays its own fee). */
  async sweep(order: OrderRow): Promise<SweepResult> {
    const dep = this.wallet(1, order.deposit_index);
    const st = await this.api.getState(dep.contract.address);
    if (st.balance < MIN_SWEEP) return { status: 'not_needed', note: 'too little left to sweep' };
    const msg = internal({ to: this.hot().contract.address, value: 0n, bounce: false });
    const s = await this.signFrom(dep, msg, SendMode.CARRY_ALL_REMAINING_BALANCE + SendMode.DESTROY_ACCOUNT_IF_ZERO);
    await this.api.sendBoc(Buffer.from(s.payload.boc, 'base64'));
    return { status: 'done', txid: s.txid };
  }
}

/** Friendly (UQ…/EQ…) or raw (0:…) basechain address with an optional comment; never our own hot wallet. */
export function isValidTonRecipient(s: string, mode: NetworkMode, hotAddress: string) {
  const { address, memo } = splitMemo(s);
  if (memo !== undefined && (memo.length === 0 || memo.length > MAX_MEMO || /[\u0000-\u001f]/.test(memo))) return false;
  try {
    const hot = Address.parse(hotAddress);
    if (Address.isFriendly(address)) {
      const f = Address.parseFriendly(address);
      if (f.isTestOnly !== (mode === 'testnet')) return false; // test-network address on mainnet or vice versa
      return f.address.workChain === 0 && !f.address.equals(hot);
    }
    return Address.isRaw(address) && Address.parseRaw(address).workChain === 0 && !Address.parseRaw(address).equals(hot);
  } catch {
    return false;
  }
}
