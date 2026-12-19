// [FBP] fbp-backend · Capability-scoped web orders. The website never opens the desk or the vault.
import { createHash, randomBytes, randomInt } from 'node:crypto';
import { Problem, estimate, parseIntent } from '../tools/estimate.mjs';

const day = 86_400_000;
const digest = (value) => createHash('sha256').update(value).digest('hex');
const quoteFor = (intent, prices, at) =>
  estimate(parseIntent({ from: intent.from, to: intent.to, amount: intent.amount }), prices, at);
const pricing = ({ receive, rate, fee, feeUsd, expiresAt }) => ({ receive, rate, fee, feeUsd, expiresAt });
const gone = () => new Problem(410, 'expired', 'This private order link has expired or is not valid.');
const offline = () => new Problem(503, 'desk-offline', 'The desk is offline. Do not send funds.');

export function siteOrders(db, now, validate) {
  db.exec(`CREATE TABLE IF NOT EXISTS site_health (id INTEGER PRIMARY KEY CHECK(id=1), accepting INTEGER, gram INTEGER, at INTEGER);
    CREATE TABLE IF NOT EXISTS site_orders (id INTEGER PRIMARY KEY AUTOINCREMENT, owner INTEGER UNIQUE NOT NULL, reader TEXT NOT NULL UNIQUE, peer TEXT NOT NULL, intent TEXT NOT NULL,
    quote TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, stage TEXT NOT NULL, accepted INTEGER, expires INTEGER NOT NULL, ref TEXT UNIQUE, details TEXT);
    CREATE INDEX IF NOT EXISTS site_work ON site_orders(stage,id);
    CREATE INDEX IF NOT EXISTS site_peer ON site_orders(peer,accepted);
    CREATE INDEX IF NOT EXISTS site_expiry ON site_orders(expires);
    CREATE TABLE IF NOT EXISTS site_salt (id INTEGER PRIMARY KEY CHECK(id=1), salt TEXT NOT NULL);`);
  db.prepare('INSERT OR IGNORE INTO site_salt VALUES(1,?)').run(randomBytes(32).toString('hex'));
  const { salt } = db.prepare('SELECT salt FROM site_salt WHERE id=1').get();
  const health = () => db.prepare('SELECT accepting,gram FROM site_health WHERE id=1 AND at>?').get(now() - 45_000);
  const admissible = (intent) => {
    const h = health();
    if (!h?.accepting) throw offline();
    if (!h.gram && [intent.from, intent.to].includes('GRAM'))
      throw new Problem(503, 'route-unavailable', 'This route is not available. Choose another coin.');
  };
  const lookup = (reader) => {
    if (typeof reader !== 'string' || !/^[\w-]{32}$/.test(reader)) throw gone();
    const row = db
      .prepare('SELECT id,intent,quote,revision,stage,ref,details,peer FROM site_orders WHERE reader=? AND expires>?')
      .get(digest(reader), now());
    if (!row) throw gone();
    return row;
  };
  function status(reader) {
    const row = lookup(reader),
      intent = JSON.parse(row.intent),
      quote = JSON.parse(row.quote),
      details = JSON.parse(row.details);
    let stage = row.stage;
    if (!health() && !['paid', 'expired', 'failed', 'review'].includes(stage)) stage = 'offline';
    if (stage === 'awaiting' && details.payBy <= now()) stage = 'window-closed';
    return {
      intent,
      quote,
      revision: row.revision,
      stage,
      ref: row.ref,
      received: details?.received,
      invoice: stage === 'awaiting' ? details : null,
    };
  }
  // Reserve negative, non-Telegram identities per order. Recovery looks up that exact identity after an interrupted allocation.
  function publish(o) {
    if (o.chatId >= 0) return;
    const stage =
      o.status !== 'awaiting' ? o.status : o.receivedUnits > 0n ? 'partial' : o.seenUnits > 0n ? 'seen' : 'awaiting';
    const {
      short,
      network,
      address,
      comment,
      send,
      sendAsset,
      receiveAsset,
      receiveAmount,
      payBy,
      recipient,
      tag,
      received,
    } = o;
    const details = JSON.stringify({
      short,
      network,
      address,
      comment,
      send,
      sendAsset,
      receiveAsset,
      receiveAmount,
      payBy,
      recipient,
      tag,
      received,
    });
    db.prepare(
      'UPDATE site_orders SET stage=?,ref=?,details=?,expires=? WHERE owner=? AND (details IS NOT ? OR stage!=?)',
    ).run(
      stage,
      short,
      details,
      ['paid', 'expired'].includes(stage) ? now() + 7 * day : Number.MAX_SAFE_INTEGER,
      o.chatId,
      details,
      stage,
    );
  }
  return {
    health,
    status,
    publish,
    beat(accepting, gram) {
      db.prepare('INSERT OR REPLACE INTO site_health VALUES(1,?,?,?)').run(Number(accepting), Number(gram), now());
      db.prepare('DELETE FROM site_orders WHERE expires<=?').run(now());
    },
    prepare(input, peer, prices) {
      const intent = validate(input);
      admissible(intent);
      const quote = pricing(quoteFor(intent, prices, now())),
        reader = randomBytes(24).toString('base64url');
      const added = db
        .prepare(
          "INSERT INTO site_orders(owner,reader,peer,intent,quote,stage,expires) SELECT ?,?,?,?,?,'review',? WHERE (SELECT COUNT(*) FROM site_orders WHERE stage='review' AND expires>?)<1500",
        )
        .run(
          -randomInt(1, 2 ** 48 - 1),
          digest(reader),
          digest(salt + peer),
          JSON.stringify(intent),
          JSON.stringify(quote),
          now() + 600_000,
          now(),
        );
      if (!added.changes) throw new Problem(429, 'busy', 'Checkout is busy. Try again later.');
      return { reader };
    },
    confirm(reader, revision) {
      const row = lookup(reader);
      if (row.stage !== 'review' || row.revision !== revision) return status(reader);
      admissible(JSON.parse(row.intent));
      const changed = db
        .prepare(
          "UPDATE site_orders SET stage='queued',accepted=?,expires=? WHERE id=? AND stage='review' AND revision=? AND (SELECT count(*) FROM site_orders WHERE peer=? AND accepted>?)<3",
        )
        .run(now(), now() + day, row.id, revision, row.peer, now() - 3_600_000);
      if (!changed.changes)
        throw new Problem(429, 'order-limit', 'You have reached the hourly order limit. Try again later.');
      return status(reader);
    },
    async processOne(desk, prices, onOpened) {
      // One vault-owning worker; an interrupted issue resumes from its durable desk order before any reallocation.
      const row = db
        .prepare("SELECT id,owner,intent,quote FROM site_orders WHERE stage='queued' ORDER BY id LIMIT 1")
        .get();
      if (!row) return false;
      const existing = desk.latestFor(row.owner);
      if (existing) {
        publish(existing);
        return true;
      }
      let order;
      try {
        const intent = validate(JSON.parse(row.intent)),
          reviewed = JSON.parse(row.quote),
          fresh = quoteFor(intent, prices, now());
        admissible(intent);
        if (reviewed.expiresAt <= now() || ['receive', 'rate', 'fee', 'feeUsd'].some((k) => fresh[k] !== reviewed[k])) {
          db.prepare(
            "UPDATE site_orders SET quote=?,revision=revision+1,stage='review',accepted=NULL,expires=? WHERE id=?",
          ).run(JSON.stringify(pricing(fresh)), now() + 600_000, row.id);
          return true;
        }
        order = await desk.open({
          chatId: row.owner,
          quote: fresh,
          recipient: { address: intent.address, tag: intent.tag },
          network: intent.network,
        });
      } catch (error) {
        db.prepare("UPDATE site_orders SET stage='failed',expires=? WHERE id=?").run(now() + day, row.id);
        throw error;
      }
      publish(order);
      await onOpened?.(order);
      return true;
    },
    reconcile(desk) {
      for (const row of db
        .prepare("SELECT ref FROM site_orders WHERE stage IN ('awaiting','seen','partial','received')")
        .iterate()) {
        const order = desk.get(row.ref);
        if (order) publish(order);
      }
    },
  };
}
