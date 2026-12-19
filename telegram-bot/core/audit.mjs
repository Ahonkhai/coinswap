// [FBP] fbp-backend · Append-only audit chain. Hash the exact JSON text stored, not re-serialized data.
import { createHash } from 'node:crypto';
import { tx } from './db.mjs';

const genesis = '0'.repeat(64);
function digest(prev, fields) {
  return createHash('sha256')
    .update(prev + '\n' + JSON.stringify(fields))
    .digest('hex');
}

export function auditHead(db) {
  const head = db.prepare('SELECT seq,hash FROM audit ORDER BY seq DESC LIMIT 1').get();
  return head ? { ...head } : { seq: 0, hash: genesis };
}

export function appendAudit(db, { actor, action, target = '', data = {}, ip = '' }, now = Date.now()) {
  return tx(db, () => {
    const head = auditHead(db);
    const seq = head.seq + 1;
    const fields = [seq, now, actor, action, target, JSON.stringify(data), ip];
    const hash = digest(head.hash, fields);
    db.prepare('INSERT INTO audit(seq,at,actor,action,target,data,ip,prev,hash) VALUES (?,?,?,?,?,?,?,?,?)').run(
      ...fields,
      head.hash,
      hash,
    );
    return { seq, hash };
  });
}

export function verifyAudit(db) {
  let prev = genesis,
    count = 0;
  for (const row of db
    .prepare('SELECT seq,at,actor,action,target,data,ip,prev,hash FROM audit ORDER BY seq')
    .iterate()) {
    const { seq, at, actor, action, target, data, ip } = row;
    if (seq !== count + 1 || row.prev !== prev || row.hash !== digest(prev, [seq, at, actor, action, target, data, ip]))
      return { ok: false, count, brokenAt: seq !== count + 1 ? count + 1 : seq };
    prev = row.hash;
    count++;
  }
  return { ok: true, count, brokenAt: null };
}

export function listAudit(db, { before = null, limit = 100, action = null, actor = null } = {}) {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500 || (before !== null && !Number.isSafeInteger(before)))
    throw new RangeError('Invalid audit page');
  return db
    .prepare(
      `SELECT seq, at, actor, action, target, data, ip FROM audit
    WHERE (? IS NULL OR seq < ?) AND (? IS NULL OR action = ?) AND (? IS NULL OR actor = ?)
    ORDER BY seq DESC LIMIT ?`,
    )
    .all(before, before, action, action, actor, actor, limit)
    .map((row) => ({ ...row, data: JSON.parse(row.data) }));
}
