// The public edge server: the only part reachable from the internet. It holds
// NO keys and talks to no blockchain. It quotes prices, takes orders (using
// deposit addresses the signer prepared in advance), and shows order status
// as reported by the signer. If the signer stops syncing, new orders stop.
import Fastify from 'fastify';
import cors from '@fastify/cors';
import { createHash, randomBytes } from 'node:crypto';
import type { Asset, Chain } from './assets.js';
import { EVM_CHAINS } from './assets.js';
import type { Db, OrderRow, OrderStatus } from './db.js';
import type { NetworkMode } from './config.js';
import type { Prices } from './prices.js';
import { computeQuote, fmt } from './quote.js';
import { toUnits } from './amount.js';
import { isValidRecipientFor } from './chains/recipients.js';
import { isOwnAddress } from './ownAddress.js';
import { LOGGER, registerPublicRoutes, type CreateAnswer, type Exchange, type PublicConfig, type QuoteAnswer } from './api.js';
import { SYNC_PATH, checkSecret, verifySignature, type EdgeOrder, type SignerState, type SyncRequest, type SyncResponse } from './internal.js';

const hashToken = (t: string) => createHash('sha256').update(t).digest('hex');

export function loadEdgeConfig(env = process.env) {
  const network = (env.NETWORK ?? 'testnet') as NetworkMode;
  if (network !== 'mainnet' && network !== 'testnet') throw new Error('NETWORK must be mainnet or testnet');
  const num = (k: string, d: number) => (env[k] === undefined || env[k] === '' ? d : Number(env[k]));
  return {
    network,
    port: num('PORT', 8787),
    internalPort: num('INTERNAL_PORT', 8790),
    internalHost: env.INTERNAL_HOST || '0.0.0.0',
    dbPath: env.DB_PATH || './data/edge.sqlite',
    corsOrigins: (env.CORS_ORIGINS || 'http://localhost:5173').split(',').map((s) => s.trim()),
    internalSecret: checkSecret(env.INTERNAL_SECRET),
    coingeckoApiKey: env.COINGECKO_API_KEY ?? '',
    coingeckoPlan: (env.COINGECKO_API_PLAN === 'pro' ? 'pro' : 'demo') as 'demo' | 'pro',
    maxPriceDeviationPercent: num('MAX_PRICE_DEVIATION_PERCENT', 2),
    /** Stop taking orders when the signer has not synced for this long. */
    staleAfterMs: num('SIGNER_STALE_SECONDS', 120) * 1000,
    devFixedPrices: (() => {
      if (!env.DEV_FIXED_PRICES) return null;
      if (network === 'mainnet') throw new Error('DEV_FIXED_PRICES is for testing only and cannot be used on mainnet');
      return JSON.parse(env.DEV_FIXED_PRICES) as Record<string, number>;
    })(),
  };
}
export type EdgeConfig = ReturnType<typeof loadEdgeConfig>;

// ---------- strict parsing of what the signer sends ----------

const CHAINS: Chain[] = [...EVM_CHAINS, 'bitcoin', 'litecoin', 'dogecoin', 'solana', 'tron', 'xrp', 'sui', 'ton', 'cardano', 'monero'];
const STATUSES: OrderStatus[] = ['awaiting_deposit', 'confirming', 'confirmed', 'paying', 'paid', 'review', 'expired', 'refunded'];
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max && !/[\u0000-\u001f]/.test(v);
const isUnits = (v: unknown) => v === null || (typeof v === 'string' && /^\d{1,40}$/.test(v));
const isInt = (v: unknown, min = 0) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function parseAsset(a: unknown): Asset | null {
  if (!isObj(a)) return null;
  const { id, coin, symbol, chain, decimals, coingeckoId, token, coinbase, stable, gasOnly } = a;
  if (!isStr(id, 64) || !isStr(coin, 16) || !isStr(symbol, 16) || !CHAINS.includes(chain as Chain) || id !== `${coin}:${chain}`) return null;
  if (!isInt(decimals) || (decimals as number) > 30 || !isStr(coingeckoId, 80)) return null;
  if ((token !== undefined && !isStr(token, 100)) || (coinbase !== undefined && !isStr(coinbase, 20))) return null;
  return {
    id, coin, symbol, chain: chain as Chain, decimals: decimals as number, coingeckoId,
    ...(token ? { token: token as string } : {}), ...(coinbase ? { coinbase: coinbase as string } : {}),
    ...(stable === true ? { stable: true } : {}), ...(gasOnly === true ? { gasOnly: true } : {}),
  };
}

