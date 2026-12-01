// js/tools/readiness.js: Server Readiness Checker (UI). The checks run on the Netlify function.
// Entries are sent in small batches so each API call stays inside Netlify's time limit.
const RDY_API_URL = 'https://mailer-toolkit.netlify.app/.netlify/functions/readiness';
const RDY_BATCH = 3;      // must match MAX_PER_REQUEST in netlify/functions/readiness.js
const RDY_PARALLEL = 2;   // batches in flight at once
const RDY_CHECKS = ['rdns', 'ssl', 'spf', 'dkim'];
const RDY_LABELS = { rdns: 'rDNS', ssl: 'SSL', spf: 'Wildcard SPF', dkim: 'DKIM' };

let rdyRows = [];          // one row per IP/domain pair: { ip, domain, status, result, error }
let rdyScanId = 0;         // incremented by every new scan, Stop and Clear; older responses are ignored
let rdyRunning = false;
let rdyScanAt = '';
let rdyLastBuild = '';     // build marker returned by the API (temporary, shows which backend code answered)

function rdyEsc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Same rules as the server, used for instant feedback. The server validates again before any lookup.
function rdyIsPrivate(ip) {
  if (ip.includes(':')) {
    const s = ip.toLowerCase();
    return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith('ff') || s.startsWith('::ffff:');
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19));
}
function rdyValidIp(ip) {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (v4) return v4.slice(1).every(n => Number(n) <= 255);
  return ip.includes(':') && /^[0-9a-fA-F:.]+$/.test(ip) && ip.split(':').length <= 8;
}

// Accepts IP/DOMAIN (default), IP,DOMAIN, DOMAIN,IP and DOMAIN/IP. The IP is detected from its shape,
// so the order does not matter. Every accepted line becomes the same { ip, domain } pair.
function rdyLooksIp(s) {
  return /^[\d.]+$/.test(s) || (s.includes(':') && /^[0-9a-fA-F:.]+$/.test(s));
}
function rdyParseLine(raw) {
  const line = raw.trim();
  if ((line.match(/[\/,]/g) || []).length !== 1) {
    return { error: 'Expected IP/DOMAIN, IP,DOMAIN, DOMAIN,IP or DOMAIN/IP' };
  }
  const sep = line.includes('/') ? '/' : ',';
  const i = line.indexOf(sep);
  const a = line.slice(0, i).trim(), b = line.slice(i + 1).trim();
  const aIp = rdyLooksIp(a), bIp = rdyLooksIp(b);
  if (aIp && bIp) return { error: 'Both values are IP addresses; one of them must be a domain' };
  if (!aIp && !bIp) return { error: 'Neither value is an IP address' };
  const ip = aIp ? a : b;
  const domain = (aIp ? b : a).toLowerCase().replace(/\.$/, '');
  if (!rdyValidIp(ip)) return { error: `Invalid IP address "${ip}"` };
  if (rdyIsPrivate(ip)) return { error: `Private or reserved IP address "${ip}" is not allowed` };
  if (!/^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain)) {
    return { error: `Invalid domain name "${domain}"` };
  }
  return { ip: ip.toLowerCase(), domain };
}

function rdyParse(text) {
  const entries = [], invalid = [], duplicates = [], seen = new Set();
  String(text || '').split(/\r?\n/).forEach((raw, i) => {
    if (!raw.trim()) return;
    const parsed = rdyParseLine(raw);
    if (parsed.error) return invalid.push({ lineNo: i + 1, line: raw.trim(), error: parsed.error });
    const key = `${parsed.ip}/${parsed.domain}`;
    if (seen.has(key)) return duplicates.push({ lineNo: i + 1, line: raw.trim() });
    seen.add(key);
    entries.push({ ip: parsed.ip, domain: parsed.domain, status: 'pending', result: null, error: null });
  });
  return { entries, invalid, duplicates };
}

function rdyStatusOf(row, key) {
  if (row.status === 'checking') return 'CHECKING';
  if (row.status === 'error') return 'ERROR';
  if (row.status === 'done') return row.result.checks[key].status;
  return '—';
}
function rdyOverallOf(row) {
  if (row.status === 'checking') return 'CHECKING';
  if (row.status === 'error') return 'ERROR';
  if (row.status === 'done') return row.result.overall;
  return 'NOT CHECKED';
}
function rdyNeedsRecheck(row) {
  return row.status === 'error' || (row.status === 'done' && row.result.overall !== 'READY');
}
function rdyChunk(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}
async function rdyPool(items, limit, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  });
  await Promise.all(workers);
}

