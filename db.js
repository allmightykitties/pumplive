import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

// shortcut: single-process SQLite file, upgrade to Postgres/Turso if scaling horizontally
const DB_FILE = process.env.DATABASE_PATH || './pump_tracker.db';

let dbInstance;
try {
  try {
    mkdirSync(dirname(DB_FILE), { recursive: true });
  } catch {}
  dbInstance = new DatabaseSync(DB_FILE);
} catch (err) {
  console.error(`[DB] Could not open ${DB_FILE}: ${err.message}. Using ./pump_tracker.db`);
  dbInstance = new DatabaseSync('./pump_tracker.db');
}

export const db = dbInstance;

// Initialize schema
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA synchronous = NORMAL;

  CREATE TABLE IF NOT EXISTS coins (
    mint TEXT PRIMARY KEY,
    name TEXT,
    symbol TEXT,
    description TEXT,
    image_uri TEXT,
    creator TEXT,
    created_timestamp INTEGER,
    is_currently_live INTEGER DEFAULT 0,
    livestream_title TEXT,
    num_participants INTEGER DEFAULT 0,
    peak_participants INTEGER DEFAULT 0,
    thumbnail TEXT,
    playlist_url TEXT,
    market_cap_usd REAL DEFAULT 0,
    volume_24h_usd REAL DEFAULT 0,
    volume_1h_usd REAL DEFAULT 0,
    volume_6h_usd REAL DEFAULT 0,
    volume_12h_usd REAL DEFAULT 0,
    volume_2d_usd REAL DEFAULT 0,
    volume_5d_usd REAL DEFAULT 0,
    volume_7d_usd REAL DEFAULT 0,
    volume_5m_usd REAL DEFAULT 0,
    price_usd REAL DEFAULT 0,
    price_change_24h REAL DEFAULT 0,
    ath_market_cap REAL DEFAULT 0,
    first_seen_live_at INTEGER,
    last_seen_live_at INTEGER,
    stream_ended_at INTEGER,
    total_stream_duration_sec INTEGER DEFAULT 0,
    initial_mcap_usd REAL DEFAULT 0,
    end_mcap_usd REAL DEFAULT 0,
    stream_count INTEGER DEFAULT 1,
    social_twitter TEXT,
    social_telegram TEXT,
    social_website TEXT,
    is_migrated INTEGER DEFAULT 0,
    updated_at INTEGER
  );

  CREATE INDEX IF NOT EXISTS idx_coins_live ON coins(is_currently_live);
  CREATE INDEX IF NOT EXISTS idx_coins_created ON coins(created_timestamp DESC);
  CREATE INDEX IF NOT EXISTS idx_coins_mcap ON coins(market_cap_usd DESC);
  CREATE INDEX IF NOT EXISTS idx_coins_vol ON coins(volume_24h_usd DESC);
  CREATE INDEX IF NOT EXISTS idx_coins_ended ON coins(stream_ended_at DESC);
  CREATE INDEX IF NOT EXISTS idx_coins_updated ON coins(updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_coins_creator ON coins(creator);

  CREATE TABLE IF NOT EXISTS volume_snapshots (
    mint TEXT,
    timestamp INTEGER,
    volume_24h REAL,
    PRIMARY KEY (mint, timestamp)
  );
  CREATE INDEX IF NOT EXISTS idx_vol_snap_mint ON volume_snapshots(mint, timestamp DESC);

  CREATE TABLE IF NOT EXISTS alert_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    discord_webhook TEXT DEFAULT '',
    telegram_bot_token TEXT DEFAULT '',
    telegram_chat_id TEXT DEFAULT '',
    score_threshold INTEGER DEFAULT 65,
    enable_score_alert INTEGER DEFAULT 0,
    enable_window_alert INTEGER DEFAULT 0,
    last_score_alert_at INTEGER DEFAULT 0,
    last_window_alert_at INTEGER DEFAULT 0,
    updated_at INTEGER DEFAULT 0
  );
  INSERT OR IGNORE INTO alert_settings (id) VALUES (1);

  CREATE TABLE IF NOT EXISTS readiness_snapshots (
    timestamp INTEGER PRIMARY KEY,
    score INTEGER NOT NULL,
    verdict TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS my_launches (
    mint TEXT PRIMARY KEY,
    notes TEXT DEFAULT '',
    launch_goal TEXT DEFAULT '',
    hook_narrative TEXT DEFAULT '',
    window_grade TEXT DEFAULT '',
    window_score INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS auth_nonces (
    wallet_address TEXT PRIMARY KEY,
    nonce TEXT NOT NULL,
    expires_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_preferences (
    wallet_address TEXT PRIMARY KEY,
    prefs_json TEXT NOT NULL DEFAULT '{}',
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_starred (
    wallet_address TEXT NOT NULL,
    mint TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (wallet_address, mint)
  );

  CREATE TABLE IF NOT EXISTS user_lists (
    id TEXT PRIMARY KEY,
    wallet_address TEXT NOT NULL,
    name TEXT NOT NULL,
    mints_json TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_user_lists_wallet ON user_lists(wallet_address);

  CREATE TABLE IF NOT EXISTS user_launches (
    id TEXT PRIMARY KEY,
    wallet_address TEXT NOT NULL,
    mint TEXT NOT NULL,
    launch_goal TEXT DEFAULT '',
    hook_narrative TEXT DEFAULT '',
    window_grade TEXT DEFAULT '',
    window_score INTEGER DEFAULT 0,
    notes TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    UNIQUE(wallet_address, mint)
  );
  CREATE INDEX IF NOT EXISTS idx_user_launches_wallet ON user_launches(wallet_address);

  CREATE TABLE IF NOT EXISTS blocked_wallets (
    wallet_address TEXT PRIMARY KEY,
    reason TEXT DEFAULT '',
    blocked_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );
`);

// Safe column migrations in case existing table misses new volume/tracking columns
const existingCols = new Set(db.prepare("PRAGMA table_info(coins)").all().map(c => c.name));
const hadHistoryCols = existingCols.has('history_updated_at');
const newCols = [
  ['volume_6h_usd', 'REAL DEFAULT 0'],
  ['volume_12h_usd', 'REAL DEFAULT 0'],
  ['volume_2d_usd', 'REAL DEFAULT 0'],
  ['volume_5d_usd', 'REAL DEFAULT 0'],
  ['volume_7d_usd', 'REAL DEFAULT 0'],
  ['is_migrated', 'INTEGER DEFAULT 0'],
  ['dex_updated_at', 'INTEGER DEFAULT 0'],
  ['history_updated_at', 'INTEGER DEFAULT 0'],
  ['pair_address', 'TEXT'],
  ['vol_delta_6_12', 'REAL DEFAULT NULL'],
  ['vol_delta_24_48', 'REAL DEFAULT NULL'],
  ['vol_delta_24_120', 'REAL DEFAULT NULL'],
  ['vol_delta_24_168', 'REAL DEFAULT NULL'],
  ['peak_observed_volume', 'REAL DEFAULT 0'],
  ['ai_category', 'TEXT DEFAULT NULL'],
  ['dev_initial_buy_sol', 'REAL DEFAULT NULL'],
  ['dev_buy_tier', 'TEXT DEFAULT NULL'],
  ['dev_buy_checked_at', 'INTEGER DEFAULT NULL'],
  ['dev_total_buy_sol', 'REAL DEFAULT NULL'],
  ['dev_total_sell_sol', 'REAL DEFAULT NULL'],
  ['dev_pnl_sol', 'REAL DEFAULT NULL'],
  ['dev_trade_status', 'TEXT DEFAULT NULL'],
  ['dev_pnl_updated_at', 'INTEGER DEFAULT NULL']
];
for (const [col, type] of newCols) {
  if (!existingCols.has(col)) {
    try {
      db.exec(`ALTER TABLE coins ADD COLUMN ${col} ${type}`);
    } catch {}
  }
}
try {
  db.exec('CREATE INDEX IF NOT EXISTS idx_coins_dev_buy_tier ON coins(dev_buy_tier, created_timestamp DESC)');
} catch {}

export function classifyDevBuyTier(sol) {
  if (sol === null || sol === undefined || sol === '') return null;
  const n = Number(sol);
  if (!Number.isFinite(n) || n < 0) return null;
  if (n <= 0.5) return 'micro';
  if (n <= 1.0) return 'small';
  return 'heavy';
}

export function normalizeDevCohort(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'micro' || v === 'all') return v;
  return 'small';
}

export function matchesDevCohort(row, cohort = 'small') {
  const c = normalizeDevCohort(cohort);
  if (c === 'all') return true;
  const sol = row?.dev_initial_buy_sol;
  if (sol === null || sol === undefined) return false;
  const n = Number(sol);
  if (!Number.isFinite(n) || n < 0) return false;
  return c === 'micro' ? n <= 0.5 : n <= 1.0;
}

export function saveDevInitialBuy(mint, solAmount, now = Date.now()) {
  if (!mint || solAmount === null || solAmount === undefined) return false;
  const n = Number(solAmount);
  if (!Number.isFinite(n) || n < 0) return false;
  const rounded = Math.round(n * 10000) / 10000;
  const tier = classifyDevBuyTier(rounded);
  db.prepare('UPDATE coins SET dev_initial_buy_sol = ?, dev_buy_tier = ?, dev_buy_checked_at = ? WHERE mint = ?')
    .run(rounded, tier, now, mint);
  return true;
}

export function saveDevTradeSummary(mint, summary, now = Date.now()) {
  if (!mint || !summary || typeof summary !== 'object') return false;
  const r4 = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Math.round(n * 10000) / 10000 : null;
  };
  const initRaw = r4(summary.initialBuySol);
  const initSol = initRaw !== null && initRaw >= 0 ? initRaw : null;
  const buyRaw = r4(summary.totalBuySol);
  const totalBuySol = buyRaw !== null && buyRaw >= 0 ? buyRaw : null;
  const sellRaw = r4(summary.totalSellSol);
  const totalSellSol = sellRaw !== null && sellRaw >= 0 ? sellRaw : null;
  const pnlSol = totalSellSol !== null && totalSellSol > 0 && totalBuySol !== null && totalBuySol > 0
    ? Math.round((totalSellSol - totalBuySol) * 10000) / 10000
    : null;
  const validStatuses = new Set(['profited', 'loss', 'holding', 'no_buy', 'sold_no_buy']);
  const tradeStatus = validStatuses.has(summary.tradeStatus) ? summary.tradeStatus : null;
  if (initSol !== null) {
    const tier = classifyDevBuyTier(initSol);
    db.prepare(`
      UPDATE coins
      SET dev_initial_buy_sol = ?, dev_buy_tier = ?, dev_buy_checked_at = ?,
          dev_total_buy_sol = ?, dev_total_sell_sol = ?, dev_pnl_sol = ?,
          dev_trade_status = ?, dev_pnl_updated_at = ?
      WHERE mint = ?
    `).run(initSol, tier, now, totalBuySol, totalSellSol, pnlSol, tradeStatus, now, mint);
  } else {
    db.prepare(`
      UPDATE coins
      SET dev_buy_checked_at = COALESCE(dev_buy_checked_at, ?),
          dev_total_buy_sol = ?, dev_total_sell_sol = ?, dev_pnl_sol = ?,
          dev_trade_status = ?, dev_pnl_updated_at = ?
      WHERE mint = ?
    `).run(now, totalBuySol, totalSellSol, pnlSol, tradeStatus, now, mint);
  }
  return true;
}

export function markDevBuyCapped(mint, now = Date.now()) {
  if (!mint) return false;
  db.prepare('UPDATE coins SET dev_buy_checked_at = ?, dev_pnl_updated_at = ? WHERE mint = ?')
    .run(now, now, mint);
  return true;
}

export function touchDevPnlCheckedAt(mint, now = Date.now()) {
  if (!mint) return;
  db.prepare('UPDATE coins SET dev_pnl_updated_at = ? WHERE mint = ?').run(now, mint);
}

export function getMintsForDevSellRefresh(limit = 4, now = Date.now()) {
  const cutoff15m = now - 15 * 60 * 1000;
  const cutoff6h = now - 6 * 3600 * 1000;
  const createdMsSql = '(CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END)';
  const endedMsSql = '(CASE WHEN stream_ended_at < 10000000000 THEN stream_ended_at * 1000 ELSE stream_ended_at END)';
  return db.prepare(`
    SELECT mint, creator, created_timestamp
    FROM coins
    WHERE creator IS NOT NULL AND TRIM(creator) != ''
      AND (
        (dev_initial_buy_sol IS NOT NULL
          AND dev_trade_status IS NULL
          AND dev_pnl_updated_at IS NULL)
        OR (
          dev_buy_checked_at IS NOT NULL
          AND dev_trade_status = 'holding'
          AND COALESCE(dev_total_sell_sol, 0) = 0
          AND (
            ((is_currently_live = 0 OR is_currently_live IS NULL)
              AND stream_ended_at IS NOT NULL
              AND ${endedMsSql} >= ?
              AND COALESCE(dev_pnl_updated_at, 0) < ${endedMsSql})
            OR (${createdMsSql} BETWEEN ? AND ?
              AND COALESCE(dev_pnl_updated_at, 0) <= ?)
          )
        )
      )
    ORDER BY
      CASE
        WHEN dev_initial_buy_sol IS NOT NULL AND dev_trade_status IS NULL THEN 0
        WHEN (is_currently_live = 0 OR is_currently_live IS NULL)
          AND stream_ended_at IS NOT NULL
          AND COALESCE(dev_pnl_updated_at, 0) < ${endedMsSql}
        THEN 1 ELSE 2
      END ASC,
      COALESCE(dev_pnl_updated_at, 0) ASC
    LIMIT ?
  `).all(cutoff6h, cutoff6h, cutoff15m, cutoff15m, Math.max(1, limit));
}

export function getMintsForDevBuyCheck(limit = 6, now = Date.now()) {
  const cutoff12h = now - 12 * 3600 * 1000;
  return db.prepare(`
    SELECT mint, creator, created_timestamp
    FROM coins
    WHERE dev_buy_checked_at IS NULL
      AND creator IS NOT NULL AND TRIM(creator) != ''
    ORDER BY
      CASE
        WHEN (created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?)) THEN 0
        WHEN (market_cap_usd >= 3000 OR ath_market_cap >= 3000 OR volume_24h_usd >= 300 OR is_migrated = 1) THEN 1
        ELSE 2
      END ASC,
      (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) DESC
    LIMIT ?
  `).all(cutoff12h, cutoff12h, Math.max(1, limit));
}

// Reconcile any legacy coins that ended but have stream_ended_at IS NULL
try {
  db.exec(`
    UPDATE coins SET stream_ended_at = COALESCE(last_seen_live_at, updated_at, created_timestamp, ${Date.now()})
    WHERE (is_currently_live = 0 OR is_currently_live IS NULL) AND stream_ended_at IS NULL;
  `);
} catch (e) {}
export const PUMP_GRAD_MCAP_SOL = 410.88;
let latestSolPriceUsd = 71.76;

export function setLatestSolPriceUsd(price) {
  const n = Number(price || 0);
  if (Number.isFinite(n) && n > 0) latestSolPriceUsd = n;
}

export function getDynamicGradMcapUsd(solPriceUsd = latestSolPriceUsd) {
  const p = Number(solPriceUsd || 0) > 0 ? Number(solPriceUsd) : latestSolPriceUsd;
  return Math.round(PUMP_GRAD_MCAP_SOL * p);
}

export function calcBondingProgress(token, solPriceUsd = latestSolPriceUsd) {
  const p = Number(solPriceUsd || 0) > 0 ? Number(solPriceUsd) : latestSolPriceUsd;
  const gradMcapUsd = getDynamicGradMcapUsd(p);
  const mcap = Number(token?.market_cap_usd ?? token?.mcap_usd ?? 0);
  const ath = Math.max(Number(token?.ath_market_cap ?? token?.ath_mcap_usd ?? 0), mcap);
  const graduated = token?.is_migrated === 1 || token?.complete === true || mcap >= gradMcapUsd || ath >= gradMcapUsd;
  if (graduated) {
    return { graduated: true, progressPct: 100, realSolRaised: 85.005, gradMcapUsd };
  }
  if (Number(token?.virtual_token_reserves || 0) > 0) {
    const pct = Math.min(99.9, Math.max(0, ((1073000000e6 - Number(token.virtual_token_reserves)) / 793100000e6) * 100));
    const realSol = token?.real_sol_reserves >= 0 ? Math.min(85, Math.max(0, Number(token.real_sol_reserves) / 1e9)) : 0;
    return { graduated: false, progressPct: Number(pct.toFixed(1)), realSolRaised: Number(realSol.toFixed(1)), gradMcapUsd };
  }
  const mcapSol = p > 0 ? mcap / p : 0;
  const virtualSol = Math.sqrt(32.19 * Math.max(27.96, mcapSol));
  const realSolRaised = Math.min(85, Math.max(0, virtualSol - 30));
  const virtualTokens = 32190000000 / virtualSol;
  const progressPct = Math.min(99.9, Math.max(0, ((1073000000 - virtualTokens) / 793100000) * 100));
  return { graduated: false, progressPct: Number(progressPct.toFixed(1)), realSolRaised: Number(realSolRaised.toFixed(1)), gradMcapUsd };
}

try {
  db.exec(`UPDATE coins SET peak_observed_volume = MAX(COALESCE(peak_observed_volume, 0), COALESCE(volume_7d_usd, 0), COALESCE(volume_5d_usd, 0), COALESCE(volume_2d_usd, 0), COALESCE(volume_24h_usd, 0))`);
  db.exec(`UPDATE coins SET is_migrated = 0 WHERE is_migrated = 1 AND MAX(COALESCE(ath_market_cap, 0), COALESCE(market_cap_usd, 0)) < 25000`);
} catch {}
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_coins_dex_updated ON coins(dex_updated_at ASC)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_coins_hist_updated ON coins(history_updated_at ASC)`);
} catch {}

// Clean up unreliable ipfs.io links to fast pump.mypinata.cloud & images.pump.fun
try {
  db.exec(`
    UPDATE coins SET image_uri = REPLACE(image_uri, 'https://ipfs.io/ipfs/', 'https://pump.mypinata.cloud/ipfs/') WHERE image_uri LIKE '%https://ipfs.io/ipfs/%';
    UPDATE coins SET image_uri = REPLACE(image_uri, 'http://ipfs.io/ipfs/', 'https://pump.mypinata.cloud/ipfs/') WHERE image_uri LIKE '%http://ipfs.io/ipfs/%';
    UPDATE coins SET image_uri = 'https://images.pump.fun/coin-image/' || mint WHERE image_uri IS NULL OR image_uri = '';
  `);
} catch {}

export function normalizeTsMs(ts) {
  const num = Number(ts || 0);
  if (!num || !Number.isFinite(num) || num <= 0) return 0;
  return num < 1e11 ? num * 1000 : num;
}

export const STALE_STREAM_MS = 10 * 60 * 1000;
export const ZOMBIE_ZERO_VOL_AGE_MS = 2 * 3600 * 1000;
export const ZOMBIE_LONG_LOW_VOL_MS = 12 * 3600 * 1000;

/**
 * Determines if a stream is a stale or zombie $0-volume stream that should be
 * excluded from active live competition counts and duration analytics.
 */
export function isLegacyUntrackedStream(coin) {
  if (!coin) return false;
  const createdMs = normalizeTsMs(coin.created_timestamp);
  const firstSeenMs = normalizeTsMs(coin.first_seen_live_at);
  return createdMs > 0 && firstSeenMs > 0 && (firstSeenMs - createdMs) > 6 * 3600 * 1000 && Number(coin.stream_count || 1) <= 1;
}

export function isZombieLiveStream(coin, now = Date.now()) {
  if (!coin || coin.is_currently_live !== 1) return false;
  const lastSeen = normalizeTsMs(coin.last_seen_live_at);
  if (lastSeen > 0 && (now - lastSeen) > STALE_STREAM_MS) {
    return true;
  }
  const firstSeen = normalizeTsMs(coin.first_seen_live_at);
  const createdMs = normalizeTsMs(coin.created_timestamp);
  const vol1h = Number(coin.volume_1h_usd || 0);
  const vol24h = Number(coin.volume_24h_usd || 0);
  const hasAnyVol = vol1h > 0 || vol24h > 0;
  const streamAgeMs = firstSeen > 0 ? Math.max(0, now - firstSeen) : 0;
  const tokenAgeMs = createdMs > 0 ? Math.max(0, now - createdMs) : streamAgeMs;

  if (!hasAnyVol && Math.max(streamAgeMs, tokenAgeMs) > ZOMBIE_ZERO_VOL_AGE_MS) {
    return true;
  }
  if (streamAgeMs > ZOMBIE_LONG_LOW_VOL_MS && vol1h <= 0 && vol24h < 50) {
    return true;
  }
  return false;
}

/**
 * Returns true only for genuinely active live streams (not stale, not zombie $0-volume).
 * Set requireTradingVolume=true to count only streams with real recent trading activity.
 */
export function isActiveLiveStream(coin, now = Date.now(), { requireTradingVolume = false } = {}) {
  if (!coin || coin.is_currently_live !== 1) return false;
  if (isZombieLiveStream(coin, now)) return false;
  if (requireTradingVolume) {
    const vol1h = Number(coin.volume_1h_usd || 0);
    const vol24h = Number(coin.volume_24h_usd || 0);
    return vol1h >= 100 || vol24h >= 500;
  }
  return true;
}

/**
 * Enforces exact token-age lifetime identities and cumulative window monotonicity:
 * 1h <= 6h <= 12h <= 24h <= 2d <= 5d <= 7d.
 * Never invents artificial multiplier estimates when history hasn't been fetched yet.
 */
export function computeNormalizedVolumes({
  createdTimestamp,
  now = Date.now(),
  vol1h = 0,
  vol6h = 0,
  vol12h = 0,
  vol24h = 0,
  vol2d = 0,
  vol5d = 0,
  vol7d = 0,
  delta6_12 = null,
  delta24_48 = null,
  delta24_120 = null,
  delta24_168 = null,
  preserveExplicit6h = false
}) {
  const tsMs = normalizeTsMs(createdTimestamp);
  const ageMs = tsMs > 0 ? Math.max(0, now - tsMs) : Infinity;

  const H1 = 3600 * 1000;
  const H6 = 6 * H1;
  const H12 = 12 * H1;
  const H24 = 24 * H1;
  const D2 = 48 * H1;
  const D5 = 120 * H1;

  let v1h = Math.max(0, Number(vol1h) || 0);
  let v24h = Math.max(v1h, Number(vol24h) || 0);
  let v6h = Math.max(0, Number(vol6h) || 0);
  let v12h = Math.max(0, Number(vol12h) || 0);
  let v2d = Math.max(0, Number(vol2d) || 0);
  let v5d = Math.max(0, Number(vol5d) || 0);
  let v7d = Math.max(0, Number(vol7d) || 0);

  if (ageMs <= H1) {
    v1h = v24h;
    v6h = preserveExplicit6h && v6h > 0 ? Math.min(v24h, Math.max(v1h, v6h)) : v24h;
    v12h = v24h;
    v2d = v24h;
    v5d = v24h;
    v7d = v24h;
  } else if (ageMs <= H6) {
    v24h = Math.max(v24h, v1h, v6h);
    v6h = preserveExplicit6h && v6h > 0 ? Math.min(v24h, Math.max(v1h, v6h)) : v24h;
    v12h = v24h;
    v2d = v24h;
    v5d = v24h;
    v7d = v24h;
  } else if (ageMs <= H12) {
    v24h = Math.max(v24h, v1h, v6h);
    v6h = Math.min(v24h, Math.max(v1h, v6h));
    v12h = v24h;
    v2d = v24h;
    v5d = v24h;
    v7d = v24h;
  } else if (ageMs <= H24) {
    v24h = Math.max(v24h, v1h, v6h, v12h);
    v6h = Math.min(v24h, Math.max(v1h, v6h));
    if (delta6_12 !== null && delta6_12 !== undefined) {
      v12h = Math.min(v24h, Math.max(v6h, v6h + Math.max(0, Number(delta6_12) || 0)));
    } else {
      v12h = Math.min(v24h, Math.max(v6h, v12h));
    }
    v2d = v24h;
    v5d = v24h;
    v7d = v24h;
  } else {
    v6h = Math.min(v24h, Math.max(v1h, v6h));
    if (delta6_12 !== null && delta6_12 !== undefined) {
      v12h = Math.min(v24h, Math.max(v6h, v6h + Math.max(0, Number(delta6_12) || 0)));
    } else {
      v12h = Math.min(v24h, Math.max(v6h, v12h));
    }

    if (delta24_48 !== null && delta24_48 !== undefined) {
      v2d = v24h + Math.max(0, Number(delta24_48) || 0);
    } else {
      v2d = Math.max(v24h, v2d);
    }

    if (ageMs <= D2) {
      v5d = v2d;
      v7d = v2d;
    } else {
      if (delta24_120 !== null && delta24_120 !== undefined) {
        v5d = Math.max(v2d, v24h + Math.max(0, Number(delta24_120) || 0));
      } else {
        v5d = Math.max(v2d, v5d);
      }

      if (ageMs <= D5) {
        v7d = v5d;
      } else if (delta24_168 !== null && delta24_168 !== undefined) {
        v7d = Math.max(v5d, v24h + Math.max(0, Number(delta24_168) || 0));
      } else {
        v7d = Math.max(v5d, v7d);
      }
    }
  }
return { v1h, v6h, v12h, v24h, v2d, v5d, v7d };
}

export function calcHourlyCandleOverlapSums(ohlcvList, nowSec = Math.floor(Date.now() / 1000)) {
  const windows = {
    h1: 3600,
    h6: 6 * 3600,
    h12: 12 * 3600,
    h24: 24 * 3600,
    h48: 48 * 3600,
    h120: 120 * 3600,
    h168: 168 * 3600
  };
  const sums = { h1: 0, h6: 0, h12: 0, h24: 0, h48: 0, h120: 0, h168: 0 };
  if (!Array.isArray(ohlcvList) || ohlcvList.length === 0) return sums;

  for (const candle of ohlcvList) {
    if (!Array.isArray(candle) || candle.length < 6) continue;
    const cStart = Number(candle[0] || 0);
    const vol = Number(candle[5] || 0);
    if (!cStart || !Number.isFinite(vol) || vol <= 0) continue;
    const cEnd = cStart + 3600;
    if (cEnd <= nowSec - windows.h168 || cStart >= nowSec) continue;

    for (const [key, sec] of Object.entries(windows)) {
      const winStart = nowSec - sec;
      const overlap = Math.max(0, Math.min(cEnd, nowSec) - Math.max(cStart, winStart));
      if (overlap > 0) {
        sums[key] += vol * (overlap / 3600);
      }
    }
  }
  return sums;
}

const SNAPSHOT_BUCKET_MS = 30 * 60 * 1000;
const lastSnapshotBucketByMint = new Map();
let lastPruneSnapshotsAt = 0;

// Prepared statements
const selectExistingStmt = db.prepare(`
  SELECT mint, is_currently_live, peak_participants, initial_mcap_usd, market_cap_usd, ath_market_cap, first_seen_live_at,
         stream_count, created_timestamp, volume_24h_usd, volume_1h_usd, volume_6h_usd,
         volume_12h_usd, volume_2d_usd, volume_5d_usd, volume_7d_usd, dex_updated_at,
         history_updated_at, pair_address, vol_delta_6_12, vol_delta_24_48,
         vol_delta_24_120, vol_delta_24_168
  FROM coins WHERE mint = ?
`);

const insertNewCoinStmt = db.prepare(`
  INSERT INTO coins (
    mint, name, symbol, description, image_uri, creator, created_timestamp,
    is_currently_live, livestream_title, num_participants, peak_participants,
    thumbnail, playlist_url, market_cap_usd, volume_24h_usd, volume_1h_usd,
    volume_6h_usd, volume_12h_usd, volume_2d_usd, volume_5d_usd, volume_7d_usd,
    price_usd, ath_market_cap, first_seen_live_at, last_seen_live_at,
    initial_mcap_usd, stream_count, social_twitter, social_telegram,
    social_website, is_migrated, pair_address, updated_at
  ) VALUES (
    ?, ?, ?, ?, ?, ?, ?,
    1, ?, ?, ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?, ?,
    ?, 1, ?, ?,
    ?, ?, ?, ?
  )
`);

const updateExistingLiveCoinStmt = db.prepare(`
  UPDATE coins SET
    name = COALESCE(?, name),
    symbol = COALESCE(?, symbol),
    description = COALESCE(?, description),
    image_uri = COALESCE(?, image_uri),
    is_currently_live = 1,
    livestream_title = ?,
    num_participants = ?,
    peak_participants = MAX(peak_participants, ?),
    thumbnail = COALESCE(?, thumbnail),
    playlist_url = COALESCE(?, playlist_url),
    market_cap_usd = ?,
    volume_24h_usd = ?,
    volume_1h_usd = ?,
    volume_6h_usd = ?,
    volume_12h_usd = ?,
    volume_2d_usd = ?,
    volume_5d_usd = ?,
    volume_7d_usd = ?,
    peak_observed_volume = MAX(COALESCE(peak_observed_volume, 0), ?),
    price_usd = ?,
    ath_market_cap = MAX(ath_market_cap, ?),
    is_migrated = MAX(COALESCE(is_migrated, 0), ?),
    pair_address = COALESCE(?, pair_address),
    first_seen_live_at = CASE WHEN is_currently_live = 0 OR first_seen_live_at IS NULL OR first_seen_live_at <= 0 THEN ? ELSE first_seen_live_at END,
    last_seen_live_at = ?,
    stream_ended_at = NULL,
    stream_count = ?,
    social_twitter = COALESCE(?, social_twitter),
    social_telegram = COALESCE(?, social_telegram),
    social_website = COALESCE(?, social_website),
    updated_at = ?
  WHERE mint = ?
`);

const markStreamEndedStmt = db.prepare(`
  UPDATE coins SET
    is_currently_live = 0,
    stream_ended_at = ?,
    end_mcap_usd = market_cap_usd,
    total_stream_duration_sec = CASE WHEN first_seen_live_at > 0 THEN MAX(0, ROUND((? - first_seen_live_at) / 1000)) ELSE 0 END,
    num_participants = 0,
    updated_at = ?
  WHERE mint = ? AND is_currently_live = 1
`);

const selectCurrentlyLiveMintsStmt = db.prepare('SELECT mint FROM coins WHERE is_currently_live = 1');

const updateDexDataStmt = db.prepare(`
  UPDATE coins SET
    market_cap_usd = COALESCE(?, market_cap_usd),
    volume_24h_usd = COALESCE(?, volume_24h_usd),
    volume_1h_usd = COALESCE(?, volume_1h_usd),
    volume_6h_usd = COALESCE(?, volume_6h_usd),
    volume_12h_usd = COALESCE(?, volume_12h_usd),
    volume_2d_usd = COALESCE(?, volume_2d_usd),
    volume_5d_usd = COALESCE(?, volume_5d_usd),
    volume_7d_usd = COALESCE(?, volume_7d_usd),
    peak_observed_volume = MAX(COALESCE(peak_observed_volume, 0), COALESCE(?, 0), COALESCE(?, 0)),
    volume_5m_usd = COALESCE(?, volume_5m_usd),
    price_usd = COALESCE(?, price_usd),
    price_change_24h = COALESCE(?, price_change_24h),
    ath_market_cap = MAX(ath_market_cap, COALESCE(?, 0)),
    is_migrated = MAX(COALESCE(is_migrated, 0), ?),
    pair_address = COALESCE(?, pair_address),
    dex_updated_at = ?,
    updated_at = ?
  WHERE mint = ?
`);

const insertSnapshotStmt = db.prepare(`
  INSERT OR REPLACE INTO volume_snapshots (mint, timestamp, volume_24h)
  VALUES (?, ?, ?)
`);

const selectSnapshotsForMintStmt = db.prepare(`
  SELECT timestamp, volume_24h FROM volume_snapshots
  WHERE mint = ? AND timestamp >= ? AND timestamp <= ?
  ORDER BY timestamp ASC
`);

function recordVolumeSnapshot(mint, vol24h, now) {
  if (!mint || !Number.isFinite(vol24h) || vol24h <= 0) return;
  const bucket = Math.floor(now / SNAPSHOT_BUCKET_MS) * SNAPSHOT_BUCKET_MS;
  if (lastSnapshotBucketByMint.get(mint) === bucket) return;
  try {
    insertSnapshotStmt.run(mint, bucket, vol24h);
    lastSnapshotBucketByMint.set(mint, bucket);
    if (now - lastPruneSnapshotsAt > 3600 * 1000) {
      lastPruneSnapshotsAt = now;
      db.prepare('DELETE FROM volume_snapshots WHERE timestamp < ?').run(now - 8 * 24 * 3600 * 1000);
    }
  } catch {}
}

export function getSnapshotDeltas(mint, now = Date.now()) {
  const minTs = now - 7 * 24 * 3600 * 1000;
  const maxTs = now - 20 * 3600 * 1000;
  const snaps = selectSnapshotsForMintStmt.all(mint, minTs, maxTs);
  if (!snaps.length) return { snap24_48: null, snap24_120: null, snap24_168: null };

  const tolerance = 4 * 3600 * 1000;
  const closest = (targetTs) => {
    let best = null;
    let bestDiff = Infinity;
    for (const s of snaps) {
      const diff = Math.abs(s.timestamp - targetTs);
      if (diff <= tolerance && diff < bestDiff) {
        bestDiff = diff;
        best = Number(s.volume_24h || 0);
      }
    }
    return best;
  };

  const s1 = closest(now - 24 * 3600 * 1000);
  const s2 = closest(now - 48 * 3600 * 1000);
  const s3 = closest(now - 72 * 3600 * 1000);
  const s4 = closest(now - 96 * 3600 * 1000);
  const s5 = closest(now - 120 * 3600 * 1000);
  const s6 = closest(now - 144 * 3600 * 1000);

  const hasAny = s1 !== null || s2 !== null || s3 !== null || s4 !== null || s5 !== null || s6 !== null;
  if (!hasAny) return { snap24_48: null, snap24_120: null, snap24_168: null };

  const snap24_48 = s1 !== null ? s1 : null;
  const sum120 = (s1 || 0) + (s2 || 0) + (s3 || 0) + (s4 || 0);
  const snap24_120 = (s1 !== null || s2 !== null || s3 !== null || s4 !== null) ? sum120 : null;
  const sum168 = sum120 + (s5 || 0) + (s6 || 0);
  const snap24_168 = hasAny ? sum168 : null;
return { snap24_48, snap24_120, snap24_168 };
}

export function processLiveCoinsBatch(liveCoins) {
  const now = Date.now();
  const currentLiveMintsInDb = new Set(selectCurrentlyLiveMintsStmt.all().map(r => r.mint));
  const incomingMints = new Set();

  for (const item of liveCoins) {
    if (!item || !item.mint) continue;
    const mint = item.mint;
    incomingMints.add(mint);

    const mcapUsd = Number(item.usd_market_cap || item.market_cap_usd || 0);
    const hasPumpVol24 = item.volume_24h_usd !== undefined && item.volume_24h_usd !== null && Number.isFinite(Number(item.volume_24h_usd));
    const hasPumpVol1 = item.volume_1h_usd !== undefined && item.volume_1h_usd !== null && Number.isFinite(Number(item.volume_1h_usd));
    const rawPump24h = hasPumpVol24 ? Math.max(0, Number(item.volume_24h_usd)) : null;
    const rawPump1h = hasPumpVol1 ? Math.max(0, Number(item.volume_1h_usd)) : null;
    const priceUsd = Number(item.price_usd || 0);
    const athMcap = Number(item.ath_market_cap || mcapUsd);
    const viewers = Number(item.num_participants || 0);
    const createdTs = Number(item.created_timestamp || now);
    const poolAddr = item.pump_swap_pool || null;
    const peakMcapCheck = Math.max(mcapUsd, athMcap);
    const gradMcap = getDynamicGradMcapUsd();
    const isMigrated = (((item.complete || item.raydium_pool || item.pump_swap_pool) && peakMcapCheck >= Math.round(gradMcap * 0.85)) || mcapUsd >= gradMcap || athMcap >= gradMcap) ? 1 : 0;

    let imageUri = item.image_uri || `https://images.pump.fun/coin-image/${mint}`;
    if (imageUri.includes('ipfs.io/ipfs/')) {
      imageUri = imageUri.replace('https://ipfs.io/ipfs/', 'https://pump.mypinata.cloud/ipfs/')
                         .replace('http://ipfs.io/ipfs/', 'https://pump.mypinata.cloud/ipfs/');
    } else if (imageUri.startsWith('ipfs://')) {
      imageUri = `https://pump.mypinata.cloud/ipfs/${imageUri.replace('ipfs://', '')}`;
    }

    const existing = selectExistingStmt.get(mint);

    if (!existing) {
      const init24h = rawPump24h ?? 0;
      const init1h = rawPump1h ?? 0;
      const vols = computeNormalizedVolumes({
        createdTimestamp: createdTs,
        now,
        vol1h: init1h,
        vol24h: init24h
      });

      insertNewCoinStmt.run(
        mint,
        item.name || 'Unknown',
        item.symbol || '???',
        item.description || '',
        imageUri,
        item.creator || '',
        createdTs,
        item.livestream_title || '',
        viewers,
        viewers,
        item.thumbnail || '',
        item.playlist_url || item.playlist_url_high || null,
        mcapUsd,
        vols.v24h,
        vols.v1h,
        vols.v6h,
        vols.v12h,
        vols.v2d,
        vols.v5d,
        vols.v7d,
        priceUsd,
        athMcap,
        now,
        now,
        mcapUsd,
        item.twitter || null,
        item.telegram || null,
        item.website || null,
        isMigrated,
        poolAddr,
        now
      );
      recordVolumeSnapshot(mint, vols.v24h, now);
    } else {
      const newStreamCount = existing.is_currently_live === 0 ? (existing.stream_count + 1) : existing.stream_count;
      const effCreatedTs = existing.created_timestamp || createdTs;
      const ageMs = Math.max(0, now - normalizeTsMs(effCreatedTs));
      const existing24 = Number(existing.volume_24h_usd || 0);
      const existing1h = Number(existing.volume_1h_usd || 0);

      // Guard against Pump.fun intermittent glitches where volume_24h_usd is omitted or falls back to volume_1h_usd on coins > 1h old
      let effective24h = existing24;
      if (rawPump24h !== null) {
        const isGlitchedEquals1h = ageMs > 3600 * 1000 && rawPump1h !== null && rawPump24h === rawPump1h && existing24 > rawPump24h;
        if (ageMs <= 24 * 3600 * 1000) {
          effective24h = Math.max(existing24, rawPump24h);
        } else if (!isGlitchedEquals1h) {
          effective24h = rawPump24h;
        }
      }

      const effective1h = rawPump1h !== null
        ? (ageMs <= 3600 * 1000 ? Math.max(existing1h, rawPump1h) : rawPump1h)
        : existing1h;

      const vols = computeNormalizedVolumes({
        createdTimestamp: effCreatedTs,
        now,
        vol1h: effective1h,
        vol6h: existing.volume_6h_usd || 0,
        vol12h: existing.volume_12h_usd || 0,
        vol24h: effective24h,
        vol2d: existing.volume_2d_usd || 0,
        vol5d: existing.volume_5d_usd || 0,
        vol7d: existing.volume_7d_usd || 0,
        delta6_12: existing.vol_delta_6_12,
        delta24_48: existing.vol_delta_24_48,
        delta24_120: existing.vol_delta_24_120,
        delta24_168: existing.vol_delta_24_168
      });

      updateExistingLiveCoinStmt.run(
        item.name || null,
        item.symbol || null,
        item.description || null,
        imageUri || null,
        item.livestream_title || '',
        viewers,
        viewers,
        item.thumbnail || null,
        item.playlist_url || item.playlist_url_high || null,
        mcapUsd,
        vols.v24h,
        vols.v1h,
        vols.v6h,
        vols.v12h,
        vols.v2d,
        vols.v5d,
        vols.v7d,
        vols.v7d,
        priceUsd,
        athMcap,
        isMigrated,
        poolAddr,
        now,
        now,
        newStreamCount,
        item.twitter || null,
        item.telegram || null,
        item.website || null,
        now,
        mint
      );
      recordVolumeSnapshot(mint, vols.v24h, now);
    }
  }

  // Detect coins that were live before but are no longer in incoming live list
  let endedCount = 0;
  for (const mint of currentLiveMintsInDb) {
    if (!incomingMints.has(mint)) {
      markStreamEndedStmt.run(now, now, now, mint);
      endedCount++;
    }
  }

  // Flip any stale or zombie $0-volume live streams to ended
  endedCount += cleanupZombieLiveStreams(now);
return {
    processed: liveCoins.length,
    newLiveCount: incomingMints.size,
    endedCount
  };
}

export function cleanupZombieLiveStreams(now = Date.now()) {
  const liveRows = db.prepare(`
    SELECT mint, is_currently_live, first_seen_live_at, last_seen_live_at,
           created_timestamp, volume_1h_usd, volume_24h_usd, market_cap_usd
    FROM coins WHERE is_currently_live = 1
  `).all();
  let flipped = 0;
  for (const row of liveRows) {
    if (isZombieLiveStream(row, now)) {
      const endTs = normalizeTsMs(row.last_seen_live_at) || now;
      const firstTs = normalizeTsMs(row.first_seen_live_at) || endTs;
      const durSec = Math.max(0, Math.round((endTs - firstTs) / 1000));
      db.prepare(`
        UPDATE coins SET
          is_currently_live = 0,
          stream_ended_at = ?,
          end_mcap_usd = market_cap_usd,
          total_stream_duration_sec = ?,
          num_participants = 0,
          updated_at = ?
        WHERE mint = ? AND is_currently_live = 1
      `).run(endTs, Math.min(durSec, 24 * 3600), now, row.mint);
      flipped++;
    }
  }
  return flipped;
}

export function updateDexDataForCoins(pairs) {
  const now = Date.now();
  let updated = 0;

  // Group pairs by base token mint so multiple DEX pools never clobber higher-liquidity primary pools
  const pairsByMint = new Map();
  for (const pair of pairs) {
    const mint = pair.baseToken?.address;
    if (!mint) continue;
    if (!pairsByMint.has(mint)) pairsByMint.set(mint, []);
    pairsByMint.get(mint).push(pair);
  }

  for (const [mint, mintPairs] of pairsByMint.entries()) {
    mintPairs.sort((a, b) => {
      const liqDiff = (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0);
      if (liqDiff !== 0) return liqDiff;
      return (b.volume?.h24 || 0) - (a.volume?.h24 || 0);
    });

    const primary = mintPairs[0];
    const existing = selectExistingStmt.get(mint);
    if (!existing) continue;

    const rawDexMcap = primary.marketCap || primary.fdv || null;
    const primaryDexId = (primary.dexId || '').toLowerCase();
    const isGlitchedLowDexMcap = rawDexMcap !== null && rawDexMcap < 500 && (
      (primaryDexId === 'pumpfun' && ((existing.market_cap_usd || 0) >= 500 || !primary.liquidity?.usd)) ||
      ((primary.liquidity?.usd || 0) < 25 && (existing.ath_market_cap || 0) >= 1000)
    );
    const mcap = isGlitchedLowDexMcap ? null : rawDexMcap;
    const peakMcapEst = Math.max(mcap || 0, existing.ath_market_cap || 0, existing.market_cap_usd || 0);
    const hasGraduatedDex = mintPairs.some(p => {
      const d = (p.dexId || '').toLowerCase();
      return d === 'pumpswap' || d === 'raydium' || d === 'pumpfun-amm';
    });
    const gradMcap = getDynamicGradMcapUsd();
    const isMigrated = ((hasGraduatedDex && peakMcapEst >= Math.round(gradMcap * 0.85)) || (mcap !== null && mcap >= gradMcap)) ? 1 : 0;
    const price = primary.priceUsd ? parseFloat(primary.priceUsd) : null;
    const priceChange24h = primary.priceChange?.h24 ?? null;
    const pairAddr = primary.pairAddress || null;

    let hasDexVolume = false;
    let hasExplicitDex6h = false;
    let sum24h = 0;
    let sum1h = 0;
    let sum6h = 0;
    let sum5m = 0;
    const seenPairs = new Set();

    for (const p of mintPairs) {
      const key = p.pairAddress || `${p.dexId}-${p.quoteToken?.address}`;
      if (seenPairs.has(key)) continue;
      seenPairs.add(key);
      if (p.volume && p.volume.h24 !== undefined && p.volume.h24 !== null) {
        hasDexVolume = true;
        sum24h += Number(p.volume.h24) || 0;
        sum1h += Number(p.volume.h1 ?? 0) || 0;
        if (p.volume.h6 !== undefined && p.volume.h6 !== null) {
          hasExplicitDex6h = true;
        }
        sum6h += Number(p.volume.h6 ?? 0) || 0;
        sum5m += Number(p.volume.m5 ?? 0) || 0;
      }
    }

    const ageMs = Math.max(0, now - normalizeTsMs(existing.created_timestamp));

    let nextVol24 = existing.volume_24h_usd || 0;
    let nextVol1 = existing.volume_1h_usd || 0;
    let nextVol6 = existing.volume_6h_usd || 0;
    let nextVol5m = null;

    if (hasDexVolume) {
      // For young tokens <= 24h old, preserve strictly higher recent Pump.fun volume if DexScreener lags slightly
      nextVol24 = ageMs <= 24 * 3600 * 1000 ? Math.max(sum24h, existing.volume_24h_usd || 0) : sum24h;
      nextVol1 = ageMs <= 3600 * 1000 ? Math.max(sum1h, existing.volume_1h_usd || 0) : sum1h;
      nextVol6 = (ageMs <= 6 * 3600 * 1000 && nextVol24 > sum24h) ? Math.max(sum6h, nextVol24) : sum6h;
      nextVol5m = sum5m;
    }

    const snaps = ageMs > 24 * 3600 * 1000 ? getSnapshotDeltas(mint, now) : { snap24_48: null, snap24_120: null, snap24_168: null };
    const effDelta24_48 = existing.vol_delta_24_48 !== null && existing.vol_delta_24_48 !== undefined
      ? Math.max(existing.vol_delta_24_48, snaps.snap24_48 || 0)
      : snaps.snap24_48;
    const effDelta24_120 = existing.vol_delta_24_120 !== null && existing.vol_delta_24_120 !== undefined
      ? Math.max(existing.vol_delta_24_120, snaps.snap24_120 || 0)
      : snaps.snap24_120;
    const effDelta24_168 = existing.vol_delta_24_168 !== null && existing.vol_delta_24_168 !== undefined
      ? Math.max(existing.vol_delta_24_168, snaps.snap24_168 || 0)
      : snaps.snap24_168;

    const vols = computeNormalizedVolumes({
      createdTimestamp: existing.created_timestamp,
      now,
      vol1h: nextVol1,
      vol6h: nextVol6,
      vol12h: existing.volume_12h_usd || 0,
      vol24h: nextVol24,
      vol2d: existing.volume_2d_usd || 0,
      vol5d: existing.volume_5d_usd || 0,
      vol7d: existing.volume_7d_usd || 0,
      delta6_12: existing.vol_delta_6_12,
      delta24_48: effDelta24_48,
      delta24_120: effDelta24_120,
      delta24_168: effDelta24_168,
      preserveExplicit6h: hasExplicitDex6h && nextVol24 <= sum24h
    });

    if (hasDexVolume) {
      recordVolumeSnapshot(mint, vols.v24h, now);
    }

    updateDexDataStmt.run(
      mcap,
      hasDexVolume ? vols.v24h : null,
      hasDexVolume ? vols.v1h : null,
      vols.v6h,
      vols.v12h,
      vols.v2d,
      vols.v5d,
      vols.v7d,
      vols.v7d,
      vols.v24h,
      nextVol5m,
      price,
      priceChange24h,
      mcap,
      isMigrated,
      pairAddr,
      now,
      now,
      mint
    );
    updated++;
  }
  return updated;
}

export function getMintsForDexUpdate(limit = 60) {
  const stmt = db.prepare(`
    SELECT mint FROM coins
    ORDER BY
      CASE
        WHEN is_currently_live = 1 AND COALESCE(dex_updated_at, 0) = 0 THEN 0
        WHEN COALESCE(dex_updated_at, 0) = 0 THEN 1
        WHEN is_currently_live = 1 THEN 2
        ELSE 3
      END ASC,
      CASE WHEN COALESCE(dex_updated_at, 0) = 0 THEN -COALESCE(created_timestamp, 0) ELSE COALESCE(dex_updated_at, 0) END ASC
    LIMIT ?
  `);
  return stmt.all(limit).map(r => r.mint);
}

export function getCoinForHistoryUpdate(now = Date.now()) {
  const cutoff12h = now - 12 * 3600 * 1000;
  const staleActive = now - 2 * 3600 * 1000;
  const staleQuiet = now - 12 * 3600 * 1000;
  const cutoff8d = now - 8 * 24 * 3600 * 1000;

  return db.prepare(`
    SELECT mint, pair_address, created_timestamp, volume_24h_usd, is_currently_live, history_updated_at
    FROM coins
    WHERE (created_timestamp < ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 < ?))
      AND (
        COALESCE(history_updated_at, 0) = 0
        OR ((is_currently_live = 1 OR volume_24h_usd > 0 OR created_timestamp >= ?) AND COALESCE(history_updated_at, 0) < ?)
        OR COALESCE(history_updated_at, 0) < ?
      )
    ORDER BY
      CASE WHEN COALESCE(history_updated_at, 0) = 0 THEN 0 ELSE 1 END ASC,
      CASE WHEN pair_address IS NOT NULL AND pair_address != '' THEN 0 ELSE 1 END ASC,
      is_currently_live DESC,
      volume_24h_usd DESC,
      COALESCE(history_updated_at, 0) ASC
    LIMIT 1
  `).get(cutoff12h, cutoff12h, cutoff8d, staleActive, staleQuiet) || null;
}

export function setCoinPairAddress(mint, pairAddress) {
  if (!mint) return;
  db.prepare('UPDATE coins SET pair_address = ? WHERE mint = ?').run(pairAddress || null, mint);
}

export function markHistoryAttempted(mint, now = Date.now()) {
  if (!mint) return;
  db.prepare('UPDATE coins SET history_updated_at = ? WHERE mint = ?').run(now, mint);
}

export function updateCoinCandleHistory(mint, ohlcvList, pairAddress = null, now = Date.now()) {
  const existing = selectExistingStmt.get(mint);
  if (!existing) return null;

  const nowSec = Math.floor(now / 1000);
  const gt = calcHourlyCandleOverlapSums(ohlcvList, nowSec);

  const delta6_12 = Math.max(0, gt.h12 - gt.h6);
  const snaps = getSnapshotDeltas(mint, now);
  const delta24_48 = Math.max(0, gt.h48 - gt.h24, snaps.snap24_48 || 0);
  const delta24_120 = Math.max(delta24_48, Math.max(0, gt.h120 - gt.h24), snaps.snap24_120 || 0);
  const delta24_168 = Math.max(delta24_120, Math.max(0, gt.h168 - gt.h24), snaps.snap24_168 || 0);

  const effVol1h = Number(existing.volume_1h_usd || 0) > 0 ? existing.volume_1h_usd : gt.h1;
  const effVol6h = Number(existing.volume_6h_usd || 0) > 0 ? existing.volume_6h_usd : gt.h6;
  const effVol24h = Number(existing.volume_24h_usd || 0) > 0 ? existing.volume_24h_usd : gt.h24;

  const vols = computeNormalizedVolumes({
    createdTimestamp: existing.created_timestamp,
    now,
    vol1h: effVol1h,
    vol6h: effVol6h,
    vol12h: gt.h12,
    vol24h: effVol24h,
    delta6_12,
    delta24_48,
    delta24_120,
    delta24_168
  });

  db.prepare(`
    UPDATE coins SET
      volume_1h_usd = ?,
      volume_6h_usd = ?,
      volume_12h_usd = ?,
      volume_24h_usd = ?,
      volume_2d_usd = ?,
      volume_5d_usd = ?,
      volume_7d_usd = ?,
      peak_observed_volume = MAX(COALESCE(peak_observed_volume, 0), ?),
      vol_delta_6_12 = ?,
      vol_delta_24_48 = ?,
      vol_delta_24_120 = ?,
      vol_delta_24_168 = ?,
      pair_address = COALESCE(?, pair_address),
      history_updated_at = ?
    WHERE mint = ?
  `).run(
    vols.v1h, vols.v6h, vols.v12h, vols.v24h, vols.v2d, vols.v5d, vols.v7d, vols.v7d,
    delta6_12, delta24_48, delta24_120, delta24_168,
    pairAddress, now, mint
  );

  return vols;
}

export function normalizeExistingDatabaseVolumes(forceResetUnverified = !hadHistoryCols) {
  const now = Date.now();
  const rows = db.prepare(`
    SELECT mint, created_timestamp, volume_1h_usd, volume_6h_usd, volume_12h_usd,
           volume_24h_usd, volume_2d_usd, volume_5d_usd, volume_7d_usd,
           history_updated_at, vol_delta_6_12, vol_delta_24_48, vol_delta_24_120, vol_delta_24_168
    FROM coins
  `).all();

  const updateStmt = db.prepare(`
    UPDATE coins SET
      volume_1h_usd = ?,
      volume_6h_usd = ?,
      volume_12h_usd = ?,
      volume_24h_usd = ?,
      volume_2d_usd = ?,
      volume_5d_usd = ?,
      volume_7d_usd = ?,
      dex_updated_at = CASE WHEN ? THEN 0 ELSE COALESCE(dex_updated_at, 0) END,
      history_updated_at = CASE WHEN ? THEN 0 ELSE COALESCE(history_updated_at, 0) END
    WHERE mint = ?
  `);

  db.exec('BEGIN');
  try {
    for (const r of rows) {
      const tsMs = normalizeTsMs(r.created_timestamp);
      const ageMs = tsMs > 0 ? Math.max(0, now - tsMs) : Infinity;
      const isYoung = ageMs <= 24 * 3600 * 1000;
      const isUnverifiedOld = forceResetUnverified && ageMs > 24 * 3600 * 1000 && !r.history_updated_at;

      if (!isYoung && !isUnverifiedOld) continue;

      let d24_48 = r.vol_delta_24_48;
      let d24_120 = r.vol_delta_24_120;
      let d24_168 = r.vol_delta_24_168;

      if (isUnverifiedOld) {
        const snaps = getSnapshotDeltas(r.mint, now);
        d24_48 = snaps.snap24_48 ?? 0;
        d24_120 = snaps.snap24_120 ?? d24_48;
        d24_168 = snaps.snap24_168 ?? d24_120;
      }

      const vols = computeNormalizedVolumes({
        createdTimestamp: r.created_timestamp,
        now,
        vol1h: r.volume_1h_usd || 0,
        vol6h: isYoung ? (r.volume_6h_usd || 0) : (r.volume_6h_usd || 0),
        vol12h: isUnverifiedOld ? (r.volume_6h_usd || r.volume_1h_usd || 0) : (r.volume_12h_usd || 0),
        vol24h: r.volume_24h_usd || 0,
        vol2d: isUnverifiedOld ? 0 : (r.volume_2d_usd || 0),
        vol5d: isUnverifiedOld ? 0 : (r.volume_5d_usd || 0),
        vol7d: isUnverifiedOld ? 0 : (r.volume_7d_usd || 0),
        delta6_12: r.vol_delta_6_12,
        delta24_48: d24_48,
        delta24_120: d24_120,
        delta24_168: d24_168
      });

      const resetFlags = isUnverifiedOld ? 1 : 0;
      updateStmt.run(vols.v1h, vols.v6h, vols.v12h, vols.v24h, vols.v2d, vols.v5d, vols.v7d, resetFlags, resetFlags, r.mint);
    }
    db.exec('COMMIT');
  } catch (err) {
    try { db.exec('ROLLBACK'); } catch {}
    console.error('[DB] Startup volume normalization error:', err.message);
  }
}

normalizeExistingDatabaseVolumes(!hadHistoryCols);
cleanupZombieLiveStreams();

export function queryCoins({
  status = 'all',
  sort = 'newest',
  timeframe = '24h',
  search = '',
  min_mcap = null,
  min_vol = null,
  migrated = 'all',
  hide_repeat_devs = false,
  devCohort = 'all',
  dev_cohort = null,
  limit = null,
  offset = 0
} = {}) {
  let whereClauses = [];
  const params = [];

  if (status === 'live') {
    whereClauses.push('c.is_currently_live = 1');
  } else if (status === 'ended') {
    whereClauses.push('COALESCE(c.is_currently_live, 0) = 0');
  }

  const gradMcap = getDynamicGradMcapUsd();
  const minGradGuard = Math.round(gradMcap * 0.85);
  if (migrated === 'migrated' || migrated === '1') {
    whereClauses.push(`((c.is_migrated = 1 AND MAX(COALESCE(c.ath_market_cap, 0), COALESCE(c.market_cap_usd, 0)) >= ${minGradGuard}) OR c.market_cap_usd >= ${gradMcap} OR c.ath_market_cap >= ${gradMcap})`);
  } else if (migrated === 'bonding' || migrated === '0') {
    whereClauses.push(`((c.is_migrated = 0 OR MAX(COALESCE(c.ath_market_cap, 0), COALESCE(c.market_cap_usd, 0)) < ${minGradGuard}) AND c.market_cap_usd < ${gradMcap} AND c.ath_market_cap < ${gradMcap})`);
  }

  if (search && search.trim()) {
    whereClauses.push('(c.name LIKE ? OR c.symbol LIKE ? OR c.mint LIKE ? OR c.creator LIKE ?)');
    const term = `%${search.trim()}%`;
    params.push(term, term, term, term);
  }

  if (min_mcap !== null && !isNaN(min_mcap) && Number(min_mcap) > 0) {
    whereClauses.push('c.market_cap_usd >= ?');
    params.push(Number(min_mcap));
  }

  if (min_vol === 'nonzero') {
    const volCol = (timeframe === '1h') ? 'c.volume_1h_usd' :
                   (timeframe === '6h') ? 'c.volume_6h_usd' :
                   (timeframe === '12h') ? 'c.volume_12h_usd' :
                   (timeframe === '2d') ? 'c.volume_2d_usd' :
                   (timeframe === '5d') ? 'c.volume_5d_usd' :
                   (timeframe === '7d' || timeframe === '1w') ? 'c.volume_7d_usd' : 'c.volume_24h_usd';
    whereClauses.push(`${volCol} > 0`);
  } else if (min_vol !== null && !isNaN(min_vol) && Number(min_vol) > 0) {
    const volCol = (timeframe === '1h') ? 'c.volume_1h_usd' :
                   (timeframe === '6h') ? 'c.volume_6h_usd' :
                   (timeframe === '12h') ? 'c.volume_12h_usd' :
                   (timeframe === '2d') ? 'c.volume_2d_usd' :
                   (timeframe === '5d') ? 'c.volume_5d_usd' :
                   (timeframe === '7d' || timeframe === '1w') ? 'c.volume_7d_usd' : 'c.volume_24h_usd';
    whereClauses.push(`${volCol} >= ?`);
    params.push(Number(min_vol));
  }

  const hideRepeatDevs = hide_repeat_devs === true || hide_repeat_devs === '1' || hide_repeat_devs === 'true';
  if (hideRepeatDevs) {
    whereClauses.push('COALESCE(ds.dev_launch_count, 0) < 5');
  }

  const cohortRaw = String(devCohort || dev_cohort || 'all').trim().toLowerCase();
  if (cohortRaw === 'micro') {
    whereClauses.push('c.dev_initial_buy_sol IS NOT NULL AND c.dev_initial_buy_sol <= 0.5');
  } else if (cohortRaw === 'small') {
    whereClauses.push('c.dev_initial_buy_sol IS NOT NULL AND c.dev_initial_buy_sol <= 1.0');
  }

  const whereStr = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  // Handle sorting: supports new-to-old, old-to-new, mcap, viewers, and volume by timeframe
  let orderStr = 'created_timestamp DESC';

  switch (sort) {
    case 'newest':
    case 'created_desc':
      orderStr = 'created_timestamp DESC';
      break;
    case 'oldest':
    case 'created_asc':
      orderStr = 'created_timestamp ASC';
      break;
    case 'recent_live':
      orderStr = 'first_seen_live_at DESC';
      break;
    case 'oldest_live':
      orderStr = 'first_seen_live_at ASC';
      break;
    case 'ended':
      orderStr = 'stream_ended_at DESC';
      break;
    case 'mcap':
    case 'mcap_desc':
      orderStr = 'market_cap_usd DESC';
      break;
    case 'mcap_asc':
      orderStr = 'market_cap_usd ASC';
      break;
    case 'ath':
    case 'ath_desc':
      orderStr = 'MAX(COALESCE(ath_market_cap, 0), COALESCE(market_cap_usd, 0)) DESC';
      break;
    case 'ath_asc':
      orderStr = 'MAX(COALESCE(ath_market_cap, 0), COALESCE(market_cap_usd, 0)) ASC';
      break;
    case 'vol':
    case 'vol_desc':
      if (timeframe === '1h') orderStr = 'volume_1h_usd DESC';
      else if (timeframe === '6h') orderStr = 'volume_6h_usd DESC';
      else if (timeframe === '12h') orderStr = 'volume_12h_usd DESC';
      else if (timeframe === '2d') orderStr = 'volume_2d_usd DESC';
      else if (timeframe === '5d') orderStr = 'volume_5d_usd DESC';
      else if (timeframe === '7d' || timeframe === '1w') orderStr = 'volume_7d_usd DESC';
      else orderStr = 'volume_24h_usd DESC';
      break;
    case 'vol_asc':
      if (timeframe === '1h') orderStr = 'volume_1h_usd ASC';
      else if (timeframe === '6h') orderStr = 'volume_6h_usd ASC';
      else if (timeframe === '12h') orderStr = 'volume_12h_usd ASC';
      else if (timeframe === '2d') orderStr = 'volume_2d_usd ASC';
      else if (timeframe === '5d') orderStr = 'volume_5d_usd ASC';
      else if (timeframe === '7d' || timeframe === '1w') orderStr = 'volume_7d_usd ASC';
      else orderStr = 'volume_24h_usd ASC';
      break;
    case 'vol_1h': orderStr = 'volume_1h_usd DESC'; break;
    case 'vol_6h': orderStr = 'volume_6h_usd DESC'; break;
    case 'vol_12h': orderStr = 'volume_12h_usd DESC'; break;
    case 'vol_24h': orderStr = 'volume_24h_usd DESC'; break;
    case 'vol_2d': orderStr = 'volume_2d_usd DESC'; break;
    case 'vol_5d': orderStr = 'volume_5d_usd DESC'; break;
    case 'vol_7d': orderStr = 'volume_7d_usd DESC'; break;
    case 'viewers':
      orderStr = 'num_participants DESC';
      break;
    case 'duration':
    case 'duration_desc':
      orderStr = 'total_stream_duration_sec DESC';
      break;
    case 'duration_asc':
      orderStr = 'total_stream_duration_sec ASC';
      break;
    case 'gain':
      orderStr = '(c.market_cap_usd - c.initial_mcap_usd) DESC';
      break;
    case 'dev_launches':
    case 'dev_launches_desc':
      orderStr = 'devLaunchCount DESC, c.created_timestamp DESC';
      break;
    case 'dev_launches_asc':
      orderStr = 'devLaunchCount ASC, c.created_timestamp DESC';
      break;
    case 'dev_pnl':
    case 'dev_pnl_desc':
      orderStr = 'CASE WHEN c.dev_pnl_sol IS NULL THEN 1 ELSE 0 END ASC, c.dev_pnl_sol DESC, c.created_timestamp DESC';
      break;
    case 'dev_pnl_asc':
      orderStr = 'CASE WHEN c.dev_pnl_sol IS NULL THEN 1 ELSE 0 END ASC, c.dev_pnl_sol ASC, c.created_timestamp DESC';
      break;
    case 'dev_init_buy':
    case 'dev_init_buy_desc':
      orderStr = 'CASE WHEN c.dev_initial_buy_sol IS NULL THEN 1 ELSE 0 END ASC, c.dev_initial_buy_sol DESC, c.created_timestamp DESC';
      break;
    case 'dev_init_buy_asc':
      orderStr = 'CASE WHEN c.dev_initial_buy_sol IS NULL THEN 1 ELSE 0 END ASC, c.dev_initial_buy_sol ASC, c.created_timestamp DESC';
      break;
    default:
      orderStr = 'c.created_timestamp DESC';
  }

  const devStatsCte = `
    WITH dev_stats AS (
      SELECT
        creator,
        COUNT(*) AS dev_launch_count,
        SUM(CASE WHEN (is_migrated = 1 AND MAX(COALESCE(ath_market_cap, 0), COALESCE(market_cap_usd, 0)) >= ${minGradGuard}) OR market_cap_usd >= ${gradMcap} OR ath_market_cap >= ${gradMcap} THEN 1 ELSE 0 END) AS dev_grad_count,
        MAX(MAX(COALESCE(ath_market_cap, 0), COALESCE(market_cap_usd, 0))) AS dev_best_ath_mcap
      FROM coins
      WHERE creator IS NOT NULL AND TRIM(creator) != ''
      GROUP BY creator
    )
  `;

  const countQuery = hideRepeatDevs
    ? `${devStatsCte} SELECT COUNT(*) as total FROM coins c LEFT JOIN dev_stats ds ON c.creator = ds.creator ${whereStr}`
    : `SELECT COUNT(*) as total FROM coins c ${whereStr}`;
  const total = db.prepare(countQuery).get(...params)?.total || 0;

  const dataQuery = `
    ${devStatsCte}
    SELECT c.*,
      c.creator as dev_wallet,
      c.dev_initial_buy_sol as devInitialBuySol,
      c.dev_buy_tier as devBuyTier,
      c.dev_total_buy_sol as devTotalBuySol,
      c.dev_total_sell_sol as devTotalSellSol,
      c.dev_pnl_sol as devPnlSol,
      c.dev_trade_status as devTradeStatus,
      COALESCE(ds.dev_launch_count, CASE WHEN c.creator IS NOT NULL AND TRIM(c.creator) != '' THEN 1 ELSE 0 END) as devLaunchCount,
      COALESCE(ds.dev_grad_count, 0) as devGradCount,
      COALESCE(ds.dev_best_ath_mcap, 0) as devBestAthMcap,
      CASE
        WHEN c.initial_mcap_usd > 0 THEN ROUND(((c.market_cap_usd - c.initial_mcap_usd) / c.initial_mcap_usd) * 100, 2)
        ELSE 0
      END as gain_since_start_pct,
      CASE
        WHEN (c.is_migrated = 1 AND MAX(COALESCE(c.ath_market_cap, 0), COALESCE(c.market_cap_usd, 0)) >= ${minGradGuard}) OR c.market_cap_usd >= ${gradMcap} OR c.ath_market_cap >= ${gradMcap} THEN 1
        ELSE 0
      END as is_migrated,
      MAX(COALESCE(c.ath_market_cap, 0), COALESCE(c.market_cap_usd, 0)) as ath_market_cap
    FROM coins c
    LEFT JOIN dev_stats ds ON c.creator = ds.creator
    ${whereStr}
    ORDER BY ${orderStr}
    LIMIT ? OFFSET ?
  `;

  const effectiveLimit = (limit === null || limit === undefined || limit === -1 || limit === 'all' || limit === 'unlimited' || Number(limit) <= 0)
    ? -1
    : Number(limit);
  params.push(effectiveLimit, Math.max(offset, 0));
  const rows = db.prepare(dataQuery).all(...params);
return { total, rows };
}

export function getLive1hStats(now = Date.now()) {
  const cutoff1h = now - 3600 * 1000;
  const rows = db.prepare(`
    SELECT
      c.volume_1h_usd,
      c.volume_24h_usd,
      (
        SELECT s.volume_24h
        FROM volume_snapshots s
        WHERE s.mint = c.mint AND s.timestamp <= ?
        ORDER BY s.timestamp DESC
        LIMIT 1
      ) AS prev_v24
    FROM coins c
    WHERE c.is_currently_live = 1
      OR c.last_seen_live_at >= ?
      OR c.created_timestamp >= ?
      OR (c.created_timestamp < 10000000000 AND c.created_timestamp * 1000 >= ?)
  `).all(cutoff1h, cutoff1h, cutoff1h, cutoff1h);

  let total = 0;
  let count = 0;
  let maxSingleVol = 0;
  for (const r of rows) {
    const v1h = r.prev_v24 !== null && r.prev_v24 !== undefined
      ? Math.max(0, Number(r.volume_24h_usd || 0) - Number(r.prev_v24 || 0))
      : Number(r.volume_1h_usd || 0);
    if (v1h > 0) {
      total += v1h;
      count++;
      if (v1h > maxSingleVol) maxSingleVol = v1h;
    }
  }
  const trimmedTotal = count > 1 ? Math.max(0, total - maxSingleVol) : total;
  return { total, count, trimmedTotal, maxSingleVol };
}

export function getLive1hVolume(now = Date.now()) {
  return getLive1hStats(now).total;
}

export function getStats(now = Date.now()) {
  const cutoff24h = now - 24 * 3600 * 1000;
  cleanupZombieLiveStreams(now);

  const row = db.prepare(`
    SELECT
      COUNT(CASE WHEN COALESCE(is_currently_live, 0) = 0 THEN 1 END) as ended_count,
      COUNT(*) as total_tracked,
      COALESCE(SUM(CASE WHEN created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?) THEN volume_24h_usd ELSE 0 END), 0) as total_volume_24h,
      COALESCE(SUM(volume_24h_usd), 0) as all_time_volume_24h,
      COALESCE(MAX(peak_participants), 0) as max_peak_viewers
    FROM coins
  `).get(cutoff24h, cutoff24h);

  const total_volume_1h = getLive1hVolume(now);

  const liveRows = db.prepare(`
    SELECT mint, is_currently_live, first_seen_live_at, last_seen_live_at,
           created_timestamp, volume_1h_usd, volume_24h_usd
    FROM coins WHERE is_currently_live = 1
  `).all();

  const live_count = liveRows.length;
  let active_live_count = 0;
  for (const r of liveRows) {
    if (isActiveLiveStream(r, now, { requireTradingVolume: true })) {
      active_live_count++;
    }
  }

  const total_tracked = Number(row?.total_tracked || 0);
  const ended_count = Math.max(0, total_tracked - live_count);

  return {
    ...(row || { total_tracked: 0, total_volume_24h: 0, all_time_volume_24h: 0, max_peak_viewers: 0 }),
    ended_count,
    total_tracked,
    total_volume_1h,
    live_count,
    active_live_count
  };
}

export function getCoinByMint(mint) {
  return db.prepare('SELECT * FROM coins WHERE mint = ?').get(mint);
}

export function calcMedian(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 !== 0 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function calcTrimmedMean(values) {
  if (!values || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  let slice = sorted;
  if (sorted.length >= 6) {
    slice = sorted.slice(0, sorted.length - 2);
  } else if (sorted.length >= 3) {
    slice = sorted.slice(0, sorted.length - 1);
  }
  const sum = slice.reduce((acc, v) => acc + v, 0);
  return sum / slice.length;
}

const TIMEFRAME_DAYS = {
  '24h': 1,
  '3d': 3,
  '7d': 7,
  '14d': 14,
  '30d': 30,
  '1m': 30,
  '3m': 90,
  '6m': 180,
  '12m': 365,
  'all': null
};

export function normalizeLookback(raw) {
  const v = String(raw || '').trim().toLowerCase();
  if (v === '1m' || v === '30d') return '30d';
  if (v === '7d' || v === '14d' || v === 'all' || v === 'weighted') return v;
  return 'weighted';
}

function blendRecentOlder(recVols, oldVols, recMig = 0, oldMig = 0, recBrk = 0, oldBrk = 0) {
  const nRec = recVols.length;
  const nOld = oldVols.length;
  if (nRec === 0 && nOld === 0) return { median: 0, trimmed: 0, mig: 0, breakout: 0, wRec: 0 };
  if (nOld === 0) {
    return {
      median: calcMedian(recVols),
      trimmed: calcTrimmedMean(recVols),
      mig: (recMig / nRec) * 100,
      breakout: (recBrk / nRec) * 100,
      wRec: 1
    };
  }
  if (nRec === 0) {
    return {
      median: calcMedian(oldVols),
      trimmed: calcTrimmedMean(oldVols),
      mig: (oldMig / nOld) * 100,
      breakout: (oldBrk / nOld) * 100,
      wRec: 0
    };
  }
  // 60% recent / 40% older once recent has >=3 samples; ramp down smoothly on tiny recent buckets
  const wRec = nRec >= 3 ? 0.6 : (nRec / 3) * 0.6;
  const wOld = 1 - wRec;
  return {
    median: wRec * calcMedian(recVols) + wOld * calcMedian(oldVols),
    trimmed: wRec * calcTrimmedMean(recVols) + wOld * calcTrimmedMean(oldVols),
    mig: wRec * ((recMig / nRec) * 100) + wOld * ((oldMig / nOld) * 100),
    breakout: wRec * ((recBrk / nRec) * 100) + wOld * ((oldBrk / nOld) * 100),
    wRec
  };
}

function blendActiveMedian(recArr, oldArr) {
  if (recArr.length === 0 && oldArr.length === 0) return 0;
  if (oldArr.length === 0) return calcMedian(recArr);
  if (recArr.length === 0) return calcMedian(oldArr);
  const wRec = recArr.length >= 3 ? 0.6 : (recArr.length / 3) * 0.6;
  return wRec * calcMedian(recArr) + (1 - wRec) * calcMedian(oldArr);
}

const ANALYTICS_CACHE = new Map();
const ANALYTICS_CACHE_TTL_MS = 45000;

export function getAnalytics(timeframeInput = 'all', nowArg = undefined, { tzOffsetMin = 0, dateStr = '', weighted = false, devCohort = 'small' } = {}) {
  const tfRaw = String(timeframeInput || 'all').toLowerCase();
  const timeframe = weighted ? 'all' : (Object.prototype.hasOwnProperty.call(TIMEFRAME_DAYS, tfRaw) ? tfRaw : 'all');
  const normDevCohort = normalizeDevCohort(devCohort);
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim()) ? String(dateStr).trim() : '';
  const useCache = nowArg === undefined && process.env.DATABASE_PATH !== ':memory:';
  const now = nowArg !== undefined ? nowArg : Date.now();
  const cacheKey = `${timeframe}:${tzOffsetMin}:${validDate}:${weighted ? 'w' : 's'}:${normDevCohort}`;
  if (useCache) {
    const cached = ANALYTICS_CACHE.get(cacheKey);
    if (cached && (now - cached.ts) < ANALYTICS_CACHE_TTL_MS) {
      return cached.data;
    }
  }

  const days = TIMEFRAME_DAYS[timeframe];
  let whereClause = 'WHERE 1=1';
  let dateStartUtc = 0;
  let dateEndUtc = 0;
  if (validDate) {
    const [yy, mm, dd] = validDate.split('-').map(Number);
    dateStartUtc = Date.UTC(yy, mm - 1, dd, 0, 0, 0) - tzOffsetMin * 60 * 1000;
    dateEndUtc = dateStartUtc + 24 * 3600 * 1000;
    whereClause += ` AND ((created_timestamp >= ${dateStartUtc} AND created_timestamp < ${dateEndUtc}) OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ${dateStartUtc} AND created_timestamp * 1000 < ${dateEndUtc}))`;
  } else if (days !== null) {
    const cutoff = now - days * 24 * 3600 * 1000;
    whereClause += ` AND (created_timestamp >= ${cutoff} OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ${cutoff}))`;
  }

  const oldestRow = db.prepare(`
    SELECT MIN(CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) AS min_ts
    FROM coins WHERE created_timestamp > 0
  `).get();
  const oldestTs = Number(oldestRow?.min_ts || 0);
  const actualCoverageDays = oldestTs > 0 ? Math.max(0, Number(((now - oldestTs) / (24 * 3600 * 1000)).toFixed(1))) : 0;
  const coverage = {
    oldest_ts: oldestTs || null,
    coverage_days: actualCoverageDays,
    requested_days: days,
    is_partial: days !== null && oldestTs > 0 && actualCoverageDays < (days - 0.5)
  };

  const globalStats = getStats(now);

  const rawCoins = db.prepare(`
    SELECT
      mint, name, symbol, description, livestream_title, image_uri, created_timestamp, is_currently_live,
      first_seen_live_at, last_seen_live_at,
      is_migrated, market_cap_usd, ath_market_cap, volume_24h_usd,
      volume_1h_usd, volume_7d_usd, peak_observed_volume, total_stream_duration_sec, num_participants, peak_participants,
      initial_mcap_usd, social_twitter, social_telegram, social_website,
      dev_initial_buy_sol, dev_buy_tier,
      CASE
        WHEN initial_mcap_usd > 0 THEN ROUND(((market_cap_usd - initial_mcap_usd) / initial_mcap_usd) * 100, 2)
        ELSE 0
      END as gain_pct
    FROM coins
    ${whereClause}
  `).all();

  const devBuyTotalCount = rawCoins.length;
  const devBuyCheckedCount = rawCoins.filter(c => c.dev_initial_buy_sol !== null && c.dev_initial_buy_sol !== undefined).length;
  const devBuyCoveragePct = devBuyTotalCount > 0 ? Number(((devBuyCheckedCount / devBuyTotalCount) * 100).toFixed(1)) : 0;
  // Wait until >=10% of the window is checked before strictly hiding NULL historical rows
  const devCohortFallbackActive = normDevCohort !== 'all' && (devBuyTotalCount === 0 || devBuyCoveragePct < 10);
  const coins = (normDevCohort === 'all' || devCohortFallbackActive)
    ? rawCoins
    : rawCoins.filter(c => matchesDevCohort(c, normDevCohort));

  // Per-hour & per-(dow,hour) heavy-dev (>1 SOL) trap metrics computed over ALL coins in the timeframe
  const hourlyAllBreakouts5k = Array(24).fill(0);
  const hourlyHeavyBreakouts5k = Array(24).fill(0);
  const hourlyExcludedHeavy = Array(24).fill(0);
  const hourlySmallBreakouts5k = Array(24).fill(0);
  const dowAllBreakouts5k = Array.from({ length: 7 }, () => Array(24).fill(0));
  const dowHeavyBreakouts5k = Array.from({ length: 7 }, () => Array(24).fill(0));
  const dowExcludedHeavy = Array.from({ length: 7 }, () => Array(24).fill(0));
  const dowSmallBreakouts5k = Array.from({ length: 7 }, () => Array(24).fill(0));
  for (const rc of rawCoins) {
    const rts = normalizeTsMs(rc.created_timestamp);
    if (rts <= 0) continue;
    const rd = new Date(rts);
    if (isNaN(rd.getTime())) continue;
    const rh = rd.getUTCHours();
    const rdLocal = new Date(rts + tzOffsetMin * 60000);
    const lDow = rdLocal.getUTCDay();
    const lH = rdLocal.getUTCHours();
    const rVol24 = Number(rc.volume_24h_usd || 0);
    const rVol7d = Math.max(Number(rc.volume_7d_usd || 0), rVol24);
    const rVolAll = Math.max(Number(rc.peak_observed_volume || 0), rVol7d, rVol24);
    const rVol = (timeframe === '24h' || validDate) ? rVol24 : ((timeframe === '3d' || timeframe === '7d') ? rVol7d : rVolAll);
    const rPeakMc = Math.max(Number(rc.ath_market_cap || 0), Number(rc.market_cap_usd || 0));
    const hasDevBuy = rc.dev_initial_buy_sol !== null && rc.dev_initial_buy_sol !== undefined;
    const isHeavy = hasDevBuy && Number(rc.dev_initial_buy_sol) > 1.0;
    const isSmallOrMicro = hasDevBuy && Number(rc.dev_initial_buy_sol) <= 1.0;
    if (isHeavy) {
      hourlyExcludedHeavy[rh]++;
      dowExcludedHeavy[lDow][lH]++;
    }
    if (rPeakMc >= 5000 && rVol >= 500) {
      hourlyAllBreakouts5k[rh]++;
      dowAllBreakouts5k[lDow][lH]++;
      if (isHeavy) {
        hourlyHeavyBreakouts5k[rh]++;
        dowHeavyBreakouts5k[lDow][lH]++;
      } else if (isSmallOrMicro) {
        hourlySmallBreakouts5k[rh]++;
        dowSmallBreakouts5k[lDow][lH]++;
      }
    }
  }

  const totalCoins = coins.length;
  let totalVolume24h = 0;
  let totalVolumeTimeframe = 0;
  let totalVolume1h = 0;
  let migratedCount = 0;
  let bondingLiveCount = 0;
  let bondingEndedCount = 0;
  let newLive24h = 0;
  let totalDurationSec = 0;
  let durationCoinsCount = 0;
  const cutoff24h = now - 24 * 3600 * 1000;

  const hourlyLaunches = Array(24).fill(0);
  const hourlyVolume = Array(24).fill(0);
  const hourlyMcapSum = Array(24).fill(0);
  const hourlyMigrated = Array(24).fill(0);
  const hourlyBreakouts = Array(24).fill(0);
  const hourlyTopTokens = Array(24).fill(null);
  const hourlyVolLists = Array.from({ length: 24 }, () => []);
  const hourlyActiveVolLists = Array.from({ length: 24 }, () => []);
  const hourlyGradVolLists = Array.from({ length: 24 }, () => []);
  const hourlyLongStreamCounts = Array(24).fill(0);
  const allGradVols = [];

  // Day-of-Week x 24H Matrix (0=Sun .. 6=Sat in selected timezone)
  const dowHourGrid = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, () => ({
      launches: 0, volume: 0, mcapSum: 0, vols: [], activeVols: [], gradVols: [],
      recVols: [], oldVols: [], recActiveVols: [], oldActiveVols: [],
      recBreakouts: 0, oldBreakouts: 0, recMigrated: 0, oldMigrated: 0,
      breakouts: 0, migrated: 0, longStreams: 0, top_token: null
    }))
  );

  // Disjoint recent vs older buckets for weighted mode (14d recent if >=14d span, else 7d)
  const recentWindowDays = actualCoverageDays < 14 ? 7 : 14;
  const recentCutoff = now - recentWindowDays * 24 * 3600 * 1000;
  const hourlyRecVols = Array.from({ length: 24 }, () => []);
  const hourlyOldVols = Array.from({ length: 24 }, () => []);
  const hourlyRecActiveVols = Array.from({ length: 24 }, () => []);
  const hourlyOldActiveVols = Array.from({ length: 24 }, () => []);
  const hourlyRecMig = Array(24).fill(0);
  const hourlyOldMig = Array(24).fill(0);
  const hourlyRecBrk = Array(24).fill(0);
  const hourlyOldBrk = Array(24).fill(0);
  let hasOlderTokens = false;

  // 7-day recency buckets for default 60% 7D + 40% All Time blend
  const cutoff7d = now - 7 * 24 * 3600 * 1000;
  const hourlyVolLists7d = Array.from({ length: 24 }, () => []);
  const hourlyActiveVolLists7d = Array.from({ length: 24 }, () => []);
  const hourlyMigrated7d = Array(24).fill(0);
  const hourlyBreakouts7d = Array(24).fill(0);

  const mcapTiers = {
    '< $5K': 0,
    '$5K - $10K': 0,
    '$10K - $25K': 0,
    '$25K - $50K': 0,
    '$50K - $100K': 0,
    '> $100K': 0
  };

  const durationBuckets = {
    '< 5m': { count: 0, totalVol: 0 },
    '5m - 15m': { count: 0, totalVol: 0 },
    '15m - 30m': { count: 0, totalVol: 0 },
    '30m - 1h': { count: 0, totalVol: 0 },
    '1h - 3h': { count: 0, totalVol: 0 },
    '> 3h': { count: 0, totalVol: 0 }
  };

  for (const c of coins) {
    const vol24 = Number(c.volume_24h_usd || 0);
    const vol7d = Math.max(Number(c.volume_7d_usd || 0), vol24);
    const volAll = Math.max(Number(c.peak_observed_volume || 0), vol7d, vol24);
    const volTf = (timeframe === '24h' || validDate) ? vol24 : ((timeframe === '3d' || timeframe === '7d') ? vol7d : volAll);
    const vol = volTf;
    totalVolume24h += vol24;
    totalVolumeTimeframe += volTf;
    totalVolume1h += (c.volume_1h_usd || 0);

    const gradMcap = getDynamicGradMcapUsd();
    const effectiveAth = Math.max(c.ath_market_cap || 0, c.market_cap_usd || 0);
    const isMigrated = (c.is_migrated === 1 || (c.market_cap_usd || 0) >= gradMcap || (c.ath_market_cap || 0) >= gradMcap);
    const isBreakout = effectiveAth >= 5000 && vol >= 500;
    const isRealLive = isActiveLiveStream(c, now, { requireTradingVolume: false });

    if (isRealLive && normalizeTsMs(c.created_timestamp) >= cutoff24h) {
      newLive24h++;
    }
    if (isMigrated) {
      migratedCount++;
    } else if (isRealLive) {
      bondingLiveCount++;
    } else {
      bondingEndedCount++;
    }

    const ts = normalizeTsMs(c.created_timestamp);
    const gradVolVal = volTf;
    if (ts > 0) {
      const d = new Date(ts);
      if (!isNaN(d.getTime())) {
        const h = d.getUTCHours();
        const dow = d.getUTCDay();
        hourlyLaunches[h]++;
        hourlyVolume[h] += vol;
        hourlyMcapSum[h] += (c.market_cap_usd || 0);
        hourlyVolLists[h].push(vol);
        if (vol > 0) hourlyActiveVolLists[h].push(vol);
        if (!isLegacyUntrackedStream(c) && (c.total_stream_duration_sec || 0) >= 7200) hourlyLongStreamCounts[h]++;
        if (isMigrated) {
          hourlyMigrated[h]++;
          hourlyGradVolLists[h].push(gradVolVal);
          allGradVols.push(gradVolVal);
        }
        if (isBreakout) hourlyBreakouts[h]++;

        const dLocal = new Date(ts + tzOffsetMin * 60000);
        const localDow = dLocal.getUTCDay();
        const localH = dLocal.getUTCHours();
        const cell = dowHourGrid[localDow][localH];
        cell.launches++;
        cell.volume += vol;
        cell.mcapSum += (c.market_cap_usd || 0);
        cell.vols.push(vol);
        if (vol > 0) cell.activeVols.push(vol);
        if (!isLegacyUntrackedStream(c) && (c.total_stream_duration_sec || 0) >= 7200) cell.longStreams++;
        if (isBreakout) cell.breakouts++;
        if (isMigrated) {
          cell.migrated++;
          cell.gradVols.push(gradVolVal);
        }
        if (!cell.top_token || vol > (cell.top_token.volume || 0)) {
          cell.top_token = {
            symbol: c.symbol || 'UNKNOWN',
            name: c.name || '',
            mint: c.mint || '',
            image_uri: c.image_uri || '',
            volume: Math.round(vol * 100) / 100
          };
        }

        if (weighted) {
          if (ts >= recentCutoff) {
            hourlyRecVols[h].push(vol);
            if (vol > 0) hourlyRecActiveVols[h].push(vol);
            if (isMigrated) hourlyRecMig[h]++;
            if (isBreakout) hourlyRecBrk[h]++;
            cell.recVols.push(vol);
            if (vol > 0) cell.recActiveVols.push(vol);
            if (isMigrated) cell.recMigrated++;
            if (isBreakout) cell.recBreakouts++;
          } else {
            hasOlderTokens = true;
            hourlyOldVols[h].push(vol);
            if (vol > 0) hourlyOldActiveVols[h].push(vol);
            if (isMigrated) hourlyOldMig[h]++;
            if (isBreakout) hourlyOldBrk[h]++;
            cell.oldVols.push(vol);
            if (vol > 0) cell.oldActiveVols.push(vol);
            if (isMigrated) cell.oldMigrated++;
            if (isBreakout) cell.oldBreakouts++;
          }
        }

        if (ts >= cutoff7d) {
          hourlyVolLists7d[h].push(vol);
          if (vol > 0) hourlyActiveVolLists7d[h].push(vol);
          if (isMigrated) hourlyMigrated7d[h]++;
          if (isBreakout) hourlyBreakouts7d[h]++;
        }

        if (!hourlyTopTokens[h] || vol > (hourlyTopTokens[h].volume || 0)) {
          hourlyTopTokens[h] = {
            symbol: c.symbol || 'UNKNOWN',
            name: c.name || '',
            mint: c.mint || '',
            image_uri: c.image_uri || '',
            volume: Math.round(vol * 100) / 100
          };
        }
      }
    }

    const mc = c.market_cap_usd || 0;
    if (mc < 5000) mcapTiers['< $5K']++;
    else if (mc < 10000) mcapTiers['$5K - $10K']++;
    else if (mc < 25000) mcapTiers['$10K - $25K']++;
    else if (mc < 50000) mcapTiers['$25K - $50K']++;
    else if (mc < 100000) mcapTiers['$50K - $100K']++;
    else mcapTiers['> $100K']++;

    // Exclude zombie/abnormal durations (> 24h with $0 vol) and pre-sync legacy streams from duration analytics
    const dur = c.total_stream_duration_sec || 0;
    const isZombie = isZombieLiveStream(c, now);
    const isLegacy = isLegacyUntrackedStream(c);
    if (!isZombie && !isLegacy && dur > 0 && (dur <= 24 * 3600 || vol > 0)) {
      totalDurationSec += dur;
      durationCoinsCount++;
      if (dur < 300) { durationBuckets['< 5m'].count++; durationBuckets['< 5m'].totalVol += vol; }
      else if (dur < 900) { durationBuckets['5m - 15m'].count++; durationBuckets['5m - 15m'].totalVol += vol; }
      else if (dur < 1800) { durationBuckets['15m - 30m'].count++; durationBuckets['15m - 30m'].totalVol += vol; }
      else if (dur < 3600) { durationBuckets['30m - 1h'].count++; durationBuckets['30m - 1h'].totalVol += vol; }
      else if (dur < 10800) { durationBuckets['1h - 3h'].count++; durationBuckets['1h - 3h'].totalVol += vol; }
      else { durationBuckets['> 3h'].count++; durationBuckets['> 3h'].totalVol += vol; }
    }
  }

  let peakLaunchHour = 0;
  let peakLaunchCount = 0;
  let peakVolHour = 0;
  let peakVolAmount = 0;

  for (let h = 0; h < 24; h++) {
    if (hourlyLaunches[h] > peakLaunchCount) {
      peakLaunchCount = hourlyLaunches[h];
      peakLaunchHour = h;
    }
    if (hourlyVolume[h] > peakVolAmount) {
      peakVolAmount = hourlyVolume[h];
      peakVolHour = h;
    }
  }

  const hourlyAvgMcap = hourlyLaunches.map((count, h) => count > 0 ? Math.round(hourlyMcapSum[h] / count) : 0);
  const hourlyVolPerCoin = hourlyLaunches.map((count, h) => count > 0 ? Math.round(hourlyVolume[h] / count) : 0);

  // Precompute outlier-resistant blended metrics for all 24 hours
  const hourlyBlended = Array.from({ length: 24 }, (_, h) => {
    const nAll = hourlyVolLists[h].length;
    const n7d = hourlyVolLists7d[h].length;

    if (weighted) {
      const b = blendRecentOlder(
        hourlyRecVols[h], hourlyOldVols[h],
        hourlyRecMig[h], hourlyOldMig[h],
        hourlyRecBrk[h], hourlyOldBrk[h]
      );
      return {
        nAll,
        n7d,
        w7d: b.wRec,
        median_vol: Math.round(b.median * 100) / 100,
        trimmed_avg_vol: Math.round(b.trimmed * 100) / 100,
        migration_rate: Number(b.mig.toFixed(1)),
        breakout_rate: Number(b.breakout.toFixed(1))
      };
    }

    const medianAll = calcMedian(hourlyVolLists[h]);
    const trimmedAll = calcTrimmedMean(hourlyVolLists[h]);
    const migAll = nAll > 0 ? (hourlyMigrated[h] / nAll) * 100 : 0;
    const breakoutAll = nAll > 0 ? (hourlyBreakouts[h] / nAll) * 100 : 0;

    const median7d = calcMedian(hourlyVolLists7d[h]);
    const trimmed7d = calcTrimmedMean(hourlyVolLists7d[h]);
    const mig7d = n7d > 0 ? (hourlyMigrated7d[h] / n7d) * 100 : 0;
    const breakout7d = n7d > 0 ? (hourlyBreakouts7d[h] / n7d) * 100 : 0;

    // 60% Last 7 Days + 40% All Time, gracefully re-weighted toward All Time if 7d sample < 3
    const w7d = n7d >= 3 ? 0.6 : (n7d / 3) * 0.6;
    const wAll = 1 - w7d;

    const median_vol = Math.round((w7d * median7d + wAll * medianAll) * 100) / 100;
    const trimmed_avg_vol = Math.round((w7d * trimmed7d + wAll * trimmedAll) * 100) / 100;
    const migration_rate = Number((w7d * mig7d + wAll * migAll).toFixed(1));
    const breakout_rate = Number((w7d * breakout7d + wAll * breakoutAll).toFixed(1));
return {
      nAll,
      n7d,
      w7d,
      median_vol,
      trimmed_avg_vol,
      migration_rate,
      breakout_rate
    };
  });

  const globalGradMedian = calcMedian(allGradVols);
  const maxLogMedian = Math.max(...hourlyBlended.map(b => Math.log1p(b.median_vol)), 1);
  const maxLogTrimmed = Math.max(...hourlyBlended.map(b => Math.log1p(b.trimmed_avg_vol)), 1);

  const hourlyLaunchScores = Array.from({ length: 24 }, (_, h) => {
    const launches = hourlyLaunches[h];
    const volume = Math.round(hourlyVolume[h] * 100) / 100;
    const vol_per_coin = launches > 0 ? Math.round(volume / launches) : 0;
    const migrated = hourlyMigrated[h];
    const avg_mcap = launches > 0 ? Math.round(hourlyMcapSum[h] / launches) : 0;
    const b = hourlyBlended[h];

    // Log-scaled + multi-factor Launch Quality Scoring (0 to 100) to avoid single-spike grade compression:
    // 1. Log-scaled Blended Median Volume per Coin (0 - 32 pts)
    const medianScore = (Math.log1p(b.median_vol) / maxLogMedian) * 32;
    // 2. Log-scaled Blended Trimmed Average Volume (0 - 20 pts)
    const trimmedScore = (Math.log1p(b.trimmed_avg_vol) / maxLogTrimmed) * 20;
    // 3. Breakout Rate (>$10K ATH) & PumpSwap Graduation Rate (0 - 33 pts)
    const breakoutScore = Math.min(18, (b.breakout_rate / 40) * 18);
    const gradScore = Math.min(15, (b.migration_rate / 20) * 15);
    // 4. Sample confidence (0 - 15 pts)
    const confScore = launches >= 8 ? 15 : (launches >= 4 ? 10 : (launches >= 1 ? 5 : 0));

    const rawScore = launches === 0 ? 0 : Math.min(100, Math.round(medianScore + trimmedScore + breakoutScore + gradScore + confScore));

    // Pump.fun dynamic creator fee estimates:
    // 0.30% on active coins' median/trimmed volume (excluding $0 dead launches)
    // 0.95% on graduated PumpSwap coins' median volume (fallback to global graduated median if hour has 0 graduated)
    const activeMedAll = calcMedian(hourlyActiveVolLists[h]);
    const activeMed7d = calcMedian(hourlyActiveVolLists7d[h]);
    const activeVolForFee = weighted
      ? (blendActiveMedian(hourlyRecActiveVols[h], hourlyOldActiveVols[h]) || b.trimmed_avg_vol)
      : (hourlyActiveVolLists7d[h].length >= 2
          ? (0.6 * activeMed7d + 0.4 * activeMedAll)
          : (activeMedAll || b.trimmed_avg_vol));
    const hourGradCount = hourlyGradVolLists[h].length;
    const gradSampleIsGlobal = hourGradCount < 3;
    const gradVolForFee = !gradSampleIsGlobal ? calcMedian(hourlyGradVolLists[h]) : globalGradMedian;

    const est_creator_fee_bonding = Math.round(activeVolForFee * 0.003 * 100) / 100;
    const est_creator_fee_graduated = Math.round(gradVolForFee * 0.0095 * 100) / 100;
    const est_creator_fee_usd = b.migration_rate >= 20 ? est_creator_fee_graduated : est_creator_fee_bonding;
return {
      hour: h,
      hour_label: `${String(h).padStart(2, '0')}:00 UTC`,
      rawScore,
      score: rawScore,
      grade: 'D',
      low_sample: launches > 0 && launches < 5,
      launches,
      sample_size: b.nAll,
      sample_size_7d: b.n7d,
      recency_weight_7d: Number(b.w7d.toFixed(2)),
      volume,
      median_vol: b.median_vol,
      trimmed_avg_vol: b.trimmed_avg_vol,
      active_median_vol: Math.round(activeVolForFee * 100) / 100,
      graduated_median_vol: Math.round(gradVolForFee * 100) / 100,
      graduated_sample_size: gradSampleIsGlobal ? allGradVols.length : hourGradCount,
      graduated_sample_is_global: gradSampleIsGlobal,
      vol_per_coin,
      migrated,
      migration_rate: b.migration_rate,
      breakout_rate: b.breakout_rate,
      long_stream_rate: launches > 0 ? Number(((hourlyLongStreamCounts[h] / launches) * 100).toFixed(1)) : 0,
      avg_mcap,
      avg_competition: launches,
      est_creator_fee_usd,
      est_creator_fee_bonding,
      est_creator_fee_graduated,
      top_token: hourlyTopTokens[h] || null
    };
  });

  // Bayesian shrinkage / low-sample guardrail so n<5 hours (e.g. n=1 in 24H) cannot claim A/A+
  const nonEmptyHours = hourlyLaunchScores.filter(h => h.launches > 0);
  const globalAvgRaw = nonEmptyHours.length > 0
    ? nonEmptyHours.reduce((acc, h) => acc + h.rawScore, 0) / nonEmptyHours.length
    : 40;
  const avg24hHourVol = hourlyVolume.reduce((a, b) => a + b, 0) / 24;
  for (const h of hourlyLaunchScores) {
    if (h.launches === 0) {
      h.score = 0;
    } else if (h.launches < 5) {
      const w = h.launches / (h.launches + 5);
      h.score = Math.min(64, Math.round(w * h.rawScore + (1 - w) * globalAvgRaw));
    } else {
      h.score = h.rawScore;
    }
    const topVol = h.top_token ? Number(h.top_token.volume || 0) : 0;
    h.top_coin_share_pct = h.volume > 0 && topVol > 0 ? Math.min(100, Math.round((topVol / h.volume) * 100)) : 0;
    if (h.launches > 0 && h.top_coin_share_pct > 70 && h.median_vol < 150) {
      h.score = Math.max(0, h.score - 12);
    }
    h.grade = h.score >= 80 ? 'A+' : (h.score >= 65 ? 'A' : (h.score >= 50 ? 'B' : (h.score >= 35 ? 'C' : 'D')));
    h.is_outlier_trap = h.launches >= 5 && h.volume > avg24hHourVol * 1.5 && h.top_coin_share_pct > 65 && h.score < 60;
    h.is_dead_zone = h.score < 40 || h.launches === 0;
    const allBrk5k = hourlyAllBreakouts5k[h.hour] || 0;
    const heavyBrk5k = hourlyHeavyBreakouts5k[h.hour] || 0;
    const heavyShare = allBrk5k > 0 ? Number(((heavyBrk5k / allBrk5k) * 100).toFixed(1)) : 0;
    h.totalBreakouts5k = allBrk5k;
    h.smallDevBreakouts = hourlySmallBreakouts5k[h.hour] || 0;
    h.excludedHeavyDevCount = hourlyExcludedHeavy[h.hour] || 0;
    h.heavyDevBreakoutSharePct = heavyShare;
    h.devPumpedTrap = allBrk5k >= 2 && heavyShare > 50;
  }

  const peakHoursRanking = [...hourlyLaunchScores]
    .sort((a, b) => b.score - a.score || b.median_vol - a.median_vol || b.volume - a.volume);
  if (peakHoursRanking[0]) peakHoursRanking[0].is_outlier_trap = false;

  const sessionDefs = [
    { id: 'us_night', name: 'US Evening / Night', flag: '🇺🇸', hours: [20, 21, 22, 23, 0, 1], range: '20:00 - 02:00 UTC' },
    { id: 'asia_morning', name: 'Asia Morning / DeGen', flag: '🌏', hours: [2, 3, 4, 5, 6, 7], range: '02:00 - 08:00 UTC' },
    { id: 'europe_day', name: 'Europe London Day', flag: '🇪🇺', hours: [8, 9, 10, 11, 12, 13], range: '08:00 - 14:00 UTC' },
    { id: 'us_day', name: 'US Day / Open', flag: '🌎', hours: [14, 15, 16, 17, 18, 19], range: '14:00 - 20:00 UTC' }
  ];

  const tradingSessions = sessionDefs.map(s => {
    let sVol = 0;
    let sLaunches = 0;
    s.hours.forEach(h => {
      sVol += hourlyVolume[h];
      sLaunches += hourlyLaunches[h];
    });
    const pct = totalVolume24h > 0 ? Number(((sVol / totalVolume24h) * 100).toFixed(1)) : 0;
return {
      id: s.id,
      name: s.name,
      flag: s.flag,
      hours: s.hours,
      range: s.range,
      volume: Math.round(sVol * 100) / 100,
      launches: sLaunches,
      volume_pct: pct
    };
  });

  const sortedByVol = [...coins].sort((a, b) => (b.volume_24h_usd || 0) - (a.volume_24h_usd || 0)).slice(0, 10);
  const sortedByGain = [...coins].sort((a, b) => (b.gain_pct || 0) - (a.gain_pct || 0)).slice(0, 10);
  const gradMcapThreshold = getDynamicGradMcapUsd();
  const topMigrated = [...coins].filter(c => c.is_migrated === 1 || (c.market_cap_usd || 0) >= gradMcapThreshold).sort((a, b) => (b.volume_24h_usd || 0) - (a.volume_24h_usd || 0)).slice(0, 10);

  const sortedByScore = [...hourlyLaunchScores].sort((a, b) => b.score - a.score || b.median_vol - a.median_vol);
  const bestOverall = sortedByScore[0] || hourlyLaunchScores[0];

  const sortedByHourlyVol = [...hourlyLaunchScores].sort((a, b) => b.median_vol - a.median_vol || b.volume - a.volume);
  const bestVolume = sortedByHourlyVol[0] || hourlyLaunchScores[0];

  const candidateGradHigh = hourlyLaunchScores.filter(s => s.launches >= 2 && s.score >= 60);
  const candidateGradFallback = hourlyLaunchScores.filter(s => s.launches >= 2);
  const gradPool = candidateGradHigh.length > 0 ? candidateGradHigh : (candidateGradFallback.length > 0 ? candidateGradFallback : hourlyLaunchScores);
  const sortedByGrad = [...gradPool].sort((a, b) => (b.migration_rate * 2 + b.score * 0.4) - (a.migration_rate * 2 + a.score * 0.4) || b.score - a.score);
  const bestGraduation = sortedByGrad[0] || hourlyLaunchScores[0];

  const candidateVpcHigh = hourlyLaunchScores.filter(s => s.launches >= 2 && s.score >= 60);
  const candidateVpc = candidateVpcHigh.length > 0 ? candidateVpcHigh : hourlyLaunchScores.filter(s => s.launches >= 2);
  const sortedByVpc = (candidateVpc.length > 0 ? candidateVpc : hourlyLaunchScores).sort((a, b) => b.trimmed_avg_vol - a.trimmed_avg_vol || b.vol_per_coin - a.vol_per_coin);
  const bestLowComp = sortedByVpc[0] || hourlyLaunchScores[0];

  const candidateWorst = hourlyLaunchScores.filter(s => s.launches > 0);
  const sortedWorst = (candidateWorst.length > 0 ? candidateWorst : hourlyLaunchScores).sort((a, b) => a.score - b.score || a.median_vol - b.median_vol);
  const worstWindow = sortedWorst[0] || hourlyLaunchScores[0];

  const launchCalculator = {
    best_overall: bestOverall,
    best_volume: bestVolume,
    best_graduation: bestGraduation,
    best_low_competition: bestLowComp,
    worst_window: worstWindow,
    top_3_windows: sortedByScore.slice(0, 3),
    hourly_matrix: hourlyLaunchScores
  };

  // Winner DNA Blueprint (Graduated PumpSwap Coins vs. Stalled <$5K Coins — 100% real data)
  const graduatedCoins = [];
  const stalledCoins = [];
  const activeVolCoins = [];
  const coinVolTf = (c) => {
    const v24 = Number(c.volume_24h_usd || 0);
    const v7d = Math.max(Number(c.volume_7d_usd || 0), v24);
    const vAll = Math.max(Number(c.peak_observed_volume || 0), v7d, v24);
    return (timeframe === '24h' || validDate) ? v24 : ((timeframe === '3d' || timeframe === '7d') ? v7d : vAll);
  };
  for (const c of coins) {
    const isGrad = (c.is_migrated === 1 || (c.market_cap_usd || 0) >= gradMcapThreshold || (c.ath_market_cap || 0) >= gradMcapThreshold);
    const peakMc = Math.max(Number(c.market_cap_usd || 0), Number(c.ath_market_cap || 0));
    const vol = coinVolTf(c);
    if (vol > 0) activeVolCoins.push(vol);
    if (isGrad) graduatedCoins.push(c);
    else if (peakMc < 5000) stalledCoins.push(c);
  }

  const calcSocialStats = (arr) => {
    if (arr.length === 0) return { twitter_pct: 0, website_pct: 0, telegram_pct: 0, any_social_pct: 0 };
    let tw = 0, web = 0, tg = 0, any = 0;
    for (const c of arr) {
      const hasTw = !!(c.social_twitter && String(c.social_twitter).trim());
      const hasWeb = !!(c.social_website && String(c.social_website).trim());
      const hasTg = !!(c.social_telegram && String(c.social_telegram).trim());
      if (hasTw) tw++;
      if (hasWeb) web++;
      if (hasTg) tg++;
      if (hasTw || hasWeb || hasTg) any++;
    }
return {
      twitter_pct: Number(((tw / arr.length) * 100).toFixed(1)),
      website_pct: Number(((web / arr.length) * 100).toFixed(1)),
      telegram_pct: Number(((tg / arr.length) * 100).toFixed(1)),
      any_social_pct: Number(((any / arr.length) * 100).toFixed(1))
    };
  };

  const validDurations = (arr) => arr
    .filter(c => !isZombieLiveStream(c, now) && !isLegacyUntrackedStream(c) && (c.total_stream_duration_sec || 0) > 0 && ((c.total_stream_duration_sec || 0) <= 24 * 3600 || (c.volume_24h_usd || 0) > 0))
    .map(c => Number(c.total_stream_duration_sec));

  const sortedActiveVols = [...activeVolCoins].sort((a, b) => a - b);
  const activeMedianVol = calcMedian(sortedActiveVols);
  const p75Idx = sortedActiveVols.length > 0 ? Math.min(sortedActiveVols.length - 1, Math.floor(sortedActiveVols.length * 0.75)) : 0;
  const activeP75Vol = sortedActiveVols.length > 0 ? sortedActiveVols[p75Idx] : 0;
  const gradVolsRaw = graduatedCoins.map(c => coinVolTf(c)).filter(v => v > 0);
  const gradVolsTracked = gradVolsRaw.filter(v => v >= 1000);
  const gradMedianVol = calcMedian(gradVolsTracked.length > 0 ? gradVolsTracked : (gradVolsRaw.length > 0 ? gradVolsRaw : graduatedCoins.map(c => coinVolTf(c))));
  const gradMedianAth = calcMedian(graduatedCoins.map(c => Math.max(Number(c.ath_market_cap || 0), Number(c.market_cap_usd || 0))));
  const stalledMedianVol = calcMedian(stalledCoins.map(c => coinVolTf(c)));

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const tzOffsetHours = Math.round(tzOffsetMin / 60);
  const dayHourMatrix = dowHourGrid.map((hoursArr, dow) => ({
    dow,
    day: dayNames[dow],
    hours: hoursArr.map((cell, h) => {
      const n = cell.launches;
      const cellBlend = weighted
        ? blendRecentOlder(cell.recVols, cell.oldVols, cell.recMigrated, cell.oldMigrated, cell.recBreakouts, cell.oldBreakouts)
        : null;
      const med = cellBlend ? cellBlend.median : calcMedian(cell.vols);
      const trimmed = cellBlend ? cellBlend.trimmed : calcTrimmedMean(cell.vols);
      const br = cellBlend ? Number(cellBlend.breakout.toFixed(1)) : (n > 0 ? Number(((cell.breakouts / n) * 100).toFixed(1)) : 0);
      const mr = cellBlend ? Number(cellBlend.mig.toFixed(1)) : (n > 0 ? Number(((cell.migrated / n) * 100).toFixed(1)) : 0);
      const rawCellScore = n === 0 ? 0 : Math.min(100, Math.round(
        (Math.log1p(med) / maxLogMedian) * 35 +
        (Math.log1p(trimmed) / maxLogTrimmed) * 20 +
        Math.min(18, (br / 40) * 18) +
        Math.min(15, (mr / 20) * 15) +
        (n >= 5 ? 12 : n * 2)
      ));
      const utcH = ((h - tzOffsetHours) % 24 + 24) % 24;
      const allDaysHour = hourlyLaunchScores[utcH] || { score: 40, est_creator_fee_graduated: 0 };
      const confidence = n / (n + 4);
      const smoothed = n === 0 ? 0 : Math.round(confidence * rawCellScore + (1 - confidence) * allDaysHour.score);
      let sc = n === 0 ? 0 : (n < 5 ? Math.min(64, smoothed) : smoothed);
      const cellVol = Math.round(cell.volume * 100) / 100;
      const topVol = cell.top_token ? Number(cell.top_token.volume || 0) : 0;
      const topShare = cellVol > 0 && topVol > 0 ? Math.min(100, Math.round((topVol / cellVol) * 100)) : 0;
      if (n > 0 && topShare > 70 && med < 150) {
        sc = Math.max(0, sc - 12);
      }
      const gr = sc >= 80 ? 'A+' : (sc >= 65 ? 'A' : (sc >= 50 ? 'B' : (sc >= 35 ? 'C' : 'D')));
      const activeMed = weighted
        ? blendActiveMedian(cell.recActiveVols, cell.oldActiveVols)
        : calcMedian(cell.activeVols);
      const cellGradCount = cell.gradVols.length;
      const gradIsGlobal = cellGradCount < 3;
      const gradVolFee = !gradIsGlobal ? calcMedian(cell.gradVols) : globalGradMedian;
      return {
        dow,
        hour: h,
        utc_hour: utcH,
        launches: n,
        sample_size: n,
        low_sample: n > 0 && n < 3,
        volume: cellVol,
        median_vol: Math.round(med * 100) / 100,
        trimmed_avg_vol: Math.round(trimmed * 100) / 100,
        avg_mcap: n > 0 ? Math.round(cell.mcapSum / n) : 0,
        vol_per_coin: n > 0 ? Math.round(cellVol / n) : 0,
        breakout_rate: br,
        migration_rate: mr,
        migrated: cell.migrated,
        long_stream_rate: n > 0 ? Number(((cell.longStreams / n) * 100).toFixed(1)) : 0,
        raw_score: rawCellScore,
        score: sc,
        grade: gr,
        top_token: cell.top_token,
        top_coin_share_pct: topShare,
        is_outlier_trap: n >= 5 && cellVol > avg24hHourVol * 1.5 && topShare > 65 && sc < 60,
        is_dead_zone: sc < 40 || n === 0,
        totalBreakouts5k: dowAllBreakouts5k[dow][h],
        smallDevBreakouts: dowSmallBreakouts5k[dow][h],
        excludedHeavyDevCount: dowExcludedHeavy[dow][h],
        heavyDevBreakoutSharePct: dowAllBreakouts5k[dow][h] > 0 ? Number(((dowHeavyBreakouts5k[dow][h] / dowAllBreakouts5k[dow][h]) * 100).toFixed(1)) : 0,
        devPumpedTrap: dowAllBreakouts5k[dow][h] >= 2 && ((dowHeavyBreakouts5k[dow][h] / dowAllBreakouts5k[dow][h]) * 100) > 50,
        est_creator_fee_bonding: Math.round(activeMed * 0.003 * 100) / 100,
        est_creator_fee_graduated: Math.round(gradVolFee * 0.0095 * 100) / 100,
        graduated_sample_size: gradIsGlobal ? allGradVols.length : cellGradCount,
        graduated_sample_is_global: gradIsGlobal
      };
    })
  }));

  const todayDowLocal = new Date(now + tzOffsetMin * 60000).getUTCDay();
  const daySummaries = dayHourMatrix.map(row => {
    const nonEmpty = row.hours.filter(x => x.launches > 0);
    const totalLaunches = row.hours.reduce((s, x) => s + x.launches, 0);
    const totalVol = Math.round(row.hours.reduce((s, x) => s + x.volume, 0) * 100) / 100;
    const totalBreakouts = row.hours.reduce((s, x) => s + Math.round((x.breakout_rate / 100) * x.launches), 0);
    const avgScore = nonEmpty.length > 0 ? Math.round(nonEmpty.reduce((s, x) => s + x.score, 0) / nonEmpty.length) : 0;
    const brPct = totalLaunches > 0 ? Number(((totalBreakouts / totalLaunches) * 100).toFixed(1)) : 0;
    const bestHour = [...row.hours].sort((a, b) => b.score - a.score || b.median_vol - a.median_vol)[0] || row.hours[0];
    return { dow: row.dow, day: row.day, launches: totalLaunches, avg_score: avgScore, breakout_rate: brPct, total_volume: totalVol, best_hour: bestHour };
  });
  const activeDays = daySummaries.filter(d => d.launches > 0);
  const bestDay = [...(activeDays.length ? activeDays : daySummaries)].sort((a, b) => b.avg_score - a.avg_score || b.breakout_rate - a.breakout_rate)[0];
  const quietestDay = [...(activeDays.length ? activeDays : daySummaries)].sort((a, b) => a.total_volume - b.total_volume || a.avg_score - b.avg_score)[0];
  const bestDaysRanking = {
    today_dow: todayDowLocal,
    best_day: bestDay,
    quietest_day: quietestDay,
    days: daySummaries
  };

  // Live Meta / Narrative Pulse across breakout tokens (>$10K ATH/MCAP)
  const narrativeDefs = [
    { id: 'ai', name: 'AI & Agents', icon: 'cpu', re: /\b(ai|agent|gpt|llm|bot|claude|neural|mcp|claw|grok|compute|model|agi)\b/i },
    { id: 'gaming', name: 'Gaming & Interactive', icon: 'gamepad-2', re: /\b(game|gaming|play|chess|poker|casino|bet|rpg|minecraft|roblox|steam|speedrun|arcade|quest)\b/i },
    { id: 'irl', name: 'IRL / Cam Challenge', icon: 'video', re: /\b(irl|cam|live|challenge|sleep|eat|gym|walk|dare|stream|marathon|24\/7|studio|vlog|dev)\b/i },
    { id: 'utility', name: 'Trading / Utility', icon: 'terminal', re: /\b(trade|trading|sol|dex|swap|sniper|alpha|chart|tracker|wallet|yield|defi|tool|terminal)\b/i }
  ];
  const narrativeBuckets = {
    ai: { id: 'ai', name: 'AI & Agents', icon: 'cpu', count: 0, volume: 0, aths: [], coins: [] },
    gaming: { id: 'gaming', name: 'Gaming & Interactive', icon: 'gamepad-2', count: 0, volume: 0, aths: [], coins: [] },
    irl: { id: 'irl', name: 'IRL / Cam Challenge', icon: 'video', count: 0, volume: 0, aths: [], coins: [] },
    utility: { id: 'utility', name: 'Trading / Utility', icon: 'terminal', count: 0, volume: 0, aths: [], coins: [] },
    meme: { id: 'meme', name: 'Meme & Culture', icon: 'flame', count: 0, volume: 0, aths: [], coins: [] }
  };
  let totalBreakoutVol = 0;
  for (const c of coins) {
    const peakMc = Math.max(Number(c.ath_market_cap || 0), Number(c.market_cap_usd || 0));
    if (peakMc < 10000) continue;
    const vol = coinVolTf(c);
    totalBreakoutVol += vol;
    const aiCatMap = {
      'AI & Agents': 'ai',
      'Gaming & Interactive': 'gaming',
      'IRL / Cam Challenge': 'irl',
      'Trading / Utility': 'utility',
      'Meme & Culture': 'meme'
    };
    const text = `${c.name || ''} ${c.symbol || ''} ${c.livestream_title || ''} ${c.description || ''}`;
    let matchedId = (c.ai_category && aiCatMap[c.ai_category]) ? aiCatMap[c.ai_category] : 'meme';
    if (!c.ai_category || !aiCatMap[c.ai_category]) {
      for (const def of narrativeDefs) {
        if (def.re.test(text)) {
          matchedId = def.id;
          break;
        }
      }
    }
    narrativeBuckets[matchedId].count++;
    narrativeBuckets[matchedId].volume += vol;
    narrativeBuckets[matchedId].aths.push(peakMc);
    narrativeBuckets[matchedId].coins.push({
      mint: c.mint,
      symbol: c.symbol || '',
      name: c.name || '',
      image_uri: c.image_uri || '',
      ath_mcap_usd: Math.round(peakMc),
      volume_usd: Math.round(vol)
    });
  }
  const narrativePulse = Object.values(narrativeBuckets)
    .map(b => ({
      id: b.id,
      name: b.name,
      icon: b.icon,
      count: b.count,
      volume: Math.round(b.volume * 100) / 100,
      volume_share_pct: totalBreakoutVol > 0 ? Number(((b.volume / totalBreakoutVol) * 100).toFixed(1)) : 0,
      median_ath: Math.round(calcMedian(b.aths)),
      top_coins: [...b.coins].sort((a, b2) => b2.volume_usd - a.volume_usd || b2.ath_mcap_usd - a.ath_mcap_usd).slice(0, 3)
    }))
    .sort((a, b) => b.count - a.count || b.volume - a.volume);

  const winnerDna = {
    graduated_count: graduatedCoins.length,
    stalled_count: stalledCoins.length,
    graduated_median_duration_sec: Math.round(calcMedian(validDurations(graduatedCoins))),
    stalled_median_duration_sec: Math.round(calcMedian(validDurations(stalledCoins))),
    graduated_socials: calcSocialStats(graduatedCoins),
    stalled_socials: calcSocialStats(stalledCoins),
    graduated_median_vol: Math.round(gradMedianVol * 100) / 100,
    graduated_median_ath: Math.round(gradMedianAth),
    stalled_median_vol: Math.round(stalledMedianVol * 100) / 100,
    active_median_vol: Math.round(activeMedianVol * 100) / 100,
    active_p75_vol: Math.round(activeP75Vol * 100) / 100,
    fee_ladder: {
      median_active_usd: Math.round(activeMedianVol * 0.003 * 100) / 100,
      top25_runner_usd: Math.round(activeP75Vol * 0.003 * 100) / 100,
      graduated_pumpswap_usd: Math.round(gradMedianVol * 0.0095 * 100) / 100
    }
  };
  // Chronological Live Timeline buckets (adaptive granularity per timeframe)
  const TIMELINE_CFG = {
    '24h': { bucketMs: 15 * 60 * 1000, maxBuckets: 96, label: '15m' },
    '3d': { bucketMs: 60 * 60 * 1000, maxBuckets: 72, label: '1H' },
    '7d': { bucketMs: 60 * 60 * 1000, maxBuckets: 168, label: '1H' },
    '14d': { bucketMs: 4 * 60 * 60 * 1000, maxBuckets: 84, label: '4H' },
    '1m': { bucketMs: 12 * 60 * 60 * 1000, maxBuckets: 60, label: '12H' },
    '3m': { bucketMs: 24 * 60 * 60 * 1000, maxBuckets: 90, label: '1D' },
    '6m': { bucketMs: 3 * 24 * 60 * 60 * 1000, maxBuckets: 60, label: '3D' },
    '12m': { bucketMs: 7 * 24 * 60 * 60 * 1000, maxBuckets: 53, label: '1W' },
    'all': {
      bucketMs: 7 * 24 * 60 * 60 * 1000,
      maxBuckets: oldestTs > 0 ? Math.min(260, Math.max(12, Math.ceil((now - oldestTs) / (7 * 24 * 60 * 60 * 1000)) + 1)) : 52,
      label: '1W'
    }
  };
  const tlCfg = validDate ? { bucketMs: 15 * 60 * 1000, maxBuckets: 96, label: '15m' } : (TIMELINE_CFG[timeframe] || TIMELINE_CFG.all);
  const bucketMs = tlCfg.bucketMs;
  const maxBuckets = tlCfg.maxBuckets;
  const endBucketTs = validDate ? (dateEndUtc - bucketMs) : (Math.floor(now / bucketMs) * bucketMs);
  const startBucketTs = validDate ? dateStartUtc : (endBucketTs - (maxBuckets - 1) * bucketMs);
  const tlMap = new Map();
  for (let bTs = startBucketTs; bTs <= endBucketTs; bTs += bucketMs) {
    tlMap.set(bTs, { ts: bTs, launches: 0, volume: 0, mcapSum: 0, vols: [], breakouts: 0, migrated: 0, top_token: null, graduations: [] });
  }
  for (const c of coins) {
    const ts = normalizeTsMs(c.created_timestamp);
    if (ts <= 0) continue;
    const bTs = Math.floor(ts / bucketMs) * bucketMs;
    const cell = tlMap.get(bTs);
    if (!cell) continue;
    const vol = coinVolTf(c);
    const peakMc = Math.max(Number(c.ath_market_cap || 0), Number(c.market_cap_usd || 0));
    const isGrad = c.is_migrated === 1;
    cell.launches++;
    cell.volume += vol;
    cell.mcapSum += Number(c.market_cap_usd || 0);
    cell.vols.push(vol);
    if (peakMc >= 10000) cell.breakouts++;
    if (isGrad) {
      cell.migrated++;
      cell.graduations.push({ mint: c.mint, symbol: c.symbol || 'TOKEN', name: c.name || '', volume: Math.round(vol) });
    }
    if (!cell.top_token || vol > cell.top_token.volume) {
      cell.top_token = { mint: c.mint, symbol: c.symbol || 'TOKEN', name: c.name || '', volume: Math.round(vol) };
    }
  }
  const liveTimelineBuckets = Array.from(tlMap.values()).map(b => {
    const med = calcMedian(b.vols);
    const br = b.launches > 0 ? Number(((b.breakouts / b.launches) * 100).toFixed(1)) : 0;
    const mr = b.launches > 0 ? Number(((b.migrated / b.launches) * 100).toFixed(1)) : 0;
    const sc = b.launches === 0 ? 0 : Math.min(100, Math.round((Math.log1p(med) / maxLogMedian) * 40 + Math.min(25, (br / 40) * 25) + Math.min(20, (mr / 25) * 20) + (b.launches >= 3 ? 15 : b.launches * 4)));
    const gr = sc >= 80 ? 'A+' : (sc >= 65 ? 'A' : (sc >= 50 ? 'B' : (sc >= 35 ? 'C' : 'D')));
    return {
      ts: b.ts, launches: b.launches, volume: Math.round(b.volume * 100) / 100, median_vol: Math.round(med * 100) / 100,
      avg_mcap: b.launches > 0 ? Math.round(b.mcapSum / b.launches) : 0, vol_per_coin: b.launches > 0 ? Math.round(b.volume / b.launches) : 0,
      score: sc, grade: gr, breakout_rate: br, migration_rate: mr, top_token: b.top_token, graduations: b.graduations
    };
  });

  let prevPeriodDelta = null;
  if (days !== null && oldestTs > 0 && oldestTs <= (now - 2 * days * 24 * 3600 * 1000)) {
    const windowMs = days * 24 * 3600 * 1000;
    const prevStart = now - 2 * windowMs;
    const prevEnd = now - windowMs;
    const volColExpr = timeframe === '24h'
      ? 'COALESCE(peak_observed_volume, volume_24h_usd, 0)'
      : 'MAX(COALESCE(peak_observed_volume, 0), COALESCE(volume_7d_usd, 0), COALESCE(volume_24h_usd, 0))';
    const prevRow = db.prepare(`
      SELECT COUNT(*) AS cnt, COALESCE(SUM(${volColExpr}), 0) AS vol
      FROM coins
      WHERE (created_timestamp >= ? AND created_timestamp < ?)
         OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ? AND created_timestamp * 1000 < ?)
    `).get(prevStart, prevEnd, prevStart, prevEnd);
    const prevLaunches = Number(prevRow?.cnt || 0);
    const prevVol = Number(prevRow?.vol || 0);
    if (prevLaunches > 0) {
      prevPeriodDelta = {
        launches_pct: Number((((totalCoins - prevLaunches) / prevLaunches) * 100).toFixed(1)),
        volume_pct: prevVol > 0 ? Number((((totalVolumeTimeframe - prevVol) / prevVol) * 100).toFixed(1)) : null,
        prev_launches: prevLaunches,
        prev_volume: Math.round(prevVol * 100) / 100
      };
    }
  }

  const result = {
    timeframe,
    devCohort: normDevCohort,
    devBuyCoveragePct,
    devBuyCheckedCount,
    devBuyTotalCount,
    devCohortFallbackActive,
    coverage,
    ...(weighted ? {
      weighted_meta: {
        recent_window_days: recentWindowDays,
        recent_weight: hasOlderTokens ? 0.6 : 1.0,
        has_older_tokens: hasOlderTokens
      }
    } : {}),
    prev_period_delta: prevPeriodDelta,
    summary: {
      total_launches: totalCoins,
      live_count: globalStats.live_count,
      active_live_count: globalStats.active_live_count,
      new_live_24h: newLive24h,
      global_volume_24h: Math.round(globalStats.total_volume_24h * 100) / 100,
      global_volume_1h: Math.round(globalStats.total_volume_1h * 100) / 100,
      total_volume_24h: Math.round(totalVolume24h * 100) / 100,
      total_volume_timeframe: Math.round(totalVolumeTimeframe * 100) / 100,
      total_volume_1h: Math.round((timeframe === '24h' ? globalStats.total_volume_1h : totalVolume1h) * 100) / 100,
      migrated_count: migratedCount,
      bonding_live_count: bondingLiveCount,
      bonding_ended_count: bondingEndedCount,
      migration_rate_pct: totalCoins > 0 ? Number(((migratedCount / totalCoins) * 100).toFixed(1)) : 0,
      peak_launch_hour: peakLaunchHour,
      peak_launch_count: peakLaunchCount,
      peak_volume_hour: peakVolHour,
      peak_volume_usd: Math.round(peakVolAmount * 100) / 100,
      avg_duration_sec: durationCoinsCount > 0 ? Math.round(totalDurationSec / durationCoinsCount) : 0
    },
    launch_calculator: launchCalculator,
    live_timeline: {
      bucket_ms: bucketMs,
      granularity_label: tlCfg.label,
      buckets: liveTimelineBuckets
    },
    tz_offset_min: tzOffsetMin,
    date: validDate || null,
    day_hour_matrix: dayHourMatrix,
    best_days_ranking: bestDaysRanking,
    winner_dna: winnerDna,
    narrative_pulse: narrativePulse,
    hourly_launches: hourlyLaunches,
    hourly_volume: hourlyVolume.map(v => Math.round(v * 100) / 100),
    hourly_avg_mcap: hourlyAvgMcap,
    hourly_vol_per_coin: hourlyVolPerCoin,
    hourly_top_tokens: hourlyTopTokens,
    peak_hours_ranking: peakHoursRanking,
    trading_sessions: tradingSessions,
    migration_breakdown: {
      migrated: migratedCount,
      bonding_live: bondingLiveCount,
      bonding_ended: bondingEndedCount
    },
    mcap_tiers: mcapTiers,
    duration_stats: Object.entries(durationBuckets).map(([bucket, data]) => ({
      bucket,
      count: data.count,
      total_volume: Math.round(data.totalVol * 100) / 100,
      avg_volume: data.count > 0 ? Math.round(data.totalVol / data.count) : 0
    })),
    leaderboard: {
      top_volume: sortedByVol,
      top_gainers: sortedByGain,
      top_migrated: topMigrated
    }
  };
  if (useCache) {
    if (ANALYTICS_CACHE.size >= 32) {
      const firstKey = ANALYTICS_CACHE.keys().next().value;
      if (firstKey) ANALYTICS_CACHE.delete(firstKey);
    }
    ANALYTICS_CACHE.set(cacheKey, { ts: now, data: result });
  }
  return result;
}

/**
 * Computes real-time "Is It Safe Now?" Launch Readiness (0-100) strictly from tracked DB + live macro.
 * Weights: Fresh Launch Survival (30) + Live Vol vs Hourly Baseline (25) + Macro/SOL (25) + Crowding (20).
 */
export function getLaunchReadiness({ solPrice = 0, solChange24h = 0, fearAndGreed = null, now = Date.now(), lookback = undefined, horizonHours = undefined, tz = undefined, devCohort = 'small', compact = undefined } = {}) {
  const normDevCohort = normalizeDevCohort(devCohort);
  const isCompact = compact === true || compact === '1' || compact === 'true' || (compact !== false && compact !== '0' && compact !== 'false' && lookback !== undefined && horizonHours !== undefined);
  const cutoff4h = now - 4 * 3600 * 1000;
  const cutoff12h = now - 12 * 3600 * 1000;
  const cutoff24h = now - 24 * 3600 * 1000;
  const cutoff7d = now - 7 * 24 * 3600 * 1000;

  const mapLaunchItem = (c) => {
    const mcap = Number(c.market_cap_usd || 0);
    const ath = Number(c.ath_market_cap || 0);
    const peakMc = Math.max(mcap, ath);
    const vol = Math.max(Number(c.volume_24h_usd || 0), Number(c.volume_1h_usd || 0));
    const tsMs = normalizeTsMs(c.created_timestamp);
    const bp = calcBondingProgress(c, solPrice || latestSolPriceUsd);
    const isGrad = bp.graduated;
    const rawBondPct = bp.progressPct;
return {
      mint: c.mint,
      symbol: c.symbol || '???',
      name: c.name || '',
      image_uri: c.image_uri || '',
      is_currently_live: c.is_currently_live === 1,
      is_migrated: isGrad,
      bonding_pct: rawBondPct,
      age_min: tsMs > 0 ? Math.max(0, Math.round((now - tsMs) / 60000)) : 0,
      mcap_usd: Math.round(mcap),
      ath_mcap_usd: Math.round(ath),
      peak_mcap_usd: Math.round(peakMc),
      vol_usd: Math.round(vol),
      vol_1h_usd: (tsMs > 0 && (now - tsMs) > 3600000 && Math.round(Number(c.volume_1h_usd || 0)) >= Math.round(vol)) ? 0 : Math.round(Number(c.volume_1h_usd || 0)),
      num_participants: Number(c.num_participants || 0),
      social_twitter: c.social_twitter || null,
      social_telegram: c.social_telegram || null,
      social_website: c.social_website || null,
      devInitialBuySol: c.dev_initial_buy_sol !== null && c.dev_initial_buy_sol !== undefined ? Number(c.dev_initial_buy_sol) : null,
      devBuyTier: c.dev_buy_tier || classifyDevBuyTier(c.dev_initial_buy_sol),
      devTotalBuySol: c.dev_total_buy_sol !== null && c.dev_total_buy_sol !== undefined ? Number(c.dev_total_buy_sol) : null,
      devTotalSellSol: c.dev_total_sell_sol !== null && c.dev_total_sell_sol !== undefined ? Number(c.dev_total_sell_sol) : null,
      devPnlSol: c.dev_pnl_sol !== null && c.dev_pnl_sol !== undefined ? Number(c.dev_pnl_sol) : null,
      devTradeStatus: c.dev_trade_status || null,
      survived: peakMc >= 5000 && vol >= 500
    };
  };

  // 1. Runner Velocity & Hit Rate (30 pts)
  const cutoff2h = now - 2 * 3600 * 1000;
  const freshCoins = db.prepare(`
    SELECT mint, symbol, name, image_uri, creator, is_currently_live, is_migrated, market_cap_usd, ath_market_cap, volume_24h_usd, volume_1h_usd, created_timestamp,
           num_participants, social_twitter, social_telegram, social_website, dev_initial_buy_sol, dev_buy_tier,
           dev_total_buy_sol, dev_total_sell_sol, dev_pnl_sol, dev_trade_status
    FROM coins
    WHERE created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?)
    ORDER BY created_timestamp ASC
  `).all(cutoff4h, cutoff4h);

  const devCountsMap = new Map();
  for (const r of db.prepare("SELECT creator, COUNT(*) as cnt FROM coins WHERE creator IS NOT NULL AND TRIM(creator) != '' GROUP BY creator").all()) {
    devCountsMap.set(r.creator, Number(r.cnt || 0));
  }

  const pulse12hCoinsAll = db.prepare(`
    SELECT mint, symbol, name, image_uri, creator, is_currently_live, is_migrated, market_cap_usd, ath_market_cap, volume_24h_usd, volume_1h_usd, created_timestamp,
           num_participants, social_twitter, social_telegram, social_website, dev_initial_buy_sol, dev_buy_tier,
           dev_total_buy_sol, dev_total_sell_sol, dev_pnl_sol, dev_trade_status
    FROM coins
    WHERE created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?)
    ORDER BY (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) ASC
  `).all(cutoff12h, cutoff12h);

  const pulseLast10Coins = db.prepare(`
    SELECT mint, symbol, name, image_uri, creator, is_currently_live, is_migrated, market_cap_usd, ath_market_cap, volume_24h_usd, volume_1h_usd, created_timestamp,
           num_participants, social_twitter, social_telegram, social_website, dev_initial_buy_sol, dev_buy_tier,
           dev_total_buy_sol, dev_total_sell_sol, dev_pnl_sol, dev_trade_status
    FROM coins
    ORDER BY (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) DESC
    LIMIT 10
  `).all();

  const freshLaunchesDetail = freshCoins.map(mapLaunchItem);
  const pulse12hDetailAll = pulse12hCoinsAll.map(mapLaunchItem);
  const pulseLast10Detail = pulseLast10Coins.map(mapLaunchItem);

  const freshCheckedCount = freshCoins.filter(c => c.dev_initial_buy_sol !== null && c.dev_initial_buy_sol !== undefined).length;
  const freshCoveragePct = freshCoins.length > 0 ? Number(((freshCheckedCount / freshCoins.length) * 100).toFixed(1)) : 0;
  const freshFallbackActive = normDevCohort !== 'all' && (freshCoins.length === 0 || freshCoveragePct < 10);
  const cohortFreshPairs = freshLaunchesDetail
    .map((item, idx) => ({ item, raw: freshCoins[idx] }))
    .filter(({ raw }) => freshFallbackActive || normDevCohort === 'all' || matchesDevCohort(raw, normDevCohort));

  let survivalCount = 0;
  let survival10kCount = 0;
  let velocityBonus = 0;
  let repeatDevCount = 0;
  const matureSampleCount = cohortFreshPairs.filter(({ item }) => item.age_min >= 15).length;

  for (const { item, raw } of cohortFreshPairs) {
    const devCnt = raw?.creator ? (devCountsMap.get(raw.creator) || 1) : 1;
    if (devCnt >= 5) repeatDevCount++;

    const ageGateOk = matureSampleCount >= 4 ? item.age_min >= 15 : true;
    if (item.survived && ageGateOk) survivalCount++;
    if (item.peak_mcap_usd >= 10000 && item.vol_usd >= 500) {
      survival10kCount++;
      if (item.age_min <= 120) {
        velocityBonus += item.peak_mcap_usd >= 25000 ? 4 : 2;
      }
    }
  }
  const freshTotalPassed = freshLaunchesDetail.filter(i => i.survived).length;
  const freshSmallPassed = freshLaunchesDetail.filter((i, idx) => i.survived && matchesDevCohort(freshCoins[idx], 'small')).length;
  const freshMicroPassed = freshLaunchesDetail.filter((i, idx) => i.survived && matchesDevCohort(freshCoins[idx], 'micro')).length;
  const pulse12hPassed = pulse12hDetailAll.filter(i => i.survived).length;
  const pulse12hSmallPassed = pulse12hDetailAll.filter((i, idx) => i.survived && matchesDevCohort(pulse12hCoinsAll[idx], 'small')).length;
  const pulse12hMicroPassed = pulse12hDetailAll.filter((i, idx) => i.survived && matchesDevCohort(pulse12hCoinsAll[idx], 'micro')).length;

  let survivalScore = 0;
  let survivalStatus = 'warn';
  let survivalText = 'Insufficient fresh launches (<4h)';
  if (cohortFreshPairs.length > 0) {
    const denom = matureSampleCount >= 4 ? matureSampleCount : cohortFreshPairs.length;
    const rate = survivalCount / Math.max(1, denom);
    const repeatShare = repeatDevCount / cohortFreshPairs.length;
    const spamPenalty = repeatShare >= 0.4 ? Math.min(5, Math.round((repeatShare - 0.35) * 10)) : 0;
    survivalScore = Math.max(0, Math.min(30, Math.round(rate * 28) + Math.min(8, velocityBonus) - spamPenalty));
    survivalStatus = survivalScore >= 18 ? 'ok' : (survivalScore >= 10 ? 'warn' : 'bad');
    const cohortTag = freshFallbackActive || normDevCohort === 'all' ? '' : ` (${normDevCohort})`;
    survivalText = `${survivalCount}/${denom} >$5K${cohortTag} · ${survival10kCount} hit >$10K`;
  }

  // 2. Breadth-Adjusted Live Flow (25 pts) — excludes #1 single highest-volume outlier coin
  const live1hStats = getLive1hStats(now);
  const liveVol1h = live1hStats.total;
  const trimmedVol1h = live1hStats.trimmedTotal;
  const live1hCount = live1hStats.count;

  const baselineRow = db.prepare(`
    SELECT
      COALESCE(SUM(MAX(COALESCE(volume_7d_usd, 0), COALESCE(volume_24h_usd, 0))), 0) as sum_7d,
      COUNT(DISTINCT strftime('%Y-%m-%d', (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) / 1000, 'unixepoch')) as days
    FROM coins
    WHERE created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?)
  `).get(cutoff7d, cutoff7d);
  const distinctDays = Number(baselineRow?.days || 0);
  const baseline1hUsd = distinctDays >= 3 ? (Number(baselineRow?.sum_7d || 0) / (distinctDays * 24)) : 0;

  const fmtShortUsd = (v) => {
    if (v >= 1000000) return `$${(v / 1000000).toFixed(2)}M`;
    if (v >= 1000) return `$${(v / 1000).toFixed(1)}K`;
    return `$${Math.round(v)}`;
  };

  let volScore = 12;
  let volStatus = 'warn';
  let volText = `Trimmed 1H: ${fmtShortUsd(trimmedVol1h)} (building 7D avg)`;
  if (distinctDays >= 3 && baseline1hUsd >= 250) {
    const ratio = trimmedVol1h / baseline1hUsd;
    const rawDiffPct = Math.round((ratio - 1) * 100);
    const clampedDiff = Math.max(-95, Math.min(300, rawDiffPct));
    const diffStr = rawDiffPct > 300 ? '+300%+' : `${clampedDiff >= 0 ? '+' : ''}${clampedDiff}%`;
    const vsStr = `Trimmed 1H: ${fmtShortUsd(trimmedVol1h)} vs ${fmtShortUsd(baseline1hUsd)} (${diffStr})`;
    if (ratio >= 1.1) {
      volScore = 25;
      volStatus = 'ok';
      volText = vsStr;
    } else if (ratio >= 0.85) {
      volScore = 20;
      volStatus = 'ok';
      volText = vsStr;
    } else if (ratio >= 0.65) {
      volScore = 14;
      volStatus = 'warn';
      volText = vsStr;
    } else {
      volScore = Math.max(0, Math.round(ratio * 16));
      volStatus = 'bad';
      volText = vsStr;
    }
  } else if (trimmedVol1h <= 0) {
    volScore = 0;
    volStatus = 'bad';
    volText = 'Trimmed 1H: $0 (no broad flow)';
  }

  // 3. Memecoin Heat & SOL Stability (25 pts) — no BTC Fear & Greed hard cap
  const rawSolChg = Number(solChange24h || 0);
  const solChg = Math.abs(rawSolChg) < 0.05 ? 0 : rawSolChg;
  const fngVal = fearAndGreed && fearAndGreed.value !== undefined && fearAndGreed.value !== null
    ? Number(fearAndGreed.value)
    : null;

  let solPts = 10;
  if (solChg >= -1.5 && solChg <= 3.5) solPts = 15;
  else if (solChg > 3.5) solPts = 13;
  else if (solChg >= -4.0) solPts = 10;
  else if (solChg >= -7.0) solPts = 5;
  else solPts = 1;

  const rotationRow = db.prepare(`
    SELECT COUNT(DISTINCT mint) as cnt
    FROM coins
    WHERE (created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?) OR last_seen_live_at >= ?)
      AND MAX(COALESCE(market_cap_usd, 0), COALESCE(ath_market_cap, 0)) >= 10000
  `).get(cutoff2h, cutoff2h, cutoff2h);
  const rotation10kCount = Number(rotationRow?.cnt || 0);
  let rotationPts = 0;
  if (rotation10kCount >= 5) rotationPts = 10;
  else if (rotation10kCount >= 3) rotationPts = 8;
  else if (rotation10kCount >= 2) rotationPts = 6;
  else if (rotation10kCount >= 1) rotationPts = 3;

  const macroScore = Math.min(25, solPts + rotationPts);
  const isExtremeFear = false;
  const solSign = solChg > 0 ? '+' : '';
  const solFmt = solChg === 0 ? '0.0%' : `${solSign}${solChg.toFixed(1)}%`;
  let macroStatus = macroScore >= 18 ? 'ok' : (macroScore >= 11 ? 'warn' : 'bad');
  const macroText = `SOL ${solFmt} · ${rotation10kCount} runners >$10K (2H)${fngVal !== null ? ` · F&G ${fngVal}` : ''}`;

  // 4. Attention-to-Capital Ratio (20 pts) — non-spam active live streams vs trimmed 1H flow
  const stats = getStats(now);
  const activeStreams = stats.active_live_count;
  const totalLiveStreams = stats.live_count;
  const liveRowsForRatio = db.prepare(`
    SELECT mint, creator, is_currently_live, num_participants, last_seen_live_at, created_timestamp, volume_24h_usd, volume_1h_usd
    FROM coins WHERE is_currently_live = 1
  `).all();
  let cleanActiveStreams = 0;
  for (const r of liveRowsForRatio) {
    if (isZombieLiveStream(r, now)) continue;
    const devCnt = r.creator ? (devCountsMap.get(r.creator) || 1) : 1;
    if (devCnt >= 5) continue;
    cleanActiveStreams++;
  }
  const effectiveStreams = cleanActiveStreams > 0 ? cleanActiveStreams : activeStreams;
  const flowPerStream = effectiveStreams > 0 ? (trimmedVol1h / effectiveStreams) : 0;

  let crowdScore = 0;
  let crowdStatus = 'bad';
  if (effectiveStreams === 0) {
    crowdScore = 4;
    crowdStatus = 'bad';
  } else if (flowPerStream >= 2500) {
    crowdScore = 20;
    crowdStatus = 'ok';
  } else if (flowPerStream >= 1200) {
    crowdScore = 16;
    crowdStatus = 'ok';
  } else if (flowPerStream >= 500) {
    crowdScore = 12;
    crowdStatus = 'warn';
  } else if (flowPerStream >= 150) {
    crowdScore = 8;
    crowdStatus = 'warn';
  } else {
    crowdScore = 4;
    crowdStatus = 'bad';
  }
  const crowdText = `${fmtShortUsd(flowPerStream)}/stream across ${effectiveStreams} clean live`;

  const rawScore = survivalScore + volScore + macroScore + crowdScore;
  const score = Math.max(0, Math.min(100, rawScore));

  let verdict = 'WAIT';
  let verdictLabel = 'Wait — Unfavorable Conditions';
  let takeaway = 'Hold off on launching; fresh runner velocity or broad 1H flow is weak.';
  if (score >= 75) {
    verdict = 'SAFE';
    verdictLabel = 'Safe to Launch';
    takeaway = 'Strong runner velocity, broad 1H capital flow, and clean trench rotation support launching now.';
  } else if (score >= 45) {
    verdict = 'CAUTION';
    verdictLabel = 'Caution — Mixed Conditions';
    takeaway = 'Mixed runner velocity and flow per stream; consider timing your launch for the next high-probability window.';
  }

  // Pre-Window 30m Momentum Delta (Last 30m vs Prior 30m)
  const cut30m = now - 30 * 60 * 1000;
  const cut60m = now - 60 * 60 * 1000;
  const m30Row = db.prepare(`
    SELECT COUNT(*) as c, COALESCE(SUM(volume_1h_usd), 0) as v
    FROM coins WHERE created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?)
  `).get(cut30m, cut30m);
  const p30Row = db.prepare(`
    SELECT COUNT(*) as c, COALESCE(SUM(volume_1h_usd), 0) as v
    FROM coins WHERE (created_timestamp >= ? AND created_timestamp < ?)
       OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ? AND created_timestamp * 1000 < ?)
  `).get(cut60m, cut30m, cut60m, cut30m);
  const volLast30m = Math.round(Number(m30Row?.v || 0));
  const volPrior30m = Math.round(Number(p30Row?.v || 0));
  const momDeltaPct = volPrior30m > 0
    ? Math.max(-95, Math.min(300, Math.round(((volLast30m / volPrior30m) - 1) * 100)))
    : (volLast30m > 0 ? 100 : 0);
  const momLabel = volPrior30m === 0 && volLast30m === 0
    ? '→ Quiet lead-in (0 launches in last 60m)'
    : (momDeltaPct >= 10 ? `↑ Volume building +${momDeltaPct}% into window` : (momDeltaPct <= -15 ? `↓ Quiet lead-in (${momDeltaPct}% vs prior 30m)` : `→ Steady lead-in (${momDeltaPct >= 0 ? '+' : ''}${momDeltaPct}%)`));

  // Next High-Probability Window (chronologically nearest A or B+ >= 60) AND Best Window Today
  const analyticsAll = getAnalytics('all', now, { devCohort: normDevCohort });
  const matrix = analyticsAll.launch_calculator?.hourly_matrix || [];
  const dNow = new Date(now);
  const curH = dNow.getUTCHours();
  const curM = dNow.getUTCMinutes();

  const goodHours = matrix.filter(m => m.score >= 60 && m.sample_size > 0);
  const pool = goodHours.length > 0 ? goodHours : [analyticsAll.launch_calculator?.best_overall].filter(Boolean);

  const calcMinsUntil = (hourUtc) => {
    let diffH = hourUtc - curH;
    let diffM = -curM;
    if (diffM < 0) { diffM += 60; diffH -= 1; }
    if (diffH < 0) diffH += 24;
    return diffH * 60 + diffM;
  };

  let nextWin = pool[0] || null;
  let minWaitMins = Infinity;
  for (const cand of pool) {
    const totalM = calcMinsUntil(cand.hour);
    if (totalM < minWaitMins) {
      minWaitMins = totalM;
      nextWin = cand;
    }
  }
  const bestToday = analyticsAll.launch_calculator?.best_overall || nextWin;
  const bestTodayMins = bestToday ? calcMinsUntil(bestToday.hour) : 0;

  // Unlock Checklist: exact 1-2 missing thresholds to move up a tier
  const unlockChecklist = [];
  if (survivalCount < 2) {
    unlockChecklist.push(`Need ≥2 fresh launches >$5K MCAP & $500+ vol (currently ${survivalCount}/${freshLaunchesDetail.length})`);
  }
  if (distinctDays >= 3 && baseline1hUsd >= 250 && liveVol1h < baseline1hUsd * 0.85) {
    unlockChecklist.push(`Need Live 1H vol ≥ ${fmtShortUsd(Math.round(baseline1hUsd * 0.85))} (currently ${fmtShortUsd(liveVol1h)})`);
  }
  if (isExtremeFear && unlockChecklist.length < 2) {
    unlockChecklist.push(`Extreme Fear (${fngVal}) caps score ≤68 — wait for peak liquidity window`);
  }
  if (activeStreams > 45 && unlockChecklist.length < 2) {
    unlockChecklist.push(`Need front-page crowding < 45 active streams (currently ${activeStreams})`);
  }

  // Persist hourly readiness snapshot in SQLite and load last 8 hours
  const hourBucketTs = Math.floor(now / 3600000) * 3600000;
  try {
    db.prepare(`INSERT OR REPLACE INTO readiness_snapshots (timestamp, score, verdict) VALUES (?, ?, ?)`)
      .run(hourBucketTs, score, verdict);
  } catch {}
  const persistedSnaps = db.prepare(`
    SELECT timestamp, score, verdict FROM readiness_snapshots
    WHERE timestamp >= ?
    ORDER BY timestamp ASC
    LIMIT 8
  `).all(hourBucketTs - 7 * 3600000);
  const snapByHour = new Map(persistedSnaps.map(s => [Number(s.timestamp), Number(s.score)]));

  // Readiness Trend (last 8 hours: persisted SQLite snapshots first, hourly survival fallback for missing hours)
  const trendPoints = [];
  for (let hBack = 7; hBack >= 0; hBack--) {
    const pointTs = hourBucketTs - hBack * 3600 * 1000;
    if (hBack === 0) {
      trendPoints.push({ offset_h: 0, timestamp: now, score });
      continue;
    }
    if (snapByHour.has(pointTs)) {
      trendPoints.push({ offset_h: -hBack, timestamp: pointTs, score: snapByHour.get(pointTs) });
      continue;
    }
    const wEnd = pointTs + 3600 * 1000;
    const wStart = wEnd - 4 * 3600 * 1000;
    const wCoins = db.prepare(`
      SELECT market_cap_usd, ath_market_cap, volume_24h_usd, volume_1h_usd
      FROM coins
      WHERE (created_timestamp >= ? AND created_timestamp < ?)
         OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ? AND created_timestamp * 1000 < ?)
    `).all(wStart, wEnd, wStart, wEnd);
    let wSurv = 0;
    for (const wc of wCoins) {
      if (Math.max(Number(wc.market_cap_usd || 0), Number(wc.ath_market_cap || 0)) >= 5000 && Math.max(Number(wc.volume_24h_usd || 0), Number(wc.volume_1h_usd || 0)) >= 500) {
        wSurv++;
      }
    }
    const wSurvPts = wCoins.length > 0 ? Math.min(30, Math.round((wSurv / wCoins.length) * 35)) : 0;
    const approxScore = Math.max(0, Math.min(isExtremeFear ? 68 : 100, wSurvPts + volScore + macroScore + crowdScore));
    trendPoints.push({ offset_h: -hBack, timestamp: pointTs, score: approxScore });
  }
  const prevAvg = trendPoints.slice(0, 6).reduce((a, b) => a + b.score, 0) / 6;
  const deltaTrend = score - prevAvg;
  const trendDirection = deltaTrend >= 5 ? 'up' : (deltaTrend <= -5 ? 'down' : 'flat');
  const trendLabel = trendDirection === 'up' ? '↑ Warming Up' : (trendDirection === 'down' ? '↓ Cooling Off' : '→ Flat');

  // Active Rivals Right Now (Top 5 live streams by recent volume)
  const classifyNarrative = (c) => {
    if (c.ai_category && String(c.ai_category).trim()) return String(c.ai_category).trim();
    const text = `${c.name || ''} ${c.symbol || ''} ${c.livestream_title || ''} ${c.description || ''}`;
    if (/\b(ai|agent|gpt|llm|bot|claude|neural|mcp|claw|grok|compute|model|agi)\b/i.test(text)) return 'AI & Agents';
    if (/\b(game|gaming|play|chess|poker|casino|bet|rpg|minecraft|roblox|steam|speedrun|arcade|quest)\b/i.test(text)) return 'Gaming';
    if (/\b(irl|cam|live|challenge|sleep|eat|gym|walk|dare|stream|marathon|24\/7|studio|vlog|dev)\b/i.test(text)) return 'IRL / Cam';
    if (/\b(trade|trading|sol|dex|swap|sniper|alpha|chart|tracker|wallet|yield|defi|tool|terminal)\b/i.test(text)) return 'Utility';
    return 'Meme';
  };
  const liveCandidates = db.prepare(`
    SELECT mint, symbol, name, livestream_title, description, ai_category, created_timestamp, first_seen_live_at, last_seen_live_at,
           is_currently_live, volume_1h_usd, volume_24h_usd, num_participants, market_cap_usd, dev_initial_buy_sol, dev_buy_tier,
           dev_total_buy_sol, dev_total_sell_sol, dev_pnl_sol, dev_trade_status
    FROM coins WHERE is_currently_live = 1
  `).all();
  const activeRivals = liveCandidates
    .filter(c => isActiveLiveStream(c, now, { requireTradingVolume: false }))
    .map(c => {
      const v1h = Math.round(Number(c.volume_1h_usd || 0) * 100) / 100;
      const v24h = Math.round(Number(c.volume_24h_usd || 0) * 100) / 100;
      const recentVol = Math.max(v1h, v24h);
      const viewers = Math.max(0, Number(c.num_participants || 0));
      const startMs = normalizeTsMs(c.first_seen_live_at) || normalizeTsMs(c.created_timestamp) || now;
return {
        mint: c.mint,
        symbol: c.symbol || '',
        name: c.name || '',
        narrative: classifyNarrative(c),
        vol_1h_usd: v1h,
        vol_24h_usd: v24h,
        age_min: Math.max(1, Math.round((now - startMs) / 60000)),
        num_participants: viewers,
        vol_per_viewer: viewers > 0 ? Math.round((recentVol / viewers) * 100) / 100 : Math.round(recentVol),
        is_whale: recentVol >= 15000,
        devInitialBuySol: c.dev_initial_buy_sol !== null && c.dev_initial_buy_sol !== undefined ? Number(c.dev_initial_buy_sol) : null,
        devBuyTier: c.dev_buy_tier || classifyDevBuyTier(c.dev_initial_buy_sol),
        devTotalBuySol: c.dev_total_buy_sol !== null && c.dev_total_buy_sol !== undefined ? Number(c.dev_total_buy_sol) : null,
        devTotalSellSol: c.dev_total_sell_sol !== null && c.dev_total_sell_sol !== undefined ? Number(c.dev_total_sell_sol) : null,
        devPnlSol: c.dev_pnl_sol !== null && c.dev_pnl_sol !== undefined ? Number(c.dev_pnl_sol) : null,
        devTradeStatus: c.dev_trade_status || null
      };
    })
    .sort((a, b) => Math.max(b.vol_1h_usd, b.vol_24h_usd) - Math.max(a.vol_1h_usd, a.vol_24h_usd))
    .slice(0, 5);

  const selectPulseItems = (list, maxBars = 36) => {
    if (list.length <= maxBars) return list;
    const winners = list.filter(x => x.survived);
    const stalled = list.filter(x => !x.survived);
    const keepStalled = Math.max(0, maxBars - winners.length);
    const kept = [...winners, ...stalled.slice(-keepStalled)];
    return kept.sort((a, b) => b.age_min - a.age_min);
  };
return {
    score,
    verdict,
    verdict_label: verdictLabel,
    takeaway,
    capped_by_extreme_fear: false,
    updated_at: now,
    all_time_grad_social_pct: analyticsAll.winner_dna?.graduated_socials?.any_social_pct ?? 0,
    unlock_checklist: unlockChecklist.slice(0, 2),
    readiness_trend: {
      direction: trendDirection,
      label: trendLabel,
      points: trendPoints
    },
    signals: [
      { key: 'survival', label: 'Fresh Launch Survival', score: survivalScore, max: 30, status: survivalStatus, text: survivalText, meta: { fresh_count: freshCoins.length, gt_5k: survivalCount, gt_10k: survival10kCount } },
      { key: 'volume', label: 'Live Vol vs Baseline', score: volScore, max: 25, status: volStatus, text: volText, meta: { live_1h_usd: Math.round(liveVol1h), live_1h_count: live1hCount, baseline_1h_usd: Math.round(baseline1hUsd), distinct_days: distinctDays } },
      { key: 'macro', label: 'Macro & SOL Stability', score: macroScore, max: 25, status: macroStatus, text: macroText, meta: { sol_price: solPrice, sol_change_24h: solChg, fear_and_greed: fngVal } },
      { key: 'crowding', label: 'Front-Page Crowding', score: crowdScore, max: 20, status: crowdStatus, text: crowdText, meta: { active_live_streams: activeStreams, total_live_streams: totalLiveStreams } }
    ],
    fresh_4h_total: freshLaunchesDetail.length,
    fresh_4h_passed: freshTotalPassed,
    fresh_4h_cohort_total: cohortFreshPairs.length,
    fresh_4h_cohort_passed: survivalCount,
    fresh_4h_small_passed: freshSmallPassed,
    fresh_4h_micro_passed: freshMicroPassed,
    pulse_12h_total: pulse12hDetailAll.length,
    pulse_12h_passed: pulse12hPassed,
    pulse_12h_small_passed: pulse12hSmallPassed,
    pulse_12h_micro_passed: pulse12hMicroPassed,
    devCohort: normDevCohort,
    devBuyCoveragePct: freshCoveragePct,
    devCohortFallbackActive: freshFallbackActive,
    ...(isCompact ? {} : {
      fresh_launches: selectPulseItems(freshLaunchesDetail, 36),
      pulse_12h: selectPulseItems(pulse12hDetailAll, 36),
      pulse_last10: pulseLast10Detail
    }),
    momentum_30m: {
      launches_last_30m: Number(m30Row?.c || 0),
      launches_prior_30m: Number(p30Row?.c || 0),
      vol_last_30m: volLast30m,
      vol_prior_30m: volPrior30m,
      vol_delta_pct: momDeltaPct,
      label: momLabel
    },
    next_window: nextWin ? {
      hour_utc: nextWin.hour,
      score: nextWin.score,
      grade: nextWin.grade,
      migration_rate: nextWin.migration_rate,
      breakout_rate: nextWin.breakout_rate,
      median_vol: nextWin.median_vol,
      est_creator_fee_usd: nextWin.est_creator_fee_usd,
      minutes_until: Number.isFinite(minWaitMins) ? minWaitMins : 0
    } : null,
    best_window_today: bestToday ? {
      hour_utc: bestToday.hour,
      score: bestToday.score,
      grade: bestToday.grade,
      migration_rate: bestToday.migration_rate,
      breakout_rate: bestToday.breakout_rate,
      median_vol: bestToday.median_vol,
      est_creator_fee_usd: bestToday.est_creator_fee_usd,
      minutes_until: Number.isFinite(bestTodayMins) ? bestTodayMins : 0
    } : null,
    active_rivals: activeRivals,
    ...buildLaunchReadinessForecastExtras({ lookback, horizonHours, tz, now, devCohort: normDevCohort })
  };
}

function buildForecastSlotRecords({ analyticsAll, count, tz, tzOffsetMin, sampleDays, now }) {
  const dNow = new Date(now);
  const hourBucketStartMs = Math.floor(now / 3600000) * 3600000;
  const startOffset = dNow.getUTCMinutes() === 0 ? 0 : 1;
  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const allHourlyMatrix = analyticsAll.launch_calculator?.hourly_matrix || [];
  const slots = [];
  for (let i = 0; i < count; i++) {
    const slotMs = hourBucketStartMs + (startOffset + i) * 3600000;
    const slotDate = new Date(slotMs);
    const slotUtcH = slotDate.getUTCHours();
    const localDate = new Date(slotMs + tzOffsetMin * 60000);
    const slotLocalDow = localDate.getUTCDay();
    const slotLocalH = localDate.getUTCHours();
    const allCell = allHourlyMatrix.find(m => m.hour === slotUtcH) || null;
    const dayCell = analyticsAll.day_hour_matrix?.[slotLocalDow]?.hours?.[slotLocalH] || null;
    const useDay = Boolean(dayCell && Number(dayCell.launches || 0) >= 5);
    const src = useDay ? dayCell : (allCell || dayCell || {});
    const feeVal = useDay
      ? (Number(dayCell.migration_rate || 0) >= 20 ? Number(dayCell.est_creator_fee_graduated || 0) : Number(dayCell.est_creator_fee_bonding || 0))
      : Number(allCell?.est_creator_fee_usd ?? 0);
    slots.push({
      slotIso: slotDate.toISOString(),
      weekday: dayNames[slotLocalDow],
      localHour: slotLocalH,
      localLabel: formatHourLabelInTz(slotMs, tz),
      utcHour: slotUtcH,
      score: Number(useDay ? (dayCell.score || 0) : (allCell?.score || 0)),
      grade: useDay ? (dayCell.grade || 'D') : (allCell?.grade || 'D'),
      dayAwareScore: Number(dayCell?.score ?? 0),
      dayAwareGrade: dayCell?.grade || 'D',
      allDaysScore: Number(allCell?.score ?? 0),
      allDaysGrade: allCell?.grade || 'D',
      sampleSize: Number(dayCell?.launches ?? 0),
      medianVolUsd: Math.round(Number(src.median_vol || 0) * 100) / 100,
      breakoutRatePct: Number(src.breakout_rate || 0),
      graduationRatePct: Number(src.migration_rate || 0),
      avgLaunchesPerHour: Number((Number(allCell?.launches || 0) / sampleDays).toFixed(1)),
      outlierTrap: Boolean(allCell?.is_outlier_trap || dayCell?.is_outlier_trap),
      devPumpedTrap: Boolean(allCell?.devPumpedTrap || dayCell?.devPumpedTrap),
      isDeadZone: Boolean(useDay ? dayCell.is_dead_zone : (allCell?.is_dead_zone ?? dayCell?.is_dead_zone ?? true)),
      estCreatorFeeBonding: Math.round(Number(src.est_creator_fee_bonding ?? 0) * 100) / 100,
      estCreatorFeeGraduated: Math.round(Number(src.est_creator_fee_graduated ?? 0) * 100) / 100,
      estCreatorFeeMedianUsd: Math.round(feeVal * 100) / 100
    });
  }
  return slots;
}

function buildLaunchReadinessForecastExtras({ lookback, horizonHours, tz, now, devCohort = 'small' }) {
  if (lookback === undefined && horizonHours === undefined) return {};
  const normLookback = normalizeLookback(lookback);
  const parsedH = parseInt(horizonHours, 10);
  const normHorizon = Number.isFinite(parsedH) ? Math.max(4, Math.min(72, parsedH)) : 24;
  const validTz = validateTimezone(tz || 'Asia/Dubai', 'Asia/Dubai');
  const tzOffsetMin = getTzOffsetMinutes(validTz, now);
  const lbDays = normLookback === '7d' ? 7 : (normLookback === '14d' ? 14 : (normLookback === '30d' ? 30 : null));
  const forecastAnalytics = normLookback === 'weighted'
    ? getAnalytics('all', now, { tzOffsetMin, weighted: true, devCohort })
    : getAnalytics(normLookback, now, { tzOffsetMin, devCohort });

  const covDaysRaw = Number(forecastAnalytics.coverage?.coverage_days || 0);
  const daysCovered = lbDays !== null
    ? Number(Math.min(lbDays, covDaysRaw).toFixed(1))
    : Number(covDaysRaw.toFixed(1));
  const data_window = {
    lookback: normLookback,
    days_covered: daysCovered,
    sample_tokens: Number(forecastAnalytics.summary?.total_launches || 0),
    recent_window_days: normLookback === 'weighted' ? forecastAnalytics.weighted_meta.recent_window_days : null,
    recent_weight: normLookback === 'weighted' ? forecastAnalytics.weighted_meta.recent_weight : null
  };

  const winCutoff = lbDays !== null ? now - lbDays * 86400000 : 0;
  const daysRow = db.prepare(`
    SELECT COUNT(DISTINCT strftime('%Y-%m-%d', (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) / 1000, 'unixepoch')) AS days
    FROM coins
    WHERE created_timestamp > 0 ${lbDays !== null ? 'AND (created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?))' : ''}
  `).get(...(lbDays !== null ? [winCutoff, winCutoff] : []));
  const sampleDays = Math.max(1, Number(daysRow?.days || 1));

  const forecast_slots = buildForecastSlotRecords({
    analyticsAll: forecastAnalytics,
    count: normHorizon,
    tz: validTz,
    tzOffsetMin,
    sampleDays,
    now
  }).map(s => ({
    slot_iso: s.slotIso,
    weekday: s.weekday,
    local_hour: s.localHour,
    local_label: s.localLabel,
    utc_hour: s.utcHour,
    score: s.score,
    grade: s.grade,
    day_aware_score: s.dayAwareScore,
    day_aware_grade: s.dayAwareGrade,
    all_days_score: s.allDaysScore,
    all_days_grade: s.allDaysGrade,
    sample_size: s.sampleSize,
    median_vol_usd: s.medianVolUsd,
    breakout_rate_pct: s.breakoutRatePct,
    graduation_rate_pct: s.graduationRatePct,
    avg_launches_per_hour: s.avgLaunchesPerHour,
    outlier_trap: s.outlierTrap,
    dev_pumped_trap: s.devPumpedTrap,
    is_dead_zone: s.isDeadZone,
    est_creator_fee_bonding: s.estCreatorFeeBonding,
    est_creator_fee_graduated: s.estCreatorFeeGraduated,
    est_creator_fee_median_usd: s.estCreatorFeeMedianUsd
  }));

  return { data_window, tz: validTz, horizon_hours: normHorizon, forecast_slots };
}

export function getAlertSettings() {
  const row = db.prepare('SELECT * FROM alert_settings WHERE id = 1').get();
  return row || {
    id: 1,
    discord_webhook: '',
    telegram_bot_token: '',
    telegram_chat_id: '',
    score_threshold: 65,
    enable_score_alert: 0,
    enable_window_alert: 0,
    last_score_alert_at: 0,
    last_window_alert_at: 0,
    updated_at: 0
  };
}

export function saveAlertSettings({
  discord_webhook = '',
  telegram_bot_token = '',
  telegram_chat_id = '',
  score_threshold = 65,
  enable_score_alert = false,
  enable_window_alert = false
} = {}) {
  const thresh = Math.max(10, Math.min(100, parseInt(score_threshold, 10) || 65));
  const now = Date.now();
  db.prepare(`
    UPDATE alert_settings SET
      discord_webhook = ?,
      telegram_bot_token = ?,
      telegram_chat_id = ?,
      score_threshold = ?,
      enable_score_alert = ?,
      enable_window_alert = ?,
      updated_at = ?
    WHERE id = 1
  `).run(
    String(discord_webhook || '').trim(),
    String(telegram_bot_token || '').trim(),
    String(telegram_chat_id || '').trim(),
    thresh,
    enable_score_alert ? 1 : 0,
    enable_window_alert ? 1 : 0,
    now
  );
  return getAlertSettings();
}

export function markAlertSent(type, now = Date.now()) {
  if (type === 'score') {
    db.prepare('UPDATE alert_settings SET last_score_alert_at = ? WHERE id = 1').run(now);
  } else if (type === 'window') {
    db.prepare('UPDATE alert_settings SET last_window_alert_at = ? WHERE id = 1').run(now);
  }
}

function enrichLaunchRows(rows) {
  return rows.map(r => {
    const mcap = Number(r.market_cap_usd || 0);
    const ath = Math.max(Number(r.ath_market_cap || 0), mcap);
    const totalVol = Math.max(Number(r.peak_observed_volume || 0), Number(r.volume_7d_usd || 0), Number(r.volume_24h_usd || 0));
    const bp = calcBondingProgress(r, latestSolPriceUsd);
    const graduated = bp.graduated;
    const bondingPct = bp.progressPct;
    const bondingVol = graduated ? Math.min(totalVol, bp.gradMcapUsd) : totalVol;
    const pumpswapVol = graduated ? Math.max(0, totalVol - bondingVol) : 0;
    const estCreatorFeeUsd = Math.round((bondingVol * 0.003 + pumpswapVol * 0.0095) * 100) / 100;
    return {
      mint: r.mint,
      notes: r.notes || '',
      launch_goal: r.launch_goal || '',
      hook_narrative: r.hook_narrative || '',
      window_grade: r.window_grade || '',
      window_score: Number(r.window_score || 0),
      created_at: Number(r.created_at || 0),
      tracked: Boolean(r.symbol || r.name || mcap > 0 || totalVol > 0),
      symbol: r.symbol || '',
      name: r.name || '',
      image_uri: r.image_uri || '',
      market_cap_usd: mcap,
      ath_market_cap: ath,
      total_volume_usd: Math.round(totalVol * 100) / 100,
      bonding_pct: bondingPct,
      is_migrated: graduated,
      is_currently_live: r.is_currently_live === 1,
      first_seen_live_at: r.first_seen_live_at || null,
      created_timestamp: r.created_timestamp || null,
      stream_count: Number(r.stream_count || 1),
      total_stream_duration_sec: Number(r.total_stream_duration_sec || 0),
      est_creator_fee_usd: estCreatorFeeUsd
    };
  });
}

export function getMyLaunches() {
  const rows = db.prepare(`
    SELECT m.*, c.symbol, c.name, c.image_uri, c.market_cap_usd, c.ath_market_cap,
           c.volume_24h_usd, c.volume_7d_usd, c.peak_observed_volume, c.is_migrated,
           c.is_currently_live, c.total_stream_duration_sec, c.created_timestamp,
           c.first_seen_live_at, c.stream_count, c.num_participants, c.peak_participants
    FROM my_launches m
    LEFT JOIN coins c ON c.mint = m.mint
    ORDER BY m.created_at DESC
  `).all();
  return enrichLaunchRows(rows);
}

// ==========================================
// SIWS Auth & Per-Wallet Cloud Sync Helpers
// ==========================================

export function createAuthNonce(walletAddress, nonce, ttlMs = 5 * 60 * 1000, now = Date.now()) {
  const addr = String(walletAddress || '').trim();
  db.prepare(`
    INSERT INTO auth_nonces (wallet_address, nonce, expires_at)
    VALUES (?, ?, ?)
    ON CONFLICT(wallet_address) DO UPDATE SET
      nonce = excluded.nonce,
      expires_at = excluded.expires_at
  `).run(addr, String(nonce), now + ttlMs);
}

export function consumeAuthNonce(walletAddress, nonce, now = Date.now()) {
  const addr = String(walletAddress || '').trim();
  const row = db.prepare('SELECT nonce, expires_at FROM auth_nonces WHERE wallet_address = ?').get(addr);
  if (!row) return false;
  db.prepare('DELETE FROM auth_nonces WHERE wallet_address = ?').run(addr);
  return row.nonce === String(nonce || '') && Number(row.expires_at) > now;
}

export function isWalletBlocked(walletAddress) {
  const addr = String(walletAddress || '').trim();
  if (!addr) return false;
  return Boolean(db.prepare('SELECT 1 FROM blocked_wallets WHERE wallet_address = ?').get(addr));
}

export function blockWallet(walletAddress, reason = '', now = Date.now()) {
  const addr = String(walletAddress || '').trim();
  if (!addr) return;
  db.prepare(`
    INSERT INTO blocked_wallets (wallet_address, reason, blocked_at)
    VALUES (?, ?, ?)
    ON CONFLICT(wallet_address) DO UPDATE SET reason = excluded.reason, blocked_at = excluded.blocked_at
  `).run(addr, String(reason || ''), now);
}

export function unblockWallet(walletAddress) {
  db.prepare('DELETE FROM blocked_wallets WHERE wallet_address = ?').run(String(walletAddress || '').trim());
}

export function getUserState(walletAddress) {
  const addr = String(walletAddress || '').trim();
  const starred = db.prepare('SELECT mint FROM user_starred WHERE wallet_address = ? ORDER BY created_at ASC')
    .all(addr).map(r => r.mint);

  const lists = db.prepare('SELECT id, name, mints_json, created_at, updated_at FROM user_lists WHERE wallet_address = ? ORDER BY created_at ASC')
    .all(addr).map(r => {
      let mints = [];
      try { mints = JSON.parse(r.mints_json || '[]'); } catch {}
      return {
        id: r.id,
        name: r.name,
        mints: Array.isArray(mints) ? mints : [],
        created_at: Number(r.created_at || 0),
        updated_at: Number(r.updated_at || 0)
      };
    });

  const launchRows = db.prepare(`
    SELECT ul.*, c.symbol, c.name, c.image_uri, c.market_cap_usd, c.ath_market_cap,
           c.volume_24h_usd, c.volume_7d_usd, c.peak_observed_volume, c.is_migrated,
           c.is_currently_live, c.total_stream_duration_sec, c.created_timestamp,
           c.first_seen_live_at, c.stream_count, c.num_participants, c.peak_participants
    FROM user_launches ul
    LEFT JOIN coins c ON c.mint = ul.mint
    WHERE ul.wallet_address = ?
    ORDER BY ul.created_at DESC
  `).all(addr);

  const prefRow = db.prepare('SELECT prefs_json FROM user_preferences WHERE wallet_address = ?').get(addr);
  let preferences = {};
  if (prefRow?.prefs_json) {
    try { preferences = JSON.parse(prefRow.prefs_json); } catch {}
  }

  return {
    starred,
    lists,
    launches: enrichLaunchRows(launchRows),
    preferences
  };
}

export function setUserStarred(walletAddress, mint, starred = true, now = Date.now()) {
  const addr = String(walletAddress || '').trim();
  const cleanMint = String(mint || '').trim();
  if (!addr || !cleanMint) throw new Error('Wallet and mint are required');
  if (starred) {
    db.prepare('INSERT OR IGNORE INTO user_starred (wallet_address, mint, created_at) VALUES (?, ?, ?)').run(addr, cleanMint, now);
  } else {
    db.prepare('DELETE FROM user_starred WHERE wallet_address = ? AND mint = ?').run(addr, cleanMint);
  }
  return db.prepare('SELECT mint FROM user_starred WHERE wallet_address = ? ORDER BY created_at ASC').all(addr).map(r => r.mint);
}

export function createUserList(walletAddress, { id = '', name, mints = [] } = {}, now = Date.now()) {
  const addr = String(walletAddress || '').trim();
  const cleanName = String(name || '').trim().slice(0, 40);
  if (!addr || !cleanName) throw new Error('List name is required');
  const listId = String(id || '').trim() || ('list_' + now.toString(36) + Math.random().toString(36).slice(2, 6));
  const cleanMints = Array.isArray(mints) ? [...new Set(mints.map(m => String(m).trim()).filter(Boolean))] : [];
  db.prepare(`
    INSERT INTO user_lists (id, wallet_address, name, mints_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      name = CASE WHEN user_lists.wallet_address = excluded.wallet_address THEN excluded.name ELSE user_lists.name END,
      mints_json = CASE WHEN user_lists.wallet_address = excluded.wallet_address THEN excluded.mints_json ELSE user_lists.mints_json END,
      updated_at = CASE WHEN user_lists.wallet_address = excluded.wallet_address THEN excluded.updated_at ELSE user_lists.updated_at END
  `).run(listId, addr, cleanName, JSON.stringify(cleanMints), now, now);
  const row = db.prepare('SELECT id, name, mints_json, created_at, updated_at FROM user_lists WHERE id = ? AND wallet_address = ?').get(listId, addr);
  if (!row) throw new Error('List ID conflict');
  return { id: row.id, name: row.name, mints: JSON.parse(row.mints_json || '[]'), created_at: row.created_at, updated_at: row.updated_at };
}

export function updateUserList(walletAddress, listId, { name, mints } = {}, now = Date.now()) {
  const addr = String(walletAddress || '').trim();
  const row = db.prepare('SELECT id, name, mints_json, created_at, updated_at FROM user_lists WHERE id = ? AND wallet_address = ?').get(String(listId || ''), addr);
  if (!row) return null;
  const nextName = name !== undefined ? String(name).trim().slice(0, 40) : row.name;
  const nextMints = mints !== undefined && Array.isArray(mints)
    ? [...new Set(mints.map(m => String(m).trim()).filter(Boolean))]
    : JSON.parse(row.mints_json || '[]');
  db.prepare('UPDATE user_lists SET name = ?, mints_json = ?, updated_at = ? WHERE id = ? AND wallet_address = ?')
    .run(nextName || row.name, JSON.stringify(nextMints), now, row.id, addr);
  return { id: row.id, name: nextName || row.name, mints: nextMints, created_at: row.created_at, updated_at: now };
}

export function deleteUserList(walletAddress, listId) {
  const res = db.prepare('DELETE FROM user_lists WHERE id = ? AND wallet_address = ?').run(String(listId || ''), String(walletAddress || '').trim());
  return res.changes > 0;
}

export function addUserLaunch(walletAddress, { mint, notes = '', launch_goal = '', hook_narrative = '', window_grade = '', window_score = 0 } = {}, now = Date.now()) {
  const addr = String(walletAddress || '').trim();
  const cleanMint = String(mint || '').trim();
  if (!addr || !cleanMint) throw new Error('Mint address is required');
  const id = `${addr}:${cleanMint}`;
  db.prepare(`
    INSERT INTO user_launches (id, wallet_address, mint, launch_goal, hook_narrative, window_grade, window_score, notes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(wallet_address, mint) DO UPDATE SET
      launch_goal = excluded.launch_goal,
      hook_narrative = excluded.hook_narrative,
      window_grade = excluded.window_grade,
      window_score = excluded.window_score,
      notes = excluded.notes
  `).run(
    id,
    addr,
    cleanMint,
    String(launch_goal || '').trim().slice(0, 80),
    String(hook_narrative || '').trim().slice(0, 120),
    String(window_grade || '').trim().slice(0, 12),
    Number(window_score) || 0,
    String(notes || '').trim().slice(0, 500),
    now
  );
  return getUserState(addr).launches;
}

export function removeUserLaunch(walletAddress, mint) {
  const addr = String(walletAddress || '').trim();
  db.prepare('DELETE FROM user_launches WHERE wallet_address = ? AND mint = ?').run(addr, String(mint || '').trim());
  return getUserState(addr).launches;
}

export function saveUserPreferences(walletAddress, prefs = {}, now = Date.now()) {
  const addr = String(walletAddress || '').trim();
  if (!addr) throw new Error('Wallet address is required');
  const current = getUserState(addr).preferences || {};
  const merged = { ...current, ...(prefs && typeof prefs === 'object' ? prefs : {}) };
  db.prepare(`
    INSERT INTO user_preferences (wallet_address, prefs_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(wallet_address) DO UPDATE SET
      prefs_json = excluded.prefs_json,
      updated_at = excluded.updated_at
  `).run(addr, JSON.stringify(merged), now);
  return merged;
}

// ==========================================
// App State & Gemini AI Meta Tagging Helpers
// ==========================================

export function getAppState(key) {
  const row = db.prepare('SELECT value_json, updated_at FROM app_state WHERE key = ?').get(String(key || ''));
  if (!row) return null;
  try {
    return { value: JSON.parse(row.value_json), updated_at: Number(row.updated_at || 0) };
  } catch {
    return null;
  }
}

export function setAppState(key, valueObj, now = Date.now()) {
  db.prepare(`
    INSERT INTO app_state (key, value_json, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value_json = excluded.value_json,
      updated_at = excluded.updated_at
  `).run(String(key || ''), JSON.stringify(valueObj ?? {}), now);
}

export function getCoinsNeedingAiTag(limit = 3) {
  return db.prepare(`
    SELECT mint, name, symbol, livestream_title, description, volume_24h_usd, volume_1h_usd
    FROM coins
    WHERE (ai_category IS NULL OR TRIM(ai_category) = '')
      AND MAX(COALESCE(volume_24h_usd, 0), COALESCE(volume_1h_usd, 0)) >= 500
    ORDER BY updated_at DESC
    LIMIT ?
  `).all(Math.max(1, Number(limit) || 3));
}

export function setCoinAiCategory(mint, category) {
  db.prepare('UPDATE coins SET ai_category = ? WHERE mint = ?').run(String(category || 'Other'), String(mint || ''));
}

export function addMyLaunch({ mint, notes = '', launch_goal = '', hook_narrative = '', window_grade = '', window_score = 0 } = {}) {
  const cleanMint = String(mint || '').trim();
  if (!cleanMint) throw new Error('Mint address is required');
  const now = Date.now();
  db.prepare(`
    INSERT INTO my_launches (mint, notes, launch_goal, hook_narrative, window_grade, window_score, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(mint) DO UPDATE SET
      notes = excluded.notes,
      launch_goal = excluded.launch_goal,
      hook_narrative = excluded.hook_narrative,
      window_grade = excluded.window_grade,
      window_score = excluded.window_score
  `).run(
    cleanMint,
    String(notes || '').trim(),
    String(launch_goal || '').trim(),
    String(hook_narrative || '').trim(),
    String(window_grade || '').trim(),
    Number(window_score || 0),
    now
  );
  return getMyLaunches();
}

export function removeMyLaunch(mint) {
  const cleanMint = String(mint || '').trim();
  if (!cleanMint) return getMyLaunches();
  db.prepare('DELETE FROM my_launches WHERE mint = ?').run(cleanMint);
  return getMyLaunches();
}

const PUMPSWAP_25_TIERS = [
  [420, 0.003], [1470, 0.0095], [2460, 0.009], [3440, 0.0085], [4420, 0.008],
  [9820, 0.0075], [14740, 0.007], [19650, 0.0065], [24560, 0.006], [29470, 0.0055],
  [34380, 0.005], [39300, 0.0045], [44210, 0.004], [49120, 0.0035], [54030, 0.003],
  [58940, 0.00275], [63860, 0.0025], [68770, 0.00225], [73681, 0.002], [78590, 0.00175],
  [83500, 0.0015], [88400, 0.00125], [93330, 0.001], [98240, 0.00075], [Infinity, 0.0005]
];

export function validateTimezone(tz, fallback = 'Asia/Dubai') {
  const raw = String(tz || '').trim();
  if (!raw) return fallback;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw });
    return raw;
  } catch {
    return fallback;
  }
}

