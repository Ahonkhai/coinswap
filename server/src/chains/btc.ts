import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import type { Asset } from '../assets.js';
import type { Db, OrderRow } from '../db.js';
import type { NetworkMode } from '../config.js';
import { btcNetwork, type BtcKey, type Keyring } from './hd.js';
import type { ChainAdapter, DepositState, PayoutState, SignedPayout, SweepResult } from './types.js';

interface Utxo {
  txid: string;
  vout: number;
  value: number;
  status: { confirmed: boolean; block_height?: number };
}

type Fetch = typeof fetch;

export const DUST = 546n;
// Virtual size of a native-SegWit (P2WPKH) transaction.
export const vsize = (inputs: number, outputs: number) => Math.ceil(10.5 + 68 * inputs + 31 * outputs);

/** Pick UTXOs (largest first) to cover amount + fee. Returns null if funds are short. */
export function selectUtxos<T extends { value: bigint }>(utxos: T[], amount: bigint, feeRate: number) {
  const sorted = [...utxos].sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0));
  const chosen: T[] = [];
  let total = 0n;
  for (const u of sorted) {
    chosen.push(u);
    total += u.value;
    const feeWithChange = BigInt(Math.ceil(vsize(chosen.length, 2) * feeRate));
    if (total >= amount + feeWithChange) {
      const change = total - amount - feeWithChange;
      if (change >= DUST) return { chosen, fee: feeWithChange, change };
      // Change would be dust: leave it out and give it to the miners.
      const feeNoChange = BigInt(Math.ceil(vsize(chosen.length, 1) * feeRate));
      if (total >= amount + feeNoChange) return { chosen, fee: total - amount, change: 0n };
    }
  }
  return null;
}

/**
 * Bitcoin via any Esplora API (mempool.space, blockstream.info or your own).
 * Payouts spend the hot wallet's coins AND confirmed customer deposits
 * directly, so Bitcoin deposits never need a separate sweep transaction.
 */
export class BtcAdapter implements ChainAdapter {
  readonly chain = 'bitcoin' as const;
  private net: bitcoin.Network;

  constructor(
    private api: string,
    private keys: Keyring,
    mode: NetworkMode,
    private confirmations: number,
    private db: Db,
    private fetchFn: Fetch = fetch,
  ) {
    this.net = btcNetwork(mode);
  }

