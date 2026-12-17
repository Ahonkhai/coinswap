// Entry point. ROLE picks what this process is:
//   all    (default) everything in one server
//   edge   the public, keyless API server
//   signer the private server that holds the keys and runs the engine
import { loadSecrets } from './secrets.js';

const loaded = await loadSecrets();
if (loaded.length) console.log(`Loaded ${loaded.length} settings from AWS Parameter Store`);

const role = process.env.ROLE || 'all';
if (role === 'edge') {
  if (process.env.HOT_WALLET_MNEMONIC) throw new Error('Refusing to start: the edge must never be given the seed phrase (HOT_WALLET_MNEMONIC is set)');
  await (await import('./edgeMain.js')).main();
} else if (role === 'signer' || role === 'all') {
  await (await import('./signerMain.js')).main(role);
} else {
  throw new Error('ROLE must be all, edge or signer');
}
