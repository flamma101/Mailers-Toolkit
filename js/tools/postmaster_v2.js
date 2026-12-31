// js/tools/postmaster_v2.js: Postmaster Hub, TEST BUILD. Same data pipeline as postmaster.js (batchQuery, zero handling,
// period selector), plus: compliance per domain, row details with a daily chart, change against the previous period,
// data-freshness flags, rows for domains with no data, "worse since your last visit" alerts, a threshold legend,
// and a layout for small screens. Load this file in place of postmaster.js only for testing.

const PM_API = 'https://gmailpostmastertools.googleapis.com/v2';
// ListDomains needs the broad postmaster scope; domainStats:query and batchQuery need postmaster.traffic.readonly.
const PM_SCOPE = 'https://www.googleapis.com/auth/postmaster https://www.googleapis.com/auth/postmaster.traffic.readonly';
const PM_DAYS = 60;                 // days fetched per domain; the period selector shows 7, 30 or 60 of them
const PM_SPAM_IS_PERCENT = false;   // v2 does not document the unit of spam_rate. Set true if values look like 0.12 for 0.12%.
const PM_STALE_DAYS = 3;            // no data for more than this many days is flagged
const PM_KEY_CLIENT = 'mt-pm-client';
const PM_KEY_ACCOUNTS = 'mt-pm-accounts';
const PM_KEY_STATUS = 'mt-pm-status-memory';
const PM_LIVE_URLS = [
  'https://script.google.com/macros/s/AKfycbzq4500sE9bIsMq22dvMpF7632Nnv5ISBHphPct9BmK_-g1150bpZka4Hs6DO0zWNP5eA/exec',
  'https://script.google.com/macros/s/AKfycbxbobiFri6tXNspW6dS0CLw9MD9TRlEQERetuTssCUJR5AQflOq--HmcLZGjTMNXGNQNg/exec',
  'https://script.google.com/macros/s/AKfycbzSNwI0lA53rDJ1nXcVj5TG3tg-VKQt9K7ESC6-BlZQURGsEDU-EYylODPzmNVHhQ9Y/exec',
];
const PM_DEMO = [
  // account, domain (fictional), spam avg, spam latest, spf, dkim, dmarc
  ['OT01', 'example-brand-a.com', .0004, .0003, .99, .98, .99],
  ['OT01', 'example-brand-b.com', .0013, .0016, .96, .95, .92],
  ['OT01', 'example-brand-c.com', .0031, .0036, .88, .86, .79],
  ['OT01', 'example-brand-d.com', .0002, .0002, 1, .99, .99],
  ['OT02', 'example-shop-e.de', .0009, .0008, .97, .96, .98],
  ['OT02', 'example-shop-f.fr', .0006, .0006, .94, .95, .96],
  ['OT02', 'example-shop-g.nl', .0038, .0044, .71, .84, .66],
  ['OT02', 'example-shop-h.co.uk', .0011, .0010, .99, .99, .97],
  ['OT03', 'example-travel-j.com', .0007, .0007, .98, .97, .94],
  ['OT03', 'example-travel-k.es', .0016, .0014, .93, .90, .91],
];
// AUTH_SUCCESS_RATE requires a filter per mechanism, so SPF, DKIM and DMARC are separate metrics.
const PM_METRICS = [
  { name: 'spam_rate', baseMetric: { standardMetric: 'SPAM_RATE' } },
  { name: 'auth_spf', baseMetric: { standardMetric: 'AUTH_SUCCESS_RATE' }, filter: 'auth_type = "spf"' },
  { name: 'auth_dkim', baseMetric: { standardMetric: 'AUTH_SUCCESS_RATE' }, filter: 'auth_type = "dkim"' },
  { name: 'auth_dmarc', baseMetric: { standardMetric: 'AUTH_SUCCESS_RATE' }, filter: 'auth_type = "dmarc"' },
];
const PM_BATCH_MAX = 100;   // maximum domain requests per batchQuery call
const PM_MAX_ROUNDS = 50;   // safety limit on pagination rounds
const PM_SEV_NAME = ['Healthy', 'Watch', 'Action'];

