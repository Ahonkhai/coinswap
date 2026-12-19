// [FBP] fbp-backend · Web and bot share only expiring checkout tickets, never the desk database or wallet keys.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseIntent, Problem } from '../tools/estimate.mjs';
import { readRecipient } from '../recipient.js';
import { routes, floors } from '../bot/networks.mjs';
import { assets } from '../assets.js';
import { parseAmount } from '../quote.js';

import { siteOrders } from './site-orders.mjs';
export function checkoutOrigin(value) {
  if (!value) return '';
  const u = new URL(value);
  if (
    value !== u.origin ||
    (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)))
  )
    throw new Error('Use an HTTPS origin for COINSWAP_WEB_ORIGIN.');
  return value;
}
export function checkoutInput(input) {
  if (
    !input ||
    typeof input !== 'object' ||
    Object.keys(input).sort().join(',') !== 'address,amount,from,network,tag,to'
  )
    throw new Problem(400, 'invalid-checkout', 'Check your swap details.');
  const { from, to, amount, network, address, tag } = input;
  const { parsed } = parseIntent({ from, to, amount });
  if (typeof network !== 'string' || !Object.hasOwn(routes, network) || routes[network].asset !== from)
    throw new Problem(400, 'network', 'Choose an available deposit network.');
  if (floors[network] && parsed.units < parseAmount(floors[network], assets[from].places).units)
    throw new Problem(422, 'minimum', `Send at least ${floors[network]} ${from}.`);
  const r = readRecipient(to, address, tag);
  if (r.error) throw new Problem(400, 'recipient', r.error);
  return { from, to, amount: parsed.text, network, ...r };
}
export function webCheckout(file, now = Date.now) {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL;');
  return {
    site: siteOrders(db, now, checkoutInput),
    close: () => db.close(),
  };
}
