import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { queryCoins, getStats, getCoinByMint, getAnalytics, getLaunchReadiness, getAlertSettings, saveAlertSettings, markAlertSent } from './db.js';
import { startTracker, stopTracker, trackerStats } from './tracker.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const PORT = parseInt(process.env.PORT || '8080', 10);
const HOST = process.env.HOST || '0.0.0.0';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-cache, no-store, must-revalidate'
  });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 64 * 1024) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

export async function dispatchAlertNotifications({ discord_webhook, telegram_bot_token, telegram_chat_id, title, body }) {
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

  return results;
}

let solPriceCache = { price: 0, change24h: 0, lastUpdated: 0 };
let isFetchingSol = false;

async function refreshSolPrice() {
  if (isFetchingSol) return;
  isFetchingSol = true;
  try {
    const res = await fetch('https://api.binance.com/api/v3/ticker/24hr?symbol=SOLUSDT', { signal: AbortSignal.timeout(3500) });
    if (res.ok) {
      const d = await res.json();
      const p = parseFloat(d.lastPrice);
      const ch = parseFloat(d.priceChangePercent);
      if (!isNaN(p) && p > 0) {
        solPriceCache = { price: p, change24h: isNaN(ch) ? 0 : ch, lastUpdated: Date.now() };
      }
    }
  } catch (e) {
    try {
      const cbRes = await fetch('https://api.coinbase.com/v2/prices/SOL-USD/spot', { signal: AbortSignal.timeout(3500) });
      if (cbRes.ok) {
        const d = await cbRes.json();
        const p = parseFloat(d.data?.amount);
        if (!isNaN(p) && p > 0) {
          solPriceCache = { price: p, change24h: solPriceCache.change24h || 0, lastUpdated: Date.now() };
        }
      }
    } catch (e2) {}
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
  // CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    return res.end();
  }

  const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = parsedUrl.pathname;

  // Health check for Docker / Cloud platforms
  if (pathname === '/health') {
    const stats = getStats();
    return sendJson(res, 200, {
      status: 'ok',
      uptime_sec: Math.round(process.uptime()),
      stats,
      tracker: trackerStats
    });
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
    const rawLimit = parsedUrl.searchParams.get('limit');
    const limit = (rawLimit === null || rawLimit === '' || rawLimit === 'all' || rawLimit === 'unlimited' || rawLimit === '-1')
      ? -1
      : parseInt(rawLimit, 10);
    const offset = parseInt(parsedUrl.searchParams.get('offset') || '0', 10);

    const result = queryCoins({ status, sort, timeframe, search, min_mcap, min_vol, migrated, limit, offset });
    return sendJson(res, 200, result);
  }

  // API: Get Global Stats
  if (pathname === '/api/stats') {
    const stats = getStats();
    return sendJson(res, 200, {
      ...stats,
      sol_price: solPriceCache.price,
      sol_change_24h: solPriceCache.change24h,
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
    const timeframe = parsedUrl.searchParams.get('timeframe') || 'all';
    const analytics = getAnalytics(timeframe);
    return sendJson(res, 200, analytics);
  }

  // API: Get "Is It Safe Now?" Launch Readiness Score
  if (pathname === '/api/launch-readiness') {
    const readiness = getLaunchReadiness({
      solPrice: solPriceCache.price,
      solChange24h: solPriceCache.change24h,
      fearAndGreed: marketStatusCache.fear_and_greed
    });
    return sendJson(res, 200, readiness);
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

  // Serve Frontend / Static Files
  let filePath = join(__dirname, 'public', pathname === '/' ? 'index.html' : pathname);
  if (existsSync(filePath) && statSync(filePath).isDirectory()) {
    filePath = join(filePath, 'index.html');
  }
  if (!existsSync(filePath) || !filePath.startsWith(join(__dirname, 'public'))) {
    filePath = join(__dirname, 'public', 'index.html');
  }

  try {
    const ext = extname(filePath);
    const contentType = MIME_TYPES[ext] || 'text/html';
    const content = readFileSync(filePath);
    const headers = { 'Content-Type': contentType };
    if (ext === '.html' || ext === '' || ext === '.ico' || ext === '.png' || ext === '.json') {
      headers['Cache-Control'] = 'no-cache, no-store, must-revalidate';
      headers['Pragma'] = 'no-cache';
      headers['Expires'] = '0';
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

let alertTimer = null;
// Start tracking if not in test mode
if (process.env.NODE_ENV !== 'test') {
  startTracker();
  alertTimer = setInterval(runAlertSchedulerTick, 5 * 60 * 1000);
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
  server.close(() => {
    console.log('[Server] Closed all connections. Exiting.');
    process.exit(0);
  });
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

export { server };
