// Signer side of the edge link (see internal.ts). Runs once per engine round:
//   1. keep a few unused deposit addresses ready per chain for the edge,
//   2. push state, new addresses and order updates; receive new edge orders,
//   3. check every new order against what the signer itself prepared.
// An order the signer did not expect (a deposit address it never issued, an
// asset it does not offer, an invalid recipient…) means the edge is broken or
// compromised: payouts and new orders are paused at once and you are alerted.
import type { Asset, Chain } from './assets.js';
import type { Config } from './config.js';
import type { Db, OrderRow, PayoutRow } from './db.js';
import type { Engine } from './engine.js';
import type { Alerts } from './alerts.js';
import { fmt } from './quote.js';
import { isOwnAddress } from './ownAddress.js';
import { SYNC_PATH, checkSecret, signHeaders, type EdgeOrder, type OrderUpdate, type PoolEntry, type SignerState, type SyncRequest, type SyncResponse } from './internal.js';

export interface SignerSyncOptions {
  cfg: Config;
  db: Db;
  engine: Engine;
  assets: Asset[];
  alerts: Alerts;
  edgeUrl: string;
  secret: string;
  /** Unused deposit addresses to keep ready per chain. */
  poolSize?: number;
  fetchFn?: typeof fetch;
}

type Changed = OrderRow & { p_status: PayoutRow['status'] | null; p_txid: string | null; changed: number };

export class SignerSync {
  private db: Db;
  private poolSize: number;
  private fetchFn: typeof fetch;

  constructor(private o: SignerSyncOptions) {
    checkSecret(o.secret);
    this.db = o.db;
    this.poolSize = o.poolSize ?? 10;
    this.fetchFn = o.fetchFn ?? fetch;
  }

  private offered() {
    return this.o.assets.filter((a) => !a.gasOnly);
  }

  /** Keep `poolSize` unused deposit addresses per chain (each checked unused on chain). */
  async refillPool() {
    const byChain = new Map<Chain, Asset>();
    for (const a of this.offered()) if (!byChain.has(a.chain)) byChain.set(a.chain, a);
    for (const [chain, asset] of byChain) {
      const { n } = this.db.raw.prepare('SELECT COUNT(*) AS n FROM deposit_pool WHERE chain = ? AND order_id IS NULL').get(chain) as { n: number };
      for (let i = n; i < this.poolSize; i++) {
        try {
          await this.o.engine.prepareDepositAddress(asset);
        } catch (e) {
          console.error(`pool ${chain}:`, (e as Error).message);
          break;
        }
      }
    }
  }

  state(): SignerState {
    const { cfg, engine } = this.o;
    const hot: Partial<Record<Chain, string>> = {};
    for (const a of this.o.assets) if (!hot[a.chain]) hot[a.chain] = engine.adapter(a).hotAddress();
    return {
      feePercent: cfg.feePercent,
      minSwapUsd: cfg.minSwapUsd,
      maxSwapUsd: cfg.maxSwapUsd,
      depositWindowMinutes: cfg.depositWindowMinutes,
      swapsOpen: !engine.payoutsPaused(),
      assets: this.o.assets,
      hot,
    };
  }

  private changedOrders(): Changed[] {
    const since = Number(this.db.getSetting('edge_update_cursor') ?? 0);
    return this.db.raw
      .prepare(
        `SELECT o.*, p.status AS p_status, p.txid AS p_txid, MAX(o.updated_at, COALESCE(p.updated_at, 0)) AS changed
         FROM orders o LEFT JOIN payouts p ON p.order_id = o.id
         WHERE MAX(o.updated_at, COALESCE(p.updated_at, 0)) >= ? ORDER BY changed LIMIT 500`,
      )
      .all(since) as unknown as Changed[];
  }

  /** Sync with the edge; if it handed out addresses, top up and send the new ones right away. */
  async run() {
    if ((await this.round()) > 0) await this.round();
  }

