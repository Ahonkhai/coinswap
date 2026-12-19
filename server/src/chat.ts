// Live support chat.
//
// Customers chat in a bubble on the website. Your team answers on the site
// itself, in the private Support Desk page (#/desk), signed in with the secret
// SUPPORT_AGENT_TOKEN. Optionally, a Telegram bot (SUPPORT_BOT_TOKEN +
// SUPPORT_CHAT_ID) notifies you of new messages with the chat number and a
// direct link to that conversation in the desk (SUPPORT_DESK_URL). The desk key
// is never sent to Telegram. No third-party script runs on the website.
//
// Runs on the public server (edge or all-in-one); it never touches keys. Text is
// always stored and shown as plain text, never as HTML.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';

const MAX_TEXT = 2000;
const MAX_PER_CONVERSATION_PER_HOUR = 60;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export interface ChatConfig {
  /** Secret for the Support Desk (at least 24 characters). */
  agentToken?: string;
  /** Optional Telegram notifications. */
  botToken?: string;
  chatId?: string;
  /** Address of the Support Desk page, e.g. https://coinswap.co/#/desk (used in notification links). */
  deskUrl?: string;
}

export function chatConfigFromEnv(env = process.env): ChatConfig | null {
  const cfg: ChatConfig = {
    agentToken: env.SUPPORT_AGENT_TOKEN || undefined,
    botToken: env.SUPPORT_BOT_TOKEN || undefined,
    chatId: env.SUPPORT_CHAT_ID || undefined,
    deskUrl: env.SUPPORT_DESK_URL || undefined,
  };
  if (cfg.deskUrl && !/^https:\/\/[^\s]+#\/desk$/.test(cfg.deskUrl)) throw new Error('SUPPORT_DESK_URL must look like https://coinswap.co/#/desk');
  if (cfg.agentToken && cfg.agentToken.length < 24) throw new Error('SUPPORT_AGENT_TOKEN must be at least 24 random characters');
  return cfg.agentToken || (cfg.botToken && cfg.chatId) ? cfg : null;
}

export const CHAT_MIGRATIONS = [
  `CREATE TABLE IF NOT EXISTS chat_conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES chat_conversations(id),
    sender TEXT NOT NULL,
    body TEXT NOT NULL,
    at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS chat_messages_conv ON chat_messages(conversation_id, id)`,
  // Telegram message id → conversation, so a reply in Telegram finds its chat.
  `CREATE TABLE IF NOT EXISTS chat_telegram (tg_message_id INTEGER PRIMARY KEY, conversation_id INTEGER NOT NULL)`,
  // Last message the support team has seen in each conversation (for unread counts).
  `CREATE TABLE IF NOT EXISTS chat_read (conversation_id INTEGER PRIMARY KEY, last_read_id INTEGER NOT NULL)`,
  // Ended chats: closed for both sides, by the customer or the support team.
  `CREATE TABLE IF NOT EXISTS chat_closed (conversation_id INTEGER PRIMARY KEY, closed_by TEXT NOT NULL, closed_at INTEGER NOT NULL)`,
];

export type ClosedBy = 'customer' | 'agent';
export interface Closed {
  by: ClosedBy;
  at: number;
}

type Fetch = typeof fetch;

/** Clean text: trimmed, no control characters except new lines, bounded. */
export function cleanText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
  return t && t.length <= MAX_TEXT ? t : null;
}

export interface ConversationSummary {
  id: number;
  last_at: number;
  created_at: number;
  last_body: string | null;
  last_sender: 'customer' | 'agent' | null;
  unread: number;
  closed_by: ClosedBy | null;
  closed_at: number | null;
}

const NOTIFY_EVERY_MS = 2 * 60_000; // at most one Telegram ping per chat every 2 minutes

export class SupportChat {
  private lastPing = new Map<number, number>();

  constructor(
    private db: Db,
    private cfg: ChatConfig,
    private fetchFn: Fetch = fetch,
  ) {
    for (const m of CHAT_MIGRATIONS) db.raw.exec(m);
  }

  get telegramOn() {
    return !!(this.cfg.botToken && this.cfg.chatId);
  }
  get deskOn() {
    return !!this.cfg.agentToken;
  }

  /** True if the Support Desk secret matches (constant-time). */
  isAgent(token: string | undefined): boolean {
    const want = this.cfg.agentToken;
    if (!want || typeof token !== 'string') return false;
    const a = Buffer.from(hash(want));
    const b = Buffer.from(hash(token));
    return timingSafeEqual(a, b);
  }

