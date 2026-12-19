import { h, icon, svgNode, link, button, copyButton, field, password, code, form, download, notice } from './main.js';

const page = (title, sub, ...body) =>
  h('div', 'page', h('header', 'page-title', h('h1', '', title), sub && h('p', 'muted', sub)), body);
const panel = (title, ...body) => h('section', 'panel', h('h2', '', title), body);
const chips = (...children) => h('div', 'actions', children);
const chip = (label, cls = '') => h('span', `chip ${cls}`, label);
const p = (text) => h('p', 'muted', text);
const mono = (value) => h('span', 'mono', value ?? '—');
const val = (value, label) =>
  value == null || value === ''
    ? mono('—')
    : h('span', 'value', mono(value), copyButton(value, label ? `Copy ${label}` : 'Copy value'));
const pair = (label, value) => h('div', 'pair', h('dt', '', label), h('dd', '', value));
const facts = (...rows) => h('dl', 'facts', rows);
const list = (items, render, empty) => (items.length ? items.map(render) : p(empty));
const cap = (s) =>
  String(s ?? '')
    .replace(/[_-]/g, ' ')
    .replace(/^./, (c) => c.toUpperCase());
const date = (ms) =>
  ms
    ? new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(ms) + ' UTC'
    : '—';
const dollars = (c) => {
  if (c == null) return '—';
  const n = BigInt(c),
    a = n < 0n ? -n : n;
  return `${n < 0n ? '-' : ''}$${(a / 100n).toLocaleString('en-US')}.${String(a % 100n).padStart(2, '0')}`;
};
const status = {
  awaiting_deposit: 'Waiting',
  confirming: 'Confirming',
  held: 'Held',
  paying: 'Sending',
  paid: 'Paid',
  refunding: 'Refunding',
  refunded: 'Refunded',
  expired: 'Expired',
  failed: 'Failed',
};
const reasons = {
  large_amount: 'Large amount',
  owner_approval: 'Needs owner',
  sanctioned: 'Sanctioned',
  blocklisted: 'Blocklisted',
  hot_reserve: 'Hot wallet low',
  hot_unknown: 'Balance unknown',
  aml_unavailable: 'Screening incomplete',
  late_deposit: 'Late deposit',
  no_price: 'No price',
  price_guard: 'Price guard',
  out_of_limits: 'Outside limits',
  pair_disabled: 'Pair off',
  paused: 'Paused',
  manual: 'Manual hold',
};
const state = (o) =>
  chip(
    o.frozen ? 'Frozen' : status[o.status],
    o.frozen || o.status === 'failed' ? 'danger' : o.status === 'held' ? 'warn' : '',
  );
const holds = (o) =>
  o.holdReasons.map((r) =>
    chip(r === 'aml_score' ? `AML score ${o.amlScore ?? 'unknown'}` : reasons[r] || cap(r), 'plain'),
  );
const orderHref = (o) => `#/orders/${encodeURIComponent(o.id)}`;
const orderLink = (o) => link(o.short, orderHref(o), 'mono ref');
const orderRow = (o) =>
  h('div', 'list-row', orderLink(o), h('strong', '', `${o.from} → ${o.to}`), val(o.send, 'send amount'), state(o));
const snapshot = (v) => (typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v ?? '—'));
function details(data) {
  return facts(Object.entries(data || {}).map(([key, value]) => pair(cap(key), mono(snapshot(value)))));
}

