// Check A: forward-confirmed reverse DNS.
// PTR(ip) -> hostname -> A/AAAA(hostname) must include the original ip.
const { isNoData } = require('../dns-utils');

async function resolveAddresses(host, dns) {
  const out = [];
  for (const fn of [dns.resolve4, dns.resolve6]) {
    try {
      out.push(...(await fn.call(dns, host)));
    } catch (err) {
      if (!isNoData(err)) throw err;
    }
  }
  return out;
}

async function checkRdns(ip, dns) {
  let ptr;
  try {
    ptr = await dns.reverse(ip);
  } catch (err) {
    if (isNoData(err)) {
      return { status: 'FAIL', ptr: [], resolved: [], reason: 'No PTR record exists for this IP.' };
    }
    return { status: 'FAIL', ptr: [], resolved: [], reason: `PTR lookup failed: ${err.code || err.message}` };
  }
  if (!ptr || ptr.length === 0) {
    return { status: 'FAIL', ptr: [], resolved: [], reason: 'No PTR record exists for this IP.' };
  }

  const resolved = [];
  const matchedHosts = [];
  for (const host of ptr) {
    let addrs;
    try {
      addrs = await resolveAddresses(host, dns);
    } catch (err) {
      return { status: 'FAIL', ptr, resolved, reason: `Lookup of PTR hostname ${host} failed: ${err.code || err.message}` };
    }
    resolved.push(...addrs);
    if (addrs.some(a => a.toLowerCase() === ip.toLowerCase())) matchedHosts.push(host);
  }

  if (matchedHosts.length > 0) {
    return { status: 'PASS', ptr, resolved: [...new Set(resolved)], reason: `${matchedHosts[0]} resolves back to ${ip}.` };
  }
  if (resolved.length === 0) {
    return { status: 'FAIL', ptr, resolved, reason: `PTR hostname ${ptr.join(', ')} does not resolve to any address.` };
  }
  return { status: 'FAIL', ptr, resolved: [...new Set(resolved)], reason: `PTR hostname ${ptr.join(', ')} resolves to other addresses, not ${ip}.` };
}

module.exports = { checkRdns };
