// The two-server setup: a public edge with NO keys and a private signer.
// End to end on a local Ethereum chain: the edge takes the order with an
// address the signer prepared, the signer imports and pays it, and the edge
// shows it complete. Also: tampering on the edge pauses everything, signed
// sync only, the edge stops taking orders when the signer goes quiet, and
// secrets load from Parameter Store.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import ganache from 'ganache';
import solc from 'solc';
import { ContractFactory, HDNodeWallet, JsonRpcProvider, Mnemonic, Contract, parseEther } from 'ethers';
import type { FastifyInstance } from 'fastify';
import { openDb } from '../src/db.js';
import { assetsFor } from '../src/assets.js';
import { makeKeyring } from '../src/chains/hd.js';
import { EvmAdapter } from '../src/chains/evm.js';
import { Engine } from '../src/engine.js';
import { Edge, buildEdgeApps, loadEdgeConfig, parseSyncRequest } from '../src/edge.js';
import { SignerSync } from '../src/sync.js';
import { SYNC_PATH, signHeaders } from '../src/internal.js';
import { loadSecrets } from '../src/secrets.js';
import { TEST_MNEMONIC, testConfig, fakePrices, silentAlerts } from './helpers.js';

const PORT = 28548;
const SECRET = 'a-test-secret-that-is-long-enough-0123456789';
let server: ReturnType<typeof ganache.server>;
let provider: JsonRpcProvider;
let token: Contract;
let customer: HDNodeWallet;

