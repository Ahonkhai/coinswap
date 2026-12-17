// Cardano (ADA).
//
// Keys follow CIP-1852 (Icarus derivation from the BIP-39 entropy), the same
// scheme Eternl, Yoroi, Lace and Daedalus use, so the server's seed phrase
// opens the hot wallet there for manual checks and recovery:
//
//   hot wallet     m/1852'/1815'/0'/0/0   stake key m/1852'/1815'/0'/2/0   (the wallet's first address)
//   deposit #i     m/1852'/1815'/1'/0/i   stake key m/1852'/1815'/1'/2/0   (the wallet's second account)
//
// Like Bitcoin, Cardano is UTXO-based: payouts spend the hot wallet's coins
// AND confirmed deposits directly, so deposits never need their own sweep.
// Only plain-ADA outputs are spent automatically. An output that also carries
// tokens (spam NFTs, for example) stays where it is; move it with a wallet.
// Every payout has a TTL (a slot after which it can never be included); one
// that did not land is only re-signed once the chain is safely past it.
import * as C from '@emurgo/cardano-serialization-lib-nodejs';
import type { Asset } from '../assets.js';
import type { Db, OrderRow } from '../db.js';
import type { NetworkMode } from '../config.js';
import type { ChainAdapter, DepositState, PayoutState, SignedPayout, SweepResult } from './types.js';

const TTL_SLOTS = 3600; // a payout must land within about an hour (1 slot = 1 second)
const EXPIRY_MARGIN_SLOTS = 1200; // then wait ~20 more minutes before re-signing (rollback safety)
const MAX_INPUTS = 60;
const MAX_FEE = 2_000_000n; // 2 ADA: a sanity cap; real payouts cost about 0.17-0.2 ADA
const FEE_ESTIMATE_BYTES = 800n; // ~6 inputs and 2 outputs, signatures included
const BURN_TOLERANCE = 50_000n; // leftover we may add to the fee instead of making a change output

/** One unspent output, as reported by the chain API (on-chain only, never mempool). */
export interface CardanoUtxo {
  txHash: string;
  index: number;
  lovelace: bigint;
  /** True if the output also holds native tokens. Such outputs are never spent automatically. */
  tokens: boolean;
}

export interface CardanoParams {
  minFeeA: bigint;
  minFeeB: bigint;
  maxTxSize: number;
  maxValSize: number;
  coinsPerUtxoByte: bigint;
  keyDeposit: bigint;
  poolDeposit: bigint;
}

/** The subset of the Blockfrost API this adapter uses (mocked in tests). */
export interface CardanoApi {
  tip(): Promise<{ height: number; slot: number }>;
  utxos(address: string): Promise<CardanoUtxo[]>;
  /** True if the address has never appeared on chain. */
  isUnused(address: string): Promise<boolean>;
  params(): Promise<CardanoParams>;
  submit(cbor: Uint8Array): Promise<void>;
  /** Block height of a transaction, or null if it is not on chain. */
  txHeight(hash: string): Promise<number | null>;
  inMempool(hash: string): Promise<boolean>;
}

