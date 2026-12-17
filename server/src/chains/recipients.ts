// Key-free checks of a customer's receiving address, per chain. The chain
// adapters use these, and so does the public edge server, which holds no keys
// and only knows the hot-wallet addresses (public) the signer tells it.
import type { Chain } from '../assets.js';
import type { NetworkMode } from '../config.js';
import { isValidEvmRecipient } from './evm.js';
import { isValidUtxoRecipient } from './utxo.js';
import { utxoCoin } from './utxoCoins.js';
import { isValidSolRecipient } from './sol.js';
import { decodeTronAddress } from './tron.js';
import { isValidXrpRecipient } from './xrp.js';
import { isValidSuiRecipient } from './sui.js';
import { isValidTonRecipient } from './ton.js';
import { isValidCardanoRecipient } from './cardano.js';
import { isValidMoneroRecipient } from './monero.js';

/** `hotAddress` is the chain's hot-wallet address, needed where paying ourselves must be refused. */
export function isValidRecipientFor(chain: Chain, address: string, mode: NetworkMode, hotAddress: string): boolean {
  switch (chain) {
    case 'ethereum':
    case 'arbitrum':
    case 'polygon':
    case 'bsc':
      return isValidEvmRecipient(address);
    case 'bitcoin':
    case 'litecoin':
    case 'dogecoin':
      return isValidUtxoRecipient(address, utxoCoin(chain, mode));
    case 'solana':
      return isValidSolRecipient(address);
    case 'tron':
      return decodeTronAddress(address) !== null;
    case 'xrp':
      return isValidXrpRecipient(address, hotAddress);
    case 'sui':
      return isValidSuiRecipient(address);
    case 'ton':
      return isValidTonRecipient(address, mode, hotAddress);
    case 'cardano':
      return isValidCardanoRecipient(address, mode, hotAddress);
    case 'monero':
      return isValidMoneroRecipient(address, mode, hotAddress);
  }
}