before(async () => {
  server = ganache.server({ wallet: { mnemonic: TEST_MNEMONIC, totalAccounts: 3, defaultBalance: 1000 }, chain: { chainId: 1337, hardfork: 'merge' }, logging: { quiet: true } });
  await server.listen(PORT);
  provider = new JsonRpcProvider(`http://127.0.0.1:${PORT}`, undefined, { batchMaxCount: 1, polling: true, pollingInterval: 50, cacheTimeout: -1 });
  const m = Mnemonic.fromPhrase(TEST_MNEMONIC);
  const deployer = HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/2").connect(provider);
  customer = HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/1").connect(provider);
  const source = readFileSync(new URL('./fixtures/MockUSD.sol', import.meta.url), 'utf8');
  const out = JSON.parse(solc.compile(JSON.stringify({
    language: 'Solidity', sources: { 'MockUSD.sol': { content: source } },
    settings: { evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } },
  })));
  const c = out.contracts['MockUSD.sol'].MockUSD;
  const deployed = await new ContractFactory(c.abi, c.evm.bytecode.object, deployer).deploy(6);
  await deployed.waitForDeployment();
  token = new Contract(await deployed.getAddress(), c.abi, deployer);
  await (await token.mint(HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/0").address, 50_000n * 10n ** 6n)).wait();
});

after(async () => {
  await server?.close();
});

const mine = async (n: number) => {
  for (let i = 0; i < n; i++) await provider.send('evm_mine', []);
};

/** fetch() that delivers to a Fastify app in-process. */
const viaInject = (app: FastifyInstance) =>
  (async (url: string | URL, init?: RequestInit) => {
    const r = await app.inject({ method: (init?.method ?? 'GET') as 'POST', url: new URL(String(url)).pathname, headers: init?.headers as Record<string, string>, payload: init?.body as string });
    return new Response(r.body, { status: r.statusCode, headers: { 'content-type': String(r.headers['content-type'] ?? 'application/json') } });
  }) as typeof fetch;

function setup(edgeEnv: Record<string, string> = {}) {
  // Signer: keys, engine, its own database.
  const cfg = testConfig({ CONFIRMATIONS_ETHEREUM: '3', TOKEN_USDC_ETHEREUM: token.target as string });
  const sdb = openDb(':memory:');
  const assets = assetsFor('testnet').filter((a) => a.chain === 'ethereum');
  const evm = new EvmAdapter('ethereum', '', makeKeyring(TEST_MNEMONIC, 'testnet'), 3, provider);
  const alerts = silentAlerts();
  const engine = new Engine(cfg, sdb, assets, { ethereum: evm } as never, fakePrices({ ethereum: 3000, 'usd-coin': 1 }, { 'ETH-USD': 3000 }), alerts);

  // Edge: no keys, its own database.
  const ecfg = loadEdgeConfig({ NETWORK: 'testnet', INTERNAL_SECRET: SECRET, DB_PATH: ':memory:', ...edgeEnv });
  const edb = openDb(':memory:');
  const edge = new Edge(ecfg, edb, fakePrices({ ethereum: 3000, 'usd-coin': 1 }));
  const { publicApp, internalApp } = buildEdgeApps(edge, ecfg);

  const sync = new SignerSync({ cfg, db: sdb, engine, assets, alerts, edgeUrl: 'http://edge.internal:8790', secret: SECRET, poolSize: 3, fetchFn: viaInject(internalApp) });
  return { cfg, sdb, edb, engine, alerts, edge, publicApp, internalApp, sync };
}

const cycle = async (engine: Engine) => {
  await engine.watchDeposits();
  await engine.startPayouts();
  await engine.trackPayouts();
  await engine.sweepDeposits();
};

test('order on the keyless edge, paid by the signer, shown complete on the edge', async () => {
  const { sdb, edb, engine, publicApp, sync } = setup();
  const order = (amount = '0.5') => publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount, recipient: customer.address } });

  // Before the signer has ever synced, the edge takes no orders.
  assert.equal((await publicApp.inject({ url: '/api/config' })).json().swapsOpen, false);
  assert.equal((await order()).statusCode, 503);

  await sync.run();
  const config = (await publicApp.inject({ url: '/api/config' })).json();
  assert.equal(config.swapsOpen, true);
  assert.deepEqual(config.assets.map((a: { id: string }) => a.id).sort(), ['eth:ethereum', 'usdc:ethereum']);
  assert.equal((edb.raw.prepare('SELECT COUNT(*) AS n FROM deposit_pool').get() as { n: number }).n, 3, 'three addresses ready');

  const quote = (await publicApp.inject({ url: '/api/quote?from=eth:ethereum&to=usdc:ethereum&amount=0.5' })).json();
  assert.equal(quote.receive, '1495.5');

  const res = await order();
  assert.equal(res.statusCode, 200, res.body);
  const { order: o, token: orderToken } = res.json();
  const issued = sdb.raw.prepare('SELECT address FROM deposit_pool WHERE deposit_index = 1').get() as { address: string };
  assert.equal(o.depositAddress, issued.address, 'an address the signer prepared');
  assert.equal(sdb.getOrder(o.id), undefined, 'the signer has not taken it yet');

  await sync.run();
  const so = sdb.getOrder(o.id)!;
  assert.equal(so.status, 'awaiting_deposit');
  assert.equal(so.recipient, customer.address);
  assert.equal(so.deposit_address, o.depositAddress);

  const before = (await token.balanceOf(customer.address)) as bigint;
  await (await customer.sendTransaction({ to: o.depositAddress, value: parseEther('0.5') })).wait();
  await mine(3);
  await cycle(engine);
  await mine(1);
  await engine.trackPayouts();
  assert.equal(sdb.getOrder(o.id)!.status, 'paid');
  assert.ok(((await token.balanceOf(customer.address)) as bigint) > before);

  await sync.run();
  const view = (await publicApp.inject({ url: `/api/orders/${o.id}?token=${orderToken}` })).json().order;
  assert.equal(view.status, 'complete');
  assert.equal(view.payoutAmount, (Number(sdb.getOrder(o.id)!.payout_amount) / 1e6).toString());
  assert.match(view.payoutTxid, /^0x[0-9a-f]{64}$/);
  assert.equal((await publicApp.inject({ url: `/api/orders/${o.id}?token=wrong` })).statusCode, 404);

  // The edge validates recipients itself, and never hands out more addresses than it has.
  const bad = await publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: '0x123' } });
  assert.equal(bad.json().error, 'invalid_recipient');
  const own = await publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'usdc:ethereum', to: 'eth:ethereum', amount: '100', recipient: o.depositAddress } });
  assert.equal(own.json().error, 'invalid_recipient', 'one of our own deposit addresses');
  // The signer topped the pool back up to 3 after the first order was taken.
  for (let i = 0; i < 3; i++) {
    const r = await order();
    assert.equal(r.statusCode, 200, `order ${i}: ${r.body}`);
  }
  const busy = await order();
  assert.equal(busy.statusCode, 503);
  assert.equal(busy.json().error, 'busy');
  await sync.run();
  assert.equal((await order()).statusCode, 200, 'refilled');
});

test('the edge never pays out to our own addresses, however they are written', async () => {
  const { engine, publicApp, sync } = setup();
  await sync.run();
  const o = (await publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: customer.address } })).json().order;
  // The same address written differently (all lower case, all capitals, without 0x) is still ours.
  const hex = o.depositAddress.slice(2);
  for (const variant of [o.depositAddress.toLowerCase(), `0x${hex.toUpperCase()}`, hex.toLowerCase()]) {
    const r = await publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'usdc:ethereum', to: 'eth:ethereum', amount: '100', recipient: variant } });
    assert.equal(r.json().error, 'invalid_recipient', `own deposit address as ${variant}`);
  }
  const hotLower = engine.adapter(engine.asset('eth:ethereum')!).hotAddress().toLowerCase();
  const hotOrder = await publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'usdc:ethereum', to: 'eth:ethereum', amount: '100', recipient: hotLower } });
  assert.equal(hotOrder.json().error, 'invalid_recipient', 'our hot wallet');
});

