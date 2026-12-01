// Tests for the Server Readiness Checker backend (netlify/lib). Uses mocked DNS and TLS; no live lookups.
const crypto = require('crypto');
const path = require('path');
const L = p => require(path.join(__dirname, '..', 'netlify', 'lib', p));
const { parseEntries, parseLine, isPublicIp } = L('validate.js');
const { checkRdns } = L('checks/rdns.js');
const { checkSsl } = L('checks/ssl.js');
const { checkWildcardSpf } = L('checks/wildcard-spf.js');
const { checkSpf, ipInSpec } = L('checks/spf.js');
const { checkDkim } = L('checks/dkim.js');
const { checkEntry, checkAll, failedEntries, summarize } = L('readiness.js');
const { mapPool } = L('dns-utils.js');

const results = [];
const check = (name, cond, detail) => results.push((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' -> ' + JSON.stringify(detail)));
const NOW = new Date('2026-12-01T00:00:00Z');
const IP = '109.228.51.148', DOMAIN = 'example.com', LABEL = 'rtfixed';

// Mock resolver: records missing from the db behave like real DNS (ENODATA or ENOTFOUND).
function mockDns(db = {}) {
  const fail = code => Object.assign(new Error(code), { code });
  const get = (map, key, code = 'ENODATA') => {
    if (!map || !(key in map)) throw fail(code);
    const v = map[key];
    if (v instanceof Error) throw v;
    return v;
  };
  return {
    reverse: async ip => get(db.ptr, ip, 'ENOTFOUND'),
    resolve4: async h => get(db.a, h),
    resolve6: async h => get(db.aaaa, h),
    resolveTxt: async n => get(db.txt, n, 'ENOTFOUND'),
    resolveMx: async h => get(db.mx, h),
  };
}
const cert = (domain, { from = '2025-01-01', to = '2030-01-01', san = domain, issuer = 'Test CA' } = {}) =>
  ({ subject: { CN: domain }, subjectaltname: `DNS:${san}`, issuer: { O: issuer }, valid_from: from, valid_to: to });
const connectOk = c => async () => ({ cert: c, authorized: true, authorizationError: null });
const connectFail = code => async () => { throw Object.assign(new Error('refused'), { code }); };
const dkimRecord = bits => {
  const { publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: bits });
  return `v=DKIM1; k=rsa; p=${publicKey.export({ type: 'spki', format: 'der' }).toString('base64')}`;
};
const spfWorld = (rootRec, subRec = rootRec) => {
  const txt = { [DOMAIN]: [[rootRec]] };
  if (subRec !== null) txt[`${LABEL}.${DOMAIN}`] = [[subRec]];
  return mockDns({ txt });
};
// DNS data under which all four checks pass for one IP/DOMAIN pair.
function worldFor(ip, domain, bits) {
  return {
    ptr: { [ip]: [`mail.${domain}`] },
    a: { [`mail.${domain}`]: [ip] },
    txt: {
      [domain]: [[`v=spf1 ip4:${ip} include:_spf.google.com -all`]],
      [`${LABEL}.${domain}`]: [[`v=spf1 ip4:${ip} include:_spf.google.com -all`]],
      [`selector1._domainkey.${domain}`]: [[dkimRecord(bits)]],
    },
  };
}
function mergeDb(...dbs) {
  const out = { ptr: {}, a: {}, txt: {} };
  for (const db of dbs) for (const k of ['ptr', 'a', 'txt']) Object.assign(out[k], db[k]);
  return out;
}
function passingWorld(bits = 2048) { return mockDns(worldFor(IP, DOMAIN, bits)); }
// TLS mock returns the certificate for the requested domain, as a real server would.
const sameCertFor = (ip, domain) => Promise.resolve({ cert: cert(domain), authorized: true, authorizationError: null });
const deps = (dns, connectTls = sameCertFor) => ({ dns, connectTls, randomLabel: LABEL });

