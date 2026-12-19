// [FBP] fbp-backend · Private quotes and unsigned swap drafts. No deposits or payouts.
import { randomBytes } from 'node:crypto';
import { lifetime, liveSessions, tracksDraft } from './live-drafts.mjs';
import { assets } from '../assets.js';
import { reference } from '../market.js';
import { estimate, parseIntent, Problem } from '../tools/estimate.mjs';
import { help, top } from './commands.mjs';
import { readRecipient } from '../recipient.js';
import { markdown } from '../draft-markdown.js';
import { bold, rich, utc, draftDetails, quoteDetails, recipientPrompt } from './card-text.mjs';
import { support } from '../payment.js';
import { limitLabel } from '../quote-settings.js';
import { routesFor, unavailableNetworks } from './networks.mjs';
import { log } from '../core/log.mjs';
import { settingsButton } from './admin-controls.mjs';

const coins = Object.keys(assets);
const pick = (except) => {
  const choices = coins.filter((symbol) => symbol !== except);
  return Array.from({ length: Math.ceil(choices.length / 3) }, (_, i) =>
    choices
      .slice(i * 3, i * 3 + 3)
      .map((symbol) => [except && symbol === 'XMR' ? 'Monero (XMR)' : assets[symbol].name, symbol]),
  );
};
const back = [['Back', 'back']];
const start = { step: 'from' };
const amounts = (from) =>
  from === 'BTC' ? ['0.001', '0.01', '0.1'] : ['ETH', 'XMR'].includes(from) ? ['0.01', '0.1', '1'] : ['1', '10', '100'];

function card(s, now) {
  switch (s.step) {
    case 'from':
      return [
        'cover',
        rich(bold('Which coin are you sending?'), '\nCompare an estimate. No wallet connection or deposit.'),
        [...pick(), [support]],
      ];
    case 'to':
      return [
        s.from,
        [
          `Send ${s.from}. Which coin do you want?`,
          ...(routesFor[s.from].length > 1 ? [`Networks: ${routesFor[s.from].map((r) => r.label).join(', ')}`] : []),
          ...(unavailableNetworks[s.from] ? ['Unavailable: TRON, BEP-20 and TON.'] : []),
        ].join('\n'),
        [...pick(s.from), back],
      ];
    case 'amount':
      return [
        `amount-${s.from}`,
        `${s.from} → ${s.to}\n${s.hint ?? `How much ${s.from}? Tap or type.`}\n${limitLabel}`,
        [amounts(s.from).map((n) => [n, n]), back],
      ];
    case 'price':
      return [
        s.quote ? `quote-${s.to}` : 'unavailable',
        s.quote ? quoteDetails(s.quote, s.notice) : [s.notice, s.caption].filter(Boolean).join('\n'),
        [
          [...(s.quote ? [['Review draft', 'swap']] : []), ['Check again', 'refresh']],
          [
            ['Change amount', 'change'],
            ['Start over', 'reset'],
          ],
        ],
      ];
    case 'recipient':
      return [
        `draft-${s.from}-${s.to}`,
        recipientPrompt(s, now),
        [...(s.recipient ? [[['Remove recipient', 'remove']]] : []), [['Back to draft', 'resume']]],
      ];
    case 'draft':
      return [
        `draft-${s.from}-${s.to}`,
        draftDetails(s, now),
        [
          [
            [s.recipient ? 'Edit recipient' : 'Add recipient', 'recipient'],
            ['Check again', 'refresh'],
          ],
          ...(s.recipient
            ? [
                [
                  { text: 'Copy address', copy_text: { text: s.recipient.address } },
                  ...(s.recipient.tag ? [{ text: 'Copy tag', copy_text: { text: s.recipient.tag } }] : []),
                ],
              ]
            : []),
          ...(now < s.quote.expiresAt ? [[['Export Markdown', 'markdown']]] : []),
          [
            ['Change amount', 'change'],
            ['New swap', 'reset'],
          ],
        ],
      ];
  }
}

// Chat history can outlive market data: always date the estimate, never call an old card live.
function priced(from, to, amount, rows, now, lastRates) {
  const key = `${from}/${to}`;
  try {
    const intent = parseIntent({ from, to, amount });
    const q = estimate(intent, rows, now);
    lastRates.set(key, { rate: q.rate, time: q.observedAt });
    return { step: 'price', from, to, amount, quote: q };
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    if (error.status === 503) {
      const last = lastRates.get(key);
      const lines = [`${amount} ${from} → ${to}`, 'Live price unavailable. Check again shortly.'];
      if (last && last.time <= now && now - last.time < 60 * 60_000)
        lines.push(`Last seen: 1 ${from} ≈ ${last.rate} ${to} before fees\n${utc(last.time)}`);
      return { step: 'price', from, to, amount, caption: lines.join('\n') };
    }
    const hint = error.status === 422 ? error.message : `Try a number like ${amounts(from)[0]}.`;
    return { step: 'amount', from, to, hint };
  }
}

