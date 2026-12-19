import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import jsQR from 'jsqr';
import { qrMatrix, qrPath } from '../qr.js';
import { assets } from '../assets.js';
import { newTotpSecret, otpauthUri, verifyTotp, totpCode } from '../admin/auth/totp.mjs';
import { randomToken, recoveryCodes, normalizeRecovery, sha256Hex } from '../admin/auth/tokens.mjs';
import { passwordProblems } from '../admin/auth/password.mjs';

const prefix = '/' + randomToken(15),
  pass = randomToken(),
  shots = join(process.env.TEMP || tmpdir(), 'admin-shots');
const csp =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': csp,
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'x-robots-tag': 'noindex, nofollow',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};
const files = new Map([
  ['/theme.js', ['theme.js', 'text/javascript']],
  [prefix + '/', ['admin/index.html', 'text/html']],
  ...[
    ['app.js', 'text/javascript'],
    ['admin.css', 'text/css'],
    ['icons.svg', 'image/svg+xml'],
  ].map(([n, t]) => [prefix + '/' + n, ['admin/' + n, t]]),
  ...['instrument-sans', 'plex-mono'].map((n) => [
    `/assets/fonts/${n}.woff2`,
    [`assets/fonts/${n}.woff2`, 'font/woff2'],
  ]),
]);
const address = '0x' + '21'.repeat(20),
  recipient = '0x' + 'ba'.repeat(20),
  sol = '7YttLkHDoNj9wyDur5VQzUZGoG2h7GBtsqCCmB4MwdGJ';
const defaults = {
  paused: true,
  disabledAssets: [],
  disabledPairs: [],
  feeBps: 30,
  pairFeeBps: { 'ETH>USDC': 24 },
  limits: { ETH: { min: '0.02', max: '5' } },
  networkFee: { ETH: '0.001' },
  holdAboveUsd: 2000,
  approvalLimitUsd: 5000,
  hotReserve: { ETH: '0.5' },
  amlHoldScore: 70,
  amlFailClosed: true,
  amlFreezeOnSanctions: true,
  confirmations: { ethereum: 12 },
  orderTtlMinutes: 60,
  lateDepositDays: 7,
  pairGuard: { maxSpreadBps: 200, maxAgeSeconds: 180 },
  alerts: { largeOrderUsd: 2000, dailySummaryHourUtc: 9 },
};
const assetRows = Object.entries(assets).map(([key, { name, network, places }]) => ({
  key,
  name,
  network,
  places,
  live: false,
}));
const hot = [
  { family: 'evm', address },
  { family: 'solana', address: sol },
];
const fail = (status, code, extra = {}) => {
  throw Object.assign(new Error(code), { status, code, extra });
};
const guard = (ok, status, code, extra) => {
  if (!ok) fail(status, code, extra);
};
function keys(b, required = '', optional = '') {
  const r = required.split(' ').filter(Boolean),
    all = [...r, ...optional.split(' ')];
  guard(
    b &&
      typeof b === 'object' &&
      !Array.isArray(b) &&
      r.every((k) => Object.hasOwn(b, k)) &&
      Object.keys(b).every((k) => all.includes(k)),
    400,
    'invalid-body',
  );
}
const csvCell = (v) =>
  '"' +
  String(v ?? '')
    .replace(/^[=+\-@\t\r]/, "'$&")
    .replaceAll('"', '""') +
  '"';
const toCsv = (columns, rows) =>
  [columns, ...rows.map((row) => columns.map((k) => row[k]))].map((row) => row.map(csvCell).join(',')).join('\r\n') +
  '\r\n';
function dataSet() {
  const at = Date.now(),
    settings = structuredClone(defaults);
  const accounts = new Map(),
    invites = new Map(),
    sessions = new Map(),
    journal = [],
    transfers = [],
    writes = [],
    book = [],
    blocklist = [],
    idempotency = new Map();
  const s = {
    at,
    engine: false,
    settings,
    accounts,
    invites,
    sessions,
    journal,
    writes,
    book,
    blocklist,
    idempotency,
    transfers,
    attempts: new Map(),
  };
  s.add = (username, role) => {
    const a = {
      id: accounts.size + 1,
      username,
      role,
      telegramId: null,
      createdAt: s.at,
      lastSeenAt: null,
      disabledAt: null,
      secret: newTotpSecret(),
      pass: null,
      lastStep: 0,
      recovery: new Set(),
      failures: 0,
      locks: 0,
      lockedUntil: 0,
    };
    accounts.set(username, a);
    return a;
  };
  s.issue = (a, ttl = 3600000) => {
    for (const [key, inv] of invites) if (inv.a === a) invites.delete(key);
    const token = randomToken();
    invites.set(token, { a, secret: newTotpSecret(), expiresAt: s.at + ttl });
    return { path: `#/enroll/${token}`, expiresAt: s.at + ttl };
  };
  const owner = s.add('alice', 'owner'),
    op = s.add('jules', 'operator');
  op.pass = sha256Hex(pass);
  s.ownerInvite = s.issue(owner, 900000);
  s.fresh = (a) => {
    s.at += 30000;
    return totpCode(a.secret, Math.floor(s.at / 30000));
  };
  s.audit = (actor, action, target = '', data = {}) => {
    const seq = journal.length + 1;
    journal.unshift({ seq, at: s.at, actor, action, target, data, ip: '127.0.0.1' });
  };
  s.audit('system', 'lists.refresh');
  const names = ['9P7X3M2K', '6HA8R2QT'];
  s.orders = names.map((short, i) => {
    const createdAt = at - (2 - i) * 3600000;
    const order = {
      id: 'o_' + randomToken(16),
      short,
      status: 'held',
      frozen: false,
      from: i ? 'SOL' : 'ETH',
      to: 'USDC',
      send: i ? '3.8' : '0.84',
      received: i ? '3.8' : '0.84',
      receive: i ? '568.29' : '2512.44',
      receiveCents: i ? '56829' : '251244',
      depositChain: i ? 'solana' : 'ethereum',
      depositAddress: i ? sol : address,
      recipient: sol,
      holdReasons: i ? ['aml_score'] : ['large_amount'],
      amlScore: i ? 82 : 8,
      tags: [],
      createdAt,
      updatedAt: at,
    };
    const tx = sha256Hex(short);
    return {
      order,
      events: [
        { at: createdAt, kind: 'created', actor: 'customer', data: {} },
        { at: at - 44000, kind: 'deposit_confirmed', actor: 'engine', data: {} },
        { at, kind: 'held', actor: 'system', data: {} },
      ],
      deposits: [
        {
          chain: order.depositChain,
          tx,
          ref: '',
          asset: order.from,
          amount: order.send,
          sender: i ? sol : recipient,
          block: 123456,
          confirmations: 12,
          status: 'confirmed',
          evidence: [],
          seenAt: at - 44000,
        },
      ],
      notes: [],
      transfers: [],
      extra: {
        tag: null,
        refundAddress: i ? sol : recipient,
        estimate: { receive: order.receive },
        fee: '0.01',
        networkFee: '0.001',
        rate: null,
        basis: null,
        aml: null,
        expiresAt: createdAt + 3600000,
      },
    };
  });
  s.today = { paid: 12, volumeCents: '2483200', feesCents: '7450' };
  return s;
}
const adminView = ({ id, username, role, telegramId }) => ({ id, username, role, telegramId });
const liveSession = (s, row) =>
  row && !row.a.disabledAt && s.at - row.seenAt < 1800000 && s.at - row.createdAt < 43200000;