test('an order the signer never prepared pauses everything and alerts', async () => {
  const { sdb, edb, engine, alerts, publicApp, sync } = setup();
  await sync.run();
  const res = await publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: customer.address } });
  const id = res.json().order.id;
  // An attacker controlling the edge swaps in their own deposit address.
  edb.raw.prepare('UPDATE orders SET deposit_address = ? WHERE id = ?').run('0x000000000000000000000000000000000000dEaD', id);
  await sync.run();
  assert.equal(sdb.getOrder(id), undefined, 'not taken');
  assert.equal(engine.payoutsPaused(), true, 'payouts and new orders paused');
  assert.match(alerts.sent.at(-1)!, /SECURITY.*not issued by the signer/);
  await sync.run();
  assert.equal((await publicApp.inject({ url: '/api/config' })).json().swapsOpen, false, 'the edge closes too');

  // Same for a recipient rewritten to something invalid, or an asset the signer does not offer.
  const s2 = setup();
  await s2.sync.run();
  const r2 = await s2.publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: customer.address } });
  s2.edb.raw.prepare("UPDATE orders SET to_asset = 'btc:bitcoin' WHERE id = ?").run(r2.json().order.id);
  await s2.sync.run();
  assert.equal(s2.engine.payoutsPaused(), true);
  assert.match(s2.alerts.sent.at(-1)!, /not offered/);

  // A compromised edge pointing a payout at one of our own deposit addresses (disguised in lower case):
  // paying it would make that address look funded and pay a second order. The signer refuses.
  const s3 = setup();
  await s3.sync.run();
  const first = (await s3.publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: customer.address } })).json().order;
  const second = (await s3.publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'usdc:ethereum', to: 'eth:ethereum', amount: '100', recipient: customer.address } })).json().order;
  s3.edb.raw.prepare('UPDATE orders SET recipient = ? WHERE id = ?').run(first.depositAddress.toLowerCase(), second.id);
  await s3.sync.run();
  assert.ok(s3.sdb.getOrder(first.id), 'the honest order is taken');
  assert.equal(s3.sdb.getOrder(second.id), undefined, 'the rewritten one is not');
  assert.equal(s3.engine.payoutsPaused(), true);
  assert.match(s3.alerts.sent.at(-1)!, /own addresses/);
});

test('a rebuilt edge (empty database) gets the addresses back and never reuses an order number', async () => {
  const s = setup();
  await s.sync.run();
  const make = () => s.publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: customer.address } });
  const first = (await make()).json().order.id;
  await s.sync.run();
  assert.ok(s.sdb.getOrder(first));

  // Replace the edge with a fresh one: same signer, empty edge database.
  const ecfg = loadEdgeConfig({ NETWORK: 'testnet', INTERNAL_SECRET: SECRET, DB_PATH: ':memory:' });
  const fresh = new Edge(ecfg, openDb(':memory:'), fakePrices({ ethereum: 3000, 'usd-coin': 1 }));
  const apps = buildEdgeApps(fresh, ecfg);
  const sync = new SignerSync({ cfg: s.cfg, db: s.sdb, engine: s.engine, assets: assetsFor('testnet').filter((a) => a.chain === 'ethereum'), alerts: s.alerts, edgeUrl: 'http://edge.internal:8790', secret: SECRET, poolSize: 3, fetchFn: viaInject(apps.internalApp) });
  await sync.run();
  const r = await apps.publicApp.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: customer.address } });
  assert.equal(r.statusCode, 200, r.body);
  assert.ok(r.json().order.id > first, 'continues after the old numbers');
  await sync.run();
  assert.equal(s.engine.payoutsPaused(), false, 'no false alarm');
  assert.equal(s.sdb.getOrder(r.json().order.id)!.recipient, customer.address);
});

