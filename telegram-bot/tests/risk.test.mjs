// [FBP] fbp-backend · Offline AML provider and list-refresh contract tests.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  screen,
  blocklistProvider,
  sanctionsProvider,
  scamListProvider,
  oracleProvider,
  chainalysisApiProvider,
  heuristicsProvider,
} from '../core/risk.mjs';
import { loadLists, refreshLists, startLists, SOURCES } from '../core/sanctions.mjs';

const A = '0x' + 'aB'.repeat(20),
  B = '0x' + '34'.repeat(20),
  C = '0x' + 'cd'.repeat(20);
const SOL = 'A' + 'b'.repeat(31);
const sender = { chain: 'ethereum', family: 'evm', address: A, role: 'sender' };
const recipient = { chain: 'solana', family: 'solana', address: SOL, role: 'recipient' };
const NOW = 1_800_000_000_000;
const names = SOURCES.map((s) => s.name);

async function tempDir(t) {
  const dir = await mkdtemp(join(tmpdir(), 'coinswap-risk-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function fixture(name, address = A) {
  if (name === 'ofac-sol') return SOL;
  if (name === 'scamsniffer') return JSON.stringify([address]);
  if (name === 'mew-darklist') return JSON.stringify([{ address }]);
  if (name === 'forta-phishing') return `note,address\n"two, columns",${address}`;
  if (name === 'forta-exploit') return `contract_creator,note,contract_address\n${address},contract,${B}`;
  return address;
}

function fetchFixtures(overrides = {}, address) {
  return async (url, options) => {
    const { name } = SOURCES.find((s) => s.url === url);
    assert.equal(options.redirect, 'follow');
    assert.ok(options.signal instanceof AbortSignal);
    const body = overrides[name] ?? fixture(name, address);
    return body instanceof Response ? body : new Response(body);
  };
}

function finding(score, source) {
  return { score, reasons: [{ code: 'match', detail: `${source} matched`, source }] };
}

test('screen takes the maximum and attributes all reasons to the checked subjects', async () => {
  const checks = [
    { name: 'first', check: async ({ role }) => finding(role === 'sender' ? 30 : 80, 'evidence') },
    { name: 'second', check: async ({ role }) => (role === 'recipient' ? null : finding(45, 'other')) },
  ];
  const start = Date.now();
  const result = await screen(checks, [sender, recipient]);
  assert.equal(result.score, 80);
  assert.equal(result.band, 'high');
  assert.deepEqual(result.reasons, [
    { ...finding(30, 'evidence').reasons[0], address: A, role: 'sender' },
    { ...finding(80, 'evidence').reasons[0], address: SOL, role: 'recipient' },
    { ...finding(45, 'other').reasons[0], address: A, role: 'sender' },
  ]);
  assert.deepEqual(
    result.providers.map(({ name, ok }) => [name, ok]),
    [
      ['first', true],
      ['second', true],
    ],
  );
  assert.ok(result.providers.every((p) => Number.isInteger(p.ms) && p.ms >= 0));
  assert.ok(result.checkedAt >= start && result.checkedAt <= Date.now());
  assert.equal(result.complete, true);
});

test('score bands include the C9 boundaries', async () => {
  for (const [score, band] of [
    [0, 'low'],
    [29, 'low'],
    [30, 'medium'],
    [69, 'medium'],
    [70, 'high'],
    [100, 'high'],
  ]) {
    assert.equal((await screen([{ name: 'edge', check: async () => finding(score, 'edge') }], [sender])).band, band);
  }
});

test('timeouts and exceptions preserve sibling evidence under both failure policies', async () => {
  for (const failClosed of [true, false]) {
    const providers = [
      {
        name: 'throws',
        check({ role }) {
          if (role === 'recipient') throw new Error('sensitive upstream error');
          return finding(42, 'history');
        },
      },
      { name: 'slow', check: () => new Promise(() => {}) },
      { name: 'empty', check: async () => null },
    ];
    const result = await screen(providers, [sender, recipient], { timeoutMs: 10, failClosed });
    assert.equal(result.score, 42);
    assert.equal(result.complete, false);
    assert.deepEqual(
      result.providers.map(({ name, ok, error }) => [name, ok, error]),
      [
        ['throws', false, 'provider_error'],
        ['slow', false, 'timeout'],
        ['empty', true, undefined],
      ],
    );
    assert.equal(result.reasons[0].code, 'match');
    assert.deepEqual(
      result.reasons.slice(1).map(({ code, source, address, role }) => [code, source, address, role]),
      failClosed
        ? [
            ['aml_unavailable', 'throws', SOL, 'recipient'],
            ['aml_unavailable', 'slow', A, 'sender'],
            ['aml_unavailable', 'slow', SOL, 'recipient'],
          ]
        : [],
    );
    assert.ok(!JSON.stringify(result).includes('sensitive upstream error'));
  }
});

test('an out-of-contract provider result is not a successful screen', async () => {
  for (const result of [
    finding(-1, 'bad'),
    finding(101, 'bad'),
    finding(1.5, 'bad'),
    { score: 30, reasons: ['bad'] },
  ]) {
    const out = await screen([{ name: 'bad', check: async () => result }], [sender]);
    assert.equal(out.score, 0);
    assert.equal(out.complete, false);
    assert.equal(out.reasons[0].code, 'aml_unavailable');
  }
});

test('all ten formats round-trip with header-selected columns, normalized keys and counted rejects', async (t) => {
  const dir = await tempDir(t);
  const warn = t.mock.method(console, 'warn', () => {});
  const fetcher = fetchFixtures({
    'ofac-eth': `\uFEFF${A}\r\n${A.toLowerCase()}\r\nbad\r\n`,
    'ofac-sol': `${SOL}\n${'0'.repeat(32)}\n`,
    scamsniffer: JSON.stringify([C, `not ${B}`, null]),
    'mew-darklist': JSON.stringify([{ address: B }, { other: C }]),
    'forta-phishing': `label,address,notes\r\n"line\nwith ""quotes""",${C},${A}\r\nshort,row\r\n`,
    'forta-exploit': `ignored,contract_creator,contract_address\n"label, quoted",${C},${B}`,
  });
  assert.deepEqual(await refreshLists(dir, { fetcher, now: () => NOW }), { updated: names, failed: [] });
  const rejects = Object.fromEntries(
    warn.mock.calls.map(({ arguments: [line] }) => {
      const { name, skipped } = JSON.parse(line);
      return [name, skipped];
    }),
  );
  assert.deepEqual(rejects, { 'ofac-eth': 1, 'ofac-sol': 1, scamsniffer: 2, 'mew-darklist': 1, 'forta-phishing': 1 });
  assert.equal(await readFile(join(dir, 'ofac-eth.txt'), 'utf8'), A.toLowerCase() + '\n');
  assert.equal(await readFile(join(dir, 'forta-phishing.txt'), 'utf8'), C + '\n');
  assert.equal(await readFile(join(dir, 'forta-exploit.txt'), 'utf8'), `${B}\n${C}\n`);
  assert.deepEqual((await readdir(dir)).sort(), names.map((n) => `${n}.txt`).sort());
  const lists = loadLists(dir);
  assert.equal(lists.sources.length, 10);
  assert.ok(
    lists.sources.every((s) => s.ok && s.updatedAt === NOW && s.count === (s.name === 'forta-exploit' ? 2 : 1)),
  );
  assert.ok(lists.has('sanctions', 'evm', A));
  assert.ok(lists.has('sanctions', 'evm', A.toLowerCase()));
  assert.ok(lists.has('sanctions', 'solana', SOL));
  assert.equal(lists.has('sanctions', 'solana', SOL.toLowerCase()), false);
  assert.equal(lists.has('sanctions', 'evm', SOL), false);
  assert.equal(lists.has('sanctions', 'evm', C), false);
  assert.ok(lists.has('scam', 'evm', C));
  assert.ok(lists.has('exploit', 'evm', B));
});

test('bad refreshes preserve old bytes and timestamps while independent sources advance', async (t) => {
  const dir = await tempDir(t);
  t.mock.method(console, 'warn', () => {});
  await refreshLists(dir, { fetcher: fetchFixtures(), now: () => NOW });
  const previous = await Promise.all(names.map((name) => readFile(join(dir, `${name}.txt`), 'utf8')));
  const cap = 5 * 1024 * 1024;
  const oversize = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(cap));
      controller.enqueue(new Uint8Array(1));
      controller.close();
    },
  });
  const invalid = {
    'ofac-eth': new Response(null, { status: 500 }),
    'ofac-usdt': new Response(A, { headers: { 'content-length': String(cap + 1) } }),
    'ofac-usdc': new Response(oversize),
    'ofac-sol': A,
    scamsniffer: '{}',
    'mew-darklist': '[',
    'forta-phishing': `irrelevant\n${A}`,
  };
  const result = await refreshLists(dir, { fetcher: fetchFixtures(invalid, C), now: () => NOW + 60_000 });
  assert.deepEqual(
    result.failed.map((f) => f.name),
    Object.keys(invalid),
  );
  assert.ok(result.failed.every((f) => typeof f.error === 'string' && f.error));
  assert.deepEqual(
    result.updated,
    names.filter((n) => !Object.hasOwn(invalid, n)),
  );
  const lists = loadLists(dir);
  for (const [i, { name, updatedAt, ok }] of lists.sources.entries()) {
    assert.equal(ok, true);
    const retained = Object.hasOwn(invalid, name);
    assert.equal(updatedAt, retained ? NOW : NOW + 60_000);
    if (retained) assert.equal(await readFile(join(dir, `${name}.txt`), 'utf8'), previous[i]);
  }
  assert.ok(lists.has('sanctions', 'evm', C));
  assert.equal((await readdir(dir)).length, 10);
});

