// [FBP] fbp-backend · Single-worker desk controls; no wallet or Telegram credentials here.
import { DatabaseSync } from 'node:sqlite';
import { dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { log } from './log.mjs';

export const controls = Object.freeze({
  orders: 'New orders',
  group: 'Group logs',
  activity: 'User activity DMs',
  opened: 'New order DMs',
});
export function operationStore(file) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(
    'CREATE TABLE IF NOT EXISTS switches (name TEXT PRIMARY KEY, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)))',
  );
  const disabled = new Set(
    db
      .prepare('SELECT name FROM switches WHERE enabled=0')
      .all()
      .map((row) => row.name),
  );
  const save = db.prepare(
    'INSERT INTO switches(name,enabled) VALUES (?,?) ON CONFLICT(name) DO UPDATE SET enabled=excluded.enabled',
  );
  return {
    enabled: (key) => Object.hasOwn(controls, key) && !disabled.has(key),
    set(key, value) {
      if (!Object.hasOwn(controls, key) || typeof value !== 'boolean') throw new TypeError('Invalid desk setting');
      if (value === !disabled.has(key)) return;
      save.run(key, Number(value));
      if (value) disabled.delete(key);
      else disabled.add(key);
      log('control-changed', 'info', { control: key, enabled: value });
    },
    close: () => db.close(),
  };
}
