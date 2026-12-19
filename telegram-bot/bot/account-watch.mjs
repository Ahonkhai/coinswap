// [FBP] fbp-backend · XRP and Cardano deposit totals from keyless public APIs, under the vote rule of
// bot/sources.mjs. Neither chain needs a block depth here: XRP reports validated ledgers only, which are final, and
// Cardano is read from two independent indexers that must agree.
import { createSources, sum, tally } from './sources.mjs';

const digits = (s) => {
  if (typeof s !== 'string' || !/^\d{1,20}$/.test(s)) throw new Error('amount shape');
  return BigInt(s);
};

// Validated payments into the account: exact incoming totals, unaffected by money later moved out. An address
// nobody paid yet does not exist on the ledger. Servers answer in either API shape (`tx` or `tx_json` + `hash`).
const xrpl = (name, url) => ({
  name,
  url,
  async read(address, request) {
    const params = [{ account: address, ledger_index_min: -1, ledger_index_max: -1, limit: 200 }];
    const result = (await request(url, { method: 'account_tx', params }))?.result;
    if (result?.error === 'actNotFound') return { pending: 0n, confirmed: 0n, txs: [] };
    if (result?.status !== 'success' || !Array.isArray(result.transactions)) throw new Error('account_tx shape');
    const rows = [];
    for (const row of result.transactions) {
      const tx = row?.tx ?? row?.tx_json;
      const drops = row?.meta?.delivered_amount; // An object here is an issued token, not XRP.
      if (
        row?.validated !== true ||
        tx?.TransactionType !== 'Payment' ||
        tx.Destination !== address ||
        row.meta.TransactionResult !== 'tesSUCCESS' ||
        typeof drops !== 'string'
      )
        continue;
      const id = tx.hash ?? row.hash;
      if (typeof id !== 'string' || !/^[0-9A-F]{64}$/.test(id)) throw new Error('hash shape');
      rows.push({ id, from: typeof tx.Account === 'string' ? tx.Account : '', units: digits(drops) });
    }
    const total = sum(rows);
    return { pending: total, confirmed: total, txs: rows.map((r) => ({ ...r, units: String(r.units) })) };
  },
});

// A Cardano balance only proves "at least this much arrived". An address nobody paid yet is unknown to both.
const koios = {
  name: 'Koios',
  async read(address, request) {
    const rows = await request('https://api.koios.rest/api/v1/address_info', { _addresses: [address] });
    if (!Array.isArray(rows)) throw new Error('address_info shape');
    const units = rows.length ? digits(rows[0]?.address === address ? rows[0].balance : null) : 0n;
    return { pending: units, confirmed: units, txs: [] };
  },
};
const adastat = {
  name: 'AdaStat',
  async read(address, request) {
    let body;
    try {
      body = await request(`https://api.adastat.net/rest/v1/addresses/${address}.json`);
    } catch (error) {
      if (error?.message !== 'HTTP 404') throw error;
      return { pending: 0n, confirmed: 0n, txs: [] };
    }
    const units = digits(body?.data?.address === address ? body.data.balance : null);
    return { pending: units, confirmed: units, txs: [] };
  },
};

// Probed keyless on 2026-12-01.
export const chains = {
  XRP: {
    name: 'xrp',
    providers: [
      xrpl('XRPL Cluster', 'https://xrplcluster.com/'),
      xrpl('Ripple s1', 'https://s1.ripple.com:51234/'),
      xrpl('Ripple s2', 'https://s2.ripple.com:51234/'),
      xrpl('xrpl.ws', 'https://xrpl.ws/'),
    ],
  },
  ADA: { name: 'cardano', providers: [koios, adastat] },
};

export function createAccountWatch(
  id,
  { fetcher = fetch, now = Date.now, list = chains[id].providers, timeout = 8_000 } = {},
) {
  const { attempt, request } = createSources({ chain: chains[id].name, fetcher, now, timeout });
  async function ask(p, order, signal) {
    const answer = await attempt(p.name, signal, () =>
      p.read(order.address, (url, body) => request(url, body, signal)),
    );
    return answer && { name: p.name, ...answer };
  }
  async function check(order, _options, signal) {
    return tally((await Promise.all(list.map((p) => ask(p, order, signal)))).filter(Boolean));
  }
  return { check, retain() {} };
}
