// Client for the swap server (see server/). The server address is set at
// build time with VITE_API_URL; without it the site only shows quotes.

export const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '') ?? '';

export interface ServerAsset {
  id: string; // "<coin>:<network>", e.g. "usdc:solana"
  coin: string;
  network: string;
  symbol: string;
  decimals: number;
}

export interface ServerConfig {
  network: 'mainnet' | 'testnet';
  feePercent: number;
  minSwapUsd: number;
  maxSwapUsd: number;
  depositWindowMinutes: number;
  swapsOpen: boolean;
  assets: ServerAsset[];
}

export type PublicStatus = 'awaiting_deposit' | 'confirming' | 'exchanging' | 'sending' | 'complete' | 'on_hold' | 'expired' | 'refunded';

export interface PublicOrder {
  id: number;
  status: PublicStatus;
  from: ServerAsset;
  to: ServerAsset;
  sendAmount: string;
  estimatedReceive: string;
  depositAddress: string;
  /** XRP only: the destination tag that must accompany the deposit. */
  depositTag: string | null;
  recipient: string;
  recipientTag: string | null;
  /** TON only: comment (memo) sent with the payout. */
  recipientMemo: string | null;
  depositSeen: string | null;
  depositAmount: string | null;
  payoutAmount: string | null;
  payoutTxid: string | null;
  createdAt: number;
  expiresAt: number;
  updatedAt: number;
}

export class ApiError extends Error {
  readonly code: string;
  readonly limit?: string;
  constructor(code: string, limit?: string) {
    super(code);
    this.code = code;
    this.limit = limit;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  if (!API_URL) throw new ApiError('not_configured');
  const res = await fetch(`${API_URL}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  const body = (await res.json().catch(() => ({}))) as { error?: string; limit?: string };
  if (!res.ok) throw new ApiError(body.error ?? `http_${res.status}`, body.limit);
  return body as T;
}

export const getServerConfig = () => call<ServerConfig>('/api/config');

export const createOrder = (input: { from: string; to: string; amount: string; recipient: string }) =>
  call<{ order: PublicOrder; token: string }>('/api/orders', { method: 'POST', body: JSON.stringify(input) });

export const getOrder = (id: number, token: string) =>
  call<{ order: PublicOrder }>(`/api/orders/${id}?token=${encodeURIComponent(token)}`);

/** Customer-friendly message for an API error code. */
export function errorMessage(e: unknown): string {
  const code = e instanceof ApiError ? e.code : 'network';
  switch (code) {
    case 'invalid_recipient': return 'The server did not accept that receiving address. Check the address and network.';
    case 'too_small': return 'That amount is below the minimum for a swap.';
    case 'too_large': return 'That amount is above the maximum for a swap.';
    case 'unsupported_pair': return 'Swaps for this pair aren’t available yet.';
    case 'swaps_paused': return 'New swaps are temporarily unavailable.';
    case 'busy': return 'The exchange is busy right now. Try again in a minute.';
    case 'rate_limited': return 'Too many requests. Wait a minute and try again.';
    case 'not_found': return 'Order not found. Check that you opened the full private link.';
    case 'prices_unavailable': return 'Prices are unavailable right now. Try again shortly.';
    default: return 'Could not reach the exchange. Check your connection and try again.';
  }
}

/** Block explorer link for a transaction or address. */
export function explorerUrl(network: string, mode: 'mainnet' | 'testnet', kind: 'tx' | 'address', value: string): string | null {
  const t = mode === 'testnet';
  switch (network) {
    case 'ethereum': return `https://${t ? 'sepolia.' : ''}etherscan.io/${kind}/${value}`;
    case 'arbitrum': return `https://${t ? 'sepolia.' : ''}arbiscan.io/${kind}/${value}`;
    case 'bitcoin': return `https://mempool.space/${t ? 'testnet4/' : ''}${kind}/${value}`;
    case 'solana': return `https://solscan.io/${kind === 'tx' ? 'tx' : 'account'}/${value}${t ? '?cluster=devnet' : ''}`;
    case 'polygon': return `https://${t ? 'amoy.' : ''}polygonscan.com/${kind}/${value}`;
    case 'bsc': return `https://${t ? 'testnet.' : ''}bscscan.com/${kind}/${value}`;
    case 'tron': return `https://${t ? 'nile.' : ''}tronscan.org/#/${kind === 'tx' ? 'transaction' : 'address'}/${value}`;
    case 'xrp': return `https://${t ? 'testnet' : 'livenet'}.xrpl.org/${kind === 'tx' ? 'transactions' : 'accounts'}/${value}`;
    case 'sui': return `https://suiscan.xyz/${t ? 'testnet' : 'mainnet'}/${kind === 'tx' ? 'tx' : 'account'}/${value}`;
    // TON explorers look payouts up by transaction, not message, hash: link the address instead.
    case 'ton': return kind === 'tx' ? null : `https://${t ? 'testnet.' : ''}tonviewer.com/${value}`;
    case 'cardano': return `https://${t ? 'preprod.' : ''}cardanoscan.io/${kind === 'tx' ? 'transaction' : 'address'}/${value}`;
    // Monero explorers can't show an address (amounts are private): transactions only.
    case 'monero': return kind === 'tx' ? `https://${t ? 'stagenet.' : ''}xmrchain.net/tx/${value}` : null;
    case 'litecoin': return `https://litecoinspace.org/${t ? 'testnet/' : ''}${kind}/${value}`;
    case 'dogecoin': return t ? null : `https://blockchair.com/dogecoin/${kind === 'tx' ? 'transaction' : 'address'}/${value}`;
    default: return null;
  }
}
