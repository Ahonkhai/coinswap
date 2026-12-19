// [FBP] fbp-backend · Local structured events and a separate, allowlisted Telegram projection.
import { events, local } from '../core/log.mjs';
import { setTimeout as sleep } from 'node:timers/promises';
import { assets } from '../assets.js';
import { routes } from './networks.mjs';
import { controls } from '../core/operations.mjs';
import { customerCard, joinCards } from './customer-log.mjs';

const titles = {
  'control-changed': 'Desk setting changed',
  'status-requested': 'Swap status requested',
  'swap-requested': 'Swap requested',
  'user-start': 'User started the bot',
  'language-saved': 'Language selected',
  'order-opened': 'Order opened',
  'deposit-seen': 'Deposit seen',
  'deposit-partial': 'Partial deposit confirmed',
  'deposit-received': 'Deposit confirmed · payout pending',
  'order-paid': 'Payout marked sent',
  'orders-expired': 'Unfunded orders expired',
  'backup-sent': 'Recovery backup delivered to owner',
  'key-requested': 'Owner requested a deposit key',
  'gram-active': 'GRAM wallet active',
  'gram-funding-needed': 'GRAM activation needs funding',
  'desk-ready': 'Settlement desk ready',
  'bot-starting': 'Bot starting',
  'bot-stopped': 'Bot stopped',
  'bot-menu-ready': 'Command menu ready',
  'bot-menu-failed': 'Command menu unavailable',
  setup: 'Bot setup failed',
  'telegram-retry': 'Telegram reconnecting',
  'poll-retry': 'Polling interrupted',
  'update-failed': 'Update failed',
  'backup-send-failed': 'Recovery backup not delivered',
  'owner-alert-failed': 'Owner alert not delivered',
  'paid-notice-failed': 'Payout notice not delivered',
  'notice-failed': 'Deposit notice not delivered',
  'deposit-check-failed': 'Deposit check failed',
  'deposit-watch-failed': 'Deposit scan interrupted',
  'vault-acl-failed': 'Vault file permissions could not be restricted',
  'gram-activation-pending': 'GRAM activation pending',
  'tap-ack-failed': 'Button acknowledgement failed',
  'card-delete-failed': 'Previous card could not be removed',
  'status-update-failed': 'Status update failed',
  'status-alert-failed': 'Status alert not delivered',
  'status-close-failed': 'Status card could not be closed',
};
const source =
  /^(ethereum|bsc|polygon|arbitrum|bitcoin|litecoin|dogecoin|monero|xrp|cardano|sui|solana|ton|usdt_ton|tron)-source-(up|down)$/;
const amount = (v) => typeof v === 'string' && /^\d{1,40}(?:\.\d{1,30})?$/.test(v);
// Never relay raw messages, Telegram captions, error text, provider URLs, wallet data or documents.
function line(e) {
  const provider = source.exec(e.event);
  const title = Object.hasOwn(titles, e.event) ? titles[e.event] : provider && `${provider[1]} provider ${provider[2]}`;
  if (!title) return null;
  const parts = [title];
  if (e.event === 'control-changed' && Object.hasOwn(controls, e.control) && typeof e.enabled === 'boolean')
    parts.push(`${controls[e.control]} ${e.enabled ? 'on' : 'off'}`);
  if (e.level !== 'info' && ['warn', 'error'].includes(e.level)) parts[0] = `${e.level.toUpperCase()} · ${title}`;
  if (typeof e.order === 'string' && /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/.test(e.order)) parts.push(`#${e.order}`);
  if (Object.hasOwn(routes, e.network)) {
    const route = routes[e.network];
    parts.push(`${amount(e.amount) ? e.amount + ' ' : ''}${route.asset} on ${route.label}`);
    if (Object.hasOwn(assets, e.to))
      parts.push(amount(e.estimate) && e.event !== 'order-paid' ? `est. ${e.estimate} ${e.to}` : `to ${e.to}`);
    if (['deposit-seen', 'deposit-partial'].includes(e.event) && amount(e.expected))
      parts.push(`expected ${e.expected} ${route.asset}`);
  }
  if (['onboarding', 'returning'].includes(e.visit)) parts.push(e.visit);
  if (['en', 'fr', 'zh', 'ru', 'es'].includes(e.locale)) parts.push(e.locale);
  if (['checkout', 'status link', 'direct'].includes(e.entry)) parts.push(e.entry);
  if (['owner', 'customer'].includes(e.who)) parts.push(e.who);
  for (const [key, label] of [
    ['status', 'HTTP'],
    ['count', 'count'],
    ['requestId', 'update'],
  ])
    if (Number.isSafeInteger(e[key]) && e[key] > 0) parts.push(`${label} ${e[key]}`);
  return `${e.at.slice(11, 19)} UTC  ${parts.join(' · ')}`;
}

