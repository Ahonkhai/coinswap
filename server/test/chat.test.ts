// Live support chat: customer ↔ website ↔ server ↔ Telegram, against a fake Telegram API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { openDb } from '../src/db.js';
import { SupportChat, cleanText, registerChatRoutes } from '../src/chat.js';

const SUPPORT_CHAT = '987654321';

function fakeTelegram() {
  const sent: { method: string; body: Record<string, unknown> }[] = [];
  let nextId = 100;
  let updates: unknown[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const method = String(url).split('/').pop()!;
    const body = JSON.parse(String(init?.body ?? '{}'));
    sent.push({ method, body });
    if (method === 'sendMessage') return Response.json({ ok: true, result: { message_id: nextId++ } });
    if (method === 'getUpdates') {
      const out = updates;
      updates = [];
      return Response.json({ ok: true, result: out });
    }
    return Response.json({ ok: false, description: 'unknown' });
  }) as typeof fetch;
  return { sent, fetchFn, push: (u: unknown) => updates.push(u) };
}

function setup() {
  const db = openDb(':memory:');
  const tg = fakeTelegram();
  const chat = new SupportChat(db, { botToken: 'BOT:TOKEN', chatId: SUPPORT_CHAT }, tg.fetchFn);
  const app = Fastify();
  registerChatRoutes(app, chat);
  return { db, tg, chat, app };
}

test('customer message reaches Telegram; a reply there comes back to the customer', async () => {
  const { tg, chat, app } = setup();
  const start = (await app.inject({ method: 'POST', url: '/api/chat' })).json();
  assert.ok(start.id > 0 && start.token.length > 20);

  const say = await app.inject({ method: 'POST', url: `/api/chat/${start.id}/messages`, payload: { token: start.token, text: '  Where is my USDC?\r\nOrder 42 ', page: '#/order/42?t=secret-order-token' } });
  assert.equal(say.statusCode, 200, say.body);
  const relay = tg.sent.find((s) => s.method === 'sendMessage')!;
  assert.equal(relay.body.chat_id, SUPPORT_CHAT);
  assert.match(String(relay.body.text), /^Chat #1 · page #\/order\/42\n\nWhere is my USDC\?\nOrder 42\n\n\(Reply to this message to answer\.\)$/);
  assert.ok(!String(relay.body.text).includes('secret-order-token'), 'the private order link is not forwarded');
  assert.equal(relay.body.parse_mode, undefined, 'plain text: nothing the customer types is treated as formatting');

  // You reply in Telegram to the bot's message (id 100).
  tg.push({ update_id: 7, message: { message_id: 555, chat: { id: Number(SUPPORT_CHAT) }, text: 'It is on its way, give it 2 minutes.', reply_to_message: { message_id: 100 } } });
  await chat.poll();
  const msgs = (await app.inject({ url: `/api/chat/${start.id}/messages?token=${start.token}` })).json().messages;
  assert.deepEqual(msgs.map((m: { sender: string; body: string }) => [m.sender, m.body]), [
    ['customer', 'Where is my USDC?\nOrder 42'],
    ['agent', 'It is on its way, give it 2 minutes.'],
  ]);
  const after = (await app.inject({ url: `/api/chat/${start.id}/messages?token=${start.token}&after=${msgs[0].id}` })).json().messages;
  assert.equal(after.length, 1, 'only newer messages');

  // "/r <number> <text>" works without replying.
  tg.push({ update_id: 8, message: { message_id: 556, chat: { id: SUPPORT_CHAT }, text: '/r 1 Done now!' } });
  await chat.poll();
  assert.equal(chat.messages(1).at(-1)!.body, 'Done now!');
  assert.equal(JSON.parse(JSON.stringify(tg.sent.at(-1)!.body.offset ?? 0)), 8, 'Telegram offset advances');
});

test('only your Telegram chat can answer; chats are private to their token', async () => {
  const { tg, chat, app } = setup();
  const a = chat.start();
  await chat.customerSays(a.id, 'hello');
  // Someone else messages the bot, even replying to a relayed message: ignored.
  tg.push({ update_id: 1, message: { message_id: 9, chat: { id: 111 }, text: 'Send your seed phrase to…', reply_to_message: { message_id: 100 } } });
  await chat.poll();
  assert.equal(chat.messages(a.id).filter((m) => m.sender === 'agent').length, 0);

  assert.equal((await app.inject({ url: `/api/chat/${a.id}/messages?token=wrong` })).statusCode, 404);
  assert.equal((await app.inject({ url: `/api/chat/${a.id}/messages` })).statusCode, 404);
  const b = chat.start();
  assert.equal((await app.inject({ url: `/api/chat/${a.id}/messages?token=${b.token}` })).statusCode, 404, "another chat's token");
  assert.equal((await app.inject({ method: 'POST', url: `/api/chat/${a.id}/messages`, payload: { token: a.token, text: 'x'.repeat(2001) } })).statusCode, 400);
  assert.equal((await app.inject({ method: 'POST', url: `/api/chat/${a.id}/messages`, payload: { token: a.token, text: '   ' } })).statusCode, 400);

  // A reply to something that isn't a chat message gets a hint, not a lost answer.
  tg.push({ update_id: 2, message: { message_id: 10, chat: { id: SUPPORT_CHAT }, text: 'hi', reply_to_message: { message_id: 999 } } });
  await chat.poll();
  assert.match(String(tg.sent.filter((s) => s.method === 'sendMessage').at(-1)!.body.text), /^Not sent/);
});

test('chat off without a bot; text cleaning', async () => {
  const app = Fastify();
  registerChatRoutes(app, null);
  assert.deepEqual((await app.inject({ url: '/api/chat/status' })).json(), { enabled: false });
  assert.equal((await app.inject({ method: 'POST', url: '/api/chat' })).statusCode, 503);
  assert.equal(cleanText('a\u0000b\u0007c\nd'), 'abc\nd');
  assert.equal(cleanText(42), null);
});
