import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { operationStore } from '../core/operations.mjs';
import { withAdminControls } from '../bot/admin-controls.mjs';
import { attachOpsFeed } from '../bot/ops-log.mjs';
import { log } from '../core/log.mjs';

test('owner settings persist; pause requires confirmation, replay and other senders cannot change a setting', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'desk-controls-')),
    file = join(dir, 'ops.db');
  let store = operationStore(file);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const cards = [],
    acknowledgments = [],
    admission = [];
  const api = {
    text: (_id, content, rows) => {
      cards.push({ content, rows });
      return { message_id: cards.length };
    },
    answer: (_id, text) => acknowledgments.push(text),
    remove() {},
  };
  const opts = {
    api,
    operations: store,
    adminId: 19,
    logsChatId: -123,
    deskMode: true,
    refreshAdmission: () => admission.push(store.enabled('orders')),
  };
  const handle = withAdminControls(() => {}, opts);
  const msg = (id = 19, type = 'private') => ({ message_id: 99, text: '/settings', chat: { id, type }, from: { id } });
  const tap = (data, mid = cards.length, from = 19, message = msg()) =>
    handle({ callback_query: { id: 'tap', data, from: { id: from }, message: { ...message, message_id: mid } } });
  const button = (label) =>
    cards
      .at(-1)
      .rows.flat()
      .find((b) => b.text === label).callback_data;
  await handle({ message: msg(73) });
  await handle({ message: msg(-123, 'supergroup') });
  assert.equal(cards.length, 0);
  await handle({ message: msg() });
  await tap(button('Pause new orders'));
  assert.equal(store.enabled('orders'), true);
  await tap(button('Keep accepting orders'));
  assert.deepEqual(admission, []);
  await tap(button('Pause new orders'));
  const old = cards.length,
    confirm = button('Confirm pause');
  await tap(confirm, old, 73);
  await tap(confirm, old, 19, msg(-123, 'supergroup'));
  assert.equal(store.enabled('orders'), true);
  await tap(confirm, old);
  await tap(confirm, old);
  assert.deepEqual(admission, [false]);
  assert.match(acknowledgments.at(-1), /newest/);
  await tap(button('Resume new orders'));
  await tap(button('Mute Group logs'));
  await tap(button('Mute User activity DMs'));
  await tap(button('Mute New order DMs'));
  assert.deepEqual(admission, [false, true]);
  store.close();
  store = operationStore(file);
  assert.ok(store.enabled('orders'));
  for (const k of ['group', 'activity', 'opened']) assert.equal(store.enabled(k), false);
  assert.throws(() => store.set('owner', false));
});

test('muting a group drops queued events without suppressing local activity or owner activity', async (t) => {
  const ctrl = new AbortController();
  t.after(() => ctrl.abort());
  const sent = { owner: [], group: [] };
  let enabled = true;
  const config = { signal: ctrl.signal, api: { text: (id, text) => sent[id].push(text) }, pause: async () => {} };
  const group = attachOpsFeed({ ...config, chatId: 'group', enabled: () => enabled });
  const owner = attachOpsFeed({ ...config, chatId: 'owner', activityOnly: true });
  log('user-start', 'info', { requestId: 71 });
  enabled = false;
  log('user-start', 'info', { requestId: 72 });
  enabled = true;
  log('user-start', 'info', { requestId: 73 });
  await Promise.all([group(), owner()]);
  assert.doesNotMatch(sent.group.join(''), /update 7[12]/);
  assert.match(sent.group.join(''), /update 73/);
  assert.match(sent.owner.join(''), /update 72/);
});
