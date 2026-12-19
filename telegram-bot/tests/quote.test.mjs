import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assets } from '../assets.js';
import { priceUnits } from '../market.js';
import { convert, formatUnits, parseAmount, quoteAmounts, quoteRate, usdCents } from '../quote.js';
import { fiatEstimate } from '../market-display.js';

const fixed = (symbol, price) => ({ ...assets[symbol], price: priceUnits(price) });
const SOL = fixed('SOL', 150),
  USDC = fixed('USDC', 1),
  BTC = fixed('BTC', 90000),
  ETH = fixed('ETH', 3000);
const DOGE = fixed('DOGE', 0.25),
  LTC = fixed('LTC', 100),
  ADA = fixed('ADA', 0.5);

test('parses amounts into base units', () => {
  assert.equal(parseAmount('1.00', 9).units, 1_000_000_000n);
  assert.equal(parseAmount('.5', 6).units, 500_000n);
  assert.equal(parseAmount('0.000000000000000001', 18).units, 1n);
  assert.equal(parseAmount('9'.repeat(40), 8).units, BigInt('9'.repeat(40)) * 10n ** 8n);
});

test('normalises what the user typed without changing its value', () => {
  assert.equal(parseAmount('1.', 9).text, '1');
  assert.equal(parseAmount('.5', 9).text, '0.5');
  assert.equal(parseAmount('0001.50', 9).text, '1.50');
  assert.equal(parseAmount('  2.5 ', 9).text, '2.5');
  assert.equal(parseAmount('0', 9).text, '0');
});

test('rejects anything that is not a plain decimal', () => {
  for (const input of ['', ' ', '.', '-1', '1e4', 'abc', '1.2.3', '0x10', '1 000', '9'.repeat(41)]) {
    assert.equal(parseAmount(input, 9), null, JSON.stringify(input));
  }
  assert.equal(parseAmount('0.0000001', 6), null, 'more decimals than the asset has');
});

test('reads a comma as the decimal separator only in comma locales', () => {
  assert.equal(parseAmount('1,5', 9), null);
  assert.equal(parseAmount('1,5', 9, true).units, 1_500_000_000n);
  assert.equal(parseAmount('1,5', 9, true).text, '1.5');
  assert.equal(parseAmount('1,000.50', 9, true), null, 'grouping commas are never guessed at');
});

test('converts at the reference prices, rounding down to a base unit', () => {
  assert.equal(formatUnits(convert(parseAmount('1', 9).units, SOL, USDC), 6), '150');
  assert.equal(formatUnits(convert(parseAmount('0.375', 9).units, SOL, USDC), 6), '56.25');
  assert.equal(formatUnits(convert(parseAmount('.00000001', 8).units, BTC, ETH), 18), '0.0000003');
  assert.equal(formatUnits(convert(parseAmount('1', 6).units, USDC, SOL), 9), '0.006666666');
  assert.equal(convert(1n, USDC, BTC), 0n, 'one micro-USDC buys less than a satoshi');
  // Prices below a dollar convert exactly too.
  assert.equal(formatUnits(convert(parseAmount('1', 8).units, LTC, DOGE), 8), '400');
  assert.equal(formatUnits(convert(parseAmount('1', 8).units, DOGE, ADA), 6), '0.5');
  assert.equal(formatUnits(convert(parseAmount('3', 6).units, ADA, DOGE), 8), '6');
});

test('a payout never converts back to more than was sent', () => {
  for (const [from, to, text] of [
    [USDC, SOL, '1'],
    [USDC, BTC, '123.456789'],
    [ETH, BTC, '0.123456789012345678'],
  ]) {
    const sent = parseAmount(text, from.places).units;
    assert(convert(convert(sent, from, to), to, from) <= sent);
  }
});

test('formats base units without trailing zeros', () => {
  assert.equal(formatUnits(150_000_000n, 6), '150');
  assert.equal(formatUnits(1n, 18), '0.000000000000000001');
  assert.equal(formatUnits(2_500_000_000n, 9), '2.5');
});

test('fee conserves every unit and never undercharges 30 basis points, including dust and large integers', () => {
  for (const units of [1n, 2n, 333n, 999n, 1000n, 1001n, 10n ** 39n + 1n]) {
    const { gross, fee, payout } = quoteAmounts(units, 6, 6, { num: 1n, den: 1n });
    assert.equal(gross, units);
    assert.equal(payout + fee, gross);
    assert(fee * 10000n >= gross * 30n && (fee - 1n) * 10000n < gross * 30n);
  }
});

test('a cheap payout denominator, a fee-erasing spread or disjoint feeds cannot inflate a swap', () => {
  const refs = (method, price, sourcePrices) => ({
    method,
    price: priceUnits(price),
    sources: Object.entries(sourcePrices).map(([source, value]) => ({ source, price: priceUnits(value), time: 1 })),
  });
  const send = refs('average', 100, { Kraken: 100, CoinGecko: 100 });
  for (const receive of [
    refs('lowest', 1, { Kraken: 1, CoinGecko: 2 }),
    refs('average', 1.005, { Kraken: 1, CoinGecko: 1.01 }),
    refs('average', 1.0005, { Kraken: 1, CoinGecko: 1.001 }),
  ]) {
    const rate = quoteRate(send, receive);
    assert.equal(rate.source, 'CoinGecko');
    assert.equal(rate.den, receive.sources[1].price);
  }
  assert.equal(quoteRate(refs('single', 1, { Kraken: 1 }), refs('single', 1, { CoinGecko: 1 })), null);
});

test('fiat display uses exact integer cents for fractions and values beyond floating-point precision', () => {
  assert.equal(fiatEstimate(usdCents(parseAmount('9.125', 9).units, SOL)), '≈ $1,368.75');
  assert.equal(fiatEstimate(usdCents(1n, BTC)), '≈ $0.00');
  assert.equal(fiatEstimate(usdCents(parseAmount('10', 8).units, DOGE)), '≈ $2.50');
  assert.equal(fiatEstimate(900719925474099301n), '≈ $9,007,199,254,740,993.01');
});

test('absent or invalid monetary input is unavailable, not NaN or zero', () => {
  for (const value of [NaN, Infinity, -1n, 'bad', null, undefined]) assert.equal(fiatEstimate(value), '—');
  for (const price of [NaN, Infinity, 0n, -1n, undefined]) assert.equal(usdCents(1n, { places: 6, price }), null);
});
