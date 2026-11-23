import { processLiveCoinsBatch, getMintsForDexUpdate, updateDexDataForCoins } from './db.js';

const PUMP_LIVE_URL = 'https://frontend-api-v3.pump.fun/coins/currently-live';
const DEXSCREENER_URL = 'https://api.dexscreener.com/latest/dex/tokens';

const HEADERS = {
  'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Origin': 'https://pump.fun',
  'Referer': 'https://pump.fun/',
  'Accept': 'application/json'
};

let liveTimer = null;
let dexTimer = null;
let isPollingLive = false;
let isPollingDex = false;

export const trackerStats = {
  lastLivePoll: 0,
  lastDexPoll: 0,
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
    const mints = getMintsForDexUpdate(30);
    if (!mints.length) return;

    const url = `${DEXSCREENER_URL}/${mints.join(',')}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) {
      throw new Error(`Dexscreener HTTP ${res.status}`);
    }
    const data = await res.json();
    if (data.pairs && Array.isArray(data.pairs)) {
      const updated = updateDexDataForCoins(data.pairs);
      trackerStats.lastDexPoll = Date.now();
      if (process.env.DEBUG) {
        console.log(`[Tracker] Dexscreener updated ${updated} pairs for ${mints.length} coins`);
      }
    }
  } catch (err) {
    console.error(`[Tracker] Dexscreener error: ${err.message}`);
  } finally {
    isPollingDex = false;
  }
}

export function startTracker({ liveIntervalMs = 12000, dexIntervalMs = 45000 } = {}) {
  console.log(`[Tracker] Starting 24/7 background tracking (live: ${liveIntervalMs}ms, dex: ${dexIntervalMs}ms)...`);
  
  // Initial immediate fetch
  fetchLiveCoins();
  setTimeout(() => updateDexscreenerMetrics(), 3000);

  // Periodic loops
  liveTimer = setInterval(fetchLiveCoins, liveIntervalMs);
  dexTimer = setInterval(updateDexscreenerMetrics, dexIntervalMs);
}

export function stopTracker() {
  if (liveTimer) clearInterval(liveTimer);
  if (dexTimer) clearInterval(dexTimer);
  liveTimer = null;
  dexTimer = null;
  console.log('[Tracker] Stopped background tracking.');
}
