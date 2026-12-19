import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAlerts } from '../core/alerts.mjs';
import { TelegramError } from '../bot/telegram.mjs';

const ok = () => Response.json({ ok: true, result: {} });
const failure = (status, retry = 0) =>
  Response.json(
    { ok: false, error_code: status, parameters: { retry_after: retry }, description: 'remote-secret' },
    { status },
  );
const token = 'fixture-token';
const owner = 100;
const operator = 200;
const probe = 300;
const day = Date.UTC(2026, 0, 1);
const hourMs = 3_600_000;
const hash = 'abcdef01'.repeat(8);
const stats = {
  paid: 7,
  volumeCents: '123456789012345678901',
  feesCents: '9',
  held: 4,
  hot: [
    { family: 'evm', address: 'hot-address-1' },
    { family: 'solana', address: 'hot-address-2' },
  ],
  audit: { seq: 42, hash },
  vaultId: 'vault-fixture-id',
};

function fixture(t, options = {}, reply = ok) {
  const calls = [];
  const state = new Map();
  const alerts = createAlerts({
    token,
    ownerChatId: owner,
    state,
    summary: () => stats,
    now: () => day + 10 * hourMs,
    fetcher: async (url, request) => {
      assert.equal(new URL(url).origin, 'https://api.telegram.org');
      const call = {
        method: url.split('/').at(-1),
        body: request.body instanceof FormData ? request.body : JSON.parse(request.body),
        signal: request.signal,
      };
      calls.push(call);
      return reply(call, calls.length);
    },
    ...options,
  });
  t.after(() => alerts.close());
  return { alerts, calls, state };
}

const types =
  `login.ok login.locked login.burst order.created order.large order.held order.frozen order.unfrozen order.approved order.refunding order.paid order.failed order.extra_deposit payout.stuck rpc.down rpc.recovered hot.low vault.revealed vault.exported settings.changed paused unpaused withdrawal.requested address.added`.split(
    ' ',
  );

test('all C18 events reach the owner; only orders reach distinct enabled operators', async (t) => {
  // The provider supplies only enabled operators. Duplicate/invalid ids cannot add destinations.
  const recipients = () => [operator, operator, owner, -1, '5'].map((chatId) => ({ chatId, role: 'operator' }));
  const { alerts, calls } = fixture(t, { recipients });
  assert.equal(alerts.enabled, true);
  for (const type of types) assert.equal(alerts.emit({ type }), undefined);
  await alerts.test(probe);
  assert.deepEqual(
    calls.filter((c) => c.body.chat_id === owner).map((c) => c.body.text),
    types,
  );
  assert.deepEqual(
    calls.filter((c) => c.body.chat_id === operator).map((c) => c.body.text),
    types.filter((type) => type.startsWith('order.')),
  );
  const probeCall = calls.pop();
  assert.equal(probeCall.body.chat_id, probe);
  assert.equal(typeof probeCall.body.text, 'string');
  assert.ok(
    calls.every(
      ({ method, body }) =>
        method === 'sendMessage' &&
        [owner, operator].includes(body.chat_id) &&
        !('parse_mode' in body) &&
        !('entities' in body),
    ),
  );
});

test('formats one plain line of allowlisted facts, preserving precision and omitting links', async (t) => {
  const { alerts, calls } = fixture(t);
  alerts.emit({
    type: 'order.held',
    orderId: 'order-07',
    short: 'Z8',
    from: 'ETH',
    to: 'SOL',
    send: '0.010000000000000001',
    receive: '1.20',
    usdCents: '123456789012345678901',
    reasons: ['reserve', 'approval'],
    detail: 'part one\npart two https://example.com/private',
    privateKey: 'must-not-appear',
  });
  await alerts.test(probe);
  const { text } = calls[0].body;
  for (const fact of [
    'order.held',
    'order-07',
    'Z8',
    'ETH',
    'SOL',
    '0.010000000000000001',
    '1.20',
    '$1234567890123456789.01',
    'reserve',
    'approval',
    'part one part two',
  ])
    assert.ok(text.includes(fact), fact);
  assert.doesNotMatch(text, /[\r\n]|example\.com|must-not-appear/);
});