  private async get<T>(path: string): Promise<T> {
    const res = await this.fetchFn(`${this.api}${path}`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw new Error(`Esplora ${path}: ${res.status}`);
    const type = res.headers.get('content-type') ?? '';
    return (type.includes('json') ? res.json() : res.text()) as Promise<T>;
  }

  depositAddress(index: number) {
    return this.keys.btcDeposit(index).address;
  }
  hotAddress() {
    return this.keys.btcHot().address;
  }
  async isFresh(address: string) {
    const s = await this.get<{ chain_stats: { tx_count: number }; mempool_stats: { tx_count: number } }>(`/address/${address}`);
    return s.chain_stats.tx_count === 0 && s.mempool_stats.tx_count === 0;
  }
  isValidRecipient(address: string) {
    try {
      bitcoin.address.toOutputScript(address, this.net);
      return true;
    } catch {
      return false;
    }
  }

  private async tip(): Promise<number> {
    return Number(await this.get<string>('/blocks/tip/height'));
  }

  async checkDeposit(_asset: Asset, address: string): Promise<DepositState> {
    const [utxos, tip] = await Promise.all([this.get<Utxo[]>(`/address/${address}/utxo`), this.tip()]);
    let seen = 0n;
    let confirmed = 0n;
    for (const u of utxos) {
      seen += BigInt(u.value);
      if (u.status.confirmed && u.status.block_height && tip - u.status.block_height + 1 >= this.confirmations) confirmed += BigInt(u.value);
    }
    return { seen, confirmed };
  }

  async feeRate(): Promise<number> {
    try {
      const est = await this.get<Record<string, number>>('/fee-estimates');
      const r = est['2'] ?? est['3'] ?? est['6'];
      return Math.max(1, Math.min(r ?? 5, 500));
    } catch {
      return 5;
    }
  }

  /** Keys we can spend from: the hot address plus confirmed deposit addresses. */
  private spendableKeys(): BtcKey[] {
    const rows = this.db.raw.prepare('SELECT derivation_index FROM btc_spendable WHERE empty = 0').all() as { derivation_index: number }[];
    return [this.keys.btcHot(), ...rows.map((r) => this.keys.btcDeposit(r.derivation_index))];
  }

  /** Outpoints already used by payouts that are signed but not yet confirmed. */
  private reservedOutpoints(): Set<string> {
    const rows = this.db.raw.prepare(`SELECT raw_tx FROM payouts WHERE chain = 'bitcoin' AND status IN ('signed','broadcast') AND raw_tx IS NOT NULL`).all() as { raw_tx: string }[];
    const set = new Set<string>();
    for (const r of rows) {
      const tx = bitcoin.Transaction.fromHex(r.raw_tx);
      for (const i of tx.ins) set.add(`${Buffer.from(i.hash).reverse().toString('hex')}:${i.index}`);
    }
    return set;
  }

  private async spendableUtxos() {
    const reserved = this.reservedOutpoints();
    const out: { txid: string; vout: number; value: bigint; key: BtcKey }[] = [];
    for (const key of this.spendableKeys()) {
      const utxos = await this.get<Utxo[]>(`/address/${key.address}/utxo`);
      if (!utxos.length && key.address !== this.hotAddress()) {
        this.db.raw.prepare('UPDATE btc_spendable SET empty = 1 WHERE address = ?').run(key.address);
      }
      for (const u of utxos) {
        if (!u.status.confirmed) continue; // only spend confirmed coins
        if (reserved.has(`${u.txid}:${u.vout}`)) continue;
        out.push({ txid: u.txid, vout: u.vout, value: BigInt(u.value), key });
      }
    }
    return out;
  }

  async hotBalance(): Promise<bigint> {
    return (await this.spendableUtxos()).reduce((s, u) => s + u.value, 0n);
  }

  async estimatePayoutFee(): Promise<bigint> {
    // Typical payout: up to 3 inputs, payout + change outputs.
    return BigInt(Math.ceil(vsize(3, 2) * (await this.feeRate())));
  }

  async signPayout(_asset: Asset, to: string, amount: bigint): Promise<SignedPayout> {
    const [utxos, feeRate] = await Promise.all([this.spendableUtxos(), this.feeRate()]);
    const sel = selectUtxos(utxos, amount, feeRate);
    if (!sel) throw new Error('Not enough confirmed bitcoin in the hot wallet');
    return this.build(sel.chosen, to, amount, sel.change);
  }

  /** Build and sign a P2WPKH transaction (exported for tests). */
  build(inputs: { txid: string; vout: number; value: bigint; key: BtcKey }[], to: string, amount: bigint, change: bigint): SignedPayout {
    const psbt = new bitcoin.Psbt({ network: this.net });
    for (const u of inputs) {
      const script = bitcoin.payments.p2wpkh({ pubkey: u.key.node.publicKey, network: this.net }).output!;
      psbt.addInput({ hash: u.txid, index: u.vout, witnessUtxo: { script, value: u.value } });
    }
    psbt.addOutput({ address: to, value: amount });
    if (change > 0n) psbt.addOutput({ address: this.hotAddress(), value: change });
    inputs.forEach((u, i) => psbt.signInput(i, u.key.node));
    inputs.forEach((_, i) => {
      if (!psbt.validateSignaturesOfInput(i, (pub, hash, sig) => ecc.verify(hash, pub, sig))) throw new Error('Bad signature');
    });
    psbt.finalizeAllInputs();
    const tx = psbt.extractTransaction();
    return { txid: tx.getId(), raw: tx.toHex() };
  }

  async broadcast(signed: SignedPayout) {
    const res = await this.fetchFn(`${this.api}/tx`, { method: 'POST', body: signed.raw, signal: AbortSignal.timeout(10000) });
    if (res.ok) return;
    const text = await res.text();
    if (/already|txn-already-known|bad-txns-inputs-missingorspent/i.test(text) && (await this.payoutState(signed)) !== 'not_found') return;
    throw new Error(`Broadcast failed: ${text}`);
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    const res = await this.fetchFn(`${this.api}/tx/${signed.txid}/status`, { signal: AbortSignal.timeout(10000) });
    if (res.status === 404) return 'not_found';
    if (!res.ok) throw new Error(`Esplora status ${res.status}`);
    const s = (await res.json()) as { confirmed: boolean };
    return s.confirmed ? 'confirmed' : 'pending';
  }

  /** No sweep: the deposit becomes spendable by future payouts instead. */
  async sweep(order: OrderRow): Promise<SweepResult> {
    this.db.raw
      .prepare('INSERT INTO btc_spendable (address, derivation_index) VALUES (?, ?) ON CONFLICT(address) DO NOTHING')
      .run(order.deposit_address, order.deposit_index);
    return { status: 'not_needed', note: 'deposit added to the spendable set' };
  }
}
