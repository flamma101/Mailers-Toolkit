// Shared helpers for the readiness checks: DNS resolver with bounded timeouts, error classification,
// per-check timeouts, and bounded concurrency.
const dns = require('dns').promises;

// A resolver with short timeouts so one slow lookup cannot hang a scan.
function makeResolver() {
  return new dns.Resolver({ timeout: 4000, tries: 2 });
}

// "No records" is a normal answer (NXDOMAIN or NODATA), not a failure of the lookup itself.
function isNoData(err) {
  return !!err && (err.code === 'ENODATA' || err.code === 'ENOTFOUND');
}

function withTimeout(promise, ms, label) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

// Runs fn over items with at most `limit` running at once. Results keep the input order.
async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  });
  await Promise.all(workers);
  return results;
}

module.exports = { makeResolver, isNoData, withTimeout, mapPool };
