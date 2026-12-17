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
