// [FBP] fbp-backend · Desk conversation for real orders: send coin → network (only when the coin has several) →
// receive coin → address → amount → confirm → one-time deposit address. One card per chat.
import { assets } from '../assets.js';
import { formatUnits, parseAmount } from '../quote.js';
import { readRecipient } from '../recipient.js';
import { estimate, parseIntent, Problem, unitRate } from '../tools/estimate.mjs';
import { limitLabel } from '../quote-settings.js';
import { top } from './commands.mjs';
import { bold, clock, code, pricingParts, quote, rich, utc } from './card-text.mjs';
import { lifetime, liveSessions } from './live-drafts.mjs';
import { balanceOnly, floors, routes, routesFor, unavailableNetworks } from './networks.mjs';
import { paymentPayload, support } from '../payment.js';
import { log } from '../core/log.mjs';
import { settingsButton } from './admin-controls.mjs';

const coins = ['USDT', ...Object.keys(assets).filter((symbol) => symbol !== 'USDT')];
const start = { step: 'send' };
// Choices are blue, Confirm green, Start over red, Back plain. Telegram apps from before February 2026 ignore
// `style`, so the action buttons carry a mark as well.
const backButton = ['⬅️ Back', 'back'];
const choice = ([text, action]) => [text, action, 'primary'];
const grid = (buttons, size) =>
  Array.from({ length: Math.ceil(buttons.length / size) }, (_, i) => buttons.slice(i * size, i * size + size));
// A coin with one network goes straight on: there is nothing to choose.
const afterSend = (coin) =>
  routesFor[coin].length === 1
    ? { step: 'receive', send: coin, network: routesFor[coin][0].id }
    : { step: 'network', send: coin };
const back = (s) =>
  s.step === 'receive'
    ? routesFor[s.send].length === 1
      ? start
      : { step: 'network', send: s.send }
    : s.step === 'address'
      ? { step: 'receive', send: s.send, network: s.network }
      : s.step === 'amount'
        ? { step: 'address', send: s.send, network: s.network, to: s.to }
        : start;

export const deskCommands = [
  { command: 'start', description: 'Start a swap' },
  { command: 'top', description: 'Biggest price moves in 24h' },
  { command: 'status', description: 'See your latest order' },
  { command: 'cancel', description: 'Stop the current swap' },
  { command: 'help', description: 'How it works' },
];
const help = rich(
  bold('How it works'),
  '\n1. Pick what you send and what you get.',
  '\n2. Paste your address, type the amount.',
  '\n3. Follow the deposit instructions on your order.',
  '\n4. After confirmation, track the payout with /status.',
  '\n\n/start  new swap\n/status  your order\n/top  market moves\n/cancel  stop',
  '\n',
  quote('🔒 We never ask for keys or recovery phrases.'),
);

// The dot is the status colour: it reads in the chat list and on every Telegram app.
const label = {
  awaiting: '⏳ Waiting for deposit',
  detected: '🟡 Deposit seen',
  partial: '🟠 Part received',
  received: '🟢 Payout pending',
  paid: '✅ Done',
  expired: '⚪ Expired',
};
// What the customer is told. Money a provider sees before it is irreversible is "detected"; a confirmed amount short
// of the order is "partial". "received" lasts until the owner marks the payout with /paid.
const stage = (o) =>
  o.status !== 'awaiting'
    ? o.status
    : o.seenUnits > o.receivedUnits
      ? 'detected'
      : o.receivedUnits > 0n
        ? 'partial'
        : 'awaiting';
const payee = (o) => [code(o.recipient), ...(o.tag ? ['\nTag: ', code(o.tag)] : [])];
const payout = (o) => [
  `Pay about ${o.receiveAmount} ${o.receiveAsset} on ${assets[o.receiveAsset].network} to:\n`,
  ...payee(o),
];
const units = (o, n) => formatUnits(n, assets[o.sendAsset].places);
const via = (o) => routes[o.network].label;
const commentParts = (o) => (o.comment ? ['\nRequired comment: ', code(o.comment)] : []);
const depositLabel = (o) => (o.comment ? 'Main wallet' : `Deposit #${o.index}`);
const remaining = (o, got) =>
  got < o.sendUnits
    ? [
        '\n\nStill to send: ',
        code(`${units(o, o.sendUnits - got)} ${o.sendAsset}`),
        `\nNetwork: ${via(o)}\n`,
        code(o.address),
        ...commentParts(o),
      ]
    : [];
