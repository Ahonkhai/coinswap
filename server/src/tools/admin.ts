// Operator commands for the signer's admin API, which listens on 127.0.0.1 only.
// On AWS, open a shell on the signer (Session Manager), then:
//   sudo docker exec coinswap-signer node dist/tools/admin.js orders review
// Locally: npm run admin -- orders review
import { loadGcpSecrets, loadSecrets } from '../secrets.js';

const HELP = `Commands:
  orders [status]                    latest orders (status: review, paying, paid, expired, ...)
  order <id>                         one order with its payout and history
  retry <id>                         send a reviewed order back to automatic payout
  resolve <id> paid|refunded <txid>  record a manual payout or refund you made
  pause | resume                     stop / restart all payouts and new orders
  balances                           hot-wallet balances
  events                             recent security and system events`;

await loadSecrets();
await loadGcpSecrets();
const token = process.env.ADMIN_TOKEN;
const base = `http://127.0.0.1:${process.env.ADMIN_PORT || (process.env.ROLE === 'signer' ? 8788 : process.env.PORT || 8787)}/api/admin`;
const [cmd, ...args] = process.argv.slice(2);

async function call(method: 'GET' | 'POST', path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  try {
    console.log(JSON.stringify(JSON.parse(text), null, 2));
  } catch {
    console.log(text);
  }
  if (!res.ok) process.exitCode = 1;
}

const id = () => {
  if (!/^\d+$/.test(args[0] ?? '')) throw new Error('Give an order number');
  return args[0];
};

if (!token) throw new Error('ADMIN_TOKEN is not set');
switch (cmd) {
  case 'orders':
    await call('GET', `/orders${args[0] ? `?status=${encodeURIComponent(args[0])}` : ''}`);
    break;
  case 'order':
    await call('GET', `/orders/${id()}`);
    break;
  case 'retry':
    await call('POST', `/orders/${id()}/retry`);
    break;
  case 'resolve':
    if (!['paid', 'refunded'].includes(args[1]) || !args[2]) throw new Error('Usage: resolve <id> paid|refunded <txid>');
    await call('POST', `/orders/${id()}/resolve`, { outcome: args[1], txid: args[2] });
    break;
  case 'pause':
  case 'resume':
    await call('POST', '/pause', { paused: cmd === 'pause' });
    break;
  case 'balances':
    await call('GET', '/balances');
    break;
  case 'events':
    await call('GET', '/events');
    break;
  default:
    console.log(HELP);
}
