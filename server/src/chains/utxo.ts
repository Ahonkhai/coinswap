import * as bitcoin from 'bitcoinjs-lib';
import * as ecc from 'tiny-secp256k1';
import type { Asset } from '../assets.js';
import type { Db, OrderRow } from '../db.js';
import type { BtcKey, Keyring } from './hd.js';
import { txSize, type UtxoCoin } from './utxoCoins.js';
import type { UtxoBackend } from './utxoBackends.js';
import type { ChainAdapter, DepositState, PayoutState, SignedPayout, SweepResult } from './types.js';

bitcoin.initEccLib(ecc);

/** Pick coins (largest first) to cover amount + fee. Returns null if funds are short. */
export function selectUtxos<T extends { value: bigint }>(utxos: T[], amount: bigint, feeRate: number, coin: Pick<UtxoCoin, 'script' | 'dust'>) {
  const sorted = [...utxos].sort((a, b) => (b.value > a.value ? 1 : b.value < a.value ? -1 : 0));
  const chosen: T[] = [];
  let total = 0n;
  for (const u of sorted) {
    chosen.push(u);
    total += u.value;
    const feeWithChange = BigInt(Math.ceil(txSize(coin.script, chosen.length, 2) * feeRate));
    if (total >= amount + feeWithChange) {
      const change = total - amount - feeWithChange;
      if (change >= coin.dust) return { chosen, fee: feeWithChange, change };
      // Change would be dust: leave it out and give it to the miners.
      const feeNoChange = BigInt(Math.ceil(txSize(coin.script, chosen.length, 1) * feeRate));
      if (total >= amount + feeNoChange) return { chosen, fee: total - amount, change: 0n };
    }
  }
  return null;
}

/**
 * Bitcoin, Litecoin and Dogecoin. Payouts spend the hot wallet's coins AND
 * confirmed customer deposits directly, so deposits never need a separate
 * sweep transaction.
 */
export class UtxoAdapter implements ChainAdapter {
  readonly chain: UtxoCoin['chain'];

  constructor(
    readonly coin: UtxoCoin,
    private backend: UtxoBackend,
    private keys: Keyring,
    private confirmations: number,
    private db: Db,
  ) {
    this.chain = coin.chain;
  }

  depositAddress(index: number) {
    return this.keys.utxoDeposit(this.coin, index).address;
  }
  hotAddress() {
    return this.keys.utxoHot(this.coin).address;
  }
  isValidRecipient(address: string) {
    return isValidUtxoRecipient(address, this.coin);
  }
  isFresh(address: string) {
    return this.backend.isUnused(address);
  }

  async checkDeposit(_asset: Asset, address: string): Promise<DepositState> {
    let seen = 0n;
    let confirmed = 0n;
    for (const u of await this.backend.utxos(address)) {
      seen += u.value;
      if (u.confirmations >= this.confirmations) confirmed += u.value;
    }
    return { seen, confirmed };
  }

  async feeRate(): Promise<number> {
    const r = await this.backend.feeRate();
    return Math.max(this.coin.minFeeRate, Math.min(r ?? this.coin.minFeeRate * 5, this.coin.maxFeeRate));
  }

  /** Keys we can spend from: the hot address plus this chain's confirmed deposit addresses. */
  private spendableKeys(): BtcKey[] {
    const rows = this.db.raw.prepare('SELECT derivation_index FROM btc_spendable WHERE empty = 0 AND chain = ?').all(this.chain) as { derivation_index: number }[];
    return [this.keys.utxoHot(this.coin), ...rows.map((r) => this.keys.utxoDeposit(this.coin, r.derivation_index))];
  }

  /** Coins already used by payouts that are signed but not yet confirmed. */
  private reservedOutpoints(): Set<string> {
    const rows = this.db.raw.prepare(`SELECT raw_tx FROM payouts WHERE chain = ? AND status IN ('signed','broadcast') AND raw_tx IS NOT NULL`).all(this.chain) as { raw_tx: string }[];
    const set = new Set<string>();
    for (const r of rows) {
      for (const i of bitcoin.Transaction.fromHex(r.raw_tx).ins) set.add(`${Buffer.from(i.hash).reverse().toString('hex')}:${i.index}`);
    }
    return set;
  }

