import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import { timingSafeEqual } from 'node:crypto';
import type { Config } from './config.js';
import type { Db, OrderRow } from './db.js';
import type { Engine } from './engine.js';
import type { Asset } from './assets.js';
import type { QuoteResult } from './quote.js';
import { fromUnits } from './amount.js';
import { assetInfo, publicOrder } from './publicOrder.js';

/**
 * Request logging without query strings: order and chat links carry their private
 * token in the query (?token=…), and logs must never hold anything that opens them.
 */
export const LOGGER = {
  level: 'info',
  serializers: {
    req: (req: { method: string; url: string; ip?: string }) => ({ method: req.method, url: req.url.split('?')[0], remoteAddress: req.ip }),
  },
};

/** Simple per-IP rate limit (in memory; one server instance). */
function limiter(perMinute: number) {
  const hits = new Map<string, number[]>();
  return (ip: string) => {
    const now = Date.now();
    const list = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
    list.push(now);
    hits.set(ip, list);
    if (hits.size > 50_000) hits.clear();
    return list.length <= perMinute;
  };
}

export interface PublicConfig {
  network: string;
  feePercent: number;
  minSwapUsd: number;
  maxSwapUsd: number;
  depositWindowMinutes: number;
  swapsOpen: boolean;
  assets: Asset[];
}

export type QuoteAnswer = { ok: false; error: string } | { ok: true; from: Asset; to: Asset; q: QuoteResult };
export type CreateAnswer = { ok: false; error: string; limit?: string } | { ok: true; order: OrderRow; token: string };

/**
 * What the public routes need. Implemented by the all-in-one engine (below)
 * and by the keyless edge server (edge.ts).
 */
export interface Exchange {
  config(): PublicConfig;
  asset(id: string): Asset | undefined;
  quote(from: string, to: string, amount: string): Promise<QuoteAnswer>;
  createOrder(input: { from: string; to: string; amount: string; recipient: string }): Promise<CreateAnswer>;
  findOrder(id: number, token: string): OrderRow | undefined;
  payoutTxid(o: OrderRow): string | null;
}

export function engineExchange(cfg: Config, db: Db, engine: Engine, assets: Asset[]): Exchange {
  return {
    config: () => ({
      network: cfg.network, feePercent: cfg.feePercent, minSwapUsd: cfg.minSwapUsd, maxSwapUsd: cfg.maxSwapUsd,
      depositWindowMinutes: cfg.depositWindowMinutes, swapsOpen: !engine.payoutsPaused(), assets,
    }),
    asset: (id) => engine.asset(id),
    quote: (from, to, amount) => engine.quote(from, to, amount),
    createOrder: (input) => engine.createOrder(input),
    findOrder: (id, token) => engine.findOrder(id, token),
    payoutTxid: (o) => {
      const p = db.getPayout(o.id);
      return p?.status === 'broadcast' || p?.status === 'confirmed' ? p.txid : null;
    },
  };
}

const view = (ex: Exchange, o: OrderRow) => publicOrder(o, ex.asset(o.from_asset)!, ex.asset(o.to_asset)!, ex.payoutTxid(o));

