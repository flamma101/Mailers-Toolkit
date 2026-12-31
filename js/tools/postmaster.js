// js/tools/postmaster.js: Postmaster Hub (UI). Reads Gmail Postmaster Tools API v2 statistics for every
// domain in each connected account and shows one table, worst problems first. Runs in the browser.
// The OAuth token stays in memory; only the Client ID and account labels are stored.

const PM_API = 'https://gmailpostmastertools.googleapis.com/v2';
// ListDomains needs the broad postmaster scope; domainStats:query needs postmaster.traffic.readonly.
// Both must be granted, or one of the two calls fails with ACCESS_TOKEN_SCOPE_INSUFFICIENT.
const PM_SCOPE = 'https://www.googleapis.com/auth/postmaster https://www.googleapis.com/auth/postmaster.traffic.readonly';
const PM_DAYS = 60;                 // days of history to query per domain
const PM_SPAM_IS_PERCENT = false;   // v2 does not document the unit of spam_rate. Set true if values look like 0.12 for 0.12%.
const PM_KEY_CLIENT = 'mt-pm-client';
const PM_KEY_ACCOUNTS = 'mt-pm-accounts';
// Apps Script web app that serves the hourly Postmaster snapshot. Teammates see live data with no sign-in.
const PM_LIVE_URLS = [
  'https://script.google.com/macros/s/AKfycbxoatOV2AeYZ-ZRPHw8LzetoQuSZLHs25O7A5ycJpHb50v03qUq2YJ7R2gmiegmDdmOAg/exec',
  'https://script.google.com/macros/s/AKfycbyFPtzxLz7cFJEns1jZYHIEN_mf6jqxihQ7GsqpA2L-5gyFEih7E8qXY3205DaPuBZ2kw/exec',
  'https://script.google.com/macros/s/AKfycbwZHrdDpWmxOPIJ84baiBcI0PrzUYy7MuO4vGGysXlMn_39hS5qbsFhGRk1Lxe7WI6j/exec',
];
const PM_DEMO = [
  // account, domain (fictional), spam avg, spam latest, spf, dkim, dmarc, days with data
  ['OT01', 'example-brand-a.com', .0004, .0003, .99, .98, .99, 60],
  ['OT01', 'example-brand-b.com', .0013, .0016, .96, .95, .92, 60],
  ['OT01', 'example-brand-c.com', .0031, .0036, .88, .86, .79, 58],
  ['OT01', 'example-brand-d.com', .0002, .0002, 1, .99, .99, 60],
  ['OT02', 'example-shop-e.de', .0009, .0008, .97, .96, .98, 60],
  ['OT02', 'example-shop-f.fr', .0006, .0006, .94, .95, .96, 60],
  ['OT02', 'example-shop-g.nl', .0038, .0044, .71, .84, .66, 60],
  ['OT02', 'example-shop-h.co.uk', .0011, .0010, .99, .99, .97, 60],
  ['OT03', 'example-travel-j.com', .0007, .0007, .98, .97, .94, 60],
  ['OT03', 'example-travel-k.es', .0016, .0014, .93, .90, .91, 60],
];

// Session state. Module level, so switching tools and coming back keeps the data.
const PM = {
  accounts: pmLoadAccounts(),   // [{ id, label, email, demo?, status, error, count }]
  tokens: {},                   // account id -> { token, exp }, memory only
  rows: [],
  filter: 'all', acct: '', q: '', days: 7,
  sort: { k: 'sev', dir: -1 },  // worst first by default
  updated: null, demo: false, running: false,
  root: null,
};

/* ---------- storage and helpers ---------- */
function pmLoadAccounts() {
  try { return JSON.parse(localStorage.getItem(PM_KEY_ACCOUNTS) || '[]'); } catch (e) { return []; }
}
function pmSaveAccounts() {
  try {
    localStorage.setItem(PM_KEY_ACCOUNTS, JSON.stringify(
      PM.accounts.filter(a => !a.demo).map(({ id, label, email }) => ({ id, label, email }))));
  } catch (e) {}
}
function pmClientId() {
  try { return (localStorage.getItem(PM_KEY_CLIENT) || '').trim(); } catch (e) { return ''; }
}
function pmEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const pmPct = v => (v == null ? '—' : (v * 100).toFixed(2) + '%');
const pmRatio = v => (v == null ? '—' : (v * 100).toFixed(1) + '%');
const pmSpamRatio = v => (v == null ? null : (PM_SPAM_IS_PERCENT ? v / 100 : v));

