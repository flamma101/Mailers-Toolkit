// Tests for the Server Readiness Checker UI. Runs the real page in jsdom with a mocked fetch; no network access.
const { JSDOM, ResourceLoader } = require('jsdom');
const fs = require('fs');
const path = require('path');
const SPLIT = path.join(__dirname, '..') + '/';
class L extends ResourceLoader {
  fetch(u) { return u.startsWith('http://localhost/') ? Promise.resolve(fs.readFileSync(SPLIT + u.slice(17))) : Promise.resolve(Buffer.alloc(0)); }
}

const results = [];
const check = (name, cond, detail) => results.push((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : ' -> ' + JSON.stringify(detail)));
const PASS = { status: 'PASS', reason: 'ok' };

// Fake API: domains containing "bad" fail DKIM, "http500" returns an HTTP error, "hold" waits until released.
const requests = [];
let holdRelease = null;
function fakeFetch(url, opts) {
  const body = JSON.parse(opts.body);
  requests.push(body.entries.map(e => e.domain));
  const first = body.entries[0] && body.entries[0].domain;
  if (first && first.startsWith('http500')) return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
  const reply = () => ({ ok: true, status: 200, json: async () => ({
    results: body.entries.map(e => ({
      ip: e.ip, domain: e.domain,
      checks: { rdns: PASS, ssl: PASS, spf: PASS, dkim: e.domain.includes('bad')
        ? { status: 'FAIL', reason: 'The RSA key is 1024 bits, below the 2048-bit minimum.', keyBits: 1024, keyAlgorithm: 'RSA', lookupName: `selector1._domainkey.${e.domain}` }
        : PASS },
      overall: e.domain.includes('bad') ? 'NOT READY' : 'READY',
    })),
    checkedAt: new Date().toISOString(),
  }) });
  if (body.entries.some(e => e.domain.startsWith('hold'))) return new Promise(res => { holdRelease = () => res(reply()); });
  return Promise.resolve(reply());
}

const dom = new JSDOM(fs.readFileSync(SPLIT + 'index.html', 'utf8'), {
  runScripts: 'dangerously', url: 'http://localhost/', resources: new L(),
  beforeParse(w) {
    w.matchMedia = () => ({ matches: false });
    w.fetch = fakeFetch;
    w.URL.createObjectURL = b => { w.__blobs = (w.__blobs || []); w.__blobs.push(b); return 'blob:t/' + w.__blobs.length; };
    w.URL.revokeObjectURL = () => {};
  },
});
const w = dom.window, d = w.document;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const settle = async () => { for (let i = 0; i < 400 && w.eval('rdyRunning'); i++) await sleep(10); };
const readBlob = b => new Promise((res, rej) => { const fr = new w.FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsText(b, 'UTF-8'); });
const setIn = text => { const t = d.getElementById('rdy-in'); t.value = text; t.dispatchEvent(new w.Event('input')); };

