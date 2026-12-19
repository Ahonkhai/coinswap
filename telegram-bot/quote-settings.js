// Shared limits, without bringing provider adapters into the browser bundle.
export const MAX_AGE = 180_000;
export const REFRESH = 30_000;
export const USD_PLACES = 12;
export const MIN_USD = 1n;
export const MAX_USD = 100_000n;
export const limitLabel = `$${MIN_USD}–$${MAX_USD.toLocaleString('en-US')} per swap.`;

// Compare unrounded send value, not display cents. One base unit over the cap must fail.
export function sendBounds(price, places) {
  const scale = 10n ** BigInt(USD_PLACES + places);
  return { min: (MIN_USD * scale + price - 1n) / price, max: (MAX_USD * scale) / price };
}