function getTzOffsetMinutes(tz, nowMs = Date.now()) {
  try {
    const dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    });
    const parts = Object.fromEntries(dtf.formatToParts(new Date(nowMs)).map(p => [p.type, p.value]));
    const h = parts.hour === '24' ? 0 : Number(parts.hour);
    const localAsUtc = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), h, Number(parts.minute), Number(parts.second));
    const truncatedNow = Math.floor(nowMs / 1000) * 1000;
    return Math.round((localAsUtc - truncatedNow) / 60000);
  } catch {
    return 240; // Asia/Dubai UTC+4 fallback
  }
}

function formatHourLabelInTz(ms, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: true }).formatToParts(new Date(ms));
    const hour = parts.find(p => p.type === 'hour')?.value || '12';
    const dayPeriod = (parts.find(p => p.type === 'dayPeriod')?.value || 'AM').toUpperCase();
    return `${hour}:00 ${dayPeriod}`;
  } catch {
    const d = new Date(ms);
    const h = d.getUTCHours();
    return `${h % 12 || 12}:00 ${h >= 12 ? 'PM' : 'AM'}`;
  }
}

function formatWidgetTicker(symbol, name = '', mint = '') {
  const cleanSym = String(symbol || '').replace(/[\u200B-\u200D\uFEFF]/g, '').trim().replace(/^[\s$]+/, '').trim();
  if (cleanSym) return `$${cleanSym}`;
  const cleanName = String(name || '').trim();
  if (cleanName) return cleanName.slice(0, 12);
  return mint ? `${mint.slice(0, 4)}…` : 'TOKEN';
}