export function parseSyncRequest(v: unknown): SyncRequest | string {
  if (!isObj(v)) return 'body';
  const { network, state, pool, updates, after, minOrderId } = v;
  if (network !== 'mainnet' && network !== 'testnet') return 'network';
  if (!isInt(after)) return 'after';
  if (!isInt(minOrderId)) return 'minOrderId';
  if (!isObj(state)) return 'state';
  const { feePercent, minSwapUsd, maxSwapUsd, depositWindowMinutes, swapsOpen, assets, hot } = state;
  if (!isNum(feePercent) || (feePercent as number) > 20 || !isNum(minSwapUsd) || !isNum(maxSwapUsd) || !isInt(depositWindowMinutes, 1) || typeof swapsOpen !== 'boolean') return 'state';
  if (!Array.isArray(assets) || assets.length > 200 || !isObj(hot)) return 'state';
  const parsedAssets = assets.map(parseAsset);
  if (parsedAssets.some((a) => !a)) return 'asset';
  for (const [c, addr] of Object.entries(hot)) if (!CHAINS.includes(c as Chain) || !isStr(addr)) return 'hot';
  if (!Array.isArray(pool) || pool.length > 1000) return 'pool';
  for (const p of pool) if (!isObj(p) || !CHAINS.includes(p.chain as Chain) || !isInt(p.index) || !isStr(p.address)) return 'pool';
  if (!Array.isArray(updates) || updates.length > 1000) return 'updates';
  for (const u of updates) {
    if (!isObj(u) || !isInt(u.id, 1) || !STATUSES.includes(u.status as OrderStatus) || !isInt(u.updated_at)) return 'update';
    if (!isUnits(u.deposit_seen) || !isUnits(u.deposit_amount) || !isUnits(u.payout_amount)) return 'update';
    if (u.payout_txid !== null && !(typeof u.payout_txid === 'string' && /^[0-9A-Za-z:_\-+/=]{1,200}$/.test(u.payout_txid))) return 'update';
  }
  return {
    network, after: after as number, minOrderId: minOrderId as number, pool: pool as SyncRequest['pool'], updates: updates as SyncRequest['updates'],
    state: { feePercent, minSwapUsd, maxSwapUsd, depositWindowMinutes, swapsOpen, assets: parsedAssets as Asset[], hot } as SignerState,
  };
}

// ---------- the edge exchange ----------

export class Edge implements Exchange {
  constructor(private cfg: EdgeConfig, private db: Db, private prices: Prices) {}

  private state(): { s: SignerState; at: number } | null {
    const raw = this.db.getSetting('signer_state');
    return raw ? { s: JSON.parse(raw) as SignerState, at: Number(this.db.getSetting('signer_state_at') ?? 0) } : null;
  }
  /** Open for business only while the signer is syncing. */
  private live() {
    const st = this.state();
    return st && st.s.swapsOpen && Date.now() - st.at < this.cfg.staleAfterMs ? st.s : null;
  }
  private enabled(id: string) {
    return this.live()?.assets.find((a) => a.id === id && !a.gasOnly);
  }

  config(): PublicConfig {
    const st = this.state()?.s;
    return {
      network: this.cfg.network,
      feePercent: st?.feePercent ?? 0,
      minSwapUsd: st?.minSwapUsd ?? 0,
      maxSwapUsd: st?.maxSwapUsd ?? 0,
      depositWindowMinutes: st?.depositWindowMinutes ?? 0,
      swapsOpen: !!this.live(),
      assets: st?.assets ?? [],
    };
  }

  /** Any asset ever offered (old orders keep rendering after an asset is switched off). */
  asset(id: string): Asset | undefined {
    const known = JSON.parse(this.db.getSetting('known_assets') ?? '{}') as Record<string, Asset>;
    return known[id];
  }

  async quote(fromId: string, toId: string, amount: string): Promise<QuoteAnswer> {
    const st = this.live();
    if (!st) return { ok: false, error: 'swaps_paused' };
    const from = this.enabled(fromId);
    const to = this.enabled(toId);
    if (!from || !to) return { ok: false, error: 'unsupported_pair' };
    if (from.id === to.id) return { ok: false, error: 'same_asset' };
    const sendUnits = toUnits(amount, from.decimals);
    const px = await this.prices.primary([from.coingeckoId, to.coingeckoId]);
    const q = computeQuote({
      from, to, sendUnits, fromUsd: px[from.coingeckoId], toUsd: px[to.coingeckoId],
      feePercent: st.feePercent, minUsd: st.minSwapUsd, maxUsd: st.maxSwapUsd,
    });
    return { ok: true, from, to, q };
  }

