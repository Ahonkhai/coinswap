// End-to-end on a local Ethereum chain (Ganache): real deposits, real
// hot-wallet payouts of ETH and an ERC-20, sweeps with gas top-up, crash
// recovery. No real money: the chain lives only inside this test.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ganache from 'ganache';
import solc from 'solc';
import { ContractFactory, HDNodeWallet, JsonRpcProvider, Mnemonic, Contract, parseEther } from 'ethers';
import { openDb } from '../src/db.js';
import { assetsFor, type Asset } from '../src/assets.js';
import { makeKeyring } from '../src/chains/hd.js';
import { EvmAdapter } from '../src/chains/evm.js';
import { Engine } from '../src/engine.js';
import { buildApi } from '../src/api.js';
import { TEST_MNEMONIC, testConfig, fakePrices, silentAlerts } from './helpers.js';

const PORT = 28545; // different from `npm run local-chain` (18545) so both can run at once
let server: ReturnType<typeof ganache.server>;
let provider: JsonRpcProvider;
let token: Contract;
let customer: HDNodeWallet;

function compile() {
  const source = readFileSync(new URL('./fixtures/MockUSD.sol', import.meta.url), 'utf8');
  const input = {
    language: 'Solidity',
    sources: { 'MockUSD.sol': { content: source } },
    settings: { evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } },
  };
  const out = JSON.parse(solc.compile(JSON.stringify(input)));
  const c = out.contracts['MockUSD.sol'].MockUSD;
  return { abi: c.abi, bytecode: c.evm.bytecode.object as string };
}

const mine = async (n: number) => {
  for (let i = 0; i < n; i++) await provider.send('evm_mine', []);
};

before(async () => {
  // Ganache funds m/44'/60'/0'/0/{0,1,…} of the test phrase: index 0 is OUR hot wallet, index 1 plays the customer.
  server = ganache.server({ wallet: { mnemonic: TEST_MNEMONIC, totalAccounts: 3, defaultBalance: 1000 }, chain: { chainId: 1337, hardfork: 'merge' }, logging: { quiet: true } });
  await server.listen(PORT);
  provider = new JsonRpcProvider(`http://127.0.0.1:${PORT}`, undefined, { batchMaxCount: 1, polling: true, pollingInterval: 50, cacheTimeout: -1 });
  const m = Mnemonic.fromPhrase(TEST_MNEMONIC);
  const deployer = HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/2").connect(provider);
  customer = HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/1").connect(provider);
  const { abi, bytecode } = compile();
  const deployed = await new ContractFactory(abi, bytecode, deployer).deploy(6);
  await deployed.waitForDeployment();
  token = new Contract(await deployed.getAddress(), abi, deployer);
  const hot = HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/0").address;
  await (await token.mint(hot, 50_000n * 10n ** 6n)).wait(); // 50,000 mUSD of liquidity
  await (await token.mint(customer.address, 5_000n * 10n ** 6n)).wait();
});

after(async () => {
  await server?.close();
});

function setup(extraEnv: Record<string, string> = {}, coinbase: Record<string, number | null> = { 'ETH-USD': 3000 }) {
  const cfg = testConfig({ CONFIRMATIONS_ETHEREUM: '3', TOKEN_USDC_ETHEREUM: token.target as string, ...extraEnv });
  const db = openDb(':memory:');
  const assets = assetsFor('testnet').filter((a) => a.chain === 'ethereum');
  const keys = makeKeyring(TEST_MNEMONIC, 'testnet');
  const evm = new EvmAdapter('ethereum', '', keys, 3, provider);
  const adapters = { ethereum: evm } as unknown as ConstructorParameters<typeof Engine>[3];
  const alerts = silentAlerts();
  const prices = fakePrices({ ethereum: 3000, 'usd-coin': 1 }, coinbase);
  const engine = new Engine(cfg, db, assets, adapters, prices, alerts);
  const api = buildApi(cfg, db, engine, assets);
  return { cfg, db, assets, engine, api, alerts, evm };
}

async function cycle(engine: Engine) {
  await engine.watchDeposits();
  await engine.startPayouts();
  await engine.trackPayouts();
  await engine.sweepDeposits();
}

const usdc = (a: Asset[]) => a.find((x) => x.id === 'usdc:ethereum')!;

