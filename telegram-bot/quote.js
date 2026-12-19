// Pure quote arithmetic in integer base units. No DOM, so it runs under `node --test`.
import { USD_PLACES } from './quote-settings.js';

// Returns { units, text } or null. `text` is the amount as typed, minus padding zeros in front
// and a dangling separator. A comma counts as the decimal separator only when the reader's
// locale writes decimals that way; elsewhere "1,000" would silently become 1.
export function parseAmount(input, places, commaDecimal = false) {
  let text = input.trim();
  if (commaDecimal && !text.includes('.')) text = text.replace(',', '.');
  if (text.length > 40 || !/^(?:\d+\.?\d*|\.\d+)$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  if (fraction.length > places) return null;
  return {
    units: BigInt(whole + fraction.padEnd(places, '0')),
    text: (whole.replace(/^0+(?=\d)/, '') || '0') + (fraction ? '.' + fraction : ''),
  };
}

export function formatUnits(units, places) {
  const digits = units.toString().padStart(places + 1, '0');
  const fraction = digits.slice(-places).replace(/0+$/, '');
  return digits.slice(0, -places) + (fraction ? '.' + fraction : '');
}

// Both USD prices are positive integers on the same scale. Floor only at the payout base unit.
export function convert(units, from, to) {
  return (units * from.price * 10n ** BigInt(to.places)) / (to.price * 10n ** BigInt(from.places));
}

const FEE_BPS = 30n;
const BPS = 10_000n;
export const feeLabel = `${Number(FEE_BPS) / 100}%`;

// Never combine a cheap payout leg on one feed with an expensive send leg on another.
// Compare exact same-provider ratios; if rates tie, use the more recent complete observation.
export function quoteRate(from, to) {
  if (!from || !to) return null;
  const pairs = from.sources.flatMap((a) => {
    const b = to.sources.find((s) => s.source === a.source);
    return b ? [{ num: a.price, den: b.price, source: a.source, time: Math.min(a.time, b.time) }] : [];
  });
  if (!pairs.length) return null;
  const low = pairs.reduce((a, b) => {
    const diff = a.num * b.den - b.num * a.den;
    return diff < 0n || (diff === 0n && a.time >= b.time) ? a : b;
  });
  return { ...low, basis: pairs.length === 1 ? `${low.source} only` : `Lower pair rate: ${low.source}` };
}

// Fee is charged once in whole receive-asset base units. Round the fee up, never the payout.
export function quoteAmounts(units, fromPlaces, toPlaces, rate) {
  const gross = convert(units, { places: fromPlaces, price: rate.num }, { places: toPlaces, price: rate.den });
  const fee = (gross * FEE_BPS + BPS - 1n) / BPS;
  return { gross, fee, payout: gross - fee };
}
export function usdCents(units, asset) {
  if (
    typeof units !== 'bigint' ||
    units < 0n ||
    typeof asset?.price !== 'bigint' ||
    asset.price <= 0n ||
    !Number.isInteger(asset.places) ||
    asset.places < 0 ||
    asset.places > 18
  )
    return null;
  return (units * asset.price) / 10n ** BigInt(USD_PLACES + asset.places - 2);
}
