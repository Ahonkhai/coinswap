import type { Asset } from '../data/assets';

export interface SwapRequest {
  from: Asset;
  to: Asset;
  amount: number;
  receiveAddress: string;
}

export interface SwapOrder {
  id: string;
  depositAddress: string;
  depositNetwork: string;
  expectedReceive: number;
  expiresAt: number;
}

export interface SwapProvider {
  readonly live: boolean;
  createOrder(req: SwapRequest): Promise<SwapOrder>;
}

/**
 * Placeholder until a real backend is connected. It never returns a deposit
 * address, so no one can send funds to the site while it is in this mode.
 * Replace with a provider that calls your own backend (which holds the
 * provider API keys / wallet keys server-side — never in the frontend).
 */
export const notConnectedProvider: SwapProvider = {
  live: false,
  async createOrder() {
    throw new Error('Swaps are not connected yet.');
  },
};

export const swapProvider: SwapProvider = notConnectedProvider;
