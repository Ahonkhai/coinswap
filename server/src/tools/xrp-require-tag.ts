// One-time setup for XRP: make the hot wallet REJECT incoming payments that
// have no destination tag, so customers can't lose deposits by forgetting it.
//   npm run xrp-require-tag     (uses the same .env as the server)
// The hot wallet must already be activated (hold at least the 1 XRP reserve).
import { loadConfig } from '../config.js';
import { makeKeyring } from '../chains/hd.js';
import { XrpAdapter } from '../chains/xrp.js';
import { loadGcpSecrets, loadSecrets } from '../secrets.js';

// On a cloud server the settings (and seed) come from AWS Parameter Store or Google Secret Manager.
await loadSecrets();
await loadGcpSecrets();
const cfg = loadConfig();
const xrp = new XrpAdapter(cfg.rpc.xrp, makeKeyring(cfg.mnemonic, cfg.network));
console.log(`XRP hot wallet: ${xrp.hotAddress()}`);
const already = await xrp.requiresDestinationTag();
if (already === null) {
  console.log('This account is not activated yet. Send it at least 1 XRP first, then run this again.');
  process.exit(1);
}
if (already) {
  console.log('Already set: payments without a destination tag are rejected.');
  process.exit(0);
}
const signed = await xrp.signRequireDestinationTag();
await xrp.broadcast(signed);
console.log(`Submitted (${signed.txid}). Waiting for it to be validated…`);
for (let i = 0; i < 20; i++) {
  await new Promise((r) => setTimeout(r, 3000));
  const state = await xrp.payoutState(signed);
  if (state === 'confirmed') {
    console.log('Done: payments without a destination tag will now be rejected.');
    process.exit(0);
  }
  if (state === 'failed' || state === 'expired') break;
}
console.log('It did not go through; run this again.');
process.exit(1);