// Session state. Module level, so switching tools and coming back keeps the data.
const PM = {
  accounts: pmLoadAccounts(),   // [{ id, label, email, demo?, status, error, count }]
  tokens: {},                   // account id -> { token, exp }, memory only
  rows: [],                     // base rows as fetched (daily values, not yet summarised for a period)
  filter: 'all', acct: '', q: '',
  days: 7,                      // selected period, default Last 7 days
  sort: { k: 'sev', dir: -1 },  // worst first by default
  updated: null, demo: false, running: false,
  root: null,
  open: new Set(),              // rows whose detail panel is expanded
  changeKeys: new Set(),        // rows that got worse since the last visit
  changes: [],                  // details of those rows, for the banner
  now: null,                    // override for "now" (tests only); null = real time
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
function pmLoadStatusMemory() {
  try { return JSON.parse(localStorage.getItem(PM_KEY_STATUS) || '{}'); } catch (e) { return {}; }
}
function pmSaveStatusMemory(obj) {
  try { localStorage.setItem(PM_KEY_STATUS, JSON.stringify(obj)); } catch (e) {}
}
function pmEsc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const pmPct = v => (v == null ? '—' : (v * 100).toFixed(2) + '%');
const pmRatio = v => (v == null ? '—' : (v * 100).toFixed(1) + '%');
const pmSpamRatio = v => (v == null ? null : (PM_SPAM_IS_PERCENT ? v / 100 : v));
const pmKey = r => r.account + '|' + r.domain;
const pmIsData = r => !r.kind || r.kind === 'data';
// "one click unsubscribe" from "oneClickUnsubscribe" or "one_click_unsubscribe"
const pmHumanise = name => {
  const s = String(name);
  if (/^[A-Z0-9_]+$/.test(s)) {   // SNAKE_CASE from the API
    return s.toLowerCase().split('_')
      .map(w => (['spf', 'dkim', 'dmarc', 'dns'].includes(w) ? w.toUpperCase() : w)).join(' ')
      .replace(/^./, c => c.toUpperCase());
  }
  return s.replace(/Verdict$/, '').replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase().replace(/^./, c => c.toUpperCase());
};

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
  if (r.compliance && r.compliance.failing && r.compliance.failing.length) {
    bump(1, 'Not compliant: ' + r.compliance.failing.map(pmHumanise).join(', '));
  }
  r.sev = sev; r.issues = issues;
  return r;
}

/* ---------- compliance ---------- */
// Reads every requirement row of a DomainComplianceStatus response. Accepts the shapes described in the
// v2 reference: { requirement: { status: "COMPLIANT" } } and { requirement: { state: { status: "..." } } }.
// Returns { total, passing, failing: [names], unknown: [names] } or { error, sample } if no rows are found.
// The deliverability verdict comes back in the same response under its own key. It is reported separately
// and is not counted as one of the requirement checks.
const PM_VERDICT_KEY = /deliverab/i;

// Rows inside a list have no key of their own. Use the row's first text field (other than status) as its name,
// or "Requirement n" if it has none.
function pmRowName(row, index) {
  const field = Object.keys(row).find(x => x !== 'status' && typeof row[x] === 'string');
  return field ? row[field] : 'Requirement ' + (Number(index) + 1);
}

// Status values can be nested: { status: { status: "COMPLIANT" } } or { state: { status: "COMPLIANT" } }.
function pmStatusOf(x) {
  if (x == null) return null;
  if (typeof x === 'string') return x;
  if (typeof x === 'object') {
    if ('status' in x) return pmStatusOf(x.status);
    if ('state' in x) return pmStatusOf(x.state);
  }
  return null;
}

// Reads a DomainComplianceStatus response:
//  - complianceData.rowData: [{ requirement: "SPF_AND_DKIM", status: { status: "COMPLIANT" } }, ...]
//  - named keys such as "oneClickUnsubscribeVerdict" (status) and "deliverabilityStatusVerdict" (state)
// The deliverability verdict is reported separately and is not counted as a requirement.
function pmParseCompliance(json) {
  const reqs = {};
  const visit = node => {
    if (!node || typeof node !== 'object') return;
    for (const [k, v] of Object.entries(node)) {
      if (!v || typeof v !== 'object') continue;
      if (Array.isArray(v)) {
        v.forEach((row, i) => {
          if (!row || typeof row !== 'object') return;
          const name = typeof row.requirement === 'string' ? row.requirement : pmRowName(row, i);
          reqs[name] = pmStatusOf(row);
        });
      } else if ('status' in v || 'state' in v) {
        reqs[k.replace(/Verdict$/, '')] = pmStatusOf(v);
      } else {
        visit(v);
      }
    }
  };
  visit(json);
  const names = Object.keys(reqs);
  if (!names.length) return { error: 'No requirement rows in the compliance response', sample: JSON.stringify(json).slice(0, 160) };
  let passing = 0, verdict = null;
  const failing = [], unknown = [];
  for (const n of names) {
    if (PM_VERDICT_KEY.test(n)) { verdict = reqs[n]; continue; }
    const st = String(reqs[n] ?? '').toUpperCase();
    if (!st) unknown.push(n);
    else if (st === 'COMPLIANT') passing++;
    else failing.push(n);
  }
  const keys = names.map(n => [n, reqs[n] == null ? null : String(reqs[n])]);
  return { total: passing + failing.length, passing, failing, unknown, verdict, keys };
}


