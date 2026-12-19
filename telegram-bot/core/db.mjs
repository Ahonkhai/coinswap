// [FBP] fbp-backend · Versioned SQLite schema and synchronous write transactions.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { types } from 'node:util';

export const SCHEMA_VERSION = 1;
const migrations = [
  `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE admins (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE COLLATE NOCASE, pass_hash TEXT NOT NULL, totp_enc TEXT NOT NULL, totp_last_step INTEGER NOT NULL DEFAULT 0, role TEXT NOT NULL CHECK (role IN ('owner','operator')), telegram_id TEXT, failed_logins INTEGER NOT NULL DEFAULT 0, lock_count INTEGER NOT NULL DEFAULT 0, locked_until INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL DEFAULT 0, disabled_at INTEGER);
CREATE UNIQUE INDEX admins_one_owner ON admins(role) WHERE role = 'owner' AND disabled_at IS NULL;
CREATE TABLE invites (token_hash TEXT PRIMARY KEY, username TEXT NOT NULL COLLATE NOCASE, role TEXT NOT NULL CHECK (role IN ('owner','operator')), admin_id INTEGER REFERENCES admins(id), totp_enc TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, used_at INTEGER);
CREATE TABLE recovery_codes (admin_id INTEGER NOT NULL REFERENCES admins(id), code_hash TEXT NOT NULL, used_at INTEGER, PRIMARY KEY (admin_id, code_hash));
CREATE TABLE sessions (id_hash TEXT PRIMARY KEY, admin_id INTEGER NOT NULL REFERENCES admins(id), csrf TEXT NOT NULL, created_at INTEGER NOT NULL, seen_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, step_up_at INTEGER NOT NULL DEFAULT 0, ip TEXT NOT NULL, agent TEXT NOT NULL, revoked_at INTEGER);
CREATE INDEX sessions_admin ON sessions(admin_id);
CREATE TABLE login_attempts (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL);
CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL);
CREATE TABLE deposit_wallets (family TEXT NOT NULL, idx INTEGER NOT NULL, address TEXT NOT NULL, order_id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, PRIMARY KEY (family, idx), UNIQUE (family, address));
CREATE TABLE orders (id TEXT PRIMARY KEY, short TEXT NOT NULL UNIQUE, network TEXT NOT NULL CHECK (network IN ('testnet','mainnet')), status TEXT NOT NULL CHECK (status IN ('awaiting_deposit','confirming','held','paying','paid','refunding','refunded','expired','failed')), frozen INTEGER NOT NULL DEFAULT 0 CHECK (frozen IN (0,1)), version INTEGER NOT NULL DEFAULT 0, from_asset TEXT NOT NULL, to_asset TEXT NOT NULL, from_token TEXT NOT NULL DEFAULT '', to_token TEXT NOT NULL DEFAULT '', send_units TEXT NOT NULL, deposit_chain TEXT NOT NULL, deposit_family TEXT NOT NULL, deposit_idx INTEGER NOT NULL, deposit_address TEXT NOT NULL, payout_chain TEXT NOT NULL, payout_family TEXT NOT NULL, recipient TEXT NOT NULL, recipient_key TEXT NOT NULL, recipient_tag TEXT, refund_address TEXT, estimate TEXT NOT NULL, received_units TEXT, payout_units TEXT, fee_units TEXT, network_fee_units TEXT, rate TEXT, basis TEXT, payout_cents TEXT, fee_cents TEXT, aml_score INTEGER, aml TEXT, hold_reasons TEXT NOT NULL DEFAULT '[]', tags TEXT NOT NULL DEFAULT '[]', ip_hash TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, settled_at INTEGER);
CREATE INDEX orders_status ON orders(status, created_at);
CREATE INDEX orders_deposit ON orders(deposit_address);
CREATE INDEX orders_recipient ON orders(recipient_key);
CREATE TABLE order_events (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), at INTEGER NOT NULL, kind TEXT NOT NULL, actor TEXT NOT NULL, data TEXT NOT NULL DEFAULT '{}');
CREATE INDEX order_events_order ON order_events(order_id, at);
CREATE TABLE order_notes (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), admin_id INTEGER NOT NULL REFERENCES admins(id), at INTEGER NOT NULL, body TEXT NOT NULL);
CREATE TABLE deposits (id INTEGER PRIMARY KEY, order_id TEXT NOT NULL REFERENCES orders(id), chain TEXT NOT NULL, tx TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', asset TEXT NOT NULL, units TEXT NOT NULL, sender TEXT, block INTEGER, block_hash TEXT, confirmations INTEGER NOT NULL DEFAULT 0, need INTEGER NOT NULL DEFAULT 1, credited INTEGER NOT NULL DEFAULT 0 CHECK (credited IN (0,1)), status TEXT NOT NULL CHECK (status IN ('seen','confirmed','swept','reorged')), evidence TEXT NOT NULL DEFAULT '[]', seen_at INTEGER NOT NULL, confirmed_at INTEGER, UNIQUE (chain, tx, ref));
CREATE INDEX deposits_order ON deposits(order_id);
CREATE TABLE transfers (id INTEGER PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('payout','refund','sweep','gas','withdrawal')), order_id TEXT REFERENCES orders(id), chain TEXT NOT NULL, asset TEXT NOT NULL, from_address TEXT NOT NULL, to_address TEXT NOT NULL, units TEXT NOT NULL, fee_asset TEXT, status TEXT NOT NULL CHECK (status IN ('approved','signed','broadcast','confirmed','failed','cancelled')), tx TEXT, nonce INTEGER, fee_units TEXT, error TEXT, idem TEXT UNIQUE, requested_by TEXT NOT NULL, approved_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
CREATE UNIQUE INDEX transfers_one_settlement ON transfers(order_id) WHERE kind IN ('payout','refund') AND status NOT IN ('failed','cancelled');
CREATE INDEX transfers_status ON transfers(status);
CREATE TABLE address_book (id INTEGER PRIMARY KEY, chain TEXT NOT NULL, address TEXT NOT NULL, label TEXT NOT NULL, added_by TEXT NOT NULL, added_at INTEGER NOT NULL, usable_at INTEGER NOT NULL, removed_at INTEGER);
CREATE UNIQUE INDEX address_book_live ON address_book(chain, address) WHERE removed_at IS NULL;
CREATE TABLE blocklist (chain TEXT NOT NULL, address TEXT NOT NULL, reason TEXT NOT NULL, source TEXT NOT NULL, added_by TEXT, added_at INTEGER NOT NULL, PRIMARY KEY (chain, address));
CREATE TABLE audit (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL DEFAULT '', data TEXT NOT NULL DEFAULT '{}', ip TEXT NOT NULL DEFAULT '', prev TEXT NOT NULL, hash TEXT NOT NULL);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit BEGIN SELECT RAISE(ABORT, 'audit is append-only'); END;
CREATE TABLE health (key TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK (kind IN ('rpc','feed','engine','sanctions')), chain TEXT, ok INTEGER NOT NULL, latency_ms INTEGER, lag INTEGER, error TEXT, checked_at INTEGER NOT NULL);
CREATE TABLE cursors (chain TEXT NOT NULL, name TEXT NOT NULL, value TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (chain, name));
`,
];

