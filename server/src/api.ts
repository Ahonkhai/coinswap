import Fastify from 'fastify';
import cors from '@fastify/cors';
import { timingSafeEqual } from 'node:crypto';
import type { Config } from './config.js';
import type { Db, OrderRow } from './db.js';
import type { Engine } from './engine.js';
import type { Asset } from './assets.js';
import { fromUnits } from './amount.js';

/** Simple per-IP rate limit (in memory; one server instance). */
function limiter(perMinute: number) {
  const hits = new Map<string, number[]>();
  return (ip: string) => {
    const now = Date.now();
    const list = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
    list.push(now);
    hits.set(ip, list);
    return list.length <= perMinute;
  };
}

// What customers see. Internal details (review reasons, payout errors) stay private.
const PUBLIC_STATUS: Record<OrderRow['status'], string> = {
  awaiting_deposit: 'awaiting_deposit',
  confirming: 'confirming',
  confirmed: 'exchanging',
  paying: 'sending',
  paid: 'complete',
  review: 'on_hold',
  expired: 'expired',
  refunded: 'refunded',
};

export function buildApi(cfg: Config, db: Db, engine: Engine, assets: Asset[]) {
  const app = Fastify({ logger: { level: 'info' }, trustProxy: true, bodyLimit: 16 * 1024 });
  app.register(cors, { origin: cfg.corsOrigins, methods: ['GET', 'POST'] });

  // Admin routes need Authorization: Bearer <ADMIN_TOKEN>. Checked before any route runs.
  const admin = (auth: string | undefined) => {
    const given = Buffer.from((auth ?? '').replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(cfg.adminToken);
    return given.length === want.length && timingSafeEqual(given, want);
  };
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/admin/') && !admin(req.headers.authorization)) return reply.code(401).send({ error: 'unauthorized' });
  });


  const quoteLimit = limiter(120);
  const orderLimit = limiter(10);
  const lookupLimit = limiter(120);

  const assetInfo = (a: Asset) => ({ id: a.id, coin: a.coin, network: a.chain, symbol: a.symbol, decimals: a.decimals });
  const amt = (units: string | null, a: Asset) => (units === null ? null : fromUnits(BigInt(units), a.decimals));

  function publicOrder(o: OrderRow) {
    const from = engine.asset(o.from_asset)!;
    const to = engine.asset(o.to_asset)!;
    const p = db.getPayout(o.id);
    return {
      id: o.id,
      status: PUBLIC_STATUS[o.status],
      from: assetInfo(from),
      to: assetInfo(to),
      sendAmount: amt(o.send_amount, from),
      estimatedReceive: amt(o.quoted_receive, to),
      // XRP: "rAddr?dt=123" is split into the address and its destination tag.
      depositAddress: o.deposit_address.split('?dt=')[0],
      depositTag: o.deposit_address.split('?dt=')[1] ?? null,
      // TON: "UQ…?memo=<url-encoded>" is split into the address and its comment.
      recipient: o.recipient.split('?dt=')[0].split('?memo=')[0],
      recipientTag: o.recipient.split('?dt=')[1] ?? null,
      recipientMemo: o.recipient.includes('?memo=') ? decodeURIComponent(o.recipient.split('?memo=')[1]) : null,
      depositSeen: amt(o.deposit_seen, from),
      depositAmount: amt(o.deposit_amount, from),
      payoutAmount: amt(o.payout_amount, to),
      payoutTxid: p?.status === 'broadcast' || p?.status === 'confirmed' ? p.txid : null,
      createdAt: o.created_at,
      expiresAt: o.expires_at,
      updatedAt: o.updated_at,
    };
  }

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/config', async () => ({
    network: cfg.network,
    feePercent: cfg.feePercent,
    minSwapUsd: cfg.minSwapUsd,
    maxSwapUsd: cfg.maxSwapUsd,
    depositWindowMinutes: cfg.depositWindowMinutes,
    swapsOpen: !engine.payoutsPaused(),
    assets: assets.filter((a) => !a.gasOnly).map(assetInfo),
  }));

  app.get<{ Querystring: { from?: string; to?: string; amount?: string } }>('/api/quote', async (req, reply) => {
    if (!quoteLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    const { from = '', to = '', amount = '' } = req.query;
    try {
      const r = await engine.quote(from, to, amount);
      if (!r.ok) return reply.code(400).send({ error: r.error });
      const { q } = r;
      if (!q.ok) return { ok: false, reason: q.reason, limit: q.limitUnits !== undefined ? fromUnits(q.limitUnits, r.from.decimals) : null };
      return { ok: true, rate: q.rate, receive: fromUnits(q.receiveUnits, r.to.decimals), sendUsd: q.sendUsd, validForSeconds: 30 };
    } catch (e) {
      return reply.code(503).send({ error: 'prices_unavailable', detail: (e as Error).message });
    }
  });

  app.post<{ Body: { from?: string; to?: string; amount?: string; recipient?: string } }>('/api/orders', async (req, reply) => {
    if (!orderLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    if (engine.payoutsPaused()) return reply.code(503).send({ error: 'swaps_paused' });
    const { from, to, amount, recipient } = req.body ?? {};
    if (typeof from !== 'string' || typeof to !== 'string' || typeof amount !== 'string' || typeof recipient !== 'string' || recipient.length > 128) {
      return reply.code(400).send({ error: 'bad_request' });
    }
    try {
      const r = await engine.createOrder({ from, to, amount, recipient });
      if (!r.ok) return reply.code(400).send({ error: r.error, ...('limit' in r && r.limit ? { limit: r.limit } : {}) });
      return { order: publicOrder(r.order), token: r.token };
    } catch (e) {
      req.log.error(e);
      return reply.code(503).send({ error: 'unavailable' });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { token?: string } }>('/api/orders/:id', async (req, reply) => {
    if (!lookupLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    const o = engine.findOrder(Number(req.params.id), req.query.token ?? '');
    if (!o) return reply.code(404).send({ error: 'not_found' });
    return { order: publicOrder(o) };
  });

  // ---------- admin (Authorization: Bearer <ADMIN_TOKEN>) ----------
  app.get<{ Querystring: { status?: string } }>('/api/admin/orders', async (req) => {
    const rows = req.query.status
      ? (db.raw.prepare('SELECT * FROM orders WHERE status = ? ORDER BY id DESC LIMIT 200').all(req.query.status) as unknown as OrderRow[])
      : (db.raw.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 200').all() as unknown as OrderRow[]);
    return { orders: rows.map((o) => ({ ...publicOrder(o), internalStatus: o.status, reviewReason: o.review_reason, sweep: o.sweep_status })) };
  });

  app.get<{ Params: { id: string } }>('/api/admin/orders/:id', async (req, reply) => {
    const o = db.getOrder(Number(req.params.id));
    if (!o) return reply.code(404).send({ error: 'not_found' });
    const events = db.raw.prepare('SELECT kind, detail, at FROM events WHERE order_id = ? ORDER BY id').all(o.id);
    return { order: { ...publicOrder(o), internalStatus: o.status, reviewReason: o.review_reason, sweep: o.sweep_status, sweepTxid: o.sweep_txid }, payout: db.getPayout(o.id) ?? null, events };
  });

  /** Send a reviewed order back through the automatic payout (only if nothing was paid). */
  app.post<{ Params: { id: string } }>('/api/admin/orders/:id/retry', async (req, reply) => {
    const o = db.getOrder(Number(req.params.id));
    if (!o || o.status !== 'review' || !o.deposit_amount) return reply.code(400).send({ error: 'only reviewed orders with a confirmed deposit can be retried' });
    const p = db.getPayout(o.id);
    if (p && p.status !== 'failed') return reply.code(400).send({ error: 'a payout already exists for this order' });
    db.tx(() => {
      if (p) db.raw.prepare('DELETE FROM payouts WHERE order_id = ?').run(o.id);
      db.updateOrder(o.id, { status: 'confirmed', review_reason: null });
      db.event(o.id, 'admin_retry');
    });
    return { ok: true };
  });

  /** Record a refund or a manual payout you made yourself. */
  app.post<{ Params: { id: string }; Body: { txid?: string; outcome?: 'refunded' | 'paid' } }>('/api/admin/orders/:id/resolve', async (req, reply) => {
    const o = db.getOrder(Number(req.params.id));
    const { txid, outcome } = req.body ?? {};
    if (!o || o.status !== 'review') return reply.code(400).send({ error: 'only orders in review can be resolved' });
    if (!txid || (outcome !== 'refunded' && outcome !== 'paid')) return reply.code(400).send({ error: 'txid and outcome (refunded|paid) required' });
    db.updateOrder(o.id, { status: outcome, review_reason: null });
    db.event(o.id, `admin_${outcome}`, { txid });
    return { ok: true };
  });

  /** Emergency stop for all automatic payouts (and new orders). */
  app.post<{ Body: { paused?: boolean } }>('/api/admin/pause', async (req) => {
    db.setSetting('payouts_paused', req.body?.paused ? '1' : '0');
    db.event(null, req.body?.paused ? 'paused' : 'resumed');
    return { paused: engine.payoutsPaused() };
  });

  app.get('/api/admin/balances', async () => {
    const out: Record<string, string> = {};
    for (const a of assets) {
      try {
        out[a.id] = fromUnits(await engine.adapter(a).hotBalance(a), a.decimals);
      } catch (e) {
        out[a.id] = `error: ${(e as Error).message}`;
      }
    }
    return { balances: out };
  });

  return app;
}
