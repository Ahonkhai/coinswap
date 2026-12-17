// SHIB, DAI and BNB Chain USDT on two local chains (one plays Ethereum, one
// plays BNB Chain): 18-decimal tokens, a tiny token price, a cross-chain
// payout whose gas is priced in BNB, and gas-only coins kept off the menu.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ganache from 'ganache';
import solc from 'solc';
import { ContractFactory, HDNodeWallet, JsonRpcProvider, Mnemonic, Contract, parseEther, parseUnits } from 'ethers';
import { openDb } from '../src/db.js';
import { assetsFor } from '../src/assets.js';
import { makeKeyring } from '../src/chains/hd.js';
import { EvmAdapter } from '../src/chains/evm.js';
import { Engine } from '../src/engine.js';
import { buildApi } from '../src/api.js';
import { TEST_MNEMONIC, testConfig, fakePrices, silentAlerts } from './helpers.js';

const m = Mnemonic.fromPhrase(TEST_MNEMONIC);
const hotAddr = HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/0").address;
type Chain = { server: ReturnType<typeof ganache.server>; provider: JsonRpcProvider; customer: HDNodeWallet; deployer: HDNodeWallet };
let eth: Chain, bsc: Chain;
let shib: Contract, dai: Contract, usdtBsc: Contract;

function compile() {
  const source = readFileSync(new URL('./fixtures/MockUSD.sol', import.meta.url), 'utf8');
  const out = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'M.sol': { content: source } }, settings: { evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } })));
  const c = out.contracts['M.sol'].MockUSD;
  return { abi: c.abi, bytecode: c.evm.bytecode.object as string };
}

async function startChain(port: number, chainId: number): Promise<Chain> {
  const server = ganache.server({ wallet: { mnemonic: TEST_MNEMONIC, totalAccounts: 3, defaultBalance: 1000 }, chain: { chainId, hardfork: 'merge' }, logging: { quiet: true } });
  await server.listen(port);
  const provider = new JsonRpcProvider(`http://127.0.0.1:${port}`, undefined, { batchMaxCount: 1, cacheTimeout: -1 });
  return { server, provider, customer: HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/1").connect(provider), deployer: HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/2").connect(provider) };
}

async function token(chain: Chain, decimals: number, hotLiquidity: bigint, customerBalance: bigint) {
  const { abi, bytecode } = compile();
  const d = await new ContractFactory(abi, bytecode, chain.deployer).deploy(decimals);
  await d.waitForDeployment();
  const t = new Contract(await d.getAddress(), abi, chain.deployer);
  await (await t.mint(hotAddr, hotLiquidity)).wait();
  await (await t.mint(chain.customer.address, customerBalance)).wait();
  return t;
}

const mine = async (c: Chain, n: number) => {
  for (let i = 0; i < n; i++) await c.provider.send('evm_mine', []);
};

before(async () => {
  eth = await startChain(28546, 1337);
  bsc = await startChain(28547, 56);
  shib = await token(eth, 18, parseUnits('100000000000', 18), parseUnits('50000000', 18)); // 100B SHIB liquidity
  dai = await token(eth, 18, parseUnits('10000', 18), parseUnits('1000', 18));
  usdtBsc = await token(bsc, 18, parseUnits('10000', 18), parseUnits('1000', 18)); // USDT on BNB Chain has 18 decimals
});
after(async () => {
  await eth?.server.close();
  await bsc?.server.close();
});

function setup() {
  const cfg = testConfig({
    CONFIRMATIONS_ETHEREUM: '3', CONFIRMATIONS_BSC: '3',
    TOKEN_SHIB_ETHEREUM: shib.target as string, TOKEN_DAI_ETHEREUM: dai.target as string, TOKEN_USDT_BSC: usdtBsc.target as string,
  });
  const db = openDb(':memory:');
  const assets = assetsFor('testnet', ['ethereum', 'bsc']);
  const keys = makeKeyring(TEST_MNEMONIC, 'testnet');
  const adapters = { ethereum: new EvmAdapter('ethereum', '', keys, 3, eth.provider), bsc: new EvmAdapter('bsc', '', keys, 3, bsc.provider) };
  const prices = fakePrices(
    { ethereum: 3000, 'shiba-inu': 0.0000131, dai: 1, tether: 1, binancecoin: 600 },
    { 'ETH-USD': 3000, 'SHIB-USD': 0.0000131, 'BNB-USD': 600 },
  );
  const engine = new Engine(cfg, db, assets, adapters, prices, silentAlerts());
  return { db, engine, api: buildApi(cfg, db, engine, assets) };
}