  private async telegram<T>(method: string, body: Record<string, unknown>, timeoutMs = 10_000): Promise<T> {
    const r = await this.fetchFn(`https://api.telegram.org/bot${this.cfg.botToken}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const j = (await r.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!j.ok) throw new Error(`Telegram ${method}: ${j.description ?? r.status}`);
    return j.result as T;
  }

  /** Start a conversation; the token is the customer's private key to it (kept in their browser). */
  start(): { id: number; token: string } {
    const token = randomBytes(24).toString('base64url');
    const now = Date.now();
    const r = this.db.raw.prepare('INSERT INTO chat_conversations (token_hash, created_at, last_at) VALUES (?, ?, ?)').run(hash(token), now, now);
    return { id: Number(r.lastInsertRowid), token };
  }

  /** True if the token opens this conversation. */
  owns(id: number, token: string): boolean {
    const row = this.db.raw.prepare('SELECT token_hash FROM chat_conversations WHERE id = ?').get(id) as { token_hash: string } | undefined;
    if (!row || typeof token !== 'string' || token.length > 100) return false;
    const a = Buffer.from(row.token_hash);
    const b = Buffer.from(hash(token));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  exists(id: number) {
    return !!this.db.raw.prepare('SELECT 1 FROM chat_conversations WHERE id = ?').get(id);
  }

  messages(id: number, after = 0) {
    return this.db.raw
      .prepare('SELECT id, sender, body, at FROM chat_messages WHERE conversation_id = ? AND id > ? ORDER BY id LIMIT 200')
      .all(id, after) as { id: number; sender: 'customer' | 'agent'; body: string; at: number }[];
  }

  /** When and by whom the chat was ended, or null while it's open. */
  closed(id: number): Closed | null {
    const r = this.db.raw.prepare('SELECT closed_by, closed_at FROM chat_closed WHERE conversation_id = ?').get(id) as
      | { closed_by: ClosedBy; closed_at: number }
      | undefined;
    return r ? { by: r.closed_by, at: r.closed_at } : null;
  }

  /** End the chat for both sides. Ending it again keeps the first close. */
  close(id: number, by: ClosedBy): Closed {
    this.db.raw.prepare('INSERT OR IGNORE INTO chat_closed (conversation_id, closed_by, closed_at) VALUES (?, ?, ?)').run(id, by, Date.now());
    if (by === 'agent') this.markRead(id);
    return this.closed(id)!;
  }

  /** A customer message: stored (the desk sees it at once), then relayed to Telegram if that's set up. */
  async customerSays(id: number, text: string, page?: string) {
    const { n } = this.db.raw
      .prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ? AND sender = 'customer' AND at > ?")
      .get(id, Date.now() - 3_600_000) as { n: number };
    if (this.closed(id)) return { ok: false as const, error: 'chat_closed' };
    if (n >= MAX_PER_CONVERSATION_PER_HOUR) return { ok: false as const, error: 'too_many_messages' };
    const now = Date.now();
    const r = this.db.raw.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'customer', ?, ?)").run(id, text, now);
    this.db.raw.prepare('UPDATE chat_conversations SET last_at = ? WHERE id = ?').run(now, id);
    if (this.telegramOn) await this.notify(id, text);
    return { ok: true as const, id: Number(r.lastInsertRowid) };
  }

  /** Ping the team on Telegram: chat number, the message, and a link that opens it in the desk. */
  private async notify(id: number, text: string) {
    const now = Date.now();
    if (now - (this.lastPing.get(id) ?? 0) < NOTIFY_EVERY_MS) return;
    this.lastPing.set(id, now);
    if (this.lastPing.size > 10_000) this.lastPing.clear();
    const first = !this.db.raw.prepare("SELECT 1 FROM chat_messages WHERE conversation_id = ? AND sender = 'agent'").get(id);
    const preview = text.length > 300 ? `${text.slice(0, 300)}…` : text;
    const link = this.cfg.deskUrl ? `\n\nOpen: ${this.cfg.deskUrl}?c=${id}` : '\n\nOpen the Support Desk on the website to answer.';
    try {
      await this.telegram('sendMessage', {
        chat_id: this.cfg.chatId,
        text: `${first ? 'New chat' : 'Chat'} #${id}\n\n${preview}${link}`,
        disable_web_page_preview: true,
      });
    } catch (e) {
      console.error('support chat notification failed:', (e as Error).message);
    }
  }

  /** An answer from the support team. */
  agentSays(id: number, text: string): number | null {
    if (this.closed(id)) return null;
    const now = Date.now();
    const r = this.db.raw.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'agent', ?, ?)").run(id, text, now);
    this.db.raw.prepare('UPDATE chat_conversations SET last_at = ? WHERE id = ?').run(now, id);
    this.markRead(id);
    return Number(r.lastInsertRowid);
  }

  markRead(id: number) {
    const { m } = this.db.raw.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM chat_messages WHERE conversation_id = ?').get(id) as { m: number };
    this.db.raw.prepare('INSERT INTO chat_read (conversation_id, last_read_id) VALUES (?, ?) ON CONFLICT(conversation_id) DO UPDATE SET last_read_id = excluded.last_read_id').run(id, m);
  }

  /** Conversations for the desk, most recent first, with unread counts. */
  conversations(limit = 100): ConversationSummary[] {
    return this.db.raw
      .prepare(
        `SELECT c.id, c.last_at, c.created_at,
           (SELECT body FROM chat_messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) AS last_body,
           (SELECT sender FROM chat_messages WHERE conversation_id = c.id ORDER BY id DESC LIMIT 1) AS last_sender,
           (SELECT COUNT(*) FROM chat_messages m WHERE m.conversation_id = c.id AND m.sender = 'customer'
              AND m.id > COALESCE((SELECT last_read_id FROM chat_read WHERE conversation_id = c.id), 0)) AS unread,
           x.closed_by, x.closed_at
         FROM chat_conversations c
         LEFT JOIN chat_closed x ON x.conversation_id = c.id
         WHERE EXISTS (SELECT 1 FROM chat_messages WHERE conversation_id = c.id)
         ORDER BY (x.closed_at IS NOT NULL), c.last_at DESC LIMIT ?`,
      )
      .all(limit) as unknown as ConversationSummary[];
  }

}