  async createOrder(input: { from: string; to: string; amount: string; recipient: string }): Promise<CreateAnswer> {
    const r = await this.quote(input.from, input.to, input.amount);
    if (!r.ok) return r;
    const { from, to, q } = r;
    const st = this.live()!;
    const recipient = input.recipient.trim();
    const ours = isOwnAddress(this.db, to.chain, recipient, Object.values(st.hot));
    if (ours || !isValidRecipientFor(to.chain, recipient, this.cfg.network, st.hot[to.chain] ?? '')) return { ok: false, error: 'invalid_recipient' };
    if (!q.ok) return { ok: false, error: q.reason, limit: q.limitUnits !== undefined ? fmt(q.limitUnits, from) : undefined };

    const token = randomBytes(24).toString('base64url');
    const now = Date.now();
    const order = this.db.tx(() => {
      const slot = this.db.raw.prepare('SELECT deposit_index, address FROM deposit_pool WHERE chain = ? AND order_id IS NULL ORDER BY deposit_index LIMIT 1').get(from.chain) as
        | { deposit_index: number; address: string }
        | undefined;
      if (!slot) return null;
      const res = this.db.raw
        .prepare(
          `INSERT INTO orders (token_hash, status, from_asset, to_asset, send_amount, quoted_receive, recipient,
             deposit_address, deposit_index, created_at, expires_at, updated_at)
           VALUES (?, 'awaiting_deposit', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(hashToken(token), from.id, to.id, toUnits(input.amount, from.decimals).toString(), q.receiveUnits.toString(), recipient,
          slot.address, slot.deposit_index, now, now + st.depositWindowMinutes * 60_000, now);
      const id = Number(res.lastInsertRowid);
      this.db.raw.prepare('UPDATE deposit_pool SET order_id = ? WHERE deposit_index = ?').run(id, slot.deposit_index);
      return this.db.getOrder(id)!;
    });
    // Out of prepared addresses (a burst of orders): the signer adds more within seconds.
    if (!order) return { ok: false, error: 'busy' };
    return { ok: true, order, token };
  }

  findOrder(id: number, token: string): OrderRow | undefined {
    const o = this.db.getOrder(id);
    return o && o.token_hash === hashToken(token) ? o : undefined;
  }

  payoutTxid(o: OrderRow) {
    return o.payout_txid ?? null;
  }

  /** Apply one round from the signer and hand back the orders it has not taken yet. */
  applySync(req: SyncRequest): SyncResponse {
    if (req.network !== this.cfg.network) throw Object.assign(new Error(`Signer is on ${req.network}, edge on ${this.cfg.network}`), { statusCode: 409 });
    this.db.tx(() => {
      const known = JSON.parse(this.db.getSetting('known_assets') ?? '{}') as Record<string, Asset>;
      for (const a of req.state.assets) known[a.id] = a;
      this.db.setSetting('known_assets', JSON.stringify(known));
      this.db.setSetting('signer_state', JSON.stringify(req.state));
      this.db.setSetting('signer_state_at', String(Date.now()));
      // New order ids continue after every id the signer has seen (matters if the edge was rebuilt).
      this.db.raw.prepare("UPDATE sqlite_sequence SET seq = ? WHERE name = 'orders' AND seq < ?").run(req.minOrderId, req.minOrderId);
      this.db.raw.prepare("INSERT INTO sqlite_sequence (name, seq) SELECT 'orders', ? WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'orders')").run(req.minOrderId);
      const insert = this.db.raw.prepare('INSERT INTO deposit_pool (deposit_index, chain, address, created_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING');
      const existing = this.db.raw.prepare('SELECT chain, address FROM deposit_pool WHERE deposit_index = ?');
      for (const p of req.pool) {
        insert.run(p.index, p.chain, p.address, Date.now());
        const row = existing.get(p.index) as { chain: string; address: string };
        if (row.chain !== p.chain || row.address !== p.address) throw Object.assign(new Error(`Pool index ${p.index} conflicts`), { statusCode: 409 });
      }
      const update = this.db.raw.prepare(
        'UPDATE orders SET status = ?, deposit_seen = ?, deposit_amount = ?, payout_amount = ?, payout_txid = ?, updated_at = ? WHERE id = ?',
      );
      for (const u of req.updates) update.run(u.status, u.deposit_seen, u.deposit_amount, u.payout_amount, u.payout_txid, u.updated_at, u.id);
    });
    const orders = this.db.raw
      .prepare(
        `SELECT id, token_hash, from_asset, to_asset, send_amount, quoted_receive, recipient, deposit_address, deposit_index, created_at, expires_at
         FROM orders WHERE id > ? ORDER BY id LIMIT 100`,
      )
      .all(req.after) as unknown as EdgeOrder[];
    return { orders };
  }
}

/** Public app (behind Caddy) and the private sync app (reachable only from the signer). */
export function buildEdgeApps(edge: Edge, cfg: EdgeConfig) {
  const publicApp = Fastify({ logger: LOGGER, trustProxy: true, bodyLimit: 16 * 1024 });
  publicApp.register(cors, { origin: cfg.corsOrigins, methods: ['GET', 'POST'] });
  registerPublicRoutes(publicApp, edge);

  const internalApp = Fastify({ logger: { level: 'warn' }, bodyLimit: 4 * 1024 * 1024 });
  internalApp.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => done(null, body));
  internalApp.post(SYNC_PATH, async (req, reply) => {
    const body = req.body as string;
    if (!verifySignature(cfg.internalSecret, req.headers['x-coinswap-timestamp'], req.headers['x-coinswap-signature'], body)) {
      return reply.code(401).send({ error: 'bad signature' });
    }
    let parsed: SyncRequest | string;
    try {
      parsed = parseSyncRequest(JSON.parse(body));
    } catch {
      parsed = 'json';
    }
    if (typeof parsed === 'string') return reply.code(400).send({ error: `invalid ${parsed}` });
    try {
      return edge.applySync(parsed);
    } catch (e) {
      return reply.code((e as { statusCode?: number }).statusCode ?? 500).send({ error: (e as Error).message });
    }
  });
  return { publicApp, internalApp };
}