function calcWidgetEstFeeUsd({ isGraduated, mcapUsd, volUsd, solPrice }) {
  if (!isGraduated) return Math.round(volUsd * 0.003);
  const effSol = solPrice > 0 ? solPrice : latestSolPriceUsd;
  const mcapSol = effSol > 0 ? Math.max(0, Number(mcapUsd || 0)) / effSol : 0;
  let rate = 0.0005;
  for (let i = 0; i < PUMPSWAP_25_TIERS.length; i++) {
    if (mcapSol <= PUMPSWAP_25_TIERS[i][0] || i === PUMPSWAP_25_TIERS.length - 1) {
      rate = PUMPSWAP_25_TIERS[i][1];
      break;
    }
  }
  return Math.round(volUsd * rate);
}

function scoreMatrixCellForStrategy(m, strategy = 'balanced') {
  const launches = Number(m.launches ?? m.sample_size ?? 0);
  if (launches === 0) return 0;
  let s = Number(m.score || 0);
  if (strategy === 'balanced') {
    return Math.max(0, Math.min(100, Math.round(s)));
  }
  if (strategy === 'low-dilution') {
    const dilutionBonus = launches <= 15 ? 12 : (launches <= 25 ? 5 : -8);
    const vpcBonus = Math.min(18, Math.round(Math.log1p(m.trimmed_avg_vol || m.vol_per_coin || 0) * 1.6));
    s = Math.round(s * 0.65 + dilutionBonus + vpcBonus);
  } else if (strategy === 'graduation') {
    const gradBonus = Math.min(20, Math.round((m.migration_rate || 0) * 1.1));
    s = Math.round(s * 0.78 + gradBonus);
  } else if (strategy === 'volume') {
    s = Math.round(s * 0.7 + Math.min(28, Math.round(Math.log1p(m.median_vol || 0) * 3.5)));
  }
  if ((m.top_coin_share_pct || 0) > 70 && (m.median_vol || 0) < 150) {
    s -= 12;
  }
  return Math.max(0, Math.min(100, s));
}

