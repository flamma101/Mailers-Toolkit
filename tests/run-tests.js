// Tests for js/tools/postmaster.js against a MOCKED Postmaster API. No real Google credentials are used.
// Run: node run-tests.js  (from this folder; expects the repo at ../Mailers-Toolkit)
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'Mailers-Toolkit', 'js', 'tools', 'postmaster.js');
const code = fs.readFileSync(SRC, 'utf8');

let passed = 0, failed = 0;
const log = [];
function check(name, cond, detail = '') {
  if (cond) { passed++; log.push('PASS  ' + name); }
  else { failed++; log.push('FAIL  ' + name + (detail ? '  -> ' + detail : '')); }
}

/* ---------- mock Google Postmaster API ---------- */
// accounts: { [token]: { domains: { 'domains/x.com': fixture } } }
// fixture: { metrics: { spam_rate, auth_spf, auth_dkim, auth_dmarc } (number | 'empty' | absent) }
//          or { error: { message } } for a per-domain error
//          or { pages: [ { metrics }, { metrics } ] } for pagination
// opts.failBatchCalls: { [batchNumber]: httpStatus }
function makeServer(accounts, opts = {}) {
  const calls = [];
  let batchNo = 0;
  const resp = (status, data) => ({ ok: status < 300, status, json: async () => data });

  function valueFor(v) {
    if (v === 'empty') return {};                       // protobuf JSON omits zero; empty object
    return { doubleValue: v };
  }

  async function fetchMock(url, o = {}) {
    const token = ((o.headers || {}).Authorization || '').replace('Bearer ', '');
    const acct = accounts[token];
    if (!acct) return resp(401, { error: { message: 'Invalid token' } });

    if (o.method === 'POST' && url.endsWith('domainStats:batchQuery')) {
      batchNo++;
      const body = JSON.parse(o.body);
      calls.push({ type: 'batch', token, n: body.requests.length, parents: body.requests.map(r => r.parent) });
      if (opts.failBatchCalls && opts.failBatchCalls[batchNo]) {
        return resp(opts.failBatchCalls[batchNo], { error: { message: 'Injected failure ' + opts.failBatchCalls[batchNo] } });
      }
      const results = body.requests.map(req => {
        const fx = acct.domains[req.parent];
        if (!fx) return { error: { code: 403, message: 'Domain not accessible with this token' } };
        if (fx.error) return { error: fx.error };
        const idx = req.pageToken ? Number(req.pageToken.slice(1)) : 0;
        const page = fx.pages ? fx.pages[idx] : (idx === 0 ? { metrics: fx.metrics || {} } : null);
        const domainStats = [];
        for (const def of req.metricDefinitions) {
          const v = page.metrics[def.name];
          if (v === undefined) continue;                 // metric missing for this domain
          for (let d = 1; d <= 3; d++) {
            domainStats.push({
              metric: def.name,
              date: { year: 2026, month: 12, day: d },
              value: valueFor(v),
            });
          }
        }
        const r = { domainStats };
        const hasNext = fx.pages && fx.pages[idx + 1];
        if (hasNext) r.nextPageToken = 'p' + (idx + 1);
        return { response: r };
      });
      return resp(200, { results });
    }

    if (o.method !== 'POST' && url.includes('/domains')) {
      calls.push({ type: 'list', token });
      return resp(200, { domains: Object.keys(acct.domains).map(name => ({ name })) });
    }
    return resp(404, { error: { message: 'Unexpected request ' + url } });
  }
  return { fetchMock, calls };
}

/* ---------- load the real module into a sandbox ---------- */
function loadModule(fetchMock) {
  const blobs = [];
  class FakeBlob { constructor(parts) { this.parts = parts; blobs.push(this); } }
  const sandbox = {
    console,
    fetch: fetchMock,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: {
      createElement: () => ({ click() {}, remove() {} }),
      head: { append() {} },
      body: { append() {} },
    },
    URL: { createObjectURL: () => 'blob:test', revokeObjectURL() {} },
    Blob: FakeBlob,
    setTimeout: () => 0,
    window: {},
    blobs,
  };
  vm.createContext(sandbox);
  new vm.Script(code, { filename: 'postmaster.js' }).runInContext(sandbox);
  return sandbox;
}

