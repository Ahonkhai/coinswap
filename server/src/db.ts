import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Order lifecycle:
 *   awaiting_deposit → confirming (deposit seen) → confirmed (enough confirmations)
 *   → paying (payout signed/broadcast) → paid
 * Side exits: expired (no deposit in time), review (needs the operator), refunded.
 */
export type OrderStatus = 'awaiting_deposit' | 'confirming' | 'confirmed' | 'paying' | 'paid' | 'review' | 'expired' | 'refunded';

export interface OrderRow {
  id: number;
  token_hash: string;
  status: OrderStatus;
  from_asset: string;
  to_asset: string;
  send_amount: string; // what the customer said they would send (base units)
  quoted_receive: string; // estimate at creation (base units of to_asset)
  recipient: string;
  deposit_address: string;
  deposit_index: number;
  deposit_seen: string | null; // base units seen, not yet confirmed
  deposit_amount: string | null; // confirmed base units
  deposit_confirmed_at: number | null;
  payout_amount: string | null;
  payout_usd: number | null;
  review_reason: string | null;
  sweep_status: string | null; // null | pending | gas_sent | done | not_needed | failed
  sweep_txid: string | null;
  payout_txid?: string | null; // edge copy only
  created_at: number;
  expires_at: number;
  updated_at: number;
}

export interface PayoutRow {
  order_id: number;
  chain: string;
  asset: string;
  to_address: string;
  amount: string;
  status: 'preparing' | 'signed' | 'broadcast' | 'confirmed' | 'failed';
  txid: string | null;
  raw_tx: string | null;
  usd_value: number;
  error: string | null;
  created_at: number;
  updated_at: number;
}

const MIGRATIONS = [
  `CREATE TABLE orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL,
    status TEXT NOT NULL,
    from_asset TEXT NOT NULL,
    to_asset TEXT NOT NULL,
    send_amount TEXT NOT NULL,
    quoted_receive TEXT NOT NULL,
    recipient TEXT NOT NULL,
    deposit_address TEXT NOT NULL UNIQUE,
    deposit_index INTEGER NOT NULL,
    deposit_seen TEXT,
    deposit_amount TEXT,
    deposit_confirmed_at INTEGER,
    payout_amount TEXT,
    payout_usd REAL,
    review_reason TEXT,
    sweep_status TEXT,
    sweep_txid TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX orders_status ON orders(status)`,
  `CREATE TABLE payouts (
    order_id INTEGER PRIMARY KEY REFERENCES orders(id),
    chain TEXT NOT NULL,
    asset TEXT NOT NULL,
    to_address TEXT NOT NULL,
    amount TEXT NOT NULL,
    status TEXT NOT NULL,
    txid TEXT,
    raw_tx TEXT,
    usd_value REAL NOT NULL,
    error TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER,
    kind TEXT NOT NULL,
    detail TEXT,
    at INTEGER NOT NULL
  )`,
  `CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // Bitcoin deposit addresses whose coins the payout engine may spend.
  `CREATE TABLE btc_spendable (address TEXT PRIMARY KEY, derivation_index INTEGER NOT NULL, empty INTEGER NOT NULL DEFAULT 0)`,
  // Litecoin and Dogecoin share the spendable-deposit table with Bitcoin.
  `ALTER TABLE btc_spendable ADD COLUMN chain TEXT NOT NULL DEFAULT 'bitcoin'`,
  // Split mode: deposit addresses the signer has prepared for the edge to hand out.
  `CREATE TABLE deposit_pool (
    deposit_index INTEGER PRIMARY KEY,
    chain TEXT NOT NULL,
    address TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    pushed INTEGER NOT NULL DEFAULT 0,
    order_id INTEGER
  )`,
  // Edge only: the payout transaction id, as reported by the signer.
  `ALTER TABLE orders ADD COLUMN payout_txid TEXT`,
];

export type Db = ReturnType<typeof openDb>;

export function openDb(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (v INTEGER NOT NULL)');
  const row = db.prepare('SELECT v FROM schema_version').get() as { v: number } | undefined;
  let v = row?.v ?? 0;
  if (!row) db.prepare('INSERT INTO schema_version (v) VALUES (0)').run();
  for (; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN');
    db.exec(MIGRATIONS[v]);
    db.prepare('UPDATE schema_version SET v = ?').run(v + 1);
    db.exec('COMMIT');
  }

  const now = () => Date.now();

  /** Run fn inside a transaction (all or nothing). */
  function tx<T>(fn: () => T): T {
    db.exec('BEGIN IMMEDIATE');
    try {
      const out = fn();
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    }
  }

  return {
    raw: db,
    tx,
    now,
    event(orderId: number | null, kind: string, detail?: unknown) {
      db.prepare('INSERT INTO events (order_id, kind, detail, at) VALUES (?, ?, ?, ?)').run(
        orderId, kind, detail === undefined ? null : JSON.stringify(detail), now(),
      );
    },
    getOrder(id: number) {
      return db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as OrderRow | undefined;
    },
    ordersWithStatus(...statuses: OrderStatus[]) {
      const q = `SELECT * FROM orders WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY id`;
      return db.prepare(q).all(...statuses) as unknown as OrderRow[];
    },
    updateOrder(id: number, fields: Partial<OrderRow>) {
      const keys = Object.keys(fields);
      if (!keys.length) return;
      const set = [...keys.map((k) => `${k} = ?`), 'updated_at = ?'].join(', ');
      db.prepare(`UPDATE orders SET ${set} WHERE id = ?`).run(...(keys.map((k) => (fields as Record<string, unknown>)[k]) as never[]), now(), id);
    },
    getPayout(orderId: number) {
      return db.prepare('SELECT * FROM payouts WHERE order_id = ?').get(orderId) as PayoutRow | undefined;
    },
    updatePayout(orderId: number, fields: Partial<PayoutRow>) {
      const keys = Object.keys(fields);
      const set = [...keys.map((k) => `${k} = ?`), 'updated_at = ?'].join(', ');
      db.prepare(`UPDATE payouts SET ${set} WHERE order_id = ?`).run(...(keys.map((k) => (fields as Record<string, unknown>)[k]) as never[]), now(), orderId);
    },
    /** USD paid out (or committed) in the last 24 hours, for the daily cap. */
    paidUsdLast24h(): number {
      const r = db.prepare(`SELECT COALESCE(SUM(usd_value), 0) AS s FROM payouts WHERE status != 'failed' AND created_at > ?`).get(now() - 86_400_000) as { s: number };
      return r.s;
    },
    getSetting(key: string) {
      return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
    },
    setSetting(key: string, value: string) {
      db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
    },
  };
}
