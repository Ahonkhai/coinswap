import assert from 'node:assert/strict';
import { test } from 'node:test';
import { attachOpsFeed } from '../bot/ops-log.mjs';
import { events } from '../core/log.mjs';
import { languageGate, languageStore } from '../bot/language.mjs';

const publish = (event, data = {}) => events.publish({ event, level: 'info', at: '2026-01-01T12:00:00.000Z', ...data });
const tick = () => new Promise((resolve) => setImmediate(resolve));

test('admitted start links the Telegram sender in private staff logs, never the checkout payload', async (t) => {
  const owner = 42,
    group = -123,
    user = 87654321;
  const sent = new Map([
    [group, []],
    [owner, []],
  ]);
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const store = languageStore(':memory:');
  t.after(() => store.close());
  const api = {
    privateGroup: async (id) => id === group,
    text: (id, content) => sent.get(id).push(content),
    photo: () => 15,
    answer() {},
    remove() {},
  };
  const feeds = [group, owner].map((chatId) =>
    attachOpsFeed({
      api,
      chatId,
      signal: ctrl.signal,
      activityOnly: chatId === owner,
      pause: tick,
      customer: (id) => ({ profile: store.profile(id), locale: store.get(id), swaps: { total: 0, rows: [] } }),
    }),
  );
  const gate = languageGate(() => {}, api, store);
  const msg = {
    message_id: 10,
    chat: { id: user, type: 'private' },
    from: { id: user, first_name: 'A🪙', last_name: 'Trader', username: 'Trader_test' },
    text: '/start pay_DO_NOT_SHARE',
  };
  await gate({ update_id: 8, message: { ...msg, from: { id: 1 } } });
  await gate({ update_id: 9, message: { ...msg, chat: { id: group, type: 'supergroup' } } });
  await gate({ update_id: 10, message: msg });
  await gate({ update_id: 10, message: msg });
  await gate({
    update_id: 11,
    callback_query: { id: 'tap', from: msg.from, message: { ...msg, message_id: 15 }, data: 'lang:en' },
  });
  publish('backup-sent', { privateKey: 'PRIVATE', address: 'ADDRESS', caption: 'CAPTION', vault: 'VAULT' });
  publish('order-opened', { network: 'TRC20', order: 'ABC234', amount: '10', to: 'BTC', recipient: 'RECIPIENT' });
  publish('unrecognized-event', { detail: 'DO_NOT_SHARE' });
  await Promise.all(feeds.map((finish) => finish()));
  for (const cards of sent.values()) {
    const text = cards.map((c) => c.text ?? c).join('\n');
    assert.equal(text.match(/User started the bot/g)?.length, 1);
    assert.match(text, /onboarding · checkout/);
    assert.match(text, /Language selected · en/);
    assert.match(text, /A🪙 Trader · @Trader_test · ID 87654321/);
    assert.match(text, /Active swaps: 0/);
    assert.doesNotMatch(text, /DO_NOT_SHARE|PRIVATE|ADDRESS|CAPTION|VAULT|RECIPIENT|unrecognized/);
    const links = cards.flatMap((c) =>
      (c.entities ?? [])
        .filter((e) => e.type === 'text_link')
        .map((e) => [c.text.slice(e.offset, e.offset + e.length), e.url]),
    );
    assert.deepEqual(links, [
      ['A🪙 Trader', 'https://t.me/Trader_test'],
      ['A🪙 Trader', 'https://t.me/Trader_test'],
    ]);
  }
  const groupText = sent
    .get(group)
    .map((c) => c.text ?? c)
    .join('\n');
  assert.match(groupText, /Recovery backup delivered to owner/);
  assert.match(groupText, /Order opened · #ABC234 · 10 USDT on TRON \(TRC-20\) · to BTC/);
});

test('group flood wait is independent of owner delivery, and an uncertain send is not replayed', async (t) => {
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const wait = Promise.withResolvers();
  const calls = [],
    pauses = [];
  const group = -500,
    owner = 500;
  const api = {
    text: async (id) => {
      calls.push(id);
      if (id === group)
        throw calls.filter((x) => x === group).length === 1 ? { status: 429, retryAfter: 8 } : { status: 502 };
    },
  };
  const drainGroup = attachOpsFeed({
    api,
    chatId: group,
    signal: ctrl.signal,
    pause: async (ms) => {
      pauses.push(ms);
      if (ms === 8000) await wait.promise;
    },
  });
  const drainOwner = attachOpsFeed({ api, chatId: owner, signal: ctrl.signal, activityOnly: true, pause: tick });
  publish('user-start');
  await tick();
  assert.deepEqual(pauses, [8000]);
  assert.ok(calls.includes(owner));
  wait.resolve();
  await Promise.all([drainOwner(), drainGroup()]);
  assert.equal(calls.filter((x) => x === group).length, 2);
  publish('user-start');
  await tick();
  assert.equal(calls.length, 3);
});

test('a removed username uses a numeric link; public group gets no personal context', async (t) => {
  const store = languageStore(':memory:');
  t.after(() => store.close());
  store.observe({ id: 7, username: 'OldName', first_name: 'Old' });
  store.observe({ id: 7, first_name: 'New\nName' });
  for (const privateGroup of [true, false]) {
    const out = [];
    const ctrl = new AbortController();
    const finish = attachOpsFeed({
      chatId: -7,
      api: { privateGroup: () => privateGroup, text: (_, c) => out.push(c) },
      signal: ctrl.signal,
      customer: (id) => ({ profile: store.profile(id) }),
    });
    publish('user-start', { userId: 7 });
    await finish();
    ctrl.abort();
    if (privateGroup) {
      assert.match(out[0].text, /New Name · ID 7/);
      assert.ok(out[0].entities.some((e) => e.url === 'tg://user?id=7'));
      assert.doesNotMatch(out[0].text, /Old/);
    } else {
      assert.equal(typeof out[0], 'string');
      assert.doesNotMatch(out[0], /New Name|OldName|ID 7|tg:\/\//);
    }
  }
});

test('long customer batches split to Telegram limits and rejected numeric mentions preserve the rest', async (t) => {
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const sent = [];
  const api = {
    privateGroup: () => true,
    text: async (_, c) => {
      if (c.entities.some((e) => e.url?.startsWith('tg:')))
        throw Object.assign(new Error('mention restricted'), { status: 400 });
      sent.push(c);
    },
  };
  const finish = attachOpsFeed({
    chatId: -7,
    api,
    signal: ctrl.signal,
    pause: tick,
    customer: () => ({
      profile: { name: '🪙'.repeat(64) },
      swaps: {
        total: 4,
        rows: Array.from({ length: 3 }, () => ({
          ref: 'ABC234',
          network: 'TRC20',
          to: 'BTC',
          amount: '9'.repeat(35),
          stage: 'partial deposit',
        })),
      },
    }),
  });
  for (let i = 0; i < 32; i++) publish('deposit-partial', { userId: 23 });
  await finish();
  assert.ok(sent.length > 3);
  for (const c of sent) {
    assert.ok(c.text.length <= 4096);
    assert.match(c.text, /\+1 more/);
    assert.match(c.text, /ID 23/);
  }
  assert.equal(sent.flatMap((c) => c.text.match(/Active swaps: 4/g)).length, 32);
});
