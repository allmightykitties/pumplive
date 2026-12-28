import {
  processLiveCoinsBatch,
  getMintsForDexUpdate,
  updateDexDataForCoins,
  getCoinForHistoryUpdate,
  setCoinPairAddress,
  markHistoryAttempted,
  updateCoinCandleHistory,
  getMintsForDevBuyCheck,
  getMintsForDevSellRefresh,
  saveDevTradeSummary,
  markDevBuyCapped
} from './db.js';

const PUMP_LIVE_URL = 'https://frontend-api-v3.pump.fun/coins/currently-live';
const PUMP_TRADES_URL = 'https://frontend-api-v3.pump.fun/trades/solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp';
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
let devBuyTimer = null;
let watchdogTimer = null;
let isPollingLive = false;
let pollingLiveStartedAt = 0;
let isPollingDex = false;
let isPollingHistory = false;
let isPollingDevBuy = false;
let gtBackoffUntil = 0;
let devBuyBackoffUntil = 0;
let solanaRpcBackoffUntil = 0;
let baseLiveIntervalMs = 12000;
let currentLiveIntervalMs = 12000;

export const trackerStats = {
  lastLivePoll: 0,
  lastSuccessfulIngestAt: 0,
  lastDexPoll: 0,
  lastHistoryPoll: 0,
  totalLivePolls: 0,
  totalSuccessfulIngests: 0,
  consecutiveLiveErrors: 0,
  lastError: null,
  get status() {
    const now = Date.now();
    const last = this.lastSuccessfulIngestAt || 0;
    if (last === 0) return this.totalLivePolls > 0 ? (this.consecutiveLiveErrors > 0 ? 'degraded' : 'healthy') : 'starting';
    const elapsed = now - last;
    if (elapsed > 5 * 60 * 1000 || this.consecutiveLiveErrors >= 5) return 'stalled';
    if (elapsed > 2 * 60 * 1000 || this.consecutiveLiveErrors >= 2) return 'degraded';
    return 'healthy';
  },
  get lastSyncAgoSec() {
    const last = this.lastSuccessfulIngestAt || 0;
    return last > 0 ? Math.max(0, Math.round((Date.now() - last) / 1000)) : null;
  },
  toJSON() {
    return {
      lastLivePoll: this.lastLivePoll,
      lastSuccessfulIngestAt: this.lastSuccessfulIngestAt,
      lastDexPoll: this.lastDexPoll,
      lastHistoryPoll: this.lastHistoryPoll,
      totalLivePolls: this.totalLivePolls,
      totalSuccessfulIngests: this.totalSuccessfulIngests,
      consecutiveLiveErrors: this.consecutiveLiveErrors,
      lastError: this.lastError,
      status: this.status,
      pollerStatus: this.status,
      lastSyncAgoSec: this.lastSyncAgoSec
    };
  }
};

function handleLivePollFailure() {
  const errs = trackerStats.consecutiveLiveErrors;
  currentLiveIntervalMs = Math.min(60000, Math.round(baseLiveIntervalMs * Math.pow(1.5, Math.min(errs, 4))));
  resetLiveTimer(currentLiveIntervalMs);
}

function resetLiveTimer(intervalMs) {
  if (liveTimer) clearInterval(liveTimer);
  liveTimer = setInterval(fetchLiveCoins, intervalMs);
}

