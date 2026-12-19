// [FBP] fbp-backend · Validate complete policy changes before persisting or auditing them.
import { assets } from '../assets.js';
import { parseAmount } from '../quote.js';
import { tx } from './db.mjs';
import { appendAudit } from './audit.mjs';

function freeze(value) {
  for (const child of Object.values(value)) if (child && typeof child === 'object') freeze(child);
  return Object.freeze(value);
}
export const DEFAULTS = freeze({
  paused: true,
  disabledAssets: [],
  disabledPairs: [],
  feeBps: 30,
  pairFeeBps: {},
  limits: {},
  networkFee: {},
  holdAboveUsd: 2000,
  approvalLimitUsd: 5000,
  hotReserve: {},
  amlHoldScore: 70,
  amlFailClosed: true,
  amlFreezeOnSanctions: true,
  confirmations: {},
  orderTtlMinutes: 60,
  lateDepositDays: 7,
  pairGuard: { maxSpreadBps: 200, maxAgeSeconds: 180 },
  alerts: { largeOrderUsd: 2000, dailySummaryHourUtc: 9 },
});
export class SettingsError extends Error {
  constructor(key) {
    super(`Invalid setting: ${key}`);
    this.status = 400;
    this.code = 'invalid-setting';
    this.key = key;
  }
}
const object = (v) =>
  v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const bool = (v) => typeof v === 'boolean';
const integer =
  (lo, hi = Number.MAX_SAFE_INTEGER) =>
  (v) =>
    Number.isSafeInteger(v) && v >= lo && v <= hi;
const asset = (k) => typeof k === 'string' && Object.hasOwn(assets, k);
const pair = (k) => {
  const [a, b, ...rest] = typeof k === 'string' ? k.split('>') : [];
  return asset(a) && asset(b) && a !== b && !rest.length;
};
const decimal = (v, k) => typeof v === 'string' && v === v.trim() && parseAmount(v, assets[k].places) !== null;
const list = (valid) => (v) => Array.isArray(v) && Array.from(v).every(valid);
const map = (key, valid) => (v) => object(v) && Object.entries(v).every(([k, x]) => key(k) && valid(x, k));
const fields = (rules) => (v) =>
  object(v) &&
  Object.keys(v).every((k) => Object.hasOwn(rules, k)) &&
  Object.entries(rules).every(([k, test]) => Object.hasOwn(v, k) && test(v[k]));
function limits(v, k) {
  const bound = (x) => x === null || decimal(x, k);
  return (
    fields({ min: bound, max: bound })(v) &&
    (v.min === null ||
      v.max === null ||
      parseAmount(v.min, assets[k].places).units <= parseAmount(v.max, assets[k].places).units)
  );
}
const validators = {
  paused: bool,
  disabledAssets: list(asset),
  disabledPairs: list(pair),
  feeBps: integer(0, 1000),
  pairFeeBps: map(pair, integer(0, 1000)),
  limits: map(asset, limits),
  networkFee: map(asset, decimal),
  holdAboveUsd: integer(0),
  approvalLimitUsd: integer(0),
  hotReserve: map(asset, decimal),
  amlHoldScore: integer(0, 100),
  amlFailClosed: bool,
  amlFreezeOnSanctions: bool,
  confirmations: map((k) => /^[a-z0-9-]{2,32}$/.test(k), integer(1, 1000)),
  orderTtlMinutes: integer(10, 1440),
  lateDepositDays: integer(1, 30),
  pairGuard: fields({ maxSpreadBps: integer(1, 5000), maxAgeSeconds: integer(30, 180) }),
  alerts: fields({ largeOrderUsd: integer(0), dailySummaryHourUtc: integer(0, 23) }),
};
function apply(settings, key, value) {
  if (!Object.hasOwn(validators, key)) throw new SettingsError(key);
  // Fixed-field groups are patches; asset/pair maps replace the map ({} clears overrides).
  if ((key === 'pairGuard' || key === 'alerts') && object(value)) value = { ...settings[key], ...value };
  if (!validators[key](value)) throw new SettingsError(key);
  settings[key] = value;
}
export function readSettings(db) {
  const result = structuredClone(DEFAULTS);
  for (const { key, value } of db.prepare('SELECT key,value FROM settings').all())
    apply(result, key, JSON.parse(value));
  return result;
}
function persist(db, patch, actor, pause) {
  return tx(db, () => {
    if (!object(patch)) throw new SettingsError('patch');
    const result = readSettings(db),
      before = {},
      after = {};
    const changed = Object.keys(patch);
    for (const key of changed) {
      if (!Object.hasOwn(DEFAULTS, key) || (key === 'paused' && !pause)) throw new SettingsError(key);
      before[key] = result[key];
      apply(result, key, patch[key]);
      after[key] = result[key];
    }
    const at = Date.now();
    const stmt = db.prepare(
      'INSERT INTO settings(key,value,updated_at,updated_by) VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by',
    );
    for (const key of changed) stmt.run(key, JSON.stringify(after[key]), at, actor);
    appendAudit(
      db,
      { actor, action: pause ? 'settings.pause' : 'settings.update', data: { changed, before, after } },
      at,
    );
    return result;
  });
}
export function updateSettings(db, patch, actor) {
  return persist(db, patch, actor, false);
}
export function setPaused(db, paused, actor) {
  return persist(db, { paused }, actor, true);
}
