// [FBP] fbp-backend · Public quotes and on-site checkout. This process never opens the vault.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { startFeed } from './price-feed.mjs';
import { estimate, parseIntent, Problem } from './estimate.mjs';
import { admission } from '../core/admission.mjs';
import { checkoutOrigin, webCheckout } from '../core/web-checkout.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const publicFiles = new Set([
  '/index.html',
  '/help.html',
  '/privacy.html',
  '/support.html',
  '/legal.html',
  '/terms.html',
  '/screen.css',
  '/pair-art.css',
  '/theme.js',
  '/exchange-boot.js',
]);
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain',
};
const headers = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'cross-origin-resource-policy': 'same-origin',
  'x-frame-options': 'DENY',
};
async function readJson(req, limit = 512) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json')
    throw new Problem(415, 'json-required', 'Use a JSON quote request.');
  const tooLarge = () => new Problem(413, 'body-too-large', 'Quote request too large.');
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  let input;
  try {
    input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Problem(400, 'invalid-json', 'Invalid JSON request.');
  }
  return input;
}

// Each listener counts socket peers, never client-supplied forwarding headers.
const httpBudget = { perPeer: 600, total: 6000, windowMs: 60_000 };
const quoteBudget = { perPeer: 120, total: 1200, windowMs: 60_000 };
const transportLimits = {
  headersTimeout: 10_000,
  requestTimeout: 15_000,
  connectionsCheckingInterval: 1000,
  maxHeaderSize: 8192,
};