export async function fetchLiveCoins() {
  const now = Date.now();
  if (isPollingLive && now - pollingLiveStartedAt > 25000) {
    console.warn('[Tracker] Force-clearing hung isPollingLive lock after 25s');
    isPollingLive = false;
  }
  if (isPollingLive) return;
  isPollingLive = true;
  pollingLiveStartedAt = Date.now();

  const controller = new AbortController();
  const timeoutId = setTimeout(() => {
    controller.abort(new Error('Pump.fun live fetch timeout (11s)'));
  }, 11000);

  try {
    const res = await fetch(PUMP_LIVE_URL, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        'Origin': 'https://pump.fun',
        'Referer': 'https://pump.fun/',
        'Accept': 'application/json',
        'Accept-Language': 'en-US,en;q=0.9',
        'Cache-Control': 'no-cache'
      },
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    }
    const data = await res.json();
    if (!Array.isArray(data)) {
      throw new Error('Invalid response format: expected array');
    }

    const result = processLiveCoinsBatch(data);
    trackerStats.lastLivePoll = Date.now();
    trackerStats.lastSuccessfulIngestAt = Date.now();
    trackerStats.totalLivePolls++;
    trackerStats.totalSuccessfulIngests++;
    trackerStats.consecutiveLiveErrors = 0;
    trackerStats.lastError = null;

    if (currentLiveIntervalMs !== baseLiveIntervalMs) {
      currentLiveIntervalMs = baseLiveIntervalMs;
      resetLiveTimer(baseLiveIntervalMs);
    }

    if (process.env.DEBUG) {
      console.log(`[Tracker] Poll #${trackerStats.totalLivePolls}: ${result.newLiveCount} live, ${result.endedCount} ended`);
    }
    return result;
  } catch (err) {
    trackerStats.lastLivePoll = Date.now();
    trackerStats.totalLivePolls++;
    trackerStats.consecutiveLiveErrors++;
    trackerStats.lastError = err.message;
    console.error(`[Tracker] Live fetch error (${trackerStats.consecutiveLiveErrors}): ${err.message}`);
    handleLivePollFailure();
  } finally {
    clearTimeout(timeoutId);
    isPollingLive = false;
    pollingLiveStartedAt = 0;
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

function runPollerWatchdog() {
  const now = Date.now();
  const lastSuccess = trackerStats.lastSuccessfulIngestAt || trackerStats.lastLivePoll || 0;
  const elapsedSinceSuccess = now - lastSuccess;

  // Stalled for > 3 minutes (180,000ms) or consecutive errors >= 3
  if ((lastSuccess > 0 && elapsedSinceSuccess > 180000) || trackerStats.consecutiveLiveErrors >= 3) {
    console.warn(`[Tracker Watchdog] Feed delayed/stalled (${Math.round(elapsedSinceSuccess / 1000)}s since last ingest, ${trackerStats.consecutiveLiveErrors} errors). Resetting connection & retrying immediately...`);
    isPollingLive = false;
    pollingLiveStartedAt = 0;
    fetchLiveCoins().catch(e => console.error('[Tracker Watchdog] Immediate retry failed:', e.message));
  }
}

function normTradeTsMs(ts) {
  const n = Number(ts || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n < 1e12 ? n * 1000 : n;
}

function extractTradeTimeMs(t) {
  const raw = t?.blockTimeMs ?? t?.timestamp ?? 0;
  return normTradeTsMs(raw);
}

function extractTradeSol(t) {
  if (t?.valueNative != null && Number.isFinite(Number(t.valueNative))) {
    return Number(t.valueNative);
  }
  if (t?.quoteAmount?.raw != null && Number.isFinite(Number(t.quoteAmount.raw))) {
    return Number(t.quoteAmount.raw) / Math.pow(10, Number(t.quoteAmount.decimals ?? 9));
  }
  const lamports = Number(t?.sol_amount || 0);
  return Number.isFinite(lamports) ? lamports / 1e9 : 0;
}

export function parseDevTradesSummary(payload, creatorWallet, createdTimestamp = 0, { hasMore = false, pageLimit = 50 } = {}) {
  const trades = Array.isArray(payload)
    ? payload
    : (Array.isArray(payload?.trades) ? payload.trades : null);
  if (!trades || !creatorWallet) return null;
  const creator = String(creatorWallet).trim();
  if (!creator) return null;
  if (trades.length === 0) {
    return { initialBuySol: 0, totalBuySol: 0, totalSellSol: 0, pnlSol: null, tradeStatus: 'no_buy' };
  }

  const sorted = [...trades].sort((a, b) => extractTradeTimeMs(a) - extractTradeTimeMs(b));
  const earliestMs = extractTradeTimeMs(sorted[0]);
  const createdMs = normTradeTsMs(createdTimestamp);
  const reachedLaunch = createdMs > 0 && earliestMs > 0 && earliestMs <= createdMs + 120000;
  const coversLaunchWindow = !hasMore && (trades.length < pageLimit || reachedLaunch);
  // Honesty guard: never emit partial buys/sells or fabricated 0s if capped before reaching launch window
  if (!coversLaunchWindow && !reachedLaunch) return null;

  let initialBuySol = 0;
  let totalBuySol = 0;
  let totalSellSol = 0;
  for (const t of sorted) {
    const wallet = String(t?.trader?.address || t?.user || t?.maker || '').trim();
    if (wallet !== creator) continue;
    const sol = extractTradeSol(t);
    if (!Number.isFinite(sol) || sol < 0) continue;
    const isBuy = t?.side === 'buy' || t?.is_buy === true;
    const isSell = t?.side === 'sell' || t?.is_buy === false;
    if (isBuy) {
      totalBuySol += sol;
      const tMs = extractTradeTimeMs(t);
      if (!(earliestMs > 0 && tMs > 0 && (tMs - earliestMs) > 60000)) {
        initialBuySol += sol;
      }
    } else if (isSell) {
      totalSellSol += sol;
    }
  }

  const r4 = (v) => Math.round(v * 10000) / 10000;
  const initSol = r4(initialBuySol);
  const buySol = r4(totalBuySol);
  const sellSol = r4(totalSellSol);
  // Honesty guard: bundled create-tx buys are often omitted by v3 /trades — never report +sellSol as pure profit
  if (sellSol > 0 && buySol === 0) {
    return { initialBuySol: null, totalBuySol: 0, totalSellSol: sellSol, pnlSol: null, tradeStatus: 'sold_no_buy' };
  }
  const pnlSol = sellSol > 0 ? r4(sellSol - buySol) : null;
  let tradeStatus = 'no_buy';
  if (sellSol > 0) tradeStatus = pnlSol >= 0 ? 'profited' : 'loss';
  else if (buySol > 0) tradeStatus = 'holding';

  return { initialBuySol: initSol, totalBuySol: buySol, totalSellSol: sellSol, pnlSol, tradeStatus };
}

export async function fetchCreateTxDevBuySol(mint, creatorWallet, createdTimestamp = 0) {
  if (!mint || !creatorWallet || Date.now() < solanaRpcBackoffUntil) return null;
  const rpcUrl = process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com';
  const postRpc = async (method, params) => {
    const res = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(8000)
    });
    if (res.status === 429) {
      solanaRpcBackoffUntil = Date.now() + 500;
      return null;
    }
    if (!res.ok) return null;
    const data = await res.json();
    return data?.result ?? null;
  };
  try {
    const sigs = await postRpc('getSignaturesForAddress', [mint, { limit: 20 }]);
    if (!Array.isArray(sigs) || sigs.length === 0) return null;
    const earliest = sigs.reduce((best, s) => {
      if (!s?.signature) return best;
      if (!best) return s;
      const bt = Number(s.blockTime || 0);
      const bestBt = Number(best.blockTime || 0);
      return (bt > 0 && (bestBt <= 0 || bt < bestBt)) ? s : best;
    }, null);
    if (!earliest?.signature) return null;
    const createdMs = normTradeTsMs(createdTimestamp);
    const earliestMs = Number(earliest.blockTime || 0) * 1000;
    // Skip if 20 newest sigs don't reach back to the creation window
    if (sigs.length >= 20 && createdMs > 0 && earliestMs > 0 && earliestMs > createdMs + 120000) return null;

    const tx = await postRpc('getTransaction', [earliest.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }]);
    const keys = tx?.transaction?.message?.accountKeys;
    const pre = tx?.meta?.preBalances;
    const post = tx?.meta?.postBalances;
    if (!Array.isArray(keys) || !Array.isArray(pre) || !Array.isArray(post)) return null;
    const target = String(creatorWallet).trim();
    const idx = keys.findIndex(k => (typeof k === 'string' ? k : k?.pubkey) === target);
    if (idx < 0 || pre[idx] === undefined || post[idx] === undefined) return null;
    const fee = idx === 0 ? Number(tx?.meta?.fee || 0) : 0;
    const spentSol = (Number(pre[idx]) - Number(post[idx]) - fee) / 1e9;
    if (!Number.isFinite(spentSol) || spentSol <= 0.005) return null;
    return Math.round(spentSol * 10000) / 10000;
  } catch {
    return null;
  }
}

