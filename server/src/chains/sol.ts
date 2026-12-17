import {
  ComputeBudgetProgram,
  Connection,
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
  type Commitment,
} from '@solana/web3.js';
import {
  createAssociatedTokenAccountIdempotentInstruction,
  createCloseAccountInstruction,
  createTransferCheckedInstruction,
  getAssociatedTokenAddressSync,
} from '@solana/spl-token';
import bs58 from 'bs58';
import type { Asset } from '../assets.js';
import type { OrderRow } from '../db.js';
import type { Keyring } from './hd.js';
import type { ChainAdapter, DepositState, PayoutState, SignedPayout, SweepResult } from './types.js';

const BASE_FEE = 5_000n; // lamports per signature
const PRIORITY_MICROLAMPORTS = 20_000; // small priority fee for reliable landing
const ATA_RENT = 2_039_280n; // lamports to open a token account for the recipient

/** Payload stored for rebroadcast: the signed transaction and when its blockhash expires. */
interface SolPayload {
  tx: string; // base64
  lastValidBlockHeight: number;
}

export class SolAdapter implements ChainAdapter {
  readonly chain = 'solana' as const;
  readonly conn: Connection;
  private hot: Keypair;

  constructor(rpcUrl: string, private keys: Keyring, conn?: Connection) {
    this.conn = conn ?? new Connection(rpcUrl, 'confirmed');
    this.hot = keys.solHot();
  }

  depositAddress(index: number) {
    return this.keys.solDeposit(index).publicKey.toBase58();
  }
  hotAddress() {
    return this.hot.publicKey.toBase58();
  }
  async isFresh(address: string) {
    const sigs = await this.conn.getSignaturesForAddress(new PublicKey(address), { limit: 1 }, 'confirmed');
    return sigs.length === 0;
  }

  /**
   * A normal wallet address only. Token accounts and program addresses are
   * rejected: paying tokens to them can lose the funds.
   */
  isValidRecipient(address: string) {
    return isValidSolRecipient(address);
  }