const copyButtons = (o) => [
  { text: '📋 Copy address', copy_text: { text: o.address }, style: 'primary' },
  { text: '📋 Copy amount', copy_text: { text: o.send }, style: 'primary' },
  ...(o.comment ? [{ text: 'Copy comment', copy_text: { text: o.comment }, style: 'primary' }] : []),
];
const canPay = (o) => o.status === 'awaiting' && o.seenUnits === 0n && o.receivedUnits === 0n;
const orderPhoto = (o) =>
  canPay(o) ? { payment: paymentPayload(o), network: o.network, amount: o.send, short: o.short } : 'neutral';
// Only where a wrong paste is common. Every address is still format-checked.
const addressHint = {
  USDT: 'Starts with T.',
  XRP: 'Starts with r. Tag? Add it after a space.',
  ADA: 'Starts with addr1.',
  XMR: 'Starts with 4 or 8.',
  GRAM: 'Use a personal TON mainnet wallet. Payout comments are not supported.',
};
// Errors and warnings stand apart from the instructions as a block quotation.
const note = (...parts) => (parts[0] ? ['\n', quote(...parts)] : []);

export function orderText(o) {
  const at = stage(o);
  const head = bold(`Order ${o.short} · ${label[at]}`);
  // Older orders have no stored price breakdown; never reconstruct one from today's market.
  const pricing = o.pricing ? pricingParts({ from: o.sendAsset, to: o.receiveAsset, ...o.pricing }) : [];
  if (at === 'detected')
    return rich(
      head,
      `\n${o.seen} ${o.sendAsset} seen on ${via(o)}.\nConfirms in ${routes[o.network].settles}.`,
      ...remaining(o, o.seenUnits),
    );
  if (at === 'partial')
    return rich(head, `\n${o.received} of ${o.send} ${o.sendAsset} confirmed.`, ...remaining(o, o.receivedUnits));
  if (at === 'received')
    return rich(
      head,
      `\n${o.received} ${o.sendAsset} confirmed.\nEstimated payout: ${o.receiveAmount} ${o.receiveAsset}\nTo: `,
      ...payee(o),
    );
  if (o.status === 'paid')
    return rich(head, `\n${o.receiveAsset} sent to:\n`, ...payee(o), '\nTransaction: ', code(o.note));
  if (o.status === 'expired') return rich(head, '\nNo deposit arrived. Send /start to swap again.');
  return rich(
    head,
    '\n📤 Send exactly ',
    code(`${o.send} ${o.sendAsset}`),
    `\nNetwork: ${via(o)}\n`,
    code(o.address),
    ...commentParts(o),
    ...(o.comment ? ['\nCopy the comment exactly. Without it your payment cannot be credited automatically.'] : []),
    o.network === 'XRP' ? '\nNo tag needed.' : '',
    '\n\n📥 You get ≈ ',
    code(`${o.receiveAmount} ${o.receiveAsset}`),
    '\nTo: ',
    ...payee(o),
    ...pricing,
    ...note(
      '⏳ Pay within 60 min, by ',
      clock(o.payBy, `${utc(o.payBy).slice(11, 16)} UTC`),
      '\n⚠️ Wrong coin or network = lost funds',
    ),
  );
}

export const newOrderNotice = (o) =>
  rich(
    bold(`New order ${o.short}`),
    `\nDeposit: ${o.send} ${o.sendAsset} · ${via(o)}\nPayout estimate: ${o.receiveAmount} ${o.receiveAsset} · ${assets[o.receiveAsset].network}`,
    '\nPay by: ',
    clock(o.payBy, utc(o.payBy)),
    `\n${depositLabel(o)}: `,
    code(o.address),
    ...commentParts(o),
  );
// First sight of money, before confirmation: the owner asked for the deposit key immediately.
export const seenNotice = (o, seen, key) =>
  rich(
    bold(`Money in · order ${o.short}`),
    `\n${units(o, seen)} of ${o.send} ${o.sendAsset} arriving on ${via(o)} (${depositLabel(o)}, not confirmed yet):\n`,
    code(o.address),
    ...(o.comment ? commentParts(o) : [o.network === 'XMR' ? '\nWallet spend key: ' : '\nPrivate key: ', code(key)]),
    balanceOnly.has(o.network)
      ? '\nDo not move this deposit until it is confirmed: it is counted from the balance.'
      : '',
    '\n\nWait for confirmation before paying out.',
  );