// Each chat has its own bounded queue and rate-limit cooldown. A slow group cannot delay an owner DM or a credit.
export function attachOpsFeed({
  api,
  chatId,
  signal,
  activityOnly = false,
  customer = () => undefined,
  enabled = () => true,
  pause = (ms) => sleep(ms, undefined, { signal }),
}) {
  const pending = [];
  let running,
    omitted = 0,
    closing = false;
  async function drain() {
    try {
      while (pending.length && !signal.aborted) {
        let size = 0;
        const batch = [];
        while (batch.length < 12 && pending.length) {
          const length = (pending[0].card?.text ?? pending[0].base).length + 2;
          if (batch.length && size + length > 3850) break;
          batch.push(pending.shift());
          size += length;
        }
        const missed = omitted;
        omitted = 0;
        for (let attempt = 0; ; attempt++) {
          if (!enabled()) break;
          try {
            const disclose = activityOnly || (batch.some((row) => row.card) && (await api.privateGroup(chatId)));
            if (!enabled() || signal.aborted) break;
            const content = joinCards(batch, disclose, missed);
            try {
              await api.text(chatId, content, undefined, true);
            } catch (error) {
              // Telegram may reject a numeric profile mention due to the customer's privacy settings.
              // Only an explicit rejection is safe to resend; keep the ID and the rest of the card.
              if (error?.status !== 400 || !content.entities?.some((e) => e.url?.startsWith('tg://user?id=')))
                throw error;
              if (!enabled() || signal.aborted) break;
              const safe = activityOnly || (await api.privateGroup(chatId));
              if (!enabled() || signal.aborted) break;
              await api.text(
                chatId,
                safe
                  ? { ...content, entities: content.entities.filter((e) => !e.url?.startsWith('tg://user?id=')) }
                  : joinCards(batch, false, missed),
                undefined,
                true,
              );
            }
            break;
          } catch (error) {
            if (signal.aborted) return;
            if (error?.status === 429 && Number.isSafeInteger(error.retryAfter) && error.retryAfter > 0) {
              await pause(Math.min(2_147_483_647, error.retryAfter * 1000));
              if (!attempt && !signal.aborted) continue;
            }
            // A lost response may already have delivered the batch. Never feed a delivery failure back into itself.
            local({
              event: 'ops-feed-failed',
              level: 'warn',
              status: Number.isSafeInteger(error?.status) ? error.status : 0,
            });
            break;
          }
        }
        if (!closing || pending.length) await pause(3100);
      }
    } catch (error) {
      if (!signal.aborted) local({ event: 'ops-feed-interrupted', level: 'warn' });
    } finally {
      running = null;
    }
  }
  function receive(entry) {
    if (!enabled()) {
      pending.length = 0;
      omitted = 0;
      return;
    }
    if (activityOnly && !['user-start', 'language-saved'].includes(entry.event)) return;
    const text = line(entry);
    if (!text || signal.aborted) return;
    if (pending.length >= 256) {
      omitted++;
      return;
    }
    let card;
    if (Number.isSafeInteger(entry.userId) && entry.userId > 0) {
      try {
        card = customerCard(text, entry.userId, customer(entry.userId));
      } catch {
        local({ event: 'ops-context-unavailable', level: 'warn' });
        card = customerCard(text, entry.userId);
      }
    }
    pending.push({ base: text, card });
    if (!running) running = Promise.resolve().then(drain);
  }
  events.subscribe(receive);
  const close = () => {
    events.unsubscribe(receive);
    pending.length = 0;
  };
  signal.addEventListener('abort', close, { once: true });
  return () => {
    events.unsubscribe(receive);
    closing = true;
    return running;
  };
}