function pmComplianceCell(c) {
  if (!c) return '<span class="pm-muted">—</span>';
  if (c.error) return `<span class="pm-muted" title="${pmEsc(c.error)}">unavailable</span>`;
  const cls = c.failing.length ? 'pm-warn' : 'pm-ok';
  const title = (c.failing.length ? 'Not met: ' + c.failing.map(pmHumanise).join(', ') : 'All checked requirements met')
    + (c.verdict ? ' · Deliverability: ' + pmHumanise(c.verdict) : '');
  return `<span class="pm-pill ${cls}" title="${pmEsc(title)}">${c.passing}/${c.total}</span>`;
}

async function pmFetchCompliance(name, token) {
  try {
    return pmParseCompliance(await pmApi(name + '/complianceStatus', token));
  } catch (e) {
    return { error: e.message };
  }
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
function pmTimeQuery() {
  const end = new Date(Date.now() - 86400000);
  const start = new Date(end.getTime() - (PM_DAYS - 1) * 86400000);
  const d = x => ({ year: x.getUTCFullYear(), month: x.getUTCMonth() + 1, day: x.getUTCDate() });
  return { dateRanges: { dateRanges: [{ start: d(start), end: d(end) }] } };
}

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

/* ---------- parsing daily statistics ---------- */
// Protobuf JSON omits zero values, so an empty value object means 0. An absent value means missing (null).
function pmNumericValue(value) {
  if (value == null) return null;
  if (value.doubleValue != null) return Number(value.doubleValue);
  if (value.floatValue != null) return Number(value.floatValue);
  if (value.intValue != null) return Number(value.intValue);
  return 0;
}

// The date of one DomainStat: the date object if present, otherwise YYYY-MM-DD or YYYYMMDD in the resource name.
function pmDateKey(s) {
  if (s.date && s.date.year != null) {
    return `${s.date.year}-${String(s.date.month).padStart(2, '0')}-${String(s.date.day).padStart(2, '0')}`;
  }
  const m = String(s.name || '').match(/(\d{4})-?(\d{2})-?(\d{2})/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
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

// Row shown for a domain with no data in the period, or a failed request.
function pmErrorRow(row) {
  const kind = /^No statistics/.test(row.error) ? 'nodata' : 'error';
  return { account: row.account, domain: row.domain, kind, error: row.error, sev: 3,
    issues: [row.error], compliance: row.compliance || null };
}

// Summary for the last `days` days that have data. Counts days with data, not calendar days, so a gap in
// Google's data does not shrink the window. Also summarises the window before it (for the change arrow).
// Zero stays 0; a metric with no points stays null.
function pmForPeriod(row, days) {
  if (row.error) return pmErrorRow(row);
  if (!row.daily) return row.kind ? row : { ...row, kind: 'data' };   // older snapshot rows are already summarised
  const dates = [...new Set(Object.values(row.daily).flat().map(p => p[0]))].sort();
  const n = dates.length;
  const from = n > days ? dates[n - days] : (dates[0] || '');
  const hasPrev = n > days;
  const prevFrom = hasPrev ? dates[Math.max(0, n - 2 * days)] : null;
  const win = (m, lo, hi = null) => (row.daily[m] || []).filter(p => p[0] >= lo && (hi === null || p[0] < hi));
  const summ = pts => pts.length ? {
    avg: pts.reduce((a, p) => a + p[1], 0) / pts.length,
    latest: pts[pts.length - 1][1],
    worst: Math.max(...pts.map(p => p[1])),
    days: pts.length,
  } : null;
  const spamPts = win('spam_rate', from);
  const spam = summ(spamPts), spf = summ(win('auth_spf', from));
  const dkim = summ(win('auth_dkim', from)), dmarc = summ(win('auth_dmarc', from));
  if (!spam && !spf && !dkim && !dmarc) {
    return { account: row.account, domain: row.domain, kind: 'nodata', error: `No statistics in the last ${days} days`,
      sev: 3, issues: [`No statistics in the last ${days} days`], compliance: row.compliance || null };
  }
  const prevSpam = hasPrev ? summ(win('spam_rate', prevFrom, from)) : null;
  return pmClassify({
    kind: 'data',
    account: row.account, domain: row.domain,
    spam: spam ? pmSpamRatio(spam.avg) : null,
    latestSpam: spam ? pmSpamRatio(spam.latest) : null,
    worstSpam: spam ? pmSpamRatio(spam.worst) : null,
    spamPrev: prevSpam ? pmSpamRatio(prevSpam.avg) : null,
    spf: spf ? spf.avg : null,
    dkim: dkim ? dkim.avg : null,
    dmarc: dmarc ? dmarc.avg : null,
    days: spam ? spam.days : (spf ? spf.days : 0),
    lastDate: dates[n - 1],
    spamSeries: spamPts.map(p => [p[0], pmSpamRatio(p[1])]),
    compliance: row.compliance || null,
  });
}

// Flags domains whose newest data is older than PM_STALE_DAYS. Adds an issue and raises the status to Watch.
function pmWithFreshness(r, nowMs) {
  if (r.kind !== 'data' || !r.lastDate) return r;
  const ageDays = Math.floor((nowMs - Date.parse(r.lastDate + 'T00:00:00Z')) / 86400000);
  if (ageDays > PM_STALE_DAYS) {
    r.stale = true;
    r.issues = [...r.issues, `No data since ${r.lastDate}`];
    r.sev = Math.max(r.sev, 1);
  }
  return r;
}

// Rows as shown for the selected period.
function pmView() {
  const now = PM.now ?? Date.now();
  return PM.rows.map(r => pmWithFreshness(pmForPeriod(r, PM.days), now));
}

// One account = one token. Its domains are batched only with each other.
async function pmFetchAccount(acc, clientId) {
  let t = PM.tokens[acc.id];
  if (!t || Date.now() > t.exp - 60000) { await pmSignIn(acc, clientId); t = PM.tokens[acc.id]; }
  const names = await pmListDomains(t.token);
  const byDomain = await pmBatchStats(names, t.token);   // throws only on auth failure for this account
  const out = [];
  for (const name of names) {
    const domain = name.replace(/^domains\//, '');
    const res = byDomain.get(name);
    const compliance = await pmFetchCompliance(name, t.token);   // one call per domain; failures stay per domain
    const row = res.error ? { account: acc.label, domain, error: res.error } : pmRowFromStats(acc.label, domain, res.stats);
    row.compliance = compliance;
    out.push(row);
  }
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
  pmCheckChanges();
  pmRender();
  pmMsg(all.length ? '' : 'No domains returned. Check that each account has verified domains in Postmaster Tools.',
        all.length ? '' : 'warn');
}

/* ---------- change detection ---------- */
// Compares each data row's status with the status stored at the previous visit, and stores the current ones.
function pmCheckChanges() {
  const prev = pmLoadStatusMemory();
  const cur = {};
  PM.changeKeys = new Set();
  PM.changes = [];
  for (const r of pmView().filter(pmIsData)) {
    const key = pmKey(r);
    cur[key] = r.sev;
    if (prev[key] !== undefined && r.sev > prev[key]) {
      PM.changeKeys.add(key);
      PM.changes.push({ key, domain: r.domain, from: prev[key], to: r.sev });
    }
  }
  pmSaveStatusMemory({ ...prev, ...cur });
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
  let rows = view.slice();
  if (PM.acct) rows = rows.filter(r => r.account === PM.acct);
  if (PM.q) rows = rows.filter(r => r.domain.toLowerCase().includes(PM.q));
  if (PM.filter === 'action') rows = rows.filter(r => r.sev === 2);
  else if (PM.filter === 'watch') rows = rows.filter(r => r.sev === 1);
  else if (PM.filter === 'ok') rows = rows.filter(r => r.sev === 0);
  else if (PM.filter === 'nodata') rows = rows.filter(r => r.kind === 'nodata' || r.kind === 'error');
  const key = r => ({
    sev: r.sev, domain: r.domain, account: r.account,
    spam: r.spam ?? -1, latest: r.latestSpam ?? -1, worst: r.worstSpam ?? -1,
    spf: r.spf ?? -1, dkim: r.dkim ?? -1, dmarc: r.dmarc ?? -1, days: r.days ?? 0,
    comp: r.compliance && r.compliance.total ? r.compliance.passing / r.compliance.total : -1,
    last: r.lastDate ?? '',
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
    : sev === 0 ? '<span class="pm-pill pm-ok">Healthy</span>'
    : '<span class="pm-pill pm-na">No data</span>';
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

// Change against the previous window of the same length. More spam is shown red, less green.
function pmTrendHtml(r) {
  if (r.spamPrev == null || r.spam == null) return '';
  const diff = r.spam - r.spamPrev;
  if (Math.abs(diff) < 0.00001) return '';
  const title = `Previous ${PM.days} days: ${pmPct(r.spamPrev)}`;
  return diff > 0
    ? `<span class="pm-bad" title="${title}">▲</span>`
    : `<span class="pm-ok" title="${title}">▼</span>`;
}

// Inline SVG line of daily spam rate, with dashed lines at the Watch (0.1%) and Action (0.3%) thresholds.
function pmSparkline(series) {
  if (series.length < 2) return '<p class="pm-muted pm-small">Not enough days to draw a line.</p>';
  const W = 640, H = 120, P = 6;
  const max = Math.max(0.004, ...series.map(p => p[1])) * 1.1;
  const x = i => P + (i * (W - 2 * P)) / (series.length - 1);
  const y = v => H - P - (v / max) * (H - 2 * P);
  const pts = series.map((p, i) => `${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join(' ');
  const line = v => `<line x1="${P}" x2="${W - P}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" class="pm-thr"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" class="pm-spark" role="img" aria-label="Daily spam rate">
      ${line(0.001)}${line(0.003)}
      <polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="2"/>
    </svg>
    <div class="pm-muted pm-small">${series[0][0]} → ${series[series.length - 1][0]} · dashed: Watch 0.1%, Action 0.3%</div>`;
}

function pmDetailHtml(r) {
  const c = r.compliance;
  const comp = !c ? '<p class="pm-muted pm-small">No compliance data.</p>'
    : c.error ? `<p class="pm-muted pm-small">Unavailable: ${pmEsc(c.error)}</p>`
    : `<ul class="pm-list">${c.failing.map(n => `<li class="pm-bad">${pmEsc(pmHumanise(n))}: not met</li>`).join('')}
        ${c.passing ? `<li class="pm-ok">${c.passing} requirement(s) met</li>` : ''}</ul>
        ${c.verdict ? `<p class="pm-small" style="margin-top:8px">Deliverability verdict: <b>${pmEsc(pmHumanise(c.verdict))}</b></p>` : ''}`;
  return `<tr class="pm-detail"><td colspan="13"><div class="pm-detail-grid">
    <div><div class="pm-k">Daily spam rate, last ${PM.days} days</div>${pmSparkline(r.spamSeries || [])}</div>
    <div><div class="pm-k">Compliance</div>${comp}
      ${r.issues && r.issues.length ? `<div class="pm-k" style="margin-top:12px">Issues</div><div class="pm-small">${pmEsc(r.issues.join('; '))}</div>` : ''}
      ${c && c.keys ? `<div class="pm-k" style="margin-top:12px">Keys in response (check)</div><div class="pm-small pm-muted">${c.keys.map(([n, v]) => pmEsc(n) + ' = ' + pmEsc(v)).join('<br>')}</div>` : ''}
    </div>
  </div></td></tr>`;
}

function pmRowHtml(r) {
  const key = pmKey(r);
  const worse = PM.changeKeys.has(key) ? ' <span class="pm-worse" title="Worse since your last visit">▲</span>' : '';
  if (!pmIsData(r)) {
    return `<tr class="pm-row" data-key="${pmEsc(key)}">
      <td data-label="Status">${pmPill(3)}</td>
      <td class="pm-dom" data-label="Domain">${pmEsc(r.domain)}</td>
      <td class="pm-muted" data-label="Account">${pmEsc(r.account)}</td>
      <td colspan="10" class="pm-muted" data-label="Issues">${pmEsc(r.error)}</td>
    </tr>`;
  }
  const stale = r.stale ? ' <span class="pm-muted pm-small">stale</span>' : '';
  const row = `<tr class="pm-row" data-key="${pmEsc(key)}">
    <td data-label="Status">${pmPill(r.sev)}${worse}${stale}</td>
    <td class="pm-dom" title="${pmEsc(r.issues.join('; ')) || 'No issues'}" data-label="Domain">${pmEsc(r.domain)}</td>
    <td class="pm-muted" data-label="Account">${pmEsc(r.account)}</td>
    <td data-label="Spam avg">${pmSpamCell(r.spam)} ${pmTrendHtml(r)}</td>
    <td data-label="Spam latest">${pmSpamCell(r.latestSpam)}</td>
    <td data-label="Spam worst day">${pmSpamCell(r.worstSpam)}</td>
    <td data-label="SPF">${pmAuthCell(r.spf)}</td>
    <td data-label="DKIM">${pmAuthCell(r.dkim)}</td>
    <td data-label="DMARC">${pmAuthCell(r.dmarc)}</td>
    <td class="pm-num pm-muted" data-label="Days">${r.days ?? '—'}</td>
    <td data-label="Compliance">${pmComplianceCell(r.compliance)}</td>
    <td class="pm-muted" data-label="Last data">${r.lastDate ?? '—'}</td>
    <td class="pm-issues" data-label="Issues">${pmEsc((r.issues || []).join('; ')) || '—'}</td>
  </tr>`;
  return row + (PM.open.has(key) ? pmDetailHtml(r) : '');
}

function pmRender() {
  if (!PM.root || !PM.root.isConnected) return;
  const view = pmView();
  const data = view.filter(pmIsData);
  const action = data.filter(r => r.sev === 2).length;
  const watch = data.filter(r => r.sev === 1).length;
  const healthy = data.length - action - watch;
  const nodata = view.length - data.length;
  const spams = data.map(r => r.spam).filter(v => v != null);
  const avgSpam = spams.length ? spams.reduce((a, b) => a + b, 0) / spams.length : null;
  const accountErrors = PM.accounts.filter(a => a.status === 'error').length;

  pmQ('pm-cards').innerHTML = [
    ['Domains', data.length, ''],
    ['Action', action, 'pm-bad'],
    ['Watch', watch, 'pm-warn'],
    ['Healthy', healthy, 'pm-ok'],
    ['No data / errors', nodata + accountErrors, nodata + accountErrors ? 'pm-warn' : ''],
    ['Avg spam rate', avgSpam == null ? '—' : pmPct(avgSpam), ''],
  ].map(([k, v, c]) => `<div class="pm-card"><div class="pm-k">${k}</div><div class="pm-v ${c}">${v}</div></div>`).join('');

  pmQ('pm-chips').innerHTML = [
    ['all', 'All', view.length], ['action', 'Action', action], ['watch', 'Watch', watch],
    ['ok', 'Healthy', healthy], ['nodata', 'No data / error', nodata],
  ].map(([k, l, n]) => `<button class="pm-chip${PM.filter === k ? ' on' : ''}" data-f="${k}">${l}<span>${n}</span></button>`).join('');

  const banner = pmQ('pm-changes');
  if (banner) {
    banner.hidden = !PM.changes.length;
    banner.textContent = PM.changes.length
      ? `▲ ${PM.changes.length} domain(s) got worse since your last visit: ` +
        PM.changes.map(c => `${c.domain} (${PM_SEV_NAME[c.from]} → ${PM_SEV_NAME[c.to]})`).join(', ')
      : '';
  }

  const sel = pmQ('pm-acct');
  const accts = [...new Set(PM.rows.map(r => r.account))].sort();
  sel.innerHTML = '<option value="">All accounts</option>' +
    accts.map(a => `<option value="${pmEsc(a)}"${a === PM.acct ? ' selected' : ''}>${pmEsc(a)}</option>`).join('');

  const rows = pmFiltered(view);
  pmQ('pm-tbody').innerHTML = rows.map(pmRowHtml).join('');
  pmQ('pm-empty').hidden = rows.length > 0;
  pmQ('pm-empty').textContent = view.length
    ? 'Nothing matches these filters.'
    : 'No data yet. Add an account under Accounts and click Refresh all, or load the demo.';

  PM.root.querySelectorAll('th[data-k] i').forEach(i => {
    const active = i.parentElement.dataset.k === PM.sort.k;
    i.textContent = active ? (PM.sort.dir > 0 ? ' ▲' : ' ▼') : '';
  });

  const errText = PM.rows.filter(r => r.error).map(r => `${r.domain}: ${r.error}`).slice(0, 3).join(' · ');
  pmQ('pm-status').textContent =
    `${PM.updated ? 'Updated ' + PM.updated.toLocaleString() : 'Not refreshed yet'} · period: last ${PM.days} days · showing ${rows.length} of ${view.length}` +
    (errText ? ' · ' + errText : '');
  pmQ('pm-refresh').disabled = PM.running;
  pmQ('pm-csv').disabled = !view.length;
  pmRenderAccounts();
}

function pmRenderAccounts() {
  const list = pmQ('pm-acc-list');
  if (!list) return;
  list.innerHTML = PM.accounts.map(a => `
    <div class="pm-acc">
      <div class="pm-acc-top">
        <div><b>${pmEsc(a.label)}</b> <span class="pm-muted">${pmEsc(a.email)}</span></div>
        <div class="pm-btns">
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
  const head = ['Status', 'Domain', 'Account', 'Spam avg %', 'Spam latest %', 'Spam worst day %', 'SPF %', 'DKIM %', 'DMARC %',
    'Days of data', 'Compliance', 'Last data', 'Issues'];
  const pc = v => (v == null ? '' : (v * 100).toFixed(3));
  const pr = v => (v == null ? '' : (v * 100).toFixed(1));
  const lines = rows.map(r => {
    const data = pmIsData(r);
    const comp = r.compliance && !r.compliance.error ? `${r.compliance.passing}/${r.compliance.total}` : '';
    return [
      data ? (r.sev === 2 ? 'Action' : r.sev === 1 ? 'Watch' : 'Healthy') : 'No data',
      r.domain, r.account, pc(r.spam), pc(r.latestSpam), pc(r.worstSpam), pr(r.spf), pr(r.dkim), pr(r.dmarc),
      r.days ?? '', comp, r.lastDate ?? '', (r.issues || []).join('; '),
    ].map(v => `"${String(v).replace(/"/g, '""')}"`).join(',');
  });
  const body = '\uFEFF' + [head.join(','), ...lines].join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }));
  a.download = `postmaster-${PM.days}d-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  pmMsg('Exported ' + a.download);
}

/* ---------- live snapshot ---------- */
function pmLoadLive() {
  if (!PM_LIVE_URLS.length) return;
  pmMsg('Loading live snapshots…');
  return Promise.all(PM_LIVE_URLS.map(u =>
      fetch(u, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })))
    .then(snaps => {
      PM.rows = snaps.flatMap(snap => snap.rows.map(r => {
        const compliance = r.compliance || null;
        if (r.error) return { account: snap.label, domain: r.domain, error: r.error, compliance };
        if (r.daily) return { account: snap.label, domain: r.domain, daily: r.daily, compliance };
        return pmClassify({ kind: 'data', account: snap.label, ...r, compliance });   // older snapshot format
      }));
      PM.updated = new Date(Math.min(...snaps.map(s => Date.parse(s.updated))));
      PM.demo = false;
      pmCheckChanges();
      pmMsg('Live snapshots loaded. Each refreshes every hour.');
      pmRender();
    })
    .catch(e => pmMsg('Could not load a live snapshot: ' + e.message, 'err'));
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

/* ---------- mount ---------- */
function mountPostmaster(root) {
  PM.root = root;
  root.innerHTML = `
  <style>
    main:has(.pm){max-width:none}
    .pm{--warn:#9a6700;--bad:#b42318;--ok:#1a7f4b;--card:var(--panel);--raise:var(--bg)}
    [data-theme=dark] .pm{--warn:#e3b341;--bad:#f08a8a;--ok:#7fbfa8}
    .pm .pm-btns{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
    .pm .pm-muted{color:var(--muted)} .pm .pm-small{font-size:12.5px}
    .pm .pm-ok{color:var(--ok)} .pm .pm-warn{color:var(--warn)} .pm .pm-bad{color:var(--bad)} .pm .pm-na{color:var(--muted)}
    .pm .pm-strong{font-weight:600}
    .pm .pm-cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin:14px 0}
    .pm .pm-card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:12px 14px}
    .pm .pm-k{color:var(--muted);font-size:12px;text-transform:uppercase;letter-spacing:.05em}
    .pm .pm-v{font-size:24px;font-weight:600;margin-top:2px;font-variant-numeric:tabular-nums}
    .pm .pm-legend{color:var(--muted);font-size:12.5px;margin:6px 0 0}
    .pm .pm-changes{border:1px solid var(--warn);border-radius:8px;padding:10px 12px;margin:10px 0;color:var(--warn);font-size:13.5px}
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
    .pm tbody tr.pm-row{cursor:pointer}
    .pm tbody tr.pm-row:hover{background:var(--raise)}
    .pm tbody tr:last-child td{border-bottom:none}
    .pm .pm-dom{font-weight:600}
    .pm .pm-num{font-variant-numeric:tabular-nums}
    .pm .pm-issues{white-space:normal;min-width:240px;color:var(--muted);font-size:12.5px}
    .pm .pm-worse{color:var(--bad);font-weight:700}
    .pm .pm-pill{display:inline-block;padding:1px 9px;border-radius:999px;font-size:12px;font-weight:600;border:1px solid currentColor}
    .pm .pm-pill.pm-ok{color:var(--ok)} .pm .pm-pill.pm-warn{color:var(--warn)} .pm .pm-pill.pm-bad{color:var(--bad)}
    .pm .pm-bar{display:inline-block;width:70px;height:6px;border-radius:4px;background:var(--line);overflow:hidden;vertical-align:middle;margin-right:8px}
    .pm .pm-bar i{display:block;height:100%}
    .pm .pm-bar i.pm-ok{background:var(--ok)} .pm .pm-bar i.pm-warn{background:var(--warn)} .pm .pm-bar i.pm-bad{background:var(--bad)}
    .pm tr.pm-detail td{white-space:normal;background:var(--card)}
    .pm .pm-detail-grid{display:grid;grid-template-columns:2fr 1fr;gap:20px;padding:6px 0}
    .pm .pm-spark{width:100%;height:auto;color:var(--accent);display:block}
    .pm .pm-spark .pm-thr{stroke:var(--muted);stroke-dasharray:4 4;stroke-width:1}
    .pm .pm-list{margin:6px 0 0;padding-left:18px}
    .pm #pm-empty{padding:40px;text-align:center;color:var(--muted)}
    .pm #pm-msg{min-height:20px;margin:8px 0;font-size:13.5px}
    .pm #pm-msg.err{color:var(--bad)} .pm #pm-msg.warn{color:var(--warn)}
    .pm #pm-status{color:var(--muted);font-size:12.5px;margin-top:10px}
    .pm .pm-panel{border:1px solid var(--line);border-radius:8px;padding:14px;margin:10px 0;display:flex;flex-direction:column;gap:12px}
    .pm .pm-acc{border:1px solid var(--line);border-radius:8px;padding:10px 12px;background:var(--card)}
    .pm .pm-acc-top{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
    /* the toolkit sets text inputs to 100% width and gives .row / .actions vertical margins; keep this tool's layout */
    .pm input[type=search], .pm input[type=text], .pm input[type=email]{width:auto;max-width:100%;min-width:200px}
    .pm #pm-search{width:240px;min-width:0}
    .pm .row, .pm .actions{margin:0}
    .pm .pm-filters{margin:12px 0}
    .pm .pm-panel input{min-width:180px}
    .pm .pm-panel .row input#pm-client{min-width:260px}
    .pm .pm-chip{line-height:1.3}
    .pm button{white-space:nowrap}
    .pm .pm-cards{margin:16px 0 12px}
    .pm .head h1{margin-bottom:2px}
    @media (max-width: 720px){
      .pm .pm-tablewrap{overflow:visible;border:none}
      .pm table, .pm tbody, .pm tr, .pm td{display:block;width:100%}
      .pm thead{display:none}
      .pm tr.pm-row{border:1px solid var(--line);border-radius:8px;padding:8px 10px;margin-bottom:10px;background:var(--card)}
      .pm td{border:none;padding:3px 0;white-space:normal;display:flex;justify-content:space-between;gap:12px;align-items:center}
      .pm td::before{content:attr(data-label);color:var(--muted);font-size:12px;flex-shrink:0}
      .pm .pm-issues{min-width:0}
      .pm .pm-detail-grid{grid-template-columns:1fr}
    }
  </style>
  <div class="pm">
    <header class="head"><h1>Postmaster Hub <span class="pm-muted pm-small">(test build)</span></h1>
      <p>Every domain from every account in one table, worst problems first. Reads Gmail Postmaster Tools API v2 directly into your browser.</p>
      <details class="how"><summary>How to use</summary><ol>
        <li>Open Accounts and paste the OAuth Client ID once.</li>
        <li>Add each Google account with a label. Each account signs in separately.</li>
        <li>Click Refresh all. Domains with Action or Watch status sort to the top. Click a row to see its daily chart and compliance.</li>
        <li>Choose the period, filter, search, or export the current view as CSV. Load demo previews the layout with fictional domains.</li>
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
    <div id="pm-changes" class="pm-changes" hidden></div>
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
    <p class="pm-legend">Spam: Watch from 0.1%, Action from 0.3%. Authentication (SPF, DKIM, DMARC): Watch under 95%, Action under 80%. Compliance: any requirement not met is Watch. Stale: no data for more than ${PM_STALE_DAYS} days (Watch). ▲▼ compare with the previous period of the same length.</p>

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
          <th data-k="comp">Compliance<i></i></th>
          <th data-k="last">Last data<i></i></th>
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
  wrap.querySelector('#pm-period').onchange = e => { PM.days = Number(e.target.value); pmRender(); };
  wrap.querySelector('#pm-acct').onchange = e => { PM.acct = e.target.value; pmRender(); };
  wrap.querySelector('#pm-search').oninput = e => { PM.q = e.target.value.trim().toLowerCase(); pmRender(); };
  wrap.querySelector('#pm-tbody').onclick = e => {
    const tr = e.target.closest('tr.pm-row');
    if (!tr) return;
    const key = tr.dataset.key;
    if (PM.open.has(key)) PM.open.delete(key); else PM.open.add(key);
    pmRender();
  };
  wrap.querySelector('thead').onclick = e => {
    const th = e.target.closest('th[data-k]');
    if (!th) return;
    const k = th.dataset.k;
    const defaultDir = { sev: -1, spam: -1, latest: -1, worst: -1, comp: 1, last: 1 }[k] ?? 1;
    PM.sort = { k, dir: PM.sort.k === k ? -PM.sort.dir : defaultDir };
    pmRender();
  };

  if (!PM.rows.length && !PM.accounts.length) pmMsg('Add an account under Accounts, or load the demo to preview the layout.');
  pmRender();
  pmLoadLive();
}

const POSTMASTER_TOOLS = [
  { id: 'postmaster-v2', group: 'Deliverability', name: 'Postmaster Hub (test)', mount: mountPostmaster,
    desc: 'Test build: compliance, daily charts, period comparison, stale-domain flags and change alerts.' },
];
