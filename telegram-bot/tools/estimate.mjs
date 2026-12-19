// [FBP] fbp-backend · Stateless estimates; the only user inputs are two asset symbols and a send amount.
import { assets } from '../assets.js';
import { endpoints } from '../market.js';
import { fresh } from '../market-snapshot.js';
import { MAX_AGE, USD_PLACES, sendBounds } from '../quote-settings.js';
import { formatUnits, parseAmount, quoteAmounts, quoteRate, usdCents } from '../quote.js';

export class Problem extends Error {
  constructor(status, code, title) {
    super(title);
    this.status = status;
    this.code = code;
  }
}

export function parseIntent(input) {
  const bad = () => new Problem(400, 'invalid-quote', 'Choose two different assets and a valid send amount.');
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== 3) throw bad();
  const { from, to, amount } = input;
  for (const symbol of [from, to]) if (typeof symbol !== 'string' || !Object.hasOwn(assets, symbol)) throw bad();
  if (from === to || typeof amount !== 'string' || amount.length > 40 || amount.trim() !== amount) throw bad();
  const parsed = parseAmount(amount, assets[from].places);
  if (!parsed?.units) throw bad();
  return { from, to, parsed };
}

function pricedPair(rows, from, to, time) {
  const send = [],
    receive = [];
  for (const row of rows) {
    if (!Object.hasOwn(endpoints, row.source) || !fresh(row, time)) continue;
    if (row.symbol === from) send.push(row);
    else if (row.symbol === to) receive.push(row);
  }
  const rate = quoteRate({ sources: send }, { sources: receive });
  if (!rate) throw new Problem(503, 'market-unavailable', 'No current price for this pair.');
  return { a: send.find((r) => r.source === rate.source), b: receive.find((r) => r.source === rate.source), rate };
}

function rateText(rate) {
  const places = Math.max(12, rate.den.toString().length - rate.num.toString().length + 6);
  return formatUnits((rate.num * 10n ** BigInt(places)) / rate.den, places);
}

export const unitRate = (from, to, rows, now) => rateText(pricedPair(rows, from, to, now).rate);

export function estimate({ from, to, parsed }, rows, serverTime = Date.now()) {
  const { a, b, rate } = pricedPair(rows, from, to, serverTime);
  const sendPlaces = assets[from].places,
    receivePlaces = assets[to].places;
  const { min, max } = sendBounds(a.price, sendPlaces);
  if (parsed.units < min)
    throw new Problem(422, 'trade-minimum', `Too small. Send at least ${formatUnits(min, sendPlaces)} ${from}.`);
  if (parsed.units > max)
    throw new Problem(422, 'trade-maximum', `Too large. Send at most ${formatUnits(max, sendPlaces)} ${from}.`);
  const { gross, fee, payout } = quoteAmounts(parsed.units, sendPlaces, receivePlaces, rate);
  if (!payout) throw new Problem(422, 'amount-too-small', 'Amount too small after the fee.');
  return {
    from,
    to,
    send: parsed.text,
    receive: formatUnits(payout, receivePlaces),
    gross: formatUnits(gross, receivePlaces),
    fee: formatUnits(fee, receivePlaces),
    feeUsd: formatUnits(fee * b.price, receivePlaces + USD_PLACES),
    rate: rateText(rate),
    sendPrice: String(a.price),
    sendCents: String(usdCents(parsed.units, { price: a.price, places: sendPlaces })),
    receiveCents: String(usdCents(payout, { price: b.price, places: receivePlaces })),
    basis: rate.basis,
    state: a.cached || b.cached ? 'cached' : rate.basis.endsWith(' only') ? 'limited' : 'ready',
    observedAt: rate.time,
    expiresAt: rate.time + MAX_AGE,
    serverTime,
  };
}