test('drops and logs unknown types and failed deliveries without leaking event or transport secrets', async (t) => {
  const logs = [];
  t.mock.method(process.stderr, 'write', (line) => {
    logs.push(JSON.parse(line));
    return true;
  });
  const { alerts, calls } = fixture(t, {}, (_, count) => (count === 1 ? failure(403) : ok()));
  for (const value of [null, { type: 'order.unknown-secret' }]) assert.equal(alerts.emit(value), undefined);
  alerts.emit({ type: 'login.ok' });
  alerts.emit({ type: 'vault.revealed' });
  await alerts.test(probe);
  assert.equal(calls.length, 3);
  assert.equal(calls[1].body.text, 'vault.revealed');
  assert.equal(logs.length, 3);
  assert.ok(logs.every((line) => line.event && line.level));
  assert.doesNotMatch(JSON.stringify(logs), /secret|fixture-token/);
});

test('only rpc and low balance coalesce, keyed by type and chain for ten minutes', async (t) => {
  let at = day;
  const { alerts, calls } = fixture(t, { now: () => at });
  const expected = [];
  function emit(type, chain, shouldSend) {
    alerts.emit({ type, chain });
    if (shouldSend) expected.push([type, chain]);
  }
  emit('rpc.down', 'eth', true);
  emit('rpc.down', 'eth', false);
  at += 599_999;
  emit('rpc.down', 'eth', false);
  emit('rpc.down', 'sol', true);
  emit('rpc.recovered', 'eth', true);
  emit('rpc.recovered', 'eth', false);
  emit('hot.low', 'eth', true);
  emit('hot.low', 'eth', false);
  for (const type of ['order.held', 'login.ok', 'payout.stuck']) {
    emit(type, 'eth', true);
    emit(type, 'eth', true);
  }
  at++;
  emit('rpc.down', 'eth', true);
  await alerts.test(probe);
  const events = calls.filter((c) => c.body.chat_id === owner);
  assert.equal(events.length, expected.length);
  expected.forEach(([type, chain], i) => {
    assert.ok(events[i].body.text.includes(type));
    assert.ok(events[i].body.text.includes(chain));
  });
});

test('a 429 blocks the FIFO for retry_after seconds; a second 429 is not retried', async (t) => {
  const times = [];
  const { alerts, calls } = fixture(t, {}, (_, count) => {
    times.push(performance.now());
    return count <= 2 ? failure(429, 1) : ok();
  });
  const first = alerts.test(operator);
  const second = alerts.test(probe);
  await assert.rejects(first, (e) => e instanceof TelegramError && e.status === 429 && e.retryAfter === 1);
  await second;
  assert.ok(times[1] - times[0] >= 1000);
  assert.deepEqual(
    calls.map((c) => c.body.chat_id),
    [operator, operator, probe],
  );
});

test('daily waits for the configured UTC hour and sends previous-day facts once, without a file', async (t) => {
  let at = day + 10 * hourMs - 1;
  const ranges = [];
  const { alerts, calls, state } = fixture(t, {
    now: () => at,
    dailyHourUtc: () => 10,
    summary: (...range) => {
      ranges.push(range);
      return stats;
    },
    vault: { updatedAt: day },
  });
  await alerts.daily();
  assert.equal(calls.length, 0);
  at++;
  await Promise.all([alerts.daily(), alerts.daily(), alerts.daily()]);
  assert.deepEqual(ranges, [[Date.UTC(2025, 11, 31), day]]);
  assert.equal(state.get('alerts.daily_at'), '2026-01-01');
  assert.equal(calls.length, 1);
  const { text } = calls[0].body;
  for (const fact of [
    '2025-12-31',
    'Paid: 7',
    'Held: 4',
    '$1234567890123456789.01',
    '$0.09',
    'hot-address-1',
    'hot-address-2',
    '42',
    hash,
    stats.vaultId,
    'Vault changed since last export.',
  ])
    assert.ok(text.includes(fact), fact);
  const restarted = fixture(t, { state });
  await restarted.alerts.daily();
  assert.equal(restarted.calls.length, 0);
  state.set('alerts.vault_sent_at', String(day));
  at += 24 * hourMs + 1;
  await alerts.daily();
  assert.equal(calls.length, 2);
  assert.doesNotMatch(calls[1].body.text, /Vault changed/);
  assert.ok(calls.every((c) => c.method === 'sendMessage' && c.body.chat_id === owner));
});

