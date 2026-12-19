// [FBP] fbp-backend · Runtime AML lists and process-owned refresh.
import { randomUUID } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { mkdir, rename, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const RAW = 'https://raw.githubusercontent.com';
const OFAC = `${RAW}/0xB10C/ofac-sanctioned-digital-currency-addresses/lists`;
const FORTA = `${RAW}/forta-network/labelled-datasets/main/labels/1`;
const MAX_BYTES = 5 * 1024 * 1024;

// Fetch at runtime; in particular, do not redistribute the ScamSniffer GPL dataset.
export const SOURCES = Object.freeze(
  [
    ...['ETH', 'USDT', 'USDC', 'ARB', 'BSC', 'SOL'].map((asset) => ({
      name: `ofac-${asset.toLowerCase()}`,
      url: `${OFAC}/sanctioned_addresses_${asset}.txt`,
      format: 'lines',
      family: asset === 'SOL' ? 'solana' : 'evm',
      kind: 'sanctions',
      required: true,
    })),
    {
      name: 'scamsniffer',
      url: `${RAW}/scamsniffer/scam-database/main/blacklist/address.json`,
      format: 'json',
      family: 'evm',
      kind: 'scam',
      required: false,
    },
    {
      name: 'mew-darklist',
      url: `${RAW}/MyEtherWallet/ethereum-lists/master/src/addresses/addresses-darklist.json`,
      format: 'json',
      family: 'evm',
      kind: 'scam',
      required: false,
    },
    {
      name: 'forta-phishing',
      url: `${FORTA}/phishing_scams.csv`,
      format: 'csv',
      columns: ['address'],
      family: 'evm',
      kind: 'scam',
      required: false,
    },
    {
      name: 'forta-exploit',
      url: `${FORTA}/malicious_smart_contracts.csv`,
      format: 'csv',
      columns: ['contract_address', 'contract_creator'],
      family: 'evm',
      kind: 'exploit',
      required: false,
    },
  ].map(Object.freeze),
);

function normalize(family, address) {
  if (typeof address !== 'string') return null;
  if (family === 'evm' && /^0x[0-9a-fA-F]{40}$/.test(address)) return address.toLowerCase();
  if (family === 'solana' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)) return address;
  return null;
}

// A quoted field can contain commas, CRLF and doubled quotes. Only a delimiter may follow it.
function* csvRows(text) {
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n|[\r\n]|$)/y;
  let row = [];
  while (field.lastIndex < text.length) {
    const start = field.lastIndex;
    const match = field.exec(text);
    if (!match) {
      yield null;
      const newline = text.indexOf('\n', start);
      if (newline < 0) return;
      field.lastIndex = newline + 1;
      row = [];
      continue;
    }
    row.push(match[1] === undefined ? match[2] : match[1].replaceAll('""', '"'));
    if (match[3] !== ',') {
      if (row.length !== 1 || row[0].trim()) yield row;
      row = [];
    }
  }
  // Last field is empty and there is no terminating newline.
  if (row.length) yield [...row, ''];
}

function parse(source, text, format = source.format) {
  const addresses = new Set();
  let skipped = 0;
  function addRow(values) {
    let valid = false;
    for (const value of values) {
      const address = normalize(source.family, typeof value === 'string' ? value.trim() : value);
      if (address !== null) {
        addresses.add(address);
        valid = true;
      }
    }
    if (!valid) skipped++;
  }
  text = text.replace(/^\uFEFF/, '');
  if (format === 'lines') {
    for (const line of text.split(/\r?\n/)) if (line.trim()) addRow([line]);
  } else if (format === 'json') {
    const data = JSON.parse(text);
    if (!Array.isArray(data)) throw new Error('expected JSON array');
    for (const item of data) addRow([typeof item === 'string' ? item : item?.address]);
  } else {
    const rows = csvRows(text);
    const header = rows.next().value?.map((field) => field.trim().toLowerCase());
    if (!header) throw new Error('missing CSV header');
    const indices = source.columns.map((column) => header.indexOf(column));
    if (indices.includes(-1)) throw new Error('missing CSV address column');
    for (const row of rows) {
      if (row?.length === header.length) addRow(indices.map((i) => row[i]));
      else skipped++;
    }
  }
  if (skipped) console.warn(JSON.stringify({ event: 'aml_list_rows_skipped', name: source.name, skipped }));
  return addresses;
}

function cachePath(dir, source) {
  return join(dir, `${source.name}.txt`);
}