  /** One exchange with the edge. Returns how many new orders it brought. */
  private async round(): Promise<number> {
    await this.refillPool();
    // Every unused address, every round: a rebuilt edge gets them back at once.
    const pool = this.db.raw.prepare('SELECT deposit_index AS "index", chain, address FROM deposit_pool WHERE order_id IS NULL ORDER BY deposit_index LIMIT 1000').all() as unknown as PoolEntry[];
    const changed = this.changedOrders();
    const updates: OrderUpdate[] = changed.map((r) => ({
      id: r.id,
      status: r.status,
      deposit_seen: r.deposit_seen,
      deposit_amount: r.deposit_amount,
      payout_amount: r.payout_amount,
      payout_txid: r.p_status === 'broadcast' || r.p_status === 'confirmed' ? r.p_txid : null,
      updated_at: r.updated_at,
    }));
    const { maxId } = this.db.raw.prepare('SELECT COALESCE(MAX(id), 0) AS maxId FROM orders').get() as { maxId: number };
    const request: SyncRequest = {
      network: this.o.cfg.network, state: this.state(), pool, updates,
      after: Number(this.db.getSetting('edge_order_cursor') ?? 0), minOrderId: Math.max(maxId, Number(this.db.getSetting('edge_order_cursor') ?? 0)),
    };
    const body = JSON.stringify(request);
    const res = await this.fetchFn(`${this.o.edgeUrl.replace(/\/+$/, '')}${SYNC_PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signHeaders(this.o.secret, body) },
      body,
      signal: AbortSignal.timeout(20_000),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`edge sync: HTTP ${res.status} ${text.slice(0, 200)}`);
    // The edge is not trusted: bound what it can make the signer process.
    if (text.length > 5_000_000) throw new Error('edge sync: reply too large');
    const reply = JSON.parse(text) as SyncResponse;

    if (changed.length) this.db.setSetting('edge_update_cursor', String(changed.at(-1)!.changed));
    if (!Array.isArray(reply?.orders)) throw new Error('edge sync: bad reply');
    const orders = reply.orders.slice(0, 100);
    for (const order of orders) await this.importOrder(order);
    return orders.length;
  }

  /** Take one order created on the edge, after checking it against our own records. */
  private async importOrder(e: EdgeOrder) {
    const cursor = Number(this.db.getSetting('edge_order_cursor') ?? 0);
    if (!Number.isSafeInteger(e?.id) || e.id <= cursor) return;
    const problem = this.check(e);
    if (problem) {
      await this.tamper(e, problem);
    } else {
      const now = Date.now();
      // Our own clock and deposit window, whatever the edge says.
      const created = e.created_at >= now - 15 * 60_000 && e.created_at <= now + 60_000 ? e.created_at : now;
      this.db.tx(() => {
        this.db.raw
          .prepare(
            `INSERT INTO orders (id, token_hash, status, from_asset, to_asset, send_amount, quoted_receive, recipient,
               deposit_address, deposit_index, created_at, expires_at, updated_at)
             VALUES (?, ?, 'awaiting_deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(e.id, e.token_hash, e.from_asset, e.to_asset, e.send_amount, e.quoted_receive, e.recipient, e.deposit_address, e.deposit_index,
            created, created + this.o.cfg.depositWindowMinutes * 60_000, now);
        this.db.raw.prepare('UPDATE deposit_pool SET order_id = ? WHERE deposit_index = ?').run(e.id, e.deposit_index);
        const from = this.o.engine.asset(e.from_asset)!;
        this.db.event(e.id, 'created', { from: e.from_asset, to: e.to_asset, send: fmt(BigInt(e.send_amount), from), via: 'edge' });
      });
    }
    this.db.setSetting('edge_order_cursor', String(e.id));
  }

  /** Why an edge order must not be accepted, or null if it is fine. */
  private check(e: EdgeOrder): string | null {
    const str = (v: unknown, max: number) => typeof v === 'string' && v.length > 0 && v.length <= max;
    if (!str(e.token_hash, 64) || !/^[0-9a-f]{64}$/.test(e.token_hash)) return 'bad token hash';
    if (!str(e.send_amount, 40) || !/^\d+$/.test(e.send_amount) || BigInt(e.send_amount) <= 0n) return 'bad amount';
    if (!str(e.quoted_receive, 40) || !/^\d+$/.test(e.quoted_receive)) return 'bad quoted amount';
    const from = this.o.engine.asset(e.from_asset);
    const to = this.o.engine.asset(e.to_asset);
    if (!from || !to || from.gasOnly || to.gasOnly || from.id === to.id) return `asset pair not offered (${e.from_asset} → ${e.to_asset})`;
    if (this.db.getOrder(e.id)) return 'order id already exists';
    const slot = this.db.raw.prepare('SELECT chain, address, order_id FROM deposit_pool WHERE deposit_index = ?').get(e.deposit_index) as
      | { chain: string; address: string; order_id: number | null }
      | undefined;
    if (!slot || slot.chain !== from.chain || slot.address !== e.deposit_address) return `deposit address was not issued by the signer (${e.deposit_address})`;
    if (slot.order_id !== null) return 'deposit address already used by another order';
    if (!str(e.recipient, 128) || !this.o.engine.adapter(to).isValidRecipient(e.recipient, to)) return 'invalid recipient';
    const hot = this.o.assets.map((a) => this.o.engine.adapter(a).hotAddress());
    if (isOwnAddress(this.db, to.chain, e.recipient, hot)) return 'recipient is one of our own addresses';
    return null;
  }

  private async tamper(e: EdgeOrder, problem: string) {
    this.db.setSetting('payouts_paused', '1');
    this.db.event(null, 'edge_tamper', { order: e?.id, problem });
    await this.o.alerts.send(
      `SECURITY: the public server sent order #${e?.id} that the signer did not expect (${problem}). Payouts and new orders are PAUSED. Check the edge server before resuming.`,
      'tamper', // one alert per 10 minutes, however many bad orders arrive (each is still recorded)
      600_000,
    );
  }
}
