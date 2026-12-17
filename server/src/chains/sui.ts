// Sui. Per-order deposit addresses (Sui has no account reserve), payouts and
// sweeps built and signed locally with the official SDK, network access through
// the SDK's gRPC client (Sui retired JSON-RPC).
//
// Re-sending safety: a Sui transaction consumes specific versions of its gas
// coins. If those coins have moved on to newer versions, the old transaction can
// never execute, so only then is a new one signed.
import { Transaction } from '@mysten/sui/transactions';
import { SuiGrpcClient } from '@mysten/sui/grpc';
import { isValidSuiAddress } from '@mysten/sui/utils';
import type { Ed25519Keypair } from '@mysten/sui/keypairs/ed25519';
import type { Asset } from '../assets.js';
import type { OrderRow } from '../db.js';
import type { Keyring } from './hd.js';
import type { ChainAdapter, DepositState, PayoutState, SignedPayout, SweepResult } from './types.js';

interface CoinRef {
  objectId: string;
  version: string;
  digest: string;
  balance: string;
}
type TxResult = { $kind: 'Transaction' | 'FailedTransaction'; Transaction?: { status: { success: boolean }; checkpoint: string | null }; FailedTransaction?: unknown };

/** The subset of the SDK's core client this adapter uses (mocked in tests). */
export interface SuiCore {
  getBalance(o: { owner: string }): Promise<{ balance: { balance: string } }>;
  listCoins(o: { owner: string; limit?: number; cursor?: string | null }): Promise<{ objects: CoinRef[]; hasNextPage: boolean; cursor: string | null }>;
  getReferenceGasPrice(): Promise<{ referenceGasPrice: string }>;
  executeTransaction(o: { transaction: Uint8Array; signatures: string[] }): Promise<TxResult>;
  getTransaction(o: { digest: string }): Promise<TxResult>;
  getObjects(o: { objectIds: string[] }): Promise<{ objects: ({ objectId: string; version: string } | Error)[] }>;
}

const PAYOUT_GAS_BUDGET = 5_000_000n; // 0.005 SUI cap; only what is used is charged
const SWEEP_GAS_BUDGET = 3_000_000n;
const HOT_GAS_RESERVE = 50_000_000n; // keep 0.05 SUI for fees

interface Payload {
  bytes: string; // base64
  signature: string;
  gas: { objectId: string; version: string }[];
}

export class SuiAdapter implements ChainAdapter {
  readonly chain = 'sui' as const;
  private core: SuiCore;
  private hot: Ed25519Keypair;

  constructor(url: string, private keys: Keyring, core?: SuiCore) {
    this.core = core ?? (new SuiGrpcClient({ baseUrl: url, network: url.includes('testnet') ? 'testnet' : 'mainnet' }).core as unknown as SuiCore);
    this.hot = keys.suiHot();
  }

  depositAddress(index: number) {
    return this.keys.suiDeposit(index).toSuiAddress();
  }
  hotAddress() {
    return this.hot.toSuiAddress();
  }
  /** Full 64-hex-digit addresses only, so a mistyped short address can't slip through. */
  isValidRecipient(address: string) {
    return isValidSuiRecipient(address);
  }
  async isFresh(address: string) {
    return BigInt((await this.core.getBalance({ owner: address })).balance.balance) === 0n;
  }

  /** Sui finalizes in about a second, so a visible balance is a final balance. */
  async checkDeposit(_asset: Asset, address: string): Promise<DepositState> {
    const b = BigInt((await this.core.getBalance({ owner: address })).balance.balance);
    return { seen: b, confirmed: b };
  }

  private async coins(owner: string): Promise<CoinRef[]> {
    const out: CoinRef[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const r = await this.core.listCoins({ owner, limit: 50, cursor });
      out.push(...r.objects);
      if (!r.hasNextPage) break;
      cursor = r.cursor;
    }
    return out.sort((a, b) => (BigInt(b.balance) > BigInt(a.balance) ? 1 : -1));
  }

