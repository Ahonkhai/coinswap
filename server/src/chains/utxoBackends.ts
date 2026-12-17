// Blockchain data services for Bitcoin-family coins. Both answer the same
// questions; the adapter does not care which one it talks to.

type Fetch = typeof fetch;

export interface Utxo {
  txid: string;
  vout: number;
  value: bigint;
  /** Number of confirmations (0 = still in the mempool). */
  confirmations: number;
}

export interface UtxoBackend {
  utxos(address: string): Promise<Utxo[]>;
  /** True if the address has never received or sent anything. */
  isUnused(address: string): Promise<boolean>;
  /** Raw hex of a transaction (legacy inputs need it for signing). */
  txHex(txid: string): Promise<string>;
  /** Suggested fee rate in base units per (virtual) byte, or null if unknown. */
  feeRate(): Promise<number | null>;
  broadcast(hex: string): Promise<string>;
  /** null = unknown to the network. */
  txConfirmations(txid: string): Promise<number | null>;
}

/** Esplora API (mempool.space, blockstream.info, litecoinspace.org, or self-hosted). */
export class EsploraBackend implements UtxoBackend {
  constructor(private base: string, private fetchFn: Fetch = fetch) {}

  private async get(path: string, as: 'json' | 'text' = 'json') {
    const res = await this.fetchFn(`${this.base}${path}`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) throw Object.assign(new Error(`Esplora ${path}: ${res.status}`), { status: res.status });
    return as === 'json' ? res.json() : res.text();
  }

  private async tip(): Promise<number> {
    return Number(await this.get('/blocks/tip/height', 'text'));
  }

  async utxos(address: string): Promise<Utxo[]> {
    const [list, tip] = await Promise.all([this.get(`/address/${address}/utxo`) as Promise<{ txid: string; vout: number; value: number; status: { confirmed: boolean; block_height?: number } }[]>, this.tip()]);
    return list.map((u) => ({
      txid: u.txid,
      vout: u.vout,
      value: BigInt(u.value),
      confirmations: u.status.confirmed && u.status.block_height ? tip - u.status.block_height + 1 : 0,
    }));
  }

  async isUnused(address: string) {
    const s = (await this.get(`/address/${address}`)) as { chain_stats: { tx_count: number }; mempool_stats: { tx_count: number } };
    return s.chain_stats.tx_count === 0 && s.mempool_stats.tx_count === 0;
  }

  async txHex(txid: string) {
    return (await this.get(`/tx/${txid}/hex`, 'text')) as string;
  }

  async feeRate() {
    try {
      const est = (await this.get('/fee-estimates')) as Record<string, number>;
      return est['2'] ?? est['3'] ?? est['6'] ?? null;
    } catch {
      return null;
    }
  }

  async broadcast(hex: string) {
    const res = await this.fetchFn(`${this.base}/tx`, { method: 'POST', body: hex, signal: AbortSignal.timeout(10000) });
    const text = await res.text();
    if (!res.ok) throw new Error(`Broadcast failed: ${text}`);
    return text.trim();
  }

  async txConfirmations(txid: string) {
    try {
      const s = (await this.get(`/tx/${txid}/status`)) as { confirmed: boolean; block_height?: number };
      if (!s.confirmed || !s.block_height) return 0;
      return (await this.tip()) - s.block_height + 1;
    } catch (e) {
      if ((e as { status?: number }).status === 404) return null;
      throw e;
    }
  }
}

/**
 * Blockbook API v2 (Trezor's indexer). Run your own, or use a provider such
 * as NOWNodes or GetBlock; an API key header can be passed for providers.
 */
export class BlockbookBackend implements UtxoBackend {
  constructor(private base: string, private apiKey = '', private fetchFn: Fetch = fetch) {}

  private async get(path: string) {
    const res = await this.fetchFn(`${this.base}${path}`, {
      headers: this.apiKey ? { 'api-key': this.apiKey } : {},
      signal: AbortSignal.timeout(10000),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`Blockbook ${path}: ${res.status} ${(body as { error?: string }).error ?? ''}`), { status: res.status, body });
    return body;
  }

  async utxos(address: string): Promise<Utxo[]> {
    const list = (await this.get(`/api/v2/utxo/${address}?confirmed=false`)) as { txid: string; vout: number; value: string; confirmations: number }[];
    return list.map((u) => ({ txid: u.txid, vout: u.vout, value: BigInt(u.value), confirmations: u.confirmations ?? 0 }));
  }

  async isUnused(address: string) {
    const a = (await this.get(`/api/v2/address/${address}?details=basic`)) as { txs: number; unconfirmedTxs: number };
    return a.txs === 0 && a.unconfirmedTxs === 0;
  }

  async txHex(txid: string) {
    return ((await this.get(`/api/v2/tx/${txid}`)) as { hex: string }).hex;
  }

  async feeRate() {
    try {
      // Returned in whole coins per kB; convert to base units per byte.
      const r = (await this.get('/api/v2/estimatefee/2')) as { result: string };
      const perKb = Number(r.result);
      return perKb > 0 ? (perKb * 1e8) / 1000 : null;
    } catch {
      return null;
    }
  }

  async broadcast(hex: string) {
    const r = (await this.get(`/api/v2/sendtx/${hex}`)) as { result: string };
    return r.result;
  }

  async txConfirmations(txid: string) {
    try {
      const t = (await this.get(`/api/v2/tx/${txid}`)) as { confirmations: number };
      return t.confirmations ?? 0;
    } catch (e) {
      if ((e as { status?: number }).status === 400 || (e as { status?: number }).status === 404) return null;
      throw e;
    }
  }
}
