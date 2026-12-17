// TEST MODE: open the site with ?test to try the full swap flow without a
// server. Orders are simulated in this browser tab only. Nothing is sent to
// any blockchain, and deposit addresses are deliberately NOT real addresses,
// so no one can send funds to them by mistake.
import { assets } from '../data/assets';
import { brand } from '../config/brand';
import type { PublicOrder, PublicStatus, ServerAsset, ServerConfig } from './api';

export const TEST_MODE = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('test');

const KEY = 'coinswap-test-orders';

interface StoredOrder extends PublicOrder {
  token: string;
  depositAt: number | null;
}

const serverAssets: ServerAsset[] = assets.map((a) => ({
  id: `${a.coinId}:${a.network}`,
  coin: a.coinId,
  network: a.network,
  symbol: a.symbol,
  decimals: a.decimals,
}));

const load = (): Record<string, StoredOrder> => JSON.parse(sessionStorage.getItem(KEY) ?? '{}');
const save = (orders: Record<string, StoredOrder>) => sessionStorage.setItem(KEY, JSON.stringify(orders));
const randomHex = (n: number) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, '0')).join('');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function testConfig(): Promise<ServerConfig> {
  return {
    network: 'testnet',
    feePercent: brand.feePercent,
    minSwapUsd: brand.minSwapUsd,
    maxSwapUsd: brand.maxSwapUsd,
    depositWindowMinutes: 60,
    swapsOpen: true,
    assets: serverAssets,
  };
}

export async function testCreateOrder(input: { from: string; to: string; amount: string; recipient: string; estimate?: string }) {
  await wait(500);
  const from = serverAssets.find((a) => a.id === input.from)!;
  const to = serverAssets.find((a) => a.id === input.to)!;
  const orders = load();
  const id = Object.keys(orders).length + 1;
  const now = Date.now();
  const order: StoredOrder = {
    id,
    status: 'awaiting_deposit',
    from,
    to,
    sendAmount: input.amount,
    estimatedReceive: input.estimate ?? '0',
    depositAddress: `TEST-MODE-DO-NOT-SEND-${randomHex(8).toUpperCase()}`,
    recipient: input.recipient,
    depositSeen: null,
    depositAmount: null,
    payoutAmount: null,
    payoutTxid: null,
    createdAt: now,
    expiresAt: now + 60 * 60_000,
    updatedAt: now,
    token: randomHex(16),
    depositAt: null,
  };
  orders[id] = order;
  save(orders);
  const { token, depositAt: _d, ...pub } = order;
  return { order: pub as PublicOrder, token };
}

/** Status moves on by itself after the simulated deposit: a few seconds per step. */
function progress(o: StoredOrder): PublicOrder {
  const { token: _t, depositAt, ...pub } = o;
  if (depositAt === null) return { ...pub, status: Date.now() > o.expiresAt ? 'expired' : 'awaiting_deposit' };
  const t = Date.now() - depositAt;
  const status: PublicStatus = t < 5000 ? 'confirming' : t < 8000 ? 'exchanging' : t < 11000 ? 'sending' : 'complete';
  return {
    ...pub,
    status,
    depositSeen: o.sendAmount,
    depositAmount: t >= 5000 ? o.sendAmount : null,
    payoutAmount: t >= 8000 ? o.estimatedReceive : null,
    payoutTxid: t >= 11000 ? `test-${randomHex(4)}` : null,
    updatedAt: Date.now(),
  };
}

export async function testGetOrder(id: number, token: string) {
  const o = load()[id];
  if (!o || o.token !== token) throw Object.assign(new Error('not_found'), { code: 'not_found' });
  return { order: progress(o) };
}

/** The "customer sends the deposit" step, simulated. */
export function testSimulateDeposit(id: number) {
  const orders = load();
  if (orders[id] && orders[id].depositAt === null) {
    orders[id].depositAt = Date.now();
    save(orders);
  }
}

/** Same page without ?test. */
export function exitTestModeUrl() {
  const u = new URL(window.location.href);
  u.searchParams.delete('test');
  u.hash = '#/';
  return u.toString();
}