export function creditNotice(o, key) {
  return rich(
    bold(`Confirmed · order ${o.short} · ${o.status === 'received' ? 'full amount' : 'partial'}`),
    `\nReceived ${o.received} of ${o.send} ${o.sendAsset} on ${via(o)}`,
    ...o.txs.slice(0, 5).flatMap((t) => ['\nTx ', code(t.id), t.from ? ` from ${t.from}` : '']),
    ...(o.status === 'received'
      ? ['\n\n', ...payout(o)]
      : [`\nOutstanding: ${units(o, o.sendUnits - o.receivedUnits)} ${o.sendAsset}. Wait for the rest.`]),
    `\n\n${depositLabel(o)}: `,
    code(o.address),
    ...(o.comment ? commentParts(o) : ['\nPrivate key: ', code(key)]),
    ...(o.status === 'received' ? [`\n\nAfter payout: /paid ${o.short} <payout tx>`] : []),
  );
}
function orderList(orders) {
  if (!orders.length) return 'No open orders.';
  return rich(
    bold('Open orders'),
    '\nNewest 15, payout pending first. Details: /order <ref>',
    ...orders.flatMap((o) => [
      '\n\n',
      code(o.short),
      ` · ${label[stage(o)]}`,
      `\n${o.received}/${o.send} ${o.sendAsset} confirmed · ${via(o)} → ${o.receiveAsset}`,
    ]),
  );
}

// "1,000.50 usdt", "0,5" and ".5" are all amounts people type.
function cleanAmount(text, symbol) {
  let t = text.replace(/\s/g, '');
  if (t.toUpperCase().endsWith(symbol)) t = t.slice(0, -symbol.length);
  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(t)) t = t.replaceAll(',', '');
  else if (/^\d*,\d+$/.test(t)) t = t.replace(',', '.');
  return t.startsWith('.') ? `0${t}` : t;
}
const sending = (s) => `${s.send} on ${routes[s.network].label}`;

function card(s, available) {
  const notice = note(s.notice && `⚠️ ${s.notice}`);
  switch (s.step) {
    case 'send':
      return [
        'cover',
        rich(bold('Which coin are you sending?'), ...notice),
        [
          ...grid(
            available.map((c) => choice([c, c])),
            3,
          ),
          [support],
        ],
      ];
    case 'network':
      return [
        s.send,
        rich(
          bold(`Which network is your ${s.send} on?`),
          ...note('⚠️ Wrong network = lost funds.'),
          ...(unavailableNetworks[s.send] ? ['\nUnavailable: TRON, BEP-20 and TON.'] : []),
        ),
        [
          ...grid(
            routesFor[s.send].map((n) => choice([n.label, n.id])),
            1,
          ),
          [backButton],
        ],
      ];
    case 'receive':
      return [
        s.send,
        rich(bold('Which coin do you want to get?'), `\nYou send ${sending(s)}.`),
        [
          ...grid(
            available.filter((c) => c !== s.send).map((c) => choice([c === 'XMR' ? 'Monero (XMR)' : c, c])),
            3,
          ),
          [backButton],
        ],
      ];
    case 'address':
      return [
        `quote-${s.to}`,
        rich(
          bold(`Paste your ${s.to} address`),
          `\nNetwork: ${assets[s.to].network}`,
          addressHint[s.to] ? `\n${addressHint[s.to]}` : '',
          ...notice,
        ),
        [[backButton]],
      ];
    case 'amount':
      return [
        `amount-${s.send}`,
        rich(
          bold(`How much ${s.send}?`),
          `\n${limitLabel}`,
          ...(s.rate ? ['\nFloating rate: ', code(`1 ${s.send} ≈ ${s.rate} ${s.to}`)] : []),
          ...(floors[s.network] ? ['\nMinimum: ', code(`${floors[s.network]} ${s.send}`)] : []),
          ...notice,
        ),
        [[backButton]],
      ];
    case 'review':
      return [
        `draft-${s.send}-${s.to}`,
        rich(
          bold('Check your swap'),
          '\n📤 Send: ',
          code(`${s.quote.send} ${s.send}`),
          ` · ${routes[s.network].label}`,
          '\n📥 Get: ≈ ',
          code(`${s.quote.receive} ${s.to}`),
          ` · ${assets[s.to].network}`,
          ...pricingParts(s.quote),
          '\nTo: ',
          code(s.recipient.address),
          ...(s.recipient.tag ? ['\nTag: ', code(s.recipient.tag)] : []),
          ...note('The final amount can change before payout.'),
          ...notice,
        ),
        [
          [['✅ Confirm', 'confirm', 'success']],
          [
            ['✏️ Change amount', 'amount'],
            ['❌ Start over', 'restart', 'danger'],
          ],
        ],
      ];
    case 'order':
      return [
        orderPhoto(s.order),
        orderText(s.order),
        [...(canPay(s.order) ? grid(copyButtons(s.order), 2) : []), [['🔄 New swap', 'restart']]],
      ];
  }
}