test('20 second deadline also bounds a fetcher that ignores its signal', async (t) => {
  const dir = await tempDir(t);
  const signals = [],
    started = Promise.withResolvers();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const job = refreshLists(dir, {
    fetcher: (_url, { signal }) => {
      signals.push(signal);
      if (signals.length === 10) started.resolve();
      return new Promise(() => {});
    },
  });
  await started.promise;
  t.mock.timers.tick(19_999);
  assert.ok(signals.every((s) => !s.aborted));
  t.mock.timers.tick(1);
  const result = await job;
  assert.deepEqual(result.updated, []);
  assert.deepEqual(
    result.failed,
    names.map((name) => ({ name, error: 'fetch timed out' })),
  );
  assert.ok(signals.every((s) => s.aborted));
  assert.deepEqual(await readdir(dir), []);
});

test('empty and invalid required caches fail closed; unavailable optional lists do not', async (t) => {
  const dir = await tempDir(t);
  const evmNames = ['ofac-eth', 'ofac-usdt', 'ofac-usdc', 'ofac-arb', 'ofac-bsc'];
  assert.deepEqual(
    SOURCES.map(({ required }) => required),
    [true, true, true, true, true, true, false, false, false, false],
  );
  const empty = loadLists(dir);
  assert.deepEqual(empty.ready('evm'), { ok: false, missing: evmNames });
  assert.deepEqual(empty.ready('solana'), { ok: false, missing: ['ofac-sol'] });
  const sanctions = sanctionsProvider(empty);
  await assert.rejects(sanctions.check(sender), { message: `lists-not-ready: ${evmNames.join(', ')}` });
  const result = await screen([sanctions], [sender]);
  assert.equal(result.complete, false);
  assert.equal(result.reasons[0].code, 'aml_unavailable');
  assert.equal(result.reasons[0].address, A);
  assert.equal(await scamListProvider(empty).check(sender), null);

  t.mock.method(console, 'warn', () => {});
  await writeFile(join(dir, 'ofac-sol.txt'), 'not a valid address');
  assert.deepEqual(loadLists(dir).ready('solana'), { ok: false, missing: ['ofac-sol'] });
});

