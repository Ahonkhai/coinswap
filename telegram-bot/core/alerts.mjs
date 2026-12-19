// [FBP] fbp-backend · Owner and operator alerts over the fixed-host Telegram transport.
import { setTimeout as sleep } from 'node:timers/promises';
import { telegram, TelegramError } from '../bot/telegram.mjs';

const types = new Set([
  'login.ok',
  'login.locked',
  'login.burst',
  'order.created',
  'order.large',
  'order.held',
  'order.frozen',
  'order.unfrozen',
  'order.approved',
  'order.refunding',
  'order.paid',
  'order.failed',
  'order.extra_deposit',
  'payout.stuck',
  'rpc.down',
  'rpc.recovered',
  'hot.low',
  'vault.revealed',
  'vault.exported',
  'settings.changed',
  'paused',
  'unpaused',
  'withdrawal.requested',
  'address.added',
]);
const fields = ['orderId', 'short', 'from', 'to', 'send', 'receive', 'reasons', 'actor', 'ip', 'chain', 'detail'];
const dayMs = 86_400_000;
const validChat = (id) => Number.isSafeInteger(id) && id > 0;
const utcDate = (ms) => new Date(ms).toISOString().slice(0, 10);
const midnightUtc = (ms) => Math.floor(ms / dayMs) * dayMs;
const log = (event, error) =>
  process.stderr.write(
    JSON.stringify({ event, level: 'warn', ...(error instanceof TelegramError && { status: error.status }) }) + '\n',
  );

function dollars(cents) {
  const n = BigInt(cents);
  const abs = n < 0n ? -n : n;
  return `${n < 0n ? '-' : ''}$${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
}

function facts(event) {
  const parts = [event.type];
  for (const field of fields) {
    const value = event[field];
    if (value == null) continue;
    const text = (Array.isArray(value) ? value.join(', ') : String(value))
      .replace(/\s+/gu, ' ')
      .replace(/(?:\b[a-z][a-z\d+.-]*:\/\/|\bwww\.|\b(?:[\w-]+\.)+[a-z]{2,}\b)\S*/giu, '[link omitted]')
      .trim();
    if (text) parts.push(`${field}: ${text}`);
  }
  if (event.usdCents != null) parts.push(`USD: ${dollars(event.usdCents)}`);
  return parts.join(' · ').slice(0, 4096);
}

function dailyText(start, data, changed) {
  return [
    `Daily summary: ${utcDate(start)} UTC`,
    `Paid: ${data.paid} · Volume: ${dollars(data.volumeCents)} · Fees: ${dollars(data.feesCents)} · Held: ${data.held}`,
    ...data.hot.map(({ family, address }) => `Hot ${family}: ${address}`),
    `Audit: ${data.audit.seq} ${data.audit.hash}`,
    `Vault id: ${data.vaultId ?? 'none'}`,
    ...(changed ? ['Vault changed since last export.'] : []),
  ].join('\n');
}

export function createAlerts({
  token,
  ownerChatId,
  recipients = () => [],
  state,
  summary,
  vault = null,
  fetcher = fetch,
  now = Date.now,
  signal,
  dailyHourUtc = () => 9,
}) {
  const enabled = Boolean(token) && validChat(ownerChatId);
  const controller = new AbortController();
  const lifetime = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  const api = telegram(token, lifetime, fetcher);
  const recent = new Map();
  const pending = [];
  let running = false;

  lifetime.addEventListener(
    'abort',
    () => {
      recent.clear();
      for (const job of pending.splice(0)) job.reject(lifetime.reason);
    },
    { once: true },
  );

  async function drain() {
    if (running) return;
    running = true;
    while (pending.length) {
      const { run, resolve, reject } = pending.shift();
      try {
        await run();
        resolve();
      } catch (error) {
        reject(error);
      }
    }
    running = false;
  }

  function enqueue(run) {
    return new Promise((resolve, reject) => {
      if (!enabled) throw Object.assign(new Error('Telegram alerts are disabled'), { code: 'telegram-off' });
      lifetime.throwIfAborted();
      if (pending.length >= 256) throw new Error('Telegram alert queue is full');
      pending.push({ run, resolve, reject });
      void drain();
    });
  }

  async function deliver(send) {
    for (let attempt = 0; ; attempt++) {
      lifetime.throwIfAborted();
      try {
        await send();
        return;
      } catch (error) {
        lifetime.throwIfAborted();
        if (!(error instanceof TelegramError)) throw new TelegramError(502);
        if (attempt || !error.retryAfter) throw error;
        await sleep(error.retryAfter * 1000, undefined, { signal: lifetime });
      }
    }
  }

  function coalesced(type, chain) {
    if (!type.startsWith('rpc.') && type !== 'hot.low') return false;
    const at = now();
    for (const [key, until] of recent) if (until <= at) recent.delete(key);
    const key = `${type}:${chain ?? ''}`;
    if (recent.has(key)) return true;
    recent.set(key, at + 600_000);
    return false;
  }

  function emit(event) {
    if (!enabled || lifetime.aborted) return;
    try {
      const type = event?.type;
      if (!types.has(type)) {
        log('alert-unknown-type');
        return;
      }
      if (coalesced(type, event.chain)) return;
      const text = facts(event);
      const failed = (error) => {
        if (!lifetime.aborted) log('alert-delivery-failed', error);
      };
      const send = (id) => deliver(() => api.text(id, text)).catch(failed);
      enqueue(async () => {
        await send(ownerChatId);
        if (!type.startsWith('order.') || lifetime.aborted) return;
        const seen = new Set([ownerChatId]);
        for (const { chatId, role } of recipients()) {
          if (role !== 'operator' || !validChat(chatId) || seen.has(chatId)) continue;
          seen.add(chatId);
          await send(chatId);
        }
      }).catch(failed);
    } catch (error) {
      log('alert-event-dropped', error);
    }
  }

  async function daily() {
    if (!enabled || lifetime.aborted) return;
    await enqueue(async () => {
      const at = now();
      const today = utcDate(at);
      if (new Date(at).getUTCHours() < dailyHourUtc() || state.get('alerts.daily_at') === today) return;
      const end = midnightUtc(at);
      const start = end - dayMs;
      const data = await summary(start, end);
      const changed = vault && vault.updatedAt > Number(state.get('alerts.vault_sent_at') || 0);
      const text = dailyText(start, data, changed);
      await deliver(() => api.text(ownerChatId, text));
      state.set('alerts.daily_at', today);
    });
  }

  function sendVault() {
    return enqueue(async () => {
      if (!vault) throw new Error('Vault is unavailable');
      const at = now();
      const end = midnightUtc(at);
      const id = vault.id ?? state.get('vault_id') ?? (await summary(end - dayMs, end)).vaultId;
      if (!id) throw new Error('Vault id is unavailable');
      const caption = `Vault id: ${id} · ${new Date(at).toISOString()}`;
      const bytes = vault.fileBytes();
      await deliver(() => api.document(ownerChatId, bytes, 'safe.safe.lol.txt', caption));
      state.set('alerts.vault_sent_at', String(now()));
    });
  }

  return {
    enabled,
    emit,
    daily,
    sendVault,
    test: (chatId) => enqueue(() => deliver(() => api.text(chatId, 'Telegram alerts test.'))),
    close: () => controller.abort(),
  };
}
