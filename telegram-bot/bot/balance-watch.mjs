// [FBP] fbp-backend · Fresh per-order addresses. Two independent indexers must attest to a balance before credit.
import { tonAccount } from '../ton-address.js';
import { createSources, tally } from './sources.mjs';

export const tetherTon = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
const master = tonAccount(tetherTon);
const units = (n) => {
  if (typeof n !== 'string' || !/^\d{1,40}$/.test(n)) throw new Error('Invalid balance');
  return BigInt(n);
};
const tonReads = [
  [
    'TON Center',
    async (request, address, signal) => {
      const { jetton_wallets: wallets } = await request(
        `https://toncenter.com/api/v3/jetton/wallets?owner_address=${address}&jetton_address=${tetherTon}&limit=2`,
        undefined,
        signal,
      );
      if (Array.isArray(wallets) && !wallets.length) return 0n;
      const w = wallets?.[0];
      if (wallets?.length !== 1 || w.owner?.toLowerCase() !== tonAccount(address) || w.jetton?.toLowerCase() !== master)
        throw new Error('Wrong jetton wallet');
      return units(w.balance);
    },
  ],
  [
    'TonAPI',
    async (request, address, signal) => {
      let b;
      try {
        b = await request(
          `https://tonapi.io/v2/accounts/${tonAccount(address)}/jettons/${tetherTon}`,
          undefined,
          signal,
        );
      } catch (error) {
        if (error.status === 404) return 0n;
        throw error;
      }
      if (b.jetton?.address !== master || b.jetton?.decimals !== 6) throw new Error('Wrong jetton');
      return units(b.balance);
    },
  ],
];
// Both Sui endpoints return checkpoint-indexed base units (MIST), not floating point SUI.
const query =
  'query($a:SuiAddress!){chainIdentifier address(address:$a){address balance(coinType:"0x2::sui::SUI"){totalBalance}}}';
function suiReads(endpoints = 'https://graphql.mainnet.sui.io/graphql,https://mainnet.sui.rpcpool.com/graphql') {
  const urls = endpoints.split(',').map((s) => new URL(s.trim()));
  if (
    urls.length !== 2 ||
    urls.some((u) => u.protocol !== 'https:' || u.username || u.password || u.hash) ||
    urls[0].hostname === urls[1].hostname
  )
    throw new Error('Configure two independent HTTPS Sui GraphQL providers.');
  return urls.map((url) => [
    url.hostname,
    async (request, address, signal) => {
      const response = await request(url.href, { query, variables: { a: address } }, signal);
      if (
        response.errors ||
        response.data?.chainIdentifier !== '4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S' ||
        response.data?.address?.address !== address
      )
        throw new Error('Wrong Sui balance');
      return units(response.data.address.balance?.totalBalance);
    },
  ]);
}
export function createBalanceWatch(network, { fetcher = fetch, now = Date.now, timeout = 8000, suiEndpoints } = {}) {
  const { request, attempt } = createSources({ chain: network.toLowerCase(), fetcher, now, timeout });
  const reads = network === 'SUI' ? suiReads(suiEndpoints) : tonReads;
  return {
    async check(order, { confirm = false } = {}, signal) {
      const answers = await Promise.all(
        reads.map(([name, read]) =>
          attempt(name, signal, async () => {
            const pending = await read(request, order.address, signal);
            return { name, pending, confirmed: confirm ? pending : null, txs: [] };
          }),
        ),
      );
      return tally(answers.filter(Boolean));
    },
    retain() {}, // No per-wallet cursor or balance cache.
  };
}
