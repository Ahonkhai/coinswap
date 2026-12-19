import { Contract, JsonRpcProvider, Transaction, getAddress, isAddress, type HDNodeWallet } from 'ethers';
import type { Asset, EvmChain } from '../assets.js';
import type { OrderRow } from '../db.js';
import type { Keyring } from './hd.js';
import { stillWaitingForGas, type ChainAdapter, type DepositState, type PayoutState, type SignedPayout, type SweepResult } from './types.js';

const ERC20 = [
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address to, uint256 amount) returns (bool)',
];

/** Any EVM chain (Ethereum, Arbitrum, Polygon, BNB Chain). Deposit addresses are the same on all; balances are per chain. */
export class EvmAdapter implements ChainAdapter {
  readonly provider: JsonRpcProvider;
  private hot: HDNodeWallet;

  constructor(
    readonly chain: EvmChain,
    rpcUrl: string,
    private keys: Keyring,
    private confirmations: number,
    provider?: JsonRpcProvider,
  ) {
    // cacheTimeout -1: never reuse a cached RPC answer (stale nonces/block numbers are dangerous for a hot wallet).
    this.provider = provider ?? new JsonRpcProvider(rpcUrl, undefined, { batchMaxCount: 1, cacheTimeout: -1 });
    this.hot = keys.evmHot().connect(this.provider);
  }

  depositAddress(index: number) {
    return this.keys.evmDeposit(index).address;
  }
  hotAddress() {
    return this.hot.address;
  }
  async isFresh(address: string, assets: Asset[]) {
    if ((await this.provider.getTransactionCount(address, 'latest')) !== 0) return false;
    for (const a of assets.filter((x) => x.chain === this.chain)) {
      try {
        if ((await this.balanceAt(a, address, 'latest')) !== 0n) return false;
      } catch (e) {
        // One unreachable token contract must not block new orders; the
        // transaction-count check above already catches any address that has sent.
        console.warn(`fresh-address check: could not read ${a.id} balance: ${(e as Error).message.slice(0, 120)}`);
      }
    }
    return true;
  }
  isValidRecipient(address: string) {
    return isValidEvmRecipient(address);
  }

  private token(asset: Asset) {
    return new Contract(asset.token!, ERC20, this.provider);
  }

  private async balanceAt(asset: Asset, address: string, blockTag: number | 'latest'): Promise<bigint> {
    if (!asset.token) return this.provider.getBalance(address, blockTag);
    return (await this.token(asset).balanceOf(address, { blockTag })) as bigint;
  }

  async checkDeposit(asset: Asset, address: string): Promise<DepositState> {
    const head = await this.provider.getBlockNumber();
    const confirmedAt = Math.max(0, head - (this.confirmations - 1));
    const [seen, confirmed] = await Promise.all([this.balanceAt(asset, address, 'latest'), this.balanceAt(asset, address, confirmedAt)]);
    return { seen, confirmed };
  }

  hotBalance(asset: Asset) {
    return this.balanceAt(asset, this.hot.address, 'latest');
  }

  private async fees() {
    const f = await this.provider.getFeeData();
    const maxFeePerGas = f.maxFeePerGas ?? f.gasPrice;
    const maxPriorityFeePerGas = f.maxPriorityFeePerGas ?? 0n;
    if (!maxFeePerGas) throw new Error('No fee data from RPC');
    return { maxFeePerGas, maxPriorityFeePerGas: maxPriorityFeePerGas > maxFeePerGas ? maxFeePerGas : maxPriorityFeePerGas };
  }

  private async gasFor(asset: Asset, from: string, to: string, amount: bigint): Promise<bigint> {
    try {
      const est = asset.token
        ? await this.provider.estimateGas({ from, to: asset.token, data: this.token(asset).interface.encodeFunctionData('transfer', [to, amount]) })
        : await this.provider.estimateGas({ from, to, value: 1n });
      return (est * 12n) / 10n; // +20% headroom
    } catch {
      // Estimation can fail (e.g. the sender has no balance yet); use safe defaults.
      return asset.token ? 120_000n : this.chain === 'arbitrum' ? 1_000_000n : 30_000n;
    }
  }

  async estimatePayoutFee(asset: Asset, to: string, amount: bigint): Promise<bigint> {
    const [gas, { maxFeePerGas }] = await Promise.all([this.gasFor(asset, this.hot.address, to, amount), this.fees()]);
    return gas * maxFeePerGas;
  }