export function parseDevInitialBuyFromTrades(payload, creatorWallet, createdTimestamp = 0, opts = {}) {
  const summary = parseDevTradesSummary(payload, creatorWallet, createdTimestamp, opts);
  return summary ? summary.initialBuySol : null;
}

export async function fetchDevTradesSummary(mint, creatorWallet, createdTimestamp = 0) {
  if (!mint || !creatorWallet) return null;
  const pageLimit = 50;
  const createdMs = normTradeTsMs(createdTimestamp);
  const allTrades = [];
  let cursor = null;
  let hasMore = false;

  try {
    for (let page = 0; page < 4; page++) {
      const qs = new URLSearchParams({ limit: String(pageLimit), minimumSize: '0' });
      if (cursor) qs.set('cursor', String(cursor));
      const url = `${PUMP_TRADES_URL}/${encodeURIComponent(mint)}?${qs.toString()}`;
      const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(8000) });
      if (res.status === 429) {
        devBuyBackoffUntil = Date.now() + 60000;
        return null;
      }
      if (!res.ok) return null;
      const payload = await res.json();
      const pageTrades = Array.isArray(payload)
        ? payload
        : (Array.isArray(payload?.trades) ? payload.trades : null);
      if (!pageTrades) return null;
      if (page === 0 && pageTrades.length === 0) {
        return { initialBuySol: 0, totalBuySol: 0, totalSellSol: 0, pnlSol: null, tradeStatus: 'no_buy' };
      }

      allTrades.push(...pageTrades);
      const nextCursor = payload?.cursor || payload?.nextCursor || null;
      const earliestSeen = allTrades.reduce((min, t) => {
        const ms = extractTradeTimeMs(t);
        return ms > 0 && ms < min ? ms : min;
      }, Infinity);
      const reachedCreation = createdMs > 0 && Number.isFinite(earliestSeen) && earliestSeen <= createdMs + 120000;
      if (!nextCursor || pageTrades.length < pageLimit || reachedCreation) {
        hasMore = false;
        break;
      }
      hasMore = true;
      cursor = nextCursor;
      if (page < 3) {
        await new Promise(resolve => setTimeout(resolve, 150));
      }
    }
    const parsed = parseDevTradesSummary(allTrades, creatorWallet, createdTimestamp, { hasMore, pageLimit });
    if (!parsed && hasMore) return { capped: true };
    if (parsed && parsed.tradeStatus === 'sold_no_buy') {
      const recoveredSol = await fetchCreateTxDevBuySol(mint, creatorWallet, createdTimestamp);
      if (recoveredSol !== null && recoveredSol > 0.005) {
        const r4 = (v) => Math.round(v * 10000) / 10000;
        const buySol = r4(recoveredSol);
        const pnlSol = r4(parsed.totalSellSol - buySol);
        return {
          initialBuySol: buySol,
          totalBuySol: buySol,
          totalSellSol: parsed.totalSellSol,
          pnlSol,
          tradeStatus: pnlSol >= 0 ? 'profited' : 'loss'
        };
      }
    }
    return parsed;
  } catch {
    // Leave NULL on network/API failure so it can retry later
    return null;
  }
}

