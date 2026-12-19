import { MAX_AGE, USD_PLACES } from './quote-settings.js';

// All prices are USD per coin. Keep the provider IDs independent of display names and networks.
export const instruments = {
  BTC: ['bitcoin', 'XBTUSD', 'XXBTZUSD'],
  ETH: ['ethereum', 'ETHUSD', 'XETHZUSD'],
  SOL: ['solana', 'SOLUSD', 'SOLUSD'],
  USDC: ['usd-coin', 'USDCUSD', 'USDCUSD'],
  USDT: ['tether', 'USDTUSD', 'USDTZUSD'],
  LTC: ['litecoin', 'LTCUSD', 'XLTCZUSD'],
  DOGE: ['dogecoin', 'DOGEUSD', 'XDGUSD'],
  XRP: ['ripple', 'XRPUSD', 'XXRPZUSD'],
  ADA: ['cardano', 'ADAUSD', 'ADAUSD'],
  XMR: ['monero', 'XMRUSD', 'XXMRZUSD'],
  GRAM: ['the-open-network', 'TONUSD', 'TONUSD'],
  SHIB: ['shiba-inu', 'SHIBUSD', 'SHIBUSD'],
  SUI: ['sui', 'SUIUSD', 'SUIUSD'],
  DAI: ['dai', 'DAIUSD', 'DAIUSD'],
};
const ids = Object.values(instruments);
// Other providers' GRAM tickers can refer to a jetton. Use only explicitly identified native markets.
const symbols = Object.keys(instruments).filter((symbol) => symbol !== 'GRAM');
// Bitfinex calls USDC "UDC" and USDT "UST", and separates symbols longer than three letters with a colon.
const bitfinex = (symbol) => ({ USDC: 'tUDCUSD', USDT: 'tUSTUSD', DOGE: 'tDOGE:USD' })[symbol] ?? `t${symbol}USD`;
export const endpoints = {
  CoinGecko: `https://api.coingecko.com/api/v3/simple/price?ids=${ids.map(([id]) => id).join(',')}&vs_currencies=usd&include_last_updated_at=true&include_24hr_change=true&precision=full`,
  Kraken: `https://api.kraken.com/0/public/Ticker?pair=${ids.map(([, pair]) => pair).join(',')}`,
  Bitstamp: 'https://www.bitstamp.net/api/v2/ticker/',
  Coinbase: 'https://api.coinbase.com/v2/exchange-rates?currency=USD',
  Bitfinex: `https://api-pub.bitfinex.com/v2/tickers?symbols=${symbols.map(bitfinex).join(',')}`,
  KuCoin: `https://api.kucoin.com/api/v1/prices?base=USD&currencies=${symbols.join(',')}`,
  Gemini: 'https://api.gemini.com/v1/pricefeed',
};

// Parse decimal strings directly: binary multiplication would occasionally shave an extra tick.
export function priceUnits(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value);
  if (text.length > 48) return null;
  const parts = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d{1,2}))?$/i.exec(text);
  if (!parts) return null;
  const fraction = parts[2] || '';
  const shift = USD_PLACES + Number(parts[3] || 0) - fraction.length;
  const digits = BigInt(parts[1] + fraction);
  const price = shift >= 0 ? digits * 10n ** BigInt(shift) : digits / 10n ** BigInt(-shift);
  return price > 0n ? price : null;
}

// Coinbase gives coin units per USD. Invert the decimal *before* rounding to our USD tick.
function coinbaseUsd(rate) {
  if (typeof rate !== 'string' || rate.length > 48 || !/^\d+(?:\.\d+)?$/.test(rate)) return null;
  const [whole, fraction = ''] = rate.split('.');
  const units = BigInt(whole + fraction);
  return units ? 10n ** BigInt(USD_PLACES + fraction.length) / units : null;
}