export function login(ctx) {
  const c = code();
  let recovery = false;
  const swap = button(
    'Use a recovery code',
    () => {
      recovery = !recovery;
      const fresh = recovery ? field('Recovery code', 'code', { autocomplete: 'one-time-code' }) : code();
      c.replaceChildren(...fresh.childNodes);
      swap.textContent = recovery ? 'Use an authenticator code' : 'Use a recovery code';
      c.querySelector('input').focus();
    },
    'text-button',
  );
  return h(
    'section',
    'auth panel',
    icon('shield-lock'),
    h('h1', '', 'Sign in'),
    p('Access your Coinswap workspace.'),
    form(
      'Sign in',
      async (data) => ctx.signedIn(await ctx.api('login', 'POST', data)),
      field('Username', 'username', { autocomplete: 'username' }),
      password(),
      c,
      swap,
    ),
  );
}
export async function enroll(ctx, token) {
  const path = `enroll/${encodeURIComponent(token)}`,
    info = await ctx.api(path);
  const svg = svgNode('svg'),
    pathNode = svgNode('path');
  svg.setAttribute('viewBox', `0 0 ${info.qrSize} ${info.qrSize}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Authenticator QR code');
  svg.setAttribute('class', 'qr');
  svg.setAttribute('shape-rendering', 'crispEdges');
  pathNode.setAttribute('d', info.qrPath);
  svg.append(pathNode);
  const root = h(
    'section',
    'auth panel enroll',
    h('h1', '', 'Set up your account'),
    p(`${info.username} · ${cap(info.role)}`),
    svg,
    p('Scan with your authenticator, or enter this setup key.'),
    val(info.secret, 'setup key'),
    /^otpauth:\/\/totp\//.test(info.otpauth) && link('Open in authenticator', info.otpauth),
  );
  root.append(
    form(
      'Finish enrollment',
      async ({ password, again, code }) => {
        if (password !== again) throw new Error('The passwords do not match.');
        const { recoveryCodes } = await ctx.api(path, 'POST', { password, code });
        const text = recoveryCodes.join('\n');
        root.replaceChildren(
          h('h1', '', 'Recovery codes'),
          p('Keep these codes somewhere safe. Each code can be used once instead of an authenticator code.'),
          h(
            'ol',
            'codes',
            recoveryCodes.map((c) => h('li', 'mono', c)),
          ),
          chips(
            button('Copy', async () => {
              await navigator.clipboard.writeText(text);
              notice('Recovery codes copied.');
            }),
            button('Download .txt', () =>
              download(new Blob([text + '\n'], { type: 'text/plain' }), 'coinswap-recovery-codes.txt'),
            ),
          ),
          button('I saved these', () => location.replace('#/login'), 'primary'),
        );
      },
      password('New password', 'password', true),
      password('Repeat password', 'again', true),
      code(),
    ),
  );
  return root;
}
async function overview(ctx, { overview: o }) {
  const switcher = button(
    [icon(o.paused ? 'player-play' : 'player-pause'), o.paused ? 'Resume swaps' : 'Pause swaps'],
    async () => {
      const creds = await ctx.ask({
        title: o.paused ? 'Resume swaps' : 'Pause swaps',
        message: o.paused
          ? 'Allow new orders when the chain engine is running.'
          : 'New orders will stop until an owner resumes swaps.',
        credentials: o.paused,
      });
      await ctx.api('pause', 'POST', { paused: !o.paused, ...creds });
      await ctx.refresh();
    },
  );
  switcher.setAttribute('role', 'switch');
  switcher.setAttribute('aria-checked', String(!o.paused));
  const lane = (label, count, target) =>
    link([h('span', '', label), h('b', 'mono', count), icon('chevron-right')], target, 'lane');
  return page(
    'Overview',
    null,
    h(
      'div',
      'dispatch',
      h(
        'div',
        'dispatch-title',
        h('span', 'emblem', icon('arrows-exchange-2')),
        h(
          'div',
          '',
          h('h2', '', `Swaps ${o.paused ? 'paused' : 'live'}`),
          p(o.engine ? 'Chain engine is running.' : 'Chain engine is offline.'),
        ),
      ),
      (!o.paused || ctx.owner) && switcher,
    ),
    h(
      'section',
      'ledger',
      h('div', 'section-head', h('h2', '', 'Today'), h('small', '', 'UTC')),
      h(
        'div',
        'metrics',
        [
          ['Settled volume', dollars(o.today.volumeCents)],
          ['Fees collected', dollars(o.today.feesCents)],
          ['Paid orders', o.today.paid],
        ].map(([l, v]) => h('div', 'metric', h('span', 'muted', l), val(v, l))),
      ),
    ),
    h(
      'div',
      'columns',
      panel(
        'Order queue',
        lane('In review', o.counts.held, '#/review'),
        [
          ['awaiting_deposit', 'Waiting'],
          ['confirming', 'Confirming'],
          ['paying', 'Sending'],
          ['failed', 'Failed'],
        ].map(([k, l]) => lane(l, o.counts[k], `#/orders?status=${k}`)),
      ),
      panel(
        'Readiness',
        facts(
          pair('EVM screening', chip(o.lists.ready.evm ? 'Ready' : 'Not ready')),
          pair('Solana screening', chip(o.lists.ready.solana ? 'Ready' : 'Not ready')),
          pair(
            'List coverage',
            mono(`${o.lists.sources} sources · ${o.lists.addresses.toLocaleString('en-US')} addresses`),
          ),
          pair('Price feeds', mono(`${o.health.feedsOk} / ${o.health.feedsTotal}`)),
          pair(
            'Audit chain',
            link(chip(o.audit.ok ? 'Verified' : 'Check failed', o.audit.ok ? '' : 'danger'), '#/audit'),
          ),
        ),
      ),
    ),
    panel(
      'Hot wallet addresses',
      list(
        o.hot,
        (w) => h('div', 'wallet-row', h('strong', '', cap(w.family)), val(w.address, 'hot wallet address')),
        'No hot wallets available.',
      ),
    ),
  );
}
const positive = (s) => s != null && /[1-9]/.test(s);
function actions(ctx, o, limit, detail) {
  const bar = chips();
  const blocked = o.holdReasons.some((r) => ['sanctioned', 'blocklisted'].includes(r));
  const canSettle =
    ctx.owner ||
    (!o.holdReasons.includes('owner_approval') &&
      o.receiveCents != null &&
      BigInt(o.receiveCents) < BigInt(limit) * 100n);
  const add = (action, label, fields = [], credentials = false) =>
    bar.append(
      button(
        label,
        async () => {
          const extra = await ctx.ask({
            title: label,
            message: `${o.short} · ${o.from} → ${o.to}`,
            fields: fields.map((fn) => fn()),
            credentials,
          });
          if (!extra.refundAddress) delete extra.refundAddress;
          await ctx.api(`orders/${encodeURIComponent(o.id)}/actions`, 'POST', { action, ...extra });
          await ctx.refresh();
        },
        action === 'approve' ? 'primary' : '',
      ),
    );
  if (o.frozen) {
    if (ctx.owner) add('unfreeze', 'Unfreeze', [], true);
    return bar;
  }
  if (o.status === 'held' && canSettle && !blocked && positive(o.received) && positive(o.receive))
    add('approve', 'Approve');
  if (
    ['held', 'failed'].includes(o.status) &&
    canSettle &&
    positive(o.received) &&
    (ctx.owner || !detail || o.refundAddress)
  )
    add(
      'refund',
      'Refund',
      ctx.owner
        ? [
            () =>
              field('Refund address (customer address if blank)', 'refundAddress', {
                required: false,
                value: o.refundAddress || '',
              }),
          ]
        : [],
    );
  if (
    o.status === 'failed' &&
    detail?.transfers.findLast((t) => ['refund', 'payout'].includes(t.kind))?.kind === 'payout' &&
    canSettle
  )
    add('retry', 'Retry payout');
  const pending =
    !['paid', 'expired', 'refunded'].includes(o.status) &&
    (!['paying', 'refunding'].includes(o.status) ||
      detail?.transfers.some((t) => t.status === 'approved' && ['payout', 'refund'].includes(t.kind)));
  const reason = () => field('Reason (optional)', 'reason', { required: false, maxLength: 2000 });
  if (pending && o.status !== 'held') add('hold', 'Hold', [reason]);
  if (pending) add('freeze', 'Freeze', [reason]);
  return bar;
}
async function review(ctx) {
  const [{ orders }, { settings }] = await Promise.all([ctx.api('review'), ctx.api('settings')]);
  return page(
    'Review',
    `${orders.length} held ${orders.length === 1 ? 'order' : 'orders'} · Oldest first`,
    list(
      orders,
      (o) =>
        h(
          'article',
          'review panel',
          h('div', 'section-head', orderLink(o), state(o)),
          h('h2', '', `${o.from} → ${o.to}`),
          h(
            'div',
            'trade',
            h('div', '', h('small', '', 'Received'), val(`${o.received ?? '—'} ${o.from}`)),
            icon('arrow-right'),
            h('div', '', h('small', '', 'Payout'), val(`${o.receive ?? '—'} ${o.to}`)),
          ),
          chips(holds(o)),
          actions(ctx, o, settings.approvalLimitUsd),
        ),
      'No orders are waiting for review.',
    ),
  );
}
function transfers(rows) {
  return list(
    rows,
    (t) =>
      h(
        'article',
        'record',
        h('h3', '', cap(t.kind)),
        facts(
          pair('Amount', val(`${t.amount} ${t.asset}`)),
          pair('Status', chip(cap(t.status))),
          pair('Chain', t.chain),
          pair('Destination', val(t.to)),
          pair('Transaction', val(t.tx)),
          pair('Created', date(t.createdAt)),
          t.error && pair('Error', t.error),
        ),
      ),
    'No transfers recorded.',
  );
}
async function orderDetail(ctx, id) {
  const base = `orders/${encodeURIComponent(id)}`;
  const [d, { settings }] = await Promise.all([ctx.api(base), ctx.api('settings')]);
  const o = d.order;
  const act = async (data) => {
    await ctx.api(base + '/actions', 'POST', data);
    await ctx.refresh();
  };
  return page(
    `Order ${o.short}`,
    null,
    link('Back to orders', '#/orders'),
    h(
      'section',
      'panel',
      h('div', 'section-head', h('h2', '', `${o.from} → ${o.to}`), state(o)),
      chips(holds(o)),
      h(
        'div',
        'settlement-strip',
        [
          ['Send', `${o.send} ${o.from}`],
          ['Received', o.received && `${o.received} ${o.from}`],
          ['Payout', o.receive && `${o.receive} ${o.to}`],
        ].map(([label, v]) => h('div', '', h('small', '', label), val(v, label))),
      ),
      facts(
        pair('Recipient', val(o.recipient, 'recipient')),
        pair('Payout value', val(dollars(o.receiveCents), 'payout value')),
      ),
      h(
        'details',
        'record',
        h('summary', '', 'Addresses and pricing'),
        facts(
          ...[
            ['Order ID', o.id],
            ['Destination tag', o.tag],
            ['Deposit chain', o.depositChain],
            ['Deposit address', o.depositAddress],
            ['Refund address', o.refundAddress],
            ['Fee', o.fee],
            ['Network fee', o.networkFee],
            ['Rate', o.rate],
            ['Pricing basis', o.basis],
          ].map(([label, v]) => pair(label, val(v, label))),
          pair('Created', date(o.createdAt)),
          pair('Updated', date(o.updatedAt)),
          pair('Expires', date(o.expiresAt)),
        ),
        h('h3', '', 'Estimate'),
        details(o.estimate),
        o.aml && [h('h3', '', 'AML screening'), details(o.aml)],
      ),
      actions(ctx, o, settings.approvalLimitUsd, d),
    ),
    h(
      'div',
      'columns',
      panel(
        'Timeline',
        h(
          'ol',
          'timeline',
          list(
            d.events,
            (e) =>
              h(
                'li',
                '',
                h('strong', '', cap(e.kind)),
                h('small', '', `${date(e.at)} · ${e.actor}`),
                Object.keys(e.data || {}).length > 0 && details(e.data),
              ),
            'No events recorded.',
          ),
        ),
      ),
      panel(
        'Notes',
        list(
          d.notes,
          (n) => h('article', 'record', h('small', '', `${n.admin} · ${date(n.at)}`), h('p', 'note', n.body)),
          'No notes yet.',
        ),
        form(
          'Add note',
          ({ note }) => act({ action: 'note', note }),
          field('New note', 'note', { multiline: true, maxLength: 2000 }),
        ),
      ),
    ),
    panel(
      'Tags',
      form(
        'Save tags',
        ({ tags }) =>
          act({
            action: 'tags',
            tags: tags
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean),
          }),
        field('Tags (comma separated)', 'tags', { value: o.tags.join(', '), required: false }),
      ),
    ),
    panel(
      'Deposits',
      list(
        d.deposits,
        (x) =>
          h(
            'article',
            'record',
            h('h3', '', x.chain),
            facts(
              ...[
                ['Transaction', x.tx],
                ['Reference', x.ref],
                ['Sender', x.sender],
                ['Amount', `${x.amount} ${x.asset}`],
                ['Block', x.block],
                ['Confirmations', x.confirmations],
              ].map(([k, v]) => pair(k, val(v))),
              pair('Status', chip(cap(x.status))),
              pair('Seen', date(x.seenAt)),
              pair('Evidence', x.evidence.join(', ') || 'None'),
            ),
          ),
        'No deposits recorded.',
      ),
    ),
    panel('Transfers', transfers(d.transfers)),
  );
}
async function orders(ctx, { id, query }) {
  if (id) return orderDetail(ctx, id);
  const params = new URLSearchParams();
  for (const k of ['q', 'status', 'cursor']) if (query.get(k)) params.set(k, query.get(k));
  const { orders, next } = await ctx.api(`orders?${params}`);
  const f = form(
    'Search',
    (data) => {
      location.hash = '/orders?' + new URLSearchParams(data);
    },
    field('Find an order', 'q', {
      value: params.get('q') || '',
      placeholder: 'Order ID, address or transaction',
      required: false,
    }),
    field('Status', 'status', {
      choices: [['', 'All statuses'], ...Object.entries(status)],
      required: false,
      value: params.get('status') || '',
    }),
  );
  f.classList.add('search-form');
  if (query.get('focus') === 'search') requestAnimationFrame(() => f.elements.q.focus());
  const today = new Date().toISOString().slice(0, 10);
  const csv = () =>
    button('Export orders', async () => {
      const { from, to } = await ctx.ask({
        title: 'Export orders',
        message: 'Choose up to 92 UTC days.',
        fields: [
          field('From', 'from', { type: 'date', value: today }),
          field('Through', 'to', { type: 'date', value: today }),
        ],
      });
      const start = Date.parse(from),
        end = Date.parse(to) + 86400000;
      if (end <= start || end - start > 92 * 86400000) throw new Error('Select between 1 and 92 days.');
      download(await ctx.api('export/orders.csv', 'POST', { from: start, to: end }, true), 'orders.csv');
    });
  if (next) params.set('cursor', next);
  return page(
    'Orders',
    null,
    f,
    panel(
      'Order register',
      list(orders, orderRow, 'No matching orders.'),
      next && link('Next orders', `#/orders?${params}`),
    ),
    ctx.owner && csv(),
  );
}