export function serve(
  port = 0,
  { host = '127.0.0.1', feed, botUsername = '', requestBudget = httpBudget, checkout, origin = '' } = {},
) {
  if (typeof botUsername !== 'string' || (botUsername && !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(botUsername)))
    throw new Error('Use a Telegram username without @ in TELEGRAM_BOT_USERNAME.');
  const market = feed || startFeed();
  const checkRequest = admission(requestBudget);
  const checkQuote = admission(quoteBudget);
  const checkStart = admission({ perPeer: 20, total: 120, windowMs: 60_000 });
  const server = createServer(transportLimits, async (req, res) => {
    const requestId = randomUUID();
    for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
    res.setHeader('x-request-id', requestId);
    try {
      const peer = req.socket.remoteAddress;
      const enforce = (check) => {
        const delay = check(peer);
        if (!delay) return;
        res.setHeader('retry-after', delay);
        throw new Problem(429, 'rate-limit', 'Too many requests. Try again later.');
      };
      enforce(checkRequest);
      let url, path;
      try {
        url = new URL(req.url, 'http://localhost');
        path = decodeURIComponent(url.pathname);
      } catch {
        throw new Problem(400, 'invalid-path', 'Invalid path.');
      }
      if (path === '/telegram') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET, HEAD');
          throw new Problem(405, 'method', 'Use GET or HEAD.');
        }
        if (!botUsername)
          throw new Problem(503, 'bot-unavailable', 'The Telegram bot is not configured for this site.');
        res.writeHead(302, { location: `https://t.me/${botUsername}` }).end();
        return;
      }
      if (['/api/checkout', '/api/checkout/confirm', '/api/checkout/status'].includes(path)) {
        if (req.method !== 'POST') {
          res.setHeader('allow', 'POST');
          throw new Problem(405, 'method', 'Use POST.');
        }
        if (url.search) throw new Problem(400, 'unexpected-query', 'No query parameters accepted.');
        if (!checkout || !origin) throw new Problem(503, 'desk-offline', 'Website checkout is unavailable.');
        if (req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site')
          throw new Problem(403, 'cross-site', 'Open checkout on the Coinswap website.');
        if (!path.endsWith('/status')) enforce(checkStart);
        const body = await readJson(req, 1024);
        let result;
        if (path === '/api/checkout') result = checkout.site.prepare(body, peer, market.read());
        else if (path.endsWith('/confirm')) {
          if (!body || Object.keys(body).sort().join(',') !== 'reader,revision' || !Number.isSafeInteger(body.revision))
            throw new Problem(400, 'invalid-confirmation', 'Review the current order before confirming.');
          result = checkout.site.confirm(body.reader, body.revision);
        } else {
          if (!body || Object.keys(body).join(',') !== 'reader')
            throw new Problem(400, 'invalid-status', 'Invalid checkout ticket.');
          result = checkout.site.status(body.reader);
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
        return;
      }
      if (path === '/api/quote') {
        if (req.method !== 'POST') {
          res.setHeader('allow', 'POST');
          throw new Problem(405, 'method', 'Use POST.');
        }
        enforce(checkQuote);
        if (url.search) throw new Problem(400, 'unexpected-query', 'No query parameters accepted.');
        if (req.headers['sec-fetch-site'] === 'cross-site')
          throw new Problem(403, 'cross-site', 'Cross-site request denied.');
        const intent = parseIntent(await readJson(req));
        const result = estimate(intent, market.read());
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result));
        return;
      }
      if (path === '/') path = '/index.html';
      const type = types[extname(path)];
      const asset = /^\/assets\/(?:[\w-]+\/)*[\w-]+\.(?:png|svg|webp|woff2|txt)$/.test(path);
      if (!type || (!asset && path !== '/assets/exchange-app.js' && !publicFiles.has(path)))
        throw new Problem(404, 'not-found', 'Not found.');
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.setHeader('allow', 'GET, HEAD');
        throw new Problem(405, 'method', 'Use GET or HEAD.');
      }
      let body;
      try {
        body = await readFile(join(root, path));
      } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Problem(404, 'not-found', 'Not found.');
        throw error;
      }
      if (path === '/index.html' && botUsername)
        body = body.toString('utf8').replace(/data-bot-link\s+hidden\b/, 'data-bot-link');
      if (path === '/index.html' && origin && checkout?.site.health()?.accepting)
        body = body.toString('utf8').replace('data-checkout="off"', 'data-checkout="on"');
      if (asset) res.setHeader('cache-control', 'public, max-age=300');
      res.writeHead(200, { 'content-type': type }).end(req.method === 'HEAD' ? undefined : body);
    } catch (error) {
      if (req.destroyed && !req.complete) return;
      const problem = error instanceof Problem ? error : new Problem(500, 'internal', 'Service unavailable.');
      if (problem !== error)
        console.error(
          JSON.stringify({ event: 'request-failed', level: 'error', requestId, code: error.code || error.name }),
        );
      if (!req.complete) res.setHeader('connection', 'close');
      res
        .writeHead(problem.status, { 'content-type': 'application/problem+json' })
        .end(JSON.stringify({ title: problem.message, code: problem.code, status: problem.status, requestId }));
    }
  });
  server.maxConnections = 256;
  server.maxRequestsPerSocket = 100;
  server.setTimeout(15_000);
  if (!feed) server.on('close', () => market.close());
  return new Promise((resolve, reject) => {
    server.once('error', (error) => {
      if (!feed) market.close();
      reject(error);
    });
    server.listen(port, host, () =>
      resolve({
        url: `http://${host.includes(':') ? `[${host}]` : host}:${server.address().port}/`,
        close: () => new Promise((done) => server.close(done)),
      }),
    );
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 8177);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid port');
  const hosts = (process.env.COINSWAP_HOSTS ?? '127.0.0.1').split(',').map((host) => host.trim());
  if (hosts.some((host) => !host)) throw new Error('Empty listen address');
  const feed = startFeed();
  const botUsername = process.env.TELEGRAM_BOT_USERNAME ?? '';
  const origin = checkoutOrigin(process.env.COINSWAP_WEB_ORIGIN);
  const checkout = origin ? webCheckout(join(process.env.COINSWAP_DATA || 'data', 'checkout.db')) : null;
  const servers = await Promise.all(hosts.map((host) => serve(port, { host, feed, botUsername, checkout, origin })));
  for (const { url } of servers)
    process.stdout.write(JSON.stringify({ event: 'listening', level: 'info', url }) + '\n');
  const close = () => {
    feed.close();
    return Promise.all(servers.map((s) => s.close())).finally(() => checkout?.close());
  };
  process.once('SIGINT', close);
  process.once('SIGTERM', close);
}