function purge(s, a) {
  for (const [token, row] of s.sessions) if (row.a === a) s.sessions.delete(token);
}
function newSession(s, a, agent) {
  const token = randomToken(),
    sessions = [...s.sessions.entries()].filter(([, r]) => r.a === a && liveSession(s, r));
  if (sessions.length >= 10) s.sessions.delete(sessions[0][0]);
  const id = sha256Hex(token).slice(0, 12),
    row = { id, csrf: randomToken(), a, agent, ip: '127.0.0.1', createdAt: s.at, seenAt: s.at, stepUpUntil: 0 };
  s.sessions.set(sha256Hex(token), row);
  return { token, row };
}
function validCode(a, code, s) {
  const v = verifyTotp(a.secret, code, s.at, a.lastStep);
  if (v.ok) a.lastStep = v.step;
  return v.ok;
}
function throttle(s, key, res) {
  let w = s.attempts.get(key);
  if (!w || w.reset <= s.at) {
    w = { reset: s.at + 900000, n: 0 };
    s.attempts.set(key, w);
  }
  if (++w.n > 10) {
    res.setHeader('retry-after', Math.ceil((w.reset - s.at) / 1000));
    fail(429, 'rate-limit');
  }
}
function orderAct(s, d, b, a, owner, step, reauth) {
  keys(b, 'action', 'reason refundAddress note tags password code');
  const o = d.order,
    act = b.action,
    settlement = ['approve', 'retry', 'refund'].includes(act),
    positive = (v) => v != null && /[1-9]/.test(v);
  if (settlement) {
    guard(!o.frozen, 409, 'frozen');
    if (o.receiveCents == null || BigInt(o.receiveCents) >= BigInt(s.settings.approvalLimitUsd) * 100n) {
      owner();
      step();
    }
  }
  const transfer = (kind) => {
    const t = {
      id: s.transfers.length + 1,
      kind,
      chain: kind === 'payout' ? 'solana' : o.depositChain,
      asset: kind === 'payout' ? o.to : o.from,
      to: kind === 'payout' ? o.recipient : b.refundAddress || d.extra.refundAddress,
      amount: kind === 'payout' ? o.receive : o.received,
      status: 'approved',
      tx: null,
      error: null,
      createdAt: s.at,
    };
    s.transfers.unshift(t);
    d.transfers.push(t);
  };
  if (act === 'note') {
    guard(typeof b.note === 'string' && b.note.trim() && b.note.length <= 2000, 400, 'invalid-note');
    d.notes.push({ at: s.at, admin: a.username, body: b.note });
  } else if (act === 'tags') {
    guard(
      Array.isArray(b.tags) && b.tags.length <= 8 && b.tags.every((t) => /^[a-z0-9-]{1,24}$/.test(t)),
      400,
      'invalid-tags',
    );
    o.tags = b.tags;
  } else if (act === 'approve') {
    guard(
      o.status === 'held' &&
        positive(o.receive) &&
        positive(o.received) &&
        !o.holdReasons.some((r) => ['sanctioned', 'blocklisted'].includes(r)),
      409,
      'invalid-transition',
    );
    o.status = 'paying';
    transfer('payout');
  } else if (act === 'refund') {
    guard(['held', 'failed'].includes(o.status) && positive(o.received), 409, 'invalid-transition');
    guard(b.refundAddress || d.extra.refundAddress, 422, 'refund-address-required');
    if (b.refundAddress && b.refundAddress !== d.extra.refundAddress) {
      owner();
      step();
    }
    guard(!s.blocklist.some((x) => x.address === (b.refundAddress || d.extra.refundAddress)), 409, 'refund-blocked');
    o.status = 'refunding';
    transfer('refund');
  } else if (act === 'retry') {
    guard(o.status === 'failed' && d.transfers.at(-1)?.kind === 'payout', 409, 'invalid-transition');
    o.status = 'paying';
    transfer('payout');
  } else if (act === 'unfreeze') {
    reauth();
    guard(o.frozen, 409, 'invalid-transition');
    o.frozen = false;
  } else if (['freeze', 'hold'].includes(act)) {
    guard(!['paid', 'refunded', 'expired'].includes(o.status), 409, 'invalid-transition');
    if (['paying', 'refunding'].includes(o.status)) {
      const t = d.transfers.at(-1);
      guard(t?.status === 'approved', 409, 'in-flight');
      t.status = 'cancelled';
    }
    o.status = 'held';
    if (act === 'freeze') o.frozen = true;
    else if (!o.holdReasons.includes('manual')) o.holdReasons.push('manual');
  } else fail(400, 'invalid-action');
  o.updatedAt = s.at;
  d.events.push({ at: s.at, kind: act, actor: `admin:${a.id}`, data: b.reason ? { reason: b.reason } : {} });
  return { order: o };
}
function checkSetting(k, v) {
  const range = (n, min, max) => Number.isInteger(n) && n >= min && n <= max,
    asset = (k) => Object.hasOwn(assets, k),
    pair = (k) => k.split('>').length === 2 && k.split('>').every(asset),
    dec = (v) => typeof v === 'string' && /^\d+(\.\d+)?$/.test(v),
    obj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  if (!Object.hasOwn(defaults, k) || k === 'paused') return false;
  if (['disabledAssets', 'disabledPairs'].includes(k))
    return Array.isArray(v) && v.every(k === 'disabledAssets' ? asset : pair);
  if (['amlFailClosed', 'amlFreezeOnSanctions'].includes(k)) return typeof v === 'boolean';
  if (['networkFee', 'hotReserve', 'limits', 'pairFeeBps', 'confirmations'].includes(k))
    return (
      obj(v) &&
      Object.entries(v).every(([key, x]) =>
        k === 'pairFeeBps'
          ? pair(key) && range(x, 0, 1000)
          : k === 'confirmations'
            ? /^[a-z0-9-]{2,32}$/.test(key) && range(x, 1, 1000)
            : asset(key) &&
              (k === 'limits'
                ? obj(x) &&
                  Object.hasOwn(x, 'min') &&
                  Object.hasOwn(x, 'max') &&
                  [x.min, x.max].every((n) => n === null || dec(n))
                : dec(x)),
      )
    );
  if (k === 'pairGuard') return obj(v) && range(v.maxSpreadBps, 1, 5000) && range(v.maxAgeSeconds, 30, 180);
  if (k === 'alerts')
    return obj(v) && range(v.largeOrderUsd, 0, Number.MAX_SAFE_INTEGER) && range(v.dailySummaryHourUtc, 0, 23);
  const limits = { feeBps: [0, 1000], amlHoldScore: [0, 100], orderTtlMinutes: [10, 1440], lateDepositDays: [1, 30] };
  return range(v, ...(limits[k] || [0, Number.MAX_SAFE_INTEGER]));
}
async function api(s, req, res, url, path) {
  const m = req.method,
    route = m + ' ' + path,
    write = m !== 'GET',
    pre = path === 'login' || path.startsWith('enroll/');
  const site = req.headers['sec-fetch-site'];
  guard(site ? site === 'same-origin' : !req.headers.origin || req.headers.origin === url.origin, 403, 'cross-site');
  const allowed =
    path === 'orders' ? ['status', 'q', 'cursor', 'limit'] : path === 'audit' ? ['before', 'limit', 'action'] : [];
  guard(
    [...url.searchParams.keys()].every((k) => allowed.includes(k)),
    400,
    'invalid-query',
  );
  const q = url.searchParams;
  let b = {};
  if (write) {
    guard(req.headers['content-type']?.split(';')[0] === 'application/json', 415, 'content-type');
    let raw = '';
    for await (const chunk of req) {
      raw += chunk;
      guard(Buffer.byteLength(raw) <= 16384, 413, 'body-too-large');
    }
    try {
      b = JSON.parse(raw);
    } catch {
      fail(400, 'invalid-json');
    }
    guard(b && typeof b === 'object' && !Array.isArray(b), 400, 'invalid-body');
  }
  if (pre) {
    guard(!req.headers['x-csrf-token'], 403, 'csrf');
    if (path.startsWith('enroll/')) {
      const token = path.slice(7),
        inv = s.invites.get(token);
      guard(inv && inv.expiresAt > s.at, 404, 'not-found');
      const { a, secret } = inv;
      if (m === 'GET') {
        const otpauth = otpauthUri({ account: a.username, secret }),
          matrix = qrMatrix(otpauth);
        return { username: a.username, role: a.role, secret, otpauth, qrPath: qrPath(matrix), qrSize: matrix.size + 8 };
      }
      guard(m === 'POST', 404, 'not-found');
      throttle(s, 'enroll', res);
      keys(b, 'password code');
      const problems = passwordProblems(b.password, a.username);
      guard(!problems.length, 400, 'weak-password', { problems });
      const v = verifyTotp(secret, b.code, s.at);
      guard(v.ok, 401, 'bad-code');
      a.secret = secret;
      a.lastStep = v.step;
      a.pass = sha256Hex(b.password);
      a.disabledAt = null;
      const codes = recoveryCodes();
      a.recovery = new Set(codes.map((c) => sha256Hex(normalizeRecovery(c))));
      s.invites.delete(token);
      purge(s, a);
      return { recoveryCodes: codes };
    }
    guard(m === 'POST', 404, 'not-found');
    keys(b, 'username password code');
    throttle(s, 'login', res);
    const a = s.accounts.get(b.username.trim().toLowerCase());
    if (
      !a ||
      a.disabledAt ||
      a.lockedUntil > s.at ||
      a.pass !== sha256Hex(b.password) ||
      !(validCode(a, b.code, s) || a.recovery.delete(sha256Hex(normalizeRecovery(b.code))))
    ) {
      if (a && a.lockedUntil <= s.at && ++a.failures >= 5) {
        a.lockedUntil = s.at + Math.min(86400000, 900000 * 2 ** a.locks++);
        a.failures = 0;
      }
      s.audit('system', 'login.failed');
      fail(401, 'bad-login');
    }
    a.failures = 0;
    a.locks = 0;
    a.lastSeenAt = s.at;
    const { token, row } = newSession(s, a, req.headers['user-agent']);
    res.setHeader('set-cookie', `__Host-cs_admin=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200`);
    return { admin: adminView(a), csrf: row.csrf };
  }
  const key = sha256Hex((req.headers.cookie || '').match(/(?:^|; )__Host-cs_admin=([\w-]+)/)?.[1] || ''),
    ss = s.sessions.get(key);
  guard(liveSession(s, ss), 401, 'no-session');
  const a = ss.a,
    isOwner = a.role === 'owner';
  ss.seenAt = a.lastSeenAt = s.at;
  const owner = () => guard(isOwner, 403, 'forbidden'),
    step = () => guard(ss.stepUpUntil > s.at, 403, 'step-up-required'),
    credentials = () => {
      guard(b.password && b.code, 403, 'reauth-required');
      guard(sha256Hex(b.password) === a.pass && validCode(a, b.code, s), 401, 'bad-code');
    },
    reauth = () => {
      owner();
      credentials();
    };
  if (write) {
    guard(req.headers['x-csrf-token'] === ss.csrf, 403, 'csrf');
    s.writes.push({ route, keys: Object.keys(b), patch: route === 'PUT settings' ? b.patch : undefined });
  }
  const rows = s.orders.map((d) => d.order),
    held = rows.filter((o) => o.status === 'held');
  if (route === 'GET session')
    return {
      admin: adminView(a),
      csrf: ss.csrf,
      stepUpUntil: ss.stepUpUntil,
      serverTime: s.at,
      network: 'testnet',
      engine: s.engine,
    };
  if (route === 'POST logout') {
    keys(b);
    s.sessions.delete(key);
    res.setHeader('set-cookie', '__Host-cs_admin=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
    return;
  }
  if (route === 'POST step-up') {
    keys(b, 'password code');
    credentials();
    ss.stepUpUntil = s.at + 300000;
    return { stepUpUntil: ss.stepUpUntil };
  }
  if (route === 'GET overview')
    return {
      paused: s.settings.paused,
      engine: s.engine,
      network: 'testnet',
      counts: {
        ...Object.fromEntries(
          ['awaiting_deposit', 'confirming', 'held', 'paying', 'failed'].map((k) => [
            k,
            rows.filter((r) => r.status === k).length,
          ]),
        ),
        paidToday: s.today.paid,
      },
      today: s.today,
      hot,
      health: { rpcOk: 0, rpcTotal: 0, feedsOk: 2, feedsTotal: 2 },
      lists: { ready: { evm: true, solana: true }, sources: 4, addresses: 2847, updatedAt: s.at },
      audit: { ok: true, seq: s.journal.length, hash: sha256Hex(JSON.stringify(s.journal)) },
    };
  if (route === 'POST pause') {
    keys(b, 'paused', 'password code');
    guard(typeof b.paused === 'boolean', 400, 'invalid-body');
    if (!b.paused) {
      reauth();
      guard(s.engine, 409, 'engine-offline');
    }
    s.settings.paused = b.paused;
    return { paused: b.paused };
  }
  if (route === 'GET review') return { orders: held };
  if (route === 'GET orders') {
    let filtered = s.orders
      .toReversed()
      .filter(
        (d) =>
          (!q.get('status') || d.order.status === q.get('status')) &&
          (!q.get('q') ||
            [
              d.order.id,
              d.order.short,
              d.order.recipient,
              d.order.depositAddress,
              ...d.deposits.map((t) => t.tx),
              ...d.transfers.map((t) => t.tx),
            ].includes(q.get('q'))),
      );
    const limit = Number(q.get('limit') || 50);
    guard(Number.isInteger(limit) && limit >= 1 && limit <= 200, 400, 'invalid-limit');
    if (q.get('cursor')) {
      let cur;
      try {
        cur = JSON.parse(Buffer.from(q.get('cursor'), 'base64url'));
      } catch {
        fail(400, 'invalid-cursor');
      }
      const pos = filtered.findIndex((d) => d.order.id === cur.id && d.order.createdAt === cur.createdAt);
      guard(pos !== -1, 400, 'invalid-cursor');
      filtered = filtered.slice(pos + 1);
    }
    const orders = filtered.slice(0, limit).map((d) => d.order),
      last = orders.at(-1);
    return {
      orders,
      next:
        filtered.length > limit
          ? Buffer.from(JSON.stringify({ id: last.id, createdAt: last.createdAt })).toString('base64url')
          : null,
    };
  }
  if (path.startsWith('orders/')) {
    const [, id, sub] = path.split('/'),
      d = s.orders.find((x) => x.order.id === id);
    guard(d, 404, 'not-found');
    if (m === 'GET' && !sub) {
      const { extra, order, ...rest } = d;
      return { ...rest, order: { ...order, ...extra } };
    }
    if (m === 'POST' && sub === 'actions') return orderAct(s, d, b, a, owner, step, reauth);
  }
  if (route === 'GET settings') return { settings: s.settings, assets: assetRows };
  if (route === 'PUT settings') {
    owner();
    step();
    keys(b, 'patch');
    for (const [key, v] of Object.entries(b.patch)) guard(checkSetting(key, v), 400, 'invalid-setting', { key });
    Object.assign(s.settings, b.patch);
    return { settings: s.settings };
  }
  if (route === 'GET treasury')
    return {
      wallets: hot.map((w) => ({
        ...w,
        balances: [{ asset: w.family === 'evm' ? 'ETH' : 'SOL', balance: null, reserve: null }],
      })),
      transfers: s.transfers.slice(0, 50),
      addressBook: s.book,
    };
  if (route === 'POST address-book') {
    reauth();
    keys(b, 'chain address label password code');
    const { chain, address, label } = b;
    const entry = {
      id: ++s.bookSeq,
      chain,
      address,
      label,
      addedBy: a.username,
      addedAt: s.at,
      usableAt: s.at + 86400000,
    };
    s.book.push(entry);
    return { entry };
  }
  if (m === 'DELETE' && path.startsWith('address-book/')) {
    owner();
    keys(b);
    const i = s.book.findIndex((e) => e.id === Number(path.split('/')[1]));
    guard(i >= 0, 404, 'not-found');
    s.book.splice(i, 1);
    return;
  }
  if (route === 'POST withdrawals') {
    reauth();
    keys(b, 'entryId asset amount idempotencyKey password code');
    const existing = s.idempotency.get(b.idempotencyKey);
    if (existing) return { transfer: existing };
    const e = s.book.find((x) => x.id === b.entryId);
    guard(e, 404, 'not-found');
    guard(e.usableAt <= s.at, 409, 'address-locked');
    const transfer = {
      id: s.transfers.length + 1,
      kind: 'withdrawal',
      chain: e.chain,
      asset: b.asset,
      to: e.address,
      amount: b.amount,
      status: 'approved',
      tx: null,
      error: null,
      createdAt: s.at,
    };
    s.idempotency.set(b.idempotencyKey, transfer);
    s.transfers.unshift(transfer);
    return { transfer };
  }
  if (route === 'GET risk')
    return {
      blocklist: s.blocklist,
      sources: [{ name: 'OFAC', count: 2847, updatedAt: s.at, ok: true }],
      flagged: rows.filter((o) => o.amlScore >= s.settings.amlHoldScore),
    };
  if (route === 'POST risk/blocklist') {
    keys(b, 'chain address reason');
    const entry = { ...b, source: 'manual', addedBy: a.username, addedAt: s.at };
    s.blocklist.push(entry);
    return { entry };
  }
  if (route === 'DELETE risk/blocklist') {
    owner();
    keys(b, 'chain address');
    const i = s.blocklist.findIndex((e) => e.chain === b.chain && e.address === b.address);
    guard(i >= 0, 404, 'not-found');
    s.blocklist.splice(i, 1);
    return;
  }
  if (route === 'POST risk/check') {
    keys(b, 'chain address');
    const hit = s.blocklist.find((e) => (e.chain === b.chain || e.chain === '*') && e.address === b.address);
    return {
      screen: {
        score: hit ? 100 : 0,
        band: hit ? 'high' : 'low',
        reasons: hit
          ? [{ code: 'blocklisted', detail: hit.reason, source: 'blocklist', address: b.address, role: 'recipient' }]
          : [],
        providers: [{ name: 'blocklist', ok: true, ms: 1 }],
        complete: true,
        checkedAt: s.at,
      },
    };
  }
  if (route === 'GET health')
    return {
      rpc: [],
      feeds: [
        { source: 'Kraken', ok: true, ageMs: 8000 },
        { source: 'CoinGecko', ok: true, ageMs: 4000 },
      ],
      engine: { running: s.engine, lastTickAt: 0 },
    };
  if (route === 'GET audit')
    return {
      entries: s.journal
        .filter(
          (e) =>
            (!q.get('before') || e.seq < Number(q.get('before'))) && (!q.get('action') || q.get('action') === e.action),
        )
        .slice(0, Number(q.get('limit') || 100)),
      head: { seq: s.journal.length, hash: sha256Hex(JSON.stringify(s.journal)) },
      verified: { ok: true, count: s.journal.length, brokenAt: null },
    };
  const attachment = (name, type, bytes) => {
    res.setHeader('content-type', type);
    res.setHeader('content-disposition', `attachment; filename="${name}"`);
    res.end(bytes);
  };
  if (route === 'POST export/audit.csv') {
    owner();
    keys(b);
    return attachment('audit.csv', 'text/csv', toCsv(['seq', 'at', 'actor', 'action', 'target', 'ip'], s.journal));
  }
  if (route === 'POST export/orders.csv') {
    owner();
    keys(b, 'from to');
    guard(
      Number.isSafeInteger(b.from) && Number.isSafeInteger(b.to) && b.to > b.from && b.to - b.from <= 92 * 86400000,
      400,
      'invalid-range',
    );
    return attachment(
      'orders.csv',
      'text/csv',
      toCsv(
        ['id', 'short', 'status', 'from', 'to', 'send'],
        rows.filter((o) => o.createdAt >= b.from && o.createdAt < b.to),
      ),
    );
  }
  if (route === 'GET team')
    return {
      admins: [...s.accounts.values()]
        .filter((x) => x.pass && (isOwner || x === a))
        .map((x) => ({ ...adminView(x), createdAt: x.createdAt, disabledAt: x.disabledAt, lastSeenAt: x.lastSeenAt })),
    };
  if (route === 'POST team/invite') {
    reauth();
    keys(b, 'username role password code');
    guard(b.role === 'operator', 400, 'invalid-role');
    const username = b.username.trim().toLowerCase(),
      existing = s.accounts.get(username);
    guard(!existing?.pass, 409, 'username-taken');
    return s.issue(existing || s.add(username, 'operator'));
  }
  if (path.startsWith('team/')) {
    const [, id, action] = path.split('/'),
      account = [...s.accounts.values()].find((x) => x.id === Number(id));
    owner();
    guard(account, 404, 'not-found');
    if (m === 'PATCH' && !action) {
      keys(b, 'telegramId');
      guard(b.telegramId === null || /^\d+$/.test(b.telegramId), 400, 'invalid-telegram-id');
      account.telegramId = b.telegramId;
      return { admin: adminView(account) };
    }
    if (m === 'POST') {
      keys(b, 'password code');
      reauth();
      if (action === 'disable') {
        guard(account.role !== 'owner', 403, 'forbidden');
        account.disabledAt = s.at;
        purge(s, account);
        return;
      }
      if (action === 'reset-2fa') {
        purge(s, account);
        account.pass = null;
        account.recovery.clear();
        return s.issue(account);
      }
    }
  }
  if (route === 'GET sessions')
    return {
      sessions: [...s.sessions.values()]
        .filter((r) => liveSession(s, r) && (isOwner || r.a === a))
        .map(({ id, a: acc, ip, agent, createdAt, seenAt }) => ({
          id,
          username: acc.username,
          ip,
          agent,
          createdAt,
          seenAt,
          current: ss.id === id,
        })),
    };
  if (m === 'DELETE' && path.startsWith('sessions/')) {
    keys(b);
    const entry = [...s.sessions].find(([, r]) => r.id === path.slice(9));
    guard(entry, 404, 'not-found');
    guard(isOwner || entry[1].a === a, 403, 'forbidden');
    s.sessions.delete(entry[0]);
    return;
  }
  if (route === 'GET vault') {
    owner();
    return {
      file: 'safe.safe.lol.txt',
      id: 'fixture-vault',
      updatedAt: s.at,
      families: hot.map((w) => ({ family: w.family, hot: w.address, wallets: 2 })),
    };
  }
  if (route === 'POST vault/reveal') {
    reauth();
    keys(b, 'target password code');
    guard(
      b.target === 'mnemonic' ||
        (hot.some((w) => w.family === b.target?.family) && Number.isInteger(b.target.index) && b.target.index >= 0),
      400,
      'invalid-target',
    );
    return { secret: 'Disposable fixture material only' };
  }
  if (route === 'POST vault/download') {
    reauth();
    keys(b, 'password code');
    return attachment('safe.safe.lol.txt', 'application/octet-stream', Buffer.from('fixture encrypted bytes'));
  }
  if (route === 'POST vault/telegram') {
    reauth();
    keys(b, 'password code');
    return;
  }
  if (route === 'POST alerts/test') {
    keys(b);
    return;
  }
  fail(404, 'not-found');
}
async function fixture(t) {
  const s = dataSet();
  s.bookSeq = 0;
  const unexpected = [];
  const server = createServer(async (req, res) => {
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    try {
      const url = new URL(req.url, `http://${req.headers.host}`),
        p = url.pathname;
      if (p === prefix) {
        res.writeHead(308, { location: prefix + '/' });
        res.end();
        return;
      }
      if (req.method === 'GET' && files.has(p)) {
        const [file, type] = files.get(p);
        res.setHeader('content-type', type);
        res.end(await readFile(new URL('../' + file, import.meta.url)));
        return;
      }
      guard(p.startsWith(prefix + '/api/'), 404, 'not-found');
      const path = p.slice(prefix.length + 5);
      const result = await api(s, req, res, url, path);
      if (req.method !== 'GET' && !['login', 'step-up'].includes(path)) s.audit('fixture', path);
      if (res.writableEnded) return;
      if (result === undefined) {
        res.writeHead(204);
        res.end();
      } else {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(result));
      }
    } catch (e) {
      if (!e.status) unexpected.push(e.stack);
      res.writeHead(e.status || 500, { 'content-type': 'application/problem+json' });
      res.end(
        JSON.stringify({
          title: (e.code || 'Fixture error').replaceAll('-', ' '),
          code: e.code || 'fixture-error',
          status: e.status || 500,
          requestId: randomToken(8),
          ...e.extra,
        }),
      );
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    assert.deepEqual(unexpected, []);
  });
  return { s, base: `http://127.0.0.1:${server.address().port}${prefix}/` };
}

let browser;
before(async () => {
  await mkdir(shots, { recursive: true });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});
const btn = (p, name) => p.getByRole('button', { name, exact: true });
const heading = (p, name) => p.getByRole('heading', { name, exact: true });
async function open(t, f, hash = '#/login', width = 1440) {
  const context = await browser.newContext({
    viewport: { width, height: width === 390 ? 844 : 1000 },
    colorScheme: 'light',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  const p = await context.newPage();
  p.setDefaultTimeout(5000);
  const problems = [],
    responses = [],
    diagnostics = [],
    expected = [];
  p.on('pageerror', (e) => problems.push(e.message));
  p.on('console', (m) => {
    if (m.type() !== 'error') return;
    const match = m.text().match(/^Failed to load resource: the server responded with a status of (\d+) /);
    if (match) diagnostics.push([m.location().url, Number(match[1])]);
    else problems.push(m.text());
  });
  p.on('request', (r) => {
    const u = new URL(r.url());
    if (u.origin !== new URL(f.base).origin || !(files.has(u.pathname) || u.pathname.startsWith(prefix + '/api/')))
      problems.push(`${r.method()} ${u.pathname}`);
  });
  p.on('requestfailed', (r) => problems.push(`${r.method()} ${new URL(r.url()).pathname}: ${r.failure()?.errorText}`));
  p.on('response', (r) => {
    if (r.status() >= 400) responses.push([r.url(), r.status()]);
    if (r.headers()['content-security-policy'] !== csp) problems.push('Missing CSP: ' + r.url());
  });
  await context.addInitScript(() => {
    window.cspProblems = [];
    document.addEventListener('securitypolicyviolation', (e) => window.cspProblems.push(e.violatedDirective));
  });
  const allow = (path, status) => expected.push([new URL('api/' + path, f.base).href, status]);
  t.after(async () => {
    try {
      assert.deepEqual(problems, []);
      assert.deepEqual(await p.evaluate(() => window.cspProblems), []);
      assert.deepEqual(responses, expected);
      for (const d of diagnostics)
        assert.ok(
          expected.some((x) => x[0] === d[0] && x[1] === d[1]),
          `Unexpected browser network diagnostic: ${d}`,
        );
      assert.deepEqual(await p.evaluate(() => Object.keys(sessionStorage)), []);
      assert.ok((await p.evaluate(() => Object.keys(localStorage))).every((k) => k === 'coinswap-theme'));
    } finally {
      await context.close();
    }
  });
  await p.goto(f.base + hash);
  return { p, allow, context };
}
async function fit(p) {
  const { scrollWidth, clientWidth } = await p.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  assert.ok(scrollWidth <= clientWidth, `${scrollWidth} > ${clientWidth} on ${new URL(p.url()).hash.split('?')[0]}`);
}
async function shot(p, name) {
  await p.evaluate(() => document.fonts.ready);
  await fit(p);
  await p.screenshot({ path: join(shots, name + '.png') });
}
async function go(p, path, title) {
  await p
    .locator('#nav')
    .getByRole('link', { name: path === 'Review' ? /^Review \d+$/ : path, exact: path !== 'Review' })
    .click();
  await heading(p, title || path).waitFor();
  await fit(p);
}
async function signIn(p, s, username, rec) {
  const a = s.accounts.get(username);
  await p.getByLabel('Username', { exact: true }).fill(username);
  await p.getByLabel('Password', { exact: true }).fill(pass);
  if (rec) {
    await btn(p, 'Use a recovery code').click();
    await p.getByLabel('Recovery code', { exact: true }).fill(rec);
  } else await p.getByLabel('Authenticator code').fill(s.fresh(a));
  await btn(p, 'Sign in').click();
  await heading(p, 'Overview').waitFor();
}
async function confirm(p, s, label, creds = false) {
  const d = p.getByRole('dialog');
  if (creds) {
    await d.getByLabel('Password', { exact: true }).fill(pass);
    await d.getByLabel('Authenticator code').fill(s.fresh(s.accounts.get('alice')));
  }
  await btn(d, label).click();
}
async function qrProof(p) {
  const qr = p.getByRole('img', { name: 'Authenticator QR code' });
  const bytes = await qr.screenshot();
  const frame = await p.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(
      new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' }),
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, 0, 0);
    const { width, height, data } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width, height, data: Array.from(data) };
  }, bytes.toString('base64'));
  const decoded = jsQR(Uint8ClampedArray.from(frame.data), frame.width, frame.height);
  assert.ok(decoded, 'Authenticator QR screenshot must decode');
  assert.equal(decoded.data, await p.getByRole('link', { name: 'Open in authenticator' }).getAttribute('href'));
  return new URL(decoded.data);
}
async function ownerPage(t) {
  const f = await fixture(t);
  f.s.accounts.get('alice').pass = sha256Hex(pass);
  const ui = await open(t, f);
  await signIn(ui.p, f.s, 'alice');
  return { ...f, ...ui };
}