const run = (sb, expr) => vm.runInContext(expr, sb);
const TOKEN_A = 'token-account-a';
const TOKEN_B = 'token-account-b';

function makeDomains(prefix, n, metricsFor) {
  const out = {};
  for (let i = 1; i <= n; i++) {
    out[`domains/${prefix}${i}.com`] = { metrics: metricsFor ? metricsFor(i) : { spam_rate: 0.001, auth_spf: 0.99, auth_dkim: 0.99, auth_dmarc: 0.99 } };
  }
  return out;
}

// Runs one account through pmFetchAccount with a fresh mock. Returns { rows, calls }.
async function fetchOne(accountDomains, opts) {
  const server = makeServer({ [TOKEN_A]: { domains: accountDomains } }, opts);
  const sb = loadModule(server.fetchMock);
  run(sb, `PM.tokens['a1'] = { token: '${TOKEN_A}', exp: Date.now() + 3600000 }`);
  const acc = run(sb, `({ id: 'a1', label: 'OT01', email: 'x@example.com' })`);
  const rows = await run(sb, `pmFetchAccount`)(acc, 'cid');
  return { rows, calls: server.calls, sb };
}

/* ---------- tests ---------- */
async function main() {
  // 1. 10 domains, one account
  {
    const r = await fetchOne(makeDomains('t', 10));
    const batches = r.calls.filter(c => c.type === 'batch');
    const lists = r.calls.filter(c => c.type === 'list');
    check('10 domains: one list call', lists.length === 1, 'got ' + lists.length);
    check('10 domains: one batch call (was 10 per-domain calls)', batches.length === 1, 'got ' + batches.length);
    check('10 domains: 10 rows returned', r.rows.length === 10, 'got ' + r.rows.length);
    check('10 domains: no errors', r.rows.every(x => !x.error));
  }
  // 2. exactly 100 domains
  {
    const r = await fetchOne(makeDomains('h', 100));
    const batches = r.calls.filter(c => c.type === 'batch');
    check('100 domains: one batch call', batches.length === 1, 'got ' + batches.length);
    check('100 domains: batch carries 100 requests', batches[0] && batches[0].n === 100);
    check('100 domains: 100 rows', r.rows.length === 100);
  }
  // 3. 150 domains
  {
    const r = await fetchOne(makeDomains('f', 150));
    const batches = r.calls.filter(c => c.type === 'batch');
    check('150 domains: two batch calls', batches.length === 2, 'got ' + batches.length);
    check('150 domains: batch sizes 100 and 50', batches.length === 2 && batches[0].n === 100 && batches[1].n === 50);
    check('150 domains: 150 rows, no duplicates or losses',
      r.rows.length === 150 && new Set(r.rows.map(x => x.domain)).size === 150);
  }
  // 4. two accounts: each batch is authenticated with the owning account's token only
  {
    const aDomains = makeDomains('a', 3);
    const bDomains = makeDomains('b', 2);
    const server = makeServer({ [TOKEN_A]: { domains: aDomains }, [TOKEN_B]: { domains: bDomains } });
    const sb = loadModule(server.fetchMock);
    run(sb, `PM.tokens['a1'] = { token: '${TOKEN_A}', exp: Date.now() + 3600000 }`);
    run(sb, `PM.tokens['b1'] = { token: '${TOKEN_B}', exp: Date.now() + 3600000 }`);
    const accA = run(sb, `({ id: 'a1', label: 'OT01', email: 'a@x' })`);
    const accB = run(sb, `({ id: 'b1', label: 'OT02', email: 'b@x' })`);
    const rowsA = await run(sb, `pmFetchAccount`)(accA, 'cid');
    const rowsB = await run(sb, `pmFetchAccount`)(accB, 'cid');
    const batchA = server.calls.filter(c => c.type === 'batch' && c.token === TOKEN_A);
    const batchB = server.calls.filter(c => c.type === 'batch' && c.token === TOKEN_B);
    check('two accounts: one batch per account', batchA.length === 1 && batchB.length === 1);
    check('two accounts: account A batch contains only A domains',
      batchA[0] && batchA[0].parents.every(p => p in aDomains));
    check('two accounts: account B batch contains only B domains',
      batchB[0] && batchB[0].parents.every(p => p in bDomains));
    check('two accounts: no request was rejected for wrong token',
      rowsA.every(x => !String(x.error).includes('not accessible')) && rowsB.every(x => !String(x.error).includes('not accessible')));
    check('two accounts: rows keep their originating account label',
      rowsA.every(x => x.account === 'OT01') && rowsB.every(x => x.account === 'OT02'));
  }
  // 5. one domain returns an individual API error; the rest still work
  {
    const d = makeDomains('e', 4);
    d['domains/e2.com'] = { error: { code: 429, message: 'Rate limit for this domain' } };
    const r = await fetchOne(d);
    const bad = r.rows.find(x => x.domain === 'e2.com');
    check('domain error: that domain is marked with its error', bad && String(bad.error).includes('Rate limit'), JSON.stringify(bad));
    check('domain error: other domains still classified', r.rows.filter(x => !x.error).length === 3);
    check('domain error: not reported as "No statistics"', bad && !String(bad.error).includes('No statistics'));
  }
  // 6. a whole batch fails (HTTP 500); the second batch still succeeds
  {
    const r = await fetchOne(makeDomains('x', 150), { failBatchCalls: { 1: 500 } });
    const failed = r.rows.filter(x => String(x.error).startsWith('Batch request failed'));
    const ok = r.rows.filter(x => !x.error);
    check('batch failure: first 100 domains marked as batch failure', failed.length === 100, 'got ' + failed.length);
    check('batch failure: remaining 50 domains still classified', ok.length === 50, 'got ' + ok.length);
    check('batch failure: failures are not reported as missing stats',
      failed.every(x => !String(x.error).includes('No statistics')));
  }
  // 6b. authentication failure stops the account instead of marking rows
  {
    let threw = false;
    try { await fetchOne(makeDomains('z', 5), { failBatchCalls: { 1: 403 } }); }
    catch (e) { threw = true; }
    check('auth failure (403): account fetch throws', threw);
  }
  // 7. actual spam rate of zero is kept as 0 (both protobuf encodings)
  {
    const d = { 'domains/zero-doubles.com': { metrics: { spam_rate: 0, auth_spf: 1, auth_dkim: 1, auth_dmarc: 1 } },
                'domains/zero-empty.com': { metrics: { spam_rate: 'empty', auth_spf: 1, auth_dkim: 1, auth_dmarc: 1 } } };
    const r = await fetchOne(d);
    const a = r.rows.find(x => x.domain === 'zero-doubles.com');
    const b = r.rows.find(x => x.domain === 'zero-empty.com');
    check('spam zero (doubleValue 0): stored as 0, not null', a && a.spam === 0, JSON.stringify(a && a.spam));
    check('spam zero (empty value object): stored as 0, not null', b && b.spam === 0, JSON.stringify(b && b.spam));
    check('spam zero: latest value also 0', a && a.latestSpam === 0);
  }
  // 8. zero SPF / DKIM / DMARC are kept as 0
  {
    const d = { 'domains/auth-zero.com': { metrics: { spam_rate: 0.001, auth_spf: 0, auth_dkim: 'empty', auth_dmarc: 0 } } };
    const r = await fetchOne(d);
    const x = r.rows[0];
    check('SPF zero stored as 0', x.spf === 0, JSON.stringify(x.spf));
    check('DKIM zero (empty value object) stored as 0', x.dkim === 0, JSON.stringify(x.dkim));
    check('DMARC zero stored as 0', x.dmarc === 0, JSON.stringify(x.dmarc));
    check('zero auth values classified as Action', x.sev === 2);
  }
  // 9. missing statistics are null / explicit "no statistics", not zero
  {
    const d = { 'domains/empty.com': { metrics: {} }, 'domains/partial.com': { metrics: { spam_rate: 0.002 } } };
    const r = await fetchOne(d);
    const empty = r.rows.find(x => x.domain === 'empty.com');
    const partial = r.rows.find(x => x.domain === 'partial.com');
    check('no metrics at all: explicit "No statistics" error', empty && String(empty.error).includes('No statistics'));
    check('partial metrics: missing SPF is null, not 0', partial && partial.spf === null, JSON.stringify(partial && partial.spf));
    check('partial metrics: missing DMARC is null', partial && partial.dmarc === null);
  }
  // 10. pagination within a batch: second page fetched in a second batch call, merged per domain
  {
    const d = { 'domains/paged.com': { pages: [{ metrics: { spam_rate: 0.001 } }, { metrics: { auth_spf: 0.5 } }] } };
    const r = await fetchOne(d);
    const batches = r.calls.filter(c => c.type === 'batch');
    check('pagination: a second batch round is made', batches.length === 2, 'got ' + batches.length);
    check('pagination: both pages merged for the domain',
      r.rows[0].spam !== null && r.rows[0].spf !== null, JSON.stringify(r.rows[0]));
  }
  // 11. sort, filter and CSV keep zero values correct
  {
    const d = {
      'domains/zero.com': { metrics: { spam_rate: 0, auth_spf: 1, auth_dkim: 1, auth_dmarc: 1 } },
      'domains/mid.com': { metrics: { spam_rate: 0.002, auth_spf: 1, auth_dkim: 1, auth_dmarc: 1 } },
      'domains/bad.com': { metrics: { spam_rate: 0.004, auth_spf: 0, auth_dkim: 1, auth_dmarc: 1 } },
      'domains/none.com': { metrics: {} },
    };
    const r = await fetchOne(d);
    const sb = r.sb;
    run(sb, `PM.rows = ${JSON.stringify([])}`);
    sb.__rows = r.rows;
    run(sb, `PM.rows = __rows; PM.filter = 'all'; PM.acct = ''; PM.q = ''; PM.sort = { k: 'spam', dir: 1 }`);
    const asc = run(sb, `pmFiltered().map(x => x.domain)`);
    check('sort by spam ascending: zero comes before 0.2% and 0.4%',
      asc.indexOf('zero.com') < asc.indexOf('mid.com') && asc.indexOf('mid.com') < asc.indexOf('bad.com'), asc.join(','));
    run(sb, `PM.filter = 'ok'`);
    const healthy = run(sb, `pmFiltered().map(x => x.domain)`);
    check('filter "Healthy" includes the zero-spam domain', healthy.includes('zero.com'), healthy.join(','));
    check('filter "Healthy" excludes the domain with zero SPF', !healthy.includes('bad.com'));
    check('"none.com" (no stats) is not shown as a data row', !run(sb, `pmFiltered().map(x => x.domain)`).includes('none.com'));
    run(sb, `PM.filter = 'all'; PM.sort = { k: 'spam', dir: -1 }`);
    run(sb, `pmExportCsv()`);
    const csv = sb.blobs[sb.blobs.length - 1].parts[0];
    const lineOf = dom => csv.split('\r\n').find(l => l.includes('"' + dom + '"')) || '';
    const zeroLine = lineOf('zero.com');
    check('CSV: zero spam written as "0.000", not blank', zeroLine.includes('"OT01","0.000","0.000"'), zeroLine);
    const badLine = lineOf('bad.com');
    check('CSV: zero SPF written as "0.0", not blank', badLine.includes('"0.0","100.0","100.0"'), badLine);
    check('CSV: header row present', csv.split('\n')[0].includes('SPF %'));
  }
  // 12. display helpers keep 0 as "0.00%" / "0.0%" and missing as dash
  {
    const sb = loadModule(() => { throw new Error('no network in this test'); });
    check('display: 0 spam shows 0.00%', run(sb, 'pmPct(0)') === '0.00%', run(sb, 'pmPct(0)'));
    check('display: 0 auth shows 0.0%', run(sb, 'pmRatio(0)') === '0.0%');
    check('display: null shows dash', run(sb, 'pmPct(null)') === '—');
    check('display: 0.05 formats as 5.00%', run(sb, 'pmPct(0.05)') === '5.00%');
    check('display: 1 formats as 100.0%', run(sb, 'pmRatio(1)') === '100.0%');
    check('value: empty value object is 0', run(sb, 'pmNumericValue({})') === 0);
    check('value: absent value is null', run(sb, 'pmNumericValue(undefined)') === null);
    check('value: doubleValue 0 stays 0', run(sb, 'pmNumericValue({doubleValue: 0})') === 0);
  }

  console.log('\nMOCKED API TESTS (no live Google calls)\n');
  log.forEach(l => console.log(l));
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}

main().catch(e => { console.error('Test run crashed:', e); process.exitCode = 1; });