export async function fetchDevInitialBuySol(mint, creatorWallet, createdTimestamp = 0) {
  const summary = await fetchDevTradesSummary(mint, creatorWallet, createdTimestamp);
  return summary && !summary.capped ? summary.initialBuySol : null;
}

export async function updateDevInitialBuys({ batchSize = 8, refreshBatchSize = 3 } = {}) {
  const now = Date.now();
  if (isPollingDevBuy || now < devBuyBackoffUntil) return 0;
  isPollingDevBuy = true;
  let saved = 0;
  let refreshed = 0;
  let capped = 0;
  try {
    const freshRows = getMintsForDevBuyCheck(batchSize, now).map(r => ({ ...r, isRefresh: false }));
    const seen = new Set(freshRows.map(r => r.mint));
    const refreshRows = getMintsForDevSellRefresh(refreshBatchSize, now)
      .filter(r => !seen.has(r.mint))
      .map(r => ({ ...r, isRefresh: true }));
    const queue = [...freshRows, ...refreshRows];
    for (let i = 0; i < queue.length; i++) {
      if (Date.now() < devBuyBackoffUntil) break;
      const r = queue[i];
      const summary = await fetchDevTradesSummary(r.mint, r.creator, r.created_timestamp);
      if (summary?.capped) {
        markDevBuyCapped(r.mint, Date.now());
        capped++;
      } else if (summary) {
        saveDevTradeSummary(r.mint, summary, Date.now());
        saved++;
        if (r.isRefresh) refreshed++;
      }
      if (i + 1 < queue.length) {
        await new Promise(resolve => setTimeout(resolve, 250));
      }
    }
    if (saved > 0 || capped > 0) {
      const notes = [];
      if (refreshed > 0) notes.push(`${refreshed} sell-refresh`);
      if (capped > 0) notes.push(`${capped} capped`);
      console.log(`[Tracker] DevBuy batch updated ${saved} coin${saved === 1 ? '' : 's'}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`);
    }
  } finally {
    isPollingDevBuy = false;
  }
  return saved;
}

