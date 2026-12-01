// Check D: DKIM key at selector1._domainkey.DOMAIN.
// The public key is decoded and inspected with Node's crypto module, not judged by its string length.
const crypto = require('crypto');
const { isNoData } = require('../dns-utils');

const SELECTOR = 'selector1';
const MIN_RSA_BITS = 2048;

// Parses "tag=value; tag=value" into a map. Returns { tags } or { error }.
function parseTags(record) {
  const tags = Object.create(null);
  for (const part of record.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const i = trimmed.indexOf('=');
    if (i < 0) return { error: `Malformed DKIM tag "${trimmed}"` };
    const key = trimmed.slice(0, i).trim().toLowerCase();
    const rawValue = trimmed.slice(i + 1).trim();
    if (key !== 'p' && /\s/.test(rawValue)) return { error: `Malformed DKIM tag "${key}": the value contains spaces, so a ";" is probably missing` };
    const value = rawValue.replace(/\s+/g, '');
    if (!key) return { error: 'DKIM record contains an empty tag name' };
    if (key in tags) return { error: `DKIM tag "${key}" appears more than once` };
    tags[key] = value;
  }
  return { tags };
}

async function checkDkim(domain, dns) {
  const name = `${SELECTOR}._domainkey.${domain}`;
  const base = { selector: SELECTOR, lookupName: name };

  let records;
  try {
    records = await dns.resolveTxt(name);
  } catch (err) {
    if (isNoData(err)) return { status: 'FAIL', ...base, reason: `No DKIM record found at ${name}.` };
    return { status: 'FAIL', ...base, reason: `DKIM lookup failed: ${err.code || err.message}` };
  }
  const candidates = records.map(r => r.join(''));
  if (candidates.length === 0) return { status: 'FAIL', ...base, reason: `No DKIM record found at ${name}.` };
  if (candidates.length > 1) return { status: 'FAIL', ...base, reason: `${candidates.length} TXT records found at ${name}; only one DKIM record is allowed.` };

  const record = candidates[0];
  const parsed = parseTags(record);
  if (parsed.error) return { status: 'FAIL', ...base, record, reason: parsed.error };
  const tags = parsed.tags;

  if (tags.v && tags.v.toUpperCase() !== 'DKIM1') {
    return { status: 'FAIL', ...base, record, reason: `Unsupported DKIM version "${tags.v}".` };
  }
  const keyType = (tags.k || 'rsa').toLowerCase();
  if (keyType !== 'rsa') {
    return { status: 'FAIL', ...base, record, reason: `Unsupported DKIM key algorithm "${keyType}". Only RSA is accepted.` };
  }
  if (!tags.p) {
    return { status: 'FAIL', ...base, record, reason: 'The DKIM public key is empty, so the key is missing or revoked.' };
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(tags.p)) {
    return { status: 'FAIL', ...base, record, reason: 'The DKIM public key is not valid base64.' };
  }

  let key;
  try {
    key = crypto.createPublicKey({ key: Buffer.from(tags.p, 'base64'), format: 'der', type: 'spki' });
  } catch (err) {
    return { status: 'FAIL', ...base, record, reason: 'The DKIM public key could not be parsed as an SPKI key.' };
  }
  if (key.asymmetricKeyType !== 'rsa') {
    return { status: 'FAIL', ...base, record, keyAlgorithm: key.asymmetricKeyType, reason: `The key is ${key.asymmetricKeyType}, not RSA.` };
  }

  const bits = key.asymmetricKeyDetails.modulusLength;
  const details = { ...base, record, keyAlgorithm: 'RSA', keyBits: bits };
  if (bits < MIN_RSA_BITS) {
    return { status: 'FAIL', ...details, reason: `The RSA key is ${bits} bits, below the ${MIN_RSA_BITS}-bit minimum.` };
  }
  return { status: 'PASS', ...details, reason: `Valid RSA key of ${bits} bits.` };
}

module.exports = { checkDkim, SELECTOR, MIN_RSA_BITS };
