// [FBP] fbp-backend · Private chat language preferences shared by the quote and custody modes.
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { languages, translate } from './translations.mjs';
import { bold, localizeRich, rich } from './card-text.mjs';
import { admission } from '../core/admission.mjs';
import { log } from '../core/log.mjs';
import { profileStore } from './customer-log.mjs';

export function languageStore(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE IF NOT EXISTS chat_language (chat INTEGER PRIMARY KEY, locale TEXT NOT NULL)');
  const get = db.prepare('SELECT locale FROM chat_language WHERE chat = ?');
  const put = db.prepare(
    'INSERT INTO chat_language VALUES (?, ?) ON CONFLICT(chat) DO UPDATE SET locale = excluded.locale',
  );
  return {
    ...profileStore(db),
    get: (id) => get.get(id)?.locale,
    set(id, lang) {
      if (!Object.hasOwn(languages, lang)) throw new Error('Unknown language');
      put.run(id, lang);
    },
    close: () => db.close(),
  };
}

export function languageApi(api, store) {
  const render = (content, locale) => {
    if (!locale || locale === 'en') return content;
    return typeof content === 'string'
      ? translate(content, locale)
      : localizeRich(content, (s) => translate(s, locale));
  };
  const rows = (keyboard, locale) =>
    !locale || locale === 'en'
      ? keyboard
      : keyboard?.map((row) => row.map((b) => ({ ...b, text: translate(b.text, locale) })));
  return {
    ...api,
    text(id, content, keyboard) {
      const lang = store.get(id);
      return api.text(id, render(content, lang), rows(keyboard, lang));
    },
    photo(id, previousId, key, content, keyboard, silent) {
      const lang = store.get(id);
      const media = typeof key === 'string' && lang && lang !== 'en' ? 'neutral' : key;
      return api.photo(id, previousId, media, render(content, lang), rows(keyboard, lang), silent);
    },
    answer(tap, text, id) {
      return api.answer(tap, id ? translate(text, store.get(id)) : text);
    },
  };
}
const flags = { ru: '🇷🇺', en: '🇬🇧', zh: '🇨🇳', es: '🇪🇸', fr: '🇫🇷' };
const languageRows = [['ru', 'en'], ['zh', 'es'], ['fr']];
const prompt = rich(bold('Choose a language'), '\nВыберите язык · 请选择语言\nElige un idioma · Choisissez une langue');
export function languageGate(handle, api, store, { adminId = null, now } = {}) {
  const budget = admission({ perPeer: 12, total: 60, windowMs: 10_000, now });
  // Keep servicing existing deposits when the public budget fills up.
  const ownerBudget = admission({ perPeer: 12, total: 12, windowMs: 10_000, now });
  const pending = new Map();
  let lastStartId;
  async function show(id, command, current) {
    const buttons = languageRows.map((row) =>
      row.map((lang) => ({
        text: `${flags[lang]} ${languages[lang]}`,
        callback_data: `lang:${lang}`,
        style: current === lang ? 'success' : 'primary',
      })),
    );
    const mid = await api.photo(id, pending.get(id)?.mid, 'language', prompt, buttons);
    if (!pending.has(id) && pending.size >= 2048) pending.delete(pending.keys().next().value);
    pending.set(id, { mid, command, resume: !current });
  }
  return async (update) => {
    const tap = update?.callback_query,
      msg = tap ? tap.message : update?.message;
    const id = msg?.chat?.id,
      sender = tap ? tap.from : msg?.from;
    if (
      !Number.isSafeInteger(update?.update_id) ||
      update.update_id < 0 ||
      msg?.chat?.type !== 'private' ||
      !Number.isSafeInteger(id) ||
      id < 1 ||
      sender?.id !== id ||
      sender.is_bot ||
      !Number.isSafeInteger(msg.message_id) ||
      msg.message_id < 1
    )
      return;
    if (tap) {
      if (
        typeof tap.id !== 'string' ||
        !tap.id ||
        tap.id.length > 256 ||
        typeof tap.data !== 'string' ||
        !tap.data ||
        Buffer.byteLength(tap.data) > 64
      )
        return;
    } else if (typeof msg.text !== 'string' || !msg.text || msg.text.length > 512) return;
    // Drop excess updates before storage, acknowledgments, session creation or sends.
    if ((id === adminId ? ownerBudget : budget)(id)) return;
    try {
      store.observe?.(sender);
    } catch {
      log('profile-save-failed', 'warn', { requestId: update.update_id });
    }
    const current = store.get(id);
    if (current && !tap) {
      const cmd = msg.text.trim().split(/\s+/, 1)[0];
      if (cmd === '/status' || cmd === '/swap')
        log(cmd === '/status' ? 'status-requested' : 'swap-requested', 'info', {
          requestId: update.update_id,
          userId: id,
        });
    }
    if (!tap && /^\/start(?:\s|$)/.test(msg.text.trim()) && lastStartId !== update.update_id) {
      lastStartId = update.update_id; // The poller may retry a flood-limited reply to this update.
      log('user-start', 'info', {
        requestId: update.update_id,
        userId: id,
        visit: current ? 'returning' : 'onboarding',
        entry: /^\/start\s+pay_/.test(msg.text.trim())
          ? 'checkout'
          : /^\/start\s+status_/.test(msg.text.trim())
            ? 'status link'
            : 'direct',
      });
    }
    if (!tap && (msg.text === '/language' || !current)) {
      const command =
        !current && /^\/(?:start|swap|help|top|status|id)(?:\s|$)/.test(msg.text ?? '')
          ? msg.text.slice(0, 256)
          : '/start';
      return show(id, command, current);
    }
    if (tap && typeof tap.data === 'string' && tap.data.startsWith('lang:')) {
      const state = pending.get(id),
        choice = tap.data.slice(5);
      if (!state || state.mid !== msg.message_id || !Object.hasOwn(languages, choice))
        return api.answer(tap.id, translate('Use the newest card.', current));
      const ack = Promise.allSettled([api.answer(tap.id)]);
      store.set(id, choice);
      if (choice !== current)
        log('language-saved', 'info', { requestId: update.update_id, userId: id, locale: choice });
      if (state.resume)
        await handle({
          update_id: update.update_id,
          message: { message_id: msg.message_id, chat: msg.chat, from: sender, text: state.command },
        });
      else await api.text(id, translate('Language saved.', choice));
      pending.delete(id);
      api.remove(id, state.mid);
      await ack;
      return;
    }
    if (!current) return show(id, '/start', current);
    return handle(update);
  };
}