// Cosmetic requests must not block a successful card update.
async function cosmetic(request, event, requestId) {
  try {
    await request;
  } catch {
    log(event, 'warn', { requestId });
  }
}

export function createBot({ api, readPrices, adminId, username, signal, after, now = Date.now }) {
  if (typeof username !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username))
    throw new Error('Missing bot username for live status.');
  const chats = liveSessions({ now, tick, idle, signal, after });
  const statusButton = (track) => ({
    text: 'Open live status',
    url: `https://t.me/${username}?start=status_${track.key}`,
  });
  let revision = 0;
  // At most one public unit rate per supported direction. Never remember a chat's amount or payout here.
  const lastRates = new Map();
  const price = (from, to, amount, time) => priced(from, to, amount, readPrices(), time, lastRates);
  async function deliver(id, state, active, track, expires, silent = false) {
    const time = now();
    const [photo, caption, rows] = card(state, time);
    if (track) rows.push([statusButton(track), [track.alerts ? 'Mute alerts' : 'Enable alerts', 'alerts']]);
    const actions = new Map();
    const stamp = (++revision).toString(36);
    const keyboard = rows.map((row) =>
      row.map((button) => {
        if (!Array.isArray(button)) return button;
        const [text, action] = button;
        const data = `${stamp}:${action}`;
        actions.set(data, action);
        return { text, callback_data: data };
      }),
    );
    const messageId = await api.photo(id, active?.messageId, photo, caption, keyboard, silent);
    if (chats.get(id) !== active || signal?.aborted || now() >= expires) return false;
    const entry = {
      state,
      track,
      messageId,
      photo,
      actions,
      expires,
      expiredShown: !!state.quote && time >= state.quote.expiresAt,
    };
    chats.put(id, entry);
    return entry;
  }
  async function retireCard(id, entry, reason) {
    await cosmetic(
      api.photo(
        id,
        entry.messageId,
        entry.photo,
        rich(bold(reason), '\nTracking ended. No coins were sent.'),
        [],
        true,
      ),
      'status-close-failed',
    );
  }
  async function idle(id, entry) {
    if (entry.track) await retireCard(id, entry, 'Draft closed after 30 minutes of inactivity');
  }
  async function notify(id, entry, notice) {
    try {
      await api.text(id, notice, [[statusButton(entry.track)]]);
    } catch (error) {
      if (error.status === 429) {
        chats.deferAlert(id, entry, Math.max(1, error.retryAfter || 1) * 1000, () => notify(id, entry, notice));
      } else log('status-alert-failed', 'warn', { status: error.status ?? 0 });
    }
  }
  async function tick(id, active) {
    const s = active.state,
      time = now();
    let next = s,
      notice;
    if (s.resumeDraft) {
      const fresh = price(s.from, s.to, s.amount, time);
      if (!fresh.quote) return;
      next = { ...fresh, step: 'draft', recipient: s.recipient };
      notice = 'A fresh estimate is available. Open your draft to review it.';
    } else {
      if (time < s.quote.expiresAt) return;
      notice = 'Your estimate expired. Check again for a new price.';
      if (s.step === 'draft') {
        const fresh = price(s.from, s.to, s.amount, time);
        if (fresh.step === 'price' && !fresh.quote) {
          next = { ...fresh, resumeDraft: true, recipient: s.recipient };
          notice = 'Your estimate expired and pricing is unavailable. The card will update when pricing returns.';
        }
      }
    }
    const shown = await deliver(id, next, active, active.track, active.expires, true);
    // Publish the replacement before sending any separate alert.
    if (shown && active.track.alerts && !signal?.aborted)
      await notify(id, shown, `${s.from} → ${s.to}\n${notice}\nNo funds were sent.`);
  }
  return async function handle(update) {
    if (!Number.isSafeInteger(update?.update_id) || update.update_id < 0) return;
    const tap = update.callback_query;
    const message = tap ? tap.message : update.message;
    const sender = tap ? tap.from : message?.from;
    const id = message?.chat?.id;
    if (message?.chat?.type !== 'private' || !Number.isSafeInteger(id) || id <= 0 || sender?.id !== id || sender.is_bot)
      return;
    if (!Number.isSafeInteger(message.message_id) || message.message_id <= 0) return;
    return chats.serial(id, () => interact(update, tap, message, id));
  };
  async function interact(update, tap, message, id) {
    const time = now();
    let active = chats.get(id);
    if (active && active.expires <= time) {
      chats.forget(id);
      await idle(id, active);
      active = undefined;
    }
    const s = active?.state;
    let next;
    let track = active?.track;
    if (tap) {
      if (typeof tap.id !== 'string' || !tap.id || tap.id.length > 256) return;
      const action = active?.messageId === message.message_id ? active.actions.get(tap.data) : undefined;
      if (!action) return api.answer(tap.id, s ? 'Use the newest card.' : 'Send /start to begin.', id);
      if (action === 'markdown') {
        if (time >= s.quote.expiresAt) return api.answer(tap.id, 'Estimate expired. Check again first.', id);
        return Promise.all([
          api.text(id, rich({ type: 'pre', text: markdown(s.quote, s.recipient) })),
          cosmetic(api.answer(tap.id), 'tap-ack-failed', update.update_id),
        ]);
      }
      if (action === 'alerts') {
        track = { ...track, alerts: !track.alerts };
        next = s;
      } else if (action === 'reset' || (s.step === 'to' && action === 'back')) next = start;
      else if (action === 'recipient') next = { ...s, step: 'recipient', hint: '' };
      else if (action === 'resume' || action === 'remove')
        next = { ...s, step: 'draft', recipient: action === 'remove' ? null : s.recipient };
      else if (action === 'back') next = { step: 'to', from: s.from };
      else if (action === 'change') next = { step: 'amount', from: s.from, to: s.to };
      else if (action === 'swap') {
        const q = s.quote;
        if (time >= q.expiresAt) {
          next = price(q.from, q.to, q.send, time);
          next.notice = 'Price expired.';
        } else {
          next = { step: 'draft', from: q.from, to: q.to, amount: q.send, quote: q };
        }
      } else if (s.step === 'from') next = { step: 'to', from: action };
      else if (s.step === 'to') next = { step: 'amount', from: s.from, to: action };
      else {
        next = price(s.from, s.to, action === 'refresh' ? s.amount : action, time);
        if ((s.step === 'draft' || s.resumeDraft) && action === 'refresh' && next.step === 'price') {
          next.recipient = s.recipient;
          if (next.quote) next.step = 'draft';
          else next.resumeDraft = true;
        }
      }
    } else {
      const text = typeof message.text === 'string' ? message.text.trim() : '';
      if (text === '/help') return api.text(id, help);
      if (text === '/top') return api.text(id, top(readPrices(), time));
      if (text === '/status')
        return api.text(
          id,
          s?.resumeDraft
            ? `Draft · ${s.from} → ${s.to}\nPrice unavailable. Tap Check again on the card. No coins sent.`
            : ['draft', 'recipient'].includes(s?.step)
              ? draftDetails(s, time)
              : 'No swap draft. Use /swap.',
          track ? [[statusButton(track)]] : undefined,
        );
      if (text === '/cancel') {
        if (!s) return api.text(id, 'No swap to cancel.');
        await api.text(id, 'Canceled. No coins sent.');
        chats.forget(id);
        if (track) return retireCard(id, active, 'Draft canceled');
        return api.remove(id, active.messageId);
      }
      if (text === '/id') return api.text(id, `Your ID: ${id}`);
      if (text === '/admin') {
        if (id !== adminId) return api.text(id, 'Use /swap to start.');
        const rows = readPrices();
        const fresh = coins.filter((symbol) => reference(rows, symbol, time)).length;
        return api.text(
          id,
          rich(
            bold('Quote desk'),
            `\nPrices ready: ${fresh} of ${coins.length} coins.`,
            `\nWithout a fresh price: ${coins.length - fresh}\n\nQuote-only mode · no deposits or payouts.`,
          ),
          settingsButton,
        );
      }
      if (/^\/start\s+status_/.test(text)) {
        if (!track || text !== `/start status_${track.key}`)
          return api.text(
            id,
            'This status link is no longer available in this chat. Use /status for your current draft.',
          );
        next = s.step === 'recipient' ? { ...s, step: 'draft' } : s;
      } else if (text === '/swap' || /^\/start(?:\s|$)/.test(text)) next = start;
      else if (/^\/swap\s/.test(text)) {
        const [, amount, a, b, ...extra] = text.split(/\s+/);
        const from = a?.toUpperCase(),
          to = b?.toUpperCase();
        if (extra.length || !Object.hasOwn(assets, from) || !Object.hasOwn(assets, to) || from === to)
          return api.text(id, 'Try /swap 1 SOL USDC');
        next = price(from, to, amount, time);
      } else if (text.startsWith('/')) return api.text(id, 'Try /help.');
      else if (!s) next = start;
      else if (s.step === 'amount') next = price(s.from, s.to, text, time);
      else if (s.step === 'recipient') {
        const [address, tag, ...extra] = s.to === 'XRP' ? text.split(/\s+/) : [text];
        const r = extra.length
          ? { error: 'Send only a classic address and an optional numeric tag.' }
          : readRecipient(s.to, address, tag);
        next = r.error ? { ...s, hint: r.error } : { ...s, step: 'draft', recipient: r, hint: '' };
      } else return api.text(id, 'Tap a button on the card, or send /start.');
    }

    track = tracksDraft(next) ? (track ?? { key: randomBytes(16).toString('base64url'), alerts: true }) : null;
    const ack = tap && cosmetic(api.answer(tap.id), 'tap-ack-failed', update.update_id);
    await Promise.all([deliver(id, next, active, track, time + lifetime), ack]);
  }
}
