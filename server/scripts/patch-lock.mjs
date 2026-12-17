// npm rewrites package-lock.json on every install and keeps forgetting that
// ganache's bundled fsevents (a macOS-only test dependency) is optional, which
// makes `npm ci` fail on Linux. Run before `npm ci`; safe to run any time.
import { readFileSync, writeFileSync } from 'node:fs';

const path = new URL('../package-lock.json', import.meta.url);
const lock = JSON.parse(readFileSync(path, 'utf8'));
let fixed = 0;
for (const [name, entry] of Object.entries(lock.packages ?? {})) {
  if (entry.os && !entry.optional) {
    entry.optional = true;
    entry.dev = true;
    fixed++;
    console.log(`marked optional: ${name}`);
  }
}
if (fixed) writeFileSync(path, JSON.stringify(lock, null, 2) + '\n');