export function startTracker({ liveIntervalMs = 12000, dexIntervalMs = 15000, historyIntervalMs = 2500, devBuyIntervalMs = 12000 } = {}) {
  baseLiveIntervalMs = liveIntervalMs;
  currentLiveIntervalMs = liveIntervalMs;
  console.log(`[Tracker] Starting 24/7 background tracking (live: ${liveIntervalMs}ms, dex: ${dexIntervalMs}ms, history: ${historyIntervalMs}ms, devBuy: ${devBuyIntervalMs}ms)...`);

  // Initial immediate fetch
  fetchLiveCoins();
  setTimeout(() => updateDexscreenerMetrics(), 2000);
  setTimeout(() => updateHistoricalVolumes(), 4500);
  setTimeout(() => updateDevInitialBuys(), 6000);

  // Periodic loops
  liveTimer = setInterval(fetchLiveCoins, liveIntervalMs);
  dexTimer = setInterval(updateDexscreenerMetrics, dexIntervalMs);
  historyTimer = setInterval(updateHistoricalVolumes, historyIntervalMs);
  devBuyTimer = setInterval(updateDevInitialBuys, devBuyIntervalMs);
  watchdogTimer = setInterval(runPollerWatchdog, 30000);
}

export function stopTracker() {
  if (liveTimer) clearInterval(liveTimer);
  if (dexTimer) clearInterval(dexTimer);
  if (historyTimer) clearInterval(historyTimer);
  if (devBuyTimer) clearInterval(devBuyTimer);
  if (watchdogTimer) clearInterval(watchdogTimer);
  liveTimer = null;
  dexTimer = null;
  historyTimer = null;
  devBuyTimer = null;
  watchdogTimer = null;
  console.log('[Tracker] Stopped background tracking.');
}
