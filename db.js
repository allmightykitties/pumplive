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
    total_stream_duration_sec = ROUND((? - first_seen_live_at) / 1000),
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

  return {
    processed: liveCoins.length,
    newLiveCount: incomingMints.size,
    endedCount
  };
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

export function getStats() {
  const now = Date.now();
  const cutoff24h = now - 24 * 3600 * 1000;

  const row = db.prepare(`
    SELECT
      COUNT(CASE WHEN is_currently_live = 1 THEN 1 END) as live_count,
      COUNT(CASE WHEN is_currently_live = 0 AND stream_ended_at IS NOT NULL THEN 1 END) as ended_count,
      COUNT(*) as total_tracked,
      COALESCE(SUM(CASE WHEN created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?) THEN volume_24h_usd ELSE 0 END), 0) as total_volume_24h,
      COALESCE(SUM(CASE WHEN created_timestamp >= ? OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ?) THEN volume_1h_usd ELSE 0 END), 0) as total_volume_1h,
      COALESCE(SUM(volume_24h_usd), 0) as all_time_volume_24h,
      COALESCE(MAX(peak_participants), 0) as max_peak_viewers
    FROM coins
  `).get(cutoff24h, cutoff24h, cutoff24h, cutoff24h);

  return row || { live_count: 0, ended_count: 0, total_tracked: 0, total_volume_24h: 0, total_volume_1h: 0, all_time_volume_24h: 0, max_peak_viewers: 0 };
}

export function getCoinByMint(mint) {
  return db.prepare('SELECT * FROM coins WHERE mint = ?').get(mint);
}

export function getAnalytics(timeframe = 'all') {
  let whereClause = 'WHERE 1=1';
  const now = Date.now();
  if (timeframe === '24h') {
    const cutoff = now - 24 * 3600 * 1000;
    whereClause += ` AND (created_timestamp >= ${cutoff} OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ${cutoff}))`;
  } else if (timeframe === '7d') {
    const cutoff = now - 7 * 24 * 3600 * 1000;
    whereClause += ` AND (created_timestamp >= ${cutoff} OR (created_timestamp < 10000000000 AND created_timestamp * 1000 >= ${cutoff}))`;
  }

  const coins = db.prepare(`
    SELECT
      mint, name, symbol, image_uri, created_timestamp, is_currently_live,
      is_migrated, market_cap_usd, ath_market_cap, volume_24h_usd,
      volume_1h_usd, volume_7d_usd, total_stream_duration_sec, num_participants, peak_participants,
      initial_mcap_usd,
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
  const hourlyTopTokens = Array(24).fill(null);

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

    const isMigrated = (c.is_migrated === 1 || (c.market_cap_usd || 0) >= 69000 || (c.ath_market_cap || 0) >= 69000);
    if (isMigrated) {
      migratedCount++;
    } else if (c.is_currently_live === 1) {
      bondingLiveCount++;
    } else {
      bondingEndedCount++;
    }

    let ts = c.created_timestamp;
    if (ts) {
      if (ts < 10000000000) ts *= 1000;
      const d = new Date(ts);
      if (!isNaN(d.getTime())) {
        const h = d.getUTCHours();
        hourlyLaunches[h]++;
        hourlyVolume[h] += vol;
        hourlyMcapSum[h] += (c.market_cap_usd || 0);
        if (isMigrated) {
          hourlyMigrated[h]++;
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

    const dur = c.total_stream_duration_sec || 0;
    if (dur > 0) {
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

  const peakHoursRanking = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    hour_label: `${String(h).padStart(2, '0')}:00 UTC`,
    volume: Math.round(hourlyVolume[h] * 100) / 100,
    launches: hourlyLaunches[h],
    avg_mcap: hourlyAvgMcap[h],
    vol_per_coin: hourlyVolPerCoin[h],
    top_token: hourlyTopTokens[h] || null
  })).sort((a, b) => b.volume - a.volume);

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

  const maxVol = Math.max(...hourlyVolume, 1);
  const maxVolPerCoin = Math.max(...hourlyVolPerCoin, 1);

  const hourlyLaunchScores = Array.from({ length: 24 }, (_, h) => {
    const launches = hourlyLaunches[h];
    const volume = Math.round(hourlyVolume[h] * 100) / 100;
    const vol_per_coin = launches > 0 ? Math.round(volume / launches) : 0;
    const migrated = hourlyMigrated[h];
    const migration_rate = launches > 0 ? Number(((migrated / launches) * 100).toFixed(1)) : 0;
    const avg_mcap = launches > 0 ? Math.round(hourlyMcapSum[h] / launches) : 0;

    // Multi-factor Launch Quality Scoring (0 to 100):
    // 1. Volume liquidity depth (0 - 35 pts)
    const volScore = (volume / maxVol) * 35;
    // 2. Low competition / Volume-per-token ratio (0 - 30 pts)
    const vpcScore = (vol_per_coin / maxVolPerCoin) * 30;
    // 3. Historical migration / Raydium graduation rate (0 - 20 pts)
    const migScore = Math.min(20, (migration_rate / 35) * 20);
    // 4. Sample confidence & market presence (0 - 15 pts)
    const confScore = launches >= 8 ? 15 : (launches >= 4 ? 10 : (launches >= 1 ? 5 : 0));

    const score = Math.min(100, Math.round(volScore + vpcScore + migScore + confScore));
    const grade = score >= 80 ? 'A+' : (score >= 65 ? 'A' : (score >= 50 ? 'B' : (score >= 35 ? 'C' : 'D')));

    return {
      hour: h,
      hour_label: `${String(h).padStart(2, '0')}:00 UTC`,
      score,
      grade,
      launches,
      volume,
      vol_per_coin,
      migrated,
      migration_rate,
      avg_mcap,
      top_token: hourlyTopTokens[h] || null
    };
  });

  const sortedByScore = [...hourlyLaunchScores].sort((a, b) => b.score - a.score || b.volume - a.volume);
  const bestOverall = sortedByScore[0] || hourlyLaunchScores[0];

  const sortedByHourlyVol = [...hourlyLaunchScores].sort((a, b) => b.volume - a.volume);
  const bestVolume = sortedByHourlyVol[0] || hourlyLaunchScores[0];

  const candidateGrad = hourlyLaunchScores.filter(s => s.launches >= 2);
  const sortedByGrad = (candidateGrad.length > 0 ? candidateGrad : hourlyLaunchScores).sort((a, b) => b.migration_rate - a.migration_rate || b.volume - a.volume);
  const bestGraduation = sortedByGrad[0] || hourlyLaunchScores[0];

  const candidateVpc = hourlyLaunchScores.filter(s => s.launches >= 2);
  const sortedByVpc = (candidateVpc.length > 0 ? candidateVpc : hourlyLaunchScores).sort((a, b) => b.vol_per_coin - a.vol_per_coin || b.volume - a.volume);
  const bestLowComp = sortedByVpc[0] || hourlyLaunchScores[0];

  const candidateWorst = hourlyLaunchScores.filter(s => s.launches > 0);
  const sortedWorst = (candidateWorst.length > 0 ? candidateWorst : hourlyLaunchScores).sort((a, b) => a.score - b.score || a.volume - b.volume);
  const worstWindow = sortedWorst[0] || hourlyLaunchScores[0];

  const launchCalculator = {
    best_overall: bestOverall,
    best_volume: bestVolume,
    best_graduation: bestGraduation,
    best_low_competition: bestLowComp,
    worst_window: worstWindow,
    hourly_matrix: hourlyLaunchScores
  };

  return {
    timeframe,
    summary: {
      total_launches: totalCoins,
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
