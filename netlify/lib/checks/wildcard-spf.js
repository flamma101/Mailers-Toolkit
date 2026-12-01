// Check C: wildcard SPF.
// The generated random subdomain's SPF record must contain three mandatory mechanisms:
//   1. ip4:<assigned IP> (ip6:<assigned IP> for an IPv6 address), matched exactly
//   2. include:_spf.google.com
//   3. -all, as an actual SPF all mechanism
// Additional mechanisms are allowed (for example a Microsoft Outlook include). The root domain's record is
// shown for information only and is not compared with the subdomain's record.
const crypto = require('crypto');
const net = require('net');
const { fetchSpfRecord, parseRecord } = require('./spf');

const REQUIRED_INCLUDE = '_spf.google.com';

function randomLabel() {
  return 'rt' + crypto.randomBytes(6).toString('hex');
}

// Checks the three requirements against parsed SPF terms. Only real mechanisms count; text in
// modifiers such as exp= never satisfies a requirement. Throws PermError if the record is malformed.
function checkRequirements(record, ip) {
  const { terms } = parseRecord(record);
  const ipMech = net.isIPv6(ip) ? 'ip6' : 'ip4';
  const allTerms = terms.filter(t => t.name === 'all');
  const req = {
    ip: terms.some(t => t.name === ipMech && t.qualifier === '+' && t.arg === ip),
    include: terms.some(t => t.name === 'include' && t.qualifier === '+' && t.arg.toLowerCase() === REQUIRED_INCLUDE),
    all: allTerms.some(t => t.qualifier === '-'),
  };
  const failures = [];
  if (!req.ip) {
    failures.push(`Requirement 1 failed: the record has no ${ipMech}:${ip} mechanism (matched exactly).`);
  }
  if (!req.include) {
    failures.push(`Requirement 2 failed: the record has no include:${REQUIRED_INCLUDE} mechanism.`);
  }
  if (!req.all) {
    failures.push(allTerms.length
      ? `Requirement 3 failed: the all mechanism is ${allTerms[0].qualifier}all, not -all.`
      : 'Requirement 3 failed: the record has no -all mechanism.');
  }
  return { req, failures };
}

async function checkWildcardSpf(ip, domain, dns, label) {
  const sub = `${label || randomLabel()}.${domain}`;

  // The root record is informational only, so a root lookup problem does not change the result.
  let rootRecord = null;
  try {
    rootRecord = await fetchSpfRecord(domain, dns);
  } catch (err) {
    rootRecord = null;
  }

  let subRecord;
  try {
    subRecord = await fetchSpfRecord(sub, dns);
  } catch (err) {
    return { status: 'FAIL', generatedSubdomain: sub, rootRecord, subdomainRecord: null,
      reason: `SPF lookup for ${sub} failed: ${err.message}` };
  }
  const base = { generatedSubdomain: sub, rootRecord, subdomainRecord: subRecord };

  if (!subRecord) {
    return { ...base, status: 'FAIL',
      reason: `The generated subdomain ${sub} has no SPF record, so the policy does not reach subdomains.` };
  }

  let evaluated;
  try {
    evaluated = checkRequirements(subRecord, ip);
  } catch (err) {
    return { ...base, status: 'FAIL', reason: `The SPF record on ${sub} is malformed: ${err.message}` };
  }
  const requirements = evaluated.req;
  if (evaluated.failures.length) {
    return { ...base, requirements, status: 'FAIL', reason: evaluated.failures.join(' ') };
  }
  return { ...base, requirements, status: 'PASS',
    reason: `The SPF record on ${sub} contains ${ipMech(ip)}:${ip}, include:${REQUIRED_INCLUDE} and -all.` };
}

function ipMech(ip) {
  return net.isIPv6(ip) ? 'ip6' : 'ip4';
}

module.exports = { checkWildcardSpf, checkRequirements, randomLabel, REQUIRED_INCLUDE };