// Thresholds follow Google's published guidance. Change them here if the team uses stricter lines.
function pmClassify(r) {
  const issues = [];
  let sev = 0; // 0 healthy, 1 watch, 2 action
  const bump = (lvl, msg) => { sev = Math.max(sev, lvl); issues.push(msg); };
  if (r.spam != null) {
    if (r.spam >= 0.003) bump(2, 'Average spam rate above 0.3%');
    else if (r.spam >= 0.001) bump(1, 'Average spam rate above 0.1%');
  }
  if (r.latestSpam != null && r.latestSpam >= 0.003 && (r.spam == null || r.spam < 0.003)) bump(2, 'Latest day spam rate above 0.3%');
  [['spf', 'SPF'], ['dkim', 'DKIM'], ['dmarc', 'DMARC']].forEach(([k, L]) => {
    if (r[k] == null) return;
    if (r[k] < 0.8) bump(2, L + ' pass rate under 80%');
    else if (r[k] < 0.95) bump(1, L + ' pass rate under 95%');
  });
  r.sev = sev; r.issues = issues;
  return r;
}

/* ---------- Google sign-in and API ---------- */
function pmLoadGsi() {
  return new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) return resolve();
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Google sign-in script did not load. Check your connection or ad blocker.'));
    document.head.append(s);
  });
}

async function pmSignIn(acc, clientId) {
  await pmLoadGsi();
  await new Promise((resolve, reject) => {
    const tc = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: PM_SCOPE,
      hint: acc.email,
      callback: r => {
        if (r.error) return reject(new Error(r.error));
        PM.tokens[acc.id] = { token: r.access_token, exp: Date.now() + (r.expires_in || 3600) * 1000 };
        resolve();
      },
      error_callback: e => reject(new Error(e.message || e.type || 'Sign-in was cancelled or blocked')),
    });
    tc.requestAccessToken({ prompt: '' });
  });
}

