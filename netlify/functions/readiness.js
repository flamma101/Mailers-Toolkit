// Netlify Function: POST /.netlify/functions/readiness
// Body: { "entries": [ { "ip": "109.228.51.148", "domain": "example.com" } ] }
//
// Limits (kept so each call finishes inside Netlify's standard 10 s function limit):
//   - at most MAX_PER_REQUEST entries per call; the frontend sends larger scans in batches
//   - each check is cut off after CHECK_TIMEOUT_MS
//
// Environment variables:
//   ALLOWED_ORIGIN  origin allowed to call the API (default https://flamma101.github.io)
const { parseLine } = require('../lib/validate');
const { buildDeps, checkAll, summarize } = require('../lib/readiness');

const MAX_PER_REQUEST = 3;
const CHECK_TIMEOUT_MS = 6000;
const MAX_BODY_BYTES = 16 * 1024;

function allowedOrigin() {
  return process.env.ALLOWED_ORIGIN || 'https://flamma101.github.io';
}

function respond(status, body, origin) {
  return {
    statusCode: status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Cache-Control': 'no-store',
    },
    body: status === 204 ? '' : JSON.stringify(body),
  };
}

// makeDeps is injectable so tests can supply mock DNS and TLS.
function createHandler(makeDeps = buildDeps) {
  return async function handler(event) {
    const origin = allowedOrigin();
    const method = String(event.httpMethod || '').toUpperCase();
    if (method === 'OPTIONS') return respond(204, {}, origin);
    if (method !== 'POST') return respond(405, { error: 'Use POST.' }, origin);

    const raw = event.isBase64Encoded
      ? Buffer.from(event.body || '', 'base64').toString('utf8')
      : String(event.body || '');
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) {
      return respond(413, { error: 'Request body is too large.' }, origin);
    }

    let body;
    try {
      body = JSON.parse(raw || '{}');
    } catch (err) {
      return respond(400, { error: 'Request body must be JSON.' }, origin);
    }
    const list = body && Array.isArray(body.entries) ? body.entries : null;
    if (!list) return respond(400, { error: 'Expected { "entries": [ { "ip": ..., "domain": ... } ] }.' }, origin);
    if (list.length === 0) return respond(400, { error: 'No entries were sent.' }, origin);
    if (list.length > MAX_PER_REQUEST) {
      return respond(413, { error: `At most ${MAX_PER_REQUEST} entries can be checked per request.` }, origin);
    }

    // Every entry is validated before any DNS or TLS lookup. Private addresses are rejected here (SSRF).
    const entries = [], invalid = [];
    list.forEach((e, index) => {
      const parsed = parseLine(`${e && e.ip}/${e && e.domain}`);
      if (parsed.ok) entries.push({ ip: parsed.ip, domain: parsed.domain });
      else invalid.push({ index, error: parsed.error });
    });
    if (invalid.length) return respond(400, { error: 'Some entries are invalid.', invalid }, origin);

    const deps = makeDeps();
    const results = await checkAll(entries, deps, { concurrency: MAX_PER_REQUEST, timeoutMs: CHECK_TIMEOUT_MS });
    return respond(200, { results, summary: summarize(results), checkedAt: new Date().toISOString() }, origin);
  };
}

exports.createHandler = createHandler;
exports.handler = createHandler();