function gradeFromScore(score) {
  if (score >= 80) return 'A+';
  if (score >= 65) return 'A';
  if (score >= 50) return 'B';
  if (score >= 35) return 'C';
  return 'D';
}

function classifyQuickNarrative(c) {
  if (c?.ai_category && String(c.ai_category).trim()) return String(c.ai_category).trim();
  const text = `${c?.name || ''} ${c?.symbol || ''} ${c?.livestream_title || ''} ${c?.description || ''}`;
  if (/\b(ai|agent|gpt|llm|bot|claude|neural|mcp|claw|grok|compute|model|agi)\b/i.test(text)) return 'AI & Agents';
  if (/\b(game|gaming|play|chess|poker|casino|bet|rpg|minecraft|roblox|steam|speedrun|arcade|quest)\b/i.test(text)) return 'Gaming';
  if (/\b(irl|cam|live|challenge|sleep|eat|gym|walk|dare|stream|marathon|24\/7|studio|vlog|dev)\b/i.test(text)) return 'IRL / Cam';
  if (/\b(trade|trading|sol|dex|swap|sniper|alpha|chart|tracker|wallet|yield|defi|tool|terminal)\b/i.test(text)) return 'Utility';
  return 'Meme';
}

function buildUnifiedNowBlock(readiness, { solPrice = 0, solChange24h = 0, fearAndGreed = null } = {}) {
  const fmtShort = (v) => {
    if (v >= 1000000) return `$${(v / 1000000).toFixed(2)}M`;
    if (v >= 1000) return `$${(v / 1000).toFixed(1)}K`;
    return `$${Math.round(v)}`;
  };
  const sigByKey = Object.fromEntries((readiness.signals || []).map(s => [s.key, s]));
  const survSig = sigByKey.survival || { status: 'warn', score: 0, max: 30, text: '', meta: {} };
  const volSig = sigByKey.volume || { status: 'warn', score: 0, max: 25, text: '', meta: {} };
  const macroSig = sigByKey.macro || { status: 'warn', score: 0, max: 25, text: '', meta: {} };
  const crowdSig = sigByKey.crowding || { status: 'warn', score: 0, max: 20, text: '', meta: {} };

  const survValueText = `${survSig.meta?.gt_5k ?? 0}/${survSig.meta?.fresh_count ?? 0} >$5K`;
  let volValueText = volSig.text || 'Live 1H: $0';
  if ((volSig.meta?.distinct_days ?? 0) >= 3 && (volSig.meta?.baseline_1h_usd ?? 0) >= 250) {
    const l1h = Number(volSig.meta.live_1h_usd || 0);
    const b1h = Number(volSig.meta.baseline_1h_usd || 0);
    const rawDiff = Math.round(((l1h / b1h) - 1) * 100);
    const clampedDiff = Math.max(-95, Math.min(300, rawDiff));
    const diffStr = rawDiff > 300 ? '+300%+' : `${clampedDiff >= 0 ? '+' : ''}${clampedDiff}%`;
    volValueText = `${fmtShort(l1h)} vs ${fmtShort(b1h)} (${diffStr})`;
  }

  const rawSolChg = Number(solChange24h || 0);
  const solChgNum = Math.abs(rawSolChg) < 0.05 ? 0 : rawSolChg;
  const solSign = solChgNum > 0 ? '+' : '';
  const fngVal = fearAndGreed && fearAndGreed.value !== undefined && fearAndGreed.value !== null
    ? Number(fearAndGreed.value)
    : null;
  const macroValueText = `SOL ${solSign}${solChgNum.toFixed(1)}%${fngVal !== null ? ` · F&G ${fngVal}` : ''}`;
  const crowdValueText = `${crowdSig.meta?.active_live_streams ?? 0} active / ${crowdSig.meta?.total_live_streams ?? 0} live`;
  const trendDir = readiness.readiness_trend?.direction;
  const trendStr = trendDir === 'up' ? 'warming' : (trendDir === 'down' ? 'cooling' : 'flat');

  return {
    readiness: {
      score: readiness.score,
      verdict: readiness.verdict,
      trend: trendStr,
      takeaway: readiness.takeaway,
      signals: {
        freshSurvival: { status: survSig.status, valueText: survValueText, score: survSig.score, max: survSig.max },
        liveVol: { status: volSig.status, valueText: volValueText, score: volSig.score, max: volSig.max },
        macroSol: { status: macroSig.status, valueText: macroValueText, score: macroSig.score, max: macroSig.max },
        crowding: { status: crowdSig.status, valueText: crowdValueText, score: crowdSig.score, max: crowdSig.max }
      }
    },
    macro: {
      solPriceUsd: solPrice > 0 ? Math.round(solPrice * 100) / 100 : null,
      solChange24hPct: solPrice > 0 ? Math.round(solChgNum * 10) / 10 : null,
      fearGreed: fngVal,
      liveStreams: Number(crowdSig.meta?.total_live_streams ?? 0),
      activeStreams: Number(crowdSig.meta?.active_live_streams ?? 0),
      live1hVolUsd: Math.round(Number(volSig.meta?.live_1h_usd ?? 0))
    }
  };
}