test('mandatory lists expire by family and failed refresh cannot renew a stale hit', async (t) => {
  const dir = await tempDir(t);
  let now = NOW;
  t.mock.method(Date, 'now', () => now);
  const optionalDown = Object.fromEntries(
    SOURCES.filter((s) => !s.required).map(({ name }) => [name, new Response(null, { status: 500 })]),
  );
  await refreshLists(dir, { fetcher: fetchFixtures(optionalDown) });
  const fresh = loadLists(dir);
  assert.deepEqual(fresh.ready('evm'), { ok: true, missing: [] });
  assert.deepEqual(fresh.ready('solana'), { ok: true, missing: [] });
  assert.equal((await sanctionsProvider(fresh).check(sender)).score, 100);
  assert.equal((await screen([scamListProvider(fresh)], [sender])).complete, true);
  assert.equal(fresh.ready('evm', NOW + 11, 10).ok, false);
  assert.equal(fresh.ready('evm', NOW - 1).ok, false);
  now += 259_200_000;
  assert.equal(fresh.ready('evm').ok, true);
  now++;
  assert.equal(fresh.ready('evm').ok, false);

  await refreshLists(dir, { fetcher: fetchFixtures({ 'ofac-eth': new Response(null, { status: 500 }) }) });
  const mixed = loadLists(dir);
  assert.deepEqual(mixed.ready('evm'), { ok: false, missing: ['ofac-eth'] });
  assert.deepEqual(mixed.ready('solana'), { ok: true, missing: [] });
  assert.equal(mixed.has('sanctions', 'evm', A), true);
  await assert.rejects(sanctionsProvider(mixed).check(sender), { message: 'lists-not-ready: ofac-eth' });
  const result = await screen([sanctionsProvider(mixed)], [sender]);
  assert.equal(result.complete, false);
  assert.equal(result.reasons[0].code, 'aml_unavailable');
});

