// [FBP] fbp-backend · Pluggable AML screening and attributed evidence.

const TIMEOUT = Symbol('provider timeout');

async function checkSubject(provider, subject, timeoutMs, failClosed) {
  const { address, role } = subject;
  let timer;
  try {
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(TIMEOUT), timeoutMs);
    });
    const result = await Promise.race([provider.check(subject), deadline]);
    if (result === null) return { score: 0, reasons: [] };
    if (!Number.isInteger(result.score) || result.score < 0 || result.score > 100 || !Array.isArray(result.reasons)) {
      throw new TypeError('invalid provider result');
    }
    const reasons = result.reasons.map(({ code, detail, source }) => {
      if (![code, detail, source].every((field) => typeof field === 'string')) throw new TypeError('invalid reason');
      return { code, detail, source, address, role };
    });
    return { score: result.score, reasons };
  } catch (cause) {
    // Do not persist a third-party error (it may contain a credential or request URL).
    const error = cause === TIMEOUT ? 'timeout' : 'provider_error';
    const reasons = failClosed
      ? [{ code: 'aml_unavailable', detail: error, source: provider.name, address, role }]
      : [];
    return { score: 0, reasons, error };
  } finally {
    clearTimeout(timer);
  }
}

export async function screen(providers, subjects, { timeoutMs = 4000, failClosed = true } = {}) {
  const batches = await Promise.all(
    providers
      .filter((p) => p !== null)
      .map(async (provider) => {
        const start = performance.now();
        const checks = await Promise.all(
          subjects.map((subject) => checkSubject(provider, subject, timeoutMs, failClosed)),
        );
        const ms = Math.round(performance.now() - start);
        const error = checks.find((check) => check.error)?.error;
        return { checks, status: { name: provider.name, ok: !error, ms, ...(error && { error }) } };
      }),
  );
  let score = 0;
  const reasons = [];
  for (const { checks } of batches) {
    for (const check of checks) {
      score = Math.max(score, check.score);
      for (const reason of check.reasons) reasons.push(reason);
    }
  }
  const statuses = batches.map(({ status }) => status);
  return {
    score,
    band: score < 30 ? 'low' : score < 70 ? 'medium' : 'high',
    reasons,
    providers: statuses,
    complete: statuses.every((p) => p.ok),
    checkedAt: Date.now(),
  };
}

function reason(code, detail, source) {
  return { code, detail, source };
}
function hit(score, code, detail, source) {
  return { score, reasons: [reason(code, detail, source)] };
}

export function blocklistProvider(has) {
  return {
    name: 'blocklist',
    async check({ chain, address }) {
      return (await has(chain, address))
        ? hit(100, 'blocklisted', 'Address is on the local blocklist.', 'blocklist')
        : null;
    },
  };
}

export function sanctionsProvider(lists) {
  return {
    name: 'sanctions',
    async check({ family, address }) {
      const { ok, missing } = lists.ready(family);
      if (!ok) throw new Error(`lists-not-ready: ${missing.join(', ')}`);
      if (lists.has('sanctions', family, address))
        return hit(100, 'sanctioned', 'Address matches an OFAC list.', 'ofac');
      return null;
    },
  };
}

export function scamListProvider(lists) {
  return {
    name: 'scam-list',
    async check({ family, address }) {
      if (family !== 'evm') return null;
      const reasons = [];
      if (lists.has('scam', family, address))
        reasons.push(reason('known_scam', 'Address matches a scam list.', 'scam-list'));
      const exploit = lists.has('exploit', family, address);
      if (exploit) reasons.push(reason('exploit', 'Address matches the Forta exploit dataset.', 'forta-exploit'));
      if (reasons.length) return { score: exploit ? 90 : 80, reasons };
      return null;
    },
  };
}

const ORACLE = '0x40C57923924B5c5c5455c48D93317139ADDaC8fb';
const MAINNETS = Object.freeze({
  ethereum: ORACLE,
  bsc: ORACLE,
  polygon: ORACLE,
  arbitrum: ORACLE,
  base: '0x3A91A31cB3dC49b4db9Ce721F50a9D076c8D739B',
});

export function oracleProvider(call, contracts = MAINNETS) {
  return {
    name: 'chainalysis-oracle',
    async check({ chain, family, address }) {
      if (family !== 'evm' || !Object.hasOwn(MAINNETS, chain) || !Object.hasOwn(contracts, chain) || !contracts[chain])
        return null;
      if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error('invalid oracle argument');
      const data = `0xdf592f7d${address.slice(2).padStart(64, '0')}`;
      const result = await call({ chain, to: contracts[chain], data });
      if (typeof result !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(result))
        throw new Error('invalid oracle response');
      if (result.endsWith('1')) return hit(100, 'sanctioned', 'Sanctions oracle returned true.', 'chainalysis-oracle');
      if (!/^0x0+$/.test(result)) throw new Error('invalid oracle boolean');
      return null;
    },
  };
}

export function chainalysisApiProvider({ apiKey, fetcher = fetch } = {}) {
  if (!apiKey) return null;
  // Upstream HTTP shape is unverified. Require an identifications array; do not treat schema drift as clearance.
  return {
    name: 'chainalysis-api',
    async check({ address }) {
      const response = await fetcher(`https://public.chainalysis.com/api/v1/address/${encodeURIComponent(address)}`, {
        headers: { 'X-API-Key': apiKey },
        redirect: 'error',
        signal: AbortSignal.timeout(4000),
      });
      if (!response.ok) throw new Error('sanctions API unavailable');
      const { identifications } = await response.json();
      if (!Array.isArray(identifications) || identifications.some((item) => typeof item?.category !== 'string'))
        throw new Error('invalid sanctions API response');
      return identifications.some(({ category }) => category === 'sanctions')
        ? hit(100, 'sanctioned', 'Sanctions API identified the address.', 'chainalysis-api')
        : null;
    },
  };
}

export function heuristicsProvider(history, isBad) {
  return {
    name: 'heuristics',
    async check({ chain, address }) {
      const record = await history({ chain, address });
      if (record === null) return null;
      const { txCount, firstSeenMs, counterparties } = record;
      if (
        !Number.isSafeInteger(txCount) ||
        txCount < 0 ||
        !Number.isSafeInteger(firstSeenMs) ||
        !Array.isArray(counterparties)
      )
        throw new Error('invalid history');
      let score = 0;
      const reasons = [];
      const ageMs = Date.now() - firstSeenMs;
      if (txCount === 0 || (ageMs >= 0 && ageMs < 86_400_000)) {
        score += 10;
        reasons.push(reason('fresh_address', 'No transactions or first seen within 24 hours.', 'heuristics'));
      }
      for (const counterparty of counterparties) {
        if (await isBad(counterparty, chain)) {
          score += 60;
          reasons.push(reason('exposure_1hop', 'History includes a flagged counterparty.', 'heuristics'));
          break;
        }
      }
      return { score, reasons };
    },
  };
}
