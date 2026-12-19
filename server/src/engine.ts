import { createHash, randomBytes } from 'node:crypto';
import type { Asset, Chain } from './assets.js';
import { nativeAssetOf } from './assets.js';
import type { Config } from './config.js';
import type { Db, OrderRow } from './db.js';
import type { Prices } from './prices.js';
import type { Alerts } from './alerts.js';
import type { ChainAdapter } from './chains/types.js';
import { computeQuote, fmt } from './quote.js';
import { toUnits, usdToUnits } from './amount.js';
import { isOwnAddress } from './ownAddress.js';

export const LATE_DEPOSIT_WATCH_MS = 7 * 86_400_000;
const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export class Engine {
  constructor(
    private cfg: Config,
    private db: Db,
    private assets: Asset[],
    private adapters: Partial<Record<Chain, ChainAdapter>>,
    private prices: Prices,
    private alerts: Alerts,
  ) {}

  asset(id: string) {
    return this.assets.find((a) => a.id === id);
  }
  adapter(asset: Asset): ChainAdapter {
    const a = this.adapters[asset.chain];
    if (!a) throw new Error(`No adapter for ${asset.chain}`);
    return a;
  }

  payoutsPaused() {
    return this.cfg.payoutsPaused || this.db.getSetting('payouts_paused') === '1';
  }

  /** Estimated payout network fee converted into units of the receive asset. */
  private async networkFeeIn(to: Asset, recipient: string, amount: bigint, toUsd: number): Promise<bigint> {
    const native = nativeAssetOf(this.assets, to.chain);
    const feeNative = await this.adapter(to).estimatePayoutFee(to, recipient, amount);
    if (!to.token) return feeNative;
    const { [native.coingeckoId]: nativeUsd } = await this.prices.primary([native.coingeckoId]);
    const feeUsd = (Number(feeNative) / 10 ** native.decimals) * nativeUsd;
    return usdToUnits(feeUsd, to.decimals, toUsd) + 1n;
  }

  // ---------- quotes & orders (called by the API) ----------

  async quote(fromId: string, toId: string, amount: string) {
    const from = this.asset(fromId);
    const to = this.asset(toId);
    if (!from || !to || from.gasOnly || to.gasOnly) return { ok: false as const, error: 'unsupported_pair' };
    if (from.id === to.id) return { ok: false as const, error: 'same_asset' };
    const sendUnits = toUnits(amount, from.decimals);
    const px = await this.prices.primary([from.coingeckoId, to.coingeckoId]);
    const q = computeQuote({
      from, to, sendUnits, fromUsd: px[from.coingeckoId], toUsd: px[to.coingeckoId],
      feePercent: this.cfg.feePercent, minUsd: this.cfg.minSwapUsd, maxUsd: this.cfg.maxSwapUsd,
    });
    return { ok: true as const, from, to, sendUnits, q, prices: px };
  }

  async createOrder(input: { from: string; to: string; amount: string; recipient: string }) {
    const r = await this.quote(input.from, input.to, input.amount);
    if (!r.ok) return r;
    const { from, to, sendUnits, q } = r;
    const recipient = input.recipient.trim();
    if (!this.adapter(to).isValidRecipient(recipient, to)) return { ok: false as const, error: 'invalid_recipient' };
    const hot = this.assets.map((a) => this.adapter(a).hotAddress());
    if (isOwnAddress(this.db, to.chain, recipient, hot)) return { ok: false as const, error: 'invalid_recipient' };
    if (!q.ok) return { ok: false as const, error: q.reason, limit: q.limitUnits !== undefined ? fmt(q.limitUnits, from) : undefined };

    const token = randomBytes(24).toString('base64url');
    const now = Date.now();
    const { index: next, address: depositAddress } = await this.freshDepositAddress(from);
    try {
      const order = this.db.tx(() => {
        const res = this.db.raw
          .prepare(
            `INSERT INTO orders (token_hash, status, from_asset, to_asset, send_amount, quoted_receive, recipient,
               deposit_address, deposit_index, created_at, expires_at, updated_at)
             VALUES (?, 'awaiting_deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(hashToken(token), from.id, to.id, sendUnits.toString(), q.receiveUnits.toString(), recipient, depositAddress, next,
            now, now + this.cfg.depositWindowMinutes * 60_000, now);
        const id = Number(res.lastInsertRowid);
        this.db.event(id, 'created', { from: from.id, to: to.id, send: fmt(sendUnits, from) });
        return this.db.getOrder(id)!;
      });
      return { ok: true as const, order, token };
    } finally {
      this.reservedIndexes.delete(next);
    }
  }

  private reservedIndexes = new Set<number>();

  /**
   * Next deposit index whose address has never been used on chain. Indexes
   * found to be used (e.g. after a database restore) are skipped and the
   * floor is remembered so they are not checked again.
   */
  private async freshDepositAddress(from: Asset): Promise<{ index: number; address: string }> {
    const adapter = this.adapter(from);
    // Indexes are shared by all chains, and also taken by addresses prepared for the edge (split mode).
    const maxUsed = (
      this.db.raw.prepare('SELECT MAX((SELECT COALESCE(MAX(deposit_index), 0) FROM orders), (SELECT COALESCE(MAX(deposit_index), 0) FROM deposit_pool)) AS n').get() as { n: number }
    ).n;
    let i = Math.max(maxUsed, Number(this.db.getSetting('deposit_index_floor') ?? 0)) + 1;
    for (let tries = 0; tries < 50; tries++, i++) {
      if (this.reservedIndexes.has(i)) continue;
      // Reserved until the order is saved (createOrder releases it), so
      // simultaneous requests can never be given the same address.
      this.reservedIndexes.add(i);
      const address = adapter.depositAddress(i);
      let fresh = false;
      try {
        fresh = await adapter.isFresh(address, this.assets);
      } catch (e) {
        this.reservedIndexes.delete(i);
        throw e;
      }
      if (fresh) return { index: i, address };
      this.reservedIndexes.delete(i);
      this.db.setSetting('deposit_index_floor', String(Math.max(i, Number(this.db.getSetting('deposit_index_floor') ?? 0))));
      this.db.event(null, 'deposit_address_skipped', { index: i, chain: from.chain });
    }
    throw new Error('Could not find an unused deposit address');
  }

  /** Split mode: prepare an unused deposit address for the edge to hand out later. */
  async prepareDepositAddress(asset: Asset): Promise<{ index: number; address: string }> {
    const r = await this.freshDepositAddress(asset);
    try {
      this.db.raw.prepare('INSERT INTO deposit_pool (deposit_index, chain, address, created_at) VALUES (?, ?, ?, ?)').run(r.index, asset.chain, r.address, Date.now());
    } finally {
      this.reservedIndexes.delete(r.index);
    }
    return r;
  }

  /** Customer-facing order lookup; requires the private token from the order link. */
  findOrder(id: number, token: string): OrderRow | undefined {
    const o = this.db.getOrder(id);
    if (!o || o.token_hash !== hashToken(token)) return undefined;
    return o;
  }

  // ---------- background work ----------

  /** Look for deposits on open orders, and late deposits on expired ones. */
  async watchDeposits() {
    const now = Date.now();
    for (const o of this.db.ordersWithStatus('awaiting_deposit', 'confirming', 'expired')) {
      if (o.status === 'expired' && now - o.expires_at > LATE_DEPOSIT_WATCH_MS) continue;
      const from = this.asset(o.from_asset);
      if (!from) continue;
      try {
        const d = await this.adapter(from).checkDeposit(from, o.deposit_address);
        if (d.confirmed > 0n) {
          const late = o.status === 'expired';
          this.db.updateOrder(o.id, {
            deposit_amount: d.confirmed.toString(),
            deposit_seen: d.seen.toString(),
            deposit_confirmed_at: now,
            status: late ? 'review' : 'confirmed',
            review_reason: late ? 'Deposit arrived after the order expired' : null,
            sweep_status: 'pending',
          });
          this.db.event(o.id, 'deposit_confirmed', { amount: fmt(d.confirmed, from) });
          if (late) await this.alerts.send(`Order #${o.id}: late deposit of ${fmt(d.confirmed, from)} ${from.symbol} needs review.`);
        } else if (d.seen > 0n && o.status === 'awaiting_deposit') {
          this.db.updateOrder(o.id, { status: 'confirming', deposit_seen: d.seen.toString() });
          this.db.event(o.id, 'deposit_seen', { amount: fmt(d.seen, from) });
        } else if (o.status === 'awaiting_deposit' && now > o.expires_at) {
          this.db.updateOrder(o.id, { status: 'expired' });
          this.db.event(o.id, 'expired');
        }
      } catch (e) {
        console.error(`watch #${o.id}:`, (e as Error).message);
      }
    }
  }

  private async review(o: OrderRow, reason: string) {
    this.db.updateOrder(o.id, { status: 'review', review_reason: reason });
    this.db.event(o.id, 'review', { reason });
    await this.alerts.send(`Order #${o.id} needs review: ${reason}`);
  }

  /** Decide and start payouts for confirmed orders, one at a time. */
  async startPayouts() {
    if (this.payoutsPaused()) return;
    for (const o of this.db.ordersWithStatus('confirmed')) {
      const from = this.asset(o.from_asset);
      const to = this.asset(o.to_asset);
      if (!from || !to || !o.deposit_amount) {
        await this.review(o, 'Unknown asset or missing deposit amount');
        continue;
      }
      try {
        await this.planPayout(o, from, to);
      } catch (e) {
        // A chain can ask to retry shortly (e.g. a TON wallet still processing its previous
        // payout): the payout stays queued and the tracker sends it on a later round.
        if ((e as { retryLater?: boolean }).retryLater && this.db.getPayout(o.id)?.status === 'preparing') continue;
        await this.review(o, `Payout could not be prepared: ${(e as Error).message}`);
      }
    }
  }

  private async planPayout(o: OrderRow, from: Asset, to: Asset) {
    const deposit = BigInt(o.deposit_amount!);
    const [pf, pt] = await Promise.all([this.prices.checked(from), this.prices.checked(to)]);
    if (pf.crossCheck === 'mismatch' || pt.crossCheck === 'mismatch') {
      return this.review(o, `Price sources disagree (${from.symbol} ${pf.deviationPercent?.toFixed(2) ?? '?'}%, ${to.symbol} ${pt.deviationPercent?.toFixed(2) ?? '?'}%)`);
    }

    const pre = computeQuote({ from, to, sendUnits: deposit, fromUsd: pf.usd, toUsd: pt.usd, feePercent: this.cfg.feePercent, minUsd: this.cfg.minSwapUsd, maxUsd: this.cfg.maxSwapUsd });
    if (!pre.ok) return this.review(o, `Deposit outside limits (${pre.reason}, $${pre.sendUsd.toFixed(2)})`);
    const networkFeeUnits = await this.networkFeeIn(to, o.recipient, pre.receiveUnits, pt.usd);
    const q = computeQuote({ from, to, sendUnits: deposit, fromUsd: pf.usd, toUsd: pt.usd, feePercent: this.cfg.feePercent, minUsd: this.cfg.minSwapUsd, maxUsd: this.cfg.maxSwapUsd, networkFeeUnits });
    if (!q.ok) return this.review(o, `Payout not possible (${q.reason})`);

    const usd = q.sendUsd;
    if ((pf.crossCheck === 'unavailable' || pt.crossCheck === 'unavailable') && usd > this.cfg.autoPayoutWithoutCrossCheckUsd) {
      return this.review(o, `Second price source unavailable for a $${usd.toFixed(2)} payout`);
    }
    if (usd > this.cfg.maxPayoutUsd) return this.review(o, `Payout $${usd.toFixed(2)} is above the per-order automatic limit`);
    if (this.db.paidUsdLast24h() + usd > this.cfg.dailyPayoutUsd) return this.review(o, 'Daily automatic payout limit reached');

    const adapter = this.adapter(to);
    const native = nativeAssetOf(this.assets, to.chain);
    const [bal, nativeBal, feeNative] = await Promise.all([
      adapter.hotBalance(to),
      to.token ? adapter.hotBalance(native) : Promise.resolve(0n),
      adapter.estimatePayoutFee(to, o.recipient, q.receiveUnits),
    ]);
    const needed = q.receiveUnits + (to.token ? 0n : feeNative);
    if (bal < needed || (to.token && nativeBal < feeNative)) {
      await this.alerts.send(`Hot wallet is short of ${to.symbol} on ${to.chain} (order #${o.id}).`, `short:${to.id}`, 3_600_000);
      return this.review(o, `Not enough ${to.symbol} on ${to.chain} in the hot wallet`);
    }

    const blocker = await adapter.checkPayout?.(to, o.recipient, q.receiveUnits);
    if (blocker) return this.review(o, blocker);

    // Reserve the payout row first: the primary key makes a second payout for this order impossible.
    this.db.tx(() => {
      this.db.raw
        .prepare(`INSERT INTO payouts (order_id, chain, asset, to_address, amount, status, usd_value, created_at, updated_at)
                  VALUES (?, ?, ?, ?, ?, 'preparing', ?, ?, ?)`)
        .run(o.id, to.chain, to.id, o.recipient, q.receiveUnits.toString(), usd, Date.now(), Date.now());
      this.db.updateOrder(o.id, { status: 'paying', payout_amount: q.receiveUnits.toString(), payout_usd: usd });
      this.db.event(o.id, 'payout_planned', { amount: fmt(q.receiveUnits, to), usd: usd.toFixed(2), fee: fmt(networkFeeUnits, to) });
    });
    await this.sendPayout(o.id);
  }

  /** Sign (if needed) and broadcast. Safe to call again after a crash. */
  private async sendPayout(orderId: number) {
    const p = this.db.getPayout(orderId)!;
    const to = this.asset(p.asset)!;
    const adapter = this.adapter(to);
    let signed = p.txid && p.raw_tx ? { txid: p.txid, raw: p.raw_tx } : null;
    if (!signed) {
      signed = await adapter.signPayout(to, p.to_address, BigInt(p.amount));
      // Stored BEFORE broadcasting, so a crash can never lead to paying twice.
      this.db.updatePayout(orderId, { status: 'signed', txid: signed.txid, raw_tx: signed.raw });
    }
    await adapter.broadcast(signed);
    this.db.updatePayout(orderId, { status: 'broadcast' });
    this.db.event(orderId, 'payout_broadcast', { txid: signed.txid });
  }

  /** Follow payouts until they confirm; resend or re-sign only when it is provably safe. */
  async trackPayouts() {
    const rows = this.db.raw.prepare(`SELECT * FROM payouts WHERE status IN ('preparing','signed','broadcast')`).all() as unknown as import('./db.js').PayoutRow[];
    for (const p of rows) {
      const to = this.asset(p.asset);
      if (!to) continue;
      const adapter = this.adapter(to);
      try {
        if (p.status === 'preparing') {
          // Crashed before signing was stored: nothing was broadcast, so signing now is safe.
          if (!this.payoutsPaused()) await this.sendPayout(p.order_id);
          continue;
        }
        const signed = { txid: p.txid!, raw: p.raw_tx! };
        const state = await adapter.payoutState(signed);
        if (state === 'confirmed') {
          this.db.tx(() => {
            this.db.updatePayout(p.order_id, { status: 'confirmed' });
            this.db.updateOrder(p.order_id, { status: 'paid' });
            this.db.event(p.order_id, 'paid', { txid: p.txid });
          });
          await this.alerts.send(`Order #${p.order_id} paid: ${fmt(BigInt(p.amount), to)} ${to.symbol} on ${to.chain} (${p.txid}).`);
        } else if (state === 'failed') {
          this.db.updatePayout(p.order_id, { status: 'failed', error: 'transaction failed on chain' });
          await this.review(this.db.getOrder(p.order_id)!, `Payout transaction failed on chain (${p.txid})`);
        } else if (state === 'expired') {
          // Solana: the old transaction can never land now. Sign a fresh one.
          this.db.updatePayout(p.order_id, { status: 'preparing', txid: null, raw_tx: null });
        } else if (state === 'not_found') {
          await adapter.broadcast(signed); // dropped from the mempool: send the same transaction again
        }
      } catch (e) {
        console.error(`payout #${p.order_id}:`, (e as Error).message);
        this.db.updatePayout(p.order_id, { error: (e as Error).message.slice(0, 500) });
      }
    }
  }

  /** Move confirmed deposits into the hot wallet so the liquidity can be reused. */
  async sweepDeposits() {
    const rows = this.db.raw
      .prepare(`SELECT * FROM orders WHERE sweep_status IN ('pending','gas_sent') AND deposit_amount IS NOT NULL ORDER BY id`)
      .all() as unknown as OrderRow[];
    for (const o of rows) {
      const from = this.asset(o.from_asset);
      if (!from) continue;
      try {
        const r = await this.adapter(from).sweep(o, from);
        if (r.status !== o.sweep_status || r.txid) {
          this.db.updateOrder(o.id, { sweep_status: r.status, ...(r.txid ? { sweep_txid: r.txid } : {}) });
          this.db.event(o.id, 'sweep', r);
        }
      } catch (e) {
        console.error(`sweep #${o.id}:`, (e as Error).message);
      }
    }
  }

  /** Warn the operator when hot-wallet liquidity runs low: one message listing every low balance. */
  async checkLiquidity() {
    const ids = [...new Set(this.assets.map((a) => a.coingeckoId))];
    const px = await this.prices.primary(ids);
    // Fee-only coins (POL, BNB, TRX) matter only where something is actually offered on that chain.
    const traded = new Set(this.assets.filter((a) => !a.gasOnly).map((a) => a.chain));
    const low: string[] = [];
    for (const a of this.assets) {
      if (a.gasOnly && !traded.has(a.chain)) continue;
      try {
        const bal = await this.adapter(a).hotBalance(a);
        const usd = (Number(bal) / 10 ** a.decimals) * px[a.coingeckoId];
        if (usd < this.cfg.lowBalanceAlertUsd) low.push(`- ${fmt(bal, a)} ${a.symbol} on ${a.chain} (≈$${usd.toFixed(0)})`);
      } catch (e) {
        console.error(`liquidity ${a.id}:`, (e as Error).message);
      }
    }
    if (low.length) {
      await this.alerts.send(`Low liquidity (under $${this.cfg.lowBalanceAlertUsd} each):\n${low.join('\n')}`, 'low-liquidity');
    }
  }
}