  private async balance(asset: Asset, owner: PublicKey, commitment: Commitment): Promise<bigint> {
    if (!asset.token) return BigInt(await this.conn.getBalance(owner, commitment));
    const res = await this.conn.getParsedTokenAccountsByOwner(owner, { mint: new PublicKey(asset.token) }, commitment);
    return res.value.reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount as string), 0n);
  }

  async checkDeposit(asset: Asset, address: string): Promise<DepositState> {
    const owner = new PublicKey(address);
    const [seen, confirmed] = await Promise.all([this.balance(asset, owner, 'confirmed'), this.balance(asset, owner, 'finalized')]);
    return { seen, confirmed };
  }

  async hotBalance(asset: Asset) {
    const bal = await this.balance(asset, this.hot.publicKey, 'confirmed');
    // Keep the hot wallet's own account rent-exempt: never treat the last 0.001 SOL as spendable.
    return asset.token ? bal : bal > 1_000_000n ? bal - 1_000_000n : 0n;
  }

  private priorityFee() {
    return BigInt(Math.ceil((PRIORITY_MICROLAMPORTS * 200_000) / 1_000_000));
  }

  async estimatePayoutFee(asset: Asset, to: string): Promise<bigint> {
    let fee = BASE_FEE + this.priorityFee();
    if (asset.token) {
      const ata = getAssociatedTokenAddressSync(new PublicKey(asset.token), new PublicKey(to));
      if (!(await this.conn.getAccountInfo(ata))) fee += ATA_RENT;
    }
    return fee;
  }

  private async finish(tx: Transaction, signers: Keypair[]): Promise<SignedPayout> {
    const { blockhash, lastValidBlockHeight } = await this.conn.getLatestBlockhash('finalized');
    tx.recentBlockhash = blockhash;
    tx.feePayer = this.hot.publicKey;
    tx.sign(...signers);
    const payload: SolPayload = { tx: tx.serialize().toString('base64'), lastValidBlockHeight };
    return { txid: bs58.encode(tx.signature!), raw: JSON.stringify(payload) };
  }

  async signPayout(asset: Asset, to: string, amount: bigint): Promise<SignedPayout> {
    const dest = new PublicKey(to);
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }));
    if (!asset.token) {
      tx.add(SystemProgram.transfer({ fromPubkey: this.hot.publicKey, toPubkey: dest, lamports: amount }));
    } else {
      const mint = new PublicKey(asset.token);
      const fromAta = getAssociatedTokenAddressSync(mint, this.hot.publicKey);
      const toAta = getAssociatedTokenAddressSync(mint, dest);
      tx.add(createAssociatedTokenAccountIdempotentInstruction(this.hot.publicKey, toAta, dest, mint));
      tx.add(createTransferCheckedInstruction(fromAta, mint, toAta, this.hot.publicKey, amount, asset.decimals));
    }
    return this.finish(tx, [this.hot]);
  }

  async broadcast(signed: SignedPayout) {
    const p = JSON.parse(signed.raw) as SolPayload;
    try {
      await this.conn.sendRawTransaction(Buffer.from(p.tx, 'base64'), { skipPreflight: false, maxRetries: 5 });
    } catch (e) {
      if (/already been processed/i.test(String((e as Error).message))) return;
      throw e;
    }
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    const { value } = await this.conn.getSignatureStatus(signed.txid, { searchTransactionHistory: true });
    if (value) {
      if (value.err) return 'failed';
      return value.confirmationStatus === 'confirmed' || value.confirmationStatus === 'finalized' ? 'confirmed' : 'pending';
    }
    // Never landed: once its blockhash has expired it can never land, so it is safe to sign a new one.
    const p = JSON.parse(signed.raw) as SolPayload;
    const height = await this.conn.getBlockHeight('finalized');
    return height > p.lastValidBlockHeight ? 'expired' : 'not_found';
  }

  /** Move the deposit to the hot wallet; the hot wallet pays the fee, so no gas top-up is needed. */
  async sweep(order: OrderRow, asset: Asset): Promise<SweepResult> {
    const dep = this.keys.solDeposit(order.deposit_index);
    const tx = new Transaction().add(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: PRIORITY_MICROLAMPORTS }));
    if (!asset.token) {
      const bal = BigInt(await this.conn.getBalance(dep.publicKey, 'finalized'));
      if (bal === 0n) return { status: 'not_needed', note: 'nothing left to sweep' };
      tx.add(SystemProgram.transfer({ fromPubkey: dep.publicKey, toPubkey: this.hot.publicKey, lamports: bal }));
    } else {
      const mint = new PublicKey(asset.token);
      const res = await this.conn.getParsedTokenAccountsByOwner(dep.publicKey, { mint }, 'finalized');
      const accounts = res.value.filter((a) => BigInt(a.account.data.parsed.info.tokenAmount.amount as string) > 0n);
      if (!accounts.length) return { status: 'not_needed', note: 'no tokens left' };
      const hotAta = getAssociatedTokenAddressSync(mint, this.hot.publicKey);
      tx.add(createAssociatedTokenAccountIdempotentInstruction(this.hot.publicKey, hotAta, this.hot.publicKey, mint));
      for (const a of accounts) {
        const amt = BigInt(a.account.data.parsed.info.tokenAmount.amount as string);
        tx.add(createTransferCheckedInstruction(a.pubkey, mint, hotAta, dep.publicKey, amt, asset.decimals));
        // Close the emptied account; its rent deposit goes to the hot wallet.
        tx.add(createCloseAccountInstruction(a.pubkey, this.hot.publicKey, dep.publicKey));
      }
    }
    const signed = await this.finish(tx, [this.hot, dep]);
    await this.broadcast(signed);
    return { status: 'done', txid: signed.txid };
  }
}

/** A wallet address (on the ed25519 curve), not a program-derived address. */
export function isValidSolRecipient(address: string) {
  try {
    const pk = new PublicKey(address);
    return pk.toBase58() === address && PublicKey.isOnCurve(pk.toBytes());
  } catch {
    return false;
  }
}
