// [FBP] fbp-backend · Manual-settlement desk: one fresh deposit address per order on the route the customer picks
// (bot/networks.mjs), deposits confirmed by several keyless providers (bot/watchers.mjs), payouts sent by the owner
// by hand. Temporary until automatic settlement replaces it.
import { randomInt, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { assets } from '../assets.js';
import { moneroViewKey } from '../chains/keys.mjs';
import { formatUnits, parseAmount } from '../quote.js';
import { sendBounds } from '../quote-settings.js';
import { floors, routes } from './networks.mjs';
import { tonAccount } from '../ton-address.js';
import { scanBatch } from './scan-batch.mjs';
import { log } from '../core/log.mjs';

export const DEPOSIT_WINDOW = 60 * 60_000;
// Late deposits still credit for a day; after that an empty order expires and is no longer polled.
const WATCH_FOR = 24 * 60 * 60_000;
const MAX_OPEN = 3;
const MAX_WATCHED = 100;
const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const newShort = () => Array.from({ length: 6 }, () => alphabet[randomInt(alphabet.length)]).join('');
const orderEvent = (event, order, amount) =>
  log(event, 'info', {
    order: order.short,
    userId: order.chatId,
    network: order.network,
    to: order.receiveAsset,
    amount,
    expected: order.send,
    estimate: order.receiveAmount,
  });

export class DeskError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

const schema = `
CREATE TABLE IF NOT EXISTS desk_orders (
  short TEXT PRIMARY KEY,
  chat_id INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('awaiting', 'received', 'paid', 'expired')),
  network TEXT NOT NULL,
  send_asset TEXT NOT NULL,
  send_units TEXT NOT NULL,
  receive_asset TEXT NOT NULL,
  receive_amount TEXT NOT NULL,
  recipient TEXT NOT NULL,
  recipient_tag TEXT,
  deposit_index INTEGER,
  deposit_address TEXT NOT NULL,
  deposit_comment TEXT UNIQUE,
  received_units TEXT NOT NULL DEFAULT '0',
  deposit_txs TEXT NOT NULL DEFAULT '[]',
  payout_note TEXT,
  key_sent_at INTEGER,
  owner_notified TEXT NOT NULL DEFAULT '0',
  customer_notified TEXT NOT NULL DEFAULT '0',
  seen_units TEXT NOT NULL DEFAULT '0',
  seen_notified INTEGER NOT NULL DEFAULT 0,
  card_message_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK ((network = 'GRAM' AND deposit_comment IS NOT NULL AND deposit_index IS NULL) OR
         (network != 'GRAM' AND deposit_comment IS NULL AND deposit_index IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS desk_orders_chat ON desk_orders (chat_id, created_at);
CREATE INDEX IF NOT EXISTS desk_orders_status ON desk_orders (status, created_at);`;

function view(r) {
  if (!r) return null;
  const places = assets[r.send_asset].places;
  return {
    short: r.short,
    chatId: Number(r.chat_id),
    network: r.network,
    status: r.status,
    sendAsset: r.send_asset,
    sendUnits: BigInt(r.send_units),
    send: formatUnits(BigInt(r.send_units), places),
    receivedUnits: BigInt(r.received_units),
    received: formatUnits(BigInt(r.received_units), places),
    receiveAsset: r.receive_asset,
    receiveAmount: r.receive_amount,
    pricing: r.quote_pricing ? JSON.parse(r.quote_pricing) : null,
    recipient: r.recipient,
    tag: r.recipient_tag,
    index: r.deposit_index === null ? null : Number(r.deposit_index),
    comment: r.deposit_comment,
    address: r.deposit_address,
    txs: JSON.parse(r.deposit_txs),
    note: r.payout_note,
    keySentAt: r.key_sent_at === null ? null : Number(r.key_sent_at),
    ownerNotified: BigInt(r.owner_notified),
    customerNotified: BigInt(r.customer_notified),
    seenUnits: BigInt(r.seen_units),
    seen: formatUnits(BigInt(r.seen_units), places),
    seenNotified: Boolean(r.seen_notified),
    cardId: r.card_message_id === null ? null : Number(r.card_message_id),
    createdAt: Number(r.created_at),
    payBy: Number(r.created_at) + DEPOSIT_WINDOW,
  };
}

export function createDesk({ file, vault, gramWallet = '', now = Date.now, accepting = () => true }) {
  if (gramWallet && !tonAccount(gramWallet)) throw new DeskError('bad-gram-wallet');
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL;' + schema);
  // Older databases gain new columns in place. Orders credited before the notice queue existed were already
  // announced, so they start out as notified.
  const columns = new Set(
    db
      .prepare('PRAGMA table_info(desk_orders)')
      .all()
      .map((c) => c.name),
  );
  if (!columns.has('key_sent_at')) db.exec('ALTER TABLE desk_orders ADD COLUMN key_sent_at INTEGER');
  if (!columns.has('owner_notified'))
    db.exec(`ALTER TABLE desk_orders ADD COLUMN owner_notified TEXT NOT NULL DEFAULT '0';
      ALTER TABLE desk_orders ADD COLUMN customer_notified TEXT NOT NULL DEFAULT '0';
      UPDATE desk_orders SET owner_notified = received_units, customer_notified = received_units;`);
  // Deposits seen before the amount was stored count as announced up to what is already confirmed.
  if (!columns.has('seen_units'))
    db.exec(`ALTER TABLE desk_orders ADD COLUMN seen_units TEXT NOT NULL DEFAULT '0';
      ALTER TABLE desk_orders ADD COLUMN seen_notified INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE desk_orders ADD COLUMN card_message_id INTEGER;
      UPDATE desk_orders SET seen_units = received_units;`);
  // Deposit indexes were unique while every order used the TRON key family. Each family counts its own, so the table
  // is rebuilt without that constraint. Orders from before networks existed are all TRON (TRC-20).
  if (!columns.has('deposit_comment')) {
    const kept = db
      .prepare('PRAGMA table_info(desk_orders)')
      .all()
      .map((c) => c.name)
      .join(', ');
    db.exec('BEGIN');
    try {
      db.exec(`DROP INDEX IF EXISTS desk_orders_chat;
        DROP INDEX IF EXISTS desk_orders_status;
        ALTER TABLE desk_orders RENAME TO desk_orders_old;
        ${schema}
        INSERT INTO desk_orders (${columns.has('network') ? '' : 'network, '}${kept})
          SELECT ${columns.has('network') ? '' : "'TRC20', "}${kept} FROM desk_orders_old;
        DROP TABLE desk_orders_old;
        COMMIT;`);
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  // Additive only. A null snapshot means the original order predates the fee disclosure.
  if (!columns.has('quote_pricing')) db.exec('ALTER TABLE desk_orders ADD COLUMN quote_pricing TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS desk_watch_window ON desk_orders (status, created_at)');
  db.exec(
    'CREATE UNIQUE INDEX IF NOT EXISTS desk_unique_wallet ON desk_orders (deposit_address) WHERE deposit_comment IS NULL',
  );
  db.exec(
    'CREATE TABLE IF NOT EXISTS recovery_receipts (vault_id TEXT NOT NULL, address TEXT NOT NULL, admin_id INTEGER NOT NULL, PRIMARY KEY(vault_id,address,admin_id))',
  );
  const one = db.prepare('SELECT * FROM desk_orders WHERE short = ?');
  const openCount = db.prepare(
    "SELECT COUNT(*) AS n FROM desk_orders WHERE chat_id = ? AND status = 'awaiting' AND received_units = '0' AND created_at > ?",
  );
  const watchCount = db.prepare("SELECT COUNT(*) AS n FROM desk_orders WHERE status = 'awaiting' AND created_at > ?");
  // Match the open-order panel, but scope every row (and the count) to this customer.
  const activeByChat = db.prepare(`SELECT short AS ref, network, receive_asset AS dest, send_units AS units,
    CASE WHEN status='received' THEN 'payout pending' WHEN received_units!='0' THEN 'partial deposit'
      WHEN seen_units!='0' THEN 'deposit seen' ELSE 'awaiting deposit' END AS stage, COUNT(*) OVER() AS total
    FROM desk_orders WHERE chat_id=? AND (status='received' OR (status='awaiting' AND (seen_units!='0' OR received_units!='0' OR created_at>?)))
    ORDER BY (status='received') DESC, created_at DESC, rowid DESC LIMIT 3`);
  let inFlight = 0;
  const allocating = new Map(); // Count orders in the async vault write before their SQLite row exists.
  const insert = db.prepare(
    `INSERT INTO desk_orders (short, chat_id, status, network, send_asset, send_units, receive_asset, receive_amount,
      recipient, recipient_tag, deposit_index, deposit_address, deposit_comment, created_at, updated_at, quote_pricing)
     VALUES (?, ?, 'awaiting', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const told = {
    owner: db.prepare('UPDATE desk_orders SET owner_notified = ? WHERE short = ?'),
    customer: db.prepare('UPDATE desk_orders SET customer_notified = ? WHERE short = ?'),
  };
  const get = (short) => view(one.get(short));
  const list = (sql, ...args) =>
    db
      .prepare(sql)
      .all(...args)
      .map(view);
  return {
    get,
    get gramEnabled() {
      return Boolean(gramWallet);
    },
    enableGram(address) {
      if (!tonAccount(address) || (gramWallet && gramWallet !== address)) throw new DeskError('bad-gram-wallet');
      gramWallet = address;
    },
    backupSent: (address, adminId) =>
      Boolean(
        db
          .prepare('SELECT 1 FROM recovery_receipts WHERE vault_id=? AND address=? AND admin_id=?')
          .get(vault.id, address, adminId),
      ),
    markBackupSent: (address, adminId) =>
      db.prepare('INSERT OR IGNORE INTO recovery_receipts VALUES (?,?,?)').run(vault.id, address, adminId),
    async open({ chatId, quote, recipient, network }) {
      if (!accepting()) throw new DeskError('desk-paused');
      const route = Object.hasOwn(routes, network) ? routes[network] : null;
      if (route?.asset !== quote.from || !Object.hasOwn(assets, quote.to)) throw new DeskError('pair-not-supported');
      if (!gramWallet && (network === 'GRAM' || quote.to === 'GRAM')) throw new DeskError('route-unavailable');
      const places = assets[route.asset].places;
      const amount = parseAmount(quote.send, places);
      if (!amount || amount.units <= 0n) throw new DeskError('bad-amount');
      if (amount.units < (parseAmount(floors[network] ?? '0', places)?.units ?? 0n))
        throw new DeskError('below-minimum');
      if (![quote.rate, quote.fee, quote.feeUsd].every((v) => typeof v === 'string' && v.length > 0))
        throw new DeskError('missing-pricing');
      if (typeof quote.sendPrice !== 'string' || !/^[1-9]\d{0,47}$/.test(quote.sendPrice))
        throw new DeskError('missing-pricing');
      const { min, max } = sendBounds(BigInt(quote.sendPrice), places);
      if (amount.units < min) throw new DeskError('below-minimum');
      if (amount.units > max) throw new DeskError('above-maximum');
      // Each order burns a vault index and rewrites the vault file: cap unpaid orders per chat.
      const active = allocating.get(chatId) ?? 0;
      if (openCount.get(chatId, now() - DEPOSIT_WINDOW).n + active >= MAX_OPEN) throw new DeskError('too-many-open');
      if (watchCount.get(now() - WATCH_FOR).n + inFlight >= MAX_WATCHED) throw new DeskError('desk-capacity');
      let short = newShort();
      while (one.get(short)) short = newShort();
      const comment = network === 'GRAM' ? `CS-${randomUUID()}` : null;
      let wallet;
      if (comment) wallet = { address: gramWallet, index: null };
      else {
        allocating.set(chatId, active + 1);
        inFlight++;
        try {
          wallet = await vault.allocate(route.family, { orderId: short });
        } finally {
          inFlight--;
          const remaining = allocating.get(chatId) - 1;
          if (remaining) allocating.set(chatId, remaining);
          else allocating.delete(chatId);
        }
      }
      const at = now();
      insert.run(
        short,
        chatId,
        network,
        route.asset,
        String(amount.units),
        quote.to,
        quote.receive,
        recipient.address,
        recipient.tag || null,
        wallet.index,
        wallet.address,
        comment,
        at,
        at,
        JSON.stringify({ rate: quote.rate, fee: quote.fee, feeUsd: quote.feeUsd }),
      );
      const opened = get(short);
      orderEvent('order-opened', opened, opened.send);
      return opened;
    },
    activeFor(chatId) {
      const rows = activeByChat.all(chatId, now() - DEPOSIT_WINDOW);
      return {
        total: rows[0]?.total ?? 0,
        rows: rows.map((o) => ({
          ref: o.ref,
          network: o.network,
          to: o.dest,
          stage: o.stage,
          amount: formatUnits(BigInt(o.units), assets[routes[o.network].asset].places),
        })),
      };
    },
    workload() {
      return {
        watched: watchCount.get(now() - WATCH_FOR).n,
        pending: db.prepare("SELECT COUNT(*) AS n FROM desk_orders WHERE status = 'received'").get().n,
      };
    },
    recent() {
      return list(
        `SELECT * FROM desk_orders WHERE status = 'received' OR (status = 'awaiting' AND (received_units != '0' OR seen_units != '0' OR created_at > ?))
         ORDER BY (status = 'received') DESC, created_at DESC LIMIT 15`,
        now() - DEPOSIT_WINDOW,
      );
    },
    latestFor(chatId) {
      return view(
        db
          .prepare('SELECT * FROM desk_orders WHERE chat_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1')
          .get(chatId),
      );
    },
    watching() {
      return list(
        "SELECT * FROM desk_orders WHERE status = 'awaiting' AND created_at > ? ORDER BY created_at",
        now() - WATCH_FOR,
      );
    },
    // `units` is the most any provider reports, unconfirmed included. Each change is announced to the customer.
    seen(short, units) {
      db.prepare(
        'UPDATE desk_orders SET seen_units = ?, seen_notified = 0, key_sent_at = COALESCE(key_sent_at, ?) WHERE short = ?',
      ).run(String(units), now(), short);
    },
    seenNotified(short) {
      db.prepare('UPDATE desk_orders SET seen_notified = 1 WHERE short = ?').run(short);
    },
    setCard(short, messageId) {
      db.prepare('UPDATE desk_orders SET card_message_id = ? WHERE short = ?').run(messageId, short);
    },
    // `units` is the confirmed total into the address. Only growth changes the order.
    credit(short, units, txs) {
      const o = get(short);
      if (!o || o.status !== 'awaiting' || units <= o.receivedUnits) return null;
      db.prepare(
        "UPDATE desk_orders SET received_units = ?, deposit_txs = ?, status = ?, updated_at = ? WHERE short = ? AND status = 'awaiting'",
      ).run(String(units), JSON.stringify(txs), units >= o.sendUnits ? 'received' : 'awaiting', now(), short);
      const credited = get(short);
      orderEvent(credited.status === 'received' ? 'deposit-received' : 'deposit-partial', credited, credited.received);
      return credited;
    },
    // Credits whose owner or customer notice has not been delivered yet.
    unnotified() {
      return list(
        `SELECT * FROM desk_orders WHERE status IN ('awaiting', 'received')
         AND (received_units != owner_notified OR received_units != customer_notified
           OR (key_sent_at IS NOT NULL AND seen_notified = 0)) ORDER BY created_at`,
      );
    },
    notified(short, who, units) {
      told[who].run(String(units), short);
    },
    markPaid(short, note) {
      const r = db
        .prepare(
          "UPDATE desk_orders SET status = 'paid', payout_note = ?, updated_at = ? WHERE short = ? AND status IN ('awaiting', 'received')",
        )
        .run(note, now(), short);
      if (!r.changes) return null;
      const paid = get(short);
      orderEvent('order-paid', paid, paid.received);
      return paid;
    },
    expireDue() {
      const at = now();
      const { changes } = db
        .prepare(
          "UPDATE desk_orders SET status = 'expired', updated_at = ? WHERE status = 'awaiting' AND received_units = '0' AND created_at <= ?",
        )
        .run(at, at - WATCH_FOR);
      if (changes) log('orders-expired', 'info', { count: changes });
    },
    key: (order) =>
      order.network === 'GRAM' ? null : vault.reveal({ family: routes[order.network].family, index: order.index }),
    // What the Monero watcher needs to recognise deposits. It cannot spend.
    moneroViewKey: () => moneroViewKey(vault.reveal({ family: 'xmr', index: 0 })),
    backup: () => vault.fileBytes(),
    close: () => db.close(),
  };
}

// `check(order, { confirm })` is createWatchers().check. `onSeen` runs once per order at the first sight of money and
// must throw when delivery fails, so the next pass offers the key again. Customer notices (deposit detected, then
// each confirmed credit) and the owner's credit notices are queued in the database: `tellCustomer` and `tellOwner`
// are retried every pass until they succeed.
export function watchDeposits({
  desk,
  check,
  retain = () => {},
  onSeen,
  tellOwner,
  tellCustomer,
  signal,
  interval = 10_000,
  now = Date.now,
  pause = (ms) => sleep(ms, undefined, { signal }),
}) {
  async function deliver(order) {
    const notices = [];
    if (order.ownerNotified !== order.receivedUnits)
      notices.push(['owner', tellOwner, () => desk.notified(order.short, 'owner', order.receivedUnits)]);
    const seenDue = order.keySentAt !== null && !order.seenNotified;
    const creditDue = order.customerNotified !== order.receivedUnits;
    if (creditDue || (seenDue && order.status === 'awaiting' && order.seenUnits > order.receivedUnits))
      notices.push([
        'customer',
        tellCustomer,
        () => {
          if (seenDue) desk.seenNotified(order.short);
          if (creditDue) desk.notified(order.short, 'customer', order.receivedUnits);
        },
      ]);
    else if (seenDue) desk.seenNotified(order.short);
    await Promise.all(
      notices.map(async ([who, tell, done]) => {
        try {
          await tell(order);
          done();
        } catch (error) {
          if (signal.aborted) return;
          // A customer who blocked the bot can never be reached: stop retrying instead of looping forever.
          if (who === 'customer' && [400, 403].includes(error?.status)) done();
          log('notice-failed', 'warn', { order: order.short, userId: order.chatId, who, status: error?.status ?? 0 });
        }
      }),
    );
  }
  return (async () => {
    for (let pass = 0; !signal.aborted; pass++) {
      try {
        desk.expireDue();
        const orders = desk.watching();
        retain(
          orders.map((o) => o.address),
          orders,
        );
        // Untouched orders past their deposit window are still watched, at a sixth of the pace.
        const due = orders.filter(
          (o) => o.keySentAt !== null || now() - o.createdAt <= DEPOSIT_WINDOW || pass % 6 === 0,
        );
        const attempted = new Set();
        const sending = new Set();
        try {
          await scanBatch(
            due,
            async (order) => {
              try {
                const seenBefore = order.keySentAt !== null;
                const found = await check(order, { confirm: seenBefore }, signal);
                if (signal.aborted) return;
                let changed = false;
                if ((!seenBefore && found.seen > 0n) || found.seen > order.seenUnits) {
                  if (!seenBefore) await onSeen(order, found.seen);
                  desk.seen(order.short, found.seen);
                  changed = true;
                  orderEvent('deposit-seen', order, formatUnits(found.seen, assets[order.sendAsset].places));
                }
                // Some watchers already check depth and independent providers during discovery.
                // Use that confirmed result now, but never substitute the single-provider seen amount.
                if ((seenBefore || found.seen > 0n) && found.confirmed !== null)
                  changed = Boolean(desk.credit(order.short, found.confirmed, found.txs)) || changed;
                // Publish the committed state on this chain, not after every other provider finishes.
                if (changed && sending.size < 3) {
                  attempted.add(order.short);
                  const notice = deliver(desk.get(order.short));
                  sending.add(notice);
                  void notice.then(
                    () => sending.delete(notice),
                    () => sending.delete(notice),
                  );
                }
              } catch (error) {
                if (signal.aborted) return;
                log('deposit-check-failed', 'warn', {
                  order: order.short,
                  userId: order.chatId,
                  reason: String(error?.message).slice(0, 120),
                });
              }
            },
            pause,
            signal,
          );
        } finally {
          await Promise.all(sending);
        }
        for (const order of desk.unnotified()) if (!attempted.has(order.short)) await deliver(order);
        await pause(interval);
      } catch (error) {
        if (signal.aborted) return;
        log('deposit-watch-failed', 'error', { reason: String(error?.message).slice(0, 120) });
        await pause(interval).catch(() => {});
      }
    }
  })();
}
