import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chains, createAccountWatch } from '../bot/account-watch.mjs';
import { deriveAda, deriveXrp, isAdaAddress, isXrpAddress, seedFrom } from '../chains/keys.mjs';

const seed = seedFrom('abandon '.repeat(11) + 'about');

test('XRP and Cardano addresses: published vector, checksums, and no confusion between the two', () => {
  // m/44'/144'/0'/0/0 of the all-"abandon" test phrase, as listed by iancoleman.io/bip39.
  assert.equal(deriveXrp(seed, 0).address, 'rHsMGQEkVNJmpGWs8XUBoTBiAAbwxZN5v3');
  const xrp = deriveXrp(seed, 1).address;
  const ada = deriveAda(seed, 1).address;
  assert.ok(isXrpAddress(xrp) && !isXrpAddress(ada) && isAdaAddress(ada) && !isAdaAddress(xrp));
  assert.ok(!isXrpAddress(xrp.slice(0, -1) + (xrp.endsWith('a') ? 'b' : 'a')));
  assert.ok(!isAdaAddress(ada.slice(0, -1) + (ada.endsWith('q') ? 'p' : 'q')));
  assert.match(ada, /^addr1v/); // enterprise address: payment key only
  assert.notEqual(ada, deriveAda(seed, 2).address);
});

const hash = (n) => n.toString(16).toUpperCase().padStart(64, '0');

test('XRP: an unpaid address does not exist; only validated XRP payments to it count, in either server format', async () => {
  const address = deriveXrp(seed, 1).address;
  const hosts = chains.XRP.providers.map((p) => new URL(p.url).host);
  let rows = null;
  const payment = (n, extra = {}, meta = {}) => ({
    validated: true,
    meta: { TransactionResult: 'tesSUCCESS', delivered_amount: '25000000', ...meta },
    tx: { TransactionType: 'Payment', Destination: address, Account: 'rSender', hash: hash(n), ...extra },
  });
  const fetcher = async (url, init) => {
    const { host } = new URL(url);
    const { method, params } = JSON.parse(init.body);
    assert.deepEqual([method, params[0].account], ['account_tx', address]);
    if (rows === null) return Response.json({ result: { error: 'actNotFound', status: 'error' } });
    // Half the servers answer in the newer shape: `tx_json` with the hash beside it.
    const shaped =
      hosts.indexOf(host) % 2
        ? rows.map(({ tx: { hash: id, ...tx }, ...row }) => ({ ...row, tx_json: tx, hash: id }))
        : rows;
    return Response.json({ result: { status: 'success', transactions: shaped } });
  };
  const watch = createAccountWatch('XRP', { fetcher, now: () => 0 });
  const order = { address, createdAt: 0 };
  assert.deepEqual([(await watch.check(order)).seen, (await watch.check(order)).confirmed], [0n, 0n]);
  rows = [
    payment(1),
    payment(2, {}, { TransactionResult: 'tecPATH_DRY' }),
    payment(3, { Destination: 'rSomeoneElse' }),
    payment(4, {}, { delivered_amount: { currency: 'USD', issuer: 'rIssuer', value: '999' } }),
    { ...payment(5), validated: false },
    payment(6, { TransactionType: 'TrustSet' }),
  ];
  const r = await watch.check(order);
  assert.deepEqual([r.seen, r.confirmed], [25_000_000n, 25_000_000n]);
  assert.deepEqual(r.txs, [{ id: hash(1), from: 'rSender', units: '25000000' }]);
  assert.equal(r.sources.length, hosts.length);
});

test('Cardano: both indexers must report the amount; one alone, or one that inflates it, credits nothing extra', async () => {
  const address = deriveAda(seed, 1).address;
  const net = { koios: null, adastat: null };
  const fetcher = async (url) => {
    const { host } = new URL(url);
    if (host === 'api.koios.rest')
      return net.koios === 'down'
        ? new Response('busy', { status: 503 })
        : Response.json(net.koios === null ? [] : [{ address, balance: String(net.koios) }]);
    return net.adastat === null
      ? Response.json({ code: 404, error: 'Not Found' }, { status: 404 })
      : Response.json({ data: { address, balance: String(net.adastat) } });
  };
  const watch = () => createAccountWatch('ADA', { fetcher, now: () => 0 });
  const order = { address, createdAt: 0 };
  assert.deepEqual([(await watch().check(order)).seen, (await watch().check(order)).confirmed], [0n, 0n]);
  Object.assign(net, { koios: 50_000_000, adastat: null });
  let r = await watch().check(order);
  assert.deepEqual([r.seen, r.confirmed], [50_000_000n, 0n]);
  Object.assign(net, { koios: 50_000_000, adastat: 900_000_000 });
  assert.equal((await watch().check(order)).confirmed, 50_000_000n);
  Object.assign(net, { koios: 'down', adastat: 50_000_000 });
  r = await watch().check(order);
  assert.deepEqual([r.seen, r.confirmed, r.sources], [50_000_000n, null, ['AdaStat']]);
});
