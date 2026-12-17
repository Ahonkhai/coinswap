// A throwaway local Ethereum chain for trying the whole system without real money.
//   npm run local-chain
// Funds the hot wallet of the public TEST phrase, deploys a mock 6-decimal "USDC",
// and prints the settings to start the server against it. Keeps running until Ctrl+C.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import ganache from 'ganache';
import solc from 'solc';
import { ContractFactory, HDNodeWallet, JsonRpcProvider, Mnemonic } from 'ethers';

const PHRASE = 'test test test test test test test test test test test junk';
const PORT = Number(process.env.LOCAL_CHAIN_PORT ?? 18545);

const server = ganache.server({ wallet: { mnemonic: PHRASE, totalAccounts: 4, defaultBalance: 1000 }, chain: { chainId: 1337, hardfork: 'merge' }, miner: { blockTime: 1 }, logging: { quiet: true } });
await server.listen(PORT);
const provider = new JsonRpcProvider(`http://127.0.0.1:${PORT}`, undefined, { cacheTimeout: -1 });
const m = Mnemonic.fromPhrase(PHRASE);
const deployer = HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/2").connect(provider);

const source = readFileSync(new URL('../test/fixtures/MockUSD.sol', import.meta.url), 'utf8');
const out = JSON.parse(solc.compile(JSON.stringify({ language: 'Solidity', sources: { 'MockUSD.sol': { content: source } }, settings: { evmVersion: 'paris', outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object'] } } } })));
const c = out.contracts['MockUSD.sol'].MockUSD;
const token = await new ContractFactory(c.abi, c.evm.bytecode.object, deployer).deploy(6);
await token.waitForDeployment();
const hot = HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/0").address;
const customer = HDNodeWallet.fromMnemonic(m, "m/44'/60'/0'/0/1").address;
await (await (token as any).mint(hot, 50_000n * 10n ** 6n)).wait();
await (await (token as any).mint(customer, 5_000n * 10n ** 6n)).wait();

const info = { rpc: `http://127.0.0.1:${PORT}`, token: await token.getAddress(), hot, customer };
mkdirSync(new URL('../data/', import.meta.url), { recursive: true });
writeFileSync(new URL('../data/local-chain.json', import.meta.url), JSON.stringify(info, null, 2));
console.log(JSON.stringify(info));
console.log(`\nLocal chain running. Mock USDC: ${info.token}\nNow start the server in another terminal:  npm run local-server\n`);
