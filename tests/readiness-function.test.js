// Tests for the readiness API function (netlify/functions/readiness.js). Mock DNS and TLS; no live lookups.
const path = require('path');
const { createHandler } = require(path.join(__dirname, '..', 'netlify', 'functions', 'readiness.js'));

const results = [];
const check = (name, cond, detail) => results.push((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' -> ' + JSON.stringify(detail)));

// Every lookup fails with ENOTFOUND and is counted, so tests can prove when DNS is (not) used.
function countingDeps() {
  const calls = { n: 0 };
  const fail = () => { calls.n++; return Promise.reject(Object.assign(new Error('nx'), { code: 'ENOTFOUND' })); };
  const dns = { reverse: fail, resolve4: fail, resolve6: fail, resolveTxt: fail, resolveMx: fail };
  return { calls, make: () => ({ dns, connectTls: async () => { calls.n++; throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); }, randomLabel: 'rtfixed' }) };
}
const post = (body, extra = {}) => ({ httpMethod: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), ...extra });
const json = res => JSON.parse(res.body);

async function run() {
  const { calls, make } = countingDeps();
  const handler = createHandler(make);

  const opt = await handler({ httpMethod: 'OPTIONS' });
  check('H1 preflight returns 204 with CORS origin', opt.statusCode === 204 && opt.headers['Access-Control-Allow-Origin'] === 'https://flamma101.github.io', opt);
  const get = await handler({ httpMethod: 'GET' });
  check('H2 GET is refused with 405', get.statusCode === 405, get);
  const bad = await handler(post('{not json'));
  check('H3 invalid JSON returns 400', bad.statusCode === 400 && /JSON/.test(json(bad).error), bad);
  const noList = await handler(post({ items: [] }));
  check('H4 missing entries array returns 400', noList.statusCode === 400, noList);
  const empty = await handler(post({ entries: [] }));
  check('H5 empty entries returns 400', empty.statusCode === 400, empty);
  const four = [1, 2, 3, 4].map(i => ({ ip: `109.228.51.${100 + i}`, domain: `d${i}.com` }));
  const tooMany = await handler(post({ entries: four }));
  check('H6 more than 3 entries returns 413', tooMany.statusCode === 413, tooMany);
  const big = await handler(post({ entries: [{ ip: '109.228.51.1', domain: 'a.com', pad: 'x'.repeat(20000) }] }));
  check('H7 oversized body returns 413', big.statusCode === 413, big.statusCode);

  calls.n = 0;
  const priv = await handler(post({ entries: [{ ip: '10.0.0.5', domain: 'internal.example' }] }));
  check('H8 private IP rejected with 400', priv.statusCode === 400 && json(priv).invalid[0].index === 0, priv);
  check('H9 private IP causes no DNS or TLS activity (SSRF)', calls.n === 0, calls.n);
  const dom = await handler(post({ entries: [{ ip: '109.228.51.148', domain: 'localhost' }] }));
  check('H10 invalid domain rejected before any lookup', dom.statusCode === 400 && calls.n === 0, dom);

  calls.n = 0;
  const ok = await handler(post({ entries: [{ ip: '109.228.51.148', domain: 'example.com' }] }));
  const body = json(ok);
  check('H11 valid entry returns 200 with four checks', ok.statusCode === 200 && body.results.length === 1 && ['rdns', 'ssl', 'spf', 'dkim'].every(k => body.results[0].checks[k]), ok);
  check('H12 failing checks give NOT READY and a summary', body.results[0].overall === 'NOT READY' && body.summary.overall === 'NOT READY' && body.summary.total === 1, body.summary);
  check('H13 response includes a checkedAt timestamp', !Number.isNaN(Date.parse(body.checkedAt)), body.checkedAt);

  const b64 = Buffer.from(JSON.stringify({ entries: [{ ip: '109.228.51.148', domain: 'example.com' }] })).toString('base64');
  const enc = await handler({ httpMethod: 'POST', isBase64Encoded: true, body: b64 });
  check('H14 base64-encoded body is decoded', enc.statusCode === 200, enc.statusCode);

  const fromNetlify = await handler({ httpMethod: 'OPTIONS', headers: { origin: 'https://mailer-toolkit.netlify.app' } });
  check('H16 request from the Netlify site gets its own origin echoed back', fromNetlify.headers['Access-Control-Allow-Origin'] === 'https://mailer-toolkit.netlify.app', fromNetlify.headers);
  const unknown = await handler({ httpMethod: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  check('H17 unknown origin is not echoed back', unknown.headers['Access-Control-Allow-Origin'] !== 'https://evil.example', unknown.headers);
  process.env.ALLOWED_ORIGIN = 'https://example.org';
  const custom = await handler({ httpMethod: 'OPTIONS' });
  check('H15 ALLOWED_ORIGIN environment variable is honored', custom.headers['Access-Control-Allow-Origin'] === 'https://example.org', custom.headers);
  delete process.env.ALLOWED_ORIGIN;
}

run().then(() => {
  console.log(results.join('\n'));
  console.log('FAILS: ' + results.filter(x => x.startsWith('FAIL')).length + ' of ' + results.length);
}).catch(e => { console.log(results.join('\n')); console.log('CRASH', e.stack || e); console.log('FAILS: 1 of 1'); });