async function runUntilPaid(engine: Engine, db: ReturnType<typeof openDb>, id: number) {
  for (let i = 0; i < 6 && db.getOrder(id)!.status !== 'paid'; i++) {
    await mine(eth, 3);
    await mine(bsc, 3);
    await engine.watchDeposits();
    await engine.startPayouts();
    await engine.trackPayouts();
    await engine.sweepDeposits();
  }
  return db.getOrder(id)!;
}

test('SHIB → ETH: an 18-decimal token with a tiny price is valued and paid correctly', async () => {
  const { api, engine, db } = setup();
  const res = await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'shib:ethereum', to: 'eth:ethereum', amount: '2000000', recipient: eth.customer.address } });
  assert.equal(res.statusCode, 200, res.body);
  const { order } = res.json();
  assert.equal(order.estimatedReceive, '0.008707133333333333'); // 2M × $0.0000131 = $26.20 ÷ $3,000 = 0.0087333 ETH, minus 0.3%
  await (await (shib.connect(eth.customer) as Contract).transfer(order.depositAddress, parseUnits('2000000', 18))).wait();
  const before = await eth.provider.getBalance(eth.customer.address);
  const o = await runUntilPaid(engine, db, order.id);
  assert.equal(o.status, 'paid');
  assert.equal((await eth.provider.getBalance(eth.customer.address)) - before, BigInt(o.payout_amount!));
  assert.ok(BigInt(o.payout_amount!) > parseEther('0.0086'));
});

test('ETH → SHIB: pays millions of SHIB from the hot wallet, network fee charged in SHIB', async () => {
  const { api, engine, db } = setup();
  const { order } = (await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'eth:ethereum', to: 'shib:ethereum', amount: '0.01', recipient: eth.customer.address } })).json();
  const before = (await shib.balanceOf(eth.customer.address)) as bigint;
  await (await eth.customer.sendTransaction({ to: order.depositAddress, value: parseEther('0.01') })).wait();
  const o = await runUntilPaid(engine, db, order.id);
  assert.equal(o.status, 'paid');
  const got = ((await shib.balanceOf(eth.customer.address)) as bigint) - before;
  assert.equal(got, BigInt(o.payout_amount!));
  // $30 → 2,290,076 SHIB gross, −0.3% fee, −a little gas: between 2.25M and 2.284M SHIB.
  assert.ok(got > parseUnits('2250000', 18) && got < parseUnits('2284000', 18), `got ${got}`);
});

test('DAI on Ethereum → USDT on BNB Chain: cross-chain, 18-decimal USDT, gas priced in BNB', async () => {
  const { api, engine, db } = setup();
  const { order } = (await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'dai:ethereum', to: 'usdt:bsc', amount: '100', recipient: bsc.customer.address } })).json();
  assert.equal(order.estimatedReceive, '99.7');
  const before = (await usdtBsc.balanceOf(bsc.customer.address)) as bigint;
  await (await (dai.connect(eth.customer) as Contract).transfer(order.depositAddress, parseUnits('100', 18))).wait();
  const o = await runUntilPaid(engine, db, order.id);
  assert.equal(o.status, 'paid');
  const got = ((await usdtBsc.balanceOf(bsc.customer.address)) as bigint) - before;
  assert.equal(got, BigInt(o.payout_amount!));
  assert.ok(got > parseUnits('99.6', 18) && got < parseUnits('99.7', 18), `got ${got}`);
});

test('gas-only coins (BNB, POL) are not offered and cannot be swapped', async () => {
  const { api } = setup();
  const cfg = (await api.inject({ url: '/api/config' })).json();
  assert.ok(!cfg.assets.some((a: { id: string }) => a.id === 'bnb:bsc'));
  assert.ok(cfg.assets.some((a: { id: string }) => a.id === 'usdt:bsc'));
  const r = await api.inject({ method: 'POST', url: '/api/orders', payload: { from: 'bnb:bsc', to: 'usdt:bsc', amount: '1', recipient: bsc.customer.address } });
  assert.equal(r.json().error, 'unsupported_pair');
});
