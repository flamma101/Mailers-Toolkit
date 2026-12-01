// Input parsing and validation for "IP/DOMAIN" lines.
// Private, loopback, link-local and other reserved addresses are rejected so the checker cannot be
// pointed at internal networks (SSRF protection).
const net = require('net');

const MAX_ENTRIES = 200;
const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

function isPublicIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 0 || a === 10 || a === 127) return false;          // "this" network, private, loopback
    if (a === 100 && b >= 64 && b <= 127) return false;          // carrier-grade NAT
    if (a === 169 && b === 254) return false;                    // link-local
    if (a === 172 && b >= 16 && b <= 31) return false;           // private
    if (a === 192 && b === 168) return false;                    // private
    if (a === 198 && (b === 18 || b === 19)) return false;       // benchmarking
    if (a >= 224) return false;                                  // multicast and reserved
    return true;
  }
  if (net.isIPv6(ip)) {
    const s = ip.toLowerCase();
    if (s === '::' || s === '::1') return false;                 // unspecified, loopback
    if (/^f[cd]/.test(s)) return false;                          // unique local fc00::/7
    if (/^fe[89ab]/.test(s)) return false;                       // link-local fe80::/10
    if (s.startsWith('ff')) return false;                        // multicast
    if (s.startsWith('::ffff:')) return false;                   // IPv4-mapped; use the IPv4 form instead
    return true;
  }
  return false;
}

function normalizeIp(ip) {
  return net.isIPv6(ip) ? ip.toLowerCase() : ip;
}

function normalizeDomain(domain) {
  return domain.toLowerCase().replace(/\.$/, '');
}

// Looks like an IP by shape (used to tell the two values apart before full validation).
function looksLikeIp(s) {
  return /^[\d.]+$/.test(s) || (s.includes(':') && /^[0-9a-fA-F:.]+$/.test(s));
}

// Parses one line in any of IP/DOMAIN, IP,DOMAIN, DOMAIN,IP or DOMAIN/IP form.
// The IP is detected from its shape, so the order does not matter. Returns { ok: true, ip, domain } or { ok: false, error }.
function parseLine(raw) {
  const line = raw.trim();
  if ((line.match(/[\/,]/g) || []).length !== 1) {
    return { ok: false, error: 'Expected IP/DOMAIN, IP,DOMAIN, DOMAIN,IP or DOMAIN/IP' };
  }
  const sep = line.includes('/') ? '/' : ',';
  const i = line.indexOf(sep);
  const a = line.slice(0, i).trim(), b = line.slice(i + 1).trim();
  const aIp = looksLikeIp(a), bIp = looksLikeIp(b);
  if (aIp && bIp) return { ok: false, error: 'Both values are IP addresses; one of them must be a domain' };
  if (!aIp && !bIp) return { ok: false, error: 'Neither value is an IP address' };
  const ip = aIp ? a : b;
  const domain = normalizeDomain(aIp ? b : a);
  if (!net.isIP(ip)) return { ok: false, error: `Invalid IP address "${ip}"` };
  if (!isPublicIp(ip)) return { ok: false, error: `Private or reserved IP address "${ip}" is not allowed` };
  if (!DOMAIN_RE.test(domain)) return { ok: false, error: `Invalid domain name "${domain}"` };
  return { ok: true, ip: normalizeIp(ip), domain };
}

// Parses pasted text. Empty lines are ignored. Duplicate pairs are reported and not checked twice.
function parseEntries(text) {
  const entries = [], invalid = [], duplicates = [];
  const seen = new Set();
  const lines = String(text || '').split(/\r?\n/);
  lines.forEach((raw, i) => {
    if (!raw.trim()) return;
    const parsed = parseLine(raw);
    if (!parsed.ok) {
      invalid.push({ lineNo: i + 1, line: raw.trim(), error: parsed.error });
      return;
    }
    const key = `${parsed.ip}/${parsed.domain}`;
    if (seen.has(key)) {
      duplicates.push({ lineNo: i + 1, ip: parsed.ip, domain: parsed.domain });
      return;
    }
    seen.add(key);
    entries.push({ ip: parsed.ip, domain: parsed.domain, lineNo: i + 1 });
  });
  return { entries, invalid, duplicates, validCount: entries.length, invalidCount: invalid.length };
}

module.exports = { parseEntries, parseLine, isPublicIp, MAX_ENTRIES };
