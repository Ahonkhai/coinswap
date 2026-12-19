// Live support chat: customers on the site, the team answers in the on-site
// Support Desk, Telegram only notifies (chat number + link, never the desk key).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { openDb } from '../src/db.js';
import { SupportChat, chatConfigFromEnv, cleanText, registerChatRoutes } from '../src/chat.js';

const AGENT = 'desk-key-0123456789abcdef0123456789';
const DESK = 'https://coinswap.co/#/desk';

function setup(withTelegram = true) {
  const db = openDb(':memory:');
  const sent: Record<string, unknown>[] = [];
  const fetchFn = (async (_url: string | URL, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body ?? '{}')));
    return Response.json({ ok: true, result: { message_id: sent.length } });
  }) as typeof fetch;
  const cfg = { agentToken: AGENT, deskUrl: DESK, ...(withTelegram ? { botToken: 'BOT:TOKEN', chatId: '987654321' } : {}) };
  const chat = new SupportChat(db, cfg, fetchFn);
  const app = Fastify();
  registerChatRoutes(app, chat);
  const desk = { authorization: `Bearer ${AGENT}` };
  return { db, chat, app, sent, desk };
}

test('customer writes on the site, the team answers in the Support Desk', async () => {
  const { app, desk } = setup(false);
  const c = (await app.inject({ method: 'POST', url: '/api/chat' })).json();
  await app.inject({ method: 'POST', url: `/api/chat/${c.id}/messages`, payload: { token: c.token, text: 'Where is my USDC? Order 42' } });
  await app.inject({ method: 'POST', url: `/api/chat/${c.id}/messages`, payload: { token: c.token, text: 'Hello?' } });

  const list = (await app.inject({ url: '/api/desk/conversations', headers: desk })).json().conversations;
  assert.equal(list.length, 1);
  assert.equal(list[0].id, c.id);
  assert.equal(list[0].unread, 2);
  assert.equal(list[0].last_body, 'Hello?');

  const thread = (await app.inject({ url: `/api/desk/conversations/${c.id}/messages`, headers: desk })).json().messages;
  assert.deepEqual(thread.map((m: { body: string }) => m.body), ['Where is my USDC? Order 42', 'Hello?']);
  assert.equal((await app.inject({ url: '/api/desk/conversations', headers: desk })).json().conversations[0].unread, 0, 'opening marks it read');

  const r = await app.inject({ method: 'POST', url: `/api/desk/conversations/${c.id}/messages`, headers: desk, payload: { text: 'It is on its way, 2 minutes.' } });
  assert.equal(r.statusCode, 200);
  const seen = (await app.inject({ url: `/api/chat/${c.id}/messages?token=${c.token}` })).json().messages;
  assert.deepEqual(seen.at(-1), { ...seen.at(-1), sender: 'agent', body: 'It is on its way, 2 minutes.' });
});

test('the desk needs the key; wrong keys are refused and then rate-limited', async () => {
  const { app, chat } = setup(false);
  chat.start();
  assert.equal((await app.inject({ url: '/api/desk/conversations' })).statusCode, 401);
  assert.equal((await app.inject({ url: '/api/desk/conversations', headers: { authorization: 'Bearer nope' } })).statusCode, 401);
  assert.equal((await app.inject({ method: 'POST', url: '/api/desk/conversations/1/messages', payload: { text: 'hi' } })).statusCode, 401);
  let last = 0;
  for (let i = 0; i < 12; i++) last = (await app.inject({ url: '/api/desk/conversations', headers: { authorization: `Bearer guess${i}` } })).statusCode;
  assert.equal(last, 429, 'guessing gets blocked');
  // Customers can't read other chats, or use the desk with their chat token.
  const a = chat.start();
  const b = chat.start();
  assert.equal((await app.inject({ url: `/api/chat/${a.id}/messages?token=${b.token}` })).statusCode, 404);
  assert.equal((await app.inject({ url: '/api/desk/conversations', headers: { authorization: `Bearer ${a.token}` } })).statusCode, 429);
});

