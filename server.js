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