export function observations(source, body, receivedAt) {
  const rows = [];
  if (!Object.hasOwn(endpoints, source) || !Number.isSafeInteger(receivedAt) || receivedAt <= 0) return rows;
  function add(symbol, price, time, change = null) {
    if (price && Number.isSafeInteger(time) && time > 0 && time <= receivedAt + 15_000)
      rows.push({ source, symbol, price, time: Math.min(time, receivedAt), change });
  }
  if (source === 'Coinbase') {
    if (body?.data?.currency !== 'USD') return rows;
    for (const symbol of symbols) add(symbol, coinbaseUsd(body.data.rates?.[symbol]), receivedAt);
    return rows;
  }
  if (source === 'Bitstamp') {
    if (!Array.isArray(body)) return rows;
    for (const row of body) {
      if (row?.market_type !== 'SPOT' || typeof row.pair !== 'string') continue;
      const [symbol, unit, ...extra] = row.pair.split('/');
      if (unit !== 'USD' || extra.length || !symbols.includes(symbol)) continue;
      const change =
        typeof row.percent_change_24 === 'string' && /^-?\d+(?:\.\d+)?$/.test(row.percent_change_24)
          ? Number(row.percent_change_24)
          : null;
      add(symbol, priceUnits(row.last), Number(row.timestamp) * 1000, Number.isFinite(change) ? change : null);
    }
    return rows;
  }
  if (source === 'Bitfinex') {
    if (!Array.isArray(body)) return rows;
    // [SYMBOL, BID, BID_SIZE, ASK, ASK_SIZE, DAILY_CHANGE, DAILY_CHANGE_RELATIVE, LAST_PRICE, ...]
    const tickers = new Map(body.filter(Array.isArray).map((row) => [row[0], row]));
    for (const symbol of symbols) add(symbol, priceUnits(tickers.get(bitfinex(symbol))?.[7]), receivedAt);
    return rows;
  }
  if (source === 'KuCoin') {
    if (body?.code !== '200000') return rows;
    for (const symbol of symbols) add(symbol, priceUnits(body.data?.[symbol]), receivedAt);
    return rows;
  }
  if (source === 'Gemini') {
    if (!Array.isArray(body)) return rows;
    const pairs = new Map(body.map((row) => [row?.pair, row?.price]));
    for (const symbol of symbols) add(symbol, priceUnits(pairs.get(symbol + 'USD')), receivedAt);
    return rows;
  }
  if (source === 'Kraken' && (!Array.isArray(body?.error) || body.error.length)) return rows;
  for (const [symbol, [id, , key]] of Object.entries(instruments)) {
    const gecko = source === 'CoinGecko';
    const row = gecko ? body?.[id] : body?.result?.[key];
    if (!gecko && !Array.isArray(row?.c)) continue;
    const price = priceUnits(gecko ? row?.usd : row?.c?.[0]);
    // Kraken's ticker has no trade timestamp. Its age here is time since observation, not time since trade.
    const time = gecko ? Number(row?.last_updated_at) * 1000 : receivedAt;
    add(symbol, price, time, gecko && Number.isFinite(row?.usd_24h_change) ? row.usd_24h_change : null);
  }
  return rows;
}

export async function fetchMarket(fetcher = fetch) {
  const batches = await Promise.allSettled(
    Object.entries(endpoints).map(async ([source, url]) => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      try {
        const response = await fetcher(url, {
          credentials: 'omit',
          referrerPolicy: 'no-referrer',
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`${source}: ${response.status}`);
        // Keep the exact decimal text of prices that arrive as JSON numbers.
        const body = JSON.parse(await response.text(), (key, value, context) =>
          (key === 'usd' || source === 'Bitfinex') && typeof value === 'number'
            ? (context?.source ?? String(value))
            : value,
        );
        const date = Date.parse(response.headers.get('date'));
        const received = Date.now();
        // Coinbase has no per-rate timestamp: require the origin response date, not the time a cache returned it.
        if (source === 'Coinbase' && (!Number.isFinite(date) || date > received + 15_000)) return [];
        // Only CoinGecko and Bitstamp time their prices; the rest are dated by the response.
        const dated = source !== 'CoinGecko' && source !== 'Bitstamp';
        return observations(source, body, dated && Number.isFinite(date) ? Math.min(date, received) : received);
      } finally {
        clearTimeout(timeout);
      }
    }),
  );
  return batches.flatMap((batch) => (batch.status === 'fulfilled' ? batch.value : []));
}

export function reference(samples, symbol, now = Date.now()) {
  const sources = samples.filter((s) => s.symbol === symbol && now >= s.time && now < s.time + MAX_AGE);
  if (!sources.length) return null;
  const prices = sources.map((s) => s.price);
  const low = prices.reduce((a, b) => (a < b ? a : b));
  const high = prices.reduce((a, b) => (a > b ? a : b));
  let method = 'single';
  let price = low;
  if (prices.length > 1) {
    method = (high - low) * 100n > low ? 'lowest' : 'average';
    if (method === 'average') {
      const mean = prices.reduce((sum, value) => sum + value, 0n) / BigInt(prices.length);
      const tick = 10n ** BigInt(Math.max(0, mean.toString().length - 6));
      price = (mean / tick) * tick;
    }
  }
  return { price, method, sources };
}