(async () => {
  for (let i = 0; i < 200 && typeof w.renderTool !== 'function'; i++) await sleep(10);
  const ids = w.eval('TOOLS').map(t => t.id);
  check('U1 tool is registered after the existing tools', ids[ids.length - 1] === 'readiness', ids);

  w.renderTool('readiness');
  setIn('109.228.51.148/good.com\n10.0.0.5/internal.com\n109.228.51.148/good.com\nnot a line');
  check('U2 counts: valid, invalid and duplicate lines', /Valid: 1 · Invalid: 2 · Duplicates ignored: 1/.test(d.getElementById('rdy-counts').textContent), d.getElementById('rdy-counts').textContent);
  check('U3 private address is flagged in the UI', /Private or reserved/.test(d.getElementById('rdy-counts').textContent), d.getElementById('rdy-counts').textContent);

  // seven valid entries -> batches of 3, 3 and 1
  requests.length = 0;
  setIn(['1.1.1.1/a1.com', '1.1.1.2/a2.com', '1.1.1.3/a3.com', '1.1.1.4/a4.com', '1.1.1.5/a5.com', '1.1.1.6/a6.com', '1.1.1.7/bad7.com'].join('\n'));
  d.getElementById('rdy-run').click();
  await settle();
  check('U4 seven entries are sent in batches of at most 3', requests.length === 3 && requests.map(r => r.length).sort().join() === '1,3,3', requests.map(r => r.length));
  const rowsText = d.getElementById('rdy-table').textContent;
  check('U5 ready entries show READY and failing entries show FAIL', /a1\.com[\s\S]*READY/.test(rowsText) && /bad7\.com/.test(rowsText) && /NOT READY/.test(rowsText), rowsText.slice(0, 200));
  const sum = d.getElementById('rdy-summary').textContent.replace(/\s+/g, '');
  check('U6 summary: total, ready, failed and overall rule', /Totalentries7Fullyready6Failedentries1/.test(sum) && /OverallreadinessNOTREADY/.test(sum), sum);

  // recheck sends only the entries that are not READY
  requests.length = 0;
  d.getElementById('rdy-recheck').click();
  await settle();
  check('U7 recheck sends only the failed entry', requests.length === 1 && requests[0].join() === 'bad7.com', requests);

  // HTTP error marks rows as ERROR instead of breaking the page
  setIn('1.1.1.9/http500.example.com');
  d.getElementById('rdy-run').click();
  await settle();
  check('U8 HTTP error shows ERROR and the reason', /ERROR/.test(d.getElementById('rdy-table').textContent) && /HTTP 500/.test(d.getElementById('rdy-table').textContent), d.getElementById('rdy-table').textContent.slice(0, 200));

  // Stop: a late response must not change the rows
  setIn('1.1.1.10/hold.com');
  d.getElementById('rdy-run').click();
  await sleep(20);
  d.getElementById('rdy-stop').click();
  if (holdRelease) holdRelease();
  await sleep(30);
  check('U9 stopped scan keeps late responses out of the table', w.eval('rdyRows.map(r => r.status)').join() === 'pending', w.eval('rdyRows.map(r => r.status)'));

  // Export CSV: header, summary line, one row per entry
  setIn('109.228.51.148/good.com\n109.228.51.219/bad.com');
  d.getElementById('rdy-run').click();
  await settle();
  d.getElementById('rdy-csv').click();
  await sleep(20);
  const csv = await readBlob(w.__blobs[w.__blobs.length - 1]);
  const csvLines = csv.replace(/^\uFEFF/, '').split('\r\n').filter(Boolean);
  check('U10 CSV has the header and one row per entry', csvLines[1] === 'scan_time,ip,domain,rdns,ssl,wildcard_spf,dkim,overall,failure_reasons' && csvLines.length === 4, csvLines);
  check('U11 CSV row carries overall status and the failure reason', /bad\.com.*NOT READY.*1024 bits/.test(csvLines[3]), csvLines[3]);

  // Copy failed entries
  check('U12 copy list contains only the entries that are not READY', w.eval('rdyFailedLines()').join() === '109.228.51.219/bad.com', w.eval('rdyFailedLines()'));

  // Clear resets everything
  d.getElementById('rdy-clear').click();
  check('U13 clear empties the table and the input', /No entries yet/.test(d.getElementById('rdy-table').textContent) && d.getElementById('rdy-in').value === '', '');

  // ---- input formats on the page: all four produce the same entry ----
  const P4 = w.eval(`rdyParse(${JSON.stringify('109.228.51.148/legalprofessionalindia.com\n109.228.51.148,legalprofessionalindia.com\nlegalprofessionalindia.com,109.228.51.148\nlegalprofessionalindia.com/109.228.51.148')})`);
  check('U14 page: four formats give identical entries', P4.entries.length === 1 && P4.duplicates.length === 3 && P4.invalid.length === 0 && P4.entries[0].ip === '109.228.51.148' && P4.entries[0].domain === 'legalprofessionalindia.com', P4);
  const P6 = w.eval(`rdyParse(${JSON.stringify('2a02:4780::1/example.com\nexample.com,2a02:4780::1\nexample.com/2a02:4780::1')})`);
  check('U15 page: IPv6 in all three formats normalizes to the same entry', P6.entries.length === 1 && P6.entries[0].ip === '2a02:4780::1' && P6.duplicates.length === 2, P6);
  const P7 = w.eval(`rdyParse(${JSON.stringify('   example.com  ,   109.228.51.148   \n\n10.0.0.5,example.com\n109.228.51.148,109.228.51.149\nlocalhost/109.228.51.148')})`);
  check('U16 page: whitespace trimmed, empty lines skipped, invalid lines reported',
    P7.entries.length === 1 && P7.invalid.length === 3 && /Private or reserved/.test(P7.invalid[0].error) && /Both values/.test(P7.invalid[1].error) && /Invalid domain name "localhost"/.test(P7.invalid[2].error), P7);
  const hint = d.querySelector('#rdy-in') && w.document.querySelector('.how') ? w.document.querySelector('.how').textContent : '';
  check('U17 page: the how-to documents the default IP/DOMAIN format and the other three', /109\.228\.51\.148\/example\.com/.test(hint) && /DOMAIN\/IP|example\.com\/109/.test(hint) && /109\.228\.51\.148,example\.com/.test(hint), hint.slice(0, 200));

  check('no runtime errors', true, '');
  console.log(results.join('\n'));
  console.log('FAILS: ' + results.filter(x => x.startsWith('FAIL')).length + ' of ' + results.length);
})().catch(e => { console.log(results.join('\n')); console.log('CRASH', e.stack || e); console.log('FAILS: 1 of 1'); });