  private async spendableUtxos() {
    const reserved = this.reservedOutpoints();
    const out: { txid: string; vout: number; value: bigint; key: BtcKey }[] = [];
    for (const key of this.spendableKeys()) {
      const utxos = await this.backend.utxos(key.address);
      if (!utxos.length && key.address !== this.hotAddress()) {
        this.db.raw.prepare('UPDATE btc_spendable SET empty = 1 WHERE address = ?').run(key.address);
      }
      for (const u of utxos) {
        if (u.confirmations < 1) continue; // only spend confirmed coins
        if (reserved.has(`${u.txid}:${u.vout}`)) continue;
        out.push({ txid: u.txid, vout: u.vout, value: u.value, key });
      }
    }
    return out;
  }

  async hotBalance(): Promise<bigint> {
    return (await this.spendableUtxos()).reduce((s, u) => s + u.value, 0n);
  }

  async estimatePayoutFee(): Promise<bigint> {
    // Typical payout: up to 3 inputs, payout + change outputs.
    return BigInt(Math.ceil(txSize(this.coin.script, 3, 2) * (await this.feeRate())));
  }

  async signPayout(_asset: Asset, to: string, amount: bigint): Promise<SignedPayout> {
    if (amount < this.coin.dust) throw new Error(`Payout is below the ${this.chain} dust limit`);
    const [utxos, feeRate] = await Promise.all([this.spendableUtxos(), this.feeRate()]);
    const sel = selectUtxos(utxos, amount, feeRate, this.coin);
    if (!sel) throw new Error(`Not enough confirmed ${this.chain} in the hot wallet`);
    // Legacy (non-SegWit) inputs must include the full previous transaction.
    const prevHex = this.coin.script === 'p2pkh' ? await Promise.all(sel.chosen.map((u) => this.backend.txHex(u.txid))) : [];
    return this.build(sel.chosen.map((u, i) => ({ ...u, prevHex: prevHex[i] })), to, amount, sel.change);
  }

  /** Build and sign the transaction, verifying every signature (exported for tests). */
  build(inputs: { txid: string; vout: number; value: bigint; key: BtcKey; prevHex?: string }[], to: string, amount: bigint, change: bigint): SignedPayout {
    const net = this.coin.network;
    const psbt = new bitcoin.Psbt({ network: net });
    if (this.coin.chain === 'dogecoin') psbt.setMaximumFeeRate(this.coin.maxFeeRate + 1);
    for (const u of inputs) {
      if (this.coin.script === 'p2wpkh') {
        const script = bitcoin.payments.p2wpkh({ pubkey: u.key.node.publicKey, network: net }).output!;
        psbt.addInput({ hash: u.txid, index: u.vout, witnessUtxo: { script, value: u.value } });
      } else {
        if (!u.prevHex) throw new Error('Missing previous transaction for a legacy input');
        psbt.addInput({ hash: u.txid, index: u.vout, nonWitnessUtxo: Buffer.from(u.prevHex, 'hex') });
      }
    }
    psbt.addOutput({ address: to, value: amount });
    if (change > 0n) psbt.addOutput({ address: this.hotAddress(), value: change });
    inputs.forEach((u, i) => psbt.signInput(i, u.key.node));
    inputs.forEach((_, i) => {
      if (!psbt.validateSignaturesOfInput(i, (pub, hash, sig) => ecc.verify(hash, pub, sig))) throw new Error('Bad signature');
    });
    psbt.finalizeAllInputs();
    const tx = psbt.extractTransaction(true);
    return { txid: tx.getId(), raw: tx.toHex() };
  }

  async broadcast(signed: SignedPayout) {
    try {
      await this.backend.broadcast(signed.raw);
    } catch (e) {
      // Already known to the network: fine.
      if ((await this.backend.txConfirmations(signed.txid)) !== null) return;
      throw e;
    }
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    const c = await this.backend.txConfirmations(signed.txid);
    if (c === null) return 'not_found';
    return c >= 1 ? 'confirmed' : 'pending';
  }

  /** No sweep: the deposit becomes spendable by future payouts instead. */
  async sweep(order: OrderRow): Promise<SweepResult> {
    this.db.raw
      .prepare('INSERT INTO btc_spendable (address, derivation_index, chain) VALUES (?, ?, ?) ON CONFLICT(address) DO NOTHING')
      .run(order.deposit_address, order.deposit_index, this.chain);
    return { status: 'not_needed', note: 'deposit added to the spendable set' };
  }
}

/** Any standard address of this coin and network (checksum included). */
export function isValidUtxoRecipient(address: string, coin: Pick<UtxoCoin, 'network'>) {
  try {
    bitcoin.address.toOutputScript(address, coin.network);
    return true;
  } catch {
    return false;
  }
}
