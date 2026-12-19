// Shared setup: private quote server with provider-shaped test data and one Chromium per file.
import assert from 'node:assert/strict';
import { after, before } from 'node:test';
import { chromium } from 'playwright';
import { serve } from '../tools/serve.mjs';
import { startFeed } from '../tools/price-feed.mjs';
import { endpoints, instruments, observations } from '../market.js';

let server;
let feed;
let browser;
const contexts = new Set();

// Provider-shaped fixtures only in tests; all quote views still go through the real adapters.
const prices = {
  SOL: 150,
  USDC: 1,
  BTC: 90000,
  ETH: 3000,
  USDT: 1,
  LTC: 100,
  DOGE: 0.25,
  XRP: 2,
  ADA: 0.5,
  XMR: 300,
  GRAM: 1,
  SHIB: 0.00002,
  SUI: 2,
  DAI: 1,
};
const quoteFixture = (name) => {
  const rows = Object.entries(instruments).map(([symbol, [id, , key]]) =>
    name === 'Kraken'
      ? [key, { c: [String(prices[symbol]), '1'] }]
      : [id, { usd: prices[symbol], last_updated_at: Math.floor(Date.now() / 1000), usd_24h_change: 0.5 }],
  );
  return name === 'Kraken' ? { error: [], result: Object.fromEntries(rows) } : Object.fromEntries(rows);
};
before(async () => {
  feed = startFeed(async () =>
    Object.keys(endpoints).flatMap((name) => observations(name, quoteFixture(name), Date.now())),
  );
  server = await serve(0, { feed, botUsername: 'ExampleCoinBot' });
  browser = await chromium.launch();
});
after(async () => {
  feed.close();
  await browser.close();
  await server.close();
});

export const origin = () => new URL(server.url).origin;

// Opens the page in a fresh context. `problems` collects page errors, failed requests,
// CSP violations and requests outside the public file and quote contract.
export async function open(options = {}, prepare) {
  const context = await browser.newContext(options);
  contexts.add(context);
  const page = await context.newPage();
  page.setDefaultTimeout(4000);
  const problems = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text());
  });
  page.on('request', (request) => {
    const sameOrigin = new URL(request.url()).origin === origin();
    const quote = new URL(request.url()).pathname === '/api/quote';
    if (!sameOrigin || request.method() !== (quote ? 'POST' : 'GET'))
      problems.push(`${request.method()} ${request.url()}`);
  });
  page.on('response', (response) => {
    if (response.status() >= 400) problems.push(`${response.status()} ${response.url()}`);
  });
  if (prepare) await prepare(page);
  await page.goto(server.url);
  await page.evaluate(() => document.fonts.ready);
  await page.waitForFunction(() => document.getElementById('quote-source').dataset.state !== 'loading');
  return { page, context, problems };
}

export async function close(context) {
  contexts.delete(context);
  await context.close();
}

export const focused = (page, selector) => page.locator(selector).evaluate((node) => node === document.activeElement);

export async function chooseAsset(page, side, symbol) {
  await page.click(`#${side}`);
  await page.click(`#options [data-symbol="${symbol}"]`);
  if (await page.locator('#picker-back').isVisible()) await page.click('#options [data-route]:first-child');
  await page.locator('#picker').waitFor({ state: 'hidden' });
  await page.locator('#quote-source:not([data-state="loading"])').waitFor();
}

export const noOverflow = async (page, label) => {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  assert(scroll <= client + 1, `${label}: page is ${scroll}px wide in a ${client}px viewport`);
};
