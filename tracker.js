import {
  processLiveCoinsBatch,
  getMintsForDexUpdate,
  updateDexDataForCoins,
  getCoinForHistoryUpdate,
  setCoinPairAddress,
  markHistoryAttempted,
  updateCoinCandleHistory
} from './db.js';

const PUMP_LIVE_URL = 'https://frontend-api-v3.pump.fun/coins/currently-live';
const DEXSCREENER_URL = 'https://api.dexscreener.com/latest/dex/tokens';
const GECKOTERMINAL_URL = 'https://api.geckoterminal.com/api/v2/networks/solana';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Origin': 'https://pump.fun',
  'Referer': 'https://pump.fun/',
  'Accept': 'application/json'
};

let liveTimer = null;
let dexTimer = null;
let historyTimer = null;
let isPollingLive = false;
let isPollingDex = false;
let isPollingHistory = false;
let gtBackoffUntil = 0;

export const trackerStats = {
  lastLivePoll: 0,
  lastDexPoll: 0,
  lastHistoryPoll: 0,
  totalLivePolls: 0,
  consecutiveLiveErrors: 0,
  lastError: null
};

export async function fetchLiveCoins() {
  if (isPollingLive) return;
  isPollingLive = true;

  try {
    const res = await fetch(PUMP_LIVE_URL, { headers: HEADERS, signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    }
    const data = await res.json();
    if (!Array.isArray(data)) {
      throw new Error('Invalid response format: expected array');
    }

    const result = processLiveCoinsBatch(data);
    trackerStats.lastLivePoll = Date.now();
    trackerStats.totalLivePolls++;
    trackerStats.consecutiveLiveErrors = 0;
    trackerStats.lastError = null;

    if (process.env.DEBUG) {
      console.log(`[Tracker] Poll #${trackerStats.totalLivePolls}: ${result.newLiveCount} live, ${result.endedCount} ended`);
    }
    return result;
  } catch (err) {
    trackerStats.consecutiveLiveErrors++;
    trackerStats.lastError = err.message;
    console.error(`[Tracker] Live fetch error (${trackerStats.consecutiveLiveErrors}): ${err.message}`);
  } finally {
    isPollingLive = false;
  }
}

export async function updateDexscreenerMetrics() {
  if (isPollingDex) return;
  isPollingDex = true;

  try {
    const mints = getMintsForDexUpdate(90);
    if (!mints.length) return;

    let totalUpdated = 0;
    for (let i = 0; i < mints.length; i += 30) {
      const chunk = mints.slice(i, i + 30);
      const url = `${DEXSCREENER_URL}/${chunk.join(',')}`;
      const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
      if (res.status === 429) break;
      if (!res.ok) {
        throw new Error(`Dexscreener HTTP ${res.status}`);
      }
      const data = await res.json();
      if (data.pairs && Array.isArray(data.pairs)) {
        totalUpdated += updateDexDataForCoins(data.pairs);
        trackerStats.lastDexPoll = Date.now();
      }
      if (i + 30 < mints.length) {
        await new Promise(r => setTimeout(r, 250));
      }
    }
    if (process.env.DEBUG && totalUpdated > 0) {
      console.log(`[Tracker] Dexscreener updated ${totalUpdated} coins from ${mints.length} candidates`);
    }
  } catch (err) {
    console.error(`[Tracker] Dexscreener error: ${err.message}`);
  } finally {
    isPollingDex = false;
  }
}

const poolDiscoveryTried = new Set();

export async function updateHistoricalVolumes() {
  const now = Date.now();
  if (isPollingHistory || now < gtBackoffUntil) return;
  isPollingHistory = true;

  try {
    const coin = getCoinForHistoryUpdate(now);
    if (!coin) return;

    let pairAddr = coin.pair_address;
    if (!pairAddr) {
      poolDiscoveryTried.add(coin.mint);
      const poolRes = await fetch(`${GECKOTERMINAL_URL}/tokens/${coin.mint}/pools?page=1`, {
        signal: AbortSignal.timeout(8000)
      });
      if (poolRes.status === 429) {
        gtBackoffUntil = Date.now() + 65000;
        return;
      }
      if (!poolRes.ok) {
        markHistoryAttempted(coin.mint, now);
        return;
      }
      const poolJson = await poolRes.json();
      pairAddr = poolJson?.data?.[0]?.attributes?.address || null;
      if (pairAddr) {
        setCoinPairAddress(coin.mint, pairAddr);
      } else {
        markHistoryAttempted(coin.mint, now);
      }
      return; // Next tick fetches OHLCV so we stay <= 1 GT request per interval
    }

    const ohlcvRes = await fetch(`${GECKOTERMINAL_URL}/pools/${pairAddr}/ohlcv/hour?limit=175`, {
      signal: AbortSignal.timeout(10000)
    });
    if (ohlcvRes.status === 429) {
      gtBackoffUntil = Date.now() + 65000;
      return;
    }
    if (ohlcvRes.status === 404) {
      if (!poolDiscoveryTried.has(coin.mint)) {
        poolDiscoveryTried.add(coin.mint);
        setCoinPairAddress(coin.mint, null);
      } else {
        poolDiscoveryTried.delete(coin.mint);
        markHistoryAttempted(coin.mint, now);
      }
      return;
    }
    if (!ohlcvRes.ok) {
      poolDiscoveryTried.delete(coin.mint);
      markHistoryAttempted(coin.mint, now);
      return;
    }
    poolDiscoveryTried.delete(coin.mint);
    const ohlcvJson = await ohlcvRes.json();
    const list = ohlcvJson?.data?.attributes?.ohlcv_list || [];
    updateCoinCandleHistory(coin.mint, list, pairAddr, Date.now());
    trackerStats.lastHistoryPoll = Date.now();
  } catch (err) {
    if (process.env.DEBUG) {
      console.error(`[Tracker] History backfill error: ${err.message}`);
    }
  } finally {
    isPollingHistory = false;
  }
}

export function startTracker({ liveIntervalMs = 12000, dexIntervalMs = 15000, historyIntervalMs = 2500 } = {}) {
  console.log(`[Tracker] Starting 24/7 background tracking (live: ${liveIntervalMs}ms, dex: ${dexIntervalMs}ms, history: ${historyIntervalMs}ms)...`);

  // Initial immediate fetch
  fetchLiveCoins();
  setTimeout(() => updateDexscreenerMetrics(), 2000);
  setTimeout(() => updateHistoricalVolumes(), 4500);

  // Periodic loops
  liveTimer = setInterval(fetchLiveCoins, liveIntervalMs);
  dexTimer = setInterval(updateDexscreenerMetrics, dexIntervalMs);
  historyTimer = setInterval(updateHistoricalVolumes, historyIntervalMs);
}

export function stopTracker() {
  if (liveTimer) clearInterval(liveTimer);
  if (dexTimer) clearInterval(dexTimer);
  if (historyTimer) clearInterval(historyTimer);
  liveTimer = null;
  dexTimer = null;
  historyTimer = null;
  console.log('[Tracker] Stopped background tracking.');
}