  /**
   * Public RPC endpoints are often load-balanced and can lag on the pending
   * nonce right after a broadcast. Never go below the last nonce we sent + 1.
   */
  private lastSentNonce = new Map<string, number>();

  private async nextNonce(address: string): Promise<number> {
    const rpc = await this.provider.getTransactionCount(address, 'pending');
    const local = this.lastSentNonce.get(address);
    return local === undefined ? rpc : Math.max(rpc, local + 1);
  }

  private async signFrom(wallet: HDNodeWallet, asset: Asset, to: string, amount: bigint): Promise<SignedPayout> {
    const [{ chainId }, fees, gasLimit, n] = await Promise.all([
      this.provider.getNetwork(),
      this.fees(),
      this.gasFor(asset, wallet.address, to, amount),
      this.nextNonce(wallet.address),
    ]);
    const base = { chainId, nonce: n, gasLimit, type: 2, ...fees };
    const tx = asset.token
      ? { ...base, to: asset.token, value: 0n, data: this.token(asset).interface.encodeFunctionData('transfer', [to, amount]) }
      : { ...base, to, value: amount };
    const raw = await wallet.signTransaction(tx);
    return { txid: Transaction.from(raw).hash!, raw };
  }

  signPayout(asset: Asset, to: string, amount: bigint) {
    return this.signFrom(this.hot, asset, getAddress(to), amount);
  }

  async broadcast(signed: SignedPayout) {
    const tx = Transaction.from(signed.raw);
    const remember = () => {
      const prev = this.lastSentNonce.get(tx.from!) ?? -1;
      if (tx.nonce > prev) this.lastSentNonce.set(tx.from!, tx.nonce);
    };
    try {
      await this.provider.broadcastTransaction(signed.raw);
      remember();
    } catch (e) {
      const msg = String((e as Error).message).toLowerCase();
      // Already in the mempool or mined: not an error for us.
      if (msg.includes('already known') || msg.includes('known transaction')) return remember();
      if (msg.includes('nonce too low') && (await this.provider.getTransaction(signed.txid))) return remember();
      throw e;
    }
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    const receipt = await this.provider.getTransactionReceipt(signed.txid);
    if (receipt) {
      if (receipt.status === 0) return 'failed';
      return (await receipt.confirmations()) >= 1 ? 'confirmed' : 'pending';
    }
    const pending = await this.provider.getTransaction(signed.txid);
    return pending ? 'pending' : 'not_found';
  }

  /**
   * Native deposit: send everything minus gas to the hot wallet.
   * Token deposit: top up the deposit address with gas from the hot wallet
   * first (status 'gas_sent'), then move the tokens on a later call.
   */
  async sweep(order: OrderRow, asset: Asset): Promise<SweepResult> {
    const dep = this.keys.evmDeposit(order.deposit_index).connect(this.provider);
    const hotAddr = this.hot.address;
    const { maxFeePerGas } = await this.fees();

    if (!asset.token) {
      const bal = await this.provider.getBalance(dep.address);
      const gas = await this.gasFor(asset, dep.address, hotAddr, 1n);
      const cost = gas * maxFeePerGas;
      if (bal <= cost * 2n) return { status: 'not_needed', note: 'balance too small to be worth sweeping' };
      const signed = await this.signFrom(dep, asset, hotAddr, bal - cost);
      await this.broadcast(signed);
      return { status: 'done', txid: signed.txid };
    }

    const tokenBal = (await this.token(asset).balanceOf(dep.address)) as bigint;
    if (tokenBal === 0n) return { status: 'not_needed', note: 'no tokens left at deposit address' };
    const gas = await this.gasFor(asset, dep.address, hotAddr, tokenBal);
    const needed = gas * maxFeePerGas;
    const have = await this.provider.getBalance(dep.address);
    if (have < needed) {
      if (stillWaitingForGas(order)) return { status: 'gas_sent', note: 'waiting for gas top-up to arrive' };
      const native: Asset = { ...asset, token: undefined };
      const topUp = await this.signFrom(this.hot, native, dep.address, ((needed - have) * 13n) / 10n);
      await this.broadcast(topUp);
      return { status: 'gas_sent', txid: topUp.txid };
    }
    const signed = await this.signFrom(dep, asset, hotAddr, tokenBal);
    await this.broadcast(signed);
    return { status: 'done', txid: signed.txid };
  }
}

/** Lower-case or correctly check-summed addresses; never the zero address. */
export function isValidEvmRecipient(address: string) {
  if (!isAddress(address)) return false;
  return getAddress(address) !== '0x0000000000000000000000000000000000000000';
}
