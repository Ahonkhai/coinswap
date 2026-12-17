// Google Secret Manager settings loader, against a simulated metadata server and API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadGcpSecrets } from '../src/secrets.js';

function fakeGcp(secrets: Record<string, string>) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetchFn = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, headers: (init?.headers ?? {}) as Record<string, string> });
    if (u.endsWith('/project/project-id')) return new Response('my-proj');
    if (u.endsWith('/service-accounts/default/token')) return new Response(JSON.stringify({ access_token: 'tok-123' }));
    const list = u.match(/\/projects\/my-proj\/secrets\?(.*)$/);
    if (list) {
      const q = new URLSearchParams(list[1]);
      const want = q.get('filter')!.slice('name:'.length);
      const names = Object.keys(secrets).filter((n) => n.includes(want)).sort();
      const start = Number(q.get('pageToken') || 0);
      const page = names.slice(start, start + 2);
      return Response.json({ secrets: page.map((n) => ({ name: `projects/123/secrets/${n}` })), ...(start + 2 < names.length ? { nextPageToken: String(start + 2) } : {}) });
    }
    const acc = u.match(/\/projects\/123\/secrets\/([^/]+)\/versions\/latest:access$/);
    if (acc) return Response.json({ payload: { data: Buffer.from(secrets[acc[1]]).toString('base64') } });
    return new Response('nope', { status: 404 });
  }) as typeof fetch;
  return { calls, fetchFn };
}

test('reads every secret under the prefixes, decoded, with the VM token; real env wins', async () => {
  const { calls, fetchFn } = fakeGcp({
    'coinswap-shared-INTERNAL_SECRET': 'shh',
    'coinswap-shared-NETWORK': 'testnet\n',
    'coinswap-signer-HOT_WALLET_MNEMONIC': 'test test junk',
    'coinswap-signer-ADMIN_TOKEN': 'from-gcp',
    'coinswap-signer-lowercase': 'ignored',
    'coinswap-edge-CORS_ORIGINS': 'edge only',
    'other-coinswap-signer-X': 'not ours',
  });
  const env: NodeJS.ProcessEnv = { GCP_SECRET_PREFIXES: 'coinswap-shared-, coinswap-signer-', ADMIN_TOKEN: 'given' };
  const loaded = await loadGcpSecrets(env, fetchFn);
  assert.deepEqual(loaded.sort(), ['HOT_WALLET_MNEMONIC', 'INTERNAL_SECRET', 'NETWORK']);
  assert.equal(env.NETWORK, 'testnet', 'trailing newline from the console form removed');
  assert.equal(env.HOT_WALLET_MNEMONIC, 'test test junk');
  assert.equal(env.ADMIN_TOKEN, 'given');
  assert.equal(env.CORS_ORIGINS, undefined, "the edge's settings are not read");
  assert.equal(env.X, undefined);
  assert.ok(calls.filter((c) => c.url.includes('metadata.google.internal')).every((c) => c.headers['Metadata-Flavor'] === 'Google'));
  assert.ok(calls.filter((c) => c.url.includes('secretmanager')).every((c) => c.headers.authorization === 'Bearer tok-123'));
  assert.ok(calls.filter((c) => c.url.includes('pageToken=2')).length > 0, 'paged');
});

test('off unless configured; clear errors', async () => {
  assert.deepEqual(await loadGcpSecrets({}), []);
  await assert.rejects(loadGcpSecrets({ GCP_SECRET_PREFIXES: 'coinswap-empty-' }, fakeGcp({}).fetchFn), /No secrets named coinswap-empty-/);
  await assert.rejects(loadGcpSecrets({ GCP_SECRET_PREFIXES: '../x' }, fakeGcp({}).fetchFn), /must look like/);
});
