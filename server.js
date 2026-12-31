import { createServer } from 'node:http';
import { readFileSync, writeFileSync, renameSync, mkdirSync, readdirSync, unlinkSync, existsSync, statSync } from 'node:fs';
import { createHash, createHmac, createPublicKey, randomBytes, randomUUID, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import { gzipSync, brotliCompressSync, constants as zlibConstants } from 'node:zlib';
import { join, extname, dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { queryCoins, getStats, getCoinByMint, getAnalytics, getLaunchReadiness, getAlertSettings, saveAlertSettings, markAlertSent, getMyLaunches, addMyLaunch, removeMyLaunch, setLatestSolPriceUsd, getWidgetSummary, validateTimezone, createAuthNonce, consumeAuthNonce, isWalletBlocked, getUserState, setUserStarred, createUserList, updateUserList, deleteUserList, addUserLaunch, removeUserLaunch, saveUserPreferences } from './db.js';
import { startTracker, stopTracker, trackerStats } from './tracker.js';
import { getCachedOrGenerateLaunchBrief, runSmartMetaTaggingTick } from './gemini.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';
const IS_PROD = process.env.NODE_ENV === 'production';
const SESSION_SECRET = (() => {
  if (process.env.SESSION_SECRET) {
    return createHash('sha256').update(process.env.SESSION_SECRET).digest();
  }
  const dbPath = process.env.DATABASE_PATH || '/data/pump_tracker.db';
  if (dbPath !== ':memory:') {
    const secretFile = join(dirname(dbPath), '.session_secret');
    try {
      if (existsSync(secretFile)) {
        const saved = readFileSync(secretFile, 'utf8').trim();
        if (saved.length >= 32) return Buffer.from(saved, 'hex');
      }
      const generated = randomBytes(32);
      mkdirSync(dirname(secretFile), { recursive: true });
      writeFileSync(secretFile, generated.toString('hex'), { mode: 0o600 });
      return generated;
    } catch {}
  }
  return randomBytes(32);
})();
const SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const WALLET_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SITE_AUTH_COOKIE = 'pumplive_auth';
const SITE_AUTH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const SITE_AUTH_MAX_AGE_SEC = 2592000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const LOGIN_FAILURES = new Map();

function getSitePassword() {
  return String(process.env.SITE_PASSWORD || '');
}

function getSiteUsername() {
  return String(process.env.SITE_USERNAME || 'admin').trim() || 'admin';
}

function isSiteAuthEnabled() {
  return getSitePassword().length > 0;
}

function timingSafeDigestEqual(a, b) {
  const ha = createHash('sha256').update(String(a ?? ''), 'utf8').digest();
  const hb = createHash('sha256').update(String(b ?? ''), 'utf8').digest();
  return timingSafeEqual(ha, hb);
}

function escapeLoginHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function signSiteAuthCookie(username, now = Date.now()) {
  const payloadObj = { u: username, iat: now, exp: now + SITE_AUTH_TTL_MS };
  const payload = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
  const sig = createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

function verifySiteAuthCookie(token, now = Date.now()) {
  if (!token || typeof token !== 'string') return false;
  const dot = token.indexOf('.');
  if (dot <= 0) return false;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  if (!payload || !sig) return false;
  const expected = createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  if (!timingSafeDigestEqual(sig, expected)) return false;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!data || typeof data.exp !== 'number' || data.exp <= now) return false;
    return timingSafeDigestEqual(data.u || '', getSiteUsername());
  } catch {
    return false;
  }
}

function buildSiteAuthCookieHeader(req, val, maxAgeSec) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || IS_PROD;
  return `${SITE_AUTH_COOKIE}=${encodeURIComponent(val)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps ? '; Secure' : ''}`;
}

function renderLoginPageHtml({ error = '', username = '' } = {}) {
  const errHtml = error
    ? `<div class="err" role="alert">${escapeLoginHtml(error)}</div>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Sign In — PumpLiveTracker</title>
  <style>
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Inter, Roboto, sans-serif; background: #0b0e14; color: #e5e7eb; }
    body { display: flex; align-items: center; justify-content: center; padding: 20px; background-image: radial-gradient(circle at 50% 0%, rgba(0, 255, 163, 0.08), transparent 48%); }
    .card { width: 100%; max-width: 360px; background: #111827; border: 1px solid rgba(255, 255, 255, 0.09); border-radius: 14px; padding: 26px 24px; box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55); }
    .brand { display: flex; align-items: center; gap: 10px; margin-bottom: 18px; }
    .icon-box { width: 34px; height: 34px; border-radius: 9px; background: rgba(0, 255, 163, 0.12); border: 1px solid rgba(0, 255, 163, 0.28); display: flex; align-items: center; justify-content: center; color: #00ffa3; flex-shrink: 0; }
    h1 { margin: 0; font-size: 17px; font-weight: 800; letter-spacing: -0.02em; color: #f9fafb; }
    .badge { display: inline-block; margin-top: 2px; font-size: 10px; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: #94a3b8; }
    label { display: block; font-size: 11.5px; font-weight: 600; color: #94a3b8; margin-bottom: 6px; }
    input { width: 100%; padding: 10px 12px; border-radius: 9px; border: 1px solid rgba(148, 163, 184, 0.22); background: #0b0e14; color: #f9fafb; font-size: 14px; outline: none; margin-bottom: 14px; }
    input:focus { border-color: #00ffa3; box-shadow: 0 0 0 3px rgba(0, 255, 163, 0.14); }
    button { width: 100%; padding: 10px 14px; border: 0; border-radius: 9px; background: linear-gradient(135deg, #059669, #10b981); color: #052e16; font-size: 13.5px; font-weight: 800; cursor: pointer; }
    button:hover { filter: brightness(1.06); }
    .err { margin-bottom: 14px; padding: 9px 11px; border-radius: 8px; background: rgba(239, 68, 68, 0.12); border: 1px solid rgba(239, 68, 68, 0.35); color: #fca5a5; font-size: 12px; line-height: 1.35; }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/login">
    <div class="brand">
      <div class="icon-box" aria-hidden="true">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round">
          <rect x="3" y="11" width="18" height="11" rx="2" ry="2"></rect>
          <path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
        </svg>
      </div>
      <div>
        <h1>PumpLiveTracker</h1>
        <span class="badge">Private Access</span>
      </div>
    </div>
    ${errHtml}
    <label for="username">Username</label>
    <input id="username" name="username" type="text" autocomplete="username" value="${escapeLoginHtml(username)}" required />
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" autofocus required />
    <button type="submit">Unlock Terminal</button>
  </form>
</body>
</html>`;
}
const WIDGET_API_KEY = (process.env.WIDGET_API_KEY || '').trim();
if (!WIDGET_API_KEY) {
  console.log('[Server] WIDGET_API_KEY is unset — /api/v1/widget-summary running in open local-dev mode');
}

const WIDGET_CACHE_TTL_MS = 20000;
const WIDGET_CACHE = new Map();
const ROUTE_CACHE_TTL_MS = 60 * 1000;
const ROUTE_CACHE_MAX_ENTRIES = 128;
const ROUTE_CACHE = new Map();
const ROUTE_INFLIGHT = new Map();

function getCachedRouteJson(cacheKey, computeFn) {
  const now = Date.now();
  const cached = ROUTE_CACHE.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return Promise.resolve(cached.data);
  }
  if (cached) ROUTE_CACHE.delete(cacheKey);

  const inflight = ROUTE_INFLIGHT.get(cacheKey);
  if (inflight) return inflight;

  const p = Promise.resolve().then(computeFn).then((data) => {
    const exp = Date.now() + ROUTE_CACHE_TTL_MS;
    if (ROUTE_CACHE.size >= ROUTE_CACHE_MAX_ENTRIES) {
      for (const [k, v] of ROUTE_CACHE) {
        if (v.expiresAt <= Date.now()) ROUTE_CACHE.delete(k);
      }
      if (ROUTE_CACHE.size >= ROUTE_CACHE_MAX_ENTRIES) {
        ROUTE_CACHE.delete(ROUTE_CACHE.keys().next().value);
      }
    }
    ROUTE_CACHE.set(cacheKey, { data, expiresAt: exp });
    return data;
  }).finally(() => {
    ROUTE_INFLIGHT.delete(cacheKey);
  });
  ROUTE_INFLIGHT.set(cacheKey, p);
  return p;
}

function safeEqualStrings(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function verifyWidgetApiKey(req) {
  if (!WIDGET_API_KEY) return true;
  const xKey = req.headers['x-widget-key'];
  if (typeof xKey === 'string' && safeEqualStrings(xKey.trim(), WIDGET_API_KEY)) {
    return true;
  }
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match && safeEqualStrings(match[1].trim(), WIDGET_API_KEY)) {
      return true;
    }
  }
  return false;
}

const LAUNCHBAR_ALLOWED_PATHS = new Set(['/api/launch-readiness', '/api/analytics', '/api/timeline', '/api/ai/launch-brief']);

export function hasValidLaunchBarKey(req) {
  const expectedKey = (process.env.LAUNCHBAR_API_KEY || '').trim();
  if (!expectedKey) return false;
  const xKey = req?.headers?.['x-launchbar-key'];
  if (typeof xKey === 'string' && safeEqualStrings(xKey.trim(), expectedKey)) {
    return true;
  }
  const auth = req?.headers?.authorization;
  if (typeof auth === 'string') {
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match && safeEqualStrings(match[1].trim(), expectedKey)) {
      return true;
    }
  }
  return false;
}

const BLOCKED_BOT_RE = /\b(httrack|wget|curl|python-requests|scrapy|firecrawl|diffbot|gptbot|chatgpt-user|claudebot|anthropic-ai|ccbot|bytespider|perplexitybot|amazonbot|meta-externalagent)\b/i;
const HEADLESS_BOT_RE = /\b(headlesschrome|playwright|puppeteer)\b/i;

const RATE_BUCKETS = new Map();
function checkRateLimit(ip, bucketKey, maxPerMin) {
  const now = Date.now();
  const key = `${ip}:${bucketKey}`;
  let arr = RATE_BUCKETS.get(key);
  if (!arr) {
    arr = [];
    RATE_BUCKETS.set(key, arr);
  }
  while (arr.length && (now - arr[0]) > 60000) arr.shift();
  if (arr.length >= maxPerMin) {
    const retrySec = Math.max(1, Math.ceil((60000 - (now - arr[0])) / 1000));
    return { allowed: false, retrySec };
  }
  arr.push(now);
  if (RATE_BUCKETS.size > 5000) {
    const first = RATE_BUCKETS.keys().next().value;
    if (first) RATE_BUCKETS.delete(first);
  }
  return { allowed: true, retrySec: 0 };
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'] || req.headers['fly-client-ip'] || '';
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.socket?.remoteAddress || 'unknown';
}

function signSessionToken(ts = Date.now()) {
  const payload = String(ts);
  const sig = createHmac('sha256', SESSION_SECRET).update(payload).digest('hex').slice(0, 32);
  return `${payload}.${sig}`;
}

function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const ts = Number(parts[0]);
  if (!Number.isFinite(ts) || ts <= 0 || (Date.now() - ts) > SESSION_TTL_MS) return false;
  const expected = createHmac('sha256', SESSION_SECRET).update(parts[0]).digest('hex').slice(0, 32);
  const a = Buffer.from(parts[1]);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0 && part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return '';
}

const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const B58_MAP = new Map([...B58_ALPHABET].map((c, i) => [c, i]));
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function decodeBase58(str) {
  if (!str || typeof str !== 'string') return null;
  const bytes = [0];
  for (const ch of str) {
    const val = B58_MAP.get(ch);
    if (val === undefined) return null;
    let carry = val;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  for (let i = 0; i < str.length && str[i] === '1'; i++) bytes.push(0);
  return Buffer.from(bytes.reverse());
}

export function verifySolanaSignature(walletAddress, message, signatureBase58) {
  try {
    const pubBytes = decodeBase58(walletAddress);
    const sigBytes = decodeBase58(signatureBase58);
    if (!pubBytes || pubBytes.length !== 32 || !sigBytes || sigBytes.length !== 64) return false;
    const keyObj = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, pubBytes]),
      format: 'der',
      type: 'spki'
    });
    return cryptoVerify(null, Buffer.from(String(message || ''), 'utf8'), keyObj, sigBytes);
  } catch {
    return false;
  }
}

function signWalletCookie(address, now = Date.now()) {
  const exp = now + WALLET_SESSION_TTL_MS;
  const payload = `${address}.${exp}`;
  const sig = createHmac('sha256', SESSION_SECRET).update(payload).digest('hex').slice(0, 32);
  return `${payload}.${sig}`;
}

function verifyWalletCookie(token) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [address, expStr, sig] = parts;
  const exp = Number(expStr);
  if (!address || !Number.isFinite(exp) || exp <= Date.now()) return null;
  const expected = createHmac('sha256', SESSION_SECRET).update(`${address}.${expStr}`).digest('hex').slice(0, 32);
  if (!safeEqualStrings(sig, expected)) return null;
  if (isWalletBlocked(address)) return null;
  return address;
}

function buildWalletCookieHeader(req, val, maxAgeSec) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || IS_PROD;
  return `plt_wallet=${encodeURIComponent(val)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${isHttps ? '; Secure' : ''}`;
}

const CSP_HEADER = [
  "default-src 'self'",
  "frame-ancestors 'none'",
  "script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https: http:",
  "connect-src 'self' https://api.binance.com https://api.coinbase.com https://api.dexscreener.com https://frontend-api-v3.pump.fun",
  "font-src 'self' data:"
].join('; ');

function applySecurityHeaders(headers) {
  headers['X-Frame-Options'] = 'DENY';
  headers['X-Content-Type-Options'] = 'nosniff';
  headers['Referrer-Policy'] = 'strict-origin-when-cross-origin';
  headers['Content-Security-Policy'] = CSP_HEADER;
  return headers;
}

const BUILD_HASH = (() => {
  try {
    return createHash('sha256').update(readFileSync(join(__dirname, 'public', 'index.html'))).digest('hex').slice(0, 8);
  } catch {
    return String(Date.now());
  }
})();

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function matchesETag(req, etag) {
  const ifNoneMatch = req?.headers['if-none-match'];
  if (!ifNoneMatch || !etag) return false;
  const tags = String(ifNoneMatch).split(',').map(s => s.trim());
  return tags.includes('*') || tags.includes(etag);
}

function compressBuffer(req, headers, bodyBuf) {
  if (bodyBuf.length < 256) return bodyBuf;
  const acceptEnc = String(req?.headers['accept-encoding'] || '').toLowerCase();
  if (/\bbr\b/.test(acceptEnc)) {
    headers['Content-Encoding'] = 'br';
    return brotliCompressSync(bodyBuf, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
  }
  if (/\bgzip\b/.test(acceptEnc)) {
    headers['Content-Encoding'] = 'gzip';
    return gzipSync(bodyBuf);
  }
  return bodyBuf;
}

function sendJson(res, statusCode, data, extraHeaders = {}) {
  const req = res._req;
  const isLaunchBar = Boolean(req?._isLaunchBar);
  let bodyBuf = Buffer.from(JSON.stringify(data), 'utf8');
  const headers = applySecurityHeaders({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': (!isLaunchBar && statusCode === 200) ? 'private, no-cache, must-revalidate' : 'private, no-store',
    'Vary': 'Accept-Encoding',
    ...extraHeaders
  });

  if (!isLaunchBar && statusCode === 200 && bodyBuf.length >= 256) {
    const etag = `"${createHash('sha1').update(bodyBuf).digest('base64url').slice(0, 16)}"`;
    headers['ETag'] = etag;
    if (matchesETag(req, etag)) {
      res.writeHead(304, headers);
      return res.end();
    }
  }

  bodyBuf = compressBuffer(req, headers, bodyBuf);
  res.writeHead(statusCode, headers);
  res.end(bodyBuf);
}

const LAUNCHBAR_MAX_BYTES = 10 * 1024 * 1024;
const LAUNCHBAR_BACKUP_KEEP = 14;
const LAUNCHBAR_SLOT_HISTORY_MAX = 20;
const PLAN_CACHE_TTL_MS = 5 * 60 * 1000;
const PLAN_CACHE_MAX_ENTRIES = 32;
const PLAN_CACHE = new Map();

function getTzOffsetMinutesLocal(tz, ms) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      timeZoneName: 'shortOffset'
    }).formatToParts(new Date(ms));
    const raw = parts.find(p => p.type === 'timeZoneName')?.value || 'GMT+0';
    const m = raw.match(/GMT([+-])(\d{1,2})(?::?(\d{2}))?/i);
    if (!m) return 0;
    const sign = m[1] === '-' ? -1 : 1;
    return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3] || '0', 10));
  } catch {
    return 240; // Asia/Dubai fallback (UTC+4)
  }
}

