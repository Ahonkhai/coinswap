// Exact amounts in base units (satoshis, wei, lamports) as bigint.
// Human decimal strings only at the edges (API in/out).

export function toUnits(decimal: string, decimals: number): bigint {
  const s = decimal.trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error('Invalid amount');
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) {
    // More digits than the coin supports: truncate (never round up money we owe).
    return BigInt(whole + frac.slice(0, decimals).padEnd(decimals, '0'));
  }
  return BigInt(whole + frac.padEnd(decimals, '0'));
}

export function fromUnits(units: bigint, decimals: number): string {
  const neg = units < 0n;
  const abs = (neg ? -units : units).toString().padStart(decimals + 1, '0');
  const whole = abs.slice(0, abs.length - decimals);
  const frac = abs.slice(abs.length - decimals).replace(/0+$/, '');
  return (neg ? '-' : '') + whole + (frac ? `.${frac}` : '');
}

/** units → floating USD value, for limits and display only (never for paying out). */
export function unitsToUsd(units: bigint, decimals: number, priceUsd: number): number {
  return (Number(units) / 10 ** decimals) * priceUsd;
}

/**
 * Convert a USD value into base units of a coin, rounded DOWN.
 * Done with scaled integers so large amounts stay exact enough for payouts.
 */
export function usdToUnits(usd: number, decimals: number, priceUsd: number): bigint {
  if (!(usd > 0) || !(priceUsd > 0)) return 0n;
  // 1e12 scale keeps sub-cent precision on the price and value.
  const SCALE = 1_000_000_000_000n;
  const usdScaled = BigInt(Math.floor(usd * 1e6)) * (SCALE / 1_000_000n);
  const priceScaled = BigInt(Math.round(priceUsd * 1e12));
  return (usdScaled * 10n ** BigInt(decimals)) / priceScaled;
}