/** The routes the website uses. */
export function registerPublicRoutes(app: FastifyInstance, ex: Exchange) {
  const quoteLimit = limiter(120);
  const orderLimit = limiter(10);
  const lookupLimit = limiter(120);

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/config', async () => {
    const c = ex.config();
    return { ...c, assets: c.assets.filter((a) => !a.gasOnly).map(assetInfo) };
  });

  app.get<{ Querystring: { from?: string; to?: string; amount?: string } }>('/api/quote', async (req, reply) => {
    if (!quoteLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    const { from = '', to = '', amount = '' } = req.query;
    try {
      const r = await ex.quote(from, to, amount);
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
    if (!ex.config().swapsOpen) return reply.code(503).send({ error: 'swaps_paused' });
    const { from, to, amount, recipient } = req.body ?? {};
    if (typeof from !== 'string' || typeof to !== 'string' || typeof amount !== 'string' || typeof recipient !== 'string' || recipient.length > 128) {
      return reply.code(400).send({ error: 'bad_request' });
    }
    try {
      const r = await ex.createOrder({ from, to, amount, recipient });
      if (!r.ok) return reply.code(r.error === 'busy' ? 503 : 400).send({ error: r.error, ...(r.limit ? { limit: r.limit } : {}) });
      return { order: view(ex, r.order), token: r.token };
    } catch (e) {
      req.log.error(e);
      return reply.code(503).send({ error: 'unavailable' });
    }
  });

  app.get<{ Params: { id: string }; Querystring: { token?: string } }>('/api/orders/:id', async (req, reply) => {
    if (!lookupLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    const o = ex.findOrder(Number(req.params.id), req.query.token ?? '');
    if (!o) return reply.code(404).send({ error: 'not_found' });
    return { order: view(ex, o) };
  });
}

/** Operator routes (Authorization: Bearer <ADMIN_TOKEN>). */
export function registerAdminRoutes(app: FastifyInstance, adminToken: string, db: Db, engine: Engine, assets: Asset[], ex: Exchange) {
  const admin = (auth: string | undefined) => {
    const given = Buffer.from((auth ?? '').replace(/^Bearer\s+/i, ''));
    const want = Buffer.from(adminToken);
    return given.length === want.length && timingSafeEqual(given, want);
  };
  app.addHook('onRequest', async (req, reply) => {
    if (req.url.startsWith('/api/admin/') && !admin(req.headers.authorization)) return reply.code(401).send({ error: 'unauthorized' });
  });

  const internal = (o: OrderRow) => ({ ...view(ex, o), internalStatus: o.status, reviewReason: o.review_reason, sweep: o.sweep_status });

  app.get<{ Querystring: { status?: string } }>('/api/admin/orders', async (req) => {
    const rows = req.query.status
      ? (db.raw.prepare('SELECT * FROM orders WHERE status = ? ORDER BY id DESC LIMIT 200').all(req.query.status) as unknown as OrderRow[])
      : (db.raw.prepare('SELECT * FROM orders ORDER BY id DESC LIMIT 200').all() as unknown as OrderRow[]);
    return { orders: rows.map(internal) };
  });

  app.get<{ Params: { id: string } }>('/api/admin/orders/:id', async (req, reply) => {
    const o = db.getOrder(Number(req.params.id));
    if (!o) return reply.code(404).send({ error: 'not_found' });
    const events = db.raw.prepare('SELECT kind, detail, at FROM events WHERE order_id = ? ORDER BY id').all(o.id);
    return { order: { ...internal(o), sweepTxid: o.sweep_txid }, payout: db.getPayout(o.id) ?? null, events };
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

  /** Recent operator-relevant events (tamper alerts, pauses, skipped addresses). */
  app.get('/api/admin/events', async () => ({
    events: db.raw.prepare('SELECT order_id, kind, detail, at FROM events WHERE order_id IS NULL ORDER BY id DESC LIMIT 100').all(),
  }));
}

/** All-in-one server: public and admin routes together (local runs and the single-server setup). */
export function buildApi(cfg: Config, db: Db, engine: Engine, assets: Asset[]) {
  const app = Fastify({ logger: LOGGER, trustProxy: true, bodyLimit: 16 * 1024 });
  app.register(cors, { origin: cfg.corsOrigins, methods: ['GET', 'POST'] });
  const ex = engineExchange(cfg, db, engine, assets);
  registerAdminRoutes(app, cfg.adminToken, db, engine, assets, ex);
  registerPublicRoutes(app, ex);
  return app;
}

/** Signer: admin routes only, for 127.0.0.1 (reach them from a Session Manager shell). */
export function buildAdminApi(cfg: Config, db: Db, engine: Engine, assets: Asset[]) {
  const app = Fastify({ logger: LOGGER, bodyLimit: 16 * 1024 });
  registerAdminRoutes(app, cfg.adminToken, db, engine, assets, engineExchange(cfg, db, engine, assets));
  return app;
}