test('daily leaves the day eligible after a delivery failure', async (t) => {
  const { alerts, calls, state } = fixture(t, {}, (_, count) => (count === 1 ? failure(502) : ok()));
  await assert.rejects(alerts.daily(), TelegramError);
  assert.equal(state.has('alerts.daily_at'), false);
  await alerts.daily();
  assert.equal(calls.length, 2);
  assert.equal(state.get('alerts.daily_at'), '2026-01-01');
});

test('vault export targets only the owner, uploads exact bytes and records confirmation time', async (t) => {
  const bytes = Buffer.from([1, 2, 255]);
  let at = day;
  const gate = Promise.withResolvers();
  const { alerts, calls, state } = fixture(
    t,
    { now: () => at, vault: { id: stats.vaultId, fileBytes: () => bytes } },
    (_, n) => (n === 1 ? gate.promise : failure(403)),
  );
  let settled = false;
  const sent = alerts.sendVault().then(() => {
    settled = true;
  });
  const [{ method, body }] = calls;
  assert.equal(method, 'sendDocument');
  assert.ok(body instanceof FormData);
  assert.equal(body.get('chat_id'), String(owner));
  const file = body.get('document');
  assert.equal(file.name, 'safe.safe.lol.txt');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
  assert.ok(body.get('caption').includes(stats.vaultId));
  assert.ok(body.get('caption').includes(new Date(at).toISOString()));
  assert.equal(settled, false);
  assert.equal(state.has('alerts.vault_sent_at'), false);
  at += 1234;
  gate.resolve(ok());
  await sent;
  assert.equal(state.get('alerts.vault_sent_at'), String(at));
  at++;
  await assert.rejects(
    alerts.sendVault(),
    (e) => e instanceof TelegramError && e.status === 403 && !e.message.includes('remote-secret'),
  );
  assert.equal(state.get('alerts.vault_sent_at'), String(at - 1));
});

test('missing token or invalid owner disables alerts, including on-demand export', async (t) => {
  for (const opts of [
    { token: '' },
    ...[undefined, -10, 0, '100', 1.5, 2 ** 53].map((ownerChatId) => ({ ownerChatId })),
  ]) {
    const { alerts, calls } = fixture(t, opts);
    assert.equal(alerts.enabled, false);
    assert.equal(alerts.emit({ type: 'login.locked' }), undefined);
    await alerts.daily();
    await assert.rejects(alerts.sendVault(), { code: 'telegram-off' });
    assert.equal(calls.length, 0);
  }
});

test('close or an external abort stops the in-flight request and discards queued work', async (t) => {
  for (const external of [false, true]) {
    const controller = new AbortController();
    const { alerts, calls } = fixture(
      t,
      { signal: controller.signal },
      ({ signal }) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    );
    const current = alerts.test(operator);
    alerts.emit({ type: 'order.held' });
    const pending = alerts.sendVault();
    assert.equal(calls.length, 1);
    if (external) controller.abort();
    else alerts.close();
    await Promise.all([
      assert.rejects(current, { name: 'AbortError' }),
      assert.rejects(pending, { name: 'AbortError' }),
    ]);
    alerts.emit({ type: 'login.ok' });
    assert.equal(calls.length, 1);
    assert.ok(calls[0].signal.aborted);
  }
});
