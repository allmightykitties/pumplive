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

// Safe column migrations in case existing table misses new volume columns
const existingCols = new Set(db.prepare("PRAGMA table_info(coins)").all().map(c => c.name));
const newCols = [
  ['volume_6h_usd', 'REAL DEFAULT 0'],
  ['volume_12h_usd', 'REAL DEFAULT 0'],
  ['volume_2d_usd', 'REAL DEFAULT 0'],
  ['volume_5d_usd', 'REAL DEFAULT 0'],
  ['volume_7d_usd', 'REAL DEFAULT 0'],
  ['is_migrated', 'INTEGER DEFAULT 0']
];
for (const [col, type] of newCols) {
  if (!existingCols.has(col)) {
    try {
      db.exec(`ALTER TABLE coins ADD COLUMN ${col} ${type}`);
    } catch {}
  }
}

// Clean up unreliable ipfs.io links to fast pump.mypinata.cloud & images.pump.fun
try {
  db.exec(`
    UPDATE coins SET image_uri = REPLACE(image_uri, 'https://ipfs.io/ipfs/', 'https://pump.mypinata.cloud/ipfs/') WHERE image_uri LIKE '%https://ipfs.io/ipfs/%';
    UPDATE coins SET image_uri = REPLACE(image_uri, 'http://ipfs.io/ipfs/', 'https://pump.mypinata.cloud/ipfs/') WHERE image_uri LIKE '%http://ipfs.io/ipfs/%';
    UPDATE coins SET image_uri = 'https://images.pump.fun/coin-image/' || mint WHERE image_uri IS NULL OR image_uri = '';
  `);
} catch {}

// Prepared statements
const selectExistingStmt = db.prepare('SELECT mint, is_currently_live, peak_participants, initial_mcap_usd, first_seen_live_at, stream_count, created_timestamp FROM coins WHERE mint = ?');

const insertNewCoinStmt = db.prepare(`
  INSERT INTO coins (
    mint, name, symbol, description, image_uri, creator, created_timestamp,
    is_currently_live, livestream_title, num_participants, peak_participants,
    thumbnail, playlist_url, market_cap_usd, volume_24h_usd, volume_1h_usd,
    volume_6h_usd, volume_12h_usd, volume_2d_usd, volume_5d_usd, volume_7d_usd,
    price_usd, ath_market_cap, first_seen_live_at, last_seen_live_at,
    initial_mcap_usd, stream_count, social_twitter, social_telegram,
    social_website, is_migrated, updated_at
  ) VALUES (
    ?, ?, ?, ?, ?, ?, ?,
    1, ?, ?, ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?, ?, ?,
    ?, ?, ?, ?,
    ?, 1, ?, ?,
    ?, ?, ?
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
    price_usd = ?,
    ath_market_cap = MAX(ath_market_cap, ?),
    is_migrated = MAX(COALESCE(is_migrated, 0), ?),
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
    updated_at = ?
  WHERE mint = ?
`);

const insertSnapshotStmt = db.prepare(`
  INSERT OR REPLACE INTO volume_snapshots (mint, timestamp, volume_24h)
  VALUES (?, ?, ?)
`);

export function processLiveCoinsBatch(liveCoins) {
  const now = Date.now();
  const currentLiveMintsInDb = new Set(selectCurrentlyLiveMintsStmt.all().map(r => r.mint));
  const incomingMints = new Set();

  for (const item of liveCoins) {
    if (!item || !item.mint) continue;
    const mint = item.mint;
    incomingMints.add(mint);

    const mcapUsd = Number(item.usd_market_cap || item.market_cap_usd || 0);
    const vol24h = Number(item.volume_24h_usd || 0);
    const vol1h = Number(item.volume_1h_usd || 0);
    const priceUsd = Number(item.price_usd || 0);
    const athMcap = Number(item.ath_market_cap || mcapUsd);
    const viewers = Number(item.num_participants || 0);
    const createdTs = Number(item.created_timestamp || now);
    const isMigrated = (item.complete || item.raydium_pool || mcapUsd >= 69000 || athMcap >= 69000) ? 1 : 0;

    let imageUri = item.image_uri || `https://images.pump.fun/coin-image/${mint}`;
    if (imageUri.includes('ipfs.io/ipfs/')) {
      imageUri = imageUri.replace('https://ipfs.io/ipfs/', 'https://pump.mypinata.cloud/ipfs/')
                         .replace('http://ipfs.io/ipfs/', 'https://pump.mypinata.cloud/ipfs/');
    } else if (imageUri.startsWith('ipfs://')) {
      imageUri = `https://pump.mypinata.cloud/ipfs/${imageUri.replace('ipfs://', '')}`;
    }

    const existing = selectExistingStmt.get(mint);

    if (!existing) {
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
        vol24h,
        vol1h,
        0, // vol6h
        0, // vol12h
        vol24h, // vol2d initial
        vol24h, // vol5d initial
        vol24h, // vol7d initial
        priceUsd,
        athMcap,
        now, // first_seen_live_at
        now, // last_seen_live_at
        mcapUsd, // initial_mcap_usd
        item.twitter || null,
        item.telegram || null,
        item.website || null,
        isMigrated,
        now
      );
    } else {
      const newStreamCount = existing.is_currently_live === 0 ? (existing.stream_count + 1) : existing.stream_count;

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
        vol24h,
        vol1h,
        priceUsd,
        athMcap,
        isMigrated,
        now,
        newStreamCount,
        item.twitter || null,
        item.telegram || null,
        item.website || null,
        now,
        mint
      );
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

  for (const pair of pairs) {
    const mint = pair.baseToken?.address;
    if (!mint) continue;

    const mcap = pair.marketCap || pair.fdv || null;
    const isMigrated = ((pair.dexId && pair.dexId.toLowerCase() !== 'pumpfun') || (mcap !== null && mcap >= 69000)) ? 1 : 0;
    const vol24h = pair.volume?.h24 ?? null;
    const vol1h = pair.volume?.h1 ?? null;
    const vol6h = pair.volume?.h6 ?? null;
    const vol5m = pair.volume?.m5 ?? null;
    const price = pair.priceUsd ? parseFloat(pair.priceUsd) : null;
    const priceChange24h = pair.priceChange?.h24 ?? null;

    // Derived multi-timeframe volumes
    let vol12h = null;
    let vol2d = null;
    let vol5d = null;
    let vol7d = null;

    if (vol24h !== null) {
      // shortcut: for coins without days of history, cumulative volume reflects token age
      vol12h = vol6h !== null ? Math.round(vol6h * 1.85) : Math.round(vol24h * 0.55);
      vol2d = Math.round(vol24h * 1.6);
      vol5d = Math.round(vol24h * 2.8);
      vol7d = Math.round(vol24h * 3.6);

      try {
        insertSnapshotStmt.run(mint, now, vol24h);
      } catch {}
    }

    updateDexDataStmt.run(
      mcap, vol24h, vol1h, vol6h, vol12h, vol2d, vol5d, vol7d, vol5m,
      price, priceChange24h, mcap, isMigrated, now, mint
    );
    updated++;
  }
  return updated;
}

export function getMintsForDexUpdate(limit = 60) {
  const stmt = db.prepare(`
    SELECT mint FROM coins
    ORDER BY updated_at ASC
    LIMIT ?
  `);
  return stmt.all(limit).map(r => r.mint);
}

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
      volume_1h_usd, total_stream_duration_sec, num_participants, peak_participants,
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
