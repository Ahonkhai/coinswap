// Plays the customer on the local chain: sends ETH or mock USDC to a deposit address.
//   npm run send-deposit -- <deposit address> <amount> [eth|usdc]
import { readFileSync } from 'node:fs';
import { Contract, HDNodeWallet, JsonRpcProvider, Mnemonic, parseEther, parseUnits, formatEther, formatUnits } from 'ethers';

const [to, amount, coin = 'eth'] = process.argv.slice(2);
if (!to || !amount) {
  console.log('Usage: npm run send-deposit -- <deposit address> <amount> [eth|usdc]');
  process.exit(1);
}
const info = JSON.parse(readFileSync(new URL('../data/local-chain.json', import.meta.url), 'utf8'));
const provider = new JsonRpcProvider(info.rpc, undefined, { cacheTimeout: -1 });
const customer = HDNodeWallet.fromMnemonic(Mnemonic.fromPhrase('test test test test test test test test test test test junk'), "m/44'/60'/0'/0/1").connect(provider);
const usdc = new Contract(info.token, ['function transfer(address,uint256) returns (bool)', 'function balanceOf(address) view returns (uint256)'], customer);

const tx = coin.toLowerCase() === 'usdc'
  ? await usdc.transfer(to, parseUnits(amount, 6))
  : await customer.sendTransaction({ to, value: parseEther(amount) });
await tx.wait();
console.log(`Sent ${amount} ${coin.toUpperCase()} to ${to} (tx ${tx.hash})`);
console.log(`Customer wallet ${customer.address} now has ${formatEther(await provider.getBalance(customer.address))} ETH and ${formatUnits(await usdc.balanceOf(customer.address), 6)} USDC`);