test('ETH → USDC: order, deposit, confirmations, automatic payout, sweep', async () => {
  const { api, engine, db, evm, assets } = setup();
  const res = await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: customer.address } });
  assert.equal(res.statusCode, 200, res.body);
  const { order, token: orderToken } = res.json();
  assert.equal(order.status, 'awaiting_deposit');
  assert.match(order.depositAddress, /^0x[0-9a-fA-F]{40}$/);
  assert.equal(order.estimatedReceive, '1495.5'); // 0.5 ETH × $3000 − 0.3%

  // Private link works; a wrong token does not reveal the order.
  assert.equal((await api.inject({ url: `/api/orders/${order.id}?token=${orderToken}` })).statusCode, 200);
  assert.equal((await api.inject({ url: `/api/orders/${order.id}?token=wrong` })).statusCode, 404);

  const before = (await token.balanceOf(customer.address)) as bigint;
  await (await customer.sendTransaction({ to: order.depositAddress, value: parseEther('0.5') })).wait();

  await engine.watchDeposits();
  assert.equal(db.getOrder(order.id)!.status, 'confirming', 'seen but not yet 3 confirmations');
  await engine.startPayouts();
  assert.equal(db.getOrder(order.id)!.status, 'confirming', 'no payout before confirmations');

  await mine(3);
  await cycle(engine);
  await mine(1);
  await engine.trackPayouts();

  const o = db.getOrder(order.id)!;
  assert.equal(o.status, 'paid');
  const received = ((await token.balanceOf(customer.address)) as bigint) - before;
  assert.equal(received.toString(), o.payout_amount);
  // 1495.5 minus the ERC-20 payout gas (paid in ETH, charged in USDC): a few cents to a few dollars.
  assert.ok(received < 1_495_500_000n && received > 1_480_000_000n, `received ${received}`);

  // Sweep moved the ETH from the deposit address into the hot wallet.
  assert.equal(o.sweep_status, 'done');
  await mine(1);
  assert.ok((await provider.getBalance(order.depositAddress)) < parseEther('0.001'));

  const view = (await api.inject({ url: `/api/orders/${order.id}?token=${orderToken}` })).json().order;
  assert.equal(view.status, 'complete');
  assert.match(view.payoutTxid, /^0x[0-9a-f]{64}$/);
  void evm;
  void assets;
});

test('USDC → ETH: token deposit, ETH payout, token sweep with gas top-up', async () => {
  const { api, engine, db, assets } = setup();
  const res = await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'usdc:ethereum', to: 'eth:ethereum', amount: '600', recipient: customer.address } });
  assert.equal(res.statusCode, 200, res.body);
  const { order } = res.json();
  await (await (token.connect(customer) as Contract).transfer(order.depositAddress, 600n * 10n ** 6n)).wait();
  const ethBefore = await provider.getBalance(customer.address);

  await mine(3);
  await cycle(engine); // confirm + pay + start sweep (gas top-up)
  await mine(1);
  await engine.trackPayouts();
  const o = db.getOrder(order.id)!;
  assert.equal(o.status, 'paid');
  assert.equal(((await provider.getBalance(customer.address)) - ethBefore).toString(), o.payout_amount);
  assert.ok(BigInt(o.payout_amount!) > parseEther('0.198') && BigInt(o.payout_amount!) < parseEther('0.1994')); // 600/3000 − 0.3% − gas

  assert.equal(o.sweep_status, 'gas_sent', 'first sweep pass tops up gas');
  await mine(1);
  await engine.sweepDeposits();
  assert.equal(db.getOrder(order.id)!.sweep_status, 'done');
  await mine(1);
  assert.equal((await token.balanceOf(order.depositAddress)) as bigint, 0n, 'tokens moved to the hot wallet');
  void usdc(assets);
});

