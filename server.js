import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { queryCoins, getStats, getCoinByMint, getAnalytics } from './db.js';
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

const server = createServer((req, res) => {
  // CORS Preflight
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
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

// Start tracking if not in test mode
if (process.env.NODE_ENV !== 'test') {
  startTracker();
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