// GET or POST against the v2 API. Google's error message is shown so failures are readable.
async function pmApi(path, token, body) {
  const res = await fetch(PM_API + '/' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.json()).error?.message || ''; } catch (e) {}
    const endpoint = path.replace(/\?.*$/, '').replace(/^domains\/[^/]+/, 'domains/…');
    const err = new Error(`${endpoint} HTTP ${res.status}${detail ? ': ' + detail : ''}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function pmListDomains(token) {
  const names = [];
  let page = '';
  do {
    const data = await pmApi('domains' + (page ? '?pageToken=' + encodeURIComponent(page) : ''), token);
    (data.domains || []).forEach(d => names.push(d.name));
    page = data.nextPageToken || '';
  } while (page);
  return names;
}

// TimeQuery per the v2 reference: timeQuery.dateRanges.dateRanges[{ start, end }], both inclusive.
// Covers the last PM_DAYS days, ending yesterday (today's data is usually incomplete).
function pmTimeQuery() {
  const end = new Date(Date.now() - 86400000);
  const start = new Date(end.getTime() - (PM_DAYS - 1) * 86400000);
  const d = x => ({ year: x.getUTCFullYear(), month: x.getUTCMonth() + 1, day: x.getUTCDate() });
  return { dateRanges: { dateRanges: [{ start: d(start), end: d(end) }] } };
}

// One POST per domain, both metrics, daily granularity, paged.
// AUTH_SUCCESS_RATE requires a filter per mechanism, so SPF, DKIM and DMARC are separate metrics.
const PM_METRICS = [
  { name: 'spam_rate', baseMetric: { standardMetric: 'SPAM_RATE' } },
  { name: 'auth_spf', baseMetric: { standardMetric: 'AUTH_SUCCESS_RATE' }, filter: 'auth_type = "spf"' },
  { name: 'auth_dkim', baseMetric: { standardMetric: 'AUTH_SUCCESS_RATE' }, filter: 'auth_type = "dkim"' },
  { name: 'auth_dmarc', baseMetric: { standardMetric: 'AUTH_SUCCESS_RATE' }, filter: 'auth_type = "dmarc"' },
];
const PM_BATCH_MAX = 100;   // maximum domain requests per batchQuery call
const PM_MAX_ROUNDS = 50;   // safety limit on pagination rounds

// One entry inside batchQuery's "requests": one domain, one page.
function pmRequest(parent, pageToken) {
  return {
    parent,
    metricDefinitions: PM_METRICS,
    timeQuery: pmTimeQuery(),
    aggregationGranularity: 'DAILY',
    pageSize: 200,
    ...(pageToken ? { pageToken } : {}),
  };
}

// Fetches statistics for many domains of ONE account (one token). Returns Map: domain name -> { stats, error }.
// A domain error or a failed batch marks only the affected domains. An auth failure (401/403) throws,
// because every domain of that account would fail the same way.
async function pmBatchStats(names, token) {
  const result = new Map(names.map(n => [n, { stats: [], error: null }]));
  let pending = names.map(n => ({ name: n, pageToken: '' }));
  let rounds = 0;
  while (pending.length) {
    if (++rounds > PM_MAX_ROUNDS) {
      pending.forEach(p => { result.get(p.name).error = 'Pagination did not finish after ' + PM_MAX_ROUNDS + ' rounds'; });
      break;
    }
    const next = [];
    for (let i = 0; i < pending.length; i += PM_BATCH_MAX) {
      const chunk = pending.slice(i, i + PM_BATCH_MAX);
      let data;
      try {
        data = await pmApi('domainStats:batchQuery', token, {
          requests: chunk.map(p => pmRequest(p.name, p.pageToken)),
        });
      } catch (e) {
        if (e.status === 401 || e.status === 403) throw e;
        chunk.forEach(p => { result.get(p.name).error = 'Batch request failed: ' + e.message; });
        continue;
      }
      const results = data.results || [];
      chunk.forEach((p, idx) => {
        const entry = result.get(p.name);
        const r = results[idx];                       // results[i] belongs to requests[i]
        if (!r) { entry.error = 'No result returned for this domain'; return; }
        if (r.error) { entry.error = 'Domain error: ' + (r.error.message || r.error.code || 'unknown'); return; }
        const resp = r.response || {};
        entry.stats.push(...(resp.domainStats || []));
        if (resp.nextPageToken) next.push({ name: p.name, pageToken: resp.nextPageToken });
      });
    }
    pending = next;
  }
  return result;
}

// Reduce daily values per metric to: average over the period, latest day, days with data.
// Protobuf JSON omits fields whose value is the default (0), so a zero measurement can arrive as an empty
// value object. An absent value is missing data (null). Zero is never converted to null.
function pmNumericValue(value) {
  if (value == null) return null;
  if (value.doubleValue != null) return Number(value.doubleValue);
  if (value.floatValue != null) return Number(value.floatValue);
  if (value.intValue != null) return Number(value.intValue);
  return 0;
}

// The date of one DomainStat. Uses the date object if present, otherwise reads YYYY-MM-DD or YYYYMMDD
// from the resource name (the v2 reference says the daily key encodes the date). Returns null if neither works.
function pmDateKey(s) {
  if (s.date && s.date.year != null) {
    return `${s.date.year}-${String(s.date.month).padStart(2, '0')}-${String(s.date.day).padStart(2, '0')}`;
  }
  const m = String(s.name || '').match(/(\d{4})-?(\d{2})-?(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

// Returns { metrics, unreadable, sample }. "unreadable" counts entries whose date or value could not be read,
// so a failed parse is reported instead of looking like missing data.
function pmSummarise(stats) {
  const byMetric = {};
  let unreadable = 0, sample = '';
  for (const s of stats) {
    const v = pmNumericValue(s.value);
    const key = pmDateKey(s);
    if (v === null || key === null || !s.metric) {
      unreadable++;
      sample = sample || JSON.stringify(s).slice(0, 160);
      continue;
    }
    (byMetric[s.metric] ||= []).push({ key, v });
  }
  const metrics = {};
  for (const [metric, points] of Object.entries(byMetric)) {
    points.sort((a, b) => a.key.localeCompare(b.key));
    const avg = points.reduce((a, p) => a + p.v, 0) / points.length;
    metrics[metric] = { avg, latest: points[points.length - 1].v, days: points.length };
  }
  return { metrics, unreadable, sample };
}

// Keeps each domain's daily values, so the period selector can recompute summaries without a new fetch.
function pmDailyFromStats(stats) {
  const daily = {};
  let unreadable = 0, sample = '';
  for (const s of stats) {
    const v = pmNumericValue(s.value);
    const key = pmDateKey(s);
    if (v === null || key === null || !s.metric) {
      unreadable++;
      sample = sample || JSON.stringify(s).slice(0, 160);
      continue;
    }
    (daily[s.metric] ||= []).push([key, v]);
  }
  for (const m of Object.keys(daily)) daily[m].sort((a, b) => a[0].localeCompare(b[0]));
  return { daily, unreadable, sample };
}

function pmRowFromStats(label, domain, stats) {
  const { daily, unreadable, sample } = pmDailyFromStats(stats);
  if (!Object.keys(daily).length) {
    if (unreadable > 0) return { account: label, domain, error: `Received ${unreadable} statistic(s) that could not be read. Sample: ${sample}` };
    return { account: label, domain, error: 'No statistics in the last ' + PM_DAYS + ' days' };
  }
  return { account: label, domain, daily };
}

// Summary for the last `days` days that have data. Counts days with data, not calendar days, so a gap
// in Google's data does not shrink the window. Zero stays 0; a metric with no points stays null.
function pmForPeriod(row, days) {
  if (row.error || !row.daily) return row;
  const dates = [...new Set(Object.values(row.daily).flat().map(p => p[0]))].sort();
  const from = dates.length > days ? dates[dates.length - days] : '';
  const win = m => (row.daily[m] || []).filter(p => p[0] >= from);
  const summ = pts => pts.length ? {
    avg: pts.reduce((a, p) => a + p[1], 0) / pts.length,
    latest: pts[pts.length - 1][1],
    worst: Math.max(...pts.map(p => p[1])),
    days: pts.length,
  } : null;
  const spam = summ(win('spam_rate')), spf = summ(win('auth_spf'));
  const dkim = summ(win('auth_dkim')), dmarc = summ(win('auth_dmarc'));
  if (!spam && !spf && !dkim && !dmarc) {
    return { account: row.account, domain: row.domain, error: `No statistics in the last ${days} days` };
  }
  return pmClassify({
    account: row.account, domain: row.domain,
    spam: spam ? pmSpamRatio(spam.avg) : null,
    latestSpam: spam ? pmSpamRatio(spam.latest) : null,
    worstSpam: spam ? pmSpamRatio(spam.worst) : null,
    spf: spf ? spf.avg : null,
    dkim: dkim ? dkim.avg : null,
    dmarc: dmarc ? dmarc.avg : null,
    days: spam ? spam.days : (spf ? spf.days : 0),
  });
}

// Rows as shown for the selected period. Rows without daily values (older snapshots) pass through unchanged.
function pmView() {
  return PM.rows.map(r => pmForPeriod(r, PM.days));
}

// One account = one token. Its domains are batched only with each other.
async function pmFetchAccount(acc, clientId) {
  let t = PM.tokens[acc.id];
  if (!t || Date.now() > t.exp - 60000) { await pmSignIn(acc, clientId); t = PM.tokens[acc.id]; }
  const names = await pmListDomains(t.token);
  const byDomain = await pmBatchStats(names, t.token);   // throws only on auth failure for this account
  const out = names.map(name => {
    const domain = name.replace(/^domains\//, '');
    const res = byDomain.get(name);
    if (res.error) return { account: acc.label, domain, error: res.error };
    return pmRowFromStats(acc.label, domain, res.stats);
  });
  acc.count = names.length;
  return out;
}

async function pmRefresh() {
  if (PM.running) return;
  const clientId = pmClientId();
  const live = PM.accounts.filter(a => !a.demo);
  if (!clientId) return pmMsg('Paste your OAuth Client ID under Accounts first.', 'err');
  if (!live.length) return pmMsg('Add at least one account under Accounts first.', 'err');
  PM.running = true; PM.demo = false;
  const all = [];
  pmRender();
  for (const acc of live) {
    pmMsg('Fetching ' + acc.label + '…');
    try {
      all.push(...await pmFetchAccount(acc, clientId));
      acc.status = 'ok'; acc.error = null;
    } catch (e) {
      acc.status = 'error'; acc.error = e.message;
    }
    PM.rows = all;
    pmRender();
  }
  PM.rows = all;
  PM.updated = new Date();
  PM.running = false;
  pmRender();
  pmMsg(all.length ? '' : 'No domains returned. Check that each account has verified domains in Postmaster Tools.',
        all.length ? '' : 'warn');
}

/* ---------- demo ---------- */
// Builds 60 days of demo values for one fictional domain. The last day carries the "latest" value.
function pmDemoRow([account, domain, spam, latestSpam, spf, dkim, dmarc]) {
  const base = Date.UTC(2026, 11, 30);
  const dates = [];
  for (let i = 59; i >= 0; i--) dates.push(new Date(base - i * 86400000).toISOString().slice(0, 10));
  const series = (v, last) => dates.map((d, i) => [d, i === dates.length - 1 && last != null ? last : v]);
  return { account, domain, daily: {
    spam_rate: series(spam, latestSpam),
    auth_spf: series(spf), auth_dkim: series(dkim), auth_dmarc: series(dmarc),
  } };
}

function pmLoadDemo() {
  PM.demo = true;
  PM.accounts = PM.accounts.filter(a => !a.demo).concat(
    [...new Set(PM_DEMO.map(d => d[0]))].map(l => ({ id: 'demo-' + l, label: l, email: 'demo data', demo: true, status: 'ok' })));
  PM.rows = PM_DEMO.map(pmDemoRow);
  PM.updated = new Date();
  pmMsg('Showing demo data. These domains are fictional.', 'warn');
  pmRender();
}

/* ---------- view state ---------- */
function pmFiltered(view = pmView()) {
  let rows = view.filter(r => !r.error);
  if (PM.acct) rows = rows.filter(r => r.account === PM.acct);
  if (PM.q) rows = rows.filter(r => r.domain.toLowerCase().includes(PM.q));
  if (PM.filter === 'action') rows = rows.filter(r => r.sev === 2);
  else if (PM.filter === 'watch') rows = rows.filter(r => r.sev === 1);
  else if (PM.filter === 'ok') rows = rows.filter(r => r.sev === 0);
  const key = r => ({
    sev: r.sev, domain: r.domain, account: r.account,
    spam: r.spam ?? -1, latest: r.latestSpam ?? -1, worst: r.worstSpam ?? -1,
    spf: r.spf ?? -1, dkim: r.dkim ?? -1, dmarc: r.dmarc ?? -1, days: r.days ?? 0,
  })[PM.sort.k];
  const dir = PM.sort.dir;
  return rows.sort((a, b) => {
    const x = key(a), y = key(b);
    if (x !== y) return (x < y ? -1 : 1) * dir;
    return a.domain.localeCompare(b.domain);
  });
}

/* ---------- rendering ---------- */
const pmQ = id => PM.root && PM.root.querySelector('#' + id);

function pmMsg(text, type) {
  const m = pmQ('pm-msg');
  if (!m) return;
  m.className = type || '';
  m.textContent = text || '';
}

function pmPill(sev) {
  return sev === 2 ? '<span class="pm-pill pm-bad">Action</span>'
    : sev === 1 ? '<span class="pm-pill pm-warn">Watch</span>'
    : '<span class="pm-pill pm-ok">Healthy</span>';
}
function pmSpamCell(v) {
  if (v == null) return '<span class="pm-muted">—</span>';
  const cls = v >= .003 ? 'pm-bad' : v >= .001 ? 'pm-warn' : 'pm-ok';
  return `<span class="pm-num pm-strong ${cls}">${pmPct(v)}</span>`;
}
function pmAuthCell(v) {
  if (v == null) return '<span class="pm-muted">—</span>';
  const cls = v >= .95 ? 'pm-ok' : v >= .8 ? 'pm-warn' : 'pm-bad';
  return `<span class="pm-bar"><i class="${cls}" style="width:${Math.round(v * 100)}%"></i></span><span class="pm-num">${pmRatio(v)}</span>`;
}

function pmRender() {
  if (!PM.root || !PM.root.isConnected) return;
  const view = pmView();
  const all = view.filter(r => !r.error);
  const action = all.filter(r => r.sev === 2).length;
  const watch = all.filter(r => r.sev === 1).length;
  const healthy = all.length - action - watch;
  const spams = all.map(r => r.spam).filter(v => v != null);
  const avgSpam = spams.length ? spams.reduce((a, b) => a + b, 0) / spams.length : null;
  const errors = PM.rows.filter(r => r.error).length + PM.accounts.filter(a => a.status === 'error').length;

  pmQ('pm-cards').innerHTML = [
    ['Domains', all.length, ''],
    ['Action', action, 'pm-bad'],
    ['Watch', watch, 'pm-warn'],
    ['Healthy', healthy, 'pm-ok'],
    ['Avg spam rate', avgSpam == null ? '—' : pmPct(avgSpam), ''],
    ['Errors', errors, errors ? 'pm-warn' : ''],
  ].map(([k, v, c]) => `<div class="pm-card"><div class="pm-k">${k}</div><div class="pm-v ${c}">${v}</div></div>`).join('');

  pmQ('pm-chips').innerHTML = [
    ['all', 'All', all.length], ['action', 'Action', action], ['watch', 'Watch', watch], ['ok', 'Healthy', healthy],
  ].map(([k, l, n]) => `<button class="pm-chip${PM.filter === k ? ' on' : ''}" data-f="${k}">${l}<span>${n}</span></button>`).join('');

  const sel = pmQ('pm-acct');
  const accts = [...new Set(PM.rows.map(r => r.account))].sort();
  sel.innerHTML = '<option value="">All accounts</option>' +
    accts.map(a => `<option value="${pmEsc(a)}"${a === PM.acct ? ' selected' : ''}>${pmEsc(a)}</option>`).join('');

  const rows = pmFiltered(view);
  pmQ('pm-tbody').innerHTML = rows.map(r => `
    <tr>
      <td>${pmPill(r.sev)}</td>
      <td class="pm-dom" title="${pmEsc(r.issues.join('; ')) || 'No issues'}">${pmEsc(r.domain)}</td>
      <td class="pm-muted">${pmEsc(r.account)}</td>
      <td>${pmSpamCell(r.spam)}</td>
      <td>${pmSpamCell(r.latestSpam)}</td>
      <td>${pmSpamCell(r.worstSpam)}</td>
      <td>${pmAuthCell(r.spf)}</td>
      <td>${pmAuthCell(r.dkim)}</td>
      <td>${pmAuthCell(r.dmarc)}</td>
      <td class="pm-num pm-muted">${r.days ?? '—'}</td>
      <td class="pm-issues">${pmEsc((r.issues || []).join('; ')) || '—'}</td>
    </tr>`).join('');
  pmQ('pm-empty').hidden = rows.length > 0;
  pmQ('pm-empty').textContent = all.length
    ? 'Nothing matches these filters.'
    : 'No data yet. Add an account under Accounts and click Refresh all, or load the demo.';

  PM.root.querySelectorAll('th[data-k] i').forEach(i => {
    const active = i.parentElement.dataset.k === PM.sort.k;
    i.textContent = active ? (PM.sort.dir > 0 ? ' ▲' : ' ▼') : '';
  });

  const errText = PM.rows.filter(r => r.error).map(r => `${r.domain}: ${r.error}`).slice(0, 3).join(' · ');
  pmQ('pm-status').textContent =
    `${PM.updated ? 'Updated ' + PM.updated.toLocaleString() : 'Not refreshed yet'} · showing ${rows.length} of ${all.length}` +
    (errText ? ' · ' + errText : '');
  pmQ('pm-refresh').disabled = PM.running;
  pmQ('pm-csv').disabled = !all.length;
  pmRenderAccounts();
}

function pmRenderAccounts() {
  const list = pmQ('pm-acc-list');
  if (!list) return;
  list.innerHTML = PM.accounts.map(a => `
    <div class="pm-acc">
      <div class="pm-acc-top">
        <div><b>${pmEsc(a.label)}</b> <span class="pm-muted">${pmEsc(a.email)}</span></div>
        <div class="pm-row">
          ${a.demo ? '' : `<button data-act="sign" data-id="${pmEsc(a.id)}">Sign in again</button>`}
          <button data-act="remove" data-id="${pmEsc(a.id)}">Remove</button>
        </div>
      </div>
      <div class="pm-muted pm-small">${a.demo ? 'Demo account' :
        a.status === 'error' ? `<span class="pm-bad">${pmEsc(a.error)}</span>` :
        a.count != null ? `${a.count} domain(s) · last fetch ok` : 'Not fetched yet'}</div>
    </div>`).join('') || '<p class="pm-muted pm-small">No accounts yet.</p>';
}

function pmExportCsv() {
  const rows = pmFiltered();
  if (!rows.length) return pmMsg('Nothing to export yet.', 'err');
  const head = ['Status', 'Domain', 'Account', 'Spam avg %', 'Spam latest %', 'Spam worst day %', 'SPF %', 'DKIM %', 'DMARC %', 'Days of data', 'Issues'];
  const pc = v => (v == null ? '' : (v * 100).toFixed(3));
  const pr = v => (v == null ? '' : (v * 100).toFixed(1));
  const lines = rows.map(r => [
    r.sev === 2 ? 'Action' : r.sev === 1 ? 'Watch' : 'Healthy',
    r.domain, r.account, pc(r.spam), pc(r.latestSpam), pc(r.worstSpam), pr(r.spf), pr(r.dkim), pr(r.dmarc),
    r.days ?? '', r.issues.join('; '),
  ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(','));
  const body = '\uFEFF' + [head.join(','), ...lines].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }));
  a.download = `postmaster-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  pmMsg('Exported ' + a.download);
}