test('blocklist, sanctions and scam providers retain independent evidence; uncached misses are unavailable', async (t) => {
  const dir = await tempDir(t);
  const missing = loadLists(dir);
  assert.equal((await screen([sanctionsProvider(missing)], [sender])).complete, false);
  assert.equal((await screen([scamListProvider(missing)], [recipient])).complete, true);
  await refreshLists(dir, {
    fetcher: fetchFixtures({ 'forta-exploit': `contract_address,contract_creator\n${B},${C}` }),
  });
  const lists = loadLists(dir);
  const providers = [
    blocklistProvider((chain, address) => chain === 'solana' && address === SOL),
    sanctionsProvider(lists),
    scamListProvider(lists),
  ];
  const result = await screen(providers, [sender, recipient]);
  assert.equal(result.score, 100);
  assert.ok(result.complete);
  assert.deepEqual(
    result.reasons.map(({ code, role }) => [code, role]),
    [
      ['blocklisted', 'recipient'],
      ['sanctioned', 'sender'],
      ['sanctioned', 'recipient'],
      ['known_scam', 'sender'],
    ],
  );
  const scams = scamListProvider(lists);
  assert.equal((await scams.check(sender)).score, 80);
  const exploit = await scams.check({ ...sender, address: B });
  assert.equal(exploit.score, 90);
  assert.equal(exploit.reasons[0].code, 'exploit');
});