async function rdyRun(targets) {
  const id = ++rdyScanId;
  rdyRunning = true;
  rdyScanAt = new Date().toISOString();
  targets.forEach(r => { r.status = 'checking'; r.error = null; });
  rdyRender();
  await rdyPool(rdyChunk(targets, RDY_BATCH), RDY_PARALLEL, async batch => {
    if (id !== rdyScanId) return;
    try {
      const res = await fetch(RDY_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries: batch.map(r => ({ ip: r.ip, domain: r.domain })) }),
      });
      if (!res.ok) throw new Error(`Server returned HTTP ${res.status}`);
      const data = await res.json();
      if (id !== rdyScanId) return;
      rdyLastBuild = data.build || rdyLastBuild;
      rdyRender();
      batch.forEach(r => {
        const hit = (data.results || []).find(x => x.ip === r.ip && x.domain === r.domain);
        if (hit) { r.result = hit; r.status = 'done'; r.error = null; }
        else { r.status = 'error'; r.error = 'No result returned for this entry'; }
      });
    } catch (err) {
      if (id !== rdyScanId) return;
      batch.forEach(r => { r.status = 'error'; r.error = err.message || String(err); });
    }
    rdyRender();
  });
  if (id === rdyScanId) { rdyRunning = false; rdyRender(); }
}

function rdyStop() {
  rdyScanId++;
  rdyRunning = false;
  rdyRows.forEach(r => { if (r.status === 'checking') r.status = 'pending'; });
  rdyRender();
}

function rdyCounts() {
  const total = rdyRows.length;
  const ready = rdyRows.filter(r => r.status === 'done' && r.result.overall === 'READY').length;
  let passed = 0, failed = 0;
  rdyRows.forEach(r => {
    if (r.status !== 'done') return;
    RDY_CHECKS.forEach(k => (r.result.checks[k].status === 'PASS' ? passed++ : failed++));
  });
  const overall = total > 0 && ready === total ? 'READY' : 'NOT READY';
  return { total, ready, failed: total - ready, checksPassed: passed, checksFailed: failed, overall };
}

function rdyFailedLines() {
  return rdyRows.filter(rdyNeedsRecheck).map(r => `${r.ip}/${r.domain}`);
}

function rdyReasonsOf(row) {
  if (row.status === 'error') return [row.error];
  if (row.status !== 'done') return [];
  return RDY_CHECKS.filter(k => row.result.checks[k].status !== 'PASS')
    .map(k => `${RDY_LABELS[k]}: ${row.result.checks[k].reason}`);
}

function rdyReportRows() {
  return rdyRows.map(r => ({
    scanTime: rdyScanAt, ip: r.ip, domain: r.domain,
    rdns: rdyStatusOf(r, 'rdns'), ssl: rdyStatusOf(r, 'ssl'), spf: rdyStatusOf(r, 'spf'), dkim: rdyStatusOf(r, 'dkim'),
    overall: rdyOverallOf(r), reasons: rdyReasonsOf(r),
  }));
}