/* ---------- actions ---------- */
function pmAddAccount() {
  const label = pmQ('pm-label').value.trim();
  const email = pmQ('pm-email').value.trim();
  if (!email.includes('@')) return pmMsg('Enter the Google account email.', 'err');
  if (PM.accounts.some(a => a.email.toLowerCase() === email.toLowerCase())) return pmMsg('That account is already added.', 'err');
  if (PM.demo) { PM.demo = false; PM.rows = []; PM.accounts = PM.accounts.filter(a => !a.demo); }
  const acc = { id: 'a' + Date.now().toString(36), label: label || 'Account ' + (PM.accounts.length + 1), email, status: 'new' };
  PM.accounts.push(acc);
  pmSaveAccounts();
  pmQ('pm-label').value = ''; pmQ('pm-email').value = '';
  pmRenderAccounts();
  pmMsg('Signing in to ' + acc.label + '…');
  pmSignIn(acc, pmClientId())
    .then(() => { pmMsg(acc.label + ' connected. Click Refresh all to load its domains.'); pmRender(); })
    .catch(e => { acc.status = 'error'; acc.error = e.message; pmMsg(e.message, 'err'); pmRenderAccounts(); });
}

function pmAccountAction(btn) {
  const acc = PM.accounts.find(a => a.id === btn.dataset.id);
  if (!acc) return;
  if (btn.dataset.act === 'remove') {
    PM.accounts = PM.accounts.filter(a => a !== acc);
    delete PM.tokens[acc.id];
    PM.rows = PM.rows.filter(r => r.account !== acc.label);
    pmSaveAccounts();
    pmRender();
  } else if (btn.dataset.act === 'sign') {
    pmSignIn(acc, pmClientId())
      .then(() => pmMsg(acc.label + ' signed in again.'))
      .catch(e => pmMsg(e.message, 'err'));
  }
}