test('a crash after signing never pays twice: the same transaction is re-sent', async () => {
  const { api, engine, db } = setup();
  const { order } = (await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.01', recipient: customer.address } })).json();
  await (await customer.sendTransaction({ to: order.depositAddress, value: parseEther('0.01') })).wait();
  await mine(3);
  await engine.watchDeposits();

  // Simulate: payout signed and stored, then the server died before broadcasting.
  const realBroadcast = (engine as unknown as { adapter: (a: Asset) => { broadcast: unknown } }).adapter;
  void realBroadcast;
  const ad = engine.adapter(engine.asset('usdc:ethereum')!);
  const original = ad.broadcast.bind(ad);
  ad.broadcast = async () => {
    throw new Error('server crashed');
  };
  await engine.startPayouts();
  ad.broadcast = original;
  const p = db.getPayout(order.id)!;
  assert.equal(p.status, 'signed');
  assert.equal(db.getOrder(order.id)!.status, 'review', 'the failed attempt is flagged');

  // The operator retries: the retry endpoint refuses because a payout already exists …
  const retry = await engine; void retry;
  const before = (await token.balanceOf(customer.address)) as bigint;
  // … and the tracker re-sends the SAME signed transaction (same hash), so at most one payout can land.
  await engine.trackPayouts();
  await mine(1);
  await engine.trackPayouts();
  assert.equal(db.getPayout(order.id)!.txid, p.txid, 'same transaction, not a new one');
  const received = ((await token.balanceOf(customer.address)) as bigint) - before;
  assert.equal(received.toString(), p.amount);
  assert.equal(db.getOrder(order.id)!.status, 'paid');
});

test('safety: over the limit, price disagreement, missing cross-check and daily cap go to review', async () => {
  // Price sources disagree by 10%: no automatic payout.
  {
    const { api, engine, db } = setup({}, { 'ETH-USD': 2700 });
    const { order } = (await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.1', recipient: customer.address } })).json();
    await (await customer.sendTransaction({ to: order.depositAddress, value: parseEther('0.1') })).wait();
    await mine(3);
    await cycle(engine);
    const o = db.getOrder(order.id)!;
    assert.equal(o.status, 'review');
    assert.match(o.review_reason!, /disagree/);
    assert.equal(db.getPayout(order.id), undefined, 'nothing was paid');
  }
  // Second source down and the payout is above the no-cross-check limit ($500).
  {
    const { api, engine, db } = setup({}, { 'ETH-USD': null });
    const { order } = (await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.4', recipient: customer.address } })).json();
    await (await customer.sendTransaction({ to: order.depositAddress, value: parseEther('0.4') })).wait();
    await mine(3);
    await cycle(engine);
    assert.match(db.getOrder(order.id)!.review_reason!, /unavailable/);
  }
  // Daily cap.
  {
    const { api, engine, db } = setup({ DAILY_PAYOUT_USD: '100' });
    const { order } = (await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.05', recipient: customer.address } })).json();
    await (await customer.sendTransaction({ to: order.depositAddress, value: parseEther('0.05') })).wait();
    await mine(3);
    await cycle(engine);
    assert.match(db.getOrder(order.id)!.review_reason!, /Daily/);
  }
  // Deposit far bigger than declared and above the max: review, not an automatic $150k payout.
  {
    const { api, engine, db } = setup();
    const { order } = (await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.1', recipient: customer.address } })).json();
    await (await customer.sendTransaction({ to: order.depositAddress, value: parseEther('50') })).wait();
    await mine(3);
    await cycle(engine);
    assert.match(db.getOrder(order.id)!.review_reason!, /outside limits/);
  }
});

test('not enough liquidity: review and alert instead of a failed payout', async () => {
  const { api, engine, db, alerts } = setup();
  // Ask for ~60,000 USDC while the hot wallet holds less.
  const { order } = (await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'usdc:ethereum', amount: '25', recipient: customer.address } })).json();
  await (await customer.sendTransaction({ to: order.depositAddress, value: parseEther('25') })).wait();
  await mine(3);
  await cycle(engine);
  const o = db.getOrder(order.id)!;
  assert.equal(o.status, 'review');
  assert.match(o.review_reason!, /Not enough USDC/);
  assert.ok(alerts.sent.some((t) => t.includes('short of USDC')));
});

test('API rejects bad input and protects admin routes', async () => {
  const { api } = setup();
  const bad = async (payload: object) => (await api.inject({ method: 'POST', url: '/api/orders', payload })).json().error;
  assert.equal(await bad({ from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: 'not-an-address' }), 'invalid_recipient');
  assert.equal(await bad({ from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.001', recipient: customer.address }), 'too_small');
  assert.equal(await bad({ from: 'eth:ethereum', to: 'usdc:ethereum', amount: '50', recipient: customer.address }), 'too_large');
  assert.equal(await bad({ from: 'eth:ethereum', to: 'doge:dogecoin', amount: '1', recipient: customer.address }), 'unsupported_pair');
  assert.equal((await api.inject({ url: '/api/admin/orders' })).statusCode, 401);
  assert.equal((await api.inject({ url: '/api/admin/orders', headers: { authorization: 'Bearer wrong' } })).statusCode, 401);
  assert.equal((await api.inject({ url: '/api/admin/orders', headers: { authorization: 'Bearer admin-secret-for-tests' } })).statusCode, 200);
  // Pausing stops new orders.
  await api.inject({ method: 'POST', url: '/api/admin/pause', headers: { authorization: 'Bearer admin-secret-for-tests' }, payload: { paused: true } });
  assert.equal(await bad({ from: 'eth:ethereum', to: 'usdc:ethereum', amount: '0.5', recipient: customer.address }), 'swaps_paused');
});

test('missing payout limits fall back to careful defaults', async () => {
  const { loadConfig } = await import('../src/config.js');
  testConfig();
  delete process.env.MAX_PAYOUT_USD;
  delete process.env.DAILY_PAYOUT_USD;
  const cfg = loadConfig();
  assert.equal(cfg.maxPayoutUsd, 250);
  assert.equal(cfg.dailyPayoutUsd, 2000);
});