// Settings are whole top-level values in C11, including the nested pair guard and alerts.
// Read controls on submit; untouched dictionaries never overwrite someone else's edits.
async function controls(ctx) {
  const { settings: s, assets } = await ctx.api('settings'),
    readers = {},
    disabled = !ctx.owner;
  const labelFor = {
    feeBps: 'Default fee (bps)',
    holdAboveUsd: 'Hold at or above (USD)',
    approvalLimitUsd: 'Owner approval at or above (USD)',
    amlHoldScore: 'Hold score',
    amlFailClosed: 'Hold if screening is incomplete',
    amlFreezeOnSanctions: 'Freeze sanctioned orders',
    orderTtlMinutes: 'Order lifetime (minutes)',
    lateDepositDays: 'Late deposit window (days)',
    maxSpreadBps: 'Maximum spread (bps)',
    maxAgeSeconds: 'Maximum price age (seconds)',
    dailySummaryHourUtc: 'Daily summary hour (UTC)',
    largeOrderUsd: 'Large order alert (USD)',
  };
  const scalar = (key, min, max, parent) => {
    const value = parent ? s[parent][key] : s[key],
      bool = typeof value === 'boolean';
    const f = field(labelFor[key], key, {
      type: bool ? 'checkbox' : 'number',
      value: bool ? undefined : value,
      checked: bool ? value : undefined,
      min,
      max,
      disabled,
      required: !bool,
    });
    const input = f.querySelector('input');
    const read = () => (bool ? input.checked : input.valueAsNumber);
    if (parent) {
      const previous = readers[parent] || (() => ({ ...s[parent] }));
      readers[parent] = () => ({ ...previous(), [key]: read() });
    } else readers[key] = read;
    return f;
  };
  const symbols = assets.map((a) => a.key),
    pairs = symbols.flatMap((a) => symbols.filter((b) => b !== a).map((b) => `${a}>${b}`));
  function dictionary(key, keyLabel, choices, columns) {
    const rows = h('div', 'map-rows'),
      entries = new Map();
    const add = (k = '', v = '') => {
      const select = field(keyLabel, 'key', {
        choices: choices ? [['', 'Choose…'], ...choices] : undefined,
        value: k,
        disabled,
      });
      const inputs = columns.map(([name, label, type]) =>
        field(label, name, {
          type: type === 'int' ? 'number' : 'text',
          min: type === 'int' ? 0 : undefined,
          required: key !== 'limits',
          value: columns.length === 1 ? v : (v[name] ?? ''),
          disabled,
        }),
      );
      const row = h('div', 'map-row', select, inputs);
      entries.set(row, () => {
        const vals = inputs.map((f, i) => {
          const x = f.querySelector('input').value.trim();
          return columns[i][2] === 'int' ? Number(x) : x || null;
        });
        return [
          select.lastChild.value.trim(),
          columns.length === 1 ? vals[0] : Object.fromEntries(columns.map(([n], i) => [n, vals[i]])),
        ];
      });
      if (!disabled)
        row.append(
          button(
            'Remove',
            () => {
              entries.delete(row);
              row.remove();
            },
            'quiet',
          ),
        );
      rows.append(row);
    };
    Object.entries(s[key]).forEach(([k, v]) => add(k, v));
    readers[key] = () => {
      const values = [...entries.values()].map((read) => read());
      if (new Set(values.map(([k]) => k)).size !== values.length)
        throw new Error(`Duplicate ${keyLabel.toLowerCase()}.`);
      return Object.fromEntries(values);
    };
    return h(
      'div',
      'mapping',
      rows,
      !disabled && button(`Add ${keyLabel.toLowerCase()}`, () => add()),
      disabled && !entries.size && p('None configured.'),
    );
  }
  const csv = (label, key) => {
    const f = field(label, key, { value: s[key].join(', '), required: false, disabled });
    readers[key] = () =>
      f.lastChild.value
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    return f;
  };
  const group = (title, description, ...items) =>
    h('section', 'settings-row', h('div', '', h('h2', '', title), p(description)), h('div', 'setting-fields', items));
  const sections = [
    group('Fees', 'Applied unless a pair has its own rate.', scalar('feeBps', 0, 1000)),
    group(
      'Pair fees',
      'Override the default for a direction.',
      dictionary('pairFeeBps', 'Pair', pairs, [['fee', 'Fee (bps)', 'int']]),
    ),
    group(
      'Limits',
      'Minimum and maximum per sending asset.',
      dictionary('limits', 'Asset', symbols, [
        ['min', 'Minimum'],
        ['max', 'Maximum'],
      ]),
    ),
    group(
      'Network fees',
      'Deducted from payouts in asset units.',
      dictionary('networkFee', 'Asset', symbols, [['fee', 'Network fee']]),
    ),
    group(
      'Review thresholds',
      'Route larger payouts to review.',
      scalar('holdAboveUsd', 0),
      scalar('approvalLimitUsd', 0),
    ),
    group(
      'Hot reserves',
      'Keep this balance after pending payouts.',
      dictionary('hotReserve', 'Asset', symbols, [['reserve', 'Reserve']]),
    ),
    group(
      'AML screening',
      'Decide which results need review.',
      scalar('amlHoldScore', 0, 100),
      scalar('amlFailClosed'),
      scalar('amlFreezeOnSanctions'),
    ),
    group(
      'Timing',
      'Set expiry and late deposit handling.',
      scalar('orderTtlMinutes', 10, 1440),
      scalar('lateDepositDays', 1, 30),
    ),
    group(
      'Confirmations',
      'Required blocks per chain.',
      dictionary('confirmations', 'Chain', null, [['blocks', 'Blocks', 'int']]),
    ),
    group(
      'Pair guard',
      'Reject prices outside these bounds.',
      scalar('maxSpreadBps', 1, 5000, 'pairGuard'),
      scalar('maxAgeSeconds', 30, 180, 'pairGuard'),
    ),
    group(
      'Disabled routes',
      'Separate assets or FROM>TO pairs with commas.',
      csv('Disabled assets', 'disabledAssets'),
      csv('Disabled pairs', 'disabledPairs'),
    ),
    group(
      'Alerts',
      'Threshold and time for Telegram delivery.',
      scalar('largeOrderUsd', 0, undefined, 'alerts'),
      scalar('dailySummaryHourUtc', 0, 23, 'alerts'),
    ),
  ];
  const editor = ctx.owner
    ? form(
        'Save changes',
        async () => {
          const patch = {};
          for (const [key, read] of Object.entries(readers)) {
            const value = read();
            if (JSON.stringify(value) !== JSON.stringify(s[key])) patch[key] = value;
          }
          if (!Object.keys(patch).length) {
            notice('No changes to save.');
            return;
          }
          await ctx.api('settings', 'PUT', { patch });
          await ctx.refresh();
          notice('Settings saved.');
        },
        sections,
      )
    : h('div', 'form', sections);
  editor.classList.add('settings');
  return page(
    'Controls',
    ctx.owner ? 'Changes apply together when you save.' : 'View only. Only an owner can change settings.',
    editor,
    ctx.owner &&
      button('Test Telegram alert', async () => {
        await ctx.api('alerts/test', 'POST');
        notice('Test alert delivered.');
      }),
  );
}
const mutate = async (ctx, path, method, body) => {
  await ctx.api(path, method, body);
  await ctx.refresh();
};
const addressFields = () => [field('Chain', 'chain'), field('Address', 'address')];
function operation(
  ctx,
  label,
  path,
  { method = 'POST', fields = () => [], body = {}, credentials = false, message } = {},
) {
  return button(label, async () =>
    mutate(ctx, path, method, {
      ...body,
      ...(await ctx.ask({ title: label, message, fields: fields(), credentials })),
    }),
  );
}
async function treasury(ctx) {
  const { wallets, transfers: tx, addressBook } = await ctx.api('treasury');
  return page(
    'Treasury',
    null,
    panel(
      'Hot wallets',
      list(
        wallets,
        (w) =>
          h(
            'article',
            'record',
            h('h3', '', cap(w.family)),
            val(w.address),
            facts(
              list(
                w.balances,
                (b) =>
                  pair(
                    b.asset,
                    h('div', '', val(b.balance, 'balance'), h('small', '', `Reserve: ${b.reserve ?? 'Unknown'}`)),
                  ),
                'No balances reported.',
              ),
            ),
          ),
        'No hot wallets configured.',
      ),
    ),
    panel(
      'Address book',
      list(
        addressBook,
        (e) =>
          h(
            'article',
            'record',
            h('div', 'section-head', h('h3', '', e.label), chip(e.usableAt > Date.now() ? 'Locked' : 'Available')),
            val(e.address),
            p(`${e.chain} · Available ${date(e.usableAt)}`),
            ctx.owner &&
              chips(
                e.usableAt <= Date.now() &&
                  button('Withdraw', async () => {
                    const data = await ctx.ask({
                      title: 'Withdraw',
                      message: `Send to ${e.label}: ${e.address}`,
                      credentials: true,
                      fields: [field('Asset', 'asset'), field('Amount', 'amount')],
                    });
                    await mutate(ctx, 'withdrawals', 'POST', {
                      entryId: e.id,
                      idempotencyKey: crypto.randomUUID(),
                      ...data,
                    });
                  }),
                operation(ctx, 'Remove address', `address-book/${encodeURIComponent(e.id)}`, {
                  method: 'DELETE',
                  message: e.label,
                }),
              ),
          ),
        'No withdrawal addresses saved.',
      ),
      ctx.owner &&
        operation(ctx, 'Add address', 'address-book', {
          fields: () => [field('Label', 'label'), ...addressFields()],
          credentials: true,
          message: 'New addresses unlock after 24 hours.',
        }),
    ),
    panel('Latest transfers', transfers(tx)),
  );
}
async function risk(ctx) {
  const { blocklist, sources, flagged } = await ctx.api('risk'),
    result = h('div', '');
  return page(
    'Risk',
    null,
    panel(
      'Screen an address',
      form(
        'Check address',
        async (data) => {
          const { screen: s } = await ctx.api('risk/check', 'POST', data);
          result.replaceChildren(
            h('h3', '', 'Screening result'),
            chips(
              chip(`${cap(s.band)} risk`),
              chip(`Score ${s.score}`),
              chip(s.complete ? 'Complete' : 'Screening incomplete'),
            ),
            list(s.reasons, (r) => p(`${r.detail} · ${r.source}`), 'No reasons reported.'),
          );
        },
        addressFields(),
      ),
      result,
    ),
    panel(
      'Blocklist',
      list(
        blocklist,
        (e) =>
          h(
            'article',
            'record',
            h('h3', '', e.reason),
            val(e.address),
            p(`${e.chain} · ${e.source} · ${date(e.addedAt)}`),
            ctx.owner &&
              operation(ctx, 'Remove entry', 'risk/blocklist', {
                method: 'DELETE',
                body: { chain: e.chain, address: e.address },
                message: e.address,
              }),
          ),
        'No blocked addresses.',
      ),
      operation(ctx, 'Block address', 'risk/blocklist', {
        fields: () => [...addressFields(), field('Reason', 'reason')],
      }),
    ),
    panel(
      'List sources',
      list(
        sources,
        (s) =>
          h(
            'div',
            'list-row',
            h('strong', '', s.name),
            val(s.count),
            chip(s.ok ? 'Ready' : 'Unavailable'),
            date(s.updatedAt),
          ),
        'No list sources loaded.',
      ),
    ),
    panel('Flagged orders', list(flagged, orderRow, 'No flagged orders.')),
  );
}
async function health(ctx) {
  const { rpc, feeds, engine } = await ctx.api('health');
  return page(
    'Health',
    null,
    panel(
      'Chain engine',
      facts(pair('Status', chip(engine.running ? 'Running' : 'Offline')), pair('Last tick', date(engine.lastTickAt))),
    ),
    panel(
      'RPC endpoints',
      list(
        rpc,
        (r) =>
          h(
            'article',
            'record',
            h('h3', '', r.host),
            facts(
              pair('Chain', r.chain),
              pair('Status', chip(r.ok ? 'Connected' : 'Unavailable')),
              pair('Latency', mono(`${r.latencyMs} ms`)),
              pair('Lag', mono(r.lag)),
              pair('Last checked', date(r.checkedAt)),
              r.error && pair('Error', r.error),
            ),
          ),
        'No RPC endpoints connected.',
      ),
    ),
    panel(
      'Price feeds',
      list(
        feeds,
        (f) =>
          h('div', 'list-row', h('strong', '', f.source), chip(f.ok ? 'Ready' : 'Unavailable'), mono(`${f.ageMs} ms`)),
        'No feed observations.',
      ),
    ),
  );
}
async function audit(ctx, { query }) {
  const params = new URLSearchParams();
  for (const k of ['action', 'before']) if (query.get(k)) params.set(k, query.get(k));
  params.set('limit', '50');
  const { entries, head, verified: v } = await ctx.api(`audit?${params}`);
  return page(
    'Audit',
    null,
    panel(
      'Audit chain',
      chips(chip(v.ok ? 'Verified' : 'Verification failed', v.ok ? '' : 'danger'), mono(`${v.count} entries`)),
      facts(pair('Head', val(head.hash)), !v.ok && pair('First broken entry', val(v.brokenAt))),
      ctx.owner &&
        button('Export audit', async () => download(await ctx.api('export/audit.csv', 'POST', {}, true), 'audit.csv')),
    ),
    panel(
      'Activity',
      form(
        'Filter',
        ({ action }) => {
          location.hash = '/audit?' + new URLSearchParams({ action });
        },
        field('Action', 'action', { value: params.get('action') || '', required: false }),
      ),
      list(
        entries,
        (e) =>
          h(
            'details',
            'record',
            h('summary', '', h('strong', '', e.action), h('small', '', `${e.actor} · ${date(e.at)}`)),
            facts(pair('Sequence', val(e.seq)), pair('Target', val(e.target)), pair('IP', val(e.ip))),
            details(e.data),
          ),
        'No matching entries.',
      ),
      entries.length === 50 &&
        link(
          'Older entries',
          '#/audit?' + new URLSearchParams({ action: params.get('action') || '', before: String(entries.at(-1).seq) }),
        ),
    ),
  );
}
async function team(ctx) {
  const { admins } = await ctx.api('team'),
    inviteResult = h('div', '');
  const issue = (label, path, create, user) =>
    button(label, async () => {
      const body = await ctx.ask({
        title: label,
        message: create ? 'Invite an operator to this workspace.' : `Re-enroll ${user} and revoke their sessions.`,
        fields: create ? [field('Username', 'username')] : [],
        credentials: true,
      });
      const invite = await ctx.api(path, 'POST', create ? { ...body, role: 'operator' } : body);
      if (!/^#\/enroll\/[\w-]+$/.test(invite.path)) throw new Error('Invalid enrollment link.');
      const url = new URL(invite.path, location.href).href;
      inviteResult.replaceChildren(
        panel('Enrollment link', val(url, 'enrollment link'), p(`Expires ${date(invite.expiresAt)}`)),
      );
      inviteResult.scrollIntoView({ block: 'nearest' });
    });
  return page(
    'Team',
    null,
    ctx.owner && issue('Invite operator', 'team/invite', true),
    inviteResult,
    admins.map((a) =>
      panel(
        a.username,
        chips(chip(cap(a.role)), chip(a.disabledAt ? 'Disabled' : 'Active')),
        facts(
          pair('Last seen', date(a.lastSeenAt)),
          pair('Created', date(a.createdAt)),
          pair('Telegram ID', val(a.telegramId)),
        ),
        ctx.owner &&
          chips(
            button('Edit Telegram ID', async () => {
              const { telegramId } = await ctx.ask({
                title: 'Edit Telegram ID',
                fields: [
                  field('Telegram ID', 'telegramId', {
                    value: a.telegramId || '',
                    inputMode: 'numeric',
                    pattern: '[0-9]+',
                    required: false,
                  }),
                ],
                submit: 'Save',
              });
              await mutate(ctx, `team/${a.id}`, 'PATCH', { telegramId: telegramId || null });
            }),
            !a.disabledAt && issue('Reset 2FA', `team/${a.id}/reset-2fa`, false, a.username),
            a.role !== 'owner' &&
              !a.disabledAt &&
              operation(ctx, 'Disable operator', `team/${a.id}/disable`, {
                credentials: true,
                message: `Revoke access for ${a.username}.`,
              }),
          ),
      ),
    ),
  );
}
async function sessions(ctx) {
  const { sessions } = await ctx.api('sessions');
  return page(
    'Sessions',
    null,
    list(
      sessions,
      (s) =>
        panel(
          s.username,
          s.current && chip('Current session'),
          facts(
            pair('Device', s.agent),
            pair('IP address', val(s.ip)),
            pair('Signed in', date(s.createdAt)),
            pair('Last seen', date(s.seenAt)),
          ),
          button('Revoke', async () => {
            await ctx.ask({
              title: 'Revoke session',
              message: s.current ? 'This will sign you out.' : `Sign out ${s.username} on this device.`,
            });
            await ctx.api(`sessions/${encodeURIComponent(s.id)}`, 'DELETE');
            if (s.current) location.replace('#/login');
            else await ctx.refresh();
          }),
        ),
      'No active sessions.',
    ),
  );
}
async function vault(ctx) {
  const v = await ctx.api('vault'),
    revealed = h('div', ''),
    families = v.families.map((f) => f.family);
  let timer;
  const hide = () => {
    clearTimeout(timer);
    revealed.replaceChildren();
  };
  ctx.signal.addEventListener('abort', hide, { once: true });
  const reveal = (key) =>
    button(key ? 'Reveal wallet key' : 'Reveal seed', async () => {
      hide();
      const { family, index, ...credentials } = await ctx.ask({
        title: key ? 'Reveal wallet key' : 'Reveal seed',
        message: 'The secret will be visible on this screen for 60 seconds.',
        credentials: true,
        fields: key
          ? [
              field('Family', 'family', { choices: families }),
              field('Wallet index', 'index', { type: 'number', min: 0, step: 1 }),
            ]
          : [],
      });
      const { secret } = await ctx.api('vault/reveal', 'POST', {
        target: key ? { family, index: Number(index) } : 'mnemonic',
        ...credentials,
      });
      ctx.signal.throwIfAborted();
      revealed.replaceChildren(panel('Revealed secret', mono(secret), button('Hide now', hide)));
      timer = setTimeout(hide, 60000);
    });
  return page(
    'Vault',
    null,
    panel(
      'Encrypted backup',
      facts(pair('File', v.file), pair('Vault ID', val(v.id)), pair('Updated', date(v.updatedAt))),
      chips(
        button('Download vault', async () => {
          const creds = await ctx.ask({ title: 'Download vault', message: v.file, credentials: true });
          download(await ctx.api('vault/download', 'POST', creds, true), 'safe.safe.lol.txt');
        }),
        button('Send to Telegram', async () => {
          const creds = await ctx.ask({
            title: 'Send to Telegram',
            message: 'Deliver the encrypted backup to the configured owner.',
            credentials: true,
          });
          await ctx.api('vault/telegram', 'POST', creds);
          notice('Vault delivered to Telegram.');
        }),
      ),
    ),
    panel(
      'Wallet families',
      list(
        v.families,
        (f) => h('article', 'record', h('h3', '', cap(f.family)), val(f.hot), p(`${f.wallets} derived wallets`)),
        'No wallet families.',
      ),
    ),
    panel('Secret access', chips(reveal(false), families.length > 0 && reveal(true)), revealed),
  );
}
export const pages = { '': overview, review, orders, controls, treasury, risk, health, audit, team, sessions, vault };