/* ---------- live snapshot ---------- */
function pmLoadLive() {
  if (!PM_LIVE_URLS.length) return;
  pmMsg('Loading live snapshots…');
  return Promise.all(PM_LIVE_URLS.map(u =>
      fetch(u, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })))
    .then(snaps => {
      PM.rows = snaps.flatMap(snap => snap.rows.map(r => {
        if (r.error) return { account: snap.label, domain: r.domain, error: r.error };
        if (r.daily) return { account: snap.label, domain: r.domain, daily: r.daily };
        return pmClassify({ account: snap.label, ...r });   // older snapshot format without daily values
      }));
      PM.updated = new Date(Math.min(...snaps.map(s => Date.parse(s.updated))));
      PM.demo = false;
      pmMsg('Live snapshots loaded. Each refreshes every hour.');
      pmRender();
    })
    .catch(e => pmMsg('Could not load a live snapshot: ' + e.message, 'err'));
}

/* ---------- mount ---------- */
function mountPostmaster(root) {
  PM.root = root;
  root.innerHTML = `
  <style>
    main:has(.pm){max-width:none}
    .pm{--warn:#9a6700;--bad:#b42318;--ok:#1a7f4b;--card:var(--panel);--raise:var(--bg)}
    [data-theme=dark] .pm{--warn:#e3b341;--bad:#f08a8a;--ok:#7fbfa8}
    .pm .pm-row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
    .pm .pm-muted{color:var(--muted)} .pm .pm-small{font-size:12.5px}
    .pm .pm-ok{color:var(--ok)} .pm .pm-warn{color:var(--warn)} .pm .pm-bad{color:var(--bad)}
    .pm .pm-strong{font-weight:600}
    .pm .pm-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:14px 0}
    .pm .pm-card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px}
    .pm .pm-k{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.05em}
    .pm .pm-v{font-size:24px;font-weight:600;margin-top:2px;font-variant-numeric:tabular-nums}
    .pm .pm-filters{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:10px 0}
    .pm .pm-filters .grow{flex:1}
    .pm .pm-chip{border-radius:999px;padding:4px 12px;font-size:13px}
    .pm .pm-chip.on{background:var(--accent);color:var(--accent-ink);border-color:var(--accent)}
    .pm .pm-chip span{margin-left:6px;opacity:.7;font-variant-numeric:tabular-nums}
    .pm .pm-tablewrap{overflow-x:auto;border:1px solid var(--line);border-radius:8px}
    .pm table{width:100%;border-collapse:collapse;font-size:13px}
    .pm th,.pm td{padding:9px 12px;text-align:left;border-bottom:1px solid var(--line);white-space:nowrap}
    .pm th{font-size:12px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;cursor:pointer;user-select:none;background:var(--card)}
    .pm th:hover{color:var(--ink)}
    .pm tbody tr:hover{background:var(--raise)}
    .pm tbody tr:last-child td{border-bottom:none}
    .pm .pm-dom{font-weight:600}
    .pm .pm-num{font-variant-numeric:tabular-nums}
    .pm .pm-pill{display:inline-block;padding:1px 9px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid currentColor}
    .pm .pm-pill.pm-ok{color:var(--ok)} .pm .pm-pill.pm-warn{color:var(--warn)} .pm .pm-pill.pm-bad{color:var(--bad)}
    .pm .pm-bar{display:inline-block;width:70px;height:6px;border-radius:4px;background:var(--line);overflow:hidden;vertical-align:middle;margin-right:8px}
    .pm .pm-bar i{display:block;height:100%}
    .pm .pm-bar i.pm-ok{background:var(--ok)} .pm .pm-bar i.pm-warn{background:var(--warn)} .pm .pm-bar i.pm-bad{background:var(--bad)}
    .pm .pm-issues{white-space:normal;min-width:240px;color:var(--muted);font-size:12.5px}
    .pm #pm-empty{padding:40px;text-align:center;color:var(--muted)}
    .pm #pm-msg{min-height:20px;margin:8px 0;font-size:13.5px}
    .pm #pm-msg.err{color:var(--bad)} .pm #pm-msg.warn{color:var(--warn)}
    .pm #pm-status{color:var(--muted);font-size:12.5px;margin-top:10px}
    .pm .pm-panel{border:1px solid var(--line);border-radius:8px;padding:14px;margin:10px 0;display:flex;flex-direction:column;gap:12px}
    .pm .pm-acc{border:1px solid var(--line);border-radius:8px;padding:10px 12px;background:var(--card)}
    .pm .pm-acc-top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
  </style>
  <div class="pm">
    <header class="head"><h1>Postmaster Hub</h1>
      <p>Every domain from every account in one table, worst problems first. Reads Gmail Postmaster Tools API v2 directly into your browser.</p>
      <details class="how"><summary>How to use</summary><ol>
        <li>Open Accounts and paste the OAuth Client ID once.</li>
        <li>Add each Google account with a label. Each account signs in separately.</li>
        <li>Click Refresh all. Domains with Action or Watch status sort to the top.</li>
        <li>Filter, search, or export the current view as CSV. Load demo previews the layout with fictional domains.</li>
      </ol></details>
    </header>

    <div class="row actions">
      <button class="primary" id="pm-refresh">Refresh all</button>
      <button id="pm-demo">Load demo</button>
      <button id="pm-csv" disabled>Export CSV</button>
      <button id="pm-toggle-acc">Accounts (${PM.accounts.length})</button>
    </div>

    <div class="pm-panel" id="pm-acc-panel" hidden>
      <label class="field"><span>Google OAuth Client ID (one for the whole tool)</span>
        <div class="row actions"><input type="text" id="pm-client" placeholder="xxxxxxxx.apps.googleusercontent.com" autocomplete="off" style="flex:1;min-width:260px"><button id="pm-save-client">Save</button></div>
      </label>
      <p class="pm-muted pm-small">Create a Web application OAuth client in Google Cloud Console, enable the Gmail Postmaster Tools API, and add this site's origin as an authorized JavaScript origin. Only the Client ID and account labels are saved in this browser; tokens are not stored.</p>
      <div class="row actions">
        <input type="text" id="pm-label" placeholder="Label, e.g. OT01">
        <input type="email" id="pm-email" placeholder="Google account email" autocomplete="off">
        <button class="primary" id="pm-add">Add and sign in</button>
      </div>
      <div id="pm-acc-list"></div>
    </div>

    <div id="pm-msg" role="status"></div>
    <section class="pm-cards" id="pm-cards"></section>

    <div class="pm-filters">
      <div class="row actions" id="pm-chips"></div>
      <div class="grow"></div>
      <select id="pm-period" aria-label="Period">
        <option value="7" selected>Last 7 days</option>
        <option value="30">Last 30 days</option>
        <option value="60">Last 60 days</option>
      </select>
      <select id="pm-acct" aria-label="Account filter"><option value="">All accounts</option></select>
      <input type="search" id="pm-search" placeholder="Search domain…" aria-label="Search domain" autocomplete="off">
    </div>

    <div class="pm-tablewrap">
      <table>
        <thead><tr>
          <th data-k="sev">Status<i></i></th>
          <th data-k="domain">Domain<i></i></th>
          <th data-k="account">Account<i></i></th>
          <th data-k="spam">Spam avg<i></i></th>
          <th data-k="latest">Spam latest<i></i></th>
          <th data-k="worst">Spam worst day<i></i></th>
          <th data-k="spf">SPF<i></i></th>
          <th data-k="dkim">DKIM<i></i></th>
          <th data-k="dmarc">DMARC<i></i></th>
          <th data-k="days">Days<i></i></th>
          <th>Issues</th>
        </tr></thead>
        <tbody id="pm-tbody"></tbody>
      </table>
      <div id="pm-empty" hidden></div>
    </div>
    <div id="pm-status"></div>
  </div>`;

  const wrap = root.querySelector('.pm');
  wrap.querySelector('#pm-refresh').onclick = pmRefresh;
  wrap.querySelector('#pm-demo').onclick = pmLoadDemo;
  wrap.querySelector('#pm-csv').onclick = pmExportCsv;
  wrap.querySelector('#pm-toggle-acc').onclick = () => {
    const p = wrap.querySelector('#pm-acc-panel');
    p.hidden = !p.hidden;
    if (!p.hidden) wrap.querySelector('#pm-client').value = pmClientId();
    pmRender();
  };
  wrap.querySelector('#pm-save-client').onclick = () => {
    const v = wrap.querySelector('#pm-client').value.trim();
    try { localStorage.setItem(PM_KEY_CLIENT, v); } catch (e) {}
    pmMsg(v ? 'Client ID saved in this browser.' : 'Client ID cleared.');
  };
  wrap.querySelector('#pm-add').onclick = pmAddAccount;
  wrap.querySelector('#pm-acc-list').onclick = e => {
    const b = e.target.closest('button[data-act]');
    if (b) pmAccountAction(b);
  };
  wrap.querySelector('#pm-chips').onclick = e => {
    const b = e.target.closest('button[data-f]');
    if (b) { PM.filter = b.dataset.f; pmRender(); }
  };
  wrap.querySelector('#pm-acct').onchange = e => { PM.acct = e.target.value; pmRender(); };
  wrap.querySelector('#pm-period').onchange = e => { PM.days = Number(e.target.value); pmRender(); };
  wrap.querySelector('#pm-search').oninput = e => { PM.q = e.target.value.trim().toLowerCase(); pmRender(); };
  wrap.querySelector('thead').onclick = e => {
    const th = e.target.closest('th[data-k]');
    if (!th) return;
    const k = th.dataset.k;
    PM.sort = { k, dir: PM.sort.k === k ? -PM.sort.dir : (k === 'sev' || k === 'spam' || k === 'latest' ? -1 : 1) };
    pmRender();
  };

  if (!PM.rows.length && !PM.accounts.length) pmMsg('Add an account under Accounts, or load the demo to preview the layout.');
  pmRender();
  pmLoadLive();
}

const POSTMASTER_TOOLS = [
  { id: 'postmaster', group: 'Deliverability', name: 'Postmaster Hub', mount: mountPostmaster,
    desc: 'All domains from all accounts in one table, from Gmail Postmaster Tools API v2. Worst problems first.' },
];
