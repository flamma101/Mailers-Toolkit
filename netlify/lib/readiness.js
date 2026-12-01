// Combines the four checks for each IP/domain pair. A pair is READY only when all four checks pass.
// Each check runs independently: one failing or crashing check never stops the others.
const { makeResolver, withTimeout, mapPool } = require('./dns-utils');
const { checkRdns } = require('./checks/rdns');
const { checkSsl, defaultConnectTls } = require('./checks/ssl');
const { checkWildcardSpf } = require('./checks/wildcard-spf');
const { checkDkim } = require('./checks/dkim');

const CHECK_NAMES = ['rdns', 'ssl', 'spf', 'dkim'];

// deps: { dns, connectTls, randomLabel }. Any can be replaced by a mock for tests.
function buildDeps(overrides = {}) {
  return {
    dns: overrides.dns || makeResolver(),
    connectTls: overrides.connectTls || defaultConnectTls,
    randomLabel: overrides.randomLabel,
  };
}

async function runCheck(label, timeoutMs, fn) {
  try {
    return await withTimeout(Promise.resolve().then(fn), timeoutMs, label);
  } catch (err) {
    return { status: 'FAIL', reason: `${label} check error: ${err.message}` };
  }
}

async function checkEntry(entry, deps, { timeoutMs = 20000 } = {}) {
  const { ip, domain } = entry;
  const [rdns, ssl, spf, dkim] = await Promise.all([
    runCheck('rDNS', timeoutMs, () => checkRdns(ip, deps.dns)),
    runCheck('SSL', timeoutMs, () => checkSsl(ip, domain, deps.connectTls)),
    runCheck('Wildcard SPF', timeoutMs, () => checkWildcardSpf(ip, domain, deps.dns, deps.randomLabel)),
    runCheck('DKIM', timeoutMs, () => checkDkim(domain, deps.dns)),
  ]);
  const checks = { rdns, ssl, spf, dkim };
  const ready = CHECK_NAMES.every(name => checks[name].status === 'PASS');
  return { ip, domain, checks, overall: ready ? 'READY' : 'NOT READY' };
}

// Checks many entries with at most `concurrency` entries in progress at once.
async function checkAll(entries, deps, { concurrency = 5, timeoutMs } = {}) {
  return mapPool(entries, concurrency, entry => checkEntry(entry, deps, { timeoutMs }));
}

// Entries that are not READY, ready to pass back into checkAll for a retry.
function failedEntries(results) {
  return results.filter(r => r.overall !== 'READY').map(r => ({ ip: r.ip, domain: r.domain }));
}

function summarize(results) {
  const total = results.length;
  const ready = results.filter(r => r.overall === 'READY').length;
  let checksPassed = 0, checksFailed = 0;
  for (const r of results) {
    for (const name of CHECK_NAMES) {
      if (r.checks[name].status === 'PASS') checksPassed++;
      else checksFailed++;
    }
  }
  return {
    total,
    ready,
    failed: total - ready,
    checksPassed,
    checksFailed,
    overall: total > 0 && ready === total ? 'READY' : 'NOT READY',
  };
}

module.exports = { buildDeps, checkEntry, checkAll, failedEntries, summarize, CHECK_NAMES };