export function openDb(file = ':memory:') {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA recursive_triggers=ON');
    if (file !== ':memory:') db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
    tx(db, () => {
      const initialized = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='meta'").get();
      const version = initialized ? db.prepare("SELECT value FROM meta WHERE key='schema_version'").get()?.value : '0';
      if (!/^(0|[1-9]\d*)$/.test(version) || Number(version) > SCHEMA_VERSION || (initialized && version === '0'))
        throw new Error('Unsupported database schema version');
      for (let i = Number(version); i < SCHEMA_VERSION; i++) {
        db.exec(migrations[i]);
        db.prepare('INSERT INTO meta(key,value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(
          'schema_version',
          String(i + 1),
        );
      }
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

let serial = 0n;
const frames = new WeakMap();

// A released savepoint isn't a commit. Keep notifications with their owning transaction.
export function afterCommit(db, fn) {
  const frame = frames.get(db);
  if (!frame || !frame.managed) throw new Error('Post-commit work requires a tx-managed outer transaction');
  frame.callbacks.push(fn);
}

export function tx(db, fn) {
  // Reject declared async functions before they schedule work which rollback cannot cancel.
  if (types.isAsyncFunction(fn)) throw new TypeError('Transaction callbacks must be synchronous');
  const parent = frames.get(db);
  const nested = db.isTransaction;
  const name = nested ? 'core_sp_' + ++serial : null;
  const frame = { managed: !nested || parent?.managed === true, callbacks: [] };
  db.exec(nested ? 'SAVEPOINT ' + name : 'BEGIN IMMEDIATE');
  frames.set(db, frame);
  let result;
  try {
    result = fn();
    if (typeof result?.then === 'function') {
      if (types.isPromise(result)) result.catch(() => {}); // The synchronous TypeError is the caller's failure.
      throw new TypeError('Transaction callbacks must be synchronous');
    }
    db.exec(nested ? 'RELEASE ' + name : 'COMMIT');
  } catch (error) {
    if (nested) {
      db.exec('ROLLBACK TO ' + name);
      db.exec('RELEASE ' + name);
    } else db.exec('ROLLBACK');
    throw error;
  } finally {
    if (parent) frames.set(db, parent);
    else frames.delete(db);
  }
  if (parent) for (const fn of frame.callbacks) parent.callbacks.push(fn);
  else for (const fn of frame.callbacks) fn();
  return result;
}