test('oracle calls only configured mainnets, using padded isSanctioned calldata', async () => {
  const calls = [];
  const oracle = oracleProvider(async (args) => {
    calls.push(args);
    return '0x' + '0'.repeat(63) + '1';
  });
  for (const chain of ['ethereum', 'bsc', 'polygon', 'arbitrum', 'base']) {
    const result = await oracle.check({ ...sender, chain });
    assert.equal(result.score, 100);
    assert.equal(result.reasons[0].code, 'sanctioned');
    assert.deepEqual(calls.at(-1), {
      chain,
      to:
        chain === 'base' ? '0x3A91A31cB3dC49b4db9Ce721F50a9D076c8D739B' : '0x40C57923924B5c5c5455c48D93317139ADDaC8fb',
      data: `0xdf592f7d${'0'.repeat(24)}${A.slice(2)}`,
    });
  }
  assert.equal(await oracle.check(recipient), null);
  assert.equal(await oracle.check({ ...sender, chain: 'sepolia' }), null);
  assert.equal(calls.length, 5);
  const configured = oracleProvider(
    async ({ to }) => {
      assert.equal(to, C);
      return '0x0';
    },
    { ethereum: C },
  );
  assert.equal(await configured.check(sender), null);
  assert.equal(await configured.check({ ...sender, chain: 'base' }), null);
  assert.equal((await screen([oracleProvider(async () => '0x')], [sender])).complete, false);
});

test('optional API slot is inactive without a key; schema errors are not silently clean', async () => {
  const inactive = chainalysisApiProvider({ apiKey: '', fetcher: assert.fail });
  assert.equal(inactive, null);
  assert.deepEqual((await screen([inactive], [sender])).providers, []);
  let body = { identifications: [{ category: 'sanctions' }] };
  const active = chainalysisApiProvider({
    apiKey: 'fixture',
    fetcher: async (url, options) => {
      assert.equal(url, `https://public.chainalysis.com/api/v1/address/${A}`);
      assert.equal(options.headers['X-API-Key'], 'fixture');
      assert.equal(options.redirect, 'error');
      return Response.json(body);
    },
  });
  assert.equal((await active.check(sender)).score, 100);
  body = { identifications: [] };
  assert.equal(await active.check(sender), null);
  body = {};
  assert.equal((await screen([active], [sender])).complete, false);
});

test('heuristics distinguish fresh history from one-hop exposure and do not double count contacts', async () => {
  let record = null;
  const provider = heuristicsProvider(
    async (query) => {
      assert.deepEqual(query, { chain: 'ethereum', address: A });
      return record;
    },
    (address, chain) => address === B && chain === 'ethereum',
  );
  assert.equal(await provider.check(sender), null);
  record = { txCount: 12, firstSeenMs: Date.now() - 2 * 86_400_000, counterparties: [B, B] };
  assert.equal((await provider.check(sender)).score, 60);
  record.firstSeenMs = Date.now();
  const both = await provider.check(sender);
  assert.equal(both.score, 70);
  assert.deepEqual(
    both.reasons.map((r) => r.code),
    ['fresh_address', 'exposure_1hop'],
  );
  record.counterparties = [];
  assert.equal((await provider.check(sender)).score, 10);
});

test(
  'startLists serves disk immediately, updates the retained handle, and clears the unref’d daily timer on close',
  { timeout: 5000 },
  async (t) => {
    const dir = await tempDir(t);
    await writeFile(join(dir, 'ofac-eth.txt'), A);
    const scheduled = Promise.withResolvers();
    const set = globalThis.setTimeout;
    t.mock.method(globalThis, 'setTimeout', (callback, ms, ...args) => {
      const timer = set(callback, ms, ...args);
      if (ms === 86_400_000) scheduled.resolve(timer);
      return timer;
    });
    const clear = t.mock.method(globalThis, 'clearTimeout');
    const service = startLists(dir, { fetcher: fetchFixtures({}, C) });
    t.after(() => service.close());
    const retained = service.lists;
    assert.ok(retained.has('sanctions', 'evm', A));
    assert.equal(retained.ready('evm').ok, false);
    const timer = await scheduled.promise;
    assert.equal(timer.hasRef(), false);
    assert.ok(retained.has('sanctions', 'evm', C));
    assert.equal(retained.has('sanctions', 'evm', A), false);
    assert.ok(retained.sources.every((s) => s.ok));
    assert.deepEqual(retained.ready('evm'), { ok: true, missing: [] });
    service.close();
    assert.ok(clear.mock.calls.some((call) => call.arguments[0] === timer));
  },
);
