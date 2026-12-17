// The private link between the signer (holds the keys) and the edge (public,
// holds no keys). Only the signer ever connects: once per engine round it
// pushes its state, new deposit addresses and order updates, and receives the
// orders customers created on the edge since last time. Every request carries
// an HMAC of its body with a shared secret and a timestamp.
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Asset, Chain } from './assets.js';
import type { NetworkMode } from './config.js';
import type { OrderStatus } from './db.js';

export const SYNC_PATH = '/internal/sync';
const MAX_SKEW_MS = 60_000;

export interface PoolEntry {
  chain: Chain;
  index: number;
  address: string;
}

export interface OrderUpdate {
  id: number;
  status: OrderStatus;
  deposit_seen: string | null;
  deposit_amount: string | null;
  payout_amount: string | null;
  payout_txid: string | null;
  updated_at: number;
}

/** Everything the edge needs to quote and take orders, decided by the signer. */
export interface SignerState {
  feePercent: number;
  minSwapUsd: number;
  maxSwapUsd: number;
  depositWindowMinutes: number;
  swapsOpen: boolean;
  /** Assets offered right now (full definitions: the edge keeps no catalog of its own). */
  assets: Asset[];
  /** Hot-wallet addresses (public), so the edge can refuse "pay ourselves" recipients. */
  hot: Partial<Record<Chain, string>>;
}

export interface SyncRequest {
  network: NetworkMode;
  state: SignerState;
  pool: PoolEntry[];
  updates: OrderUpdate[];
  /** Highest edge order id the signer has already taken. */
  after: number;
  /** Highest order id the signer knows: a rebuilt edge must never reuse an id. */
  minOrderId: number;
}

/** An order as created on the edge. */
export interface EdgeOrder {
  id: number;
  token_hash: string;
  from_asset: string;
  to_asset: string;
  send_amount: string;
  quoted_receive: string;
  recipient: string;
  deposit_address: string;
  deposit_index: number;
  created_at: number;
  expires_at: number;
}

export interface SyncResponse {
  orders: EdgeOrder[];
}

const mac = (secret: string, timestamp: string, body: string) => createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

export function signHeaders(secret: string, body: string, now = Date.now()) {
  const timestamp = String(now);
  return { 'x-coinswap-timestamp': timestamp, 'x-coinswap-signature': mac(secret, timestamp, body) };
}

export function verifySignature(secret: string, timestamp: unknown, signature: unknown, body: string, now = Date.now()) {
  if (typeof timestamp !== 'string' || typeof signature !== 'string' || !/^\d{10,16}$/.test(timestamp) || !/^[0-9a-f]{64}$/.test(signature)) return false;
  if (Math.abs(now - Number(timestamp)) > MAX_SKEW_MS) return false;
  return timingSafeEqual(Buffer.from(mac(secret, timestamp, body), 'hex'), Buffer.from(signature, 'hex'));
}

export function checkSecret(secret: string | undefined): string {
  if (!secret || secret.length < 32) throw new Error('INTERNAL_SECRET must be set to at least 32 random characters (the same on the edge and the signer)');
  return secret;
}