test('Telegram notifies with the chat number and a desk link, never the desk key; at most every 2 minutes per chat', async () => {
  const { chat, sent } = setup(true);
  const c = chat.start();
  await chat.customerSays(c.id, 'I need help with order 7');
  await chat.customerSays(c.id, 'still there?');
  assert.equal(sent.length, 1, 'second message within 2 minutes: no extra ping');
  assert.equal(sent[0].chat_id, '987654321');
  assert.equal(sent[0].text, `New chat #${c.id}\n\nI need help with order 7\n\nOpen: ${DESK}?c=${c.id}`);
  assert.ok(!JSON.stringify(sent).includes(AGENT), 'the desk key never goes to Telegram');
  assert.ok(!JSON.stringify(sent).includes(c.token), 'nor the customer chat token');
});

test('settings: off without a key; short keys and bad desk URLs refused; text cleaning', async () => {
  assert.equal(chatConfigFromEnv({}), null);
  assert.throws(() => chatConfigFromEnv({ SUPPORT_AGENT_TOKEN: 'short' }), /at least 24/);
  assert.throws(() => chatConfigFromEnv({ SUPPORT_AGENT_TOKEN: AGENT, SUPPORT_DESK_URL: 'http://evil.example/' }), /SUPPORT_DESK_URL/);
  assert.equal(chatConfigFromEnv({ SUPPORT_AGENT_TOKEN: AGENT })!.agentToken, AGENT);
  const app = Fastify();
  registerChatRoutes(app, null);
  assert.deepEqual((await app.inject({ url: '/api/chat/status' })).json(), { enabled: false });
  assert.equal((await app.inject({ url: '/api/desk/conversations', headers: { authorization: `Bearer ${AGENT}` } })).statusCode, 503);
  assert.equal(cleanText('a\u0000b\u0007c\nd'), 'abc\nd');
});

test('either side can end the chat; then it is closed for both', async () => {
  const { app, desk } = setup(false);
  const start = async () => (await app.inject({ method: 'POST', url: '/api/chat' })).json();
  const say = (c: { id: number; token: string }, text: string) =>
    app.inject({ method: 'POST', url: `/api/chat/${c.id}/messages`, payload: { token: c.token, text } });

  // Support ends chat A.
  const a = await start();
  await say(a, 'thanks, all sorted');
  assert.equal((await app.inject({ url: `/api/chat/${a.id}/messages?token=${a.token}` })).json().closed, null);
  const r = await app.inject({ method: 'POST', url: `/api/desk/conversations/${a.id}/close`, headers: desk });
  assert.equal(r.json().closed.by, 'agent');
  assert.equal((await say(a, 'one more thing')).statusCode, 409, 'customer can no longer write');
  const reply = await app.inject({ method: 'POST', url: `/api/desk/conversations/${a.id}/messages`, headers: desk, payload: { text: 'hi' } });
  assert.equal(reply.statusCode, 409, 'nor the desk');
  assert.equal((await app.inject({ url: `/api/chat/${a.id}/messages?token=${a.token}` })).json().closed.by, 'agent', 'customer sees it ended');

  // The customer ends chat B; only they (with their token) can.
  const b = await start();
  await say(b, 'never mind');
  assert.equal((await app.inject({ method: 'POST', url: `/api/chat/${b.id}/close`, payload: { token: a.token } })).statusCode, 404);
  assert.equal((await app.inject({ method: 'POST', url: `/api/chat/${b.id}/close`, payload: { token: b.token } })).json().closed.by, 'customer');
  const thread = (await app.inject({ url: `/api/desk/conversations/${b.id}/messages`, headers: desk })).json();
  assert.equal(thread.closed.by, 'customer', 'desk sees it ended');
  // Closing again keeps who closed it first.
  await app.inject({ method: 'POST', url: `/api/desk/conversations/${b.id}/close`, headers: desk });
  assert.equal(thread.closed.by, (await app.inject({ url: `/api/desk/conversations/${b.id}/messages`, headers: desk })).json().closed.by);

  // Open chats come first in the desk list; closed ones are marked.
  const c = await start();
  await say(c, 'hello');
  const list = (await app.inject({ url: '/api/desk/conversations', headers: desk })).json().conversations;
  assert.equal(list[0].id, c.id);
  assert.equal(list[0].closed_by, null);
  assert.deepEqual(list.slice(1).map((x: { closed_by: string }) => x.closed_by).sort(), ['agent', 'customer']);
});