function tzLabelFor(tz) {
  return tz === 'Asia/Dubai' ? 'GST' : tz.split('/').pop().replace(/_/g, ' ');
}

function formatSubSlotLabel(startMin, endMin, tz) {
  const pad = (n) => String(n).padStart(2, '0');
  const sh = Math.floor(startMin / 60);
  const sm = startMin % 60;
  const eh = Math.floor(endMin / 60);
  const em = endMin % 60;
  return `${pad(sh)}:${pad(sm)}–${pad(eh)}:${pad(em)} ${tzLabelFor(tz)}`;
}

function allocateLargestRemainder(weights, total) {
  if (!weights.length || total <= 0) return weights.map(() => 0);
  const sum = weights.reduce((a, b) => a + b, 0);
  const normWeights = sum > 0 ? weights : weights.map(() => 1);
  const normSum = normWeights.reduce((a, b) => a + b, 0);
  const raw = normWeights.map((w, i) => {
    const exact = (w / normSum) * total;
    const floor = Math.floor(exact);
    return { i, floor, rem: exact - floor };
  });
  let remLeft = total - raw.reduce((a, x) => a + x.floor, 0);
  raw.sort((a, b) => (b.rem - a.rem) || (a.i - b.i));
  for (let k = 0; k < raw.length && remLeft > 0; k++) {
    raw[k].floor += 1;
    remLeft -= 1;
  }
  const out = new Array(weights.length).fill(0);
  for (const x of raw) out[x.i] = x.floor;
  return out;
}

export function buildLaunchBarPlan({
  days = 7,
  target = 100,
  devCohort = 'micro',
  tz = 'Asia/Dubai',
  now = Date.now(),
  readinessOverride = null,
  analyticsOverride = null
} = {}) {
  const normDays = clampInt(days, 7, 1, 14);
  const normTarget = clampInt(target, 100, 1, 500);
  const cohortRaw = String(devCohort || 'micro').trim().toLowerCase();
  const normCohort = ['micro', 'small', 'all'].includes(cohortRaw) ? cohortRaw : 'micro';
  const validTz = validateTimezone(tz || 'Asia/Dubai', 'Asia/Dubai');
  const tzOffsetMin = getTzOffsetMinutesLocal(validTz, now);

  const readiness = readinessOverride || getLaunchReadiness({
    solPrice: solPriceCache.price,
    solChange24h: solPriceCache.change24h,
    fearAndGreed: marketStatusCache.fear_and_greed,
    lookback: 'weighted',
    horizonHours: 72,
    tz: validTz,
    devCohort: normCohort,
    compact: true,
    now
  });
  const analytics = analyticsOverride || getAnalytics('7d', now, { tzOffsetMin, devCohort: normCohort });
  const forecastSlots = Array.isArray(readiness.forecast_slots) ? readiness.forecast_slots : [];
  const allHourly = Array.isArray(analytics.launch_calculator?.hourly_matrix) ? analytics.launch_calculator.hourly_matrix : [];
  const dayHourMatrix = Array.isArray(analytics.day_hour_matrix) ? analytics.day_hour_matrix : [];
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  // Collect avoided traps from 72h forecast & 7d matrices
  const trapMap = new Map();
  const pushTrap = (key, entry) => {
    if (!trapMap.has(key) && trapMap.size < 24) trapMap.set(key, entry);
  };
  for (const s of forecastSlots) {
    const isOut = Boolean(s.outlier_trap || s.outlierTrap);
    const isDev = Boolean(s.dev_pumped_trap || s.devPumpedTrap);
    if (!isOut && !isDev) continue;
    pushTrap(s.slot_iso || `${s.weekday}-${s.local_hour}`, {
      slot_iso: s.slot_iso || null,
      weekday: s.weekday || '',
      local_hour: Number(s.local_hour ?? 0),
      local_label: s.local_label || formatSubSlotLabel(Number(s.local_hour ?? 0) * 60, Number(s.local_hour ?? 0) * 60 + 59, validTz),
      type: isOut && isDev ? 'BOTH' : (isOut ? 'OUTLIER_TRAP' : 'DEV_PUMPED'),
      score: Math.round(Number(s.score || 0)),
      grade: s.grade || 'D',
      reason: isOut && isDev
        ? 'Single-coin outlier spike & >50% heavy-dev pumped breakouts'
        : (isOut ? 'Single-coin outlier spike inflates this hour' : '>50% of breakouts came from >1 SOL dev buys')
    });
  }
  for (let dow = 0; dow < dayHourMatrix.length; dow++) {
    const hrs = dayHourMatrix[dow]?.hours || [];
    for (let h = 0; h < hrs.length; h++) {
      const c = hrs[h];
      const isOut = Boolean(c?.is_outlier_trap);
      const isDev = Boolean(c?.devPumpedTrap);
      if (!isOut && !isDev) continue;
      pushTrap(`${dayNames[dow]}-${h}`, {
        slot_iso: null,
        weekday: dayNames[dow],
        local_hour: h,
        local_label: formatSubSlotLabel(h * 60, h * 60 + 59, validTz),
        type: isOut && isDev ? 'BOTH' : (isOut ? 'OUTLIER_TRAP' : 'DEV_PUMPED'),
        score: Math.round(Number(c?.score || 0)),
        grade: c?.grade || 'D',
        reason: isOut && isDev
          ? 'Single-coin outlier spike & >50% heavy-dev pumped breakouts'
          : (isOut ? 'Single-coin outlier spike inflates this hour' : '>50% of breakouts came from >1 SOL dev buys')
      });
    }
  }

  // Group future non-trap forecast slots by local YYYY-MM-DD
  const localDateKey = (ms) => new Date(ms + tzOffsetMin * 60000).toISOString().slice(0, 10);
  const forecastByDate = new Map();
  for (const s of forecastSlots) {
    const ms = Date.parse(s.slot_iso || '');
    if (!Number.isFinite(ms) || ms <= now) continue;
    if (s.outlier_trap || s.outlierTrap || s.dev_pumped_trap || s.devPumpedTrap) continue;
    const dk = localDateKey(ms);
    if (!forecastByDate.has(dk)) forecastByDate.set(dk, []);
    const medVol = Math.round(Number(s.median_vol_usd || 0));
    const gradRate = Number(s.graduation_rate_pct || 0);
    forecastByDate.get(dk).push({
      hourStartUtcMs: ms,
      localHour: Number(s.local_hour ?? new Date(ms + tzOffsetMin * 60000).getUTCHours()),
      source: 'forecast_72h',
      score: Math.max(0, Number(s.score || 0)),
      grade: s.grade || 'D',
      breakout_rate_pct: Number(s.breakout_rate_pct || 0),
      graduation_rate_pct: gradRate,
      median_vol_usd: medVol,
      est_creator_fee_usd: Math.round(medVol * 0.003 * 100) / 100,
      fee_tooltip: gradRate > 0 ? `Base fee on med vol (0.30%) • ${gradRate}% grad rate` : 'Base fee on med vol (0.30%)'
    });
  }

  // Build day skeletons (Day 1..normDays in target timezone)
  const baseLocalMs = Math.floor((now + tzOffsetMin * 60000) / 86400000) * 86400000;
  const dayBuckets = [];
  for (let d = 0; d < normDays; d++) {
    const dayLocalMs = baseLocalMs + d * 86400000;
    const dObj = new Date(dayLocalMs);
    const dateKey = dObj.toISOString().slice(0, 10);
    const dow = dObj.getUTCDay();
    const weekday = dayNames[dow];
    let candidates = [];

    if (d < 3 && forecastByDate.has(dateKey)) {
      candidates = forecastByDate.get(dateKey);
    } else {
      // Extrapolate Days 4..N (or uncovered days) from strongest non-trap weekday/all-day cells
      const dowHours = dayHourMatrix[dow]?.hours || [];
      for (let h = 0; h < 24; h++) {
        const hourStartUtcMs = dayLocalMs + h * 3600000 - tzOffsetMin * 60000;
        if (hourStartUtcMs <= now) continue;
        const utcH = new Date(hourStartUtcMs).getUTCHours();
        const dayCell = dowHours[h] || null;
        const allCell = allHourly.find(m => m.hour === utcH) || null;
        if (dayCell?.is_outlier_trap || dayCell?.devPumpedTrap || allCell?.is_outlier_trap || allCell?.devPumpedTrap) {
          continue;
        }
        const useDay = Boolean(dayCell && Number(dayCell.launches || 0) >= 5);
        const src = useDay ? dayCell : (allCell || dayCell || {});
        const medVol = Math.round(Number(src.median_vol || 0));
        const gradRate = Number(src.migration_rate || 0);
        candidates.push({
          hourStartUtcMs,
          localHour: h,
          source: 'extrapolated_7d',
          score: Math.max(0, Number(src.score || 0)),
          grade: src.grade || 'D',
          breakout_rate_pct: Number(src.breakout_rate || 0),
          graduation_rate_pct: gradRate,
          median_vol_usd: medVol,
          est_creator_fee_usd: Math.round(medVol * 0.003 * 100) / 100,
          fee_tooltip: gradRate > 0 ? `Base fee on med vol (0.30%) • ${gradRate}% grad rate` : 'Base fee on med vol (0.30%)'
        });
      }
      // Keep strongest non-trap windows (up to 16 best hours per extrapolated day)
      candidates.sort((a, b) => (b.score - a.score) || (a.localHour - b.localHour));
      if (candidates.length > 16) candidates = candidates.slice(0, 16);
    }

    // Last-resort safeguard only if every single hour in a test/empty DB was flagged as a trap
    if (candidates.length === 0) {
      for (let h = 0; h < 24; h++) {
        const hourStartUtcMs = dayLocalMs + h * 3600000 - tzOffsetMin * 60000;
        if (hourStartUtcMs <= now) continue;
        if (candidates.length < 4) {
          candidates.push({
            hourStartUtcMs,
            localHour: h,
            source: 'fallback_open',
            score: 0,
            grade: 'D',
            breakout_rate_pct: 0,
            graduation_rate_pct: 0,
            median_vol_usd: 0,
            est_creator_fee_usd: 0,
            fee_tooltip: 'Base fee on med vol (0.30%)'
          });
        }
      }
    }

    dayBuckets.push({
      day_number: d + 1,
      date: dateKey,
      weekday,
      source: d < 3 && forecastByDate.has(dateKey) ? 'forecast_72h' : 'extrapolated_7d',
      candidates: candidates.sort((a, b) => a.hourStartUtcMs - b.hourStartUtcMs)
    });
  }

  // Allocate exact target coins across days, preferring non-dead A/A+ hours (max 2 coins/hour)
  const isStrongHour = (c) => c.score >= 70 || /^A/i.test(String(c.grade || ''));
  const isDeadHour = (c) => c.score < 50 || (c.breakout_rate_pct <= 0 && c.median_vol_usd < 100);
  const nonDeadPool = (list) => list.filter(c => !isDeadHour(c));

  const dayMeta = dayBuckets.map(d => {
    const nonDead = nonDeadPool(d.candidates);
    const strong = nonDead.filter(isStrongHour);
    const preferred = strong.length > 0 ? strong : (nonDead.length > 0 ? nonDead : d.candidates);
    return {
      nonDead,
      strong,
      preferred,
      cap2: Math.max(0, (nonDead.length > 0 ? nonDead.length : d.candidates.length) * 2),
      weight: preferred.reduce((sum, c) => sum + Math.max(10, c.score), 0)
    };
  });

  const totalCap2 = dayMeta.reduce((sum, m) => sum + m.cap2, 0);
  const dailyTargets = new Array(dayBuckets.length).fill(0);
  if (dayBuckets.some(d => d.candidates.length > 0)) {
    if (totalCap2 >= normTarget) {
      // Respect per-day 2-coin/hr clean-hour capacity so short partial days don't over-allocate
      let remaining = normTarget;
      const openIdx = dayMeta.map((m, i) => (m.cap2 > 0 ? i : -1)).filter(i => i >= 0);
      while (remaining > 0 && openIdx.length > 0) {
        const subWeights = openIdx.map(i => dayMeta[i].weight);
        const share = allocateLargestRemainder(subWeights, remaining);
        let filled = 0;
        const stillOpen = [];
        for (let k = 0; k < openIdx.length; k++) {
          const di = openIdx[k];
          const room = dayMeta[di].cap2 - dailyTargets[di];
          const give = Math.min(room, share[k]);
          dailyTargets[di] += give;
          filled += give;
          if (dailyTargets[di] < dayMeta[di].cap2) stillOpen.push(di);
        }
        remaining -= filled;
        if (filled === 0) break;
        openIdx.length = 0;
        openIdx.push(...stillOpen);
      }
    } else {
      const fallbackTargets = allocateLargestRemainder(dayMeta.map(m => m.weight), normTarget);
      for (let i = 0; i < fallbackTargets.length; i++) dailyTargets[i] = fallbackTargets[i];
    }
  }

  const pickHourAllocations = (candidates, targetCoins) => {
    if (targetCoins <= 0 || candidates.length === 0) return new Map();
    const byScore = (list) => [...list].sort((a, b) => (b.score - a.score) || (a.hourStartUtcMs - b.hourStartUtcMs));
    const nonDead = byScore(nonDeadPool(candidates));
    const strong = nonDead.filter(isStrongHour);
    const otherNonDead = nonDead.filter(c => !isStrongHour(c));
    const dead = byScore(candidates.filter(isDeadHour));

    // When A/A+ hours alone can cover the day at max 2/hr, avoid weak B/C/D hours altogether
    const orderedPool = (strong.length * 2 >= targetCoins)
      ? strong
      : (nonDead.length * 2 >= targetCoins ? [...strong, ...otherNonDead] : [...strong, ...otherNonDead, ...dead]);

    const counts = new Map();
    if (orderedPool.length * 2 >= targetCoins) {
      let left = targetCoins;
      // Pass 1: 1 coin per clean hour, top-scored first
      for (const c of orderedPool) {
        if (left <= 0) break;
        counts.set(c.hourStartUtcMs, 1);
        left--;
      }
      // Pass 2: split strongest hours into :00–:29 and :30–:59 (max 2 coins/hour)
      for (const c of orderedPool) {
        if (left <= 0) break;
        counts.set(c.hourStartUtcMs, 2);
        left--;
      }
    } else {
      // Extreme target > 2x available hours: distribute evenly across orderedPool
      const weights = orderedPool.map(c => Math.max(10, c.score));
      const alloc = allocateLargestRemainder(weights, targetCoins);
      for (let i = 0; i < orderedPool.length; i++) {
        if (alloc[i] > 0) counts.set(orderedPool[i].hourStartUtcMs, alloc[i]);
      }
    }
    return counts;
  };

  const daysOut = dayBuckets.map((d, idx) => {
    const targetCoins = dailyTargets[idx];
    const hourCounts = pickHourAllocations(d.candidates, targetCoins);
    const slots = [];
    for (const c of d.candidates) {
      const k = hourCounts.get(c.hourStartUtcMs) || 0;
      if (k <= 0) continue;
      // Emit ONLY the non-overlapping sub-slots (never emit a duplicate parent full-hour slot)
      for (let si = 0; si < k; si++) {
        const startOffsetMin = Math.floor((si * 60) / k);
        const endOffsetMin = Math.floor(((si + 1) * 60) / k) - 1;
        const startTotalMin = c.localHour * 60 + startOffsetMin;
        const endTotalMin = c.localHour * 60 + endOffsetMin;
        const slotIso = new Date(c.hourStartUtcMs + startOffsetMin * 60000).toISOString();
        slots.push({
          slot_iso: slotIso,
          scheduled_at: slotIso,
          launch_date: d.date,
          local_hour: c.localHour,
          sub_slot_index: si + 1,
          sub_slot_total: k,
          time_window: formatSubSlotLabel(startTotalMin, endTotalMin, validTz),
          source: c.source,
          score: Math.round(c.score),
          grade: c.grade,
          breakout_rate_pct: c.breakout_rate_pct,
          graduation_rate_pct: c.graduation_rate_pct,
          median_vol_usd: c.median_vol_usd,
          est_creator_fee_usd: c.est_creator_fee_usd,
          fee_tooltip: c.fee_tooltip || 'Base fee on med vol (0.30%)',
          outlier_trap: false,
          dev_pumped_trap: false,
          status: 'clean',
          ai_reason: `Plan ${c.grade} (${Math.round(c.score)}/100) · Brk ${c.breakout_rate_pct}% · Grad ${c.graduation_rate_pct}% · Med $${c.median_vol_usd}`
        });
      }
    }
    slots.sort((a, b) => Date.parse(a.slot_iso) - Date.parse(b.slot_iso));
    return {
      day_number: d.day_number,
      date: d.date,
      weekday: d.weekday,
      source: d.source,
      target_coins: slots.length,
      slots
    };
  });

  const wd = analytics.winner_dna || {};
  return {
    generated_at: new Date(now).toISOString(),
    tz: validTz,
    days_count: normDays,
    target_coins: daysOut.reduce((sum, d) => sum + d.target_coins, 0),
    devCohort: normCohort,
    devBuyCoveragePct: analytics.devBuyCoveragePct ?? readiness.devBuyCoveragePct ?? 0,
    readiness: {
      score: readiness.score,
      verdict: readiness.verdict,
      verdict_label: readiness.verdict_label,
      takeaway: readiness.takeaway
    },
    data_window: readiness.data_window || null,
    winner_dna: {
      graduation_rate_pct: Number(analytics.summary?.migration_rate_pct || 0),
      graduated_count: Number(wd.graduated_count || 0),
      median_duration_min: Math.round(Number(wd.graduated_median_duration_sec || 0) / 60),
      x_and_website_pct: Number(wd.graduated_socials?.any_social_pct || wd.graduated_socials?.website_pct || 0),
      twitter_pct: Number(wd.graduated_socials?.twitter_pct || 0),
      website_pct: Number(wd.graduated_socials?.website_pct || 0),
      fee_ladder: wd.fee_ladder || { median_active_usd: 0, top25_runner_usd: 0, graduated_pumpswap_usd: 0 },
      rules: { kill_min: '5–8m', wrap_min: '25m' }
    },
    avoided_traps: [...trapMap.values()],
    days: daysOut
  };
}