/** Per-IP rate limit (in memory). */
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

/** /api/chat (customers) and /api/desk (support team) routes. With no chat configured they answer that chat is off. */
export function registerChatRoutes(app: FastifyInstance, chat: SupportChat | null) {
  const startLimit = limiter(5);
  const sendLimit = limiter(20);
  const readLimit = limiter(60);
  const deskLimit = limiter(240);
  const badLogin = limiter(10);
  const id = (v: string) => (/^\d{1,12}$/.test(v) ? Number(v) : 0);

  app.get('/api/chat/status', async () => ({ enabled: !!chat }));

  app.post('/api/chat', async (req, reply) => {
    if (!chat) return reply.code(503).send({ error: 'chat_unavailable' });
    if (!startLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    return chat.start();
  });

  app.post<{ Params: { id: string }; Body: { token?: string; text?: string; page?: string } }>('/api/chat/:id/messages', async (req, reply) => {
    if (!chat) return reply.code(503).send({ error: 'chat_unavailable' });
    if (!sendLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    const conv = id(req.params.id);
    if (!conv || !chat.owns(conv, req.body?.token ?? '')) return reply.code(404).send({ error: 'not_found' });
    const text = cleanText(req.body?.text);
    if (!text) return reply.code(400).send({ error: 'bad_message' });
    const r = await chat.customerSays(conv, text, typeof req.body?.page === 'string' ? req.body.page : undefined);
    if (!r.ok) return reply.code(r.error === 'chat_closed' ? 409 : 429).send({ error: r.error });
    return { id: r.id };
  });

  app.get<{ Params: { id: string }; Querystring: { token?: string; after?: string } }>('/api/chat/:id/messages', async (req, reply) => {
    if (!chat) return reply.code(503).send({ error: 'chat_unavailable' });
    if (!readLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    const conv = id(req.params.id);
    if (!conv || !chat.owns(conv, req.query.token ?? '')) return reply.code(404).send({ error: 'not_found' });
    return { messages: chat.messages(conv, id(req.query.after ?? '0')), closed: chat.closed(conv) };
  });

  app.post<{ Params: { id: string }; Body: { token?: string } }>('/api/chat/:id/close', async (req, reply) => {
    if (!chat) return reply.code(503).send({ error: 'chat_unavailable' });
    if (!sendLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    const conv = id(req.params.id);
    if (!conv || !chat.owns(conv, req.body?.token ?? '')) return reply.code(404).send({ error: 'not_found' });
    return { closed: chat.close(conv, 'customer') };
  });

  // ---------- Support Desk (Authorization: Bearer <SUPPORT_AGENT_TOKEN>) ----------
  const agent = (auth: string | undefined) => chat?.isAgent((auth ?? '').replace(/^Bearer\s+/i, '')) ?? false;
  app.addHook('onRequest', async (req, reply) => {
    if (!req.url.startsWith('/api/desk/')) return;
    if (!chat?.deskOn) return reply.code(503).send({ error: 'desk_unavailable' });
    if (!deskLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    if (!agent(req.headers.authorization)) {
      // Slow down guessing: after 10 wrong keys a minute from one address, refuse everything for a while.
      if (!badLogin(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
      return reply.code(401).send({ error: 'unauthorized' });
    }
  });

  app.get('/api/desk/conversations', async () => ({ conversations: chat!.conversations() }));

  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/desk/conversations/:id/messages', async (req, reply) => {
    const conv = id(req.params.id);
    if (!conv || !chat!.exists(conv)) return reply.code(404).send({ error: 'not_found' });
    chat!.markRead(conv);
    return { messages: chat!.messages(conv, id(req.query.after ?? '0')), closed: chat!.closed(conv) };
  });

  app.post<{ Params: { id: string }; Body: { text?: string } }>('/api/desk/conversations/:id/messages', async (req, reply) => {
    const conv = id(req.params.id);
    if (!conv || !chat!.exists(conv)) return reply.code(404).send({ error: 'not_found' });
    const text = cleanText(req.body?.text);
    if (!text) return reply.code(400).send({ error: 'bad_message' });
    const sent = chat!.agentSays(conv, text);
    if (sent === null) return reply.code(409).send({ error: 'chat_closed' });
    return { id: sent };
  });

  app.post<{ Params: { id: string } }>('/api/desk/conversations/:id/close', async (req, reply) => {
    const conv = id(req.params.id);
    if (!conv || !chat!.exists(conv)) return reply.code(404).send({ error: 'not_found' });
    return { closed: chat!.close(conv, 'agent') };
  });
}
