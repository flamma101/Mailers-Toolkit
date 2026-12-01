// Check B: TLS certificate for the domain, presented by the assigned IP on port 443.
// The domain is sent as SNI. Trust, dates and hostname are verified separately so each failure has its own reason.
const tls = require('tls');

// Default connector: connects to the IP, sends the domain as SNI, and returns the certificate and trust result.
function defaultConnectTls(ip, domain, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: ip, port: 443, servername: domain, rejectUnauthorized: false, timeout: timeoutMs });
    socket.once('secureConnect', () => {
      const out = {
        cert: socket.getPeerCertificate(false),
        authorized: socket.authorized,
        authorizationError: socket.authorizationError ? String(socket.authorizationError) : null,
      };
      socket.end();
      resolve(out);
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(Object.assign(new Error('TLS connection timed out'), { code: 'ETIMEDOUT' }));
    });
    socket.once('error', reject);
  });
}

async function checkSsl(ip, domain, connectTls, now = new Date()) {
  let info;
  try {
    info = await connectTls(ip, domain);
  } catch (err) {
    return { status: 'FAIL', reason: `TLS connection failed: ${err.code || err.message}` };
  }
  const cert = info.cert || {};
  if (!cert.valid_to || !cert.valid_from) {
    return { status: 'FAIL', reason: 'The server presented no certificate.' };
  }

  const from = new Date(cert.valid_from);
  const to = new Date(cert.valid_to);
  const san = String(cert.subjectaltname || '')
    .split(',').map(s => s.trim()).filter(s => s.startsWith('DNS:')).map(s => s.slice(4));
  const details = {
    issuer: (cert.issuer && (cert.issuer.O || cert.issuer.CN)) || '',
    subject: (cert.subject && cert.subject.CN) || '',
    san,
    validFrom: from.toISOString(),
    validTo: to.toISOString(),
    remainingDays: Math.floor((to - now) / 86400000),
  };

  if (now > to) return { status: 'FAIL', ...details, reason: `Certificate expired on ${to.toISOString().slice(0, 10)}.` };
  if (now < from) return { status: 'FAIL', ...details, reason: `Certificate is not valid until ${from.toISOString().slice(0, 10)}.` };

  if (tls.checkServerIdentity(domain, cert)) {
    return { status: 'FAIL', ...details, reason: `Hostname mismatch: the certificate does not cover ${domain}.` };
  }
  if (!info.authorized) {
    return { status: 'FAIL', ...details, reason: `Certificate is not trusted (${info.authorizationError || 'unknown reason'}).` };
  }
  return { status: 'PASS', ...details, reason: 'Certificate is trusted, valid, and matches the domain.' };
}

module.exports = { checkSsl, defaultConnectTls };
