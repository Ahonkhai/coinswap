// Settings and secrets from AWS Systems Manager Parameter Store.
//
// With SSM_PARAMETER_PATHS=/coinswap/shared/,/coinswap/signer/ every parameter
// under those paths is read at startup (SecureStrings decrypted with KMS) and
// used as a setting: /coinswap/signer/HOT_WALLET_MNEMONIC → HOT_WALLET_MNEMONIC.
// The seed phrase then exists only in the server's memory, never in a file on
// disk, in the container's environment, or in a disk snapshot. A setting
// already given in the real environment wins.
import type { SSMClient } from '@aws-sdk/client-ssm';

type Send = Pick<SSMClient, 'send'>;
const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export async function loadSecrets(env: NodeJS.ProcessEnv = process.env, client?: Send): Promise<string[]> {
  const paths = (env.SSM_PARAMETER_PATHS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!paths.length) return [];
  const { SSMClient, GetParametersByPathCommand } = await import('@aws-sdk/client-ssm');
  const ssm = client ?? new SSMClient({});
  const loaded: string[] = [];
  for (const path of paths) {
    if (!/^\/[A-Za-z0-9_./-]+\/$/.test(path)) throw new Error(`SSM_PARAMETER_PATHS: "${path}" must look like /coinswap/signer/`);
    let NextToken: string | undefined;
    let count = 0;
    do {
      const r = await ssm.send(new GetParametersByPathCommand({ Path: path, WithDecryption: true, Recursive: false, NextToken, MaxResults: 10 }));
      for (const p of r.Parameters ?? []) {
        const name = (p.Name ?? '').slice(path.length);
        if (!NAME.test(name) || p.Value === undefined) continue;
        count++;
        if (env[name] === undefined || env[name] === '') {
          env[name] = p.Value;
          loaded.push(name);
        }
      }
      NextToken = r.NextToken;
    } while (NextToken);
    if (!count) throw new Error(`No parameters found under ${path} (check the path, the region and the server's permissions)`);
  }
  return loaded;
}

// ---------------------------------------------------------------- Google Cloud
//
// With GCP_SECRET_PREFIXES=coinswap-shared-,coinswap-signer- every Secret Manager
// secret whose name starts with one of those prefixes is read at startup (latest
// version) and used as a setting: secret "coinswap-signer-HOT_WALLET_MNEMONIC" →
// HOT_WALLET_MNEMONIC. Credentials come from the VM's own service account via
// the metadata server, so no key file exists anywhere. A setting already given
// in the real environment wins.

const METADATA = 'http://metadata.google.internal/computeMetadata/v1';
const SM = 'https://secretmanager.googleapis.com/v1';

export async function loadGcpSecrets(env: NodeJS.ProcessEnv = process.env, fetchFn: typeof fetch = fetch): Promise<string[]> {
  const prefixes = (env.GCP_SECRET_PREFIXES ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!prefixes.length) return [];
  for (const p of prefixes) if (!/^[a-z][a-z0-9-]*-$/.test(p)) throw new Error(`GCP_SECRET_PREFIXES: "${p}" must look like coinswap-signer-`);
  const meta = async (path: string) => {
    const r = await fetchFn(`${METADATA}${path}`, { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error(`metadata server ${path}: HTTP ${r.status}`);
    return r.text();
  };
  const project = env.GCP_PROJECT || (await meta('/project/project-id'));
  const { access_token: token } = JSON.parse(await meta('/instance/service-accounts/default/token')) as { access_token: string };
  const api = async <T>(url: string): Promise<T> => {
    const r = await fetchFn(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) });
    if (!r.ok) throw new Error(`Secret Manager: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
    return r.json() as Promise<T>;
  };
  const loaded: string[] = [];
  for (const prefix of prefixes) {
    let pageToken = '';
    let count = 0;
    do {
      const q = new URLSearchParams({ pageSize: '100', filter: `name:${prefix}`, ...(pageToken ? { pageToken } : {}) });
      const page = await api<{ secrets?: { name: string }[]; nextPageToken?: string }>(`${SM}/projects/${encodeURIComponent(project)}/secrets?${q}`);
      for (const s of page.secrets ?? []) {
        const id = s.name.slice(s.name.lastIndexOf('/') + 1);
        if (!id.startsWith(prefix)) continue;
        const name = id.slice(prefix.length);
        if (!NAME.test(name)) continue;
        count++;
        if (env[name] !== undefined && env[name] !== '') continue;
        const v = await api<{ payload?: { data?: string } }>(`${SM}/${s.name}/versions/latest:access`);
        env[name] = Buffer.from(v.payload?.data ?? '', 'base64').toString('utf8').replace(/\r?\n$/, '');
        loaded.push(name);
      }
      pageToken = page.nextPageToken ?? '';
    } while (pageToken);
    if (!count) throw new Error(`No secrets named ${prefix}… found (check the names and the server's permissions)`);
  }
  return loaded;
}