export function loadLists(dir) {
  const index = new Map();
  const refreshedAt = new Map();
  const sources = SOURCES.map((source) => {
    const { name, kind, family } = source;
    const file = cachePath(dir, source);
    let stat;
    try {
      stat = statSync(file);
      if (!stat.isFile() || stat.size > MAX_BYTES + 1) throw new Error('invalid cache file');
      const addresses = parse(source, readFileSync(file, 'utf8'), 'lines');
      const key = `${kind}:${family}`;
      if (!index.has(key)) index.set(key, new Set());
      const union = index.get(key);
      for (const address of addresses) union.add(address);
      const updatedAt = Math.round(stat.mtimeMs);
      if (source.required && addresses.size) refreshedAt.set(name, updatedAt);
      return { name, count: addresses.size, updatedAt, ok: addresses.size > 0 };
    } catch {
      // Missing, unreadable or invalid caches are unavailable, not clean evidence.
      return { name, count: 0, updatedAt: 0, ok: false };
    }
  });
  return {
    has: (kind, family, address) => index.get(`${kind}:${family}`)?.has(normalize(family, address)) ?? false,
    ready(family, now = Date.now(), maxAgeMs = 259_200_000) {
      const required = SOURCES.filter((s) => s.required && s.family === family);
      const missing = [];
      for (const { name } of required) {
        const time = refreshedAt.get(name);
        if (!(time <= now && now - time <= maxAgeMs)) missing.push(name);
      }
      return { ok: required.length > 0 && !missing.length, missing };
    },
    sources,
  };
}

async function readBody(source, fetcher, signal) {
  const response = await fetcher(source.url, { redirect: 'follow', credentials: 'omit', signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (Number(response.headers.get('content-length')) > MAX_BYTES) throw new Error('list exceeds 5 MB');
  if (!response.body) throw new Error('empty response');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BYTES) throw new Error('list exceeds 5 MB');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, bytes).toString('utf8');
}

async function refreshSource(dir, source, fetcher, now) {
  const controller = new AbortController();
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('fetch timed out')), 20_000);
  });
  let text;
  try {
    text = await Promise.race([readBody(source, fetcher, controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
    controller.abort(); // Stop consuming rejected, oversized or timed-out bodies.
  }
  const addresses = parse(source, text);
  if (!addresses.size) throw new Error('no valid addresses');
  const dest = cachePath(dir, source);
  const tmp = `${dest}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, [...addresses].join('\n') + '\n', { flag: 'wx', mode: 0o600 });
    const time = new Date(now());
    await utimes(tmp, time, time);
    await rename(tmp, dest);
  } finally {
    await rm(tmp, { force: true });
  }
}

export async function refreshLists(dir, { fetcher = fetch, now = Date.now } = {}) {
  const directory = mkdir(dir, { recursive: true });
  const results = await Promise.allSettled(
    SOURCES.map(async (source) => {
      await directory;
      await refreshSource(dir, source, fetcher, now);
    }),
  );
  const updated = [],
    failed = [];
  results.forEach((result, i) => {
    const { name } = SOURCES[i];
    if (result.status === 'fulfilled') updated.push(name);
    else failed.push({ name, error: result.reason.message });
  });
  return { updated, failed };
}

export function startLists(dir, { refreshMs = 86_400_000, fetcher = fetch, now = Date.now } = {}) {
  let snapshot = loadLists(dir),
    timer,
    stopped = false;
  // Providers retain this object while a whole new snapshot replaces the old one.
  const lists = {
    has: (...args) => snapshot.has(...args),
    ready: (...args) => snapshot.ready(...args),
    get sources() {
      return snapshot.sources;
    },
  };
  async function update() {
    const { failed } = await refreshLists(dir, { fetcher, now });
    if (stopped) return;
    for (const failure of failed) console.warn(JSON.stringify({ event: 'aml_list_refresh_failed', ...failure }));
    snapshot = loadLists(dir);
    timer = setTimeout(update, refreshMs);
    timer.unref();
  }
  void update();
  return {
    lists,
    close() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [flag, dir] = process.argv.slice(2);
  if (flag !== '--refresh' || !dir || process.argv.length !== 4) {
    console.error('Usage: node core/sanctions.mjs --refresh <dir>');
    process.exitCode = 2;
  } else {
    const { failed } = await refreshLists(dir);
    for (const { name, count } of loadLists(dir).sources) console.log(JSON.stringify({ name, count }));
    for (const failure of failed) console.error(JSON.stringify(failure));
    if (failed.length) process.exitCode = 1;
  }
}
