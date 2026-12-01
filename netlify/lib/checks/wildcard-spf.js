// Check C: wildcard SPF.
// A random subdomain of the domain must publish the same SPF policy as the root domain,
// and that policy must pass for the assigned IP. Nothing is cached, so every scan uses fresh labels.
const crypto = require('crypto');
const { checkSpf, fetchSpfRecord } = require('./spf');

function randomLabel() {
  return 'rt' + crypto.randomBytes(6).toString('hex');
}

function normalizeSpf(record) {
  return record.trim().replace(/\s+/g, ' ').toLowerCase();
}

async function checkWildcardSpf(ip, domain, dns, label) {
  const sub = `${label || randomLabel()}.${domain}`;
  let rootRecord, subRecord;
  try {
    rootRecord = await fetchSpfRecord(domain, dns);
    subRecord = await fetchSpfRecord(sub, dns);
  } catch (err) {
    return { status: 'FAIL', generatedSubdomain: sub, reason: err.message };
  }
  const base = { generatedSubdomain: sub, rootRecord, subdomainRecord: subRecord };

  if (!rootRecord) {
    return { ...base, status: 'FAIL', reason: `The root domain ${domain} has no SPF record.` };
  }
  if (!subRecord) {
    return { ...base, status: 'FAIL', reason: `The generated subdomain ${sub} has no SPF record, so the policy does not reach subdomains.` };
  }

  const recordsMatch = normalizeSpf(rootRecord) === normalizeSpf(subRecord);
  const evaluation = await checkSpf(sub, ip, dns);
  const full = { ...base, recordsMatch, evaluation };

  if (!recordsMatch) {
    return { ...full, status: 'FAIL', reason: `The SPF record on ${sub} does not match the root domain's SPF record.` };
  }
  if (evaluation.result !== 'pass') {
    const detail = evaluation.reason ? `: ${evaluation.reason}` : '';
    return { ...full, status: 'FAIL', reason: `${ip} does not pass SPF for ${sub} (result: ${evaluation.result}${detail}).` };
  }
  return { ...full, status: 'PASS', reason: `The SPF record on ${sub} matches the root domain and passes for ${ip}.` };
}

module.exports = { checkWildcardSpf, randomLabel };
