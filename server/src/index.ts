// Entry point. ROLE picks what this process is:
//   all    (default) everything in one server
//   edge   the public, keyless API server
//   signer the private server that holds the keys and runs the engine
import { loadGcpSecrets, loadSecrets } from './secrets.js';

const fromAws = await loadSecrets();
if (fromAws.length) console.log(`Loaded ${fromAws.length} settings from AWS Parameter Store`);
const fromGcp = await loadGcpSecrets();
if (fromGcp.length) console.log(`Loaded ${fromGcp.length} settings from Google Secret Manager`);

const role = process.env.ROLE || 'all';
if (role === 'edge') {
  if (process.env.HOT_WALLET_MNEMONIC) throw new Error('Refusing to start: the edge must never be given the seed phrase (HOT_WALLET_MNEMONIC is set)');
  await (await import('./edgeMain.js')).main();
} else if (role === 'signer' || role === 'all') {
  await (await import('./signerMain.js')).main(role);
} else {
  throw new Error('ROLE must be all, edge or signer');
}