// Cosmetic requests must not block the card the customer is waiting for.
async function cosmetic(request, event) {
  try {
    await request;
  } catch {
    log(event, 'warn');
  }
}

export async function sendRecovery(api, adminId, desk) {
  await api.document(
    adminId,
    desk.backup(),
    'coinswap-recovery.vault',
    'Encrypted wallet recovery backup. Save offline. Open with tools/vault-open.mjs and your existing vault passphrase. Never send the passphrase here.',
  );
  log('backup-sent', 'info');
}

export function createDeskBot({
  api,
  desk,
  checkout,
  readPrices,
  adminId,
  signal,
  after,
  now = Date.now,
  notifyOpened = () => true,
}) {
  const withoutGram = coins.filter((coin) => coin !== 'GRAM');
  const chats = liveSessions({ now, tick: async () => {}, idle, signal, after });
  let revision = 0;
  async function idle(id, entry) {
    if (entry.state.step !== 'order') api.remove(id, entry.messageId);
  }
  async function show(id, state, active, previousId = active?.state.step === 'order' ? null : active?.messageId) {
    const [photo, caption, rows] = card(state, desk.gramEnabled ? coins : withoutGram);
    const actions = new Map();
    const stamp = (++revision).toString(36);
    const keyboard = rows.map((row) =>
      row.map((button) => {
        if (!Array.isArray(button)) return button;
        const [text, action, style] = button;
        actions.set(`${stamp}:${action}`, action);
        return { text, callback_data: `${stamp}:${action}`, ...(style ? { style } : {}) };
      }),
    );
    const messageId = await api.photo(id, previousId, photo, caption, keyboard);
    if (chats.get(id) !== active || signal?.aborted) return messageId;
    chats.put(id, { state, messageId, actions, expires: now() + lifetime });
    return messageId;
  }
  function amountStep(s, notice = '') {
    const next = { step: 'amount', send: s.send, network: s.network, to: s.to, recipient: s.recipient, notice };
    try {
      next.rate = unitRate(s.send, s.to, readPrices(), now());
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
    }
    return next;
  }
  function addressInput(s, text) {
    const [address, tag, ...extra] = s.to === 'XRP' ? text.split(/\s+/) : [text];
    const r = extra.length ? { field: 'address' } : readRecipient(s.to, address, tag);
    if (r.field === 'tag') return { ...s, notice: r.error };
    if (r.field)
      return {
        ...s,
        notice: `Not a valid ${s.to} address. Check it and paste again.`,
      };
    return amountStep({ ...s, recipient: r });
  }
  function amountInput(s, text) {
    const amount = cleanAmount(text, s.send);
    const places = assets[s.send].places;
    const typed = parseAmount(amount, places);
    const floor = floors[s.network];
    if (typed && floor && typed.units < parseAmount(floor, places).units)
      return amountStep(s, `Too small. Send at least ${floor} ${s.send}.`);
    try {
      const quote = estimate(parseIntent({ from: s.send, to: s.to, amount }), readPrices(), now());
      return { step: 'review', send: s.send, network: s.network, to: s.to, recipient: s.recipient, quote };
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      const hint =
        error.status === 503
          ? 'Prices are updating. Try again in a minute.'
          : error.status === 422
            ? error.message
            : 'Type only a number, like 100.';
      return amountStep(s, hint);
    }
  }
  // Price again at the tap: the review may be minutes old.
  async function confirm(id, s) {
    let quote;
    try {
      quote = estimate(parseIntent({ from: s.send, to: s.to, amount: s.quote.send }), readPrices(), now());
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      const notice = error.status === 422 ? error.message : 'Prices are updating. Try again in a minute.';
      return amountStep(s, notice);
    }
    if (['receive', 'rate', 'fee', 'feeUsd'].some((key) => quote[key] !== s.quote[key]))
      return { ...s, quote, notice: 'Price changed. Review the updated estimate before confirming.' };
    let order;
    try {
      order = await desk.open({ chatId: id, quote, recipient: s.recipient, network: s.network });
    } catch (error) {
      if (error?.code === 'desk-capacity' || error?.code === 'desk-paused')
        return { ...s, quote, notice: 'New orders are temporarily unavailable. Try again later.' };
      if (error?.code !== 'too-many-open') throw error;
      return {
        ...s,
        notice: 'You already have 3 open orders. Pay one of those, or try again in an hour.',
      };
    }
    if (adminId !== null && notifyOpened())
      void cosmetic(api.text(adminId, newOrderNotice(order)), 'owner-alert-failed');
    return { step: 'order', send: s.send, network: s.network, to: s.to, order };
  }
  // Only the configured owner's private chat may request a recovery backup.
  async function owner(id, text) {
    const [command, ref = '', ...rest] = text.split(/\s+/);
    if (command === '/admin') {
      const { watched, pending } = desk.workload();
      return api.text(
        id,
        rich(
          bold('Settlement desk'),
          `\nWatching deposits: ${watched}\nAwaiting manual payout: ${pending}`,
          `\nGRAM deposits: ${desk.gramEnabled ? 'enabled' : 'unavailable'}`,
          '\n\n/orders · open orders\n/order <ref> · payment details',
        ),
        [[{ text: 'Open orders', callback_data: 'desk:orders' }], ...settingsButton],
      );
    }
    if (command === '/orders') {
      const orders = desk.recent();
      return api.text(id, orderList(orders), [
        ...grid(
          orders.map((o) => ({ text: o.short, callback_data: `desk:order:${o.short}` })),
          3,
        ),
        [{ text: 'Desk overview', callback_data: 'desk:admin' }],
      ]);
    }
    if (command === '/seed') return sendRecovery(api, id, desk);
    const order = desk.get(ref.toUpperCase());
    if (!order) return api.text(id, 'No such order. Use /orders.');
    if (command === '/order')
      return api.text(
        id,
        rich(
          bold(`Order ${order.short} · ${label[stage(order)]}`),
          `\nDeposit: ${order.send} ${order.sendAsset} · ${via(order)}\nSeen: ${order.seen} · Confirmed: ${order.received}\n`,
          code(order.address),
          ...commentParts(order),
          `\nOpened: ${utc(order.createdAt)}`,
          `\n\nPayout estimate: ${order.receiveAmount} ${order.receiveAsset} · ${assets[order.receiveAsset].network}\nTo: `,
          ...payee(order),
          ...(order.status === 'paid' ? ['\nPayout reference: ', code(order.note)] : []),
        ),
        [[{ text: 'Back to open orders', callback_data: 'desk:orders' }]],
      );
    if (command === '/key') log('key-requested', 'info', { order: order.short, network: order.network });
    if (command === '/key' && order.comment)
      return api.text(
        id,
        rich('Shared main wallet: ', code(order.address), ...commentParts(order), '\nNo per-order key.'),
      );
    if (command === '/key')
      return api.text(
        id,
        rich(
          bold(`Order ${order.short} · deposit #${order.index} · ${via(order)}`),
          '\n',
          code(order.address),
          order.network === 'XMR' ? '\nWallet spend key: ' : '\nPrivate key: ',
          code(desk.key(order)),
        ),
      );
    const note = rest.join(' ').slice(0, 300);
    if (!note) return api.text(id, `Add the payout tx: /paid ${order.short} <tx>`);
    const paid = desk.markPaid(order.short, note);
    if (!paid) return api.text(id, `Order ${order.short} is ${order.status}. Nothing changed.`);
    await api.text(id, `Order ${paid.short} marked paid.`);
    await cosmetic(announce(paid, id), 'paid-notice-failed');
  }
  async function onTap(id, tap, message) {
    if (typeof tap.id !== 'string' || !tap.id || tap.id.length > 256) return;
    if (id === adminId && typeof tap.data === 'string') {
      const ref = /^desk:order:([23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6})$/.exec(tap.data);
      const read = ref
        ? `/order ${ref[1]}`
        : tap.data === 'desk:orders'
          ? '/orders'
          : tap.data === 'desk:admin'
            ? '/admin'
            : null;
      if (read) {
        void cosmetic(api.answer(tap.id), 'tap-ack-failed');
        return owner(id, read);
      }
    }
    const active = chats.get(id);
    const action = active?.messageId === message.message_id ? active.actions.get(tap.data) : undefined;
    if (!action) return api.answer(tap.id, active ? 'Use the newest card.' : 'Send /start to begin.', id);
    const s = active.state;
    let next;
    // Polling is serial. Only the card delivery needs to hold the queue, not the tap acknowledgement.
    void cosmetic(api.answer(tap.id), 'tap-ack-failed');
    // A previous confirm may have created the order before Telegram rejected its card.
    // The old review can only redisplay that order, never allocate another deposit address.
    if (active.issued) return announce(active.issued, id);
    if (action === 'restart')
      next = start; // Leave any issued deposit instructions in the chat.
    else if (action === 'back') next = back(s);
    else if (s.step === 'send') next = afterSend(action);
    else if (s.step === 'network') next = { step: 'receive', send: s.send, network: action };
    else if (s.step === 'receive') next = { step: 'address', send: s.send, network: s.network, to: action };
    else if (action === 'amount') next = amountStep(s);
    else next = await confirm(id, s);
    if (next.step === 'order') {
      active.issued = next.order;
      await announce(next.order, id);
    } else await show(id, next, active);
  }
  async function onText(id, message) {
    const text = typeof message.text === 'string' ? message.text.trim() : '';
    const active = chats.get(id);
    const s = active?.state;
    if (text.startsWith('/start pay_')) return api.text(id, 'This checkout has closed.');
    if (text === '/start' || text === '/swap' || /^\/start\s/.test(text)) return show(id, start, active);
    if (text === '/help') return api.text(id, help);
    if (text === '/top') return api.text(id, top(readPrices(), now()));
    if (text === '/id') return api.text(id, `Your ID: ${id}`);
    if (text === '/status') {
      const order = desk.latestFor(id);
      return api.text(id, order ? orderText(order) : 'No orders yet. Send /start to swap.');
    }
    if (text === '/cancel') {
      if (!s) return api.text(id, 'Nothing to cancel. Send /start to swap.');
      const order = active.issued ?? s.order;
      if (order) return api.text(id, `Order ${order.short} closes on its own if you do not pay.`);
      await api.text(id, 'Canceled. Send /start to begin again.');
      chats.forget(id);
      return api.remove(id, active.messageId);
    }
    if (id === adminId && /^\/(?:admin|order|orders|seed|key|paid)(?:\s|$)/.test(text)) return owner(id, text);
    if (text.startsWith('/')) return api.text(id, 'Send /start to swap, or /help.');
    if (s?.step === 'address') return show(id, addressInput(s, text), active);
    if (s?.step === 'amount') return show(id, amountInput(s, text), active);
    if (s && s.step !== 'order') return api.text(id, 'Tap a button above, or send /start.');
    return show(id, start, active);
  }
  // The replacement itself is the notice. Read its predecessor inside the chat queue: an earlier
  // notice may already have replaced the message ID captured by the watcher.
  async function announce(order, held) {
    if (order.chatId < 0) {
      // Website customers do not have a Telegram chat. Never send to a synthetic ID.
      checkout?.site.publish(desk.get(order.short));
      return;
    }
    const publish = async () => {
      const current = desk.get(order.short);
      const { chatId, cardId } = current;
      const active = chats.get(chatId);
      const mid =
        active?.issued?.short === current.short || (active?.messageId === cardId && active.state.step === 'order')
          ? await show(
              chatId,
              { step: 'order', send: current.sendAsset, to: current.receiveAsset, order: current },
              active,
              active.messageId,
            )
          : await api.photo(
              chatId,
              cardId,
              orderPhoto(current),
              orderText(current),
              canPay(current) ? grid(copyButtons(current), 2) : [],
            );
      desk.setCard(current.short, mid);
    };
    return order.chatId === held ? publish() : chats.serial(order.chatId, publish);
  }
  async function handle(update) {
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0) return;
    const tap = update.callback_query;
    const message = tap ? tap.message : update.message;
    const sender = tap ? tap.from : message?.from;
    const id = message?.chat?.id;
    if (message?.chat?.type !== 'private' || !Number.isSafeInteger(id) || id <= 0 || sender?.id !== id || sender.is_bot)
      return;
    if (!Number.isSafeInteger(message.message_id) || message.message_id <= 0) return;
    return chats.serial(id, () => (tap ? onTap(id, tap, message) : onText(id, message)));
  }
  return Object.assign(handle, { announce });
}