function rdyDownload(name, text, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

function rdyExport(kind) {
  if (!rdyRows.length) return toast('Nothing to export yet.', 'err');
  const rows = rdyReportRows();
  const stamp = (rdyScanAt || new Date().toISOString()).replace(/[:.]/g, '-');
  if (kind === 'csv') {
    const q = v => { const s = String(v); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const head = ['scan_time', 'ip', 'domain', 'rdns', 'ssl', 'wildcard_spf', 'dkim', 'overall', 'failure_reasons'];
    const body = rows.map(r => [r.scanTime, r.ip, r.domain, r.rdns, r.ssl, r.spf, r.dkim, r.overall, r.reasons.join(' | ')].map(q).join(','));
    const c = rdyCounts();
    const summary = `# Scan ${rdyScanAt} | entries ${c.total} | ready ${c.ready} | failed ${c.failed} | overall ${c.overall}`;
    rdyDownload(`readiness-${stamp}.csv`, '\uFEFF' + [summary.replace(/^# /, ''), head.join(','), ...body].join('\r\n') + '\r\n', 'text/csv;charset=utf-8');
  } else {
    const c = rdyCounts();
    const lines = [
      'Server Readiness Report', `Scan time: ${rdyScanAt}`,
      `Overall readiness: ${c.overall}`,
      `Entries: ${c.total}   Ready: ${c.ready}   Failed: ${c.failed}`,
      `Checks passed: ${c.checksPassed}   Checks failed: ${c.checksFailed}`, '',
    ];
    rows.forEach(r => {
      lines.push(`${r.ip} / ${r.domain}  -> ${r.overall}`);
      lines.push(`  rDNS: ${r.rdns}   SSL: ${r.ssl}   Wildcard SPF: ${r.spf}   DKIM: ${r.dkim}`);
      r.reasons.forEach(x => lines.push(`  - ${x}`));
      lines.push('');
    });
    rdyDownload(`readiness-${stamp}.txt`, lines.join('\r\n'), 'text/plain;charset=utf-8');
  }
  toast(`Exported ${kind.toUpperCase()} report`);
}

function rdyRender() {
  const c = rdyCounts();
  const cls = v => (v === 'PASS' || v === 'READY' ? 'color:var(--accent);font-weight:600' : v === 'FAIL' || v === 'NOT READY' || v === 'ERROR' ? 'color:var(--danger);font-weight:600' : 'color:var(--muted)');
  const cell = (row, k) => `<td style="${cls(rdyStatusOf(row, k))}">${rdyEsc(rdyStatusOf(row, k))}</td>`;
  const body = rdyRows.length ? rdyRows.map((r, i) => {
    const main = `<tr style="border-top:1px solid var(--line)"><td>${rdyEsc(r.ip)}</td><td>${rdyEsc(r.domain)}</td>${RDY_CHECKS.map(k => cell(r, k)).join('')}<td style="${cls(rdyOverallOf(r))}">${rdyEsc(rdyOverallOf(r))}</td></tr>`;
    let detail = '';
    if (r.status === 'done' || r.status === 'error') {
      const lines = r.status === 'error'
        ? `<div style="color:var(--danger)">${rdyEsc(r.error)}</div>`
        : RDY_CHECKS.map(k => {
            const ch = r.result.checks[k];
            const extra = k === 'rdns' ? `<div class="hint">PTR: ${rdyEsc((ch.ptr || []).join(', ') || '—')} · resolves to: ${rdyEsc((ch.resolved || []).join(', ') || '—')}</div>`
              : k === 'ssl' ? `<div class="hint">Issuer: ${rdyEsc(ch.issuer || '—')} · SAN: ${rdyEsc((ch.san || []).join(', ') || '—')} · expires ${rdyEsc((ch.validTo || '').slice(0, 10) || '—')} (${rdyEsc(ch.remainingDays ?? '—')} days left)</div>`
              : k === 'spf' ? `<div class="hint">Generated subdomain: ${rdyEsc(ch.generatedSubdomain || '—')}<br>Root SPF: ${rdyEsc(ch.rootRecord || '—')}<br>Subdomain SPF: ${rdyEsc(ch.subdomainRecord || '—')}</div>` + (ch.diagnostics ? `<div class="hint" style="border-left:3px solid var(--muted);padding-left:6px"><b>Diagnostics (temporary)</b><br>Build: ${rdyEsc(ch.diagnostics.build)}<br>Assigned IP: ${rdyEsc(ch.diagnostics.assignedIp)}<br>Retrieved subdomain record: ${rdyEsc(ch.diagnostics.retrievedSubdomainRecord || '—')}<br>Parsed mechanisms: ${rdyEsc((ch.diagnostics.parsedMechanisms || []).join(' | ') || '—')}<br>IP requirement: ${rdyEsc(ch.diagnostics.ipRequirement || '—')}<br>Google include requirement: ${rdyEsc(ch.diagnostics.googleIncludeRequirement || '—')}<br>-all requirement: ${rdyEsc(ch.diagnostics.allRequirement || '—')}<br>Final SPF result: ${rdyEsc(ch.diagnostics.finalResult || ch.status)}<br>Failure reason: ${rdyEsc(ch.diagnostics.failureReason || 'none')}</div>` : '')
              : `<div class="hint">Record at ${rdyEsc(ch.lookupName || '—')} · ${rdyEsc(ch.keyBits ? ch.keyBits + '-bit ' + ch.keyAlgorithm : 'no key')}</div>`;
            return `<div style="margin:4px 0"><b>${RDY_LABELS[k]}: <span style="${cls(ch.status)}">${rdyEsc(ch.status)}</span></b> ${rdyEsc(ch.reason || '')}${extra}</div>`;
          }).join('');
      detail = `<tr><td colspan="7" style="padding:4px 8px 10px">${lines}</td></tr>`;
    }
    return main + detail;
  }).join('') : `<tr><td colspan="7" class="hint">No entries yet. Paste IP/DOMAIN lines above and click Run All Checks.</td></tr>`;

  const sumCls = c.overall === 'READY' ? 'color:var(--accent)' : 'color:var(--danger)';
  el('rdy-summary').innerHTML = [
    ['Total entries', c.total], ['Fully ready', c.ready], ['Failed entries', c.failed],
    ['Checks passed', c.checksPassed], ['Checks failed', c.checksFailed],
    ['Overall readiness', `<span style="${sumCls}">${c.overall}</span>`],
  ].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  el('rdy-table').innerHTML = body;
  if (el('rdy-build')) el('rdy-build').textContent = rdyLastBuild ? `API build: ${rdyLastBuild}` : 'API build: not yet returned';
  el('rdy-recheck').disabled = rdyRunning || !rdyRows.some(rdyNeedsRecheck);
  el('rdy-stop').disabled = !rdyRunning;
  el('rdy-run').disabled = rdyRunning;
}

function mountReadiness(root) {
  rdyScanId++; rdyRunning = false; rdyRows = []; rdyScanAt = '';
  root.innerHTML = `
  <header class="head"><h1>Server Readiness Checker</h1><p>Check that a new mail server is ready for testing: reverse DNS, SSL certificate, wildcard SPF, and DKIM. READY only when all four checks pass for every entry.</p>
    <details class="how"><summary>How to use</summary><ol><li>Paste one pair per line. Default format: 109.228.51.148/example.com. Also accepted: 109.228.51.148,example.com, example.com,109.228.51.148 and example.com/109.228.51.148.</li><li>Click Run All Checks. Entries are checked in batches.</li><li>Open a row to see the details and the reason for any failure.</li><li>Use Recheck Failed after fixing DNS or certificates, then export the report.</li></ol></details></header>
  <section class="io"><label><span>IP/DOMAIN entries</span><textarea id="rdy-in" spellcheck="false" style="min-height:140px" placeholder="109.228.51.148/example.com"></textarea></label>
    <div class="hint" id="rdy-counts"></div></section>
  <div class="row actions"><button class="primary" id="rdy-run">Run All Checks</button><button id="rdy-recheck" disabled>Recheck Failed</button><button id="rdy-stop" disabled>Stop Scan</button><button id="rdy-clear">Clear</button></div>
  <div id="msg" role="status"></div>
  <div class="hint" id="rdy-build"></div>
  <dl class="stats" id="rdy-summary"></dl>
  <div style="overflow-x:auto;margin-top:12px"><table style="width:100%;border-collapse:collapse;font-size:13px">
    <thead><tr style="text-align:left;color:var(--muted)"><th>IP</th><th>Domain</th><th>rDNS</th><th>SSL</th><th>Wildcard SPF</th><th>DKIM</th><th>Overall</th></tr></thead>
    <tbody id="rdy-table"></tbody></table></div>
  <div class="row actions"><button id="rdy-csv">Export CSV</button><button id="rdy-txt">Export TXT</button><button id="rdy-copyfail">Copy Failed Entries</button></div>`;

  const input = el('rdy-in');
  const showCounts = () => {
    const p = rdyParse(input.value);
    el('rdy-counts').textContent = `Valid: ${p.entries.length} · Invalid: ${p.invalid.length} · Duplicates ignored: ${p.duplicates.length}`
      + (p.invalid.length ? ' — ' + p.invalid.slice(0, 3).map(i => `line ${i.lineNo}: ${i.error}`).join('; ') : '');
  };
  input.addEventListener('input', showCounts);
  showCounts();

  el('rdy-run').onclick = () => {
    const p = rdyParse(input.value);
    if (!p.entries.length) return setMsg('Enter at least one valid IP/DOMAIN entry.', 'err');
    setMsg(p.invalid.length ? `${p.invalid.length} invalid line(s) were skipped.` : '', p.invalid.length ? 'warn' : '');
    rdyRows = p.entries;
    rdyRun(rdyRows);
  };
  el('rdy-recheck').onclick = () => {
    const targets = rdyRows.filter(rdyNeedsRecheck);
    if (!targets.length) return setMsg('Nothing to recheck.', '');
    rdyRun(targets);
  };
  el('rdy-stop').onclick = rdyStop;
  el('rdy-clear').onclick = () => {
    rdyScanId++; rdyRunning = false; rdyRows = []; rdyScanAt = '';
    input.value = ''; showCounts(); setMsg(''); rdyRender();
  };
  el('rdy-csv').onclick = () => rdyExport('csv');
  el('rdy-txt').onclick = () => rdyExport('txt');
  el('rdy-copyfail').onclick = () => {
    const lines = rdyFailedLines();
    if (!lines.length) return toast('No failed entries to copy.', 'err');
    copyText(lines.join('\n'));
  };
  rdyRender();
}

const READINESS_TOOLS = [
  { id: 'readiness', group: 'Server Checks', name: 'Server Readiness Checker', mount: mountReadiness,
    desc: 'Check reverse DNS, SSL, wildcard SPF and DKIM for new mail servers. READY only when all four pass.' },
];
