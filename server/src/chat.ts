// Live support chat, answered from Telegram.
//
// Customers chat in a bubble on the website. Each message is relayed by a
// support bot to your Telegram (SUPPORT_CHAT_ID). You answer by REPLYING to the
// bot's message in Telegram (or with "/r <chat number> <text>"), and the answer
// shows up in the customer's chat. No third-party script runs on the website.
//
// Runs on the public server (edge or all-in-one); it never touches keys. Only
// messages from SUPPORT_CHAT_ID are accepted as answers. Text is always sent to
// Telegram and to the browser as plain text, never as HTML.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';

const MAX_TEXT = 2000;
const MAX_PER_CONVERSATION_PER_HOUR = 60;
const hash = (t: string) => createHash('sha256').update(t).digest('hex');

export interface ChatConfig {
  botToken: string;
  chatId: string;
}

export function chatConfigFromEnv(env = process.env): ChatConfig | null {
  const botToken = env.SUPPORT_BOT_TOKEN ?? '';
  const chatId = env.SUPPORT_CHAT_ID ?? '';
  return botToken && chatId ? { botToken, chatId } : null;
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
];

type Fetch = typeof fetch;

/** Clean customer text: trimmed, no control characters except new lines, bounded. */
export function cleanText(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const t = v.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '').trim();
  return t && t.length <= MAX_TEXT ? t : null;
}

export class SupportChat {
  private stopped = false;

  constructor(
    private db: Db,
    private cfg: ChatConfig,
    private fetchFn: Fetch = fetch,
  ) {
    for (const m of CHAT_MIGRATIONS) db.raw.exec(m);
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

  messages(id: number, after = 0) {
    return this.db.raw
      .prepare('SELECT id, sender, body, at FROM chat_messages WHERE conversation_id = ? AND id > ? ORDER BY id LIMIT 200')
      .all(id, after) as { id: number; sender: 'customer' | 'agent'; body: string; at: number }[];
  }

  /** A customer message: stored, then relayed to your Telegram. */
  async customerSays(id: number, text: string, page?: string) {
    const { n } = this.db.raw
      .prepare("SELECT COUNT(*) AS n FROM chat_messages WHERE conversation_id = ? AND sender = 'customer' AND at > ?")
      .get(id, Date.now() - 3_600_000) as { n: number };
    if (n >= MAX_PER_CONVERSATION_PER_HOUR) return { ok: false as const, error: 'too_many_messages' };
    const now = Date.now();
    const r = this.db.raw.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'customer', ?, ?)").run(id, text, now);
    this.db.raw.prepare('UPDATE chat_conversations SET last_at = ? WHERE id = ?').run(now, id);
    const where = page && /^#\/[\w/?=&.-]{0,120}$/.test(page) ? ` · page ${page.replace(/[?&]t(oken)?=[^&]*/g, '')}` : '';
    try {
      const sent = await this.telegram<{ message_id: number }>('sendMessage', {
        chat_id: this.cfg.chatId,
        text: `Chat #${id}${where}\n\n${text}\n\n(Reply to this message to answer.)`,
        disable_web_page_preview: true,
      });
      this.db.raw.prepare('INSERT OR REPLACE INTO chat_telegram (tg_message_id, conversation_id) VALUES (?, ?)').run(sent.message_id, id);
    } catch (e) {
      console.error('support chat relay failed:', (e as Error).message);
    }
    return { ok: true as const, id: Number(r.lastInsertRowid) };
  }

  /** Apply one Telegram update. Only messages from the support chat count as answers. */
  async handleUpdate(u: {
    update_id: number;
    message?: { message_id: number; chat: { id: number | string }; text?: string; reply_to_message?: { message_id: number } };
  }) {
    const m = u.message;
    if (!m || String(m.chat.id) !== String(this.cfg.chatId) || typeof m.text !== 'string') return;
    let conv: number | undefined;
    let text = m.text;
    const cmd = text.match(/^\/r(?:@\w+)?\s+#?(\d+)\s+([\s\S]+)$/);
    if (cmd) {
      conv = Number(cmd[1]);
      text = cmd[2];
    } else if (m.reply_to_message) {
      const row = this.db.raw.prepare('SELECT conversation_id FROM chat_telegram WHERE tg_message_id = ?').get(m.reply_to_message.message_id) as
        | { conversation_id: number }
        | undefined;
      conv = row?.conversation_id;
    }
    const body = cleanText(text);
    if (!conv || !body || !this.db.raw.prepare('SELECT 1 FROM chat_conversations WHERE id = ?').get(conv)) {
      if (m.text.startsWith('/') || m.reply_to_message) {
        await this.telegram('sendMessage', { chat_id: this.cfg.chatId, text: 'Not sent: reply to a chat message, or use /r <chat number> <answer>.' }).catch(() => {});
      }
      return;
    }
    this.db.raw.prepare("INSERT INTO chat_messages (conversation_id, sender, body, at) VALUES (?, 'agent', ?, ?)").run(conv, body, Date.now());
    this.db.raw.prepare('UPDATE chat_conversations SET last_at = ? WHERE id = ?').run(Date.now(), conv);
  }

  /** Long-poll Telegram for your answers. */
  async poll() {
    const offset = Number(this.db.getSetting('chat_tg_offset') ?? 0);
    const updates = await this.telegram<{ update_id: number }[]>('getUpdates', { offset, timeout: 25, allowed_updates: ['message'] }, 35_000);
    for (const u of updates) {
      try {
        await this.handleUpdate(u as never);
      } catch (e) {
        console.error('support chat update failed:', (e as Error).message);
      }
      this.db.setSetting('chat_tg_offset', String(u.update_id + 1));
    }
  }

  runPoller() {
    void (async () => {
      while (!this.stopped) {
        try {
          await this.poll();
        } catch (e) {
          console.error('support chat poll:', (e as Error).message);
          await new Promise((r) => setTimeout(r, 10_000));
        }
      }
    })();
  }

  stop() {
    this.stopped = true;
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

/** /api/chat routes. With no chat configured they answer that chat is off. */
export function registerChatRoutes(app: FastifyInstance, chat: SupportChat | null) {
  const startLimit = limiter(5);
  const sendLimit = limiter(20);
  const readLimit = limiter(60);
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
    if (!r.ok) return reply.code(429).send({ error: r.error });
    return { id: r.id };
  });

  app.get<{ Params: { id: string }; Querystring: { token?: string; after?: string } }>('/api/chat/:id/messages', async (req, reply) => {
    if (!chat) return reply.code(503).send({ error: 'chat_unavailable' });
    if (!readLimit(req.ip)) return reply.code(429).send({ error: 'rate_limited' });
    const conv = id(req.params.id);
    if (!conv || !chat.owns(conv, req.query.token ?? '')) return reply.code(404).send({ error: 'not_found' });
    return { messages: chat.messages(conv, id(req.query.after ?? '0')) };
  });
}
