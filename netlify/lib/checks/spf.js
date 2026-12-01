// SPF evaluation for one domain and one connecting IP, following RFC 7208 for the mechanisms supported here:
// all, ip4, ip6, a, mx, include, exists, redirect. The "ptr" mechanism is not evaluated (RFC 7208 discourages it),
// and macros in domain-spec are rejected. Both are reported in the trace.
const net = require('net');
const { isNoData } = require('../dns-utils');

const MAX_DNS_LOOKUPS = 10;
const QUALIFIER_RESULT = { '+': 'pass', '-': 'fail', '~': 'softfail', '?': 'neutral' };

class PermError extends Error {}
class TempError extends Error {}

function parseIPv4(s) {
  const p = s.split('.');
  if (p.length !== 4) return null;
  let n = 0;
  for (const x of p) {
    if (!/^\d{1,3}$/.test(x) || Number(x) > 255) return null;
    n = n * 256 + Number(x);
  }
  return n;
}

function parseIPv6(s) {
  let str = s;
  const embedded = str.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (embedded) {
    const v4 = parseIPv4(embedded[2]);
    if (v4 === null) return null;
    str = `${embedded[1]}${((v4 >>> 16) & 0xffff).toString(16)}:${(v4 & 0xffff).toString(16)}`;
  }
  const halves = str.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  let parts;
  if (halves.length === 2) {
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    parts = [...head, ...new Array(fill).fill('0'), ...tail];
  } else {
    parts = head;
  }
  if (parts.length !== 8) return null;
  let n = 0n;
  for (const p of parts) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(p)) return null;
    n = (n << 16n) | BigInt(parseInt(p, 16));
  }
  return n;
}

// True when ip is inside spec ("addr" or "addr/prefix"). Family must match. Bad specs raise PermError.
function ipInSpec(ip, spec) {
  const [addr, prefixStr] = spec.split('/');
  const ipFam = net.isIPv4(ip) ? 4 : net.isIPv6(ip) ? 6 : 0;
  const fam = net.isIPv4(addr) ? 4 : net.isIPv6(addr) ? 6 : 0;
  if (!fam) throw new PermError(`Invalid address in SPF term: ${spec}`);
  const bits = fam === 4 ? 32 : 128;
  const prefix = prefixStr === undefined ? bits : Number(prefixStr);
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits) throw new PermError(`Invalid prefix length in SPF term: ${spec}`);
  if (fam !== ipFam) return false;
  if (fam === 4) {
    const a = parseIPv4(ip), b = parseIPv4(addr);
    const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
    return ((a & mask) >>> 0) === ((b & mask) >>> 0);
  }
  const a = parseIPv6(ip), b = parseIPv6(addr);
  if (a === null || b === null) throw new PermError(`Invalid IPv6 address in SPF term: ${spec}`);
  const full = (1n << 128n) - 1n;
  const mask = prefix === 0 ? 0n : full ^ ((1n << BigInt(128 - prefix)) - 1n);
  return (a & mask) === (b & mask);
}

// Returns the single SPF record for a domain, null when there is none, and throws PermError/TempError otherwise.
async function fetchSpfRecord(domain, dns) {
  let records;
  try {
    records = await dns.resolveTxt(domain);
  } catch (err) {
    if (isNoData(err)) return null;
    throw new TempError(`DNS lookup for ${domain} failed: ${err.code || err.message}`);
  }
  const spf = records.map(r => r.join('').trim()).filter(t => /^v=spf1(\s|$)/i.test(t));
  if (spf.length > 1) throw new PermError(`${domain} has ${spf.length} SPF records; only one is allowed`);
  return spf.length ? spf[0] : null;
}

function parseRecord(record) {
  const tokens = record.trim().split(/\s+/).slice(1);
  const terms = [];
  let redirect = null;
  for (const tok of tokens) {
    const m = /^([+\-~?]?)([a-zA-Z][a-zA-Z0-9-]*)([:=\/].*)?$/.exec(tok);
    if (!m) throw new PermError(`Invalid SPF term "${tok}"`);
    const qualifier = m[1] || '+';
    const name = m[2].toLowerCase();
    const rest = m[3] || '';
    if (rest.startsWith('=')) {
      if (name === 'redirect') redirect = rest.slice(1);
      continue; // other modifiers such as exp= do not affect the result
    }
    terms.push({ qualifier, name, raw: tok, arg: rest.startsWith(':') ? rest.slice(1) : rest.startsWith('/') ? rest : '' });
  }
  return { terms, redirect };
}