/** Production implementation over Blockfrost (hosted, or your own blockfrost-backend-ryo). */
export function blockfrostApi(baseUrl: string, projectId: string, fetchFn: typeof fetch = fetch): CardanoApi {
  const base = baseUrl.replace(/\/+$/, '');
  const call = async (path: string, init?: RequestInit): Promise<unknown> => {
    const r = await fetchFn(`${base}${path}`, {
      ...init,
      headers: { project_id: projectId, ...(init?.headers as Record<string, string>) },
      signal: AbortSignal.timeout(20_000),
    });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`Blockfrost ${path.split('?')[0]}: HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
    return r.json();
  };
  const enc = encodeURIComponent;
  return {
    async tip() {
      const b = (await call('/blocks/latest')) as { height: number; slot: number };
      return { height: b.height, slot: b.slot };
    },
    async utxos(address) {
      const out: CardanoUtxo[] = [];
      for (let page = 1; page <= 100; page++) {
        const rows = (await call(`/addresses/${enc(address)}/utxos?count=100&page=${page}`)) as
          | { tx_hash: string; output_index: number; amount: { unit: string; quantity: string }[] }[]
          | null;
        if (!rows) break;
        for (const u of rows) {
          const ada = u.amount.find((x) => x.unit === 'lovelace');
          out.push({ txHash: u.tx_hash, index: u.output_index, lovelace: BigInt(ada?.quantity ?? '0'), tokens: u.amount.some((x) => x.unit !== 'lovelace') });
        }
        if (rows.length < 100) break;
      }
      return out;
    },
    async isUnused(address) {
      return (await call(`/addresses/${enc(address)}`)) === null;
    },
    async params() {
      const p = (await call('/epochs/latest/parameters')) as Record<string, string | number>;
      return {
        minFeeA: BigInt(p.min_fee_a),
        minFeeB: BigInt(p.min_fee_b),
        maxTxSize: Number(p.max_tx_size),
        maxValSize: Number(p.max_val_size),
        coinsPerUtxoByte: BigInt(p.coins_per_utxo_size),
        keyDeposit: BigInt(p.key_deposit),
        poolDeposit: BigInt(p.pool_deposit),
      };
    },
    async submit(cbor) {
      await call('/tx/submit', { method: 'POST', headers: { 'content-type': 'application/cbor' }, body: Buffer.from(cbor) });
    },
    async txHeight(hash) {
      const t = (await call(`/txs/${enc(hash)}`)) as { block_height: number } | null;
      return t ? t.block_height : null;
    },
    async inMempool(hash) {
      return (await call(`/mempool/${enc(hash)}`)) !== null;
    },
  };
}

const bn = (x: bigint | number) => C.BigNum.from_str(x.toString());
const big = (x: C.BigNum) => BigInt(x.to_str());
const harden = (n: number) => 0x80000000 + n;

interface Key {
  address: string;
  prv: C.PrivateKey;
  keyHash: string; // hex of the payment key hash
}

interface Spendable extends CardanoUtxo {
  key: Key;
}

interface Payload {
  cbor: string; // signed transaction, hex
  ttl: number; // last slot it can be included in
}

export class CardanoAdapter implements ChainAdapter {
  readonly chain = 'cardano' as const;
  private root: C.Bip32PrivateKey;
  private networkId: number;
  private keys = new Map<string, Key>();
  private heights = new Map<string, number>();
  private cachedParams: { at: number; p: CardanoParams } | undefined;
  private cachedTip: { at: number; tip: { height: number; slot: number } } | undefined;

  constructor(
    entropy: Uint8Array,
    private mode: NetworkMode,
    private api: CardanoApi,
    private confirmations: number,
    private db: Db,
  ) {
    this.root = C.Bip32PrivateKey.from_bip39_entropy(entropy, new Uint8Array());
    this.networkId = mode === 'mainnet' ? 1 : 0;
  }

  /** Payment key m/1852'/1815'/<account>'/0/<index> with the account's stake key m/…/<account>'/2/0. */
  private key(account: number, index: number): Key {
    const id = `${account}/${index}`;
    const hit = this.keys.get(id);
    if (hit) return hit;
    const acct = this.root.derive(harden(1852)).derive(harden(1815)).derive(harden(account));
    const pay = acct.derive(0).derive(index);
    const stake = acct.derive(2).derive(0);
    const payHash = pay.to_public().to_raw_key().hash();
    const address = C.BaseAddress.new(this.networkId, C.Credential.from_keyhash(payHash), C.Credential.from_keyhash(stake.to_public().to_raw_key().hash()))
      .to_address()
      .to_bech32();
    const k = { address, prv: pay.to_raw_key(), keyHash: payHash.to_hex() };
    if (this.keys.size > 5000) this.keys.clear();
    this.keys.set(id, k);
    return k;
  }
  private hot() {
    return this.key(0, 0);
  }

  depositAddress(index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= 2 ** 31) throw new Error('Bad derivation index');
    return this.key(1, index).address;
  }
  hotAddress() {
    return this.hot().address;
  }

  /** Shelley payment addresses (addr1… / addr_test1…) with a key credential. Script and stake addresses are refused. */
  isValidRecipient(address: string) {
    return isValidCardanoRecipient(address, this.mode, this.hotAddress());
  }

  isFresh(address: string) {
    return this.api.isUnused(address);
  }

  private async tip() {
    if (this.cachedTip && Date.now() - this.cachedTip.at < 5_000) return this.cachedTip.tip;
    const tip = await this.api.tip();
    this.cachedTip = { at: Date.now(), tip };
    return tip;
  }

  private async params() {
    if (this.cachedParams && Date.now() - this.cachedParams.at < 10 * 60_000) return this.cachedParams.p;
    const p = await this.api.params();
    this.cachedParams = { at: Date.now(), p };
    return p;
  }

  private async height(txHash: string) {
    const hit = this.heights.get(txHash);
    if (hit !== undefined) return hit;
    const h = await this.api.txHeight(txHash);
    if (h !== null) {
      if (this.heights.size > 20_000) this.heights.clear();
      this.heights.set(txHash, h);
    }
    return h;
  }

  async checkDeposit(_asset: Asset, address: string): Promise<DepositState> {
    const [utxos, tip] = await Promise.all([this.api.utxos(address), this.tip()]);
    let seen = 0n;
    let confirmed = 0n;
    for (const u of utxos) {
      seen += u.lovelace;
      const h = await this.height(u.txHash);
      if (h !== null && tip.height - h + 1 >= this.confirmations) confirmed += u.lovelace;
    }
    return { seen, confirmed };
  }

  /** Smallest amount an output to `address` may carry (about 1 ADA). */
  private minAda(address: string, lovelace: bigint, p: CardanoParams) {
    const out = C.TransactionOutput.new(C.Address.from_bech32(address), C.Value.new(bn(lovelace)));
    return big(C.min_ada_for_output(out, C.DataCost.new_coins_per_byte(bn(p.coinsPerUtxoByte))));
  }

  /** Inputs already used by payouts that are signed but not yet on chain. */
  private reservedInputs(): Set<string> {
    const rows = this.db.raw.prepare(`SELECT raw_tx FROM payouts WHERE chain = ? AND status IN ('signed','broadcast') AND raw_tx IS NOT NULL`).all(this.chain) as { raw_tx: string }[];
    const set = new Set<string>();
    for (const r of rows) {
      const inputs = C.FixedTransaction.from_hex((JSON.parse(r.raw_tx) as Payload).cbor).body().inputs();
      for (let i = 0; i < inputs.len(); i++) set.add(`${inputs.get(i).transaction_id().to_hex()}#${inputs.get(i).index()}`);
    }
    return set;
  }

  /** Plain-ADA coins we can spend: the hot address plus confirmed deposits handed over by sweep(). */
  private async spendable(): Promise<Spendable[]> {
    const rows = this.db.raw.prepare('SELECT derivation_index FROM btc_spendable WHERE empty = 0 AND chain = ?').all(this.chain) as { derivation_index: number }[];
    const keys = [this.hot(), ...rows.map((r) => this.key(1, r.derivation_index))];
    const reserved = this.reservedInputs();
    const out: Spendable[] = [];
    for (const key of keys) {
      const plain = (await this.api.utxos(key.address)).filter((u) => !u.tokens);
      if (!plain.length && key.address !== this.hotAddress()) {
        this.db.raw.prepare('UPDATE btc_spendable SET empty = 1 WHERE address = ?').run(key.address);
      }
      for (const u of plain) if (!reserved.has(`${u.txHash}#${u.index}`)) out.push({ ...u, key });
    }
    return out;
  }

  async hotBalance(): Promise<bigint> {
    return (await this.spendable()).reduce((s, u) => s + u.lovelace, 0n);
  }

  async estimatePayoutFee(): Promise<bigint> {
    const p = await this.params();
    return p.minFeeA * FEE_ESTIMATE_BYTES + p.minFeeB;
  }

  async checkPayout(_asset: Asset, to: string, amount: bigint): Promise<string | null> {
    const min = this.minAda(to, amount, await this.params());
    return amount < min ? `Payout is below Cardano's minimum of ${Number(min) / 1e6} ADA per output` : null;
  }

  private builder(p: CardanoParams) {
    const cfg = C.TransactionBuilderConfigBuilder.new()
      .fee_algo(C.LinearFee.new(bn(p.minFeeA), bn(p.minFeeB)))
      .pool_deposit(bn(p.poolDeposit))
      .key_deposit(bn(p.keyDeposit))
      .max_value_size(p.maxValSize)
      .max_tx_size(p.maxTxSize)
      .coins_per_utxo_byte(bn(p.coinsPerUtxoByte))
      .build();
    return C.TransactionBuilder.new(cfg);
  }

  async signPayout(_asset: Asset, to: string, amount: bigint): Promise<SignedPayout> {
    if (!this.isValidRecipient(to)) throw new Error('Invalid Cardano address');
    const [utxos, p, tip] = await Promise.all([this.spendable(), this.params(), this.tip()]);
    const min = this.minAda(to, amount, p);
    if (amount < min) throw new Error(`Payout is below Cardano's minimum of ${Number(min) / 1e6} ADA per output`);
    const sorted = utxos.sort((a, b) => (b.lovelace > a.lovelace ? 1 : b.lovelace < a.lovelace ? -1 : 0)).slice(0, MAX_INPUTS);
    const ttl = tip.slot + TTL_SLOTS;
    const toAddr = C.Address.from_bech32(to);
    const changeAddr = C.Address.from_bech32(this.hotAddress());
    let total = 0n;
    let lastError = '';
    // Largest coins first; add coins until amount + fee (+ a valid change output) is covered.
    for (let n = 1; n <= sorted.length; n++) {
      total += sorted[n - 1].lovelace;
      if (total < amount) continue;
      const chosen = sorted.slice(0, n);
      const b = this.builder(p);
      for (const u of chosen) {
        b.add_key_input(C.Ed25519KeyHash.from_hex(u.key.keyHash), C.TransactionInput.new(C.TransactionHash.from_hex(u.txHash), u.index), C.Value.new(bn(u.lovelace)));
      }
      b.add_output(C.TransactionOutput.new(toAddr, C.Value.new(bn(amount))));
      b.set_ttl_bignum(bn(ttl));
      let withChange: boolean;
      try {
        withChange = b.add_change_if_needed(changeAddr);
      } catch (e) {
        lastError = String((e as Error)?.message ?? e);
        continue; // not enough for the fee yet
      }
      // The leftover was too small for its own output and went to the fee:
      // if more than a trifle, add another coin instead of giving it away.
      if (!withChange && n < sorted.length && big(b.get_fee_if_set()!) - big(b.min_fee()) > BURN_TOLERANCE) continue;
      return this.sign(b.build(), chosen, to, amount, ttl, p);
    }
    throw new Error(`Not enough confirmed ADA in the hot wallet${lastError ? ` (${lastError.slice(0, 120)})` : ''}`);
  }

  /** Sign with every input's key, then check the result thoroughly before it can be stored. */
  private sign(body: C.TransactionBody, inputs: Spendable[], to: string, amount: bigint, ttl: number, p: CardanoParams): SignedPayout {
    const tx = C.FixedTransaction.new_from_body_bytes(body.to_bytes());
    const signers = [...new Map(inputs.map((u) => [u.key.keyHash, u.key])).values()];
    for (const k of signers) tx.sign_and_add_vkey_signature(k.prv);

    const hash = tx.transaction_hash();
    const wits = tx.witness_set().vkeys();
    if (!wits || wits.len() !== signers.length) throw new Error('Missing signatures');
    const signed = new Set<string>();
    for (let i = 0; i < wits.len(); i++) {
      const pub = wits.get(i).vkey().public_key();
      if (!pub.verify(hash.to_bytes(), wits.get(i).signature())) throw new Error('Bad signature');
      signed.add(pub.hash().to_hex());
    }
    if (signers.some((k) => !signed.has(k.keyHash))) throw new Error('An input is not signed');

    const b = tx.body();
    const fee = big(b.fee());
    const outs = b.outputs();
    let outTotal = 0n;
    for (let i = 0; i < outs.len(); i++) {
      if (outs.get(i).amount().multiasset()) throw new Error('Unexpected tokens in a payout');
      outTotal += big(outs.get(i).amount().coin());
    }
    const inTotal = inputs.reduce((s, u) => s + u.lovelace, 0n);
    if (inTotal !== outTotal + fee) throw new Error('Transaction does not balance');
    const minFee = big(C.min_fee(C.Transaction.from_bytes(tx.to_bytes()), C.LinearFee.new(bn(p.minFeeA), bn(p.minFeeB))));
    if (fee < minFee || fee > MAX_FEE) throw new Error(`Unexpected fee ${fee}`);
    if (outs.get(0).address().to_bech32() !== to || big(outs.get(0).amount().coin()) !== amount) throw new Error('Payout output mismatch');
    for (let i = 1; i < outs.len(); i++) if (outs.get(i).address().to_bech32() !== this.hotAddress()) throw new Error('Change must go to the hot wallet');
    if (b.ttl_bignum()?.to_str() !== String(ttl)) throw new Error('TTL missing');

    const payload: Payload = { cbor: tx.to_hex(), ttl };
    return { txid: hash.to_hex(), raw: JSON.stringify(payload) };
  }

  async broadcast(signed: SignedPayout) {
    const { cbor } = JSON.parse(signed.raw) as Payload;
    try {
      await this.api.submit(Buffer.from(cbor, 'hex'));
    } catch (e) {
      // Already in a block or the mempool: fine.
      if ((await this.api.txHeight(signed.txid)) !== null || (await this.api.inMempool(signed.txid))) return;
      throw e;
    }
  }

  async payoutState(signed: SignedPayout): Promise<PayoutState> {
    if ((await this.api.txHeight(signed.txid)) !== null) return 'confirmed';
    if (await this.api.inMempool(signed.txid)) return 'pending';
    const { ttl } = JSON.parse(signed.raw) as Payload;
    const tip = await this.api.tip();
    // Past its TTL it can never be included. Wait a little longer in case of a rollback, then re-sign.
    if (tip.slot > ttl) return tip.slot > ttl + EXPIRY_MARGIN_SLOTS ? 'expired' : 'pending';
    return 'not_found'; // dropped: send the same transaction again
  }

  /** No sweep: the deposit becomes spendable by future payouts instead. */
  async sweep(order: OrderRow): Promise<SweepResult> {
    this.db.raw
      .prepare('INSERT INTO btc_spendable (address, derivation_index, chain) VALUES (?, ?, ?) ON CONFLICT(address) DO NOTHING')
      .run(order.deposit_address, order.deposit_index, this.chain);
    return { status: 'not_needed', note: 'deposit added to the spendable set' };
  }
}

const paymentKeyHash = (a: C.Address) => {
  const cred = a.payment_cred();
  return cred && cred.kind() === C.CredKind.Key ? cred.to_keyhash()!.to_hex() : null;
};

/** Shelley payment addresses (addr1… / addr_test1…) with a key credential; never our own payment key. */
export function isValidCardanoRecipient(address: string, mode: NetworkMode, hotAddress: string) {
  const prefix = mode === 'mainnet' ? 'addr1' : 'addr_test1';
  if (!address.startsWith(prefix) || address.length > 200) return false;
  try {
    const a = C.Address.from_bech32(address);
    if (a.is_malformed() || a.network_id() !== (mode === 'mainnet' ? 1 : 0)) return false;
    if (a.kind() !== C.AddressKind.Base && a.kind() !== C.AddressKind.Enterprise) return false;
    // A script address without a datum can lock coins forever: only plain key addresses.
    const keyHash = paymentKeyHash(a);
    return keyHash !== null && keyHash !== paymentKeyHash(C.Address.from_bech32(hotAddress));
  } catch {
    return false;
  }
}