test('owner enrolls with scannable QR, saves recovery codes, and signs in; both overview layouts fit', async (t) => {
  const f = await fixture(t),
    { p, context } = await open(t, f, f.s.ownerInvite.path);
  const uri = await qrProof(p);
  assert.equal(uri.protocol, 'otpauth:');
  await p.getByLabel('New password').fill(pass);
  await p.getByLabel('Repeat password').fill(pass);
  await p.getByLabel('Authenticator code').fill(totpCode(uri.searchParams.get('secret'), Math.floor(f.s.at / 30000)));
  await btn(p, 'Finish enrollment').click();
  await heading(p, 'Recovery codes').waitFor();
  const codes = await p.locator('.codes li').allTextContents();
  assert.equal(new Set(codes).size, 10);
  await btn(p, 'Copy').click();
  const clipboard = await p.evaluate(() => navigator.clipboard.readText());
  assert.ok(clipboard.replaceAll('\r\n', '\n') === codes.join('\n'), 'Clipboard contains all ten recovery codes');
  const [file] = await Promise.all([p.waitForEvent('download'), btn(p, 'Download .txt').click()]);
  assert.equal(file.suggestedFilename(), 'coinswap-recovery-codes.txt');
  assert.equal(await readFile(await file.path(), 'utf8'), codes.join('\n') + '\n');
  await btn(p, 'I saved these').click();
  await signIn(p, f.s, 'alice', codes[0]);
  assert.equal(f.s.accounts.get('alice').recovery.size, 9);
  assert.equal(f.s.invites.size, 0);
  await shot(p, 'overview-1440');
  const [cookie] = await context.cookies();
  assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite === 'Strict');
  await p.setViewportSize({ width: 390, height: 844 });
  await shot(p, 'overview-390');
  assert.equal(await p.locator('#nav').isVisible(), false);
  await btn(p, 'Menu').click();
  await go(p, 'Health');
  await p.getByText('No RPC endpoints connected.', { exact: true }).waitFor();
  await btn(p, 'Dark theme').click();
  assert.equal(await p.locator('html').getAttribute('data-theme'), 'dark');
  await fit(p);
});
test('review actions update queue and permission state; detail preserves notes and tags', async (t) => {
  const { p, s } = await ownerPage(t);
  await go(p, 'Review');
  assert.equal(await p.locator('.review').count(), 2);
  await p.getByText('Large amount', { exact: true }).waitFor();
  await p.getByText('AML score 82').waitFor();
  await shot(p, 'review-1440');
  const [first, second] = s.orders;
  await btn(p.locator('.review').first(), 'Approve').click();
  await confirm(p, s, 'Approve');
  await p.waitForFunction(() => document.querySelectorAll('.review').length === 1);
  assert.equal(first.order.status, 'paying');
  await btn(p, 'Freeze').click();
  await confirm(p, s, 'Freeze');
  await p.getByText('Frozen', { exact: true }).waitFor();
  assert.equal(second.order.frozen, true);
  assert.equal(await btn(p, 'Approve').count(), 0);
  await p.getByRole('link', { name: second.order.short }).click();
  await heading(p, 'Timeline').waitFor();
  await p.getByText('Deposit confirmed', { exact: true }).waitFor();
  const note = '<Desk> & operations: checked the deposit.';
  await p.getByLabel('New note').fill(note);
  await btn(p, 'Add note').click();
  await p.getByText(note, { exact: true }).waitFor();
  assert.equal(second.notes[0].body, note);
  await p.getByLabel('Tags (comma separated)').fill('pending, team-review');
  await Promise.all([
    p.waitForResponse((r) => r.url().endsWith('/actions') && r.status() === 200),
    btn(p, 'Save tags').click(),
  ]);
  assert.deepEqual(second.order.tags, ['pending', 'team-review']);
  await heading(p, 'Timeline').waitFor();
  await shot(p, 'order-detail-1440');
  await btn(p, 'Unfreeze').click();
  await confirm(p, s, 'Unfreeze', true);
  await btn(p, 'Approve').waitFor();
  assert.equal(second.order.frozen, false);
  await p.keyboard.press('/');
  await p.waitForFunction(() => document.activeElement?.name === 'q');
  await p.keyboard.type(first.order.short);
  await Promise.all([
    p.waitForResponse((r) => new URL(r.url()).searchParams.get('q') === first.order.short && r.status() === 200),
    btn(p, 'Search').click(),
  ]);
  await p.getByRole('link', { name: first.order.short }).waitFor();
  await p.getByRole('link', { name: second.order.short }).waitFor({ state: 'detached' });
  assert.equal(await p.getByRole('link', { name: second.order.short }).count(), 0);
});
test('settings retries exactly one changed-key patch after step-up; unpausing reauthenticates independently', async (t) => {
  const { p, s, allow } = await ownerPage(t);
  await go(p, 'Controls');
  await shot(p, 'controls-1440');
  await p.getByLabel('Default fee (bps)').fill('42');
  allow('settings', 403);
  await btn(p, 'Save changes').click();
  await confirm(p, s, 'Verify', true);
  await p.getByText('Settings saved.').waitFor();
  assert.equal(s.settings.feeBps, 42);
  assert.deepEqual(
    s.writes.filter((x) => x.route === 'PUT settings').map((x) => x.patch),
    [{ feeBps: 42 }, { feeBps: 42 }],
  );
  assert.equal(s.writes.filter((x) => x.route === 'POST step-up').length, 1);
  await go(p, 'Overview');
  await p.getByRole('switch', { name: 'Resume swaps' }).click();
  allow('pause', 409);
  await confirm(p, s, 'Resume swaps', true);
  await p.getByText('Chain engine is offline, swaps stay paused.').waitFor();
  assert.equal(s.settings.paused, true);
  s.engine = true;
  await p.getByRole('switch', { name: 'Resume swaps' }).click();
  await confirm(p, s, 'Resume swaps', true);
  await heading(p, 'Swaps live').waitFor();
  await p.getByRole('switch', { name: 'Pause swaps' }).click();
  assert.equal(await p.getByRole('dialog').getByLabel('Password').count(), 0);
  await confirm(p, s, 'Pause swaps');
  await heading(p, 'Swaps paused').waitFor();
});
test('team issues enrollment link and revokes a session; CSV export is a POST download', async (t) => {
  const { p, s, base } = await ownerPage(t),
    op = s.accounts.get('jules');
  newSession(s, op, 'Fixture mobile browser');
  await go(p, 'Sessions');
  await btn(p.locator('.panel').filter({ hasText: 'Fixture mobile browser' }), 'Revoke').click();
  await confirm(p, s, 'Revoke session');
  await p.getByText('Fixture mobile browser').waitFor({ state: 'detached' });
  assert.equal(s.sessions.size, 1);
  await go(p, 'Team');
  await btn(p, 'Invite operator').click();
  await p.getByRole('dialog').getByLabel('Username').fill('rowan');
  await confirm(p, s, 'Invite operator', true);
  await btn(p, 'Copy enrollment link').click();
  const url = await p.evaluate(() => navigator.clipboard.readText());
  assert.ok(url.startsWith(base + '#/enroll/'));
  assert.ok(s.invites.has(url.split('/').at(-1)));
  await go(p, 'Audit');
  await p.getByText('Verified', { exact: true }).waitFor();
  const [csv] = await Promise.all([p.waitForEvent('download'), btn(p, 'Export audit').click()]);
  assert.equal(csv.suggestedFilename(), 'audit.csv');
  assert.match(await readFile(await csv.path(), 'utf8'), /team\/invite/);
  assert.ok(s.writes.some((x) => x.route === 'POST export/audit.csv'));
  await p.goto(url);
  const uri = await qrProof(p);
  assert.match(uri.pathname, /rowan/);
});
test('treasury, risk screening and vault actions collect inline credentials and hide revealed material', async (t) => {
  const { p, s } = await ownerPage(t);
  await go(p, 'Treasury');
  await btn(p, 'Add address').click();
  let d = p.getByRole('dialog');
  await d.getByLabel('Label', { exact: true }).fill('Settlement reserve');
  await d.getByLabel('Chain').fill('ethereum');
  await d.getByLabel('Address', { exact: true }).fill(address);
  await confirm(p, s, 'Add address', true);
  await p.getByText('Locked', { exact: true }).waitFor();
  assert.equal(s.book[0].usableAt - s.book[0].addedAt, 86400000);
  await go(p, 'Risk');
  await btn(p, 'Block address').click();
  d = p.getByRole('dialog');
  await d.getByLabel('Chain').fill('ethereum');
  await d.getByLabel('Address', { exact: true }).fill(recipient);
  await d.getByLabel('Reason').fill('Manual review');
  await confirm(p, s, 'Block address');
  await heading(p, 'Manual review').waitFor();
  await p.getByLabel('Chain', { exact: true }).fill('ethereum');
  await p.getByLabel('Address', { exact: true }).fill(recipient);
  await btn(p, 'Check address').click();
  await p.getByText('Score 100', { exact: true }).waitFor();
  await go(p, 'Vault');
  await p.clock.install();
  await btn(p, 'Reveal seed').click();
  await confirm(p, s, 'Reveal seed', true);
  await p.getByText('Disposable fixture material only').waitFor();
  await p.clock.fastForward(60001);
  assert.equal(await p.getByText('Disposable fixture material only').count(), 0);
  await btn(p, 'Download vault').click();
  const [file] = await Promise.all([p.waitForEvent('download'), confirm(p, s, 'Download vault', true)]);
  assert.equal(file.suggestedFilename(), 'safe.safe.lol.txt');
  await btn(p, 'Send to Telegram').click();
  await confirm(p, s, 'Send to Telegram', true);
  await p.getByText('Vault delivered to Telegram.').waitFor();
});
test('operator cannot see owner actions; all permitted pages fit on phone and idle expiry returns to login', async (t) => {
  const f = await fixture(t),
    { s } = f,
    { p, allow } = await open(t, f, '#/login', 390);
  await signIn(p, s, 'jules');
  assert.equal(await p.locator('#nav a[href="#/vault"]').count(), 0);
  assert.equal(await p.getByRole('switch').count(), 0);
  for (const [path, title] of [
    ['controls', 'Controls'],
    ['team', 'Team'],
    ['orders', 'Orders'],
    ['audit', 'Audit'],
    ['treasury', 'Treasury'],
    ['risk', 'Risk'],
    ['health', 'Health'],
    ['review', 'Review'],
    ['sessions', 'Sessions'],
    ['orders/' + s.orders[0].order.id, 'Order ' + s.orders[0].order.short],
  ]) {
    await p.goto(f.base + '#/' + path);
    await heading(p, title).waitFor();
    await fit(p);
    for (const name of [
      'Save changes',
      'Invite operator',
      'Export audit',
      'Export orders',
      'Add address',
      'Remove entry',
      'Edit Telegram ID',
    ])
      assert.equal(await btn(p, name).count(), 0, name);
  }
  await p.goto(f.base + '#/vault');
  await heading(p, 'Cannot open this page').waitFor();
  assert.equal(await btn(p, 'Reveal seed').count(), 0);
  s.at += 1800000;
  allow('session', 401);
  await p.goto(f.base + '#/sessions');
  await heading(p, 'Sign in').waitFor();
  assert.ok(p.url().endsWith('#/login'));
  assert.equal(await p.locator('#nav a').count(), 0);
});
test('fixture rejects missing CSRF, cross-site writes, absent re-auth and out-of-role access', async (t) => {
  const { base, s } = await fixture(t);
  const a = s.accounts.get('jules'),
    credentials = { username: a.username, password: pass, code: s.fresh(a) };
  const post = (path, b, headers = {}) =>
    fetch(base + 'api/' + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(b),
    });
  const problem = async (r, status, code) => {
    assert.equal(r.status, status);
    assert.equal(r.headers.get('content-type'), 'application/problem+json');
    const data = await r.json();
    assert.equal(data.code, code);
    assert.equal(data.status, status);
    assert.ok(data.requestId);
  };
  await problem(await post('login', credentials, { 'sec-fetch-site': 'cross-site' }), 403, 'cross-site');
  const logged = await post('login', credentials),
    cookie = logged.headers.get('set-cookie').split(';')[0],
    { csrf } = await logged.json();
  await problem(await post('pause', { paused: true }, { cookie }), 403, 'csrf');
  await problem(await post('vault/reveal', { target: 'mnemonic' }, { cookie, 'x-csrf-token': csrf }), 403, 'forbidden');
  const { token, row } = newSession(s, s.accounts.get('alice'), 'test');
  const ownerHeaders = { cookie: `__Host-cs_admin=${token}`, 'x-csrf-token': row.csrf };
  await problem(
    await post('team/invite', { username: 'rowan', role: 'operator' }, ownerHeaders),
    403,
    'reauth-required',
  );
  await problem(await post('login', credentials), 401, 'bad-login');
});
