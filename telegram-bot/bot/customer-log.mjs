// [FBP] fbp-backend · Minimal, last-observed Telegram identity for private staff alerts.
import { bold, code, rich } from './card-text.mjs';
import { routes } from './networks.mjs';
import { assets } from '../assets.js';

const day = 86400000;
const displayName = (s) =>
  Array.from(
    s
      .normalize('NFC')
      .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim(),
  )
    .slice(0, 64)
    .join('');
const handle = (s) => (typeof s === 'string' && /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/.test(s) ? s : '');
export function profileStore(db, now = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS log_profile(chat INTEGER PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL, observed INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS log_profile_age ON log_profile(observed)`);
  const prune = db.prepare('DELETE FROM log_profile WHERE observed < ?');
  const save = db.prepare(
    `INSERT INTO log_profile(chat,name,username,observed) VALUES (?,?,?,?) ON CONFLICT(chat) DO UPDATE SET name=excluded.name, username=excluded.username, observed=excluded.observed WHERE name<>excluded.name OR username<>excluded.username OR observed<=excluded.observed-86400000`,
  );
  const find = db.prepare('SELECT name,username FROM log_profile WHERE chat=? AND observed>=?');
  let nextPrune = 0;
  return {
    observe(sender) {
      const time = now();
      if (time >= nextPrune) {
        prune.run(time - 30 * day);
        nextPrune = time + day;
      }
      const name = displayName([sender.first_name, sender.last_name].filter((s) => typeof s === 'string').join(' '));
      save.run(sender.id, name, handle(sender.username), time);
    },
    profile: (id) => find.get(id, now() - 30 * day),
  };
}

export function customerCard(base, id, context) {
  const { profile, locale, swaps } = context ?? {};
  const username = handle(profile?.username);
  const parts = [
    bold(base),
    '\nCustomer: ',
    {
      type: 'text_link',
      text: profile?.name || 'Open profile',
      fields: { url: username ? `https://t.me/${username}` : `tg://user?id=${id}` },
    },
    ...(username ? [' · ', code(`@${username}`)] : []),
    ' · ID ',
    code(String(id)),
  ];
  if (['en', 'fr', 'ru', 'zh', 'es'].includes(locale)) parts.push(` · ${locale}`);
  if (swaps) {
    parts.push(`\nActive swaps: ${swaps.total}`);
    for (const o of swaps.rows) {
      if (!Object.hasOwn(routes, o.network) || !Object.hasOwn(assets, o.to)) continue;
      parts.push(
        '\n',
        code(`#${o.ref}`),
        ` · ${o.amount} ${routes[o.network].asset} → ${o.to} · ${routes[o.network].label} · ${o.stage}`,
      );
    }
    if (swaps.total > swaps.rows.length) parts.push(`\n+${swaps.total - swaps.rows.length} more`);
  }
  return rich(...parts);
}

export function joinCards(batch, disclose, omitted) {
  let text = '';
  const entities = [];
  for (const row of batch) {
    if (text) text += '\n\n';
    const offset = text.length;
    if (disclose && row.card) {
      text += row.card.text;
      for (const e of row.card.entities) entities.push({ ...e, offset: offset + e.offset });
    } else text += row.base;
  }
  if (omitted) text += `\n${omitted} additional events in local logs.`;
  return entities.length ? { text, entities } : text;
}