test('the signer link: signed requests only, strict input, same network, closes when the signer is quiet', async () => {
  const { internalApp, publicApp, sync, edb } = setup();
  const body = JSON.stringify({ network: 'testnet', state: sync.state(), pool: [], updates: [], after: 0, minOrderId: 0 });
  const post = (headers: Record<string, string>, payload = body) => internalApp.inject({ method: 'POST', url: SYNC_PATH, headers: { 'content-type': 'application/json', ...headers }, payload });
  assert.equal((await post({})).statusCode, 401, 'unsigned');
  assert.equal((await post(signHeaders('the-wrong-secret-that-is-long-enough-xxxxxxxx', body))).statusCode, 401, 'wrong secret');
  assert.equal((await post(signHeaders(SECRET, body, Date.now() - 120_000))).statusCode, 401, 'too old (replay)');
  const tampered = body.replace('"swapsOpen":true', '"swapsOpen":false');
  assert.equal((await post(signHeaders(SECRET, body), tampered)).statusCode, 401, 'body changed after signing');
  assert.equal((await post(signHeaders(SECRET, body))).statusCode, 200);
  const main = body.replace('"network":"testnet"', '"network":"mainnet"');
  assert.equal((await post(signHeaders(SECRET, main), main)).statusCode, 409, 'mainnet signer, testnet edge');
  const evil = JSON.stringify({ ...JSON.parse(body), updates: [{ id: 1, status: 'paid', deposit_seen: null, deposit_amount: null, payout_amount: '1e9', payout_txid: null, updated_at: 1 }] });
  assert.equal((await post(signHeaders(SECRET, evil), evil)).statusCode, 400, 'strict field checks');
  assert.equal(typeof parseSyncRequest({ ...JSON.parse(body), state: { ...JSON.parse(body).state, feePercent: 50 } }), 'string');

  assert.equal((await publicApp.inject({ url: '/api/config' })).json().swapsOpen, true);
  edb.setSetting('signer_state_at', String(Date.now() - 10 * 60_000));
  assert.equal((await publicApp.inject({ url: '/api/config' })).json().swapsOpen, false, 'signer silent for 10 minutes: closed');
});

test('the edge refuses to start with a seed phrase; config needs a strong shared secret', () => {
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: { PATH: process.env.PATH, ROLE: 'edge', HOT_WALLET_MNEMONIC: TEST_MNEMONIC, INTERNAL_SECRET: SECRET },
    encoding: 'utf8',
    timeout: 60_000,
  });
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /must never be given the seed phrase/);
  assert.throws(() => loadEdgeConfig({ INTERNAL_SECRET: 'short' }), /at least 32/);
});

test('settings and secrets from Parameter Store', async () => {
  const calls: { Path?: string; WithDecryption?: boolean; NextToken?: string }[] = [];
  const pages: Record<string, { Parameters: { Name: string; Value: string }[]; NextToken?: string }[]> = {
    '/coinswap/shared/': [{ Parameters: [{ Name: '/coinswap/shared/INTERNAL_SECRET', Value: SECRET }, { Name: '/coinswap/shared/NETWORK', Value: 'testnet' }] }],
    '/coinswap/signer/': [
      { Parameters: [{ Name: '/coinswap/signer/HOT_WALLET_MNEMONIC', Value: TEST_MNEMONIC }, { Name: '/coinswap/signer/lowercase', Value: 'x' }], NextToken: 'p2' },
      { Parameters: [{ Name: '/coinswap/signer/ADMIN_TOKEN', Value: 'from-ssm' }] },
    ],
  };
  const client = {
    send: async (cmd: { input: { Path: string; WithDecryption: boolean; NextToken?: string } }) => {
      calls.push(cmd.input);
      return pages[cmd.input.Path][cmd.input.NextToken ? 1 : 0];
    },
  };
  const env: NodeJS.ProcessEnv = { SSM_PARAMETER_PATHS: '/coinswap/shared/, /coinswap/signer/', ADMIN_TOKEN: 'given-directly' };
  const loaded = await loadSecrets(env, client as never);
  assert.deepEqual(loaded.sort(), ['HOT_WALLET_MNEMONIC', 'INTERNAL_SECRET', 'NETWORK']);
  assert.equal(env.HOT_WALLET_MNEMONIC, TEST_MNEMONIC);
  assert.equal(env.ADMIN_TOKEN, 'given-directly', 'the real environment wins');
  assert.equal(env.lowercase, undefined, 'only SETTING_NAMES');
  assert.ok(calls.every((c) => c.WithDecryption === true), 'SecureStrings decrypted');
  assert.equal(calls.length, 3, 'paged');
  assert.deepEqual(await loadSecrets({}), [], 'off unless configured');
  await assert.rejects(loadSecrets({ SSM_PARAMETER_PATHS: '/coinswap/empty/' }, { send: async () => ({ Parameters: [] }) } as never), /No parameters found/);
});
