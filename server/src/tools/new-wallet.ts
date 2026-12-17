// Generate a brand-new hot-wallet seed phrase and show its addresses.
// Run on a trusted machine, write the words down offline, and put them only
// in the server's secret settings (HOT_WALLET_MNEMONIC). Never reuse a seed
// the old developer may have seen.
import { makeKeyring, newMnemonic } from '../chains/hd.js';

const mode = process.argv.includes('--mainnet') ? 'mainnet' : 'testnet';
const m = newMnemonic();
const k = makeKeyring(m, mode);
console.log(`\nNEW ${mode.toUpperCase()} HOT WALLET — keep these 24 words secret:\n\n${m}\n`);
console.log('Hot wallet addresses (send liquidity here):');
console.log(`  Ethereum + Arbitrum: ${k.evmHot().address}`);
console.log(`  Bitcoin:             ${k.btcHot().address}`);
console.log(`  Solana:              ${k.solHot().publicKey.toBase58()}\n`);
