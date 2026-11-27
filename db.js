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
  ['vol_delta_24_168', 'REAL DEFAULT NULL']
];
for (const [col, type] of newCols) {
  if (!existingCols.has(col)) {
    try {
      db.exec(`ALTER TABLE coins ADD COLUMN ${col} ${type}`);
    } catch {}
  }
}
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
  SELECT mint, is_currently_live, peak_participants, initial_mcap_usd, first_seen_live_at,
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
    const isMigrated = (item.complete || item.raydium_pool || item.pump_swap_pool || mcapUsd >= 69000 || athMcap >= 69000) ? 1 : 0;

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
    const mcap = primary.marketCap || primary.fdv || null;
    const isMigrated = mintPairs.some(p => (p.dexId && p.dexId.toLowerCase() !== 'pumpfun')) || (mcap !== null && mcap >= 69000) ? 1 : 0;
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

    const existing = selectExistingStmt.get(mint);
    if (!existing) continue;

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
      vol_delta_6_12 = ?,
      vol_delta_24_48 = ?,
      vol_delta_24_120 = ?,
      vol_delta_24_168 = ?,
      pair_address = COALESCE(?, pair_address),
      history_updated_at = ?
    WHERE mint = ?
  `).run(
    vols.v1h, vols.v6h, vols.v12h, vols.v24h, vols.v2d, vols.v5d, vols.v7d,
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
  limit = null,
  offset = 0
} = {}) {
  let whereClauses = [];
  const params = [];

  if (status === 'live') {
    whereClauses.push('is_currently_live = 1');
  } else if (status === 'ended') {
    whereClauses.push('is_currently_live = 0 AND stream_ended_at IS NOT NULL');
  }

  if (migrated === 'migrated' || migrated === '1') {
    whereClauses.push('(is_migrated = 1 OR market_cap_usd >= 69000 OR ath_market_cap >= 69000)');
  } else if (migrated === 'bonding' || migrated === '0') {
    whereClauses.push('(is_migrated = 0 AND market_cap_usd < 69000 AND ath_market_cap < 69000)');
  }

  if (search && search.trim()) {
    whereClauses.push('(name LIKE ? OR symbol LIKE ? OR mint LIKE ?)');
    const term = `%${search.trim()}%`;
    params.push(term, term, term);
  }

  if (min_mcap !== null && !isNaN(min_mcap) && Number(min_mcap) > 0) {
    whereClauses.push('market_cap_usd >= ?');
    params.push(Number(min_mcap));
  }

  if (min_vol === 'nonzero') {
    const volCol = (timeframe === '1h') ? 'volume_1h_usd' :
                   (timeframe === '6h') ? 'volume_6h_usd' :
                   (timeframe === '12h') ? 'volume_12h_usd' :
                   (timeframe === '2d') ? 'volume_2d_usd' :
                   (timeframe === '5d') ? 'volume_5d_usd' :
                   (timeframe === '7d' || timeframe === '1w') ? 'volume_7d_usd' : 'volume_24h_usd';
    whereClauses.push(`${volCol} > 0`);
  } else if (min_vol !== null && !isNaN(min_vol) && Number(min_vol) > 0) {
    const volCol = (timeframe === '1h') ? 'volume_1h_usd' :
                   (timeframe === '6h') ? 'volume_6h_usd' :
                   (timeframe === '12h') ? 'volume_12h_usd' :
                   (timeframe === '2d') ? 'volume_2d_usd' :
                   (timeframe === '5d') ? 'volume_5d_usd' :
                   (timeframe === '7d' || timeframe === '1w') ? 'volume_7d_usd' : 'volume_24h_usd';
    whereClauses.push(`${volCol} >= ?`);
    params.push(Number(min_vol));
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
      orderStr = '(market_cap_usd - initial_mcap_usd) DESC';
      break;
    default:
      orderStr = 'created_timestamp DESC';
  }

  const countQuery = `SELECT COUNT(*) as total FROM coins ${whereStr}`;
  const total = db.prepare(countQuery).get(...params)?.total || 0;

  const dataQuery = `
    SELECT *,
      CASE
        WHEN initial_mcap_usd > 0 THEN ROUND(((market_cap_usd - initial_mcap_usd) / initial_mcap_usd) * 100, 2)
        ELSE 0
      END as gain_since_start_pct,
      CASE
        WHEN is_migrated = 1 OR market_cap_usd >= 69000 OR ath_market_cap >= 69000 THEN 1
        ELSE 0
      END as is_migrated,
      MAX(COALESCE(ath_market_cap, 0), COALESCE(market_cap_usd, 0)) as ath_market_cap
    FROM coins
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