export function buildRolling24hSnapshot({
  solPrice = 0,
  solChange24h = 0,
  fearAndGreed = null,
  pollerStatus = 'healthy',
  lastSyncAgoSec = null,
  devCohort = 'small',
  now = Date.now()
} = {}) {
  const normDevCohort = normalizeDevCohort(devCohort);
  const readiness = getLaunchReadiness({ solPrice, solChange24h, fearAndGreed, now, devCohort: normDevCohort });
  const analyticsAll = getAnalytics('all', now, { tzOffsetMin: 0, devCohort: normDevCohort });
  const smallAnalytics = normDevCohort === 'small' ? analyticsAll : getAnalytics('all', now, { tzOffsetMin: 0, devCohort: 'small' });
  const microAnalytics = normDevCohort === 'micro' ? analyticsAll : getAnalytics('all', now, { tzOffsetMin: 0, devCohort: 'micro' });
  const smallMatrix = smallAnalytics.launch_calculator?.hourly_matrix || [];
  const microMatrix = microAnalytics.launch_calculator?.hourly_matrix || [];
  const unified = buildUnifiedNowBlock(readiness, { solPrice, solChange24h, fearAndGreed });
  const live1h = getLive1hStats(now);

  const cutoff4h = now - 4 * 3600 * 1000;
  const cutoff24h = now - 24 * 3600 * 1000;
  const gradMcapThreshold = getDynamicGradMcapUsd(solPrice || latestSolPriceUsd);

  const spamRow = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN c.creator IS NOT NULL AND TRIM(c.creator) != '' AND (
        SELECT COUNT(*) FROM coins c2 WHERE c2.creator = c.creator
      ) >= 5 THEN 1 ELSE 0 END) AS repeat_cnt
    FROM coins c
    WHERE c.created_timestamp >= ? OR (c.created_timestamp < 10000000000 AND c.created_timestamp * 1000 >= ?)
  `).get(cutoff4h, cutoff4h);
  const fresh4hTotalDb = Number(spamRow?.total || 0);
  const repeatDevSharePct = fresh4hTotalDb > 0
    ? Number(((Number(spamRow?.repeat_cnt || 0) / fresh4hTotalDb) * 100).toFixed(1))
    : 0;

  const grad24Row = db.prepare(`
    SELECT COUNT(*) AS cnt
    FROM coins
    WHERE (created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?))
      AND (is_migrated = 1 OR MAX(COALESCE(market_cap_usd, 0), COALESCE(ath_market_cap, 0)) >= ?)
  `).get(cutoff24h, cutoff24h, gradMcapThreshold);

  const mom = readiness.momentum_30m || {};
  const spamAndPulse = {
    freshLaunches4h: Number(readiness.fresh_4h_total || 0),
    survivors4h: Number(readiness.fresh_4h_passed || 0),
    freshLaunches12h: Number(readiness.pulse_12h_total || 0),
    survivors12h: Number(readiness.pulse_12h_passed || 0),
    repeatDevSharePct,
    launchesLast60m: Number(mom.launches_last_30m || 0) + Number(mom.launches_prior_30m || 0),
    graduationsLast24h: Number(grad24Row?.cnt || 0)
  };

  const daysRow = db.prepare(`
    SELECT COUNT(DISTINCT strftime('%Y-%m-%d', (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) / 1000, 'unixepoch')) AS days
    FROM coins WHERE created_timestamp > 0
  `).get();
  const sampleDays = Math.max(1, Number(daysRow?.days || 1));

  const next24Hours = buildForecastSlotRecords({
    analyticsAll,
    count: 24,
    tz: 'UTC',
    tzOffsetMin: 0,
    sampleDays,
    now
  }).map(s => {
    const smCell = smallMatrix.find(m => m.hour === s.utcHour) || {};
    const miCell = microMatrix.find(m => m.hour === s.utcHour) || {};
    return {
      slotIso: s.slotIso,
      weekday: s.weekday,
      dayAwareScore: s.dayAwareScore,
      dayAwareGrade: s.dayAwareGrade,
      allDaysScore: s.allDaysScore,
      allDaysGrade: s.allDaysGrade,
      smallScore: Number(smCell.score ?? s.allDaysScore),
      smallGrade: smCell.grade || s.allDaysGrade,
      microScore: Number(miCell.score ?? s.allDaysScore),
      microGrade: miCell.grade || s.allDaysGrade,
      medianVolUsd: s.medianVolUsd,
      breakoutRatePct: s.breakoutRatePct,
      graduationRatePct: s.graduationRatePct,
      avgLaunchesPerHour: s.avgLaunchesPerHour,
      outlierTrap: s.outlierTrap,
      devPumpedTrap: Boolean(smCell.devPumpedTrap),
      heavyDevBreakoutSharePct: Number(smCell.heavyDevBreakoutSharePct || 0),
      excludedHeavyDevCount: Number(smCell.excludedHeavyDevCount || 0),
      estCreatorFeeMedianUsd: s.estCreatorFeeMedianUsd
    };
  });

  const recentGradRows = db.prepare(`
    SELECT mint, symbol, name, ai_category, livestream_title, description,
           market_cap_usd, ath_market_cap, volume_24h_usd, volume_7d_usd, created_timestamp
    FROM coins
    WHERE is_migrated = 1 OR MAX(COALESCE(market_cap_usd, 0), COALESCE(ath_market_cap, 0)) >= ?
    ORDER BY (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) DESC
    LIMIT 8
  `).all(gradMcapThreshold);
  const recentGraduations = recentGradRows.map(c => {
    const tsMs = normalizeTsMs(c.created_timestamp);
    return {
      mint: c.mint,
      ticker: formatWidgetTicker(c.symbol, c.name, c.mint),
      name: String(c.name || '').slice(0, 32),
      category: classifyQuickNarrative(c),
      mcapUsd: Math.round(Number(c.market_cap_usd || 0)),
      athMcapUsd: Math.round(Math.max(Number(c.ath_market_cap || 0), Number(c.market_cap_usd || 0))),
      volUsd: Math.round(Math.max(Number(c.volume_24h_usd || 0), Number(c.volume_7d_usd || 0))),
      createdAt: tsMs > 0 ? new Date(tsMs).toISOString() : null
    };
  });

  const activeRivals = (readiness.active_rivals || []).slice(0, 5).map(rv => ({
    mint: rv.mint,
    ticker: formatWidgetTicker(rv.symbol, rv.name, rv.mint),
    category: rv.narrative || 'Meme',
    volUsd: Math.round(Math.max(Number(rv.vol_1h_usd || 0), Number(rv.vol_24h_usd || 0))),
    viewers: Number(rv.num_participants || 0),
    dollarsPerViewer: Number(rv.vol_per_viewer || 0),
    ageMin: Number(rv.age_min || 0),
    devInitialBuySol: rv.devInitialBuySol ?? null,
    devBuyTier: rv.devBuyTier ?? null
  }));

  const wd = analyticsAll.winner_dna || {};
  const winnerDna = {
    sampleSize: Number(wd.graduated_count || 0),
    medianStreamDurationMin: Math.round(Number(wd.graduated_median_duration_sec || 0) / 60),
    medianVolUsd: Math.round(Number(wd.graduated_median_vol || 0)),
    medianActiveCreatorFeeUsd: Number(wd.fee_ladder?.median_active_usd || 0),
    medianGraduatedCreatorFeeUsd: Number(wd.fee_ladder?.graduated_pumpswap_usd || 0)
  };

  const trendingMetas = (analyticsAll.narrative_pulse || [])
    .filter(m => Number(m.count || 0) > 0 || Number(m.volume || 0) > 0)
    .slice(0, 4)
    .map(m => ({
      category: m.name,
      activeCount: Number(m.count || 0),
      volumeUsd: Math.round(Number(m.volume || 0)),
      volumeSharePct: Number(m.volume_share_pct || 0)
    }));

  return {
    generatedAt: new Date(now).toISOString(),
    feed: { status: pollerStatus, lastSyncAgoSec },
    devCohort: normDevCohort,
    devBuyCoveragePct: analyticsAll.devBuyCoveragePct,
    now: {
      ...unified.readiness,
      trimmed1hVolUsd: Math.round(live1h.trimmedTotal || 0),
      macro: unified.macro
    },
    spamAndPulse,
    next24Hours,
    winnerDna,
    trendingMetas,
    recentGraduations,
    activeRivals
  };
}

export function getWidgetSummary({
  tz = 'Asia/Dubai',
  dayMode = 'day-aware',
  strategy = 'balanced',
  solPrice = 0,
  solChange24h = 0,
  fearAndGreed = null,
  pollerStatus = 'healthy',
  lastSyncAgoSec = null,
  dashboardUrl = 'https://pumplive.fly.dev/',
  now = Date.now()
} = {}) {
  const validTz = validateTimezone(tz, 'Asia/Dubai');
  const validDayMode = dayMode === 'all-days' ? 'all-days' : 'day-aware';
  const validStrategy = ['balanced', 'volume', 'graduation', 'low-dilution'].includes(strategy) ? strategy : 'balanced';

  const readiness = getLaunchReadiness({ solPrice, solChange24h, fearAndGreed, now });
  const tzOffsetMin = getTzOffsetMinutes(validTz, now);
  const analyticsAll = getAnalytics('all', now, { tzOffsetMin });
  const unified = buildUnifiedNowBlock(readiness, { solPrice, solChange24h, fearAndGreed });

  // Compute windows (nextUp + peakToday) using tz, dayMode, strategy
  const hourBucketStartMs = Math.floor(now / 3600000) * 3600000;
  const localShifted = new Date(now + tzOffsetMin * 60000);
  const curLocalH = localShifted.getUTCHours();
  const curLocalDow = localShifted.getUTCDay();
  const curMin = new Date(now).getUTCMinutes();
  const curUtcH = new Date(now).getUTCHours();

  const startOffset = curMin === 0 ? 0 : 1;
  let peakCand = null;
  let nextCand = null;

  if (validDayMode === 'all-days' && validStrategy === 'balanced' && readiness.next_window) {
    const toCand = (w) => {
      if (!w) return null;
      const offsetH = Math.max(0, Math.round((Number(w.minutes_until || 0) + curMin) / 60));
      return {
        offsetH,
        startsAtMs: hourBucketStartMs + offsetH * 3600000,
        score: w.score,
        grade: w.grade
      };
    };
    nextCand = toCand(readiness.next_window);
    peakCand = toCand(readiness.best_window_today) || nextCand;
  } else {
    const candidates = [];
    if (validDayMode === 'day-aware' && Array.isArray(analyticsAll.day_hour_matrix) && analyticsAll.day_hour_matrix.length === 7) {
      for (let i = 0; i < 24; i++) {
        const offsetH = startOffset + i;
        const localH = (curLocalH + offsetH) % 24;
        const dow = (curLocalH + offsetH >= 24) ? (curLocalDow + 1) % 7 : curLocalDow;
        const cell = analyticsAll.day_hour_matrix[dow]?.hours?.[localH];
        if (!cell) continue;
        const sc = scoreMatrixCellForStrategy(cell, validStrategy);
        candidates.push({
          offsetH,
          startsAtMs: hourBucketStartMs + offsetH * 3600000,
          score: sc,
          grade: gradeFromScore(sc),
          launches: Number(cell.launches || 0),
          median_vol: Number(cell.median_vol || 0)
        });
      }
    } else {
      const matrix = analyticsAll.launch_calculator?.hourly_matrix || [];
      for (let i = 0; i < 24; i++) {
        const offsetH = startOffset + i;
        const utcH = (curUtcH + offsetH) % 24;
        const cell = matrix.find(m => m.hour === utcH);
        if (!cell) continue;
        const sc = scoreMatrixCellForStrategy(cell, validStrategy);
        candidates.push({
          offsetH,
          startsAtMs: hourBucketStartMs + offsetH * 3600000,
          score: sc,
          grade: gradeFromScore(sc),
          launches: Number(cell.sample_size || 0),
          median_vol: Number(cell.median_vol || 0)
        });
      }
    }
    peakCand = [...candidates].sort((a, b) => b.score - a.score || b.median_vol - a.median_vol || a.offsetH - b.offsetH)[0] || null;
    nextCand = candidates.find(c => c.score >= 60 && c.launches > 0) || peakCand;
  }

  const mom = readiness.momentum_30m || {};
  const launchesLast60m = Number(mom.launches_last_30m || 0) + Number(mom.launches_prior_30m || 0);

  const nextUp = nextCand ? {
    hourLabel: formatHourLabelInTz(nextCand.startsAtMs, validTz),
    grade: nextCand.grade,
    score: nextCand.score,
    state: nextCand.offsetH === 0 ? 'active' : 'upcoming',
    startsAt: new Date(nextCand.startsAtMs).toISOString(),
    endsAt: new Date(nextCand.startsAtMs + 3600000).toISOString(),
    minutesUntilStart: nextCand.offsetH === 0 ? 0 : Math.max(0, nextCand.offsetH * 60 - curMin),
    minutesRemaining: nextCand.offsetH === 0 ? Math.max(0, 59 - curMin) : null,
    leadInDeltaPct: Number(mom.vol_delta_pct ?? 0),
    launchesLast60m
  } : null;

  const peakToday = peakCand ? {
    hourLabel: formatHourLabelInTz(peakCand.startsAtMs, validTz),
    grade: peakCand.grade,
    score: peakCand.score,
    startsAt: new Date(peakCand.startsAtMs).toISOString(),
    minutesUntilStart: peakCand.offsetH === 0 ? 0 : Math.max(0, peakCand.offsetH * 60 - curMin)
  } : null;

  // Hot Breakouts: reuse fresh_launches (>=3) else pulse_last10 / pulse_12h, survived only, top 5 by vol_usd
  const f4 = readiness.fresh_launches || [];
  const rawPulse = f4.length >= 3 ? f4 : ((readiness.pulse_last10?.length ? readiness.pulse_last10 : readiness.pulse_12h) || []);
  const hotBreakouts = rawPulse
    .filter(item => item.survived)
    .sort((a, b) => (b.vol_usd || 0) - (a.vol_usd || 0))
    .slice(0, 5)
    .map(item => {
      const mcapUsd = Math.round(Number(item.mcap_usd || 0));
      const volUsd = Math.round(Number(item.vol_usd || 0));
      const graduated = Boolean(item.is_migrated);
      return {
        mint: item.mint,
        ticker: formatWidgetTicker(item.symbol, item.name, item.mint),
        name: String(item.name || '').slice(0, 32),
        ageMin: Number(item.age_min || 0),
        mcapUsd,
        volUsd,
        estFeesUsd: calcWidgetEstFeeUsd({ isGraduated: graduated, mcapUsd, volUsd, solPrice }),
        graduated,
        isLive: Boolean(item.is_currently_live),
        devInitialBuySol: item.devInitialBuySol ?? null,
        devBuyTier: item.devBuyTier ?? null
      };
    });

  // Active Rivals: top 5 from readiness.active_rivals
  const activeRivals = (readiness.active_rivals || [])
    .slice(0, 5)
    .map(rv => ({
      mint: rv.mint,
      ticker: formatWidgetTicker(rv.symbol, rv.name, rv.mint),
      name: String(rv.name || '').slice(0, 32),
      viewers: Number(rv.num_participants || 0),
      volUsd: Math.round(Math.max(Number(rv.vol_1h_usd || 0), Number(rv.vol_24h_usd || 0))),
      ageMin: Number(rv.age_min || 0),
      category: rv.narrative || 'Meme',
      devInitialBuySol: rv.devInitialBuySol ?? null,
      devBuyTier: rv.devBuyTier ?? null
    }));

  // Compact 24-hour local shape for widget sparkbars
  const tzOffHours = Math.round(tzOffsetMin / 60);
  const allHourlyMatrix = analyticsAll.launch_calculator?.hourly_matrix || [];
  const shapeScores = [];
  const shapeGrades = [];
  for (let localH = 0; localH < 24; localH++) {
    let cell = null;
    if (validDayMode === 'day-aware' && Array.isArray(analyticsAll.day_hour_matrix) && analyticsAll.day_hour_matrix.length === 7) {
      cell = analyticsAll.day_hour_matrix[curLocalDow]?.hours?.[localH] || null;
    } else {
      const utcH = ((localH - tzOffHours) % 24 + 24) % 24;
      cell = allHourlyMatrix.find(m => m.hour === utcH) || null;
    }
    const sc = cell ? scoreMatrixCellForStrategy(cell, validStrategy) : 0;
    shapeScores.push(sc);
    shapeGrades.push(gradeFromScore(sc));
  }
  const hourlyShape = {
    currentHourLocal: curLocalH,
    peakHourLocal: peakCand ? ((curLocalH + peakCand.offsetH) % 24) : null,
    nextHourLocal: nextCand ? ((curLocalH + nextCand.offsetH) % 24) : null,
    scores: shapeScores,
    grades: shapeGrades
  };

  return {
    schemaVersion: 1,
    generatedAt: new Date(now).toISOString(),
    dashboardUrl,
    feed: {
      status: pollerStatus,
      lastSyncAgoSec
    },
    readiness: unified.readiness,
    macro: unified.macro,
    windows: {
      tz: validTz,
      dayMode: validDayMode,
      nextUp,
      peakToday
    },
    hourlyShape,
    hotBreakouts,
    activeRivals
  };
}
