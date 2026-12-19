// Never pay out to an address that belongs to the exchange itself. Paying one
// of our own deposit addresses would make that deposit address look funded,
// so a second order using it would be paid as well: one deposit, two payouts.
// Addresses can be written several ways (EVM and Sui hex in any letter case,
// EVM without "0x", bech32 in capitals), so compare a normalised form.
import { getAddress } from 'ethers';
import { EVM_CHAINS, type Chain } from './assets.js';
import type { Db } from './db.js';

/** A comparison key: lower case, and EVM addresses in one canonical form. */
export function addressKey(chain: Chain, address: string): string {
  const a = address.trim();
  if ((EVM_CHAINS as readonly string[]).includes(chain)) {
    try {
      return getAddress(a).toLowerCase();
    } catch {
      return a.toLowerCase();
    }
  }
  return a.toLowerCase();
}

/** True if `recipient` is one of our hot wallets or any deposit address we ever issued. */
export function isOwnAddress(db: Db, chain: Chain, recipient: string, hotAddresses: (string | undefined)[]): boolean {
  const key = addressKey(chain, recipient);
  if (hotAddresses.some((h) => h && addressKey(chain, h) === key)) return true;
  return !!db.raw
    .prepare('SELECT 1 FROM deposit_pool WHERE lower(address) = ? UNION ALL SELECT 1 FROM orders WHERE lower(deposit_address) = ? LIMIT 1')
    .get(key, key);
}
