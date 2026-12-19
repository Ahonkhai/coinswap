import type { Asset, Chain } from '../assets.js';
import type { OrderRow } from '../db.js';

export interface DepositState {
  seen: bigint; // visible at the deposit address (may be unconfirmed)
  confirmed: bigint; // with enough confirmations / finalized
}

export type PayoutState = 'pending' | 'confirmed' | 'failed' | 'not_found' | 'expired';

export interface SignedPayout {
  txid: string;
  /** Opaque, chain-specific payload needed to rebroadcast exactly the same transaction. */
  raw: string;
}

/**
 * A token sweep that topped up the deposit address with gas waits for it to arrive.
 * If it is still short after 30 minutes (top-up dropped, or fees rose since), top up again.
 */
export const GAS_RETOPUP_MS = 30 * 60_000;
export function stillWaitingForGas(order: { sweep_status?: string | null; updated_at?: number }, now = Date.now()) {
  return order.sweep_status === 'gas_sent' && now - (order.updated_at ?? now) < GAS_RETOPUP_MS;
}

export type SweepResult = { status: 'done' | 'not_needed' | 'gas_sent' | 'pending' | 'failed'; txid?: string; note?: string };

export interface ChainAdapter {
  chain: Chain;
  depositAddress(index: number): string;
  /**
   * True only if the address has never been used on this chain (no history,
   * no balance in any listed asset). Protects against handing out an old
   * deposit address again, e.g. after a database restore.
   */
  isFresh(address: string, assets: Asset[]): Promise<boolean>;
  hotAddress(): string;
  /** Validate a customer's receiving address for this chain (and asset). */
  isValidRecipient(address: string, asset: Asset): boolean;
  checkDeposit(asset: Asset, address: string): Promise<DepositState>;
  hotBalance(asset: Asset): Promise<bigint>;
  /** Network fee for paying `amount` of `asset` to `to`, in the chain's NATIVE base units (upper bound). */
  estimatePayoutFee(asset: Asset, to: string, amount: bigint): Promise<bigint>;
  /**
   * Optional chain-specific check before a payout is reserved. Returns a
   * reason to send the order to review instead (e.g. XRP to an unfunded
   * account below the reserve), or null if the payout can go ahead.
   */
  checkPayout?(asset: Asset, to: string, amount: bigint): Promise<string | null>;
  signPayout(asset: Asset, to: string, amount: bigint): Promise<SignedPayout>;
  broadcast(signed: SignedPayout): Promise<void>;
  payoutState(signed: SignedPayout): Promise<PayoutState>;
  /** Move a confirmed deposit into the hot wallet (may take more than one call). */
  sweep(order: OrderRow, asset: Asset): Promise<SweepResult>;
}