async function run() {
  // ---- input validation ----
  const p = parseEntries('109.228.51.148/legalprofessionalindia.com\n\n  109.228.51.219/marketinghany.com  \r\n');
  check('V1 valid lines parsed, blanks ignored, whitespace trimmed', p.validCount === 2 && p.entries[1].domain === 'marketinghany.com', p);
  const bad = parseEntries('no-slash.com\n999.1.1.1/a.com\n127.0.0.1/a.com\n10.1.2.3/a.com\n109.228.51.148/not_a_domain\n109.228.51.148/localhost');
  check('V2 invalid lines reported with reasons', bad.invalidCount === 6 && bad.entries.length === 0, bad.invalid);
  check('V2b private and loopback addresses rejected (SSRF)', bad.invalid.filter(i => /Private or reserved/.test(i.error)).length === 2, bad.invalid);
  const dup = parseEntries('109.228.51.148/Example.com\n109.228.51.148/example.com.\n109.228.51.148/example.com');
  check('V3 duplicates detected case-insensitively', dup.validCount === 1 && dup.duplicates.length === 2, dup);
  check('V4 public addresses allowed, private rejected', isPublicIp('109.228.51.148') && !isPublicIp('10.0.0.1') && !isPublicIp('::1') && isPublicIp('2a02:4780::1'), '');

  // ---- input formats: all four must produce the same { ip, domain } ----
  const FOUR4 = ['109.228.51.148/legalprofessionalindia.com', '109.228.51.148,legalprofessionalindia.com',
    'legalprofessionalindia.com,109.228.51.148', 'legalprofessionalindia.com/109.228.51.148'];
  const same4 = FOUR4.map(x => parseLine(x));
  check('F1 four IPv4 formats produce identical { ip, domain }',
    same4.every(p => p.ok && p.ip === '109.228.51.148' && p.domain === 'legalprofessionalindia.com'), same4);
  const FOUR6 = ['2a02:4780::1/example.com', '2a02:4780::1,example.com', 'example.com,2a02:4780::1', 'example.com/2a02:4780::1'];
  const same6 = FOUR6.map(x => parseLine(x));
  check('F2 four IPv6 formats produce identical { ip, domain }',
    same6.every(p => p.ok && p.ip === '2a02:4780::1' && p.domain === 'example.com'), same6);
  const spaced = parseLine('   example.com  ,   109.228.51.148   ');
  check('F3 whitespace around both values is trimmed', spaced.ok && spaced.ip === '109.228.51.148' && spaced.domain === 'example.com', spaced);
  const dotted = parseLine('Example.COM./109.228.51.148');
  check('F4 domain is lowercased and a trailing dot removed', dotted.ok && dotted.domain === 'example.com', dotted);
  const mixed = parseEntries('109.228.51.148/a.com\n\n  a.com,109.228.51.148  \n\nlegal.com,109.228.51.219\n');
  check('F5 mixed formats in one paste: empty lines skipped, duplicate across formats detected',
    mixed.validCount === 2 && mixed.duplicates.length === 1 && mixed.duplicates[0].lineNo === 3, mixed);
  const bad4 = parseEntries('109.228.51.148,109.228.51.149\na.com,b.com\n109.228.51.148/a.com/x\n999.1.1.1,a.com\nlocalhost,109.228.51.148\n10.0.0.5,a.com\n');
  const msgs = bad4.invalid.map(i => i.error).join(' | ');
  check('F6 invalid lines reported with reasons: two IPs, two domains, two separators, bad IP, bad domain, private IP',
    bad4.invalidCount === 6 && /Both values are IP/.test(msgs) && /Neither value is an IP/.test(msgs) && /Expected IP\/DOMAIN/.test(msgs)
    && /Invalid IP address "999.1.1.1"/.test(msgs) && /Invalid domain name "localhost"/.test(msgs) && /Private or reserved/.test(msgs), bad4.invalid);
  check('F7 a valid IP in the wrong place is still detected by shape', parseLine('legal.com/109.228.51.148').ok, '');

  // ---- check A: rDNS ----
  const rOk = await checkRdns(IP, mockDns({ ptr: { [IP]: ['mail.example.com'] }, a: { 'mail.example.com': [IP] } }));
  check('R1 PTR resolves back to the IP: PASS', rOk.status === 'PASS' && rOk.ptr[0] === 'mail.example.com' && rOk.resolved.includes(IP), rOk);
  const rNone = await checkRdns(IP, mockDns({}));
  check('R2 missing PTR: FAIL with reason', rNone.status === 'FAIL' && /No PTR/.test(rNone.reason), rNone);
  const rWrong = await checkRdns(IP, mockDns({ ptr: { [IP]: ['mail.example.com'] }, a: { 'mail.example.com': ['203.0.113.9'] } }));
  check('R3 PTR hostname resolves to another IP: FAIL', rWrong.status === 'FAIL' && /other addresses/.test(rWrong.reason), rWrong);
  const rNoRes = await checkRdns(IP, mockDns({ ptr: { [IP]: ['gone.example.com'] } }));
  check('R4 PTR hostname does not resolve: FAIL', rNoRes.status === 'FAIL' && /does not resolve/.test(rNoRes.reason), rNoRes);

  // ---- check B: SSL ----
  const sOk = await checkSsl(IP, DOMAIN, connectOk(cert(DOMAIN)), NOW);
  check('S1 trusted, valid, matching: PASS with details', sOk.status === 'PASS' && sOk.issuer === 'Test CA' && sOk.san[0] === DOMAIN && sOk.remainingDays > 0, sOk);
  const sMis = await checkSsl(IP, DOMAIN, connectOk(cert(DOMAIN, { san: 'other.net' })), NOW);
  check('S2 hostname mismatch: FAIL', sMis.status === 'FAIL' && /Hostname mismatch/.test(sMis.reason), sMis);
  const sExp = await checkSsl(IP, DOMAIN, connectOk(cert(DOMAIN, { to: '2026-06-01' })), NOW);
  check('S3 expired certificate: FAIL', sExp.status === 'FAIL' && /expired/.test(sExp.reason) && sExp.remainingDays < 0, sExp);
  const sUntrusted = await checkSsl(IP, DOMAIN, async () => ({ cert: cert(DOMAIN), authorized: false, authorizationError: 'SELF_SIGNED_CERT_IN_CHAIN' }), NOW);
  check('S4 untrusted chain: FAIL with the trust error', sUntrusted.status === 'FAIL' && /not trusted.*SELF_SIGNED/.test(sUntrusted.reason), sUntrusted);
  const sConn = await checkSsl(IP, DOMAIN, connectFail('ECONNREFUSED'), NOW);
  check('S5 connection failure: FAIL, not a crash', sConn.status === 'FAIL' && /ECONNREFUSED/.test(sConn.reason), sConn);

  // ---- check C: wildcard SPF (three mandatory requirements on the generated subdomain) ----
  const GOOGLE = 'include:_spf.google.com';
  const OUTLOOK = 'include:spf.protection.outlook.com';
  const GOOD = `v=spf1 ip4:${IP} ${GOOGLE} -all`;
  const ROOT_EXTRA = `v=spf1 ip4:${IP} ${OUTLOOK} ${GOOGLE} -all`;
  // Root record is set separately; the subdomain records are the list given (one entry per TXT record).
  const wildSub = (records, root = ROOT_EXTRA) => {
    const txt = { [DOMAIN]: [[root]] };
    if (records) txt[`${LABEL}.${DOMAIN}`] = records.map(r => [r]);
    return mockDns({ txt });
  };
  const wild = (dns) => checkWildcardSpf(IP, DOMAIN, dns, LABEL);

  // Spec example: root has extra mechanisms, subdomain meets all three requirements -> PASS.
  const w1 = await wild(wildSub([GOOD]));
  check('W1 spec example: root has extra includes, subdomain meets the three requirements -> PASS',
    w1.status === 'PASS' && w1.requirements.ip && w1.requirements.include && w1.requirements.all, w1);
  check('W2 root record is not compared: a different root policy still passes',
    (await wild(wildSub([GOOD], 'v=spf1 ip4:203.0.113.1 ~all'))).status === 'PASS', '');
  check('W3 additional mechanisms on the subdomain do not cause a failure',
    (await wild(wildSub([`v=spf1 ip4:${IP} ${OUTLOOK} ${GOOGLE} -all`]))).status === 'PASS', '');

  // Requirement 1: ip4 matching the assigned IP, exactly
  const r1a = await wild(wildSub(['v=spf1 include:_spf.google.com -all']));
  check('W4 missing ip4: FAIL, Requirement 1 named', r1a.status === 'FAIL' && /Requirement 1 failed/.test(r1a.reason) && !/Requirement [23] failed/.test(r1a.reason), r1a.reason);
  const r1b = await wild(wildSub([`v=spf1 ip4:109.228.51.149 ${GOOGLE} -all`]));
  check('W5 ip4 for a different IP: FAIL, Requirement 1 named', r1b.status === 'FAIL' && /Requirement 1 failed/.test(r1b.reason), r1b.reason);
  const r1c = await wild(wildSub([`v=spf1 ip4:109.228.51.0/24 ${GOOGLE} -all`]));
  check('W6 ip4 as a CIDR range instead of the exact IP: FAIL, Requirement 1', r1c.status === 'FAIL' && /Requirement 1 failed/.test(r1c.reason), r1c.reason);
  const r1d = await wild(wildSub([`v=spf1 -ip4:${IP} ${GOOGLE} -all`]));
  check('W7 ip4 with a deny qualifier: FAIL, Requirement 1', r1d.status === 'FAIL' && /Requirement 1 failed/.test(r1d.reason), r1d.reason);

  // Requirement 2: include:_spf.google.com
  const r2a = await wild(wildSub([`v=spf1 ip4:${IP} ${OUTLOOK} -all`]));
  check('W8 missing Google include: FAIL, Requirement 2 named', r2a.status === 'FAIL' && /Requirement 2 failed/.test(r2a.reason) && !/Requirement 1 failed/.test(r2a.reason), r2a.reason);
  const r2b = await wild(wildSub([`v=spf1 ip4:${IP} include:_spf.google.com.evil.example -all`]));
  check('W9 look-alike include domain: FAIL, Requirement 2 named', r2b.status === 'FAIL' && /Requirement 2 failed/.test(r2b.reason), r2b.reason);
  const r2c = await wild(wildSub([`v=spf1 ip4:${IP} -include:_spf.google.com -all`]));
  check('W10 include with a deny qualifier: FAIL, Requirement 2', r2c.status === 'FAIL' && /Requirement 2 failed/.test(r2c.reason), r2c.reason);

  // Requirement 3: -all as an actual mechanism
  const r3a = await wild(wildSub([`v=spf1 ip4:${IP} ${GOOGLE} ~all`]));
  check('W11 ~all instead of -all: FAIL, Requirement 3 names ~all', r3a.status === 'FAIL' && /Requirement 3 failed.*~all/.test(r3a.reason), r3a.reason);
  const r3b = await wild(wildSub([`v=spf1 ip4:${IP} ${GOOGLE} ?all`]));
  check('W12 ?all instead of -all: FAIL, Requirement 3', r3b.status === 'FAIL' && /Requirement 3 failed/.test(r3b.reason), r3b.reason);
  const r3c = await wild(wildSub([`v=spf1 ip4:${IP} ${GOOGLE} exp=warn.example-all`]));
  check('W13 "-all" only inside a modifier, not a mechanism: FAIL, Requirement 3', r3c.status === 'FAIL' && /Requirement 3 failed/.test(r3c.reason), r3c.reason);
  const r3d = await wild(wildSub([`v=spf1 ip4:${IP} ${GOOGLE} redirect=_spf.example.com`]));
  check('W14 no all mechanism and no -all: FAIL, Requirement 3', r3d.status === 'FAIL' && /Requirement 3 failed/.test(r3d.reason), r3d.reason);

  // Several requirements missing at once are all reported
  const many = await wild(wildSub(['v=spf1 -all']));
  check('W15 several requirements missing: FAIL lists Requirements 1 and 2, not 3', many.status === 'FAIL' && /Requirement 1 failed/.test(many.reason) && /Requirement 2 failed/.test(many.reason) && !/Requirement 3 failed/.test(many.reason), many.reason);

  // Record-level failures
  check('W16 subdomain has no SPF record: FAIL', (await wild(wildSub(null))).status === 'FAIL', '');
  const multi = await wild(wildSub([GOOD, 'v=spf1 -all']));
  check('W17 multiple SPF records on the subdomain: FAIL', multi.status === 'FAIL' && /SPF records/.test(multi.reason), multi.reason);
  const errDns = { ...wildSub([GOOD]), resolveTxt: async n => { if (n === DOMAIN) return [[ROOT_EXTRA]]; throw Object.assign(new Error('t'), { code: 'ETIMEOUT' }); } };
  const timeout = await wild(errDns);
  check('W18 DNS error on the subdomain: FAIL with the error', timeout.status === 'FAIL' && /ETIMEOUT/.test(timeout.reason), timeout.reason);
  const malformed = await wild(wildSub([`v=spf1 ip4:${IP} ${GOOGLE} bad$term -all`]));
  check('W19 malformed SPF term: FAIL, reported as malformed', malformed.status === 'FAIL' && /malformed/.test(malformed.reason), malformed.reason);
  const v6 = await checkWildcardSpf('2001:db8::5', DOMAIN, wildSub(['v=spf1 ip6:2001:db8::5 include:_spf.google.com -all']), LABEL);
  check('W20 IPv6 address uses ip6 and passes', v6.status === 'PASS', v6.reason);

  check('P10 ipInSpec: CIDR and IPv6 matching', ipInSpec('109.228.51.200', '109.228.51.0/24') && !ipInSpec('109.228.52.1', '109.228.51.0/24') && ipInSpec('2001:db8::5', '2001:db8::/32') && !ipInSpec('109.228.51.1', '2001:db8::/32'), '');

  // ---- check D: DKIM ----
  const dOk = await checkDkim(DOMAIN, mockDns({ txt: { [`selector1._domainkey.${DOMAIN}`]: [[dkimRecord(2048)]] } }));
  check('K1 RSA 2048 key: PASS with bits reported', dOk.status === 'PASS' && dOk.keyBits === 2048 && dOk.keyAlgorithm === 'RSA', dOk);
  const d1024 = await checkDkim(DOMAIN, mockDns({ txt: { [`selector1._domainkey.${DOMAIN}`]: [[dkimRecord(1024)]] } }));
  check('K2 RSA 1024 key: FAIL, below 2048', d1024.status === 'FAIL' && d1024.keyBits === 1024 && /below/.test(d1024.reason), d1024);
  const dMissing = await checkDkim(DOMAIN, mockDns({}));
  check('K3 missing record: FAIL', dMissing.status === 'FAIL' && /No DKIM record/.test(dMissing.reason), dMissing);
  const dBad = await checkDkim(DOMAIN, mockDns({ txt: { [`selector1._domainkey.${DOMAIN}`]: [['v=DKIM1; k=rsa; p=not*base64!']] } }));
  check('K4 invalid key data: FAIL', dBad.status === 'FAIL' && /base64/.test(dBad.reason), dBad);
  const dAlg = await checkDkim(DOMAIN, mockDns({ txt: { [`selector1._domainkey.${DOMAIN}`]: [['v=DKIM1; k=ed25519; p=AAAA']] } }));
  check('K5 unsupported key algorithm: FAIL', dAlg.status === 'FAIL' && /ed25519/.test(dAlg.reason), dAlg);
  const dRev = await checkDkim(DOMAIN, mockDns({ txt: { [`selector1._domainkey.${DOMAIN}`]: [['v=DKIM1; k=rsa; p=']] } }));
  check('K6 empty key (revoked): FAIL', dRev.status === 'FAIL' && /revoked/.test(dRev.reason), dRev);
  const dSyn = await checkDkim(DOMAIN, mockDns({ txt: { [`selector1._domainkey.${DOMAIN}`]: [['v=DKIM1; k=rsa p=AAAA']] } }));
  check('K7 malformed tag: FAIL', dSyn.status === 'FAIL' && /Malformed DKIM tag/.test(dSyn.reason), dSyn);

  // ---- overall readiness and partial failures ----
  const all = await checkEntry({ ip: IP, domain: DOMAIN }, deps(passingWorld()));
  check('O1 all four checks pass: READY', all.overall === 'READY' && Object.values(all.checks).every(c => c.status === 'PASS'), all.checks);
  const one = await checkEntry({ ip: IP, domain: DOMAIN }, deps(passingWorld(1024)));
  check('O2 one failing check: NOT READY, others still reported', one.overall === 'NOT READY' && one.checks.rdns.status === 'PASS' && one.checks.dkim.status === 'FAIL', one.checks);
  const crash = await checkEntry({ ip: IP, domain: DOMAIN }, { dns: passingWorld(), connectTls: () => { throw new Error('boom'); }, randomLabel: LABEL });
  check('O3 a check that throws does not stop the others', crash.checks.ssl.status === 'FAIL' && crash.checks.rdns.status === 'PASS' && crash.checks.dkim.status === 'PASS' && crash.overall === 'NOT READY', crash.checks.ssl);
  const hang = await checkEntry({ ip: IP, domain: DOMAIN }, { dns: passingWorld(), connectTls: () => new Promise(() => {}), randomLabel: LABEL }, { timeoutMs: 50 });
  check('O4 a hanging check times out, others complete', hang.checks.ssl.status === 'FAIL' && /timed out/.test(hang.checks.ssl.reason) && hang.checks.spf.status === 'PASS', hang.checks.ssl);

  // ---- retry, summary, concurrency ----
  const batch = [{ ip: IP, domain: DOMAIN }, { ip: '109.228.51.219', domain: 'marketinghany.com' }];
  const first = await checkAll(batch, deps(passingWorld(1024)), { concurrency: 2 });
  const failed = failedEntries(first);
  check('O5 retry selects only entries that are not READY', failed.length === 2 && failed[0].domain === DOMAIN, failed);
  const fixedDb = mergeDb(worldFor(IP, DOMAIN, 2048), worldFor('109.228.51.219', 'marketinghany.com', 2048));
  const retried = await checkAll(failed, deps(mockDns(fixedDb)), { concurrency: 2 });
  check('O6 retry after a fix: READY', retried.every(r => r.overall === 'READY'), retried.map(r => r.overall));
  const s1 = summarize([all, one]);
  check('O7 summary counts READY, failed entries and checks', s1.total === 2 && s1.ready === 1 && s1.failed === 1 && s1.checksPassed === 7 && s1.checksFailed === 1 && s1.overall === 'NOT READY', s1);
  check('O8 summary is READY only when every entry is ready', summarize([all, all]).overall === 'READY' && summarize([]).overall === 'NOT READY', '');
  let inFlight = 0, peak = 0;
  await mapPool(Array.from({ length: 12 }, (_, i) => i), 3, async () => {
    inFlight++; peak = Math.max(peak, inFlight);
    await new Promise(r => setTimeout(r, 5));
    inFlight--;
  });
  check('O9 concurrency never exceeds the limit (peak 3)', peak === 3, peak);
  const ordered = await mapPool([1, 2, 3, 4], 2, async x => { await new Promise(r => setTimeout(r, (5 - x) * 3)); return x * 10; });
  check('O10 results keep input order', JSON.stringify(ordered) === '[10,20,30,40]', ordered);
}

run().then(() => {
  console.log(results.join('\n'));
  console.log('FAILS: ' + results.filter(x => x.startsWith('FAIL')).length + ' of ' + results.length);
}).catch(e => { console.log(results.join('\n')); console.log('CRASH', e.stack || e); console.log('FAILS: 1 of 1'); });