export function getStats(now = Date.now()) {
  const cutoff24h = now - 24 * 3600 * 1000;

  const row = db.prepare(`
    SELECT
      COUNT(CASE WHEN is_currently_live = 0 AND stream_ended_at IS NOT NULL THEN 1 END) as ended_count,
      COUNT(*) as total_tracked,
      COALESCE(SUM(CASE WHEN created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?) THEN volume_24h_usd ELSE 0 END), 0) as total_volume_24h,
      COALESCE(SUM(CASE WHEN created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?) THEN volume_1h_usd ELSE 0 END), 0) as total_volume_1h,
      COALESCE(SUM(volume_24h_usd), 0) as all_time_volume_24h,
      COALESCE(MAX(peak_participants), 0) as max_peak_viewers
    FROM coins
  `).get(cutoff24h, cutoff24h, cutoff24h, cutoff24h);

  const liveRows = db.prepare(`
    SELECT mint, is_currently_live, first_seen_live_at, last_seen_live_at,
           created_timestamp, volume_1h_usd, volume_24h_usd
    FROM coins WHERE is_currently_live = 1
  `).all();

  let live_count = 0;
  let active_live_count = 0;
  for (const r of liveRows) {
    if (isActiveLiveStream(r, now, { requireTradingVolume: false })) {
      live_count++;
      if (isActiveLiveStream(r, now, { requireTradingVolume: true })) {
        active_live_count++;
      }
    }
  }

  return {
    ...(row || { ended_count: 0, total_tracked: 0, total_volume_24h: 0, total_volume_1h: 0, all_time_volume_24h: 0, max_peak_viewers: 0 }),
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

export function getAnalytics(timeframe = 'all', now = Date.now()) {
  let whereClause = 'WHERE 1=1';
  if (timeframe === '24h') {
    const cutoff = now - 24 * 3600 * 1000;
    whereClause += ` AND (created_timestamp >= ${cutoff} OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ${cutoff}))`;
  } else if (timeframe === '7d') {
    const cutoff = now - 7 * 24 * 3600 * 1000;
    whereClause += ` AND (created_timestamp >= ${cutoff} OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ${cutoff}))`;
  }

  const globalStats = getStats(now);

  const coins = db.prepare(`
    SELECT
      mint, name, symbol, description, livestream_title, image_uri, created_timestamp, is_currently_live,
      first_seen_live_at, last_seen_live_at,
      is_migrated, market_cap_usd, ath_market_cap, volume_24h_usd,
      volume_1h_usd, volume_7d_usd, total_stream_duration_sec, num_participants, peak_participants,
      initial_mcap_usd, social_twitter, social_telegram, social_website,
      CASE
        WHEN initial_mcap_usd > 0 THEN ROUND(((market_cap_usd - initial_mcap_usd) / initial_mcap_usd) * 100, 2)
        ELSE 0
      END as gain_pct
    FROM coins
    ${whereClause}
  `).all();

  const totalCoins = coins.length;
  let totalVolume24h = 0;
  let totalVolumeTimeframe = 0;
  let totalVolume1h = 0;
  let migratedCount = 0;
  let bondingLiveCount = 0;
  let bondingEndedCount = 0;
  let totalDurationSec = 0;
  let durationCoinsCount = 0;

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

  // Day-of-Week x 24H Matrix (0=Sun .. 6=Sat UTC)
  const dowHourGrid = Array.from({ length: 7 }, () =>
    Array.from({ length: 24 }, () => ({ launches: 0, vols: [], breakouts: 0, migrated: 0 }))
  );

  // 7-day recency buckets for 60% 7D + 40% All Time blend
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
    const vol = c.volume_24h_usd || 0;
    const volTf = timeframe === '7d' ? (c.volume_7d_usd || vol) : vol;
    totalVolume24h += vol;
    totalVolumeTimeframe += volTf;
    totalVolume1h += (c.volume_1h_usd || 0);

    const effectiveAth = Math.max(c.ath_market_cap || 0, c.market_cap_usd || 0);
    const isMigrated = (c.is_migrated === 1 || (c.market_cap_usd || 0) >= 69000 || (c.ath_market_cap || 0) >= 69000);
    const isBreakout = effectiveAth >= 10000;
    const isRealLive = isActiveLiveStream(c, now, { requireTradingVolume: false });

    if (isMigrated) {
      migratedCount++;
    } else if (isRealLive) {
      bondingLiveCount++;
    } else {
      bondingEndedCount++;
    }

    const ts = normalizeTsMs(c.created_timestamp);
    const gradVolVal = Math.max(Number(c.volume_7d_usd || 0), vol);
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
        if ((c.total_stream_duration_sec || 0) >= 7200) hourlyLongStreamCounts[h]++;
        if (isMigrated) {
          hourlyMigrated[h]++;
          hourlyGradVolLists[h].push(gradVolVal);
          allGradVols.push(gradVolVal);
        }
        if (isBreakout) hourlyBreakouts[h]++;

        const cell = dowHourGrid[dow][h];
        cell.launches++;
        cell.vols.push(vol);
        if (isBreakout) cell.breakouts++;
        if (isMigrated) cell.migrated++;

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

    // Exclude zombie/abnormal durations (> 24h with $0 vol) from duration analytics
    const dur = c.total_stream_duration_sec || 0;
    const isZombie = isZombieLiveStream(c, now);
    if (!isZombie && dur > 0 && (dur <= 24 * 3600 || vol > 0)) {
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

    const score = launches === 0 ? 0 : Math.min(100, Math.round(medianScore + trimmedScore + breakoutScore + gradScore + confScore));
    const grade = score >= 80 ? 'A+' : (score >= 65 ? 'A' : (score >= 50 ? 'B' : (score >= 35 ? 'C' : 'D')));

    // Pump.fun dynamic creator fee estimates:
    // 0.30% on active coins' median/trimmed volume (excluding $0 dead launches)
    // 0.95% on graduated PumpSwap coins' median volume (fallback to global graduated median if hour has 0 graduated)
    const activeMedAll = calcMedian(hourlyActiveVolLists[h]);
    const activeMed7d = calcMedian(hourlyActiveVolLists7d[h]);
    const activeVolForFee = hourlyActiveVolLists7d[h].length >= 2
      ? (0.6 * activeMed7d + 0.4 * activeMedAll)
      : (activeMedAll || b.trimmed_avg_vol);
    const hourGradCount = hourlyGradVolLists[h].length;
    const gradSampleIsGlobal = hourGradCount < 3;
    const gradVolForFee = !gradSampleIsGlobal ? calcMedian(hourlyGradVolLists[h]) : globalGradMedian;

    const est_creator_fee_bonding = Math.round(activeVolForFee * 0.003 * 100) / 100;
    const est_creator_fee_graduated = Math.round(gradVolForFee * 0.0095 * 100) / 100;
    const est_creator_fee_usd = b.migration_rate >= 20 ? est_creator_fee_graduated : est_creator_fee_bonding;

    return {
      hour: h,
      hour_label: `${String(h).padStart(2, '0')}:00 UTC`,
      score,
      grade,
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

  const peakHoursRanking = [...hourlyLaunchScores]
    .sort((a, b) => b.score - a.score || b.median_vol - a.median_vol || b.volume - a.volume);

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
  const topMigrated = [...coins].filter(c => c.is_migrated === 1 || (c.market_cap_usd || 0) >= 69000).sort((a, b) => (b.volume_24h_usd || 0) - (a.volume_24h_usd || 0)).slice(0, 10);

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
  for (const c of coins) {
    const isGrad = (c.is_migrated === 1 || (c.market_cap_usd || 0) >= 69000 || (c.ath_market_cap || 0) >= 69000);
    const peakMc = Math.max(Number(c.market_cap_usd || 0), Number(c.ath_market_cap || 0));
    const vol = Number(c.volume_24h_usd || 0);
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
    .filter(c => !isZombieLiveStream(c, now) && (c.total_stream_duration_sec || 0) > 0 && ((c.total_stream_duration_sec || 0) <= 24 * 3600 || (c.volume_24h_usd || 0) > 0))
    .map(c => Number(c.total_stream_duration_sec));

  const sortedActiveVols = [...activeVolCoins].sort((a, b) => a - b);
  const activeMedianVol = calcMedian(sortedActiveVols);
  const p75Idx = sortedActiveVols.length > 0 ? Math.min(sortedActiveVols.length - 1, Math.floor(sortedActiveVols.length * 0.75)) : 0;
  const activeP75Vol = sortedActiveVols.length > 0 ? sortedActiveVols[p75Idx] : 0;
  const gradMedianVol = calcMedian(graduatedCoins.map(c => Math.max(Number(c.volume_7d_usd || 0), Number(c.volume_24h_usd || 0))));
  const gradMedianAth = calcMedian(graduatedCoins.map(c => Math.max(Number(c.ath_market_cap || 0), Number(c.market_cap_usd || 0))));
  const stalledMedianVol = calcMedian(stalledCoins.map(c => Number(c.volume_24h_usd || 0)));

  const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dayHourMatrix = dowHourGrid.map((hoursArr, dow) => ({
    dow,
    day: dayNames[dow],
    hours: hoursArr.map((cell, h) => {
      const n = cell.launches;
      const med = calcMedian(cell.vols);
      const br = n > 0 ? Number(((cell.breakouts / n) * 100).toFixed(1)) : 0;
      const mr = n > 0 ? Number(((cell.migrated / n) * 100).toFixed(1)) : 0;
      const sc = n === 0 ? 0 : Math.min(100, Math.round((Math.log1p(med) / maxLogMedian) * 40 + Math.min(25, (br / 40) * 25) + Math.min(20, (mr / 25) * 20) + (n >= 4 ? 15 : n * 3)));
      const gr = sc >= 80 ? 'A+' : (sc >= 65 ? 'A' : (sc >= 50 ? 'B' : (sc >= 35 ? 'C' : 'D')));
      return { hour: h, launches: n, median_vol: Math.round(med), breakout_rate: br, migration_rate: mr, score: sc, grade: gr };
    })
  }));

  // Live Meta / Narrative Pulse across breakout tokens (>$10K ATH/MCAP)
  const narrativeDefs = [
    { id: 'ai', name: 'AI & Agents', icon: '🤖', re: /\b(ai|agent|gpt|llm|bot|claude|neural|mcp|claw|grok|compute|model|agi)\b/i },
    { id: 'gaming', name: 'Gaming & Interactive', icon: '🎮', re: /\b(game|gaming|play|chess|poker|casino|bet|rpg|minecraft|roblox|steam|speedrun|arcade|quest)\b/i },
    { id: 'irl', name: 'IRL / Cam Challenge', icon: '🎥', re: /\b(irl|cam|live|challenge|sleep|eat|gym|walk|dare|stream|marathon|24\/7|studio|vlog|dev)\b/i },
    { id: 'utility', name: 'Trading / Utility', icon: '📊', re: /\b(trade|trading|sol|dex|swap|sniper|alpha|chart|tracker|wallet|yield|defi|tool|terminal)\b/i }
  ];
  const narrativeBuckets = {
    ai: { id: 'ai', name: 'AI & Agents', icon: '🤖', count: 0, volume: 0, aths: [] },
    gaming: { id: 'gaming', name: 'Gaming & Interactive', icon: '🎮', count: 0, volume: 0, aths: [] },
    irl: { id: 'irl', name: 'IRL / Cam Challenge', icon: '🎥', count: 0, volume: 0, aths: [] },
    utility: { id: 'utility', name: 'Trading / Utility', icon: '📊', count: 0, volume: 0, aths: [] },
    meme: { id: 'meme', name: 'Meme & Culture', icon: '🎭', count: 0, volume: 0, aths: [] }
  };
  let totalBreakoutVol = 0;
  for (const c of coins) {
    const peakMc = Math.max(Number(c.ath_market_cap || 0), Number(c.market_cap_usd || 0));
    if (peakMc < 10000) continue;
    const vol = Number(c.volume_24h_usd || 0);
    totalBreakoutVol += vol;
    const text = `${c.name || ''} ${c.symbol || ''} ${c.livestream_title || ''} ${c.description || ''}`;
    let matchedId = 'meme';
    for (const def of narrativeDefs) {
      if (def.re.test(text)) {
        matchedId = def.id;
        break;
      }
    }
    narrativeBuckets[matchedId].count++;
    narrativeBuckets[matchedId].volume += vol;
    narrativeBuckets[matchedId].aths.push(peakMc);
  }
  const narrativePulse = Object.values(narrativeBuckets)
    .map(b => ({
      id: b.id,
      name: b.name,
      icon: b.icon,
      count: b.count,
      volume: Math.round(b.volume * 100) / 100,
      volume_share_pct: totalBreakoutVol > 0 ? Number(((b.volume / totalBreakoutVol) * 100).toFixed(1)) : 0,
      median_ath: Math.round(calcMedian(b.aths))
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

  return {
    timeframe,
    summary: {
      total_launches: totalCoins,
      live_count: globalStats.live_count,
      active_live_count: globalStats.active_live_count,
      total_volume_24h: Math.round(totalVolume24h * 100) / 100,
      total_volume_timeframe: Math.round(totalVolumeTimeframe * 100) / 100,
      total_volume_1h: Math.round(totalVolume1h * 100) / 100,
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
    day_hour_matrix: dayHourMatrix,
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
}

/**
 * Computes real-time "Is It Safe Now?" Launch Readiness (0-100) strictly from tracked DB + live macro.
 * Weights: Fresh Launch Survival (30) + Live Vol vs Hourly Baseline (25) + Macro/SOL (25) + Crowding (20).
 */
export function getLaunchReadiness({ solPrice = 0, solChange24h = 0, fearAndGreed = null, now = Date.now() } = {}) {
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
    return {
      mint: c.mint,
      symbol: c.symbol || '???',
      name: c.name || '',
      age_min: tsMs > 0 ? Math.max(0, Math.round((now - tsMs) / 60000)) : 0,
      mcap_usd: Math.round(mcap),
      ath_mcap_usd: Math.round(ath),
      peak_mcap_usd: Math.round(peakMc),
      vol_usd: Math.round(vol),
      vol_1h_usd: Math.round(Number(c.volume_1h_usd || 0)),
      num_participants: Number(c.num_participants || 0),
      social_twitter: c.social_twitter || null,
      social_telegram: c.social_telegram || null,
      social_website: c.social_website || null,
      survived: peakMc >= 5000 && vol >= 500
    };
  };

  // 1. Fresh Launch Survival (30 pts)
  const freshCoins = db.prepare(`
    SELECT mint, symbol, name, market_cap_usd, ath_market_cap, volume_24h_usd, volume_1h_usd, created_timestamp,
           num_participants, social_twitter, social_telegram, social_website
    FROM coins
    WHERE created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?)
    ORDER BY created_timestamp ASC
  `).all(cutoff4h, cutoff4h);

  const pulse12hCoinsAll = db.prepare(`
    SELECT mint, symbol, name, market_cap_usd, ath_market_cap, volume_24h_usd, volume_1h_usd, created_timestamp,
           num_participants, social_twitter, social_telegram, social_website
    FROM coins
    WHERE created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?)
    ORDER BY (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) ASC
  `).all(cutoff12h, cutoff12h);

  const pulseLast10Coins = db.prepare(`
    SELECT mint, symbol, name, market_cap_usd, ath_market_cap, volume_24h_usd, volume_1h_usd, created_timestamp,
           num_participants, social_twitter, social_telegram, social_website
    FROM coins
    ORDER BY (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) DESC
    LIMIT 10
  `).all();

  const freshLaunchesDetail = freshCoins.map(mapLaunchItem);
  const pulse12hDetailAll = pulse12hCoinsAll.map(mapLaunchItem);
  const pulseLast10Detail = pulseLast10Coins.map(mapLaunchItem);

  let survivalCount = 0;
  let survival10kCount = 0;
  for (const item of freshLaunchesDetail) {
    if (item.survived) survivalCount++;
    if (item.peak_mcap_usd >= 10000 && item.vol_usd >= 500) survival10kCount++;
  }
  const pulse12hPassed = pulse12hDetailAll.filter(i => i.survived).length;

  let survivalScore = 0;
  let survivalStatus = 'warn';
  let survivalText = 'Insufficient fresh launches (<4h)';
  if (freshLaunchesDetail.length > 0) {
    const rate = survivalCount / freshLaunchesDetail.length;
    survivalScore = Math.min(30, Math.round(rate * 35));
    survivalStatus = rate >= 0.35 ? 'ok' : (rate >= 0.15 ? 'warn' : 'bad');
    survivalText = `${survivalCount}/${freshLaunchesDetail.length} recent launches >$5K MCAP & $500+ vol`;
  } else {
    survivalStatus = 'warn';
  }

  // 2. Live Volume vs. 7D Hourly Baseline (25 pts) — identical fresh/live cohort units on both sides
  const liveVolRow = db.prepare(`
    SELECT COALESCE(SUM(volume_1h_usd), 0) as live_1h
    FROM coins
    WHERE is_currently_live = 1
       OR created_timestamp >= ?
       OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?)
  `).get(cutoff24h, cutoff24h);
  const liveVol1h = Number(liveVolRow?.live_1h || 0);

  const baselineRow = db.prepare(`
    SELECT
      COALESCE(SUM(volume_24h_usd), 0) as sum_24h_7d,
      COUNT(DISTINCT strftime('%Y-%m-%d', (CASE WHEN created_timestamp < 10000000000 THEN created_timestamp * 1000 ELSE created_timestamp END) / 1000, 'unixepoch')) as days
    FROM coins
    WHERE created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?)
  `).get(cutoff7d, cutoff7d);
  const distinctDays = Number(baselineRow?.days || 0);
  const baseline1hUsd = distinctDays >= 3 ? (Number(baselineRow?.sum_24h_7d || 0) / (distinctDays * 24)) : 0;

  const fmtShortUsd = (v) => {
    if (v >= 1000000) return `$${(v / 1000000).toFixed(2)}M`;
    if (v >= 1000) return `$${(v / 1000).toFixed(1)}K`;
    return `$${Math.round(v)}`;
  };

  let volScore = 12;
  let volStatus = 'warn';
  let volText = `Building 7D baseline (Live: ${fmtShortUsd(liveVol1h)})`;
  if (distinctDays >= 3 && baseline1hUsd >= 250) {
    const ratio = liveVol1h / baseline1hUsd;
    const rawDiffPct = Math.round((ratio - 1) * 100);
    const clampedDiff = Math.max(-95, Math.min(300, rawDiffPct));
    const diffStr = rawDiffPct > 300 ? '+300%+' : `${clampedDiff >= 0 ? '+' : ''}${clampedDiff}%`;
    const vsStr = `Live 1H: ${fmtShortUsd(liveVol1h)} vs 7D avg: ${fmtShortUsd(baseline1hUsd)} (${diffStr})`;
    if (ratio >= 1.1) {
      volScore = 25;
      volStatus = 'ok';
      volText = vsStr;
    } else if (ratio >= 0.85) {
      volScore = 20;
      volStatus = 'ok';
      volText = vsStr;
    } else if (ratio >= 0.65) {
      volScore = 13;
      volStatus = 'warn';
      volText = vsStr;
    } else {
      volScore = Math.max(0, Math.round(ratio * 15));
      volStatus = 'bad';
      volText = vsStr;
    }
  } else if (liveVol1h <= 0) {
    volScore = 0;
    volStatus = 'bad';
    volText = 'Live 1H: $0 (no active trading)';
  }

  // 3. Macro & SOL Stability (25 pts)
  const solChg = Number(solChange24h || 0);
  const fngVal = fearAndGreed && fearAndGreed.value !== undefined && fearAndGreed.value !== null
    ? Number(fearAndGreed.value)
    : null;

  let solPts = 9;
  if (solChg >= 2) solPts = 15;
  else if (solChg >= 0) solPts = 13;
  else if (solChg >= -3) solPts = 9;
  else if (solChg >= -6) solPts = 5;
  else solPts = 1;

  let fngPts = 5;
  if (fngVal !== null) {
    if (fngVal >= 55) fngPts = 10;
    else if (fngVal >= 35) fngPts = 7;
    else if (fngVal >= 21) fngPts = 4;
    else fngPts = 0;
  }

  const macroScore = solPts + fngPts;
  const isExtremeFear = fngVal !== null && fngVal <= 20;
  const solSign = solChg >= 0 ? '+' : '';
  let macroStatus = 'ok';
  let macroText = `SOL ${solSign}${solChg.toFixed(1)}%`;
  if (isExtremeFear) {
    macroStatus = 'bad';
    macroText = `Extreme Fear (${fngVal}) • SOL ${solSign}${solChg.toFixed(1)}%`;
  } else if (solChg < -3 || (fngVal !== null && fngVal < 35)) {
    macroStatus = 'warn';
    macroText = `SOL ${solSign}${solChg.toFixed(1)}%${fngVal !== null ? ` • F&G ${fngVal}` : ''}`;
  } else if (fngVal !== null) {
    macroText = `SOL stable (${solSign}${solChg.toFixed(1)}%) • F&G ${fngVal}`;
  }

  // 4. Front-Page Crowding & Attention Ratio (20 pts)
  const stats = getStats(now);
  const activeStreams = stats.active_live_count;
  const totalLiveStreams = stats.live_count;

  let crowdScore = 10;
  let crowdStatus = 'warn';
  let crowdText = `${activeStreams} active streams (${totalLiveStreams} total live)`;
  if (activeStreams >= 8 && activeStreams <= 25) {
    crowdScore = 20;
    crowdStatus = 'ok';
    crowdText = `Healthy crowding (${activeStreams} active streams)`;
  } else if (activeStreams >= 26 && activeStreams <= 45) {
    crowdScore = 13;
    crowdStatus = 'warn';
    crowdText = `Moderate crowding (${activeStreams} active streams)`;
  } else if (activeStreams >= 4 && activeStreams <= 7) {
    crowdScore = 14;
    crowdStatus = 'warn';
    crowdText = `Light activity (${activeStreams} active streams)`;
  } else if (activeStreams > 45) {
    crowdScore = 6;
    crowdStatus = 'bad';
    crowdText = `Overcrowded front page (${activeStreams} active streams)`;
  } else {
    crowdScore = Math.max(0, activeStreams * 3);
    crowdStatus = 'bad';
    crowdText = `Low trading activity (${activeStreams} active streams)`;
  }

  let rawScore = survivalScore + volScore + macroScore + crowdScore;
  const capped = isExtremeFear && rawScore > 68;
  const score = Math.max(0, Math.min(100, capped ? 68 : rawScore));

  let verdict = 'WAIT';
  let verdictLabel = 'Wait — Unfavorable Conditions';
  let takeaway = 'Hold off on launching; fresh survival, volume, or macro sentiment is weak.';
  if (score >= 75) {
    verdict = 'SAFE';
    verdictLabel = 'Safe to Launch';
    takeaway = 'Buyer liquidity, fresh launch survival, and macro conditions support launching now.';
  } else if (score >= 45) {
    verdict = 'CAUTION';
    verdictLabel = 'Caution — Mixed Conditions';
    takeaway = isExtremeFear
      ? 'Extreme Fear caps market upside — launch only with strong community/narrative or wait for peak window.'
      : 'Mixed liquidity and survival signals; consider timing your launch for the next high-probability window.';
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
  const analyticsAll = getAnalytics('all', now);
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

  // Readiness Trend (last 8 hours derived from real hourly launch survival & macro/crowding baseline)
  const trendPoints = [];
  for (let hBack = 7; hBack >= 0; hBack--) {
    const pointTs = now - hBack * 3600 * 1000;
    if (hBack === 0) {
      trendPoints.push({ offset_h: 0, timestamp: pointTs, score });
      continue;
    }
    const wEnd = pointTs;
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

  return {
    score,
    verdict,
    verdict_label: verdictLabel,
    takeaway,
    capped_by_extreme_fear: capped,
    updated_at: now,
    unlock_checklist: unlockChecklist.slice(0, 2),
    readiness_trend: {
      direction: trendDirection,
      label: trendLabel,
      points: trendPoints
    },
    signals: [
      { key: 'survival', label: 'Fresh Launch Survival', score: survivalScore, max: 30, status: survivalStatus, text: survivalText, meta: { fresh_count: freshCoins.length, gt_5k: survivalCount, gt_10k: survival10kCount } },
      { key: 'volume', label: 'Live Vol vs Baseline', score: volScore, max: 25, status: volStatus, text: volText, meta: { live_1h_usd: Math.round(liveVol1h), baseline_1h_usd: Math.round(baseline1hUsd), distinct_days: distinctDays } },
      { key: 'macro', label: 'Macro & SOL Stability', score: macroScore, max: 25, status: macroStatus, text: macroText, meta: { sol_price: solPrice, sol_change_24h: solChg, fear_and_greed: fngVal } },
      { key: 'crowding', label: 'Front-Page Crowding', score: crowdScore, max: 20, status: crowdStatus, text: crowdText, meta: { active_live_streams: activeStreams, total_live_streams: totalLiveStreams } }
    ],
    fresh_4h_total: freshLaunchesDetail.length,
    fresh_4h_passed: survivalCount,
    pulse_12h_total: pulse12hDetailAll.length,
    pulse_12h_passed: pulse12hPassed,
    fresh_launches: freshLaunchesDetail.slice(-16),
    pulse_12h: pulse12hDetailAll.slice(-16),
    pulse_last10: pulseLast10Detail,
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
    } : null
  };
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
