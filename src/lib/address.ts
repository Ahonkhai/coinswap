import type { NetworkId } from '../data/assets';

const base58 = '[1-9A-HJ-NP-Za-km-z]';
const patterns: Record<NetworkId, RegExp[]> = {
  // Test-network forms are accepted too (tb1…, m/n/2…); the server checks the network exactly.
  bitcoin: [new RegExp(`^[13mn2]${base58}{25,34}$`), /^(bc|tb)1[02-9ac-hj-np-z]{11,71}$/],
  litecoin: [new RegExp(`^[LM3mnQ2]${base58}{25,34}$`), /^t?ltc1[02-9ac-hj-np-z]{11,71}$/],
  ethereum: [/^0x[0-9a-fA-F]{40}$/],
  bsc: [/^0x[0-9a-fA-F]{40}$/],
  solana: [new RegExp(`^${base58}{32,44}$`)],
  tron: [new RegExp(`^T${base58}{33}$`)],
  dogecoin: [new RegExp(`^[DA9n2]${base58}{33}$`)],
  polygon: [/^0x[0-9a-fA-F]{40}$/],
  arbitrum: [/^0x[0-9a-fA-F]{40}$/],
  base: [/^0x[0-9a-fA-F]{40}$/],
  avalanche: [/^0x[0-9a-fA-F]{40}$/],
  // Shelley addresses only (old Byron addresses are refused by the server); addr_test1 on the test network.
  cardano: [/^addr(_test)?1[02-9ac-hj-np-z]{50,120}$/],
  // Standard/subaddress (95 chars) or integrated (106); 5…/7… are stagenet, used in test mode.
  monero: [new RegExp(`^[4857]${base58}{94}$`), new RegExp(`^[45]${base58}{105}$`)],
  sui: [/^0x[0-9a-fA-F]{64}$/],
  xrp: [/^r[1-9A-HJ-NP-Za-km-z]{24,34}$/],
  ton: [/^[EUk0]Q[A-Za-z0-9_-]{46}$/, /^-?[0-9]:[0-9a-fA-F]{64}$/],
};

// Format check only. The swap backend must still validate (checksums, etc.)
// before an order is accepted.
export function isValidAddress(network: NetworkId, address: string): boolean {
  const a = address.trim();
  return patterns[network].some((re) => re.test(a));
}