  async hotBalance(): Promise<bigint> {
    const total = (await this.coins(this.hotAddress())).reduce((s, c) => s + BigInt(c.balance), 0n);
    return total > HOT_GAS_RESERVE ? total - HOT_GAS_RESERVE : 0n;
  }

  async estimatePayoutFee() {
    return PAYOUT_GAS_BUDGET;
  }

  private async finish(tx: Transaction, signer: Ed25519Keypair, gas: CoinRef[], budget: bigint): Promise<SignedPayout> {
    const { referenceGasPrice } = await this.core.getReferenceGasPrice();
    tx.setSender(signer.toSuiAddress());
    tx.setGasPayment(gas.map((c) => ({ objectId: c.objectId, version: c.version, digest: c.digest })));
    tx.setGasPrice(BigInt(referenceGasPrice));
    tx.setGasBudget(budget);
    const bytes = await tx.build(); // fully specified: no network lookups needed
    const { signature } = await signer.signTransaction(bytes);
    const payload: Payload = { bytes: Buffer.from(bytes).toString('base64'), signature, gas: gas.map((c) => ({ objectId: c.objectId, version: c.version })) };
    return { txid: await tx.getDigest(), raw: JSON.stringify(payload) };
  }

  async signPayout(_asset: Asset, to: string, amount: bigint): Promise<SignedPayout> {
    const chosen: CoinRef[] = [];
    let total = 0n;
    for (const c of await this.coins(this.hotAddress())) {
      if (total >= amount + PAYOUT_GAS_BUDGET || chosen.length >= 250) break;
      chosen.push(c);
      total += BigInt(c.balance);
    }
    if (total < amount + PAYOUT_GAS_BUDGET) throw new Error('Not enough SUI in the hot wallet');
    const tx = new Transaction();
    const [coin] = tx.splitCoins(tx.gas, [amount]);
    tx.transferObjects([coin], to);
    return this.finish(tx, this.hot, chosen, PAYOUT_GAS_BUDGET);
  }

  async broadcast(signed: SignedPayout) {
    const p = JSON.parse(signed.raw) as Payload;
    // A transaction that executes but fails still counts as sent; payoutState reports the failure.
    await this.core.executeTransaction({ transaction: Buffer.from(p.bytes, 'base64'), signatures: [p.signature] });
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    try {
      const r = await this.core.getTransaction({ digest: signed.txid });
      if (r.$kind === 'FailedTransaction' || r.Transaction?.status.success === false) return 'failed';
      return r.Transaction?.checkpoint ? 'confirmed' : 'pending';
    } catch {
      // Unknown to the network. If any gas coin has moved past the version this transaction
      // was built on, it can never execute: safe to sign a new one. Otherwise re-send it.
      const p = JSON.parse(signed.raw) as Payload;
      const { objects } = await this.core.getObjects({ objectIds: p.gas.map((g) => g.objectId) });
      const moved = objects.some((o, i) => o instanceof Error || !('version' in o) || o.version !== p.gas[i].version);
      return moved ? 'expired' : 'not_found';
    }
  }

  /** Send everything at the deposit address to the hot wallet (it pays its own small fee). */
  async sweep(order: OrderRow): Promise<SweepResult> {
    const dep = this.keys.suiDeposit(order.deposit_index);
    const coins = (await this.coins(dep.toSuiAddress())).slice(0, 250);
    const total = coins.reduce((s, c) => s + BigInt(c.balance), 0n);
    if (total < SWEEP_GAS_BUDGET * 3n) return { status: 'not_needed', note: 'too little left to sweep' };
    const tx = new Transaction();
    tx.transferObjects([tx.gas], this.hotAddress()); // the whole gas coin, minus the fee
    const signed = await this.finish(tx, dep, coins, SWEEP_GAS_BUDGET);
    await this.broadcast(signed);
    return { status: 'done', txid: signed.txid };
  }
}

export function isValidSuiRecipient(address: string) {
  return /^0x[0-9a-fA-F]{64}$/.test(address) && isValidSuiAddress(address);
}