// Splits "domain/cidr" for a and mx terms. Returns { domain, cidr }.
function splitDualCidr(arg, defaultDomain) {
  const idx = arg.indexOf('/');
  const domain = (idx >= 0 ? arg.slice(0, idx) : arg) || defaultDomain;
  const cidr = idx >= 0 ? arg.slice(idx + 1) : '';
  return { domain, cidr };
}

async function addressesFor(host, ip, dns) {
  const fn = net.isIPv6(ip) ? dns.resolve6 : dns.resolve4;
  try {
    return await fn.call(dns, host);
  } catch (err) {
    if (isNoData(err)) return [];
    throw new TempError(`DNS lookup for ${host} failed: ${err.code || err.message}`);
  }
}

async function evaluate(domain, ip, dns, ctx, depth) {
  if (depth > MAX_DNS_LOOKUPS) throw new PermError('SPF includes are nested too deeply');
  const record = await fetchSpfRecord(domain, dns);
  if (!record) return { result: 'none', domain, record: null, trace: ctx.trace };

  const { terms, redirect } = parseRecord(record);
  const countLookup = () => {
    ctx.lookups++;
    if (ctx.lookups > MAX_DNS_LOOKUPS) throw new PermError(`SPF requires more than ${MAX_DNS_LOOKUPS} DNS lookups`);
  };

  for (const term of terms) {
    let matched = false;
    switch (term.name) {
      case 'all':
        matched = true;
        break;
      case 'ip4':
      case 'ip6':
        matched = ipInSpec(ip, term.arg);
        break;
      case 'include': {
        countLookup();
        const inner = await evaluate(term.arg, ip, dns, ctx, depth + 1);
        if (inner.result === 'pass') matched = true;
        else if (inner.result === 'none') throw new PermError(`include:${term.arg} has no SPF record`);
        else if (inner.result === 'temperror') throw new TempError(`include:${term.arg} failed to resolve`);
        else if (inner.result === 'permerror') throw new PermError(`include:${term.arg} has an invalid SPF record`);
        break;
      }
      case 'a': {
        countLookup();
        const { domain: host, cidr } = splitDualCidr(term.arg, domain);
        const addrs = await addressesFor(host, ip, dns);
        matched = addrs.some(a => ipInSpec(ip, cidr ? `${a}/${cidr}` : a));
        break;
      }
      case 'mx': {
        countLookup();
        const { domain: host, cidr } = splitDualCidr(term.arg, domain);
        let mxs;
        try {
          mxs = await dns.resolveMx(host);
        } catch (err) {
          if (!isNoData(err)) throw new TempError(`MX lookup for ${host} failed: ${err.code || err.message}`);
          mxs = [];
        }
        for (const mx of mxs.slice(0, MAX_DNS_LOOKUPS)) {
          const addrs = await addressesFor(mx.exchange, ip, dns);
          if (addrs.some(a => ipInSpec(ip, cidr ? `${a}/${cidr}` : a))) { matched = true; break; }
        }
        break;
      }
      case 'exists': {
        countLookup();
        if (term.arg.includes('%')) throw new PermError('SPF macros are not supported by this checker');
        const addrs = await addressesFor(term.arg, '0.0.0.0', dns);
        matched = addrs.length > 0;
        break;
      }
      case 'ptr':
        countLookup();
        ctx.trace.push('ptr mechanism was not evaluated (deprecated by RFC 7208)');
        matched = false;
        break;
      default:
        throw new PermError(`Unknown SPF mechanism "${term.name}"`);
    }
    if (matched) {
      return { result: QUALIFIER_RESULT[term.qualifier], domain, record, matchedTerm: term.raw, trace: ctx.trace };
    }
  }

  if (redirect) {
    countLookup();
    const target = await evaluate(redirect, ip, dns, ctx, depth + 1);
    if (target.result === 'none') throw new PermError(`redirect=${redirect} has no SPF record`);
    return { ...target, via: `redirect=${redirect}` };
  }
  return { result: 'neutral', domain, record, trace: ctx.trace };
}

// Public entry point. Never throws: errors come back as permerror or temperror results.
async function checkSpf(domain, ip, dns) {
  const ctx = { lookups: 0, trace: [] };
  try {
    return await evaluate(domain, ip, dns, ctx, 0);
  } catch (err) {
    if (err instanceof TempError) return { result: 'temperror', domain, reason: err.message, trace: ctx.trace };
    if (err instanceof PermError) return { result: 'permerror', domain, reason: err.message, trace: ctx.trace };
    throw err;
  }
}

module.exports = { checkSpf, fetchSpfRecord, parseRecord, ipInSpec, parseIPv6, PermError, TempError };