function getCachedLaunchBarPlan(params) {
  const key = `plan|d=${params.days}|t=${params.target}|c=${params.devCohort}|tz=${params.tz}`;
  const now = Date.now();
  const cached = PLAN_CACHE.get(key);
  if (cached && cached.expiresAt > now) return cached.data;
  if (cached) PLAN_CACHE.delete(key);
  const data = buildLaunchBarPlan(params);
  if (PLAN_CACHE.size >= PLAN_CACHE_MAX_ENTRIES) {
    for (const [k, v] of PLAN_CACHE) {
      if (v.expiresAt <= now) PLAN_CACHE.delete(k);
    }
    if (PLAN_CACHE.size >= PLAN_CACHE_MAX_ENTRIES) PLAN_CACHE.delete(PLAN_CACHE.keys().next().value);
  }
  PLAN_CACHE.set(key, { data, expiresAt: now + PLAN_CACHE_TTL_MS });
  return data;
}

function renderPlanPageHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>LaunchBar — 100-Coin / 7-Day Launch Plan</title>
<style>
  :root{--bg:#090d16;--card:#0f172a;--card2:#131d33;--border:#1e293b;--text:#f1f5f9;--muted:#94a3b8;--green:#10b981;--cyan:#38bdf8;--amber:#f59e0b;--red:#f87171}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font:13.5px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
  .wrap{max-width:1180px;margin:0 auto;padding:18px 16px 48px}
  .card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:14px 16px}
  .header{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;margin-bottom:14px}
  .title{font-size:19px;font-weight:800;letter-spacing:-0.02em;display:flex;align-items:center;gap:10px;flex-wrap:wrap}
  .pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:11px;font-weight:700;font-variant-numeric:tabular-nums;border:1px solid var(--border);background:var(--card2);color:var(--text)}
  .pill.safe{background:rgba(16,185,129,.14);border-color:rgba(16,185,129,.4);color:#34d399}
  .pill.caution{background:rgba(245,158,11,.14);border-color:rgba(245,158,11,.4);color:#fbbf24}
  .pill.wait{background:rgba(248,113,113,.14);border-color:rgba(248,113,113,.4);color:#f87171}
  .pill.info{background:rgba(56,189,248,.12);border-color:rgba(56,189,248,.35);color:#38bdf8}
  button{background:var(--card2);color:var(--text);border:1px solid var(--border);border-radius:8px;padding:7px 12px;font-size:12px;font-weight:600;cursor:pointer;transition:.15s}
  button:hover{border-color:#334155;background:#1a2742}
  button.primary{background:rgba(16,185,129,.18);border-color:rgba(16,185,129,.45);color:#34d399}
  button.primary:hover{background:rgba(16,185,129,.28)}
  button.active{background:#10b981;border-color:#10b981;color:#052e22}
  button.added{background:rgba(148,163,184,.1);border-color:rgba(148,163,184,.25);color:#94a3b8;cursor:default}
  button.mini{padding:4px 9px;font-size:11px;border-radius:6px;white-space:nowrap}
  .hi{color:#34d399;font-weight:700}.lo{color:#475569}
  tr.next-slot td:first-child{box-shadow:inset 3px 0 0 #10b981}
  tr.next-slot{background:rgba(16,185,129,.06)}
  .pill-btn{cursor:pointer}.pill-btn:hover{filter:brightness(1.15)}
  .seg{display:inline-flex;border:1px solid var(--border);border-radius:8px;overflow:hidden;margin-left:auto}
  .seg button{border:none;border-radius:0;padding:6px 10px;font-size:11px}
  .seg button+button{border-left:1px solid var(--border)}
  .actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
  .dna{display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:10px;margin-bottom:14px}
  .dna .k{font-size:10px;font-weight:700;color:var(--muted);letter-spacing:.05em;text-transform:uppercase}
  .dna .v{font-size:15px;font-weight:800;margin-top:3px;font-variant-numeric:tabular-nums}
  .dna .s{font-size:11px;color:var(--muted);margin-top:2px}
  .days{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:14px;align-items:center}
  .day-head{display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px}
  .tbl-wrap{overflow-x:auto}
  table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;min-width:680px}
  th{font-size:10.5px;text-transform:uppercase;letter-spacing:.05em;color:var(--muted);text-align:left;padding:8px 10px;border-bottom:1px solid var(--border)}
  td{padding:9px 10px;border-bottom:1px solid rgba(30,41,59,.65);vertical-align:middle}
  tr:last-child td{border-bottom:none}
  .grade{display:inline-flex;align-items:center;gap:4px;font-weight:800;font-size:11.5px;padding:2px 7px;border-radius:6px;background:rgba(16,185,129,.14);color:#34d399}
  .grade.b{background:rgba(56,189,248,.14);color:#38bdf8}.grade.c{background:rgba(245,158,11,.14);color:#fbbf24}.grade.d{background:rgba(148,163,184,.14);color:#94a3b8}
  .unlock{max-width:380px;margin:12vh auto;padding:24px}
  input[type=password],input[type=text]{width:100%;padding:10px 12px;border-radius:8px;border:1px solid var(--border);background:var(--bg);color:var(--text);font-size:13px;margin:10px 0}
  .err{color:var(--red);font-size:12px;min-height:18px;margin-bottom:6px}
  .toast{position:fixed;bottom:18px;right:18px;background:#0f172a;border:1px solid rgba(16,185,129,.5);color:#f1f5f9;padding:10px 14px;border-radius:10px;font-size:12px;font-weight:600;display:none;z-index:99}
  details summary{cursor:pointer;color:var(--amber);font-weight:700;font-size:12px}
  .trap-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px;margin-top:10px}
  .trap-item{background:rgba(245,158,11,.08);border:1px solid rgba(245,158,11,.28);border-radius:8px;padding:8px 10px;font-size:11.5px}
</style>
</head>
<body>
<div id="unlockView" class="wrap" style="display:none">
  <div class="card unlock">
    <div class="title" style="font-size:17px">LaunchBar Plan <span class="pill info">Private</span></div>
    <p style="color:var(--muted);font-size:12px;margin:6px 0 10px">Enter your <code>X-LaunchBar-Key</code> once. Saved locally in this browser.</p>
    <form id="unlockForm">
      <input id="keyInput" type="password" placeholder="X-LaunchBar-Key" autocomplete="current-password" autofocus required />
      <div id="unlockErr" class="err"></div>
      <button type="submit" class="primary" style="width:100%;padding:9px">Unlock 100-Coin Plan</button>
    </form>
  </div>
</div>

<div id="appView" class="wrap" style="display:none">
  <div class="header">
    <div>
      <div class="title">
        <span id="planTitle">100 coins / 7 days</span>
        <span id="verdictPill" class="pill">—</span>
        <span id="cohortPill" class="pill info">Micro ≤0.5 SOL</span>
      </div>
      <div id="planMeta" style="color:var(--muted);font-size:11.5px;margin-top:3px">Loading live data…</div>
    </div>
    <div class="actions">
      <button id="refreshBtn">Refresh</button>
      <button id="lockBtn">Lock</button>
    </div>
  </div>

  <div id="dnaStrip" class="dna"></div>
  <div id="dayTabs" class="days"></div>
  <div id="planDays"></div>
  <div id="trapsBox" class="card" style="margin-top:14px;display:none"></div>
</div>
<div id="toast" class="toast"></div>

<script>
const KEY_STORAGE = 'launchbar_plan_key';
let planData = null;
let activeDay = 'all';
let sortMode = 'time';
let existingSlotIsos = new Set();

const esc = (s) => String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
const money = (n) => { const v = Number(n || 0); return v >= 1000 ? '$' + (v/1000).toFixed(1) + 'K' : '$' + Math.round(v); };
const feeMoney = (n) => {
  const v = Number(n || 0);
  if (!(v > 0)) return '$0';
  if (v < 0.01) return '<$0.01';
  if (v < 10) return '$' + v.toFixed(2);
  if (v < 1000) return '$' + Math.round(v);
  return '$' + (v / 1000).toFixed(1) + 'K';
};
const toast = (msg) => { const el = document.getElementById('toast'); el.textContent = msg; el.style.display = 'block'; clearTimeout(window._t); window._t = setTimeout(() => el.style.display = 'none', 3200); };
const getKey = () => localStorage.getItem(KEY_STORAGE) || '';

async function fetchExistingStateIsos(key) {
  try {
    const r = await fetch('/api/launchbar/state', { headers: { 'X-LaunchBar-Key': key } });
    if (!r.ok) return;
    const st = await r.json();
    const list = Array.isArray(st.launches) ? st.launches : [];
    existingSlotIsos = new Set(list.map(s => String(s.slot_iso || s.scheduled_at || '')).filter(Boolean));
  } catch {}
}

async function fetchPlan() {
  const key = getKey();
  if (!key) { showUnlock(''); return; }
  const res = await fetch('/api/launchbar/plan?days=7&target=100&devCohort=micro&tz=Asia/Dubai', {
    headers: { 'X-LaunchBar-Key': key }
  });
  if (res.status === 401 || res.status === 403) {
    localStorage.removeItem(KEY_STORAGE);
    showUnlock('Invalid or expired X-LaunchBar-Key.');
    return;
  }
  if (!res.ok) { toast('Failed to load plan (HTTP ' + res.status + ')'); return; }
  planData = await res.json();
  await fetchExistingStateIsos(key);
  document.getElementById('unlockView').style.display = 'none';
  document.getElementById('appView').style.display = 'block';
  renderPlan();
}

function showUnlock(err) {
  document.getElementById('appView').style.display = 'none';
  document.getElementById('unlockView').style.display = 'block';
  document.getElementById('unlockErr').textContent = err || '';
}

function gradeCls(g) {
  const u = String(g || '').toUpperCase();
  if (u.startsWith('A')) return '';
  if (u.startsWith('B')) return 'b';
  if (u.startsWith('C')) return 'c';
  return 'd';
}

function renderPlan() {
  const p = planData;
  if (!p) return;
  document.getElementById('planTitle').textContent = p.target_coins + ' coins / ' + p.days_count + ' days';
  const v = String(p.readiness?.verdict || 'WAIT').toUpperCase();
  const vp = document.getElementById('verdictPill');
  vp.textContent = v + ' · ' + (p.readiness?.score ?? 0) + '/100';
  vp.className = 'pill ' + (v === 'SAFE' || v === 'GO' ? 'safe' : (v === 'CAUTION' ? 'caution' : 'wait'));
  const dw = p.data_window;
  document.getElementById('planMeta').textContent = (p.tz || 'Asia/Dubai') + ' · Dev-buy coverage ' + (p.devBuyCoveragePct ?? 0) + '%' + (dw ? ' · ' + dw.lookback + ' (' + dw.sample_tokens + ' tokens, ' + dw.days_covered + 'd)' : '') + ' · Updated ' + new Date(p.generated_at).toLocaleTimeString();

  const dna = p.winner_dna || {};
  const fee = dna.fee_ladder || {};
  document.getElementById('dnaStrip').innerHTML = [
    ['Micro-Dev Grad %', (dna.graduation_rate_pct ?? 0) + '%', (dna.graduated_count ?? 0) + ' graduated (7d)'],
    ['Creator Fee Ladder', feeMoney(fee.median_active_usd) + ' / ' + feeMoney(fee.top25_runner_usd) + ' / ' + feeMoney(fee.graduated_pumpswap_usd), 'Med / p75 / Grad'],
    ['X + Website Filter', (dna.x_and_website_pct ?? 0) + '%', 'X ' + (dna.twitter_pct ?? 0) + '% · Web ' + (dna.website_pct ?? 0) + '%'],
    ['Duration Median', (dna.median_duration_min ?? 0) + 'm', 'Graduated streams'],
    ['Execution Rules', '5–8m kill · 25m wrap', 'Cut dead flow early']
  ].map(([k, val, s]) => '<div class="card"><div class="k">' + esc(k) + '</div><div class="v">' + esc(val) + '</div><div class="s">' + esc(s) + '</div></div>').join('');

  const trapCnt = (p.avoided_traps || []).length;
  const tabHtml = p.days.map(d => '<button data-day="' + esc(d.date) + '" class="' + (activeDay === d.date ? 'active' : '') + '">Day ' + d.day_number + ' · ' + esc(d.weekday) + ' (' + d.target_coins + ')</button>').join('')
    + '<button data-day="all" class="' + (activeDay === 'all' ? 'active' : '') + '">All ' + p.days_count + ' Days (' + p.target_coins + ')</button>'
    + (trapCnt > 0 ? '<button id="trapJumpBtn" type="button" class="pill caution pill-btn">' + trapCnt + ' trap' + (trapCnt === 1 ? '' : 's') + ' avoided ↓</button>' : '')
    + '<div class="seg" role="group" aria-label="Sort slots"><button type="button" data-sort="time" class="' + (sortMode === 'time' ? 'active' : '') + '">Time</button><button type="button" data-sort="score" class="' + (sortMode === 'score' ? 'active' : '') + '">Score</button></div>';
  const dt = document.getElementById('dayTabs');
  dt.innerHTML = tabHtml;
  dt.querySelectorAll('button[data-day]').forEach(btn => btn.onclick = () => { activeDay = btn.dataset.day; renderPlan(); });
  dt.querySelectorAll('button[data-sort]').forEach(btn => btn.onclick = () => { sortMode = btn.dataset.sort; renderPlan(); });
  const trapJump = document.getElementById('trapJumpBtn');
  if (trapJump) trapJump.onclick = () => {
    const tbEl = document.getElementById('trapsBox');
    const det = tbEl?.querySelector('details');
    if (det) det.open = true;
    tbEl?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const nowMs = Date.now();
  const day1 = p.days[0];
  const nextSlotIso = day1 ? (day1.slots.filter(s => Date.parse(s.slot_iso) > nowMs).sort((a, b) => Date.parse(a.slot_iso) - Date.parse(b.slot_iso))[0]?.slot_iso || null) : null;

  const shownDays = activeDay === 'all' ? p.days : p.days.filter(d => d.date === activeDay);
  const pd = document.getElementById('planDays');
  pd.innerHTML = shownDays.map(d => {
    const orderedSlots = sortMode === 'score'
      ? [...d.slots].sort((a, b) => (b.score - a.score) || (Date.parse(a.slot_iso) - Date.parse(b.slot_iso)))
      : [...d.slots].sort((a, b) => Date.parse(a.slot_iso) - Date.parse(b.slot_iso));
    const rows = orderedSlots.map(s => {
      const isNext = s.slot_iso === nextSlotIso;
      const isAdded = existingSlotIsos.has(s.slot_iso);
      const brkCls = s.breakout_rate_pct >= 25 ? 'hi' : (s.breakout_rate_pct <= 0 ? 'lo' : '');
      const volCls = s.median_vol_usd >= 1000 ? 'hi' : (s.median_vol_usd < 100 ? 'lo' : '');
      return '<tr class="' + (isNext ? 'next-slot' : '') + '">'
        + '<td style="font-family:ui-monospace,monospace;font-weight:700;white-space:nowrap">' + esc(s.time_window) + (s.sub_slot_total > 1 ? ' <span style="color:var(--muted);font-size:10px">(' + s.sub_slot_index + '/' + s.sub_slot_total + ')</span>' : '') + (isNext ? ' <span class="pill safe" style="font-size:9.5px;padding:1px 6px">NEXT</span>' : '') + '</td>'
        + '<td><span class="grade ' + gradeCls(s.grade) + '">' + esc(s.grade) + ' ' + s.score + '</span></td>'
        + '<td class="' + brkCls + '">' + s.breakout_rate_pct + '%</td>'
        + '<td>' + s.graduation_rate_pct + '%</td>'
        + '<td class="' + volCls + '">' + money(s.median_vol_usd) + '</td>'
        + '<td title="' + esc(s.fee_tooltip || 'Base fee on med vol (0.30%)') + '">' + feeMoney(s.est_creator_fee_usd) + '</td>'
        + '<td><span class="pill safe">Clean</span> <span style="color:var(--muted);font-size:10.5px">' + (s.source === 'forecast_72h' ? '72h live' : '7d avg') + '</span></td>'
        + '<td><button type="button" class="mini add-slot ' + (isAdded ? 'added' : 'primary') + '" data-date="' + esc(d.date) + '" data-iso="' + esc(s.slot_iso) + '" ' + (isAdded ? 'disabled' : '') + '>' + (isAdded ? 'Added ✓' : '+ Add') + '</button></td>'
        + '</tr>';
    }).join('');
    return '<div class="card" style="margin-bottom:12px">'
      + '<div class="day-head"><div><strong>Day ' + d.day_number + ' — ' + esc(d.weekday) + ' ' + esc(d.date) + '</strong> <span style="color:var(--muted);font-size:12px">· ' + d.target_coins + ' coins · ' + (d.source === 'forecast_72h' ? 'Live 72h forecast' : 'Extrapolated 7d pattern') + '</span></div>'
      + '<button class="primary send-day" data-date="' + esc(d.date) + '">Send Day to LaunchBar</button></div>'
      + '<div class="tbl-wrap"><table><thead><tr><th>Dubai Time (GST)</th><th>Grade / Score</th><th>Breakout</th><th>Grad</th><th>Med Vol</th><th>Est Fee</th><th>Status</th><th>Action</th></tr></thead><tbody>'
      + (rows || '<tr><td colspan="8" style="color:var(--muted)">No remaining future slots today.</td></tr>')
      + '</tbody></table></div></div>';
  }).join('');
  pd.querySelectorAll('.send-day').forEach(btn => btn.onclick = () => sendSlotsToLaunchBar(btn.dataset.date, null, btn));
  pd.querySelectorAll('.add-slot:not([disabled])').forEach(btn => btn.onclick = () => sendSlotsToLaunchBar(btn.dataset.date, btn.dataset.iso, btn));

  const tb = document.getElementById('trapsBox');
  if (trapCnt > 0) {
    tb.style.display = 'block';
    tb.innerHTML = '<details><summary>Avoided Trap Hours (' + trapCnt + ' excluded)</summary><div class="trap-grid">'
      + p.avoided_traps.map(t => '<div class="trap-item"><strong>' + esc((t.weekday ? t.weekday + ' ' : '') + t.local_label) + '</strong> · <span style="color:#fbbf24">' + esc(t.type) + '</span><div style="color:var(--muted);margin-top:2px">' + esc(t.reason) + '</div></div>').join('')
      + '</div></details>';
  } else { tb.style.display = 'none'; }
}

async function sendSlotsToLaunchBar(dateKey, onlyIso, btn) {
  const day = planData?.days?.find(d => d.date === dateKey);
  if (!day) return;
  const targets = onlyIso ? day.slots.filter(s => s.slot_iso === onlyIso) : day.slots;
  if (!targets.length) return;
  const key = getKey();
  btn.disabled = true;
  const origLabel = btn.textContent;
  btn.textContent = 'Saving…';
  try {
    const gRes = await fetch('/api/launchbar/state', { headers: { 'X-LaunchBar-Key': key } });
    if (!gRes.ok) throw new Error('GET state HTTP ' + gRes.status);
    const state = await gRes.json();
    const existing = Array.isArray(state.launches) ? state.launches : [];
    const seenIso = new Set(existing.map(s => String(s.slot_iso || s.scheduled_at || '')).filter(Boolean));
    const usedNums = new Set(existing.filter(s => s.launch_date === dateKey).map(s => Number(s.slot_number || 0)).filter(n => n > 0));
    let nextNum = 1;
    const takeNum = () => { while (usedNums.has(nextNum)) nextNum++; usedNums.add(nextNum); return nextNum++; };

    const nowMs = Date.now();
    let added = 0, skipped = 0;
    const toAdd = [];
    for (const s of targets) {
      const ms = Date.parse(s.slot_iso);
      if (!Number.isFinite(ms) || ms <= nowMs || seenIso.has(s.slot_iso)) { skipped++; continue; }
      seenIso.add(s.slot_iso);
      toAdd.push({
        id: (crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + '-' + added)).toUpperCase(),
        launch_date: dateKey,
        slot_number: takeNum(),
        time_window: s.time_window,
        status: 'pending',
        ticker: '', coin_name: '', website_url: '', x_url: '', telegram_url: '',
        description_text: '', image_filename: '', cover_image_filename: '',
        persona: 1, account: '', wallet_label: '', mint_address: '',
        market_cap_usd: 0, is_graduated: false, creator_rewards_usd: 0, dev_profit_usd: 0,
        is_current: false, alarm_enabled: true, project_id: '',
        ai_score: s.score, ai_reason: s.ai_reason,
        volume_usd: 0, net_pnl_usd: 0, notes: '',
        started_at: null, scheduled_at: s.slot_iso, slot_iso: s.slot_iso
      });
      added++;
    }
    if (added === 0) {
      existingSlotIsos = seenIso;
      renderPlan();
      toast('No new future slots to send (' + skipped + ' past/existing skipped).');
      return;
    }
    const nextState = { ...state, launches: [...existing, ...toAdd], updated_at: new Date().toISOString() };
    const pRes = await fetch('/api/launchbar/state', {
      method: 'PUT',
      headers: { 'X-LaunchBar-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(nextState)
    });
    if (!pRes.ok) throw new Error('PUT state HTTP ' + pRes.status);
    existingSlotIsos = seenIso;
    renderPlan();
    toast((onlyIso ? 'Added slot ' + targets[0].time_window : ('Sent ' + added + ' slot' + (added === 1 ? '' : 's') + ' for ' + dateKey + (skipped ? ' (' + skipped + ' skipped)' : ''))));
  } catch (e) {
    toast('Sync failed: ' + e.message);
    btn.disabled = false;
    btn.textContent = origLabel;
  }
}

document.getElementById('unlockForm').onsubmit = async (e) => {
  e.preventDefault();
  const k = document.getElementById('keyInput').value.trim();
  if (!k) return;
  localStorage.setItem(KEY_STORAGE, k);
  await fetchPlan();
};
document.getElementById('refreshBtn').onclick = fetchPlan;
document.getElementById('lockBtn').onclick = () => { localStorage.removeItem(KEY_STORAGE); planData = null; document.getElementById('keyInput').value = ''; showUnlock(''); };
fetchPlan();
</script>
</body>
</html>`;
}
const LAUNCHBAR_ASSET_NAME_RE = /^[a-zA-Z0-9._-]{1,120}$/;
const LAUNCHBAR_IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
};

function getLaunchBarDirs() {
  const dataDir = dirname(process.env.DATABASE_PATH || '/data/pump_tracker.db');
  const baseDir = join(dataDir, 'launchbar');
  const backupsDir = join(baseDir, 'backups');
  const imagesDir = join(baseDir, 'images');
  mkdirSync(baseDir, { recursive: true });
  mkdirSync(backupsDir, { recursive: true });
  mkdirSync(imagesDir, { recursive: true });
  return { baseDir, backupsDir, imagesDir, stateFile: join(baseDir, 'state.json') };
}

function writeFileAtomic(targetPath, data) {
  const tmpPath = `${targetPath}.tmp`;
  writeFileSync(tmpPath, data);
  renameSync(tmpPath, targetPath);
}

function writeLaunchBarState(state, stateFile, backupsDir) {
  if (typeof state.updated_at !== 'string' || !state.updated_at.trim()) {
    state.updated_at = new Date().toISOString();
  }
  const outBuf = Buffer.from(JSON.stringify(state), 'utf8');
  writeFileAtomic(stateFile, outBuf);
  const dayKey = new Date().toISOString().slice(0, 10);
  writeFileAtomic(join(backupsDir, `state-${dayKey}.json`), outBuf);
  const backupFiles = readdirSync(backupsDir)
    .filter(f => /^state-\d{4}-\d{2}-\d{2}\.json$/.test(f))
    .sort();
  while (backupFiles.length > LAUNCHBAR_BACKUP_KEEP) {
    const oldest = backupFiles.shift();
    if (oldest) unlinkSync(join(backupsDir, oldest));
  }
}

const DEFAULT_AUTOPILOT = {
  enabled: false,
  autoAddSlots: true,
  refreshIntervalMin: 30,
  horizonHours: 12,
  maxAutoSlots: 8,
  lookback: '30d',
  devCohort: 'micro',
  minAlertScore: 72,
  minSlotScore: 78,
  preWindowLeadMin: 15,
  cooldownMin: 60,
  lastAutoSlotSyncAt: null,
  lastAlert: null
};

function clampInt(val, fallback, min, max) {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

export function normalizeAutoPilotConfig(raw) {
  const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const lookbackRaw = String(src.lookback || DEFAULT_AUTOPILOT.lookback).trim().toLowerCase();
  const cohortRaw = String(src.devCohort || DEFAULT_AUTOPILOT.devCohort).trim().toLowerCase();
  return {
    enabled: Boolean(src.enabled),
    autoAddSlots: src.autoAddSlots === undefined ? DEFAULT_AUTOPILOT.autoAddSlots : Boolean(src.autoAddSlots),
    refreshIntervalMin: clampInt(src.refreshIntervalMin, DEFAULT_AUTOPILOT.refreshIntervalMin, 5, 240),
    horizonHours: clampInt(src.horizonHours, DEFAULT_AUTOPILOT.horizonHours, 4, 72),
    maxAutoSlots: clampInt(src.maxAutoSlots, DEFAULT_AUTOPILOT.maxAutoSlots, 1, 24),
    lookback: ['7d', '14d', '30d', '1m', 'all', 'weighted'].includes(lookbackRaw) ? (lookbackRaw === '1m' ? '30d' : lookbackRaw) : DEFAULT_AUTOPILOT.lookback,
    devCohort: ['micro', 'small', 'all'].includes(cohortRaw) ? cohortRaw : DEFAULT_AUTOPILOT.devCohort,
    minAlertScore: clampInt(src.minAlertScore, DEFAULT_AUTOPILOT.minAlertScore, 0, 100),
    minSlotScore: clampInt(src.minSlotScore, DEFAULT_AUTOPILOT.minSlotScore, 0, 100),
    preWindowLeadMin: clampInt(src.preWindowLeadMin, DEFAULT_AUTOPILOT.preWindowLeadMin, 1, 120),
    cooldownMin: clampInt(src.cooldownMin, DEFAULT_AUTOPILOT.cooldownMin, 5, 1440),
    lastAutoSlotSyncAt: typeof src.lastAutoSlotSyncAt === 'string' ? src.lastAutoSlotSyncAt : null,
    lastAlert: src.lastAlert && typeof src.lastAlert === 'object' ? src.lastAlert : null,
    ...(typeof src.lastGoNowAlertAt === 'string' ? { lastGoNowAlertAt: src.lastGoNowAlertAt } : {}),
    ...(Array.isArray(src.alertedSlotIsos) ? { alertedSlotIsos: src.alertedSlotIsos.filter(x => typeof x === 'string').slice(-24) } : {})
  };
}

function formatDubaiDateKey(ms) {
  return new Date(ms + 4 * 3600000).toISOString().slice(0, 10);
}

function formatDubaiWindowLabel(isoOrMs) {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ms)) return 'TBD GST';
  const start = new Date(ms + 4 * 3600000);
  const sh = start.getUTCHours();
  const eh = (sh + 1) % 24;
  const sp = sh >= 12 ? 'PM' : 'AM';
  const ep = eh >= 12 ? 'PM' : 'AM';
  const s12 = sh % 12 || 12;
  const e12 = eh % 12 || 12;
  return sp === ep ? `${s12}:00–${e12}:00 ${ep} GST` : `${s12}:00 ${sp}–${e12}:00 ${ep} GST`;
}

function resolveSlotMs(slot) {
  const raw = slot?.slot_iso || slot?.slotIso || slot?.scheduled_at || slot?.scheduledAt || null;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function isProtectedLaunchSlot(slot) {
  if (!slot || typeof slot !== 'object') return false;
  const st = String(slot.status || '').toLowerCase();
  if (st === 'live' || st === 'done') return true;
  if (slot.ideaId != null || slot.idea_id != null) return true;
  if (typeof slot.project_id === 'string' && slot.project_id.trim()) return true;
  if (typeof slot.projectID === 'string' && slot.projectID.trim()) return true;
  if (typeof slot.coin_name === 'string' && slot.coin_name.trim()) return true;
  if (typeof slot.ticker === 'string' && slot.ticker.trim()) return true;
  return false;
}

function slotHistoryKey(entry) {
  const iso = entry?.slot_iso || entry?.slotIso || '';
  if (typeof iso === 'string' && iso.trim()) return `iso:${iso.trim()}`;
  const d = typeof entry?.launch_date === 'string' ? entry.launch_date.trim() : '';
  const w = typeof entry?.time_window === 'string' ? entry.time_window.trim() : '';
  if (d || w) return `win:${d}|${w}`;
  return `id:${String(entry?.id || '')}`;
}

function toSlotHistoryEntry(slot, endedAtIso = null) {
  const rawScore = slot?.ai_score ?? slot?.aiScore;
  const aiScore = (rawScore !== null && rawScore !== undefined && rawScore !== '' && Number.isFinite(Number(rawScore)))
    ? Math.round(Number(rawScore))
    : null;
  const slotIso = slot?.slot_iso ?? slot?.slotIso ?? slot?.scheduled_at ?? slot?.scheduledAt ?? null;
  const scheduledAt = slot?.scheduled_at ?? slot?.scheduledAt ?? slotIso;
  return {
    id: slot?.id ?? null,
    launch_date: typeof slot?.launch_date === 'string' ? slot.launch_date : null,
    time_window: typeof slot?.time_window === 'string' ? slot.time_window : '',
    scheduled_at: scheduledAt,
    slot_iso: slotIso,
    ai_score: aiScore,
    ai_reason: typeof slot?.ai_reason === 'string' ? slot.ai_reason : (typeof slot?.aiReason === 'string' ? slot.aiReason : ''),
    status: typeof slot?.status === 'string' ? slot.status : 'pending',
    coin_name: typeof slot?.coin_name === 'string' ? slot.coin_name : '',
    ticker: typeof slot?.ticker === 'string' ? slot.ticker : '',
    ended_at: (typeof slot?.ended_at === 'string' && slot.ended_at.trim()) ? slot.ended_at : endedAtIso
  };
}

export function normalizeRecentSlotHistory(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const deduped = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const entry = toSlotHistoryEntry(item, null);
    const key = slotHistoryKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
  }
  const sortTs = (e) => Date.parse(e.scheduled_at || e.slot_iso || e.ended_at || '') || 0;
  deduped.sort((a, b) => (sortTs(b) - sortTs(a)) || ((Date.parse(b.ended_at || '') || 0) - (Date.parse(a.ended_at || '') || 0)));
  return deduped.slice(0, LAUNCHBAR_SLOT_HISTORY_MAX);
}

export function mergeAutoPilotSlots({ state, forecastSlots = [], now = Date.now(), cfg = DEFAULT_AUTOPILOT, geminiReasons = null }) {
  const activeRunKey = (typeof state?.active_run_key === 'string' && state.active_run_key.trim())
    ? state.active_run_key.trim()
    : formatDubaiDateKey(now);
  const existing = Array.isArray(state?.launches) ? state.launches : [];
  const otherRunSlots = [];
  const activeSlots = [];
  for (const s of existing) {
    const d = typeof s?.launch_date === 'string' ? s.launch_date.trim() : '';
    if (d && d !== activeRunKey) otherRunSlots.push(s);
    else activeSlots.push(s);
  }

  // Never modify or delete assigned, live, or done slots
  const protectedSlots = activeSlots.filter(isProtectedLaunchSlot);
  const endedAtIso = new Date(now).toISOString();
  const expiredSnapshots = activeSlots
    .filter(s => {
      if (isProtectedLaunchSlot(s)) return false;
      const ms = resolveSlotMs(s);
      return ms !== null && ms <= now;
    })
    .map(s => toSlotHistoryEntry(s, endedAtIso));
  const recentSlotHistory = normalizeRecentSlotHistory([
    ...(Array.isArray(state?.recentSlotHistory) ? state.recentSlotHistory : []),
    ...expiredSnapshots
  ]);
  const usedHours = new Set();
  const usedNumbers = new Set();
  for (const s of protectedSlots) {
    const ms = resolveSlotMs(s);
    if (ms !== null) usedHours.add(Math.floor(ms / 3600000) * 3600000);
    const num = Number(s.slot_number);
    if (Number.isFinite(num) && num > 0) usedNumbers.add(num);
  }

  const eligible = (Array.isArray(forecastSlots) ? forecastSlots : [])
    .map(s => {
      const slotIso = s?.slot_iso || s?.slotIso || null;
      const ms = slotIso ? Date.parse(slotIso) : NaN;
      return { raw: s, slotIso, ms, score: Number(s?.score ?? 0) };
    })
    .filter(item =>
      Number.isFinite(item.ms) &&
      item.ms > now &&
      item.score >= 60 &&
      item.raw?.outlier_trap !== true &&
      item.raw?.outlierTrap !== true &&
      item.raw?.dev_pumped_trap !== true &&
      item.raw?.devPumpedTrap !== true &&
      !usedHours.has(Math.floor(item.ms / 3600000) * 3600000)
    )
    .sort((a, b) => (b.score - a.score) || (a.ms - b.ms))
    .slice(0, cfg.maxAutoSlots);

  let nextNum = 1;
  const takeNextSlotNumber = () => {
    while (usedNumbers.has(nextNum)) nextNum++;
    usedNumbers.add(nextNum);
    return nextNum++;
  };

  const autoSlots = eligible.map(({ raw, slotIso, score }) => {
    const aiReason = geminiReasons?.get(slotIso)
      || `Auto-Pilot ${raw.grade || 'B'} (${Math.round(score)}/100) · Brk ${raw.breakout_rate_pct ?? 0}% · Grad ${raw.graduation_rate_pct ?? 0}% · Med $${Math.round(Number(raw.median_vol_usd || 0))}`;
    return {
      id: randomUUID().toUpperCase(),
      launch_date: activeRunKey,
      slot_number: takeNextSlotNumber(),
      time_window: formatDubaiWindowLabel(slotIso),
      status: 'pending',
      ticker: '',
      coin_name: '',
      website_url: '',
      x_url: '',
      telegram_url: '',
      description_text: '',
      image_filename: '',
      cover_image_filename: '',
      persona: 1,
      account: '',
      wallet_label: '',
      mint_address: '',
      market_cap_usd: 0,
      is_graduated: false,
      creator_rewards_usd: 0,
      dev_profit_usd: 0,
      is_current: false,
      alarm_enabled: true,
      project_id: '',
      ai_score: Math.round(score),
      ai_reason: aiReason,
      volume_usd: 0,
      net_pnl_usd: 0,
      notes: '',
      started_at: null,
      scheduled_at: slotIso,
      slot_iso: slotIso
    };
  });

  const mergedActive = [...protectedSlots, ...autoSlots].sort((a, b) => {
    const am = resolveSlotMs(a);
    const bm = resolveSlotMs(b);
    if (am !== null && bm !== null && am !== bm) return am - bm;
    if (am !== null && bm === null) return -1;
    if (am === null && bm !== null) return 1;
    return Number(a.slot_number || 0) - Number(b.slot_number || 0);
  });

  return {
    activeRunKey,
    launches: [...otherRunSlots, ...mergedActive],
    recentSlotHistory,
    addedCount: autoSlots.length,
    preservedCount: protectedSlots.length
  };
}

export function evaluateAutoPilotAlerts({ state, readiness, cfg, now = Date.now() }) {
  const alerts = [];
  const cooldownMs = cfg.cooldownMin * 60 * 1000;
  const lastGoMs = cfg.lastGoNowAlertAt
    ? Date.parse(cfg.lastGoNowAlertAt)
    : (cfg.lastAlert?.type === 'GO_NOW' && cfg.lastAlert?.createdAt ? Date.parse(cfg.lastAlert.createdAt) : 0);
  const verdictUpper = String(readiness?.verdict || '').toUpperCase();
  const isGo = verdictUpper === 'GO' || verdictUpper === 'SAFE';

  if (Number(readiness?.score || 0) >= cfg.minAlertScore && isGo && (!Number.isFinite(lastGoMs) || (now - lastGoMs) >= cooldownMs)) {
    const nw = readiness.next_window;
    const nwText = nw ? ` Next ${nw.grade} (${nw.score}) in ${nw.minutes_until}m.` : '';
    const alert = {
      id: `ap_${randomUUID().slice(0, 12)}`,
      type: 'GO_NOW',
      score: Math.round(Number(readiness.score || 0)),
      verdict: verdictUpper,
      title: `GO NOW · ${Math.round(Number(readiness.score || 0))}/100 (${verdictUpper})`,
      body: `${readiness.takeaway || 'Conditions look strong to launch.'}${nwText}`,
      slotIso: null,
      createdAt: new Date(now).toISOString()
    };
    alerts.push(alert);
    cfg.lastGoNowAlertAt = alert.createdAt;
    cfg.lastAlert = alert;
  }

  const alertedSet = new Set(Array.isArray(cfg.alertedSlotIsos) ? cfg.alertedSlotIsos : []);
  if (cfg.lastAlert?.type === 'WINDOW_SOON' && typeof cfg.lastAlert.slotIso === 'string') {
    alertedSet.add(cfg.lastAlert.slotIso);
  }
  const activeRunKey = (typeof state?.active_run_key === 'string' && state.active_run_key.trim()) ? state.active_run_key.trim() : null;
  const leadMs = cfg.preWindowLeadMin * 60 * 1000;
  const launches = Array.isArray(state?.launches) ? state.launches : [];
  for (const slot of launches) {
    const st = String(slot?.status || '').toLowerCase();
    if (st === 'done' || st === 'skipped' || st === 'live') continue;
    const d = typeof slot?.launch_date === 'string' ? slot.launch_date.trim() : '';
    if (activeRunKey && d && d !== activeRunKey) continue;
    const aiScore = Number(slot?.ai_score ?? slot?.aiScore ?? 0);
    if (!Number.isFinite(aiScore) || aiScore < cfg.minSlotScore) continue;
    const ms = resolveSlotMs(slot);
    if (ms === null || ms <= now || (ms - now) > leadMs) continue;
    const slotIso = slot.slot_iso || slot.slotIso || slot.scheduled_at || new Date(ms).toISOString();
    if (alertedSet.has(slotIso)) continue;

    const minsUntil = Math.max(1, Math.round((ms - now) / 60000));
    const alert = {
      id: `ap_${randomUUID().slice(0, 12)}`,
      type: 'WINDOW_SOON',
      score: Math.round(aiScore),
      verdict: 'WINDOW',
      title: `WINDOW SOON · ${Math.round(aiScore)}/100 in ${minsUntil}m`,
      body: `${slot.time_window || formatDubaiWindowLabel(ms)} — ${slot.ai_reason || 'High-score launch window opening soon.'}`,
      slotIso,
      createdAt: new Date(now).toISOString()
    };
    alerts.push(alert);
    alertedSet.add(slotIso);
    cfg.lastAlert = alert;
    break;
  }
  cfg.alertedSlotIsos = [...alertedSet].slice(-24);
  return alerts;
}

function validateLaunchBarAsset(rawSegment, imagesDir) {
  let filename;
  try {
    filename = decodeURIComponent(String(rawSegment || ''));
  } catch {
    return null;
  }
  if (!filename || filename.startsWith('.') || filename.includes('..') || !LAUNCHBAR_ASSET_NAME_RE.test(filename)) {
    return null;
  }
  const resolvedBase = resolve(imagesDir);
  const resolvedTarget = resolve(imagesDir, filename);
  if (!resolvedTarget.startsWith(resolvedBase + sep)) return null;
  return { filename, targetPath: resolvedTarget };
}

function readRawBody(req, maxBytes) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let total = 0;
    let failed = false;
    req.on('data', chunk => {
      if (failed) return;
      total += chunk.length;
      if (total > maxBytes) {
        failed = true;
        const err = new Error('Payload too large');
        err.statusCode = 413;
        rejectPromise(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!failed) resolvePromise(Buffer.concat(chunks));
    });
    req.on('error', err => {
      if (!failed) {
        failed = true;
        rejectPromise(err);
      }
    });
  });
}

function readJsonBody(req, maxBytes = 64 * 1024) {
  return readRawBody(req, maxBytes).then(buf => {
    const raw = buf.toString('utf8');
    if (!raw.trim()) return {};
    try {
      return JSON.parse(raw);
    } catch {
      throw new Error('Invalid JSON body');
    }
  });
}

export async function dispatchAlertNotifications({ discord_webhook, telegram_bot_token, telegram_chat_id, ntfy_topic, title, body }) {
  const results = [];
  const text = `${title}\n${body}`;

  if (discord_webhook && /^https:\/\/(discord\.com|discordapp\.com)\/api\/webhooks\//i.test(discord_webhook.trim())) {
    try {
      const r = await fetch(discord_webhook.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: `**${title}**\n${body}` }),
        signal: AbortSignal.timeout(5000)
      });
      results.push({ channel: 'discord', ok: r.ok, status: r.status });
    } catch (e) {
      results.push({ channel: 'discord', ok: false, error: e.message });
    }
  } else if (discord_webhook && discord_webhook.trim()) {
    results.push({ channel: 'discord', ok: false, error: 'Invalid Discord webhook URL' });
  }

  if (telegram_bot_token && telegram_bot_token.trim() && telegram_chat_id && telegram_chat_id.trim()) {
    try {
      const tgUrl = `https://api.telegram.org/bot${encodeURIComponent(telegram_bot_token.trim())}/sendMessage`;
      const r = await fetch(tgUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: telegram_chat_id.trim(), text }),
        signal: AbortSignal.timeout(5000)
      });
      results.push({ channel: 'telegram', ok: r.ok, status: r.status });
    } catch (e) {
      results.push({ channel: 'telegram', ok: false, error: e.message });
    }
  }

  if (ntfy_topic && ntfy_topic.trim()) {
    const rawTopic = ntfy_topic.trim();
    const ntfyUrl = /^https:\/\//i.test(rawTopic) ? rawTopic : `https://ntfy.sh/${encodeURIComponent(rawTopic)}`;
    try {
      const r = await fetch(ntfyUrl, {
        method: 'POST',
        headers: {
          'Title': title,
          'Priority': 'urgent',
          'Tags': 'rocket'
        },
        body,
        signal: AbortSignal.timeout(5000)
      });
      results.push({ channel: 'ntfy', ok: r.ok, status: r.status });
    } catch (e) {
      results.push({ channel: 'ntfy', ok: false, error: e.message });
    }
  }

  return results;
}

let solPriceCache = { price: 0, change24h: 0, lastUpdated: 0 };
let isFetchingSol = false;

async function refreshSolPrice() {
  if (isFetchingSol) return;
  isFetchingSol = true;
  try {
    // 1. Coinbase Exchange 24h rolling stats (open + last)
    try {
      const cbExRes = await fetch('https://api.exchange.coinbase.com/products/SOL-USD/stats', { signal: AbortSignal.timeout(3500) });
      if (cbExRes.ok) {
        const d = await cbExRes.json();
        const p = parseFloat(d?.last);
        const open = parseFloat(d?.open);
        if (!isNaN(p) && p > 0) {
          const ch = (!isNaN(open) && open > 0) ? ((p - open) / open) * 100 : (solPriceCache.change24h || 0);
          solPriceCache = { price: p, change24h: Math.round(ch * 100) / 100, lastUpdated: Date.now() };
          setLatestSolPriceUsd(p);
          return;
        }
      }
    } catch {}

    // 2. CoinGecko simple price + rolling 24h change
    try {
      const cgRes = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true', { signal: AbortSignal.timeout(3500) });
      if (cgRes.ok) {
        const d = await cgRes.json();
        const p = parseFloat(d?.solana?.usd);
        const ch = parseFloat(d?.solana?.usd_24h_change);
        if (!isNaN(p) && p > 0) {
          solPriceCache = { price: p, change24h: isNaN(ch) ? (solPriceCache.change24h || 0) : Math.round(ch * 100) / 100, lastUpdated: Date.now() };
          setLatestSolPriceUsd(p);
          return;
        }
      }
    } catch {}

    // 3. Binance 24h ticker
    try {
      const res = await fetch('https://api.binance.com/api/v3/ticker/24hr?symbol=SOLUSDT', { signal: AbortSignal.timeout(3500) });
      if (res.ok) {
        const d = await res.json();
        const p = parseFloat(d.lastPrice);
        const ch = parseFloat(d.priceChangePercent);
        if (!isNaN(p) && p > 0) {
          solPriceCache = { price: p, change24h: isNaN(ch) ? 0 : ch, lastUpdated: Date.now() };
          setLatestSolPriceUsd(p);
          return;
        }
      }
    } catch {}

    // 4. Kraken public Ticker (UTC midnight open fallback)
    try {
      const krRes = await fetch('https://api.kraken.com/0/public/Ticker?pair=SOLUSD', { signal: AbortSignal.timeout(3500) });
      if (krRes.ok) {
        const d = await krRes.json();
        const t = d?.result?.SOLUSD;
        const p = parseFloat(t?.c?.[0]);
        const open = parseFloat(t?.o);
        if (!isNaN(p) && p > 0) {
          const ch = (!isNaN(open) && open > 0) ? ((p - open) / open) * 100 : (solPriceCache.change24h || 0);
          solPriceCache = { price: p, change24h: Math.round(ch * 100) / 100, lastUpdated: Date.now() };
          setLatestSolPriceUsd(p);
          return;
        }
      }
    } catch {}
  } finally {
    isFetchingSol = false;
  }
}

// Initial fetch & refresh every 30s
refreshSolPrice();
setInterval(refreshSolPrice, 30000);

let marketStatusCache = {
  fear_and_greed: {
    value: 11,
    classification: 'Extreme Fear',
    timestamp: Date.now()
  },
  altcoin_season: {
    score: 61,
    label: 'Altcoin Month',
    timestamp: Date.now()
  },
  last_updated: Date.now()
};
let isFetchingMarketStatus = false;

async function refreshMarketStatus() {
  if (isFetchingMarketStatus) return;
  isFetchingMarketStatus = true;
  try {
    // 1. Crypto Fear & Greed Index from alternative.me
    try {
      const fngRes = await fetch('https://api.alternative.me/fng/?limit=1', { signal: AbortSignal.timeout(4500) });
      if (fngRes.ok) {
        const d = await fngRes.json();
        if (d.data && d.data[0]) {
          const val = parseInt(d.data[0].value, 10);
          if (!isNaN(val)) {
            marketStatusCache.fear_and_greed = {
              value: val,
              classification: d.data[0].value_classification || 'Fear',
              timestamp: parseInt(d.data[0].timestamp, 10) * 1000
            };
          }
        }
      }
    } catch (e1) {}

    // 2. Altcoin Season Index from blockchaincenter.net
    try {
      const altRes = await fetch('https://api.blockchaincenter.net/api/coin/altcoinseason/', { signal: AbortSignal.timeout(5000) });
      if (altRes.ok) {
        const d = await altRes.json();
        const s90 = d.score && d.score['90'];
        if (s90) {
          const dates = Object.keys(s90).sort();
          const latestDate = dates[dates.length - 1];
          const score = parseInt(s90[latestDate], 10);
          if (!isNaN(score)) {
            let label = 'Bitcoin Season';
            if (score >= 75) label = 'Altcoin Season';
            else if (score >= 50) label = 'Altcoin Month';
            else if (score >= 25) label = 'Neutral Market';

            marketStatusCache.altcoin_season = {
              score,
              label,
              date: latestDate,
              timestamp: Date.now()
            };
          }
        }
      }
    } catch (e2) {}

    marketStatusCache.last_updated = Date.now();
  } finally {
    isFetchingMarketStatus = false;
  }
}

// Initial fetch & refresh every 20 minutes
refreshMarketStatus();
setInterval(refreshMarketStatus, 20 * 60 * 1000);

const server = createServer(async (req, res) => {
  res._req = req;
  // CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  // Health check for Docker / Cloud platforms (unauthenticated)
  if (pathname === '/health' || pathname === '/api/health') {
    const stats = getStats();
    return sendJson(res, 200, {
      status: trackerStats.status === 'stalled' ? 'degraded' : 'ok',
      pollerStatus: trackerStats.status,
      lastSyncAgoSec: trackerStats.lastSyncAgoSec,
      uptime_sec: Math.round(process.uptime()),
      stats,
      tracker: trackerStats
    });
  }

  // Strict robots.txt blocking AI / scraping crawlers
  if (pathname === '/robots.txt') {
    const robots = [
      'User-agent: GPTBot', 'Disallow: /',
      'User-agent: ChatGPT-User', 'Disallow: /',
      'User-agent: ClaudeBot', 'Disallow: /',
      'User-agent: anthropic-ai', 'Disallow: /',
      'User-agent: CCBot', 'Disallow: /',
      'User-agent: Bytespider', 'Disallow: /',
      'User-agent: PerplexityBot', 'Disallow: /',
      'User-agent: Amazonbot', 'Disallow: /',
      'User-agent: Meta-ExternalAgent', 'Disallow: /',
      'User-agent: Firecrawl', 'Disallow: /',
      'User-agent: Diffbot', 'Disallow: /',
      'User-agent: Scrapy', 'Disallow: /',
      'User-agent: HTTrack', 'Disallow: /',
      'User-agent: *', 'Disallow: /api/'
    ].join('\n') + '\n';
    res.writeHead(200, applySecurityHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }));
    return res.end(robots);
  }

  // Never serve source maps, TypeScript sources, .env, or .git
  if (/\.(map|ts|env)$/i.test(pathname) || pathname.startsWith('/.git') || pathname.startsWith('/.env')) {
    res.writeHead(404, applySecurityHeaders({ 'Content-Type': 'text/plain' }));
    return res.end('Not Found');
  }

  // Lightweight Native Widget Endpoint (exempt from browser-only UA/Origin/Cookie checks)
  if (pathname === '/api/v1/widget-summary') {
    if (req.method !== 'GET') {
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }
    const ip = getClientIp(req);
    const rl = checkRateLimit(ip, 'widget', 60);
    if (!rl.allowed) {
      return sendJson(res, 429, { error: 'Too Many Requests' }, { 'Retry-After': String(rl.retrySec) });
    }
    if (!verifyWidgetApiKey(req)) {
      return sendJson(res, 401, { error: 'Invalid or missing widget key' });
    }

    const tz = validateTimezone(parsedUrl.searchParams.get('tz') || 'Asia/Dubai', 'Asia/Dubai');
    const rawDayMode = parsedUrl.searchParams.get('dayMode') || 'day-aware';
    const dayMode = rawDayMode === 'all-days' ? 'all-days' : 'day-aware';
    const rawStrategy = parsedUrl.searchParams.get('strategy') || 'balanced';
    const strategy = ['balanced', 'volume', 'graduation', 'low-dilution'].includes(rawStrategy) ? rawStrategy : 'balanced';

    const cacheKey = `${tz}:${dayMode}:${strategy}`;
    const now = Date.now();
    let entry = WIDGET_CACHE.get(cacheKey);
    if (!entry || entry.expiresAt <= now) {
      if (solPriceCache.price <= 0) {
        await refreshSolPrice();
      }
      const payload = getWidgetSummary({
        tz,
        dayMode,
        strategy,
        solPrice: solPriceCache.price,
        solChange24h: solPriceCache.change24h,
        fearAndGreed: marketStatusCache.fear_and_greed,
        pollerStatus: trackerStats.status,
        lastSyncAgoSec: trackerStats.lastSyncAgoSec,
        dashboardUrl: process.env.DASHBOARD_URL || 'https://pumplive.fly.dev/',
        now
      });
      const jsonStr = JSON.stringify(payload);
      const coreForEtag = JSON.stringify({ ...payload, generatedAt: undefined });
      const etag = `W/"${createHash('sha1').update(coreForEtag).digest('hex').slice(0, 16)}"`;
      entry = { jsonStr, etag, expiresAt: now + WIDGET_CACHE_TTL_MS };
      WIDGET_CACHE.set(cacheKey, entry);
      if (WIDGET_CACHE.size > 100) {
        const firstKey = WIDGET_CACHE.keys().next().value;
        if (firstKey) WIDGET_CACHE.delete(firstKey);
      }
    }

    const baseHeaders = applySecurityHeaders({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'private, max-age=15, must-revalidate',
      'ETag': entry.etag,
      'Vary': 'Accept-Encoding'
    });

    const ifNoneMatch = req.headers['if-none-match'];
    if (ifNoneMatch) {
      const tags = String(ifNoneMatch).split(',').map(s => s.trim());
      if (tags.includes('*') || tags.includes(entry.etag)) {
        res.writeHead(304, baseHeaders);
        return res.end();
      }
    }

    const acceptEnc = String(req.headers['accept-encoding'] || '').toLowerCase();
    let bodyBuf = Buffer.from(entry.jsonStr, 'utf8');
    if (/\bbr\b/.test(acceptEnc)) {
      bodyBuf = brotliCompressSync(bodyBuf);
      baseHeaders['Content-Encoding'] = 'br';
    } else if (/\bgzip\b/.test(acceptEnc)) {
      bodyBuf = gzipSync(bodyBuf);
      baseHeaders['Content-Encoding'] = 'gzip';
    }
    res.writeHead(200, baseHeaders);
    return res.end(bodyBuf);
  }

  // Private Site Login / Logout Routes (opt-in via SITE_PASSWORD)
  if (pathname === '/login') {
    if (!isSiteAuthEnabled()) {
      res.writeHead(302, applySecurityHeaders({ Location: '/', 'Cache-Control': 'no-store' }));
      return res.end();
    }
    if (req.method === 'GET') {
      if (verifySiteAuthCookie(parseCookie(req, SITE_AUTH_COOKIE))) {
        res.writeHead(302, applySecurityHeaders({ Location: '/', 'Cache-Control': 'no-store' }));
        return res.end();
      }
      const html = renderLoginPageHtml({ username: getSiteUsername() });
      res.writeHead(200, applySecurityHeaders({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }));
      return res.end(html);
    }
    if (req.method === 'POST') {
      const ip = getClientIp(req);
      const now = Date.now();
      const wantsJson = /application\/json/i.test(String(req.headers['content-type'] || '')) ||
        (/application\/json/i.test(String(req.headers.accept || '')) && !/text\/html/i.test(String(req.headers.accept || '')));
      const sendLoginError = (status, msg, username = '') => {
        if (wantsJson) {
          return sendJson(res, status, { error: msg }, { 'Cache-Control': 'no-store' });
        }
        const html = renderLoginPageHtml({ error: msg, username: username || getSiteUsername() });
        res.writeHead(status, applySecurityHeaders({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }));
        return res.end(html);
      };

      let fails = (LOGIN_FAILURES.get(ip) || []).filter(ts => (now - ts) < LOGIN_WINDOW_MS);
      if (fails.length >= LOGIN_MAX_FAILURES) {
        LOGIN_FAILURES.set(ip, fails);
        return sendLoginError(429, 'Too many login attempts. Try again in 15 minutes.');
      }

      let username = '';
      let password = '';
      try {
        const raw = (await readRawBody(req, 8 * 1024)).toString('utf8');
        if (/application\/json/i.test(String(req.headers['content-type'] || ''))) {
          const parsed = raw ? JSON.parse(raw) : {};
          username = String(parsed.username ?? '').trim();
          password = String(parsed.password ?? '');
        } else {
          const form = new URLSearchParams(raw);
          username = String(form.get('username') ?? '').trim();
          password = String(form.get('password') ?? '');
        }
      } catch {
        return sendLoginError(400, 'Invalid login request.');
      }

      const expectedUser = getSiteUsername();
      const expectedPass = getSitePassword();
      const userOk = timingSafeDigestEqual(username || expectedUser, expectedUser);
      const passOk = timingSafeDigestEqual(password, expectedPass);
      if (!userOk || !passOk) {
        fails.push(now);
        LOGIN_FAILURES.set(ip, fails);
        if (LOGIN_FAILURES.size > 5000) {
          const first = LOGIN_FAILURES.keys().next().value;
          if (first) LOGIN_FAILURES.delete(first);
        }
        return sendLoginError(401, 'Invalid username or password.', username);
      }

      LOGIN_FAILURES.delete(ip);
      const tok = signSiteAuthCookie(expectedUser, now);
      const cookieHdr = buildSiteAuthCookieHeader(req, tok, SITE_AUTH_MAX_AGE_SEC);
      if (wantsJson) {
        return sendJson(res, 200, { ok: true }, { 'Set-Cookie': cookieHdr, 'Cache-Control': 'no-store' });
      }
      res.writeHead(302, applySecurityHeaders({ Location: '/', 'Set-Cookie': cookieHdr, 'Cache-Control': 'no-store' }));
      return res.end();
    }
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }

  if (pathname === '/logout' && req.method === 'POST') {
    const clearHdr = buildSiteAuthCookieHeader(req, '', 0);
    if (/application\/json/i.test(String(req.headers['content-type'] || ''))) {
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearHdr, 'Cache-Control': 'no-store' });
    }
    res.writeHead(302, applySecurityHeaders({ Location: '/login', 'Set-Cookie': clearHdr, 'Cache-Control': 'no-store' }));
    return res.end();
  }

  // Scoped read-only API-key bypass check for LaunchBar timing endpoints (used by both site-auth gate and bot gate)
  const isLaunchBarAuthorized = req.method === 'GET' && LAUNCHBAR_ALLOWED_PATHS.has(pathname) && hasValidLaunchBarKey(req);
  const rawPathForGate = String(req.url || '').split('?')[0];
  const isLaunchBarStoragePath = rawPathForGate === '/api/launchbar' || rawPathForGate.startsWith('/api/launchbar/');
  const reqHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().split(':')[0].toLowerCase();
  const isLaunchBarHost = reqHost === 'launchbar.dorkstargames.com' || reqHost === 'localhost' || reqHost === '127.0.0.1';

  // Scoped web dashboard: GET /plan served only on LaunchBar host (never alters pumplive.dorkstargames.com)
  if (rawPathForGate === '/plan' && req.method === 'GET' && isLaunchBarHost) {
    res.writeHead(200, applySecurityHeaders({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }));
    return res.end(renderPlanPageHtml());
  }

  // Global SITE_PASSWORD gate (no-op when SITE_PASSWORD is unset)
  if (isSiteAuthEnabled() && !isLaunchBarAuthorized && !isLaunchBarStoragePath) {
    if (!verifySiteAuthCookie(parseCookie(req, SITE_AUTH_COOKIE))) {
      if (pathname.startsWith('/api/')) {
        return sendJson(res, 401, { error: 'Authentication required' }, { 'Cache-Control': 'no-store' });
      }
      if (/\.(js|css|json|svg|png|ico|woff2?)$/i.test(pathname)) {
        res.writeHead(401, applySecurityHeaders({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }));
        return res.end('Authentication required');
      }
      res.writeHead(302, applySecurityHeaders({ Location: '/login', 'Cache-Control': 'no-store' }));
      return res.end();
    }
  }

  // SIWS Auth Routes (exempt from plt_sid and companion widget gate)
  if (pathname === '/api/auth/me' && req.method === 'GET') {
    const wallet = verifyWalletCookie(parseCookie(req, 'plt_wallet'));
    return sendJson(res, 200, { authenticated: Boolean(wallet), address: wallet || null });
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildWalletCookieHeader(req, '', 0) });
  }

  if (pathname === '/api/auth/nonce' && req.method === 'POST') {
    const ip = getClientIp(req);
    const rl = checkRateLimit(ip, 'auth', 20);
    if (!rl.allowed) return sendJson(res, 429, { error: 'Too Many Requests' }, { 'Retry-After': String(rl.retrySec) });
    try {
      const body = await readJsonBody(req);
      const address = String(body.address || '').trim();
      const pubBytes = decodeBase58(address);
      if (!pubBytes || pubBytes.length !== 32) {
        return sendJson(res, 400, { error: 'Invalid Solana wallet address' });
      }
      if (isWalletBlocked(address)) {
        return sendJson(res, 403, { error: 'Wallet is blocked' });
      }
      const nonce = randomBytes(16).toString('hex');
      const expiresAt = Date.now() + 5 * 60 * 1000;
      createAuthNonce(address, nonce, 5 * 60 * 1000);
      const message = `Sign in to PumpLiveTracker\nWallet: ${address}\nNonce: ${nonce}\nIssued: ${new Date().toISOString()}`;
      return sendJson(res, 200, { nonce, message, expiresAt });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/auth/verify' && req.method === 'POST') {
    const ip = getClientIp(req);
    const rl = checkRateLimit(ip, 'auth', 20);
    if (!rl.allowed) return sendJson(res, 429, { error: 'Too Many Requests' }, { 'Retry-After': String(rl.retrySec) });
    try {
      const body = await readJsonBody(req);
      const address = String(body.address || '').trim();
      const signature = String(body.signature || '').trim();
      const message = String(body.message || '');
      const nonceMatch = message.match(/Nonce:\s*([a-f0-9]+)/i);
      const nonce = String(body.nonce || nonceMatch?.[1] || '').trim();
      if (!address || !signature || !message || !nonce) {
        return sendJson(res, 400, { error: 'Missing address, message, nonce, or signature' });
      }
      if (isWalletBlocked(address)) {
        return sendJson(res, 403, { error: 'Wallet is blocked' });
      }
      if (!consumeAuthNonce(address, nonce)) {
        return sendJson(res, 401, { error: 'Invalid or expired nonce' });
      }
      if (!verifySolanaSignature(address, message, signature)) {
        return sendJson(res, 401, { error: 'Invalid wallet signature' });
      }
      const cookieVal = signWalletCookie(address);
      return sendJson(
        res,
        200,
        { authenticated: true, address },
        { 'Set-Cookie': buildWalletCookieHeader(req, cookieVal, Math.floor(WALLET_SESSION_TTL_MS / 1000)) }
      );
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // LaunchBar Persistent Storage & Image Asset Endpoints (X-LaunchBar-Key protected)
  const rawReqPath = String(req.url || '').split('?')[0];
  if (rawReqPath === '/api/launchbar' || rawReqPath.startsWith('/api/launchbar/')) {
    req._isLaunchBar = true;
    if (!hasValidLaunchBarKey(req)) {
      return sendJson(res, 401, { error: 'Invalid or missing LaunchBar API key' });
    }
    const lbIp = getClientIp(req);
    const lbRl = checkRateLimit(lbIp, 'launchbar_storage', 120);
    if (!lbRl.allowed) {
      return sendJson(res, 429, { error: 'Too Many Requests' }, { 'Retry-After': String(lbRl.retrySec) });
    }

    if (rawReqPath === '/api/launchbar/state') {
      const { stateFile, backupsDir } = getLaunchBarDirs();
      if (req.method === 'GET') {
        if (!existsSync(stateFile)) {
          return sendJson(res, 200, { version: 1, updated_at: null, active_run_key: null, launches: [], ideas: [] });
        }
        try {
          const parsed = JSON.parse(readFileSync(stateFile, 'utf8'));
          return sendJson(res, 200, parsed);
        } catch {
          return sendJson(res, 500, { error: 'Failed to read LaunchBar state' });
        }
      }
      if (req.method === 'PUT') {
        try {
          const body = await readJsonBody(req, LAUNCHBAR_MAX_BYTES);
          if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return sendJson(res, 400, { error: 'State payload must be a JSON object' });
          }
          if ((body.autoPilot === undefined || body.recentSlotHistory === undefined) && existsSync(stateFile)) {
            try {
              const prev = JSON.parse(readFileSync(stateFile, 'utf8'));
              if (body.autoPilot === undefined && prev && typeof prev.autoPilot === 'object' && prev.autoPilot !== null) {
                body.autoPilot = prev.autoPilot;
              }
              if (body.recentSlotHistory === undefined && Array.isArray(prev?.recentSlotHistory)) {
                body.recentSlotHistory = normalizeRecentSlotHistory(prev.recentSlotHistory);
              }
            } catch {}
          }
          if (body.recentSlotHistory !== undefined) {
            body.recentSlotHistory = normalizeRecentSlotHistory(body.recentSlotHistory);
          }
          writeLaunchBarState(body, stateFile, backupsDir);
          return sendJson(res, 200, { ok: true, updated_at: body.updated_at });
        } catch (err) {
          return sendJson(res, err.statusCode === 413 ? 413 : 400, { error: err.message });
        }
      }
      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    if (rawReqPath === '/api/launchbar/plan') {
      if (req.method !== 'GET') {
        return sendJson(res, 405, { error: 'Method Not Allowed' });
      }
      try {
        const plan = getCachedLaunchBarPlan({
          days: parsedUrl.searchParams.get('days') || 7,
          target: parsedUrl.searchParams.get('target') || 100,
          devCohort: parsedUrl.searchParams.get('devCohort') || 'micro',
          tz: parsedUrl.searchParams.get('tz') || 'Asia/Dubai'
        });
        return sendJson(res, 200, plan);
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (rawReqPath === '/api/launchbar/autopilot/run-now') {
      if (req.method !== 'POST') {
        return sendJson(res, 405, { error: 'Method Not Allowed' });
      }
      try {
        const result = await runLaunchBarAutoPilotTick({ force: true, forceSlotSync: true });
        return sendJson(res, 200, { ok: true, ...result });
      } catch (err) {
        return sendJson(res, 500, { error: err.message });
      }
    }

    if (rawReqPath.startsWith('/api/launchbar/assets/')) {
      const { imagesDir } = getLaunchBarDirs();
      const rawName = rawReqPath.slice('/api/launchbar/assets/'.length);
      const asset = validateLaunchBarAsset(rawName, imagesDir);
      if (!asset) {
        return sendJson(res, 400, { error: 'Invalid asset filename' });
      }

      if (req.method === 'POST') {
        try {
          const buf = await readRawBody(req, LAUNCHBAR_MAX_BYTES);
          if (!buf.length) {
            return sendJson(res, 400, { error: 'Empty asset body' });
          }
          writeFileAtomic(asset.targetPath, buf);
          return sendJson(res, 200, { ok: true, filename: asset.filename, bytes: buf.length });
        } catch (err) {
          return sendJson(res, err.statusCode === 413 ? 413 : 400, { error: err.message });
        }
      }

      if (req.method === 'GET') {
        if (!existsSync(asset.targetPath)) {
          return sendJson(res, 404, { error: 'Asset not found' });
        }
        const buf = readFileSync(asset.targetPath);
        const contentType = LAUNCHBAR_IMAGE_TYPES[extname(asset.filename).toLowerCase()] || 'application/octet-stream';
        res.writeHead(200, applySecurityHeaders({
          'Content-Type': contentType,
          'Cache-Control': 'private, max-age=31536000',
          'Content-Length': String(buf.length)
        }));
        return res.end(buf);
      }

      if (req.method === 'DELETE') {
        if (existsSync(asset.targetPath)) {
          unlinkSync(asset.targetPath);
        }
        return sendJson(res, 200, { ok: true });
      }

      return sendJson(res, 405, { error: 'Method Not Allowed' });
    }

    return sendJson(res, 404, { error: 'Not Found' });
  }

  // Block automated scraper / cloner User-Agents on HTML and /api/*
  const ua = req.headers['user-agent'] || '';
  if (!isLaunchBarAuthorized && (BLOCKED_BOT_RE.test(ua) || (IS_PROD && HEADLESS_BOT_RE.test(ua)))) {
    return sendJson(res, 403, { error: 'Forbidden' });
  }

  // API Hardening: Same-Origin + Ephemeral Session Token + Per-IP Rate Limiting
  if (pathname.startsWith('/api/')) {
    const ip = getClientIp(req);
    if (isLaunchBarAuthorized) {
      const lbRl = checkRateLimit(ip, 'launchbar', 30);
      if (!lbRl.allowed) {
        return sendJson(res, 429, { error: 'Too Many Requests' }, { 'Retry-After': String(lbRl.retrySec) });
      }
      req._isLaunchBar = true;
    } else {
      const isHeavy = pathname === '/api/analytics' || pathname === '/api/timeline';
      const rl = checkRateLimit(ip, isHeavy ? 'heavy' : 'api', isHeavy ? 12 : 90);
      if (!rl.allowed) {
        return sendJson(res, 429, { error: 'Too Many Requests' }, { 'Retry-After': String(rl.retrySec) });
      }

      const host = (req.headers.host || '').toLowerCase();
      const origin = req.headers.origin || '';
      const referer = req.headers.referer || '';
      if (origin) {
        try {
          if (new URL(origin).host.toLowerCase() !== host) return sendJson(res, 403, { error: 'Forbidden' });
        } catch { return sendJson(res, 403, { error: 'Forbidden' }); }
      } else if (referer) {
        try {
          if (new URL(referer).host.toLowerCase() !== host) return sendJson(res, 403, { error: 'Forbidden' });
        } catch { return sendJson(res, 403, { error: 'Forbidden' }); }
      }

      const hdrToken = req.headers['x-plt-token'] || '';
      const cookieToken = parseCookie(req, 'plt_sid');
      const walletUser = verifyWalletCookie(parseCookie(req, 'plt_wallet'));
      if (pathname.startsWith('/api/user/')) {
        if (!walletUser) return sendJson(res, 401, { error: 'Sign in with your Solana wallet first' });
        const wRl = checkRateLimit(walletUser, 'user', 120);
        if (!wRl.allowed) return sendJson(res, 429, { error: 'Too Many Requests' }, { 'Retry-After': String(wRl.retrySec) });
        req._walletUser = walletUser;
      } else {
        if (walletUser) {
          const wRl = checkRateLimit(walletUser, isHeavy ? 'heavy_wallet' : 'wallet_api', isHeavy ? 20 : 120);
          if (!wRl.allowed) return sendJson(res, 429, { error: 'Too Many Requests' }, { 'Retry-After': String(wRl.retrySec) });
        }
        if (!verifySessionToken(hdrToken) && !verifySessionToken(cookieToken) && !walletUser) {
          return sendJson(res, 403, { error: 'Forbidden' });
        }
      }
    }
  }

  // Per-Wallet User Cloud Sync Routes
  if (pathname === '/api/user/state' && req.method === 'GET') {
    return sendJson(res, 200, getUserState(req._walletUser));
  }

  if (pathname.startsWith('/api/user/starred/')) {
    const mint = decodeURIComponent(pathname.slice('/api/user/starred/'.length)).trim();
    if (!mint) return sendJson(res, 400, { error: 'Mint is required' });
    if (req.method === 'PUT') {
      return sendJson(res, 200, { ok: true, starred: setUserStarred(req._walletUser, mint, true) });
    }
    if (req.method === 'DELETE') {
      return sendJson(res, 200, { ok: true, starred: setUserStarred(req._walletUser, mint, false) });
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  if (pathname === '/api/user/lists' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const list = createUserList(req._walletUser, body);
      return sendJson(res, 200, { ok: true, list, lists: getUserState(req._walletUser).lists });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname.startsWith('/api/user/lists/')) {
    const listId = decodeURIComponent(pathname.slice('/api/user/lists/'.length)).trim();
    if (!listId) return sendJson(res, 400, { error: 'List ID is required' });
    if (req.method === 'PUT') {
      try {
        const body = await readJsonBody(req);
        const updated = updateUserList(req._walletUser, listId, body);
        if (!updated) return sendJson(res, 404, { error: 'List not found' });
        return sendJson(res, 200, { ok: true, list: updated, lists: getUserState(req._walletUser).lists });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    if (req.method === 'DELETE') {
      const ok = deleteUserList(req._walletUser, listId);
      if (!ok) return sendJson(res, 404, { error: 'List not found' });
      return sendJson(res, 200, { ok: true, lists: getUserState(req._walletUser).lists });
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  if (pathname === '/api/user/launches' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const launches = addUserLaunch(req._walletUser, body);
      return sendJson(res, 200, { ok: true, launches });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname.startsWith('/api/user/launches/') && req.method === 'DELETE') {
    const mint = decodeURIComponent(pathname.slice('/api/user/launches/'.length)).trim();
    const launches = removeUserLaunch(req._walletUser, mint);
    return sendJson(res, 200, { ok: true, launches });
  }

  if (pathname === '/api/user/preferences' && req.method === 'PUT') {
    try {
      const body = await readJsonBody(req);
      const preferences = saveUserPreferences(req._walletUser, body);
      return sendJson(res, 200, { ok: true, preferences });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // API: Get Coins list with filter/sort/search
  if (pathname === '/api/coins') {
    const status = parsedUrl.searchParams.get('status') || 'all';
    const sort = parsedUrl.searchParams.get('sort') || 'newest';
    const timeframe = parsedUrl.searchParams.get('timeframe') || '24h';
    const search = parsedUrl.searchParams.get('search') || '';
    const min_mcap = parsedUrl.searchParams.get('min_mcap') ? parseFloat(parsedUrl.searchParams.get('min_mcap')) : null;
    const rawMinVol = parsedUrl.searchParams.get('min_vol');
    const min_vol = rawMinVol === 'nonzero' ? 'nonzero' : (rawMinVol ? parseFloat(rawMinVol) : null);
    const migrated = parsedUrl.searchParams.get('migrated') || 'all';
    const hide_repeat_devs = parsedUrl.searchParams.get('hide_repeat_devs') || '';
    const devCohort = parsedUrl.searchParams.get('devCohort') || parsedUrl.searchParams.get('dev_cohort') || 'all';
    const rawLimit = parsedUrl.searchParams.get('limit');
    const limit = (rawLimit === null || rawLimit === '' || rawLimit === 'all' || rawLimit === 'unlimited' || rawLimit === '-1')
      ? -1
      : parseInt(rawLimit, 10);
    const offset = parseInt(parsedUrl.searchParams.get('offset') || '0', 10);

    const result = queryCoins({ status, sort, timeframe, search, min_mcap, min_vol, migrated, hide_repeat_devs, devCohort, limit, offset });
    return sendJson(res, 200, result);
  }

  // API: Get Global Stats
  if (pathname === '/api/stats') {
    const stats = getStats();
    return sendJson(res, 200, {
      ...stats,
      sol_price: solPriceCache.price,
      sol_change_24h: solPriceCache.change24h,
      pollerStatus: trackerStats.status,
      lastSyncAgoSec: trackerStats.lastSyncAgoSec,
      tracker: trackerStats,
      market_status: marketStatusCache
    });
  }

  // API: Get Market Status (Fear & Greed Index + Altcoin Season)
  if (pathname === '/api/market-status') {
    return sendJson(res, 200, marketStatusCache);
  }

  // API: Get Launch & Volume Analytics
  if (pathname === '/api/analytics') {
    const timeframe = (parsedUrl.searchParams.get('timeframe') || parsedUrl.searchParams.get('range') || 'all').trim().toLowerCase();
    const dateStr = (parsedUrl.searchParams.get('date') || '').trim();
    const tzParam = (parsedUrl.searchParams.get('tz') || '').trim();
    const tzOffsetMin = tzParam.toLowerCase() === 'utc' ? 0 : (parseInt(parsedUrl.searchParams.get('tzOffsetMin') || '0', 10) || 0);
    const devCohort = (parsedUrl.searchParams.get('devCohort') || 'small').trim().toLowerCase();
    const cacheKey = `analytics|tf=${timeframe}|date=${dateStr}|tz=${tzParam.toLowerCase()}|off=${tzOffsetMin}|cohort=${devCohort}`;
    const analytics = await getCachedRouteJson(cacheKey, () => getAnalytics(timeframe, undefined, { tzOffsetMin, dateStr, devCohort }));
    return sendJson(res, 200, analytics);
  }

  // API: Get Adaptive Live Timeline Buckets
  if (pathname === '/api/timeline') {
    const timeframe = parsedUrl.searchParams.get('timeframe') || parsedUrl.searchParams.get('range') || 'all';
    const dateStr = parsedUrl.searchParams.get('date') || '';
    const tzParam = parsedUrl.searchParams.get('tz') || '';
    const tzOffsetMin = tzParam.toLowerCase() === 'utc' ? 0 : (parseInt(parsedUrl.searchParams.get('tzOffsetMin') || '0', 10) || 0);
    const devCohort = parsedUrl.searchParams.get('devCohort') || 'small';
    const analytics = getAnalytics(timeframe, undefined, { tzOffsetMin, dateStr, devCohort });
    return sendJson(res, 200, {
      timeframe: analytics.timeframe,
      date: analytics.date || null,
      devCohort: analytics.devCohort,
      devBuyCoveragePct: analytics.devBuyCoveragePct,
      devCohortFallbackActive: analytics.devCohortFallbackActive,
      coverage: analytics.coverage,
      live_timeline: analytics.live_timeline
    });
  }

  // API: Get "Is It Safe Now?" Launch Readiness Score
  if (pathname === '/api/launch-readiness') {
    const qPriceRaw = (parsedUrl.searchParams.get('solPrice') || '').trim();
    const qPrice = parseFloat(qPriceRaw) || solPriceCache.price;
    const qChgParam = parsedUrl.searchParams.get('solChange24h');
    const qChgRaw = qChgParam !== null ? qChgParam.trim() : '';
    const qChg = (qChgRaw !== '' && !isNaN(parseFloat(qChgRaw)))
      ? parseFloat(qChgRaw)
      : solPriceCache.change24h;
    const lookbackParam = parsedUrl.searchParams.get('lookback');
    const horizonParam = parsedUrl.searchParams.get('horizon_hours');
    const tzParam = parsedUrl.searchParams.get('tz');
    const compactParam = parsedUrl.searchParams.get('compact');
    const devCohort = (parsedUrl.searchParams.get('devCohort') || 'small').trim().toLowerCase();
    const lbKey = lookbackParam !== null ? lookbackParam.trim().toLowerCase() : '';
    const hKey = horizonParam !== null ? horizonParam.trim() : '';
    const tzKey = tzParam !== null ? tzParam.trim().toLowerCase() : '';
    const cmpKey = compactParam !== null ? compactParam.trim().toLowerCase() : '';
    const cacheKey = `readiness|tz=${tzKey}|lb=${lbKey}|cohort=${devCohort}|h=${hKey}|cmp=${cmpKey}|sp=${qPriceRaw}|sc=${qChgRaw}`;
    const readiness = await getCachedRouteJson(cacheKey, () => getLaunchReadiness({
      solPrice: qPrice,
      solChange24h: qChg,
      fearAndGreed: marketStatusCache.fear_and_greed,
      devCohort,
      ...(lookbackParam !== null ? { lookback: lookbackParam } : {}),
      ...(horizonParam !== null ? { horizonHours: horizonParam } : {}),
      ...(tzParam !== null ? { tz: tzParam } : {}),
      ...(compactParam !== null ? { compact: compactParam } : {})
    }));
    return sendJson(res, 200, readiness);
  }

  if (pathname === '/api/ai/launch-brief' && req.method === 'GET') {
    const force = parsedUrl.searchParams.get('refresh') === '1';
    const devCohort = parsedUrl.searchParams.get('devCohort') || 'small';
    const brief = await getCachedOrGenerateLaunchBrief({
      solPrice: solPriceCache.price,
      solChange24h: solPriceCache.change24h,
      fearAndGreed: marketStatusCache.fear_and_greed,
      pollerStatus: trackerStats.status,
      lastSyncAgoSec: trackerStats.lastSyncAgoSec,
      devCohort,
      force
    });
    return sendJson(res, 200, brief);
  }

  // API: Get / Save Launch Alert Settings (Discord & Telegram)
  if (pathname === '/api/alerts/config') {
    if (req.method === 'GET') {
      return sendJson(res, 200, getAlertSettings());
    }
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const saved = saveAlertSettings(body);
        return sendJson(res, 200, { ok: true, config: saved });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  // API: Send Test Alert to configured Discord / Telegram
  if (pathname === '/api/alerts/test' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const current = getAlertSettings();
      const discord_webhook = body.discord_webhook ?? current.discord_webhook;
      const telegram_bot_token = body.telegram_bot_token ?? current.telegram_bot_token;
      const telegram_chat_id = body.telegram_chat_id ?? current.telegram_chat_id;

      const hasDiscord = Boolean(discord_webhook && String(discord_webhook).trim());
      const hasTelegram = Boolean(telegram_bot_token && String(telegram_bot_token).trim() && telegram_chat_id && String(telegram_chat_id).trim());
      if (!hasDiscord && !hasTelegram) {
        return sendJson(res, 400, { error: 'Configure a Discord Webhook URL or Telegram Bot Token + Chat ID first.' });
      }

      const readiness = getLaunchReadiness({
        solPrice: solPriceCache.price,
        solChange24h: solPriceCache.change24h,
        fearAndGreed: marketStatusCache.fear_and_greed
      });
      const results = await dispatchAlertNotifications({
        discord_webhook,
        telegram_bot_token,
        telegram_chat_id,
        title: `🔔 PumpLiveTracker Test Alert (Safety: ${readiness.score}/100 — ${readiness.verdict})`,
        body: readiness.signals.map(s => `• ${s.label}: ${s.text}`).join('\n')
      });
      return sendJson(res, 200, { ok: results.some(r => r.ok), results });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  // API: Single coin lookup
  if (pathname.startsWith('/api/coins/')) {
    const mint = pathname.replace('/api/coins/', '').trim();
    const coin = getCoinByMint(mint);
    if (!coin) {
      return sendJson(res, 404, { error: 'Coin not found' });
    }
    return sendJson(res, 200, coin);
  }

  // API: My Launches (Personal Creator Fee Tracker)
  if (pathname === '/api/my-launches') {
    if (req.method === 'GET') {
      return sendJson(res, 200, { launches: getMyLaunches() });
    }
    if (req.method === 'POST') {
      try {
        const body = await readJsonBody(req);
        const launches = addMyLaunch(body);
        return sendJson(res, 200, { ok: true, launches });
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
    }
    return sendJson(res, 405, { error: 'Method not allowed' });
  }

  if (pathname.startsWith('/api/my-launches/') && req.method === 'DELETE') {
    const mint = decodeURIComponent(pathname.slice('/api/my-launches/'.length));
    const launches = removeMyLaunch(mint);
    return sendJson(res, 200, { ok: true, launches });
  }

  // Serve Frontend / Static Files (production uses minified dist/index.html when built)
  const useDistHtml = IS_PROD && existsSync(join(__dirname, 'public', 'dist', 'index.html'));
  let filePath = join(__dirname, 'public', pathname === '/' ? (useDistHtml ? 'dist/index.html' : 'index.html') : pathname);
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    filePath = join(filePath, useDistHtml ? 'dist/index.html' : 'index.html');
  }
  if (!existsSync(filePath) || !filePath.startsWith(join(__dirname, 'public'))) {
    filePath = join(__dirname, 'public', useDistHtml ? 'dist/index.html' : 'index.html');
  }

  try {
    const ext = extname(filePath);
    const contentType = MIME_TYPES[ext] || 'text/html';
    let content = readFileSync(filePath);
    const headers = applySecurityHeaders({ 'Content-Type': contentType, 'X-Build-Hash': BUILD_HASH, 'Vary': 'Accept-Encoding' });
    if (ext === '.html' || ext === '') {
      const tok = signSessionToken();
      const isHttps = req.headers['x-forwarded-proto'] === 'https' || IS_PROD;
      headers['Set-Cookie'] = `plt_sid=${encodeURIComponent(tok)}; Path=/; HttpOnly; SameSite=Strict${isHttps ? '; Secure' : ''}`;
      let htmlStr = content.toString('utf8').replace(/\?v=(?:20261124|20261128)/g, `?v=${BUILD_HASH}`);
      const siteAuthMeta = isSiteAuthEnabled() ? '\n  <meta name="plt-site-auth" content="1">' : '';
      htmlStr = htmlStr.replace('<head>', `<head>\n  <meta name="plt-token" content="${tok}">${siteAuthMeta}`);
      content = Buffer.from(htmlStr, 'utf8');
      headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
    } else if (pathname.startsWith('/dist/') && ext === '.js') {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable';
      headers['ETag'] = `"${BUILD_HASH}"`;
    } else if (ext === '.ico' || ext === '.png' || ext === '.svg') {
      headers['Cache-Control'] = 'public, max-age=86400';
      headers['ETag'] = `"${createHash('sha1').update(content).digest('base64url').slice(0, 16)}"`;
    } else {
      headers['Cache-Control'] = 'public, max-age=300, must-revalidate';
      headers['ETag'] = `"${createHash('sha1').update(content).digest('base64url').slice(0, 16)}"`;
    }

    if (headers['ETag'] && matchesETag(req, headers['ETag'])) {
      res.writeHead(304, headers);
      return res.end();
    }

    if (ext === '.html' || ext === '' || ext === '.js' || ext === '.css' || ext === '.json' || ext === '.svg') {
      content = compressBuffer(req, headers, content);
    }
    res.writeHead(200, headers);
    res.end(content);
  } catch (err) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end('Internal Server Error');
  }
});

async function runAlertSchedulerTick() {
  try {
    const cfg = getAlertSettings();
    const hasChannel = Boolean((cfg.discord_webhook && cfg.discord_webhook.trim()) || (cfg.telegram_bot_token && cfg.telegram_bot_token.trim() && cfg.telegram_chat_id && cfg.telegram_chat_id.trim()));
    if (!hasChannel || (!cfg.enable_score_alert && !cfg.enable_window_alert)) return;

    const now = Date.now();
    const cooldownMs = 60 * 60 * 1000;
    const readiness = getLaunchReadiness({
      solPrice: solPriceCache.price,
      solChange24h: solPriceCache.change24h,
      fearAndGreed: marketStatusCache.fear_and_greed,
      now
    });

    if (cfg.enable_score_alert && readiness.score >= (cfg.score_threshold || 65) && (now - (cfg.last_score_alert_at || 0)) >= cooldownMs) {
      const results = await dispatchAlertNotifications({
        discord_webhook: cfg.discord_webhook,
        telegram_bot_token: cfg.telegram_bot_token,
        telegram_chat_id: cfg.telegram_chat_id,
        title: `🟢 PumpLiveTracker Launch Safety Alert: ${readiness.score}/100 (${readiness.verdict})`,
        body: readiness.signals.map(s => `• ${s.label}: ${s.text}`).join('\n')
      });
      if (results.some(r => r.ok)) markAlertSent('score', now);
    }

    const nw = readiness.next_window;
    if (cfg.enable_window_alert && nw && ['A', 'A+'].includes(nw.grade) && nw.minutes_until > 0 && nw.minutes_until <= 15 && (now - (cfg.last_window_alert_at || 0)) >= cooldownMs) {
      const crowdingSig = readiness.signals.find(s => s.key === 'crowding');
      const results = await dispatchAlertNotifications({
        discord_webhook: cfg.discord_webhook,
        telegram_bot_token: cfg.telegram_bot_token,
        telegram_chat_id: cfg.telegram_chat_id,
        title: `⏰ Optimal Launch Window (${nw.grade} ${nw.score}/100) opens in ${nw.minutes_until}m`,
        body: `Current Safety Score: ${readiness.score}/100 (${readiness.verdict})\nActive Competition: ${crowdingSig?.text || '--'}`
      });
      if (results.some(r => r.ok)) markAlertSent('window', now);
    }
  } catch (err) {
    console.error('[AlertScheduler] Error:', err.message);
  }
}

async function runLaunchBarAutoPilotTick({ force = false, forceSlotSync = false, now = Date.now() } = {}) {
  const { stateFile, backupsDir } = getLaunchBarDirs();
  const state = existsSync(stateFile)
    ? JSON.parse(readFileSync(stateFile, 'utf8'))
    : { version: 1, updated_at: null, active_run_key: null, launches: [], ideas: [] };
  const cfg = normalizeAutoPilotConfig(state.autoPilot);
  if (!cfg.enabled && !force) return { skipped: 'disabled', slotsUpdated: false, alertsSent: [] };

  const readiness = getLaunchReadiness({
    solPrice: solPriceCache.price,
    solChange24h: solPriceCache.change24h,
    fearAndGreed: marketStatusCache.fear_and_greed,
    lookback: cfg.lookback,
    horizonHours: cfg.horizonHours,
    tz: 'Asia/Dubai',
    devCohort: cfg.devCohort,
    compact: true,
    now
  });

  let dirty = false;
  let slotsUpdated = false;
  let slotSummary = null;
  const lastSyncMs = cfg.lastAutoSlotSyncAt ? Date.parse(cfg.lastAutoSlotSyncAt) : 0;
  const refreshDue = forceSlotSync || !Number.isFinite(lastSyncMs) || (now - lastSyncMs) >= cfg.refreshIntervalMin * 60 * 1000;
  if (cfg.autoAddSlots && refreshDue) {
    let geminiReasons = null;
    if (process.env.GEMINI_API_KEY) {
      try {
        const brief = await getCachedOrGenerateLaunchBrief({
          solPrice: solPriceCache.price,
          solChange24h: solPriceCache.change24h,
          fearAndGreed: marketStatusCache.fear_and_greed,
          devCohort: cfg.devCohort,
          now
        });
        if (Array.isArray(brief?.bestSlots) && brief.bestSlots.length > 0) {
          geminiReasons = new Map();
          for (const bs of brief.bestSlots) {
            if (bs?.slotIso && bs?.why) geminiReasons.set(bs.slotIso, String(bs.why).slice(0, 180));
          }
        }
      } catch {
        // Fall back cleanly to deterministic forecast_slots on Gemini failure or 429
      }
    }
    const merged = mergeAutoPilotSlots({
      state,
      forecastSlots: readiness.forecast_slots || readiness.horizon_slots || [],
      now,
      cfg,
      geminiReasons
    });
    state.active_run_key = merged.activeRunKey;
    state.launches = merged.launches;
    state.recentSlotHistory = merged.recentSlotHistory;
    cfg.lastAutoSlotSyncAt = new Date(now).toISOString();
    slotsUpdated = true;
    slotSummary = { addedCount: merged.addedCount, preservedCount: merged.preservedCount };
    dirty = true;
  }

  const alerts = evaluateAutoPilotAlerts({ state, readiness, cfg, now });
  if (alerts.length > 0) {
    dirty = true;
    for (const a of alerts) {
      await dispatchAlertNotifications({
        telegram_bot_token: process.env.TELEGRAM_BOT_TOKEN || '',
        telegram_chat_id: process.env.TELEGRAM_CHAT_ID || '',
        ntfy_topic: process.env.NTFY_TOPIC || '',
        title: a.title,
        body: a.body
      });
    }
  }

  if (dirty) {
    state.autoPilot = cfg;
    state.updated_at = new Date(now).toISOString();
    writeLaunchBarState(state, stateFile, backupsDir);
  }
  return { slotsUpdated, slotSummary, alertsSent: alerts, autoPilot: cfg };
}

let alertTimer = null;
let autoPilotTimer = null;
// Start tracking if not in test mode
if (process.env.NODE_ENV !== 'test') {
  startTracker();
  alertTimer = setInterval(runAlertSchedulerTick, 5 * 60 * 1000);
  autoPilotTimer = setInterval(() => {
    runLaunchBarAutoPilotTick().catch(err => console.error('[AutoPilot] Error:', err.message));
  }, 5 * 60 * 1000);
  if (process.env.GEMINI_API_KEY && process.env.GEMINI_META_TAGGING === '1') {
    setInterval(() => { runSmartMetaTaggingTick().catch(() => {}); }, 60 * 1000);
  }
}

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n[Server Error] Port ${PORT} is already in use by another process.`);
    console.error(`To free port ${PORT}, run: kill $(lsof -t -i :${PORT})`);
    console.error(`Or start on a different port: PORT=${Number(PORT) + 1} npm start\n`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  console.log(`[Server] Pump Live & Ended Coins Tracker running on http://${HOST}:${PORT}`);
});

// Dual-port binding: also respond on secondary port (8080 <-> 3000) to prevent Fly proxy timeouts
const secondaryPort = PORT === 8080 ? 3000 : 8080;
try {
  const secondaryServer = createServer(server.listeners('request')[0]);
  secondaryServer.on('error', () => {});
  secondaryServer.listen(secondaryPort, HOST, () => {
    console.log(`[Server] Secondary listener active on http://${HOST}:${secondaryPort}`);
  });
} catch {}

function gracefulShutdown(signal) {
  console.log(`[Server] Received ${signal}. Shutting down gracefully...`);
  stopTracker();
  if (alertTimer) clearInterval(alertTimer);
  if (autoPilotTimer) clearInterval(autoPilotTimer);
  server.close(() => {
    console.log('[Server] Closed all connections. Exiting.');
    process.exit(0);
  });
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

export { server, getCachedRouteJson };
