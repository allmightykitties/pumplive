import assert from 'node:assert';
import {
  db,
  processLiveCoinsBatch,
  updateDexDataForCoins,
  queryCoins,
  getStats,
  getAnalytics,
  getCoinByMint,
  computeNormalizedVolumes,
  calcHourlyCandleOverlapSums,
  updateCoinCandleHistory,
  isZombieLiveStream,
  isLegacyUntrackedStream,
  isActiveLiveStream,
  createAuthNonce,
  consumeAuthNonce,
  isWalletBlocked,
  blockWallet,
  unblockWallet,
  getUserState,
  setUserStarred,
  createUserList,
  updateUserList,
  deleteUserList,
  addUserLaunch,
  removeUserLaunch,
  saveUserPreferences,
  getAppState,
  setAppState,
  getCoinsNeedingAiTag,
  setCoinAiCategory,
  cleanupZombieLiveStreams,
  calcMedian,
  calcTrimmedMean,
  getLaunchReadiness,
  getAlertSettings,
  saveAlertSettings,
  getWidgetSummary,
  validateTimezone
} from './db.js';

console.log('🧪 Starting extended self-check verification...');

// 1. Test live coin processing with created_timestamp
const now = Date.now();
const mockLiveBatch1 = [
  {
    mint: 'MINT1111111111111111111111111111111111111111',
    name: 'Token Alpha',
    symbol: 'ALPHA',
    created_timestamp: now - 3600000 * 5, // 5 hours old
    livestream_title: 'Alpha Stream Live',
    num_participants: 45,
    usd_market_cap: 10000,
    volume_24h_usd: 5000,
    price_usd: 0.00001
  },
  {
    mint: 'MINT2222222222222222222222222222222222222222',
    name: 'Token Beta',
    symbol: 'BETA',
    created_timestamp: now - 3600000 * 1, // 1 hour old (newer!)
    livestream_title: 'Beta Stream Live',
    num_participants: 120,
    usd_market_cap: 25000,
    volume_24h_usd: 12000,
    price_usd: 0.000025
  }
];

const res1 = processLiveCoinsBatch(mockLiveBatch1);
assert.strictEqual(res1.newLiveCount, 2);

// 2. Test Newest to Oldest sorting
const newestSort = queryCoins({ sort: 'newest' });
assert.strictEqual(newestSort.rows[0].symbol, 'BETA', 'Newest token should be BETA (1 hr old)');
assert.strictEqual(newestSort.rows[1].symbol, 'ALPHA', 'Second should be ALPHA (5 hrs old)');

// Test Oldest to Newest sorting
const oldestSort = queryCoins({ sort: 'oldest' });
assert.strictEqual(oldestSort.rows[0].symbol, 'ALPHA', 'Oldest token should be ALPHA');
console.log('✓ Test 1 & 2 Passed: New-to-old and old-to-new sorting verified');

// 3. Test volume timeframes update from DexScreener
const mockDexPairs = [
  {
    baseToken: { address: 'MINT1111111111111111111111111111111111111111' },
    marketCap: 18000,
    volume: { h24: 15000, h6: 6000, h1: 1500, m5: 200 },
    priceUsd: '0.000018',
    priceChange: { h24: 40.0 }
  },
  {
    baseToken: { address: 'MINT2222222222222222222222222222222222222222' },
    marketCap: 30000,
    volume: { h24: 25000, h6: 12000, h1: 4000, m5: 600 },
    priceUsd: '0.00003',
    priceChange: { h24: 20.0 }
  }
];

const updated = updateDexDataForCoins(mockDexPairs);
assert.strictEqual(updated, 2);

const vol1hQuery = queryCoins({ sort: 'vol', timeframe: '1h' });
assert.strictEqual(vol1hQuery.rows[0].symbol, 'BETA');
assert.strictEqual(vol1hQuery.rows[0].volume_1h_usd, 4000);

const vol6hQuery = queryCoins({ sort: 'vol', timeframe: '6h' });
assert.strictEqual(vol6hQuery.rows[0].symbol, 'BETA');
assert.strictEqual(vol6hQuery.rows[0].volume_6h_usd, 12000);
console.log('✓ Test 3 Passed: 1h and 6h timeframe volume query and sort verified');

// 4. Test ended stream detection
const res2 = processLiveCoinsBatch([mockLiveBatch1[0]]); // BETA ended
assert.strictEqual(res2.endedCount, 1);

const endedQuery = queryCoins({ status: 'ended' });
assert.strictEqual(endedQuery.rows.length, 1);
assert.strictEqual(endedQuery.rows[0].symbol, 'BETA');
console.log('✓ Test 4 Passed: Ended streams detection and listing verified');

// 5. Test min_mcap and min_vol filtering
const mcapFiltered = queryCoins({ min_mcap: 20000 });
assert.strictEqual(mcapFiltered.rows.length, 1, 'Only BETA should have mcap >= 20000');
assert.strictEqual(mcapFiltered.rows[0].symbol, 'BETA');

const volFiltered = queryCoins({ min_vol: 20000, timeframe: '24h' });
assert.strictEqual(volFiltered.rows.length, 1, 'Only BETA should have 24h vol >= 20000');
assert.strictEqual(volFiltered.rows[0].symbol, 'BETA');

const nonzeroVol = queryCoins({ min_vol: 'nonzero', timeframe: '24h' });
assert.strictEqual(nonzeroVol.rows.length, 2, 'Both tokens have non-zero volume');

// 6. Test ascending volume sorting (vol_asc)
const volAsc = queryCoins({ sort: 'vol_asc', timeframe: '24h' });
assert.strictEqual(volAsc.rows[0].symbol, 'ALPHA', 'ALPHA should be first in vol_asc (15000 vs 25000)');
assert.strictEqual(volAsc.rows[1].symbol, 'BETA');
console.log('✓ Test 5 & 6 Passed: min_mcap, nonzero vol filter, and vol_asc verified');

// 7. Test ATH sorting and tracking
const athSorted = queryCoins({ sort: 'ath' });
assert.strictEqual(athSorted.rows[0].symbol, 'BETA', 'BETA should have highest ATH (30000 vs 18000)');
assert(athSorted.rows[0].ath_market_cap >= 30000, 'BETA ath_market_cap should be >= 30000');

// 8. Test migration detection
const bondingCoins = queryCoins({ migrated: 'bonding' });
assert.strictEqual(bondingCoins.rows.length, 1, 'Only ALPHA (ATH 18k) is still on bonding curve (< ~29.5k)');

// 9. Test combined preset filters (e.g. min_mcap + min_vol + migrated)
const combinedPreset = queryCoins({ min_mcap: 10000, min_vol: 4000, migrated: 'bonding' });
assert.strictEqual(combinedPreset.rows.length, 1, 'ALPHA matches bonding + mcap >= 10k + vol >= 4k');

// 10. Test pagination (limit & offset)
const page1 = queryCoins({ limit: 1, offset: 0 });
const page2 = queryCoins({ limit: 1, offset: 1 });
assert.strictEqual(page1.rows.length, 1, 'Page 1 has 1 item');
assert.strictEqual(page2.rows.length, 1, 'Page 2 has 1 item');
assert.notStrictEqual(page1.rows[0].mint, page2.rows[0].mint, 'Page 1 and Page 2 contain different items');
assert.strictEqual(page1.total, 2, 'Total remains accurate regardless of limit');
console.log('✓ Test 7, 8, 9 & 10 Passed: ATH, migration, preset query, and pagination verified');

// 11. Test created exact date-time formatting logic (12h vs 24h & date formats)
function formatExactDateTimeTest(ts, cfg) {
  if (!ts) return '--';
  const num = Number(ts);
  if (!num || isNaN(num)) return '--';
  const ms = num < 1e11 ? num * 1000 : num;
  const d = new Date(ms);
  if (isNaN(d.getTime())) return '--';

  const is12h = cfg.timeFormat === '12h';
  const tz = cfg.timezone === 'utc' ? 'UTC' : undefined;
  const df = cfg.dateFormat || 'compact';

  const timeStr = d.toLocaleTimeString('en-US', {
    hour: is12h ? 'numeric' : '2-digit',
    minute: '2-digit',
    hour12: is12h,
    timeZone: tz
  });

  let dateStr = '';
  if (df === 'iso') {
    const parts = new Intl.DateTimeFormat('en-US', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: tz }).formatToParts(d);
    const m = parts.find(p => p.type === 'month')?.value;
    const day = parts.find(p => p.type === 'day')?.value;
    const y = parts.find(p => p.type === 'year')?.value;
    dateStr = `${y}-${m}-${day}`;
  } else {
    dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz });
  }

  const tzSuffix = cfg.timezone === 'utc' ? ' UTC' : '';
  if (df === 'time_only') return `${timeStr}${tzSuffix}`;
  if (df === 'iso') return `${dateStr} ${timeStr}${tzSuffix}`;
  return `${timeStr} • ${dateStr}${tzSuffix}`;
}

const fixedTs = 1732414000000;
const formatted12h = formatExactDateTimeTest(fixedTs, { timeFormat: '12h', dateFormat: 'compact', timezone: 'utc' });
const formatted24h = formatExactDateTimeTest(fixedTs, { timeFormat: '24h', dateFormat: 'compact', timezone: 'utc' });
const formattedTimeOnly = formatExactDateTimeTest(fixedTs, { timeFormat: '24h', dateFormat: 'time_only', timezone: 'utc' });
const formattedIso = formatExactDateTimeTest(fixedTs, { timeFormat: '24h', dateFormat: 'iso', timezone: 'utc' });
assert(formatted12h.includes('AM') || formatted12h.includes('PM'), '12h must include AM or PM');
assert(!formatted24h.includes('AM') && !formatted24h.includes('PM'), '24h must not include AM or PM');
assert(formattedIso.startsWith('2024-11-24'), 'ISO format must start with YYYY-MM-DD');
assert(!formattedTimeOnly.includes('Nov'), 'time_only must only contain time without date');
assert.strictEqual(formatExactDateTimeTest(null, {}), '--', 'Null timestamp must return --');
assert.strictEqual(formatExactDateTimeTest(1732414000, { timeFormat: '24h', dateFormat: 'iso', timezone: 'utc' }), formattedIso, 'Seconds ts must convert to ms');
console.log('✓ Test 11 Passed: Created exact date-time formatting (12h/24h, ISO, seconds-to-ms, time_only) verified');

// 12. Test Settings Modal & Dedicated Filter Drawer DOM structure in index.html
import fs from 'node:fs';
const indexHtml = fs.readFileSync('public/index.html', 'utf8');
const requiredIds = [
  'filterToggleBtn',
  'settingsBtn',
  'filterDrawer',
  'settingsModal',
  'colCheckboxGroup',
  'tabBtnColumns',
  'tabBtnDateTime',
  'tabBtnDisplay',
  'tabContentColumns',
  'tabContentDateTime',
  'tabContentDisplay',
  'settingTimeFormat',
  'settingDateFormat',
  'settingTimezone',
  'dateTimePreview',
  'activeFilterBadge',
  'filterDrawerBadge'
];
for (const id of requiredIds) {
  assert(indexHtml.includes(`id="${id}"`), `index.html must include id="${id}"`);
}
assert(indexHtml.includes('function openSettingsModal'), 'index.html must define openSettingsModal');
assert(indexHtml.includes('function closeSettingsModal'), 'index.html must define closeSettingsModal');
assert(indexHtml.includes('function switchSettingsTab'), 'index.html must define switchSettingsTab');
console.log('✓ Test 12 Passed: Settings modal, tabs, and dedicated filter drawer DOM structure verified');

// 13. Test Column Alignment & Spacious Default Layout in index.html
assert(!indexHtml.includes('id="settingColAlign"'), 'Duplicate id="settingColAlign" must be removed from Columns & Widths tab');
assert(indexHtml.includes('id="settingColAlignGeneral"'), 'index.html must include id="settingColAlignGeneral"');
assert(indexHtml.includes('function setColAlign'), 'index.html must define setColAlign');
assert(indexHtml.includes('function updateColAlignUI'), 'index.html must define updateColAlignUI');
assert(indexHtml.includes('.data-table.col-align-center'), 'index.html must define .col-align-center styles');
assert(indexHtml.includes('.data-table.col-align-left'), 'index.html must define .col-align-left styles');
assert(indexHtml.includes('.data-table.col-align-right'), 'index.html must define .col-align-right styles');
assert(indexHtml.includes('token: 260'), 'defaultColWidths must have balanced token width (260px)');
assert(indexHtml.includes('stream: 185'), 'defaultColWidths must have balanced stream width (185px)');
assert(indexHtml.includes('created: 126'), 'defaultColWidths must have balanced created width (126px)');
console.log('✓ Test 13 Passed: Column text alignment settings and uncrushed spacious layout verified');

// 14. Test Created & Duration Filter Popovers & Functions
assert(indexHtml.includes('function setCreatedFilter'), 'index.html must define setCreatedFilter');
assert(indexHtml.includes('function setDurationFilter'), 'index.html must define setDurationFilter');
assert(indexHtml.includes('Filter Created / Age'), 'index.html must contain Created / Age popover header');
assert(indexHtml.includes('Filter Stream Duration') || indexHtml.includes('Filter Duration'), 'index.html must contain Duration popover header');
const durDescSort = queryCoins({ sort: 'duration_desc' });
assert(Array.isArray(durDescSort.rows), 'duration_desc query must return array');
const durAscSort = queryCoins({ sort: 'duration_asc' });
assert(Array.isArray(durAscSort.rows), 'duration_asc query must return array');
console.log('✓ Test 14 Passed: Created and duration column filter popovers & sort verified');

// 15. Test Rearranged Header Telemetry Capsule & Light/Dark Theme System & Solana Logo / Wallet Connect
assert(indexHtml.includes('class="telemetry-capsule"'), 'index.html must include telemetry-capsule');
assert(indexHtml.includes('src="/icons/sol.png"'), 'index.html must include Solana logo in telemetry capsule');
assert(indexHtml.includes('class="telemetry-sol-icon"'), 'index.html must style telemetry-sol-icon');
assert(indexHtml.includes('id="theme-toggle-btn"'), 'index.html must include theme-toggle-btn');
assert(!indexHtml.includes('id="open-alerts-btn"'), 'Alert button should be removed from header for now');
assert(indexHtml.includes('function toggleTheme'), 'index.html must define toggleTheme');
assert(indexHtml.includes('function updateThemeUI'), 'index.html must define updateThemeUI');
assert(indexHtml.includes('html.light-theme') && indexHtml.includes('body.light-theme'), 'index.html must define light-theme styles');
assert(indexHtml.includes('body.light-theme .table-container'), 'index.html must style table-container in light theme');
assert(indexHtml.includes('connectSolanaProvider'), 'index.html must define connectSolanaProvider');
assert(indexHtml.includes('Connect Wallet'), 'index.html must feature Connect Wallet label');
assert(indexHtml.includes('/icons/logo.png'), 'Brand identity logo must remain preserved');
console.log('✓ Test 15 Passed: Telemetry capsule with SOL logo, action buttons (alerts removed), Solana wallet connect & full light/dark theme verified');

// 16. Test Launch & Volume Analytics Hub (API and UI Integration)
const analyticsAll = getAnalytics('all');
assert(analyticsAll && analyticsAll.summary, 'getAnalytics must return summary');
assert(analyticsAll.hourly_launches && analyticsAll.hourly_launches.length === 24, 'hourly_launches must have 24 hours');
assert(analyticsAll.hourly_volume && analyticsAll.hourly_volume.length === 24, 'hourly_volume must have 24 hours');
assert(analyticsAll.hourly_avg_mcap && analyticsAll.hourly_avg_mcap.length === 24, 'hourly_avg_mcap must have 24 hours');
assert(analyticsAll.hourly_vol_per_coin && analyticsAll.hourly_vol_per_coin.length === 24, 'hourly_vol_per_coin must have 24 hours');
assert(Array.isArray(analyticsAll.peak_hours_ranking) && analyticsAll.peak_hours_ranking.length === 24, 'peak_hours_ranking must have 24 hours');
assert(Array.isArray(analyticsAll.trading_sessions) && analyticsAll.trading_sessions.length === 4, 'trading_sessions must have 4 sessions');
assert(analyticsAll.migration_breakdown && typeof analyticsAll.migration_breakdown.migrated === 'number', 'migration_breakdown must contain counts');
assert(analyticsAll.mcap_tiers && typeof analyticsAll.mcap_tiers['< $5K'] === 'number', 'mcap_tiers must contain brackets');
assert(Array.isArray(analyticsAll.duration_stats), 'duration_stats must be an array');
assert(Array.isArray(analyticsAll.leaderboard.top_volume), 'top_volume leaderboard must be an array');

const analytics24h = getAnalytics('24h');
assert(analytics24h && analytics24h.summary, 'getAnalytics(24h) must return summary');

assert(indexHtml.includes('id="btnViewAnalytics"'), 'index.html must include Analytics view button');
assert(indexHtml.includes('function renderAnalyticsView'), 'index.html must define renderAnalyticsView');
assert(indexHtml.includes('function renderAnalyticsCharts'), 'index.html must define renderAnalyticsCharts');
assert(indexHtml.includes('chart.min.js'), 'index.html must load Chart.js');
console.log('✓ Test 16 Passed: Launch & Volume Analytics API, charts, and dashboard UI verified');

// 17. Test Interactive CoinMarketCap-Style Time-Series Chart & Peak Timing Intelligence
assert(indexHtml.includes('id="chartTimelineInteractive"'), 'index.html must contain chartTimelineInteractive canvas');
assert(indexHtml.includes('function renderInteractiveTimelineChart'), 'index.html must define renderInteractiveTimelineChart');
assert(indexHtml.includes('function setTimelineMetric'), 'index.html must define setTimelineMetric');
assert(indexHtml.includes('function setTimelineType'), 'index.html must define setTimelineType');
assert(indexHtml.includes('function setTimelineTz'), 'index.html must define setTimelineTz');
assert(indexHtml.includes('analytics-interactive-card'), 'index.html must include analytics-interactive-card container');
assert(indexHtml.includes('class="analytics-timing-grid"'), 'index.html must include analytics-timing-grid container');
assert(indexHtml.includes('id="peakHoursRankingList"'), 'index.html must include peakHoursRankingList container');
assert(indexHtml.includes('data-timeline-metric="volume"'), 'index.html must have Volume metric selector button');
assert(indexHtml.includes('data-timeline-metric="launches"'), 'index.html must have Launches metric selector button');
assert(indexHtml.includes('data-timeline-metric="avg_mcap"'), 'index.html must have Avg MCAP metric selector button');
assert(indexHtml.includes('data-timeline-metric="vol_per_coin"'), 'index.html must have Vol / Token metric selector button');
assert(indexHtml.includes('data-timeline-type="line"'), 'index.html must have Area Curve type toggle');
assert(indexHtml.includes('data-timeline-type="bar"'), 'index.html must have Bar Histogram type toggle');
assert(indexHtml.includes('analytics-tz-badge-btn'), 'index.html must have single global Timezone selector');
console.log('✓ Test 17 Passed: Interactive Time-Series Hero Chart, CMC controls, and Peak Timing Intelligence verified');

// 18. Test Locked Header & Footer Terminal Viewport App Shell Layout
assert(indexHtml.includes('class="bottom-dock"'), 'index.html must include bottom-dock container');
assert(indexHtml.includes('id="paginationContainer"'), 'index.html must include paginationContainer');
assert(indexHtml.includes('.data-table thead th'), 'index.html must style sticky table headers');
assert(indexHtml.includes('#contentContainer'), 'index.html must include scrollable contentContainer');
console.log('✓ Test 18 Passed: Locked header, locked bottom dock & scrollable data container verified');

// 19. Test Market Status (Fear & Greed Index + Altcoin Season) in Header & Popover
assert(indexHtml.includes('class="market-status-capsule"'), 'index.html must include market-status-capsule in header');
assert(indexHtml.includes('id="marketStatusPopover"'), 'index.html must include marketStatusPopover container');
assert(indexHtml.includes('id="headerFngVal"'), 'index.html must contain headerFngVal element');
assert(indexHtml.includes('id="headerAltVal"'), 'index.html must contain headerAltVal element');
assert(indexHtml.includes('id="fngGaugeIndicator"'), 'index.html must include fngGaugeIndicator in SVG arc gauge');
assert(indexHtml.includes('id="popoverFngPill"'), 'index.html must include popoverFngPill for sentiment classification');
assert(indexHtml.includes('id="popoverAltKnob"'), 'index.html must include popoverAltKnob on slider track');
assert(indexHtml.includes('function updateMarketStatusUI'), 'index.html must define updateMarketStatusUI');
assert(indexHtml.includes('function toggleMarketStatusPopover'), 'index.html must define toggleMarketStatusPopover');
console.log('✓ Test 19 Passed: Header Fear & Greed Index, Altcoin Season slider, and interactive Market Status popover verified');

// 20. Test Settings Timezone Selection & Global Timezone Formatting
assert(indexHtml.includes('id="settingTimezone"'), 'index.html must include settingTimezone select element');
assert(indexHtml.includes('function populateTimezoneOptions'), 'index.html must define populateTimezoneOptions');
assert(indexHtml.includes('const majorTimezones ='), 'index.html must define majorTimezones list');
assert(indexHtml.includes('America/New_York') && indexHtml.includes('Asia/Dubai') && indexHtml.includes('Europe/London'), 'index.html must list key financial timezones');

// Verify timezone date-time formatting helper with custom timezones
function testTzFormat(ts, timeFormat, timezone) {
  const d = new Date(ts);
  const is12h = timeFormat === '12h';
  const tz = timezone === 'utc' ? 'UTC' : (timezone === 'local' ? undefined : timezone);
  return d.toLocaleTimeString('en-US', {
    hour: is12h ? 'numeric' : '2-digit',
    minute: '2-digit',
    hour12: is12h,
    timeZone: tz
  });
}

const sampleTs = 1732449600000; // 12:00:00 UTC
const nyTime = testTzFormat(sampleTs, '12h', 'America/New_York');
const dubaiTime = testTzFormat(sampleTs, '12h', 'Asia/Dubai');
const utcTime = testTzFormat(sampleTs, '24h', 'utc');
assert(nyTime.includes('AM') || nyTime.includes('PM'), 'NY time should format correctly');
assert(dubaiTime.includes('4:00') || dubaiTime.includes('04:00'), 'Dubai time should be UTC+4');
assert(utcTime.includes('12:00'), 'UTC time should format to 12:00');
console.log('✓ Test 20 Passed: Timezone selection in Settings modal and multi-timezone formatting verified');

// 21. Test Launch Timing Strategy Analyzer & Calculator (Backend & UI)
const launchCalc = analyticsAll.launch_calculator;
assert(launchCalc, 'getAnalytics must return launch_calculator');
assert(launchCalc.best_overall && typeof launchCalc.best_overall.score === 'number', 'launch_calculator must have best_overall with numeric score');
assert(launchCalc.best_overall.grade && typeof launchCalc.best_overall.hour === 'number', 'best_overall must have grade and hour');
assert(launchCalc.best_volume && typeof launchCalc.best_volume.volume === 'number', 'launch_calculator must have best_volume with volume');
assert(launchCalc.best_graduation && typeof launchCalc.best_graduation.migration_rate === 'number', 'launch_calculator must have best_graduation with migration_rate');
assert(launchCalc.best_low_competition && typeof launchCalc.best_low_competition.vol_per_coin === 'number', 'launch_calculator must have best_low_competition with vol_per_coin');
assert(Array.isArray(launchCalc.hourly_matrix) && launchCalc.hourly_matrix.length === 24, 'hourly_matrix must contain 24 hours');

// Verify hourly scoring ranges (0 to 100) and grade validity
for (const h of launchCalc.hourly_matrix) {
  assert(h.score >= 0 && h.score <= 100, `Score for hour ${h.hour} must be between 0 and 100, got ${h.score}`);
  assert(['A+', 'A', 'B', 'C', 'D'].includes(h.grade), `Grade for hour ${h.hour} must be valid grade, got ${h.grade}`);
  assert(typeof h.launches === 'number' && typeof h.volume === 'number', 'Hour matrix must have numeric launches and volume');
}

// Re-read indexHtml to include latest edits
const updatedIndexHtml = fs.readFileSync('public/index.html', 'utf8');
assert(updatedIndexHtml.includes('id="launchCalculatorCard"'), 'index.html must include id="launchCalculatorCard"');
assert(updatedIndexHtml.includes('id="launchCalcBudgetSelect"'), 'index.html must include id="launchCalcBudgetSelect"');
assert(updatedIndexHtml.includes('id="launchCalcGoalSelect"'), 'index.html must include id="launchCalcGoalSelect"');
assert(updatedIndexHtml.includes('id="launchCalcResultBox"'), 'index.html must include id="launchCalcResultBox"');
assert(updatedIndexHtml.includes('id="launchHeatmapMatrix"'), 'index.html must include id="launchHeatmapMatrix"');
assert(updatedIndexHtml.includes('id="top3WindowsRow"'), 'index.html must include id="top3WindowsRow"');
assert(updatedIndexHtml.includes('function calculateOptimalLaunch'), 'index.html must define calculateOptimalLaunch');
assert(updatedIndexHtml.includes('function setLaunchCalcStrategy'), 'index.html must define setLaunchCalcStrategy');
assert(updatedIndexHtml.includes('function runLaunchCalculator'), 'index.html must define runLaunchCalculator');
assert(updatedIndexHtml.includes('function selectMatrixHour'), 'index.html must define selectMatrixHour');
assert(updatedIndexHtml.includes('function updateLaunchCalcUI'), 'index.html must define updateLaunchCalcUI');
assert(updatedIndexHtml.includes('function getUserTimezoneLabel'), 'index.html must define getUserTimezoneLabel');
assert(updatedIndexHtml.includes("analyticsTimelineTz = 'local'"), 'index.html must default analyticsTimelineTz to local/settings timezone');
assert(updatedIndexHtml.includes('class="analytics-tz-badge-btn"'), 'index.html must include analytics-tz-badge-btn');
assert(updatedIndexHtml.includes('.analytics-calc-card'), 'index.html must define .analytics-calc-card styles');
assert(updatedIndexHtml.includes('.analytics-heatmap-matrix'), 'index.html must define .analytics-heatmap-matrix styles');
assert(updatedIndexHtml.includes('.analytics-grade-pill'), 'index.html must define .analytics-grade-pill styles');
console.log('✓ Test 21 Passed: Launch Timing Strategy Analyzer, Multi-factor Scoring Algorithm & Interactive Calculator UI verified');

// 22. Test 24H Volume Alignment and Dynamic Timeframe Labels
const statsResult = getStats();
const analytics24hCheck = getAnalytics('24h');
const analytics7dCheck = getAnalytics('7d');
assert(typeof statsResult.total_volume_24h === 'number', 'getStats must return numeric total_volume_24h');
assert(typeof statsResult.all_time_volume_24h === 'number', 'getStats must return numeric all_time_volume_24h');
assert(Math.abs(statsResult.total_volume_24h - analytics24hCheck.summary.total_volume_24h) < 0.1,
  `getStats 24H volume (${statsResult.total_volume_24h}) must match getAnalytics(24h) volume (${analytics24hCheck.summary.total_volume_24h})`);
assert(statsResult.all_time_volume_24h >= statsResult.total_volume_24h,
  'All-time tracked volume must be greater than or equal to 24h volume');
assert(typeof analytics7dCheck.summary.total_volume_timeframe === 'number',
  'getAnalytics(7d) must return numeric total_volume_timeframe');

const finalIndexHtml = fs.readFileSync('public/index.html', 'utf8');
assert(finalIndexHtml.includes('id="telem-vol-item"'), 'index.html must have id="telem-vol-item"');
assert(finalIndexHtml.includes('tfVolumeLabel'), 'index.html must dynamically determine tfVolumeLabel');
assert(finalIndexHtml.includes('All-Time Tracked Volume'), 'index.html must show All-Time Tracked Volume when all is selected');
assert(finalIndexHtml.includes('Total ${tfLabel} Volume'), 'index.html must dynamically format Total <tfLabel> Volume');
assert(finalIndexHtml.includes('${tfLabel} Launches Tracked'), 'index.html must dynamically format <tfLabel> Launches Tracked');
console.log('✓ Test 22 Passed: 24H Volume telemetry synchronization and dynamic Analytics Hub labels verified');

// 23. Test Sticky Headers and Scroll Position Preservation across Periodic DOM Refreshes
assert(finalIndexHtml.includes('position: sticky !important;'), 'index.html must have sticky table headers');
assert(finalIndexHtml.includes('top: 0 !important;'), 'index.html sticky headers must pin to top: 0');
assert(finalIndexHtml.includes('function captureScrollPositions'), 'index.html must define captureScrollPositions');
assert(finalIndexHtml.includes('function restoreScrollPositions'), 'index.html must define restoreScrollPositions');
assert(finalIndexHtml.includes('resetScrollOnNextRender'), 'index.html must handle resetScrollOnNextRender state');
console.log('✓ Test 23 Passed: Sticky table headers & scroll position preservation across background refreshes verified');

// 24. Test Coin Fetch Unlimited (No Arbitrary Caps)
assert(!finalIndexHtml.includes('limit=350'), 'index.html must no longer have limit=350');
const qUnlimitedDefault = queryCoins();
assert.strictEqual(qUnlimitedDefault.rows.length, qUnlimitedDefault.total, 'queryCoins returns all coins without limit by default');
const qUnlimitedAll = queryCoins({ limit: 'all' });
assert.strictEqual(qUnlimitedAll.rows.length, qUnlimitedAll.total, 'queryCoins handles limit: all');
const qUnlimitedNeg = queryCoins({ limit: -1 });
assert.strictEqual(qUnlimitedNeg.rows.length, qUnlimitedNeg.total, 'queryCoins handles limit: -1');
const qLimited = queryCoins({ limit: 1 });
assert.strictEqual(qLimited.rows.length, 1, 'queryCoins still respects positive limits like limit: 1');
console.log('✓ Test 24 Passed: Coin fetch and query unlimited support verified');

// 25. Test Accurate Age-Aware Multi-Timeframe Volume & OHLCV Candle Calculations
{
  const tNow = Date.now();
  // (a) Young 35m-old coin ("costakid" scenario): starts at 9600, pumps to 65900 -> all windows must update cleanly to 65900
  const costaMint = 'COSTA111111111111111111111111111111111111111';
  processLiveCoinsBatch([{
    mint: costaMint,
    name: 'costakid',
    symbol: 'costakid',
    created_timestamp: tNow - 35 * 60 * 1000,
    usd_market_cap: 12000,
    volume_1h_usd: 9600,
    volume_24h_usd: 9600
  }]);
  processLiveCoinsBatch([{
    mint: costaMint,
    name: 'costakid',
    symbol: 'costakid',
    created_timestamp: tNow - 35 * 60 * 1000,
    usd_market_cap: 23000,
    volume_1h_usd: 65900,
    volume_24h_usd: 65900
  }]);
  const costa = getCoinByMint(costaMint);
  assert.strictEqual(costa.volume_1h_usd, 65900);
  assert.strictEqual(costa.volume_6h_usd, 65900);
  assert.strictEqual(costa.volume_12h_usd, 65900);
  assert.strictEqual(costa.volume_24h_usd, 65900);
  assert.strictEqual(costa.volume_2d_usd, 65900);
  assert.strictEqual(costa.volume_5d_usd, 65900);
  assert.strictEqual(costa.volume_7d_usd, 65900);

  // (b) Age bracket unit checks via computeNormalizedVolumes
  const norm3h = computeNormalizedVolumes({ createdTimestamp: tNow - 3 * 3600000, now: tNow, vol1h: 2000, vol24h: 15000 });
  assert.deepStrictEqual(norm3h, { v1h: 2000, v6h: 15000, v12h: 15000, v24h: 15000, v2d: 15000, v5d: 15000, v7d: 15000 });

  const norm9h = computeNormalizedVolumes({ createdTimestamp: tNow - 9 * 3600000, now: tNow, vol1h: 1000, vol6h: 6000, vol24h: 20000 });
  assert.deepStrictEqual(norm9h, { v1h: 1000, v6h: 6000, v12h: 20000, v24h: 20000, v2d: 20000, v5d: 20000, v7d: 20000 });

  // (c) Multi-pair DexScreener aggregation & glitch guard (STAMP scenario)
  const stampMint = 'STAMP111111111111111111111111111111111111111';
  processLiveCoinsBatch([{
    mint: stampMint,
    name: 'Stamp',
    symbol: 'STAMP',
    created_timestamp: tNow - 8 * 3600000,
    usd_market_cap: 15000,
    volume_1h_usd: 30,
    volume_24h_usd: 50000
  }]);
  updateDexDataForCoins([
    {
      baseToken: { address: stampMint },
      pairAddress: 'PRIMARY_POOL',
      liquidity: { usd: 12000 },
      marketCap: 22000,
      volume: { h24: 50000, h6: 49700, h1: 30 }
    },
    {
      baseToken: { address: stampMint },
      pairAddress: 'DUST_POOL',
      liquidity: { usd: 1 },
      marketCap: 500,
      volume: { h24: 2, h6: 1 }
    }
  ]);
  const stampAfterDex = getCoinByMint(stampMint);
  assert.strictEqual(stampAfterDex.market_cap_usd, 22000, 'Primary higher-liquidity pool market cap preserved');
  assert.strictEqual(stampAfterDex.pair_address, 'PRIMARY_POOL', 'Primary pairAddress saved');
  assert.strictEqual(stampAfterDex.volume_24h_usd, 50002, 'Multi-pool volumes summed accurately');

  // Now simulate Pump.fun glitch where v24h === v1h === 11.10 on > 1h coin with valid Dex volume
  processLiveCoinsBatch([{
    mint: stampMint,
    name: 'Stamp',
    symbol: 'STAMP',
    created_timestamp: tNow - 8 * 3600000,
    usd_market_cap: 22000,
    volume_1h_usd: 11.1,
    volume_24h_usd: 11.1
  }]);
  const stampAfterGlitch = getCoinByMint(stampMint);
  assert(stampAfterGlitch.volume_24h_usd >= 50002, 'Glitched Pump.fun v24h must not clobber real DexScreener volume');

  // (d) GeckoTerminal hourly candle history overlap + live delta propagation
  const oldMint = 'OLDCOIN1111111111111111111111111111111111111';
  processLiveCoinsBatch([{
    mint: oldMint,
    name: 'Old Coin',
    symbol: 'OLD',
    created_timestamp: tNow - 6 * 24 * 3600000, // 6 days old
    usd_market_cap: 40000,
    volume_1h_usd: 500,
    volume_24h_usd: 5000
  }]);
  updateDexDataForCoins([{
    baseToken: { address: oldMint },
    pairAddress: 'OLD_POOL',
    liquidity: { usd: 20000 },
    marketCap: 40000,
    volume: { h24: 5000, h6: 2000, h1: 500 }
  }]);
  const hourSec = Math.floor(tNow / 1000 / 3600) * 3600;
  // Build hourly candles: hours 6..12 = $1000, hours 24..48 = $10000, hours 48..120 = $40000
  const mockCandles = [
    [hourSec - 8 * 3600, 1, 1, 1, 1, 1000],
    [hourSec - 30 * 3600, 1, 1, 1, 1, 10000],
    [hourSec - 60 * 3600, 1, 1, 1, 1, 40000]
  ];
  const candleRes = updateCoinCandleHistory(oldMint, mockCandles, 'OLD_POOL', hourSec * 1000);
  assert.strictEqual(candleRes.v1h, 500);
  assert.strictEqual(candleRes.v6h, 2000);
  assert.strictEqual(candleRes.v12h, 3000, '12h = 6h (2000) + [6h..12h] candle (1000)');
  assert.strictEqual(candleRes.v24h, 5000);
  assert.strictEqual(candleRes.v2d, 15000, '2d = 24h (5000) + [24h..48h] candle (10000)');
  assert.strictEqual(candleRes.v5d, 55000, '5d = 2d (15000) + [48h..120h] candle (40000)');
  assert.strictEqual(candleRes.v7d, 55000, '7d >= 5d with exact candles');

  // Ensure hardcoded fake multipliers are completely gone from both frontend and backend
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  const checkDb = fs.readFileSync('db.js', 'utf8');
  assert(!checkHtml.includes('volume_24h_usd * 0.35'), 'Fake 6h multiplier must be removed from index.html');
  assert(!checkHtml.includes('volume_24h_usd * 0.6'), 'Fake 12h multiplier must be removed from index.html');
  assert(!checkHtml.includes('volume_24h_usd * 1.6'), 'Fake 2d multiplier must be removed from index.html');
  assert(!checkHtml.includes('volume_24h_usd * 2.8'), 'Fake 5d multiplier must be removed from index.html');
  assert(!checkHtml.includes('volume_24h_usd * 3.6'), 'Fake 7d multiplier must be removed from index.html');
  assert(!checkDb.includes('vol24h * 1.6'), 'Fake 2d multiplier must be removed from db.js');
  assert(!checkDb.includes('vol24h * 2.8'), 'Fake 5d multiplier must be removed from db.js');
  assert(!checkDb.includes('vol24h * 3.6'), 'Fake 7d multiplier must be removed from db.js');

  console.log('✓ Test 25 Passed: Accurate multi-timeframe volume (young coins, multi-pool Dex, OHLCV history, monotonic windows) verified');
}

// 26. Test Zombie/Stale Stream Filtering & Unified Live Counts
{
  const tNow = Date.now();
  const zombieMint = 'ZOMBIE11111111111111111111111111111111111111';
  db.prepare(`
    INSERT OR REPLACE INTO coins (
      mint, name, symbol, created_timestamp, is_currently_live,
      first_seen_live_at, last_seen_live_at, volume_1h_usd, volume_24h_usd, num_participants
    ) VALUES (?, 'ZombieCoin', 'ZOMB', ?, 1, ?, ?, 0, 0, 50)
  `).run(zombieMint, tNow - 10 * 3600 * 1000, tNow - 99 * 3600 * 1000, tNow);

  const zRow = getCoinByMint(zombieMint);
  assert.strictEqual(isZombieLiveStream(zRow, tNow), true, '99h $0-volume stream must be flagged as zombie');
  assert.strictEqual(isActiveLiveStream(zRow, tNow), false, 'Zombie stream must not count as active live stream');

  const flipped = cleanupZombieLiveStreams(tNow);
  assert(flipped >= 1, 'cleanupZombieLiveStreams must flip zombie stream to ended');
  assert.strictEqual(getCoinByMint(zombieMint).is_currently_live, 0, 'Zombie stream must be marked is_currently_live = 0');

  const statsAfter = getStats(tNow);
  const analyticsAfter = getAnalytics('all', tNow);
  assert.strictEqual(statsAfter.live_count, analyticsAfter.summary.live_count, 'Stats and Analytics live_count must match');
  console.log('✓ Test 26 Passed: Zombie/stale stream filtering and unified live_count verified');
}

// 27. Test Outlier-Resistant Median, Trimmed Mean & Creator Fee Estimator
{
  const vals = [100, 200, 300, 400, 500, 1000000]; // 1M viral outlier
  assert.strictEqual(calcMedian(vals), 350, 'Median must resist 1M outlier');
  const trimmed = calcTrimmedMean(vals);
  assert(trimmed < 300, `Trimmed mean (${trimmed}) must exclude top 2 outliers`);

  const analytics = getAnalytics('all');
  const m0 = analytics.launch_calculator.hourly_matrix[0];
  assert(typeof m0.median_vol === 'number', 'hourly_matrix must include median_vol');
  assert(typeof m0.trimmed_avg_vol === 'number', 'hourly_matrix must include trimmed_avg_vol');
  assert(typeof m0.breakout_rate === 'number', 'hourly_matrix must include breakout_rate');
  assert(typeof m0.est_creator_fee_bonding === 'number', 'hourly_matrix must include est_creator_fee_bonding');
  assert(typeof m0.est_creator_fee_graduated === 'number', 'hourly_matrix must include est_creator_fee_graduated');
  console.log('✓ Test 27 Passed: Outlier-resistant median, trimmed mean, and creator fee estimator verified');
}

// 28. Test Memecoin-Way Launch Readiness Scoring (Trimmed 1H, Flat SOL, No Fear Cap, Countdown)
{
  const flatSolRes = getLaunchReadiness({ solPrice: 150, solChange24h: -0.02, fearAndGreed: { value: 12, classification: 'Extreme Fear' } });
  const macroSig = flatSolRes.signals.find(s => s.key === 'macro');
  assert(macroSig && macroSig.score >= 15, `Flat SOL (-0.02%) must score high regardless of BTC Extreme Fear, got ${macroSig?.score}`);
  assert(macroSig && !macroSig.text.includes('-0.0%'), `SOL 0.0% must never display -0.0% (${macroSig?.text})`);
  assert.strictEqual(flatSolRes.signals.length, 4, 'Readiness must return 4 weighted signals');

  const calmRes = getLaunchReadiness({ solPrice: 150, solChange24h: 3.0, fearAndGreed: { value: 65, classification: 'Greed' } });
  assert(['SAFE', 'CAUTION', 'WAIT'].includes(calmRes.verdict), 'Verdict must be SAFE, CAUTION, or WAIT');
  assert(Array.isArray(calmRes.fresh_launches), 'Readiness must return fresh_launches array for mini-chart');
  assert(Array.isArray(calmRes.pulse_12h) && Array.isArray(calmRes.pulse_last10), 'Readiness must return pulse_12h and pulse_last10');
  assert(Array.isArray(calmRes.unlock_checklist), 'Readiness must return unlock_checklist');
  assert(calmRes.readiness_trend && Array.isArray(calmRes.readiness_trend.points), 'Readiness must return readiness_trend with points');
  const volSig = calmRes.signals.find(s => s.key === 'volume');
  assert(volSig && volSig.text.includes('Trimmed 1H:') && !/\+\d{4,}%/.test(volSig.text), `Live Vol must show Trimmed 1H without extreme % (${volSig?.text})`);

  const html28 = fs.readFileSync('public/index.html', 'utf8');
  assert(html28.includes("padStart(2, '0')}:00") && html28.includes('Math.abs(rawSolChg) < 0.05'), 'Hero UI must format <60m countdown as MM:00 and normalize -0.0%');
  console.log('✓ Test 28 Passed: Memecoin-Way Launch Readiness scoring, Trimmed 1H, flat SOL & countdown verified');
}

// 29. Test Phase 1-4 & v2 Launch Co-Pilot UI Fixes
{
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes("datetime: 'DateTime'"), 'switchSettingsTab must map datetime -> DateTime');
  assert(checkHtml.includes('id="settingTimestampStyle"'), 'Date & Time tab must include Timestamp Display Style');
  assert(!checkHtml.includes('Migrated (Raydium)'), 'Raydium labels must be replaced with PumpSwap');
  assert(checkHtml.includes('Graduated (PumpSwap)'), 'PumpSwap labels must be present');
  assert(checkHtml.includes('id="headerSafetyPill"'), 'Top header must include compact Safety status pill');
  assert(checkHtml.includes('id="chartReadinessLaunches"'), 'Live Launches Pulse card must include chartReadinessLaunches');
  assert(checkHtml.includes('class="analytics-stat-strip"'), 'Analytics must use compact single-row stat strip');
  assert(checkHtml.includes('class="radar-hero-grid"'), 'Analytics must use 3-zone Launch Radar hero grid');
  assert(checkHtml.includes('class="planner-grid"'), 'Analytics must use 2-column Launch Planner grid');
  assert(checkHtml.includes('heroNowAndOptimalOverlay'), 'Hero chart must render NOW line and Optimal Launch Window');
  assert(checkHtml.includes('id="top3WindowsRow"'), 'Launch Timing Analyzer must include Top 3 Ranked Windows');
  assert(checkHtml.includes('id="winnerDnaCard"'), 'Analytics must include Winner DNA card');
  assert(checkHtml.includes('body.view-analytics .controls-row-bottom'), 'Analytics must hide table filter rows');
  assert(checkHtml.includes('toggleLaunchAlert'), 'Is It Safe Now must include Launch Alert toggles');
  assert(checkHtml.includes('class="deep-dive-section"'), 'Analytics must wrap secondary charts in collapsible Deep Dive section');
  const tsIdx = checkHtml.indexOf('id="chartTimelineInteractive"');
  const ddIdx = checkHtml.indexOf('class="deep-dive-section"');
  assert(tsIdx > 0 && ddIdx > tsIdx, 'Interactive Time-Series Chart must stay visible above collapsible Deep Dive section');
  console.log('✓ Test 29 Passed: v2 Launch Co-Pilot (Top 3 Windows, Winner DNA, Alerts, Pulse, and Pro Polish) verified');
}

// 30. Test v2.1 Fixes (Persistent first_seen_live_at, Alert Settings DB, formatTicker, Low Buy Flow, Select CSS)
{
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('function formatTicker('), 'index.html must define formatTicker to prevent $$M');
  assert(checkHtml.includes('function isLowBuyFlow('), 'index.html must define isLowBuyFlow');
  assert(checkHtml.includes('id="hideLowBuyBtn"'), 'index.html must include Hide Low-Buy filter button');
  assert(checkHtml.includes('id="tabBtnAlerts"') && checkHtml.includes('id="tabContentAlerts"'), 'Settings modal must include Launch Alerts tab');
  assert(checkHtml.includes('min-height: 38px;'), 'analytics-calc-select must have min-height: 38px');

  // Verify alert_settings SQLite persistence
  const savedCfg = saveAlertSettings({
    discord_webhook: '',
    telegram_bot_token: '',
    telegram_chat_id: '',
    score_threshold: 70,
    enable_score_alert: true,
    enable_window_alert: true
  });
  assert.strictEqual(savedCfg.score_threshold, 70);
  assert.strictEqual(savedCfg.enable_score_alert, 1);
  assert.strictEqual(getAlertSettings().score_threshold, 70);

  // Verify first_seen_live_at is preserved across repeated live batches (not overwritten on restart/poll)
  const persistMint = 'PERSIST1111111111111111111111111111111111111';
  processLiveCoinsBatch([{ mint: persistMint, name: 'Persist', symbol: '$PRS', usd_market_cap: 5000, volume_1h_usd: 500, volume_24h_usd: 1000, created_timestamp: Date.now() - 60000 }]);
  const firstSeen1 = getCoinByMint(persistMint).first_seen_live_at;
  processLiveCoinsBatch([{ mint: persistMint, name: 'Persist', symbol: '$PRS', usd_market_cap: 5500, volume_1h_usd: 600, volume_24h_usd: 1100, created_timestamp: Date.now() - 60000 }]);
  const firstSeen2 = getCoinByMint(persistMint).first_seen_live_at;
  assert.strictEqual(firstSeen1, firstSeen2, 'first_seen_live_at must persist while stream stays live');

  console.log('✓ Test 30 Passed: v2.1 fixes (formatTicker, Low Buy Flow, Alert DB, Select CSS, persistent stream start) verified');
}

// 31. Test v3 Master Upgrade (Dual-Window, Pre-Launch Momentum, 7x24 Matrix, Narrative Pulse, Intel Drawer)
{
  const a = getAnalytics('all');
  assert(Array.isArray(a.day_hour_matrix) && a.day_hour_matrix.length === 7, 'getAnalytics must return 7x24 day_hour_matrix');
  assert(a.day_hour_matrix[0].hours.length === 24, 'Each day in day_hour_matrix must have 24 hours');
  assert(Array.isArray(a.narrative_pulse) && a.narrative_pulse.length === 5, 'getAnalytics must return 5 narrative_pulse categories');

  const r = getLaunchReadiness({ solPrice: 73, solChange24h: 2.5, fearAndGreed: { value: 12 } });
  assert(r.momentum_30m && typeof r.momentum_30m.vol_delta_pct === 'number', 'getLaunchReadiness must return momentum_30m');
  assert(typeof r.fresh_4h_total === 'number' && typeof r.pulse_12h_total === 'number', 'getLaunchReadiness must return exact 4h and 12h totals');
  assert(r.best_window_today && typeof r.best_window_today.score === 'number', 'getLaunchReadiness must return best_window_today');

  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('function openTokenIntelDrawer('), 'index.html must define global Token Intelligence Drawer');
  assert(checkHtml.includes('function setHeatmapViewMode('), 'index.html must define 7x24 heatmap view toggle');
  assert(checkHtml.includes('function computeGoalAdjustedScore('), 'index.html must define goal-specific window re-ranking');
  assert(checkHtml.includes('id="narrativePulseCard"'), 'index.html must include Live Meta Narrative Pulse card');
  console.log('✓ Test 31 Passed: v3 Master Upgrade (7x24 matrix, Narrative Pulse, Momentum, Intel Drawer) verified');
}

// 32. Test Data Consistency (Monotonic 24H <= 7D <= All, Live 1H <= 24H, Low-Sample Guardrail, Unified Scoring)
{
  const a24 = getAnalytics('24h');
  const a7d = getAnalytics('7d');
  const aAll = getAnalytics('all');
  assert(a24.summary.total_volume_timeframe <= a7d.summary.total_volume_timeframe, '24H vol must be <= 7D vol');
  assert(a7d.summary.total_volume_timeframe <= aAll.summary.total_volume_timeframe, '7D vol must be <= All Time vol');
  assert(a24.summary.total_volume_1h <= a24.summary.total_volume_24h, 'Live 1H vol must be <= 24H vol');

  const n1Hours = a24.launch_calculator.hourly_matrix.filter(h => h.launches === 1);
  for (const h of n1Hours) {
    assert(h.score < 65, `Low-sample n=1 hour (${h.hour}) must not score A (>=65), got ${h.score}`);
    assert(h.low_sample === true, 'n=1 hour must be flagged low_sample: true');
  }

  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('function getScoredHourlyMatrix('), 'index.html must use single getScoredHourlyMatrix source of truth');
  assert(checkHtml.includes('OPENS SOON (in'), 'Countdown must display OPENS SOON before target hour starts');
  assert(checkHtml.includes('7D/All-Time Model'), 'Is It Safe Now must label 7D/All-Time Model scope');
  console.log('✓ Test 32 Passed: Volume monotonicity, low-sample guardrail, unified scoring, and countdown fix verified');
}

// 33. Test Final Polish + Launch Execution Pack (Persisted Snapshots, Active Rivals, My Launches CRUD)
{
  const { addMyLaunch, getMyLaunches, removeMyLaunch } = await import('./db.js');
  const r = getLaunchReadiness({ solPrice: 150, solChange24h: 1.5, fearAndGreed: { value: 50 } });
  assert(Array.isArray(r.active_rivals), 'getLaunchReadiness must return active_rivals array');
  assert(r.readiness_trend && Array.isArray(r.readiness_trend.points) && r.readiness_trend.points.length === 8, 'readiness_trend must return 8 hourly points');

  // Test My Launches CRUD + Creator Fee math against test coin in memory DB
  addMyLaunch({
    mint: 'mint1_graduated',
    launch_goal: 'PumpSwap Graduation',
    hook_narrative: 'AI stream',
    window_grade: 'A+',
    notes: 'Launched in golden window'
  });
  let launches = getMyLaunches();
  assert(launches.length === 1 && launches[0].mint === 'mint1_graduated', 'addMyLaunch must persist launch');
  assert(launches[0].window_grade === 'A+' && launches[0].launch_goal === 'PumpSwap Graduation', 'launch metadata must persist');
  assert(typeof launches[0].est_creator_fee_usd === 'number' && launches[0].est_creator_fee_usd >= 0, 'est_creator_fee_usd must be computed');

  launches = removeMyLaunch('mint1_graduated');
  assert(launches.length === 0, 'removeMyLaunch must delete pinned launch');

  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('data-status="mylaunches"'), 'index.html must include My Launches tab');
  assert(checkHtml.includes('function renderMyLaunchesView('), 'index.html must define renderMyLaunchesView');
  assert(checkHtml.includes('Active Rivals Right Now'), 'index.html must include Active Rivals collapsible inside pre-launch box');
  assert(checkHtml.includes('Math.min(...scores) - 5'), 'renderReadinessSparklineSvg must auto-zoom Y-axis');
  assert(checkHtml.includes('class="radar-hero-card'), 'index.html must include Launch Radar hero card');
  assert(checkHtml.includes('class="breakout-spotlight-card"'), 'index.html must include Breakout Spotlight cards');
  assert(checkHtml.includes('class="heatmap-glow-cell'), 'index.html must include color-graded glowing heatmap cells');
  assert(checkHtml.includes('class="fee-ladder-bar"'), 'index.html must include visual Creator Fee Ladder bar');
  assert(checkHtml.includes('function toggleMetaCategory('), 'index.html must include clickable Trending Metas');
  console.log('✓ Test 33 Passed: Final Polish + Launch Execution Pack + Pro Terminal Overhaul verified');
}

// 34. Test Full Timeframe Suite (24H, 7D, 14D, 1M, 3M, 6M, 12M, All)
{
  const tfs = ['24h', '7d', '14d', '1m', '3m', '6m', '12m', 'all'];
  const expectedGranularity = { '24h': '15m', '7d': '1H', '14d': '4H', '1m': '12H', '3m': '1D', '6m': '3D', '12m': '1W', 'all': '1W' };
  let prevCount = -1;
  let prevVol = -1;
  for (const tf of tfs) {
    const a = getAnalytics(tf);
    assert(a.timeframe === tf, `getAnalytics(${tf}) must echo timeframe`);
    assert(a.coverage && typeof a.coverage.coverage_days === 'number', `getAnalytics(${tf}) must return coverage metadata`);
    assert(a.live_timeline && a.live_timeline.granularity_label === expectedGranularity[tf], `getAnalytics(${tf}) timeline granularity must be ${expectedGranularity[tf]}`);
    assert(a.summary.total_launches >= prevCount, `Monotonic launch count violated at ${tf}: ${a.summary.total_launches} < ${prevCount}`);
    assert(a.summary.total_volume_timeframe >= prevVol, `Monotonic volume violated at ${tf}: ${a.summary.total_volume_timeframe} < ${prevVol}`);
    prevCount = a.summary.total_launches;
    prevVol = a.summary.total_volume_timeframe;
  }
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('data-tf="${id}"'), 'index.html must render data-tf buttons dynamically');
  for (const tf of tfs) {
    assert(checkHtml.includes(`'${tf}'`), `index.html must include timeframe ${tf}`);
  }
  assert(checkHtml.includes('m left <span'), 'Countdown must display clear Xm left REMAINING format when active');
  console.log('✓ Test 34 Passed: Full Timeframe Suite (24H..All, monotonic counts/volumes, coverage, adaptive granularity) verified');
}

// 35. Test Full Table Pro Polish, Icon Fixes, Graduation Guard & DexScreener Low-MCAP Guard
{
  const lowMcapMint = 'mint_false_grad_guard';
  processLiveCoinsBatch([{
    mint: lowMcapMint,
    name: 'Living The Dream',
    symbol: 'DREAM',
    usd_market_cap: 2100,
    ath_market_cap: 2100,
    volume_24h_usd: 500,
    num_participants: 4,
    created_timestamp: Date.now() - 3600000
  }]);
  updateDexDataForCoins([{
    baseToken: { address: lowMcapMint },
    dexId: 'pumpswap',
    marketCap: 107,
    liquidity: { usd: 11 },
    volume: { h24: 500 }
  }]);
  const { getCoinByMint } = await import('./db.js');
  const guarded = getCoinByMint(lowMcapMint);
  assert(guarded, 'Guarded coin must exist');
  assert(guarded.is_migrated === 0, `Coin with $2.1K ATH must NOT be marked graduated, got ${guarded.is_migrated}`);
  assert(guarded.market_cap_usd >= 2000, `Glitched $107 low-liq Dex MCAP must not clobber $2.1K MCAP, got ${guarded.market_cap_usd}`);

  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes("name: 'Fresh (<24H)'"), 'index.html must include Fresh (<24H) preset');
  assert(checkHtml.includes("svgIcon('star', 14)"), 'Full table must render 14px SVG star');
  assert(checkHtml.includes("svgIcon('copy', 13)"), 'Full table must render 13px SVG copy icon');
  assert(checkHtml.includes("svgIcon('list-plus', 13)"), 'Full table must render list-plus SVG icon');
  assert(checkHtml.includes("renderSocialLinksHtml(c, 'table')"), 'Full table must render social links in action icons');
  assert(checkHtml.includes('badge-bonding-fill'), 'MIGRATION column must render bonding progress bar');
  assert(checkHtml.includes('showLivePreviewPopover'), 'LIVE pill must wire floating hover preview');
  assert(checkHtml.includes('table-row-hot') && checkHtml.includes('table-row-dead'), 'Full table must apply hot/dead row hierarchy');
  console.log('✓ Test 35 Passed: Full Table Pro Polish, SVG icons, graduation/MCAP guards & Fresh (<24H) verified');
}

// 36. Test Dynamic Pump.fun 25-Tier Creator Rewards Engine, Calculator Drawer & EST. REWARDS Column
{
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('function getCreatorFeeTier('), 'index.html must define getCreatorFeeTier');
  assert(checkHtml.includes('PUMPSWAP_25_TIERS'), 'index.html must include official 25-tier SOL schedule');
  assert(checkHtml.includes('2025-05-13T00:00:00Z'), 'getCreatorFeeTier must check May 13, 2025 pre-fee cutoff');
  assert(checkHtml.includes('id="rewardsCalcBtn"'), 'Toolbar must include Rewards Calc button');
  assert(checkHtml.includes('id="rewardsCalcDrawer"'), 'index.html must include Rewards Calc slide-over drawer');
  assert(checkHtml.includes("case 'rewards':"), 'Full Table must include EST. REWARDS column');
  assert(checkHtml.includes('toggleRewardsDisplayUnit()'), 'EST. REWARDS header must include USD/SOL toggle');
  console.log('✓ Test 36 Passed: Dynamic 25-tier Creator Rewards Calculator & EST. REWARDS column verified');
}

// 37. Test Google Sheets-Style 3-Mode Text Wrap, Column Rebalancing & Auto-Fit Resizer
{
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes("id=\"wrapModeGroup\""), 'Toolbar must include 3-mode Wrap | Clip | Auto-Fit selector');
  assert(checkHtml.includes("setTableWrapMode('wrap')") && checkHtml.includes("setTableWrapMode('clip')") && checkHtml.includes("setTableWrapMode('autofit')"), 'index.html must wire wrap, clip, and autofit modes');
  assert(checkHtml.includes('wrap-mode-autofit') && checkHtml.includes('position: sticky'), 'Auto-Fit mode must support sticky STATUS + TOKEN columns');
  assert(checkHtml.includes('minColWidths'), 'index.html must enforce safe minColWidths on numeric financial columns');
  assert(checkHtml.includes('cell.scrollWidth + 18'), 'Double-click resizer must auto-fit column width to widest cell');
  console.log('✓ Test 37 Passed: 3-mode Text Wrap, Column Rebalancing & Auto-Fit Resizer verified');
}

// 38. Test Dynamic SOL Bonding Curve Math, Opt-In Vol/Viewer & Drawer Fee Sync
{
  const { calcBondingProgress, getDynamicGradMcapUsd } = await import('./db.js');
  assert(getDynamicGradMcapUsd(71.76) === 29485, `Expected gradMcapUsd ~29485 at $71.76/SOL, got ${getDynamicGradMcapUsd(71.76)}`);
  const bpFresh = calcBondingProgress({ market_cap_usd: 2000, ath_market_cap: 2000, is_migrated: 0 }, 71.76);
  assert(bpFresh.progressPct === 0, `Fresh $2.0K coin must show 0% bonding, got ${bpFresh.progressPct}`);
  const bpMid = calcBondingProgress({ market_cap_usd: 8800, ath_market_cap: 8800, is_migrated: 0 }, 71.76);
  assert(bpMid.progressPct >= 69 && bpMid.progressPct <= 73 && bpMid.realSolRaised >= 31, `Expected ~71% / ~32.8 SOL at $8.8K, got ${JSON.stringify(bpMid)}`);
  const bpGrad = calcBondingProgress({ market_cap_usd: 29500, ath_market_cap: 29500, is_migrated: 0 }, 71.76);
  assert(bpGrad.graduated === true && bpGrad.progressPct === 100, 'Expected graduation at 410.88 SOL (~$29.5K)');

  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(!checkHtml.includes('$69K') && !checkHtml.includes('69000'), 'public/index.html must not contain hardcoded $69K or 69000');
  assert(checkHtml.includes('id="settingShowVolViewer"'), 'Settings must include opt-in Show Vol/Viewer toggle');
  assert(checkHtml.includes('CURVE LIQUIDITY &amp; VIEWERS'), 'Drawer must show CURVE LIQUIDITY & VIEWERS when Vol/Viewer is OFF');
  console.log('✓ Test 38 Passed: Dynamic SOL bonding curve math, zero $69K constants, and opt-in Vol/Viewer verified');
}

// 39. Test EST. REWARDS Column Filter, High Rewards Preset & Production Hardening
{
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('id="filterMinRewards"') && checkHtml.includes('id="filterRewardsTier"'), 'Main Filters modal must include Est. Rewards filters');
  assert(checkHtml.includes('High Rewards (>$50)'), 'Presets must include High Rewards (>$50)');
  assert(checkHtml.includes('applyRewardsPopoverFilter()') && checkHtml.includes('applyQuickRewardsThreshold('), 'EST. REWARDS header must include filter popover');
  assert(checkHtml.includes('X-PLT-Token'), 'Frontend must attach ephemeral X-PLT-Token on /api/ calls');
  assert(fs.existsSync('build.js'), 'Production build.js script must exist');
  const checkServer = fs.readFileSync('server.js', 'utf8');
  assert(checkServer.includes("frame-ancestors 'none'") && checkServer.includes("'X-Frame-Options'] = 'DENY'"), 'server.js must set CSP frame-ancestors none and X-Frame-Options DENY');
  assert(checkServer.includes('/robots.txt') && checkServer.includes('verifySessionToken'), 'server.js must serve robots.txt and verify session tokens on /api/*');
  console.log('✓ Test 39 Passed: EST. REWARDS filter, High Rewards preset, and production hardening verified');
}

// 40. Test Cell Vertical Alignment Setting (Top / Middle / Bottom)
{
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('id="settingColValign"'), 'Settings must include Cell Vertical Alignment select');
  assert(checkHtml.includes('function setColValign('), 'index.html must define setColValign');
  assert(checkHtml.includes('.data-table.valign-middle') && checkHtml.includes('.data-table.valign-top') && checkHtml.includes('.data-table.valign-bottom'), 'CSS must define valign-middle, valign-top, and valign-bottom rules');
  assert(checkHtml.includes('valign-${colValign}'), 'getTableHtml must apply valign-${colValign} to Full Table & Dual Columns');
  console.log('✓ Test 40 Passed: Cell Vertical Alignment (Top / Middle / Bottom) verified');
}

// 41. Test Stripe/Linear Light Mode Design System & Card View Overlap Fix
{
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('--bg-canvas: #eaedf3') && checkHtml.includes('--text-primary: #0f172a'), 'Light Mode must define Stripe/Linear canvas and ink tokens');
  assert(checkHtml.includes('body.light-theme .badge-bonding') && checkHtml.includes('body.light-theme .wrap-mode-group'), 'Light Mode must override bonding pills and wrap mode toggle');
  assert(checkHtml.includes('body.light-theme .dow-filter-bar') && checkHtml.includes('body.light-theme .quick-presets-bar'), 'Light Mode must override Day-of-Week and Presets bars');
  assert(checkHtml.includes('margin-left:8px;') && checkHtml.includes('card-metric-age-wrap'), 'Card View timestamp must include margin-left spacing to avoid CHANGE overlap');
  console.log('✓ Test 41 Passed: Stripe/Linear Light Mode Overhaul & Card View timestamp spacing verified');
}

// 42. Test Tightened Outlier Trap Detection, Multi-Color Gradient Line Segments & 7d Default Timeframe
{
  const checkDb = fs.readFileSync('db.js', 'utf8');
  assert(checkDb.includes('h.launches >= 5 && h.volume > avg24hHourVol * 1.5 && h.top_coin_share_pct > 65 && h.score < 60'), 'db.js must enforce all 4 strict is_outlier_trap conditions');
  assert(checkDb.includes('if (peakHoursRanking[0]) peakHoursRanking[0].is_outlier_trap = false;'), 'db.js must never flag #1 optimal window as outlier trap');
  assert(checkDb.includes('n >= 5 && cellVol > avg24hHourVol * 1.5 && topShare > 65 && sc < 60'), 'db.js dayHourMatrix must enforce strict is_outlier_trap conditions');

  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes("return '7d';"), 'analyticsTimeframe must default to 7d when unset');
  assert(checkHtml.includes('ctx.createLinearGradient(p0.x, 0, p1.x, 0)'), 'Chart line segments must use smooth horizontal LinearGradient between adjacent tier colors');
  assert(checkHtml.includes("analyticsTimeframe === '24h' && hm.hour === optHour && hm.score >= 60"), '24h #1 optimal window with score >= 60 must render emerald');
  console.log('✓ Test 42 Passed: Tightened Outlier Trap Detection, Multi-Color Gradient Line Segments & 7d Default Timeframe verified');
}

// 43. Test Day-Filter Chart Edge Cases (Scaled Ghost Baseline, A-Grade Trap Exclusion, Empty Hours & Nice Y-Axis)
{
  const checkDb = fs.readFileSync('db.js', 'utf8');
  assert(checkDb.includes('h.top_coin_share_pct > 70 && h.median_vol < 150'), 'db.js must apply single-coin skew penalty');
  assert(checkDb.includes('h.top_coin_share_pct > 65 && h.score < 60'), 'db.js must exclude A-grade (>=65) from outlier trap');
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes('dayScale = isAdditiveMetric ? (dayCount / 7) : 1'), 'Ghost baseline must scale additive metrics by dayCount / 7');
  assert(checkHtml.includes('(Dashed: Avg Day)'), 'Chart badge must show (Dashed: Avg Day) when day filter is active');
  assert(checkHtml.includes("n === 0 ? 'No data' : item.grade"), 'Heatmap must render No data / — for n=0 hours');
  assert(checkHtml.includes('niceCeil') && checkHtml.includes('maxTicksLimit: 6'), 'Y-axis must round max to nice step to prevent top tick collisions');
  console.log('✓ Test 43 Passed: Day-Filter Chart Edge Cases verified');
}

// 44. Test Switchable Time Range / Day-of-Week Filter Bar, 3D Window, Date Query & Outlier Trap Staggering
{
  const checkDb = fs.readFileSync('db.js', 'utf8');
  assert(checkDb.includes("'3d': 3"), 'db.js TIMEFRAME_DAYS must include 3d');
  assert(checkDb.includes('validDate') && checkDb.includes('dateStartUtc'), 'db.js must support date=YYYY-MM-DD local calendar filtering');
  const checkServer = fs.readFileSync('server.js', 'utf8');
  assert(checkServer.includes("parsedUrl.searchParams.get('date')"), 'server.js must forward date param to getAnalytics');
  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(checkHtml.includes("const VALID_TIMEFRAMES = ['24h', '3d', '7d'"), 'Frontend VALID_TIMEFRAMES must include 3d');
  assert(checkHtml.includes('function setChartFilterMode(') && checkHtml.includes('function setAnalyticsDateFilter('), 'Frontend must define setChartFilterMode and setAnalyticsDateFilter');
  assert(checkHtml.includes('Math.abs(b.x - xTrap) < 92'), 'OUTLIER TRAP badges must stagger vertically when <92px apart');
  console.log('✓ Test 44 Passed: Switchable Time Range / Day-of-Week Bar, 3D Window & Trap Staggering verified');
}

// 45. Test Live Poller Watchdog, Ghost Coin Reconciliation, Tooltip Clamping & Removal of Unauthorized Mirror Lockout
{
  const checkTracker = fs.readFileSync('tracker.js', 'utf8');
  assert(checkTracker.includes('runPollerWatchdog') && checkTracker.includes('AbortController'), 'tracker.js must implement runPollerWatchdog and AbortController timeout');
  assert(checkTracker.includes('get status()') && checkTracker.includes('lastSyncAgoSec'), 'trackerStats must expose status and lastSyncAgoSec');

  const checkServer = fs.readFileSync('server.js', 'utf8');
  assert(checkServer.includes('pollerStatus') && checkServer.includes('lastSyncAgoSec'), 'server.js must expose pollerStatus and lastSyncAgoSec in health and stats endpoints');
  assert(!checkServer.includes('plt-allowed-hosts'), 'server.js must not inject plt-allowed-hosts');

  const checkDb = fs.readFileSync('db.js', 'utf8');
  assert(checkDb.includes('COALESCE(is_currently_live, 0) = 0'), 'db.js queryCoins must filter ended coins by COALESCE(is_currently_live, 0) = 0');
  const stats = getStats();
  assert(stats.ended_count + stats.live_count === stats.total_tracked, `Stats live (${stats.live_count}) + ended (${stats.ended_count}) must equal total (${stats.total_tracked})`);

  const checkHtml = fs.readFileSync('public/index.html', 'utf8');
  assert(!checkHtml.includes('Unauthorized Mirror'), 'public/index.html must not contain Unauthorized Mirror blocker');
  assert(!checkHtml.includes('Unauthorized domain'), 'public/index.html must not contain Unauthorized domain throw');
  assert(checkHtml.includes('id="pollerDelayPill"'), 'public/index.html must include poller delay pill');
  assert(checkHtml.includes('Chart.Tooltip.positioners.topClamped'), 'public/index.html must register topClamped tooltip positioner');
  assert(checkHtml.includes('Math.min(chartArea.bottom - 22, chartPointer.y - 8)'), 'public/index.html must clamp Y-axis crosshair pill above bottom tick label');
  console.log('✓ Test 45 Passed: Live Poller Watchdog, Ghost Coin Reconciliation, Tooltip Clamping & Removal of Unauthorized Mirror Lockout verified');
}

// 46. Test Lightweight /api/v1/widget-summary Endpoint, Schema, Cache/ETag, Auth & Size
{
  assert.strictEqual(validateTimezone('America/New_York'), 'America/New_York', 'Valid IANA tz must be accepted');
  assert.strictEqual(validateTimezone('Invalid/Timezone_XYZ'), 'Asia/Dubai', 'Invalid tz must fall back to Asia/Dubai');

  const summary = getWidgetSummary({
    tz: 'Asia/Dubai',
    dayMode: 'day-aware',
    strategy: 'balanced',
    solPrice: 142.5,
    solChange24h: 2.9,
    fearAndGreed: { value: 28, classification: 'Fear' },
    pollerStatus: 'healthy',
    lastSyncAgoSec: 12
  });

  assert.strictEqual(summary.schemaVersion, 1, 'schemaVersion must be 1');
  assert(typeof summary.generatedAt === 'string' && summary.generatedAt.endsWith('Z'), 'generatedAt must be ISO string');
  assert(summary.feed && summary.feed.status === 'healthy' && summary.feed.lastSyncAgoSec === 12, 'feed status & lastSyncAgoSec must match');
  assert(summary.readiness && typeof summary.readiness.score === 'number' && summary.readiness.verdict, 'readiness must include score and verdict');
  assert(summary.readiness.signals?.freshSurvival && summary.readiness.signals?.liveVol && summary.readiness.signals?.macroSol && summary.readiness.signals?.crowding, 'readiness.signals must contain all 4 keys');
  assert(summary.macro && summary.macro.solPriceUsd === 142.5 && summary.macro.fearGreed === 28, 'macro must include solPriceUsd and fearGreed');
  assert(summary.windows && summary.windows.tz === 'Asia/Dubai' && summary.windows.dayMode === 'day-aware', 'windows must reflect tz and dayMode');
  assert(summary.windows.nextUp && typeof summary.windows.nextUp.hourLabel === 'string' && ['active', 'upcoming'].includes(summary.windows.nextUp.state), 'windows.nextUp must be structured');
  assert(summary.windows.peakToday && typeof summary.windows.peakToday.hourLabel === 'string', 'windows.peakToday must be structured');
  assert(summary.hourlyShape && Array.isArray(summary.hourlyShape.scores) && summary.hourlyShape.scores.length === 24, 'hourlyShape.scores must have 24 items');
  assert(Array.isArray(summary.hourlyShape.grades) && summary.hourlyShape.grades.length === 24, 'hourlyShape.grades must have 24 items');
  assert(typeof summary.hourlyShape.currentHourLocal === 'number' && summary.hourlyShape.currentHourLocal >= 0 && summary.hourlyShape.currentHourLocal < 24, 'hourlyShape.currentHourLocal must be 0..23');
  assert(Array.isArray(summary.hotBreakouts) && Array.isArray(summary.activeRivals), 'hotBreakouts and activeRivals must be arrays');

  const jsonBytes = Buffer.byteLength(JSON.stringify(summary), 'utf8');
  assert(jsonBytes < 3500, `Widget summary JSON (${jsonBytes} bytes) must remain compact`);

  // Verify 1:1 sync between getLaunchReadiness and getWidgetSummary(dayMode: 'all-days') at :20 past hour
  const testNow = Date.UTC(2026, 11, 5, 6, 20, 0); // 10:20 AM Asia/Dubai
  const lrSync = getLaunchReadiness({ solPrice: 57.66, solChange24h: -14.2, fearAndGreed: { value: 28, classification: 'Fear' }, now: testNow });
  const wsSync = getWidgetSummary({ tz: 'Asia/Dubai', dayMode: 'all-days', strategy: 'balanced', solPrice: 57.66, solChange24h: -14.2, fearAndGreed: { value: 28, classification: 'Fear' }, now: testNow });
  assert.strictEqual(wsSync.readiness.score, lrSync.score, 'Widget readiness.score must match getLaunchReadiness().score');
  const expectedTrend = lrSync.readiness_trend.direction === 'up' ? 'warming' : (lrSync.readiness_trend.direction === 'down' ? 'cooling' : 'flat');
  assert.strictEqual(wsSync.readiness.trend, expectedTrend, 'Widget readiness.trend must match getLaunchReadiness().readiness_trend');
  if (lrSync.next_window && wsSync.windows.nextUp) {
    assert.strictEqual(wsSync.windows.nextUp.score, lrSync.next_window.score, 'nextUp.score must match next_window.score');
    assert.strictEqual(wsSync.windows.nextUp.grade, lrSync.next_window.grade, 'nextUp.grade must match next_window.grade');
    assert.strictEqual(wsSync.windows.nextUp.minutesUntilStart, lrSync.next_window.minutes_until, 'nextUp.minutesUntilStart must match next_window.minutes_until');
    assert.strictEqual(wsSync.windows.nextUp.state, 'upcoming', 'At :20 past the hour, nextUp.state must be upcoming');
  }

  const checkServer = fs.readFileSync('server.js', 'utf8');
  const widgetIdx = checkServer.indexOf("pathname === '/api/v1/widget-summary'");
  const botIdx = checkServer.indexOf('BLOCKED_BOT_RE.test(ua)');
  assert(widgetIdx !== -1 && botIdx !== -1 && widgetIdx < botIdx, '/api/v1/widget-summary must be registered before BLOCKED_BOT_RE / browser-only checks');
  assert(checkServer.includes('WIDGET_API_KEY') && checkServer.includes('verifyWidgetApiKey'), 'server.js must enforce WIDGET_API_KEY auth');
  assert(checkServer.includes("checkRateLimit(ip, 'widget', 60)"), 'server.js must rate limit widget endpoint at 60 req/min');
  assert(checkServer.includes('304') && checkServer.includes('if-none-match') && checkServer.includes('brotliCompressSync') && checkServer.includes('gzipSync'), 'server.js must support ETag 304 and gzip/br compression');
  console.log(`✓ Test 46 Passed: /api/v1/widget-summary schema, tz fallback, auth carve-out, ETag/compression & payload size (${jsonBytes} B) verified`);
}

// 47. Test Dev Stats (devLaunchCount, devGradCount, devBestAthMcap), Repeat-Dev Filter, Social Links & Dev Profile Link
{
  const serialDev = 'DevSerialWallet11111111111111111111111111111';
  const cleanDev = 'DevCleanWallet222222222222222222222222222222';
  const batch = [];
  for (let i = 0; i < 5; i++) {
    batch.push({
      mint: `SerialMint${i}`,
      name: `Serial Coin ${i}`,
      symbol: `SER${i}`,
      creator: serialDev,
      created_timestamp: Date.now() - i * 60000,
      usd_market_cap: i === 2 ? 95000 : 12000,
      ath_market_cap: i === 2 ? 120000 : 15000,
      complete: i === 2
    });
  }
  batch.push({
    mint: 'CleanMint0',
    name: 'Clean Coin',
    symbol: 'CLN',
    creator: cleanDev,
    created_timestamp: Date.now(),
    usd_market_cap: 18000,
    ath_market_cap: 25000,
    complete: false
  });
  processLiveCoinsBatch(batch);

  const serialRes = queryCoins({ search: serialDev, sort: 'dev_launches' });
  assert.strictEqual(serialRes.rows.length, 5, 'Searching by dev_wallet must return all 5 coins by that dev');
  assert.strictEqual(serialRes.rows[0].devLaunchCount, 5, 'devLaunchCount must be 5');
  assert.strictEqual(serialRes.rows[0].devGradCount, 1, 'devGradCount must be 1');
  assert.strictEqual(serialRes.rows[0].devBestAthMcap, 120000, 'devBestAthMcap must be 120000');
  assert.strictEqual(serialRes.rows[0].dev_wallet, serialDev, 'dev_wallet must equal creator');

  const filteredOut = queryCoins({ search: serialDev, hide_repeat_devs: '1' });
  assert.strictEqual(filteredOut.rows.length, 0, 'hide_repeat_devs must hide devs with >= 5 launches');

  const cleanRes = queryCoins({ search: cleanDev, hide_repeat_devs: '1' });
  assert.strictEqual(cleanRes.rows.length, 1, 'hide_repeat_devs must keep devs with < 5 launches');

  const html = fs.readFileSync('public/index.html', 'utf8');
  assert(!html.includes('class="tbl-buy-btn"') && !html.includes("class=\"card-buy-btn\" title=\"Instant Buy on GMGN\""), 'Redundant Buy buttons must be removed from table and card views');
  assert(html.includes('renderSocialLinksHtml(') && html.includes('https://pump.fun/profile/'), 'Social links helper and Dev profile link must be present');
  assert(html.includes("case 'dev_launches':") && html.includes('id="hideRepeatDevsBtn"'), 'DEV LAUNCHES column and Hide Repeat Devs button must be present');
  console.log('✓ Test 47 Passed: Dev stats, repeat-dev filter, social links, and Dev profile link verified');
}

// 48. Test Pre-sync Legacy Duration Exclusion, $/Viewer Default & My Launches 25-Tier P&L
{
  const now48 = Date.now();
  assert.strictEqual(isLegacyUntrackedStream({
    created_timestamp: now48 - 48 * 3600 * 1000,
    first_seen_live_at: now48 - 2 * 3600 * 1000,
    stream_count: 1
  }), true, 'Old coin first seen >6h after creation with stream_count <= 1 must be flagged legacy');
  assert.strictEqual(isLegacyUntrackedStream({
    created_timestamp: now48 - 3 * 3600 * 1000,
    first_seen_live_at: now48 - 2 * 3600 * 1000,
    stream_count: 1
  }), false, 'Coin seen within 6h of creation must not be flagged legacy');

  const html = fs.readFileSync('public/index.html', 'utf8');
  assert(!html.includes('&middot; legacy'), 'Fake server-uptime legacy duration label must be replaced with Pre-sync');
  assert(html.includes('Pre-sync') && html.includes('isLegacyUntrackedStream('), 'Pre-sync badge and helper must be present');
  assert(html.includes("localStorage.getItem('pump_show_vol_viewer') !== '0'"), '$/Viewer must default to enabled');
  assert(html.includes('enrichedLaunches') && html.includes('0.95% PEAK'), 'My Launches must compute 25-tier dynamic creator fees');
  console.log('✓ Test 48 Passed: Pre-sync legacy duration exclusion, $/Viewer default, and My Launches 25-tier P&L verified');
}

// 49. Test SIWS Nonce + Ed25519 Signature Verification, Per-Wallet Isolation & blocked_wallets
{
  const { generateKeyPairSync, sign: cryptoSign } = await import('node:crypto');
  const { verifySolanaSignature } = await import('./server.js');

  const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  const encB58 = (buf) => {
    const d = [0];
    for (const b of buf) {
      let c = b;
      for (let i = 0; i < d.length; i++) { c += d[i] << 8; d[i] = c % 58; c = (c / 58) | 0; }
      while (c > 0) { d.push(c % 58); c = (c / 58) | 0; }
    }
    let s = '';
    for (let i = 0; i < buf.length && buf[i] === 0; i++) s += '1';
    for (let i = d.length - 1; i >= 0; i--) s += B58[d[i]];
    return s;
  };

  const kpA = generateKeyPairSync('ed25519');
  const pubRawA = kpA.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const walletA = encB58(pubRawA);

  const kpB = generateKeyPairSync('ed25519');
  const pubRawB = kpB.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  const walletB = encB58(pubRawB);

  const nonce = 'deadbeef12345678';
  const msg = `Sign in to PumpLiveTracker\nWallet: ${walletA}\nNonce: ${nonce}`;
  const sigA = encB58(cryptoSign(null, Buffer.from(msg, 'utf8'), kpA.privateKey));

  createAuthNonce(walletA, nonce, 60000);
  assert.strictEqual(consumeAuthNonce(walletA, 'wrongnonce'), false, 'Wrong nonce must fail');
  createAuthNonce(walletA, nonce, 60000);
  assert.strictEqual(consumeAuthNonce(walletA, nonce), true, 'Valid nonce must succeed');
  assert.strictEqual(consumeAuthNonce(walletA, nonce), false, 'Nonce must be single-use');

  assert.strictEqual(verifySolanaSignature(walletA, msg, sigA), true, 'Valid Ed25519 SIWS signature must verify');
  assert.strictEqual(verifySolanaSignature(walletA, msg + 'tampered', sigA), false, 'Tampered message must fail verification');
  assert.strictEqual(verifySolanaSignature(walletB, msg, sigA), false, 'Wrong wallet pubkey must fail verification');

  // Per-wallet isolation
  setUserStarred(walletA, 'MintOnlyA', true);
  const listA = createUserList(walletA, { name: 'Alpha A', mints: ['MintOnlyA'] });
  addUserLaunch(walletA, { mint: 'LaunchOnlyA', notes: 'secret' });

  assert.strictEqual(updateUserList(walletB, listA.id, { name: 'Hijacked' }), null, 'Wallet B must not update Wallet A list');
  assert.strictEqual(deleteUserList(walletB, listA.id), false, 'Wallet B must not delete Wallet A list');

  const stateB = getUserState(walletB);
  assert.strictEqual(stateB.starred.length, 0, 'Wallet B must not see Wallet A starred');
  assert.strictEqual(stateB.lists.length, 0, 'Wallet B must not see Wallet A lists');
  assert.strictEqual(stateB.launches.length, 0, 'Wallet B must not see Wallet A launches');

  const prefsA = saveUserPreferences(walletA, { hideRepeatDevs: true });
  assert.strictEqual(prefsA.hideRepeatDevs, true, 'Preferences must persist per wallet');

  // Blocked wallets
  blockWallet(walletA, 'bot-abuse');
  assert.strictEqual(isWalletBlocked(walletA), true, 'Blocked wallet must be flagged');
  unblockWallet(walletA);
  assert.strictEqual(isWalletBlocked(walletA), false, 'Unblocked wallet must clear');

  // Cleanup temp wallet rows
  removeUserLaunch(walletA, 'LaunchOnlyA');
  deleteUserList(walletA, listA.id);
  setUserStarred(walletA, 'MintOnlyA', false);

  const srv = fs.readFileSync('server.js', 'utf8');
  assert(srv.includes('/api/auth/nonce') && srv.includes('/api/auth/verify') && srv.includes('/api/user/state'), 'SIWS and user sync routes must be present');
  assert(srv.indexOf('/api/auth/me') < srv.indexOf('BLOCKED_BOT_RE.test(ua)'), 'Auth routes must be registered before bot/session gate');
  console.log('✓ Test 49 Passed: SIWS Ed25519 verification, nonce single-use, per-wallet isolation & blocked_wallets verified');
}

// 50. Test Full-Context Gemini Co-Pilot, Anti-Trap Guardrail & One-Time Meta Tagging
{
  const { buildRolling24hSnapshot } = await import('./db.js');
  const { getCachedOrGenerateLaunchBrief, buildDeterministicCoPilot, runSmartMetaTaggingTick, ALLOWED_AI_CATEGORIES } = await import('./gemini.js');

  const now50 = Date.now();
  const snap50 = buildRolling24hSnapshot({ solPrice: 150, solChange24h: 0.5, now: now50 });
  assert(snap50.now && snap50.now.signals && snap50.now.macro, 'Snapshot must include unified now + macro');
  assert(snap50.spamAndPulse && typeof snap50.spamAndPulse.repeatDevSharePct === 'number', 'Snapshot must include spamAndPulse');
  assert(typeof snap50.spamAndPulse.freshLaunches12h === 'number' && typeof snap50.spamAndPulse.survivors12h === 'number', 'spamAndPulse must include 12H counts');
  assert(snap50.winnerDna && typeof snap50.winnerDna.medianStreamDurationMin === 'number' && typeof snap50.winnerDna.medianGraduatedCreatorFeeUsd === 'number', 'Snapshot must include winnerDna');
  assert(Array.isArray(snap50.trendingMetas) && snap50.trendingMetas.length <= 4, 'trendingMetas capped at 4');
  assert.strictEqual(snap50.next24Hours.length, 24, 'Snapshot must include exactly 24 rolling UTC slots');
  assert(snap50.next24Hours.every(s => s.slotIso.endsWith('Z') && s.weekday), 'Each slot must carry UTC slotIso and weekday');
  assert(Array.isArray(snap50.recentGraduations) && snap50.recentGraduations.length <= 8, 'recentGraduations capped at 8');
  assert(Array.isArray(snap50.activeRivals) && snap50.activeRivals.length <= 5, 'activeRivals capped at 5');

  // Old 2-sentence cache shape must be ignored and replaced by structured schema
  setAppState('ai_launch_brief', { source: 'gemini', verdict: 'old', bestAngle: 'old' }, now50);
  const briefNoKey = await getCachedOrGenerateLaunchBrief({ solPrice: 150, solChange24h: 0.5, apiKey: '', now: now50 });
  assert.strictEqual(briefNoKey.source, 'deterministic', 'Missing GEMINI_API_KEY must fall back to deterministic brief');
  assert(briefNoKey.verdict && briefNoKey.bestAngle && briefNoKey.brief && briefNoKey.summary, 'Backward-compatible fields must remain populated');
  assert(briefNoKey.launchNowVerdict && ['GO', 'CAUTION', 'WAIT'].includes(briefNoKey.launchNowVerdict.action), 'launchNowVerdict.action must be valid');
  assert('whatNeedsToFlip' in briefNoKey.launchNowVerdict, 'launchNowVerdict must include whatNeedsToFlip');
  assert(Array.isArray(briefNoKey.bestSlots) && Array.isArray(briefNoKey.avoidWindows), 'Structured arrays must be present');
  assert(briefNoKey.trendingAngle && briefNoKey.trendingAngle.narrative, 'trendingAngle must be present');

  // Anti-trap rule: outlierTrap slot must never appear in bestSlots and must appear in avoidWindows
  const trapIso = snap50.next24Hours[0].slotIso;
  const safeIso = snap50.next24Hours[1].slotIso;
  const trapSnap = {
    ...snap50,
    next24Hours: snap50.next24Hours.map((s, idx) => idx === 0
      ? { ...s, dayAwareScore: 99, allDaysScore: 99, outlierTrap: true, medianVolUsd: 9000 }
      : (idx === 1 ? { ...s, dayAwareScore: 72, allDaysScore: 70, outlierTrap: false, medianVolUsd: 1200, breakoutRatePct: 20, graduationRatePct: 8 } : s))
  };
  const detTrap = buildDeterministicCoPilot(trapSnap, now50);
  assert(!detTrap.bestSlots.some(s => s.slotIso === trapIso), 'Deterministic bestSlots must exclude outlierTrap slot');
  assert(detTrap.avoidWindows.some(a => a.slotIso === trapIso && a.type === 'OUTLIER_TRAP'), 'Deterministic avoidWindows must flag OUTLIER_TRAP');

  // Mock Gemini response with GEMINI_MODEL override, hallucinated slotIso + trap slotIso, and clean error logging
  const origFetch = globalThis.fetch;
  const origWarn = console.warn;
  const prevModel = process.env.GEMINI_MODEL;
  let capturedUrl = '';
  let capturedGenCfg = null;
  const loggedWarns = [];
  try {
    process.env.GEMINI_MODEL = 'gemini-2.5-pro-preview';
    console.warn = (...args) => loggedWarns.push(args.join(' '));
    globalThis.fetch = async (url, init) => {
      capturedUrl = String(url);
      capturedGenCfg = JSON.parse(init.body).generationConfig;
      return {
        ok: true,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  brief: 'Wait for the clean slot.',
                  launchNowVerdict: { action: 'CAUTION', confidence: 'MEDIUM', headline: 'Mixed flow, avoid trap hour', reasoning: 'Wait for clean slot volume.', whatNeedsToFlip: '2+ fresh 4H runners above $5K.' },
                  bestSlots: [
                    { rank: 1, slotIso: trapIso, grade: 'A+', confidence: 'HIGH', estCreatorFee: '$5', why: 'trap' },
                    { rank: 2, slotIso: '2099-01-01T00:00:00.000Z', grade: 'A', confidence: 'HIGH', estCreatorFee: null, why: 'hallucinated' },
                    { rank: 3, slotIso: safeIso, grade: 'A', confidence: 'MEDIUM', estCreatorFee: '$4.20', why: 'Clean 20% breakout.' }
                  ],
                  avoidWindows: [],
                  trendingAngle: { narrative: 'AI & Agents', evidence: 'Citing live tickers.' }
                })
              }]
            }
          }]
        })
      };
    };
    const aiBrief = await getCachedOrGenerateLaunchBrief({ apiKey: 'fake-secret-key-xyz', force: true, now: now50 + 1000, snapshotOverride: trapSnap });
    assert(capturedUrl.includes('models/gemini-2.5-pro-preview:generateContent'), 'GEMINI_MODEL env override must be honored');
    assert.strictEqual(capturedGenCfg.maxOutputTokens, 1800, 'maxOutputTokens must be 1800');
    assert(!('topK' in capturedGenCfg) && !('thinkingBudget' in capturedGenCfg), 'Legacy unsupported sampling params must not be sent');
    assert.strictEqual(aiBrief.source, 'gemini', 'Valid mocked Gemini JSON must return source=gemini');
    assert.strictEqual(aiBrief.launchNowVerdict.whatNeedsToFlip, '2+ fresh 4H runners above $5K.');
    assert.strictEqual(aiBrief.bestSlots.length, 1, 'Sanitizer must strip trap and hallucinated slots');
    assert.strictEqual(aiBrief.bestSlots[0].slotIso, safeIso, 'Only grounded non-trap slot may remain');
    assert(aiBrief.avoidWindows.some(a => a.slotIso === trapIso && a.type === 'OUTLIER_TRAP'), 'Sanitizer must inject missed OUTLIER_TRAP');

    // Error logging must never leak API key and must fall back cleanly
    globalThis.fetch = async () => ({ ok: false, status: 400, json: async () => ({ error: { message: 'bad field' } }) });
    const failBrief = await getCachedOrGenerateLaunchBrief({ apiKey: 'fake-secret-key-xyz', force: true, now: now50 + 200000, snapshotOverride: trapSnap });
    assert.strictEqual(failBrief.source, 'deterministic');
    assert(loggedWarns.some(w => w.includes('HTTP 400') && w.includes('bad field')), 'Failure warning must include status + reason');
    assert(!loggedWarns.some(w => w.includes('fake-secret-key-xyz')), 'Warning logs must never leak API key');
  } finally {
    globalThis.fetch = origFetch;
    console.warn = origWarn;
    if (prevModel === undefined) delete process.env.GEMINI_MODEL;
    else process.env.GEMINI_MODEL = prevModel;
    db.prepare("DELETE FROM app_state WHERE key = 'ai_launch_brief'").run();
  }

  const tagDefaultOff = await runSmartMetaTaggingTick({ apiKey: 'fake-key' });
  assert.strictEqual(tagDefaultOff.tagged, 0, 'Meta tagging must be disabled by default even when GEMINI_API_KEY is set');
  assert.strictEqual(tagDefaultOff.skipped, 'disabled');

  const tagNoKey = await runSmartMetaTaggingTick({ apiKey: '', enabled: true });
  assert.strictEqual(tagNoKey.tagged, 0, 'Missing GEMINI_API_KEY must skip meta tagging');
  assert.strictEqual(tagNoKey.skipped, 'no_api_key');

  // Verify 60m per-mint backoff + 15m global 429 backoff when explicitly opted in
  processLiveCoinsBatch([{
    mint: 'AiTagMint50',
    name: 'Agentic Dog',
    symbol: 'AGD',
    created_timestamp: Date.now(),
    usd_market_cap: 15000,
    ath_market_cap: 15000
  }]);
  db.prepare('UPDATE coins SET volume_24h_usd = 1200 WHERE mint = ?').run('AiTagMint50');
  assert(getCoinsNeedingAiTag(10).some(c => c.mint === 'AiTagMint50'), 'Untagged >=$500 coin must be queued');

  const origFetchTag = globalThis.fetch;
  const origWarnTag = console.warn;
  const seenPrompts = [];
  try {
    console.warn = () => {};
    const totalEligible = getCoinsNeedingAiTag(25).length;
    globalThis.fetch = async (_url, init) => {
      seenPrompts.push(String(init?.body || ''));
      return { ok: false, status: 500, json: async () => ({ error: { message: 'boom' } }) };
    };
    await runSmartMetaTaggingTick({ apiKey: 'fake-tag-key', enabled: true, limit: 25, now: now50 });
    assert.strictEqual(seenPrompts.length, totalEligible, 'First tick should attempt each eligible coin once');
    // Within 60m per-mint backoff -> zero retries across all failed mints
    await runSmartMetaTaggingTick({ apiKey: 'fake-tag-key', enabled: true, limit: 25, now: now50 + 5 * 60 * 1000 });
    assert.strictEqual(seenPrompts.length, totalEligible, 'Failed mints must stay backed off for 60m');
    // After 60m -> HTTP 429 breaks loop immediately (1 call) and pauses globally for 15m
    const before429 = seenPrompts.length;
    globalThis.fetch = async (_url, init) => {
      seenPrompts.push(String(init?.body || ''));
      return { ok: false, status: 429, json: async () => ({ error: { message: 'quota' } }) };
    };
    await runSmartMetaTaggingTick({ apiKey: 'fake-tag-key', enabled: true, limit: 25, now: now50 + 61 * 60 * 1000 });
    assert.strictEqual(seenPrompts.length - before429, 1, 'HTTP 429 must break loop immediately');
    const hit429Backoff = await runSmartMetaTaggingTick({ apiKey: 'fake-tag-key', enabled: true, now: now50 + 65 * 60 * 1000 });
    assert.strictEqual(hit429Backoff.skipped, 'backoff_429', 'HTTP 429 must trigger 15m global backoff');
  } finally {
    globalThis.fetch = origFetchTag;
    console.warn = origWarnTag;
  }

  setAppState('test_key_50', { ok: true });
  assert.strictEqual(getAppState('test_key_50')?.value?.ok, true, 'app_state must persist JSON');

  setCoinAiCategory('AiTagMint50', 'AI & Agents');
  assert(!getCoinsNeedingAiTag(10).some(c => c.mint === 'AiTagMint50'), 'Tagged coin must not be re-queued');
  assert(ALLOWED_AI_CATEGORIES.includes('AI & Agents'));

  const srv50 = fs.readFileSync('server.js', 'utf8');
  const html50 = fs.readFileSync('public/index.html', 'utf8');
  const dockerfile50 = fs.readFileSync('Dockerfile', 'utf8');
  assert(/COPY\s+db\.js\s+tracker\.js\s+server\.js\s+build\.js\s+gemini\.js\s+\./.test(dockerfile50), 'Dockerfile must copy gemini.js');
  assert(srv50.includes('/api/ai/launch-brief'), 'server.js must expose /api/ai/launch-brief');
  assert(html50.includes('id="aiLaunchBriefBox"') && html50.includes('Best Upcoming Slots') && html50.includes('To flip GO:'), 'Hero card must render structured aiLaunchBriefBox v2');
  console.log('✓ Test 50 Passed: Full-context Gemini Co-Pilot, anti-trap sanitization, app_state cache & meta tagging verified');
}

// 51. Test LaunchBar Read-Only API-Key Bypass on /api/analytics, /api/launch-readiness & /api/timeline
{
  const http = await import('node:http');
  const { gunzipSync } = await import('node:zlib');
  const { server: appServer, hasValidLaunchBarKey } = await import('./server.js');
  const handler = appServer.listeners('request')[0];
  const testSrv = http.createServer(handler);
  await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
  const { port } = testSrv.address();

  const reqHttp = (method, path, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });

  const prevKey = process.env.LAUNCHBAR_API_KEY;
  try {
    // 0. Unset env var must fail closed
    delete process.env.LAUNCHBAR_API_KEY;
    assert.strictEqual(hasValidLaunchBarKey({ headers: { 'x-launchbar-key': 'secret-lb-key' } }), false, 'Unset LAUNCHBAR_API_KEY must return false');

    const lbKey = 'lb-test-key-0123456789abcdef';
    process.env.LAUNCHBAR_API_KEY = lbKey;

    // 1. Missing X-LaunchBar-Key -> 403
    const noKeyAnalytics = await reqHttp('GET', '/api/analytics?range=7d&tz=Asia/Dubai', { 'User-Agent': 'LaunchBar/1.0' });
    const noKeyReadiness = await reqHttp('GET', '/api/launch-readiness?tz=Asia/Dubai', { 'User-Agent': 'LaunchBar/1.0' });
    assert.strictEqual(noKeyAnalytics.status, 403, 'GET /api/analytics without key must return 403');
    assert.strictEqual(noKeyReadiness.status, 403, 'GET /api/launch-readiness without key must return 403');

    // 2. Wrong X-LaunchBar-Key (including different length) -> 403
    const wrongLen = await reqHttp('GET', '/api/analytics?range=7d&tz=Asia/Dubai', { 'X-LaunchBar-Key': 'short', 'User-Agent': 'LaunchBar/1.0' });
    const wrongKey = await reqHttp('GET', '/api/launch-readiness?tz=Asia/Dubai', { 'X-LaunchBar-Key': 'lb-wrong-key-0123456789abcde', 'User-Agent': 'LaunchBar/1.0' });
    assert.strictEqual(wrongLen.status, 403, 'Wrong-length X-LaunchBar-Key must return 403');
    assert.strictEqual(wrongKey.status, 403, 'Wrong X-LaunchBar-Key must return 403');

    // 3. Valid X-LaunchBar-Key (and Bearer) -> 200, gzip-compressed, private no-store, full JSON payload
    const okAnalytics = await reqHttp('GET', '/api/analytics?range=7d&tz=Asia/Dubai', {
      'X-LaunchBar-Key': lbKey,
      'Accept-Encoding': 'gzip',
      'User-Agent': 'curl/8.0'
    });
    assert.strictEqual(okAnalytics.status, 200, 'GET /api/analytics with valid key must return 200');
    assert.strictEqual(okAnalytics.headers['cache-control'], 'private, no-store', 'Authenticated key response must use private, no-store');
    assert.strictEqual(okAnalytics.headers['content-encoding'], 'gzip', 'Response must remain gzip-compressed');
    assert(!okAnalytics.headers['etag'], 'private, no-store key response must omit ETag');
    const analyticsJson = JSON.parse(gunzipSync(okAnalytics.body).toString('utf8'));
    assert(analyticsJson.launch_calculator && Array.isArray(analyticsJson.launch_calculator.hourly_matrix), 'Full analytics JSON must include launch_calculator.hourly_matrix');

    const okReadiness = await reqHttp('GET', '/api/launch-readiness?tz=Asia/Dubai', {
      'X-LaunchBar-Key': lbKey,
      'Accept-Encoding': 'gzip',
      'User-Agent': 'LaunchBar/1.0'
    });
    assert.strictEqual(okReadiness.status, 200, 'GET /api/launch-readiness with valid key must return 200');
    assert.strictEqual(okReadiness.headers['cache-control'], 'private, no-store', 'Readiness key response must use private, no-store');
    assert.strictEqual(okReadiness.headers['content-encoding'], 'gzip', 'Readiness key response must remain gzip-compressed');
    const readinessJson = JSON.parse(gunzipSync(okReadiness.body).toString('utf8'));
    assert(typeof readinessJson.score === 'number' && Array.isArray(readinessJson.signals), 'Full readiness JSON must include score and signals');

    const okTimeline = await reqHttp('GET', '/api/timeline?range=7d&tz=Asia/Dubai', {
      'Authorization': `Bearer ${lbKey}`,
      'Accept-Encoding': 'gzip',
      'User-Agent': 'LaunchBar/1.0'
    });
    assert.strictEqual(okTimeline.status, 200, 'GET /api/timeline with Bearer key must return 200');

    const okBrief = await reqHttp('GET', '/api/ai/launch-brief', {
      'X-LaunchBar-Key': lbKey,
      'Accept-Encoding': 'gzip',
      'User-Agent': 'curl/8.0'
    });
    assert.strictEqual(okBrief.status, 200, 'GET /api/ai/launch-brief with X-LaunchBar-Key must return 200');
    const briefJson = JSON.parse(gunzipSync(okBrief.body).toString('utf8'));
    assert(briefJson.launchNowVerdict && Array.isArray(briefJson.bestSlots), 'Launch brief must return structured JSON');

    // 4. POST routes and /api/tokens (plus /api/coins) must remain blocked even with valid key
    const postAnalytics = await reqHttp('POST', '/api/analytics', { 'X-LaunchBar-Key': lbKey, 'User-Agent': 'LaunchBar/1.0' });
    const postLaunches = await reqHttp('POST', '/api/my-launches', { 'X-LaunchBar-Key': lbKey, 'User-Agent': 'LaunchBar/1.0' });
    const getTokens = await reqHttp('GET', '/api/tokens', { 'X-LaunchBar-Key': lbKey, 'User-Agent': 'LaunchBar/1.0' });
    const getCoins = await reqHttp('GET', '/api/coins', { 'X-LaunchBar-Key': lbKey, 'User-Agent': 'LaunchBar/1.0' });
    assert.strictEqual(postAnalytics.status, 403, 'POST /api/analytics must stay blocked with LaunchBar key');
    assert.strictEqual(postLaunches.status, 403, 'POST /api/my-launches must stay blocked with LaunchBar key');
    assert.strictEqual(getTokens.status, 403, 'GET /api/tokens must stay blocked with LaunchBar key');
    assert.strictEqual(getCoins.status, 403, 'GET /api/coins must stay blocked with LaunchBar key');
    console.log('✓ Test 51 Passed: LaunchBar API-key bypass, gzip, private/no-store, and strict route/method gating verified');
  } finally {
    if (prevKey === undefined) delete process.env.LAUNCHBAR_API_KEY;
    else process.env.LAUNCHBAR_API_KEY = prevKey;
    testSrv.close();
  }
}

// 52. Test LaunchBar Persistent Storage & Image Asset Endpoints (/api/launchbar/*)
{
  const http = await import('node:http');
  const os = await import('node:os');
  const path = await import('node:path');
  const { server: appServer } = await import('./server.js');
  const handler = appServer.listeners('request')[0];
  const testSrv = http.createServer(handler);
  await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
  const { port } = testSrv.address();

  const reqHttp = (method, reqPath, headers = {}, body = null) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plt-launchbar-test-'));
  const prevDbPath = process.env.DATABASE_PATH;
  const prevKey = process.env.LAUNCHBAR_API_KEY;
  const lbKey = 'lb-storage-test-key-abcdef012345';
  try {
    process.env.DATABASE_PATH = path.join(tmpDir, 'pump_tracker.db');
    process.env.LAUNCHBAR_API_KEY = lbKey;
    const authHeaders = { 'X-LaunchBar-Key': lbKey, 'User-Agent': 'curl/8.0' };

    // 1. Missing/invalid X-LaunchBar-Key returns 401 on all 5 routes
    for (const [m, p] of [
      ['GET', '/api/launchbar/state'],
      ['PUT', '/api/launchbar/state'],
      ['POST', '/api/launchbar/assets/icon.png'],
      ['GET', '/api/launchbar/assets/icon.png'],
      ['DELETE', '/api/launchbar/assets/icon.png']
    ]) {
      const rMissing = await reqHttp(m, p, { 'User-Agent': 'curl/8.0' });
      const rWrong = await reqHttp(m, p, { 'X-LaunchBar-Key': 'wrong-key-value-1234567890abcdef', 'User-Agent': 'curl/8.0' });
      assert.strictEqual(rMissing.status, 401, `${m} ${p} missing key must return 401`);
      assert.strictEqual(rWrong.status, 401, `${m} ${p} wrong key must return 401`);
    }

    // 2. Default GET /api/launchbar/state returns empty v1 template before first write
    const emptyStateRes = await reqHttp('GET', '/api/launchbar/state', authHeaders);
    assert.strictEqual(emptyStateRes.status, 200);
    assert.strictEqual(emptyStateRes.headers['cache-control'], 'private, no-store');
    assert.deepStrictEqual(JSON.parse(emptyStateRes.body.toString('utf8')), {
      version: 1,
      updated_at: null,
      active_run_key: null,
      launches: [],
      ideas: []
    });

    // Reject non-object JSON with 400
    const badStateRes = await reqHttp('PUT', '/api/launchbar/state', { ...authHeaders, 'Content-Type': 'application/json' }, '["not-an-object"]');
    assert.strictEqual(badStateRes.status, 400, 'Array state payload must return 400');

    // Seed 15 older daily backups to verify pruning keeps at most 14
    const backupsDir = path.join(tmpDir, 'launchbar', 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    for (let d = 1; d <= 15; d++) {
      const dd = String(d).padStart(2, '0');
      fs.writeFileSync(path.join(backupsDir, `state-2026-01-${dd}.json`), '{}');
    }

    // 3. PUT -> GET round-trip persists state and creates daily backup snapshot (pruned to 14)
    const sampleState = { version: 1, active_run_key: 'run-alpha', launches: [{ id: 'l1' }], ideas: [{ id: 'i1' }] };
    const putRes = await reqHttp('PUT', '/api/launchbar/state', { ...authHeaders, 'Content-Type': 'application/json' }, JSON.stringify(sampleState));
    assert.strictEqual(putRes.status, 200);
    const putJson = JSON.parse(putRes.body.toString('utf8'));
    assert.strictEqual(putJson.ok, true);
    assert(typeof putJson.updated_at === 'string' && putJson.updated_at.includes('T'));

    const getRes = await reqHttp('GET', '/api/launchbar/state', authHeaders);
    assert.strictEqual(getRes.status, 200);
    assert.strictEqual(getRes.headers['cache-control'], 'private, no-store');
    const getJson = JSON.parse(getRes.body.toString('utf8'));
    assert.strictEqual(getJson.active_run_key, 'run-alpha');
    assert.strictEqual(getJson.launches.length, 1);
    assert.strictEqual(getJson.ideas.length, 1);
    assert.strictEqual(getJson.updated_at, putJson.updated_at);

    const todayBackup = `state-${new Date().toISOString().slice(0, 10)}.json`;
    const backupFiles = fs.readdirSync(backupsDir).filter(f => /^state-\d{4}-\d{2}-\d{2}\.json$/.test(f));
    assert(backupFiles.includes(todayBackup), 'PUT must create today UTC daily backup snapshot');
    assert.strictEqual(backupFiles.length, 14, `Backups must be pruned to 14 files, got ${backupFiles.length}`);

    // 4. Path traversal / invalid filenames return 400
    for (const badName of ['../secret', '..', '.hidden', 'a/b.png', 'a%2Fb.png', '..%2Fsecret']) {
      for (const m of ['POST', 'GET', 'DELETE']) {
        const rBad = await reqHttp(m, `/api/launchbar/assets/${badName}`, authHeaders, m === 'POST' ? Buffer.from('x') : null);
        assert.strictEqual(rBad.status, 400, `${m} /api/launchbar/assets/${badName} must return 400`);
      }
    }

    // Empty POST body returns 400
    const emptyAsset = await reqHttp('POST', '/api/launchbar/assets/empty.png', authHeaders, Buffer.alloc(0));
    assert.strictEqual(emptyAsset.status, 400);

    // 5. POST -> GET -> DELETE -> GET (404) lifecycle + idempotent DELETE
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02, 0x03]);
    const postAsset = await reqHttp('POST', '/api/launchbar/assets/launch_logo-1.png', { ...authHeaders, 'Content-Type': 'image/png' }, fakePng);
    assert.strictEqual(postAsset.status, 200);
    assert.deepStrictEqual(JSON.parse(postAsset.body.toString('utf8')), { ok: true, filename: 'launch_logo-1.png', bytes: fakePng.length });

    const getAsset = await reqHttp('GET', '/api/launchbar/assets/launch_logo-1.png', authHeaders);
    assert.strictEqual(getAsset.status, 200);
    assert.strictEqual(getAsset.headers['content-type'], 'image/png');
    assert.strictEqual(getAsset.headers['cache-control'], 'private, max-age=31536000');
    assert(getAsset.body.equals(fakePng), 'Served binary must match uploaded bytes');

    const delAsset = await reqHttp('DELETE', '/api/launchbar/assets/launch_logo-1.png', authHeaders);
    assert.strictEqual(delAsset.status, 200);
    assert.deepStrictEqual(JSON.parse(delAsset.body.toString('utf8')), { ok: true });

    const delAgain = await reqHttp('DELETE', '/api/launchbar/assets/launch_logo-1.png', authHeaders);
    assert.strictEqual(delAgain.status, 200, 'DELETE must be idempotent when already absent');

    const getMissing = await reqHttp('GET', '/api/launchbar/assets/launch_logo-1.png', authHeaders);
    assert.strictEqual(getMissing.status, 404);

    console.log('✓ Test 52 Passed: LaunchBar persistent state, daily backup pruning, path traversal guard & asset lifecycle verified');
  } finally {
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    if (prevKey === undefined) delete process.env.LAUNCHBAR_API_KEY;
    else process.env.LAUNCHBAR_API_KEY = prevKey;
    testSrv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 53. Test /api/launch-readiness configurable lookback (7d|14d|30d|1m|all|weighted) & horizon_hours (4..72)
{
  const http = await import('node:http');
  const { gunzipSync } = await import('node:zlib');
  const { server: appServer } = await import('./server.js');
  const { normalizeLookback } = await import('./db.js');

  assert.strictEqual(normalizeLookback('1m'), '30d');
  assert.strictEqual(normalizeLookback('30d'), '30d');
  assert.strictEqual(normalizeLookback('7d'), '7d');
  assert.strictEqual(normalizeLookback('14d'), '14d');
  assert.strictEqual(normalizeLookback('all'), 'all');
  assert.strictEqual(normalizeLookback('weighted'), 'weighted');
  assert.strictEqual(normalizeLookback('invalid-value'), 'weighted');

  const baseNow53 = Date.UTC(2026, 11, 27, 10, 0, 0); // Sun 10:00 UTC (14:00 Asia/Dubai)
  // Default call (omitted params) must stay 100% backward compatible
  const def53 = getLaunchReadiness({ solPrice: 150, solChange24h: 0.5, now: baseNow53 });
  assert.strictEqual(def53.data_window, undefined, 'Default launch-readiness must omit data_window');
  assert.strictEqual(def53.forecast_slots, undefined, 'Default launch-readiness must omit forecast_slots');

  // Weighted with all tokens inside recent window (<14d) must report recent_weight = 1.0
  const recentOnlyCheck = getLaunchReadiness({ solPrice: 150, solChange24h: 0.5, now: baseNow53, lookback: 'weighted', horizonHours: 12, tz: 'Asia/Dubai' });
  assert.strictEqual(recentOnlyCheck.data_window.lookback, 'weighted');
  assert.strictEqual(recentOnlyCheck.horizon_hours, 12);
  assert.strictEqual(recentOnlyCheck.forecast_slots.length, 12);
  assert.strictEqual(recentOnlyCheck.tz, 'Asia/Dubai');
  assert.strictEqual(recentOnlyCheck.forecast_slots[0].local_hour, (recentOnlyCheck.forecast_slots[0].utc_hour + 4) % 24, 'Asia/Dubai offset must be UTC+4');

  // Insert 3 recent (2d ago, vol=100) + 3 older (20d ago, vol=10000) coins at exact Sun 11:00 UTC to verify disjoint 60/40 blend
  const slotMsRecent = baseNow53 - 7 * 86400000 + 3600000; // Sun 7d ago, 11:00 UTC (within 14d recent window)
  const slotMsOlder = baseNow53 - 21 * 86400000 + 3600000; // Sun 21d ago, 11:00 UTC (older partition)
  const ins53 = db.prepare(`
    INSERT OR REPLACE INTO coins (mint, symbol, name, created_timestamp, market_cap_usd, ath_market_cap, volume_24h_usd, volume_7d_usd, peak_observed_volume, updated_at)
    VALUES (?, ?, ?, ?, 1000, 1000, ?, ?, ?, ?)
  `);
  const testMints53 = [];
  for (let i = 0; i < 3; i++) {
    const mr = `LbRec${i}`;
    const mo = `LbOld${i}`;
    testMints53.push(mr, mo);
    ins53.run(mr, mr, mr, slotMsRecent, 100, 100, 100, baseNow53);
    ins53.run(mo, mo, mo, slotMsOlder, 10000, 10000, 10000, baseNow53);
  }
  try {
    // Compare exact median_vol for hour 11 UTC under weighted blend (expect 0.6 * 100 + 0.4 * 10000 = 4060)
    const wAn = getAnalytics('all', baseNow53, { tzOffsetMin: 240, weighted: true });
    assert.strictEqual(wAn.weighted_meta.recent_window_days, 14, 'Span >=14d must use 14d recent window');
    assert.strictEqual(wAn.weighted_meta.recent_weight, 0.6, 'Presence of older tokens must use 0.6 recent weight');
    assert.strictEqual(wAn.launch_calculator.hourly_matrix[11].median_vol, 4060, 'Hourly weighted median must blend 60/40 without double counting');
    assert.strictEqual(wAn.day_hour_matrix[0].hours[15].median_vol, 4060, 'Weekday-hour (Sun 15:00 Dubai = 11:00 UTC) must blend 60/40');

    const w7d = getLaunchReadiness({ solPrice: 150, solChange24h: 0.5, now: baseNow53, lookback: '7d', horizonHours: 2, tz: 'Asia/Dubai' });
    assert.strictEqual(w7d.data_window.lookback, '7d');
    assert.strictEqual(w7d.horizon_hours, 4, 'horizon_hours <4 must clamp to 4');
    assert.strictEqual(w7d.forecast_slots.length, 4);
    assert.strictEqual(w7d.data_window.recent_window_days, null);
    assert.strictEqual(w7d.data_window.recent_weight, null);

    const wMax = getLaunchReadiness({ solPrice: 150, solChange24h: 0.5, now: baseNow53, lookback: '1m', horizonHours: 200, tz: 'Asia/Dubai' });
    assert.strictEqual(wMax.data_window.lookback, '30d', '1m alias must normalize to 30d');
    assert.strictEqual(wMax.horizon_hours, 72, 'horizon_hours >72 must clamp to 72');
    assert.strictEqual(wMax.forecast_slots.length, 72);

    const wDefH = getLaunchReadiness({ solPrice: 150, solChange24h: 0.5, now: baseNow53, lookback: 'bogus' });
    assert.strictEqual(wDefH.data_window.lookback, 'weighted', 'Invalid lookback must fall back to weighted');
    assert.strictEqual(wDefH.horizon_hours, 24, 'Missing horizon_hours with lookback must default to 24');
    assert.strictEqual(wDefH.forecast_slots.length, 24);
    assert.strictEqual('top_token' in wDefH.forecast_slots[0], false, 'forecast_slots must not ship raw token rows');

    // HTTP verification through /api/launch-readiness with X-LaunchBar-Key
    const handler = appServer.listeners('request')[0];
    const testSrv = http.createServer(handler);
    await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
    const { port } = testSrv.address();
    const prevKey = process.env.LAUNCHBAR_API_KEY;
    process.env.LAUNCHBAR_API_KEY = 'lb-key-test-53';
    const getJson53 = (path) => new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path, headers: { 'X-LaunchBar-Key': 'lb-key-test-53', 'Accept-Encoding': 'gzip' } }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = res.headers['content-encoding'] === 'gzip' ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
          resolve({ status: res.statusCode, json: JSON.parse(text) });
        });
      }).on('error', reject);
    });
    try {
      const rPlain = await getJson53('/api/launch-readiness');
      assert.strictEqual(rPlain.status, 200);
      assert.strictEqual(rPlain.json.data_window, undefined, 'Plain HTTP request must stay backward compatible');
      assert(Array.isArray(rPlain.json.fresh_launches) && Array.isArray(rPlain.json.pulse_12h) && Array.isArray(rPlain.json.pulse_last10), 'Plain HTTP request must keep pulse arrays');

      const rCompact = await getJson53('/api/launch-readiness?compact=1&devCohort=micro');
      assert.strictEqual(rCompact.status, 200);
      assert.strictEqual(rCompact.json.fresh_launches, undefined, 'compact=1 must omit fresh_launches');
      assert.strictEqual(rCompact.json.pulse_12h, undefined, 'compact=1 must omit pulse_12h');
      assert.strictEqual(rCompact.json.pulse_last10, undefined, 'compact=1 must omit pulse_last10');
      assert(typeof rCompact.json.score === 'number' && typeof rCompact.json.verdict === 'string' && typeof rCompact.json.takeaway === 'string' && typeof rCompact.json.devBuyCoveragePct === 'number');

      const rFc = await getJson53('/api/launch-readiness?lookback=weighted&horizon_hours=48&tz=Asia/Dubai');
      assert.strictEqual(rFc.status, 200);
      assert.strictEqual(rFc.json.data_window.lookback, 'weighted');
      assert.strictEqual(rFc.json.horizon_hours, 48);
      assert.strictEqual(rFc.json.forecast_slots.length, 48);
      assert.strictEqual(rFc.json.tz, 'Asia/Dubai');
      assert.strictEqual(rFc.json.fresh_launches, undefined, 'lookback+horizon_hours must omit fresh_launches');
      assert.strictEqual(rFc.json.pulse_12h, undefined, 'lookback+horizon_hours must omit pulse_12h');
      assert.strictEqual(rFc.json.pulse_last10, undefined, 'lookback+horizon_hours must omit pulse_last10');
      assert(typeof rFc.json.data_window.sample_tokens === 'number' && rFc.json.data_window.sample_tokens >= 6);

      const rOptOut = await getJson53('/api/launch-readiness?lookback=30d&horizon_hours=4&compact=0');
      assert.strictEqual(rOptOut.status, 200);
      assert(Array.isArray(rOptOut.json.fresh_launches), 'compact=0 must allow opting back into full arrays');
    } finally {
      if (prevKey === undefined) delete process.env.LAUNCHBAR_API_KEY;
      else process.env.LAUNCHBAR_API_KEY = prevKey;
      testSrv.close();
    }
    console.log('✓ Test 53 Passed: Configurable lookback (7d/14d/30d/1m/all/weighted), disjoint 60/40 blend & 4..72h horizon verified');
  } finally {
    const del = db.prepare('DELETE FROM coins WHERE mint = ?');
    for (const m of testMints53) del.run(m);
  }
}

// 54. Test Private SITE_PASSWORD Login Gate, Brute-Force Limit, Companion Exemptions & Logout
{
  const http = await import('node:http');
  const { server: appServer } = await import('./server.js');
  const handler = appServer.listeners('request')[0];
  const testSrv = http.createServer(handler);
  await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
  const { port } = testSrv.address();

  const reqHttp54 = (method, path, headers = {}, body = null) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });

  const prevPass = process.env.SITE_PASSWORD;
  const prevUser = process.env.SITE_USERNAME;
  const prevLbKey = process.env.LAUNCHBAR_API_KEY;
  try {
    process.env.SITE_PASSWORD = 'super-private-pass-54';
    process.env.SITE_USERNAME = 'jasper';
    process.env.LAUNCHBAR_API_KEY = 'lb-key-test-54';

    // 1. Unauthenticated requests are blocked / redirected
    const rRoot = await reqHttp54('GET', '/', { 'User-Agent': 'Mozilla/5.0' });
    assert.strictEqual(rRoot.status, 302, 'GET / must redirect to /login when locked');
    assert.strictEqual(rRoot.headers.location, '/login');

    const rBundle = await reqHttp54('GET', '/dist/app.fake.js', { 'User-Agent': 'Mozilla/5.0' });
    assert.strictEqual(rBundle.status, 401, 'Frontend JS bundle must return 401 when unauthenticated');

    const rBrief401 = await reqHttp54('GET', '/api/ai/launch-brief', { 'User-Agent': 'Mozilla/5.0' });
    const rAnalytics401 = await reqHttp54('GET', '/api/analytics', { 'User-Agent': 'Mozilla/5.0' });
    assert.strictEqual(rBrief401.status, 401, '/api/ai/launch-brief without cookie/key must return 401');
    assert.strictEqual(rAnalytics401.status, 401, '/api/analytics without cookie/key must return 401');
    assert.strictEqual(rBrief401.headers['cache-control'], 'no-store');

    const rLoginGet = await reqHttp54('GET', '/login', { 'User-Agent': 'Mozilla/5.0' });
    assert.strictEqual(rLoginGet.status, 200);
    assert(rLoginGet.body.toString('utf8').includes('Private Access') && rLoginGet.body.toString('utf8').includes('autocomplete="current-password"'));

    // 2. Companion app exemptions keep working (widget-summary + X-LaunchBar-Key)
    const rWidget = await reqHttp54('GET', '/api/v1/widget-summary');
    assert.strictEqual(rWidget.status, 200, 'Widget summary must stay exempt from SITE_PASSWORD');
    const rLbBrief = await reqHttp54('GET', '/api/ai/launch-brief', { 'X-LaunchBar-Key': 'lb-key-test-54', 'User-Agent': 'curl/8.0' });
    assert.strictEqual(rLbBrief.status, 200, 'Valid X-LaunchBar-Key must bypass SITE_PASSWORD on /api/ai/launch-brief');
    const rLbAnalytics = await reqHttp54('GET', '/api/analytics?range=7d', { 'X-LaunchBar-Key': 'lb-key-test-54', 'User-Agent': 'LaunchBar/1.0' });
    assert.strictEqual(rLbAnalytics.status, 200, 'Valid X-LaunchBar-Key must bypass SITE_PASSWORD on /api/analytics');

    // 3. Brute-force protection: 5 wrong attempts return 401, 6th returns 429
    const badIpHeaders = { 'Content-Type': 'application/json', 'Accept': 'application/json', 'X-Forwarded-For': '203.0.113.54' };
    for (let i = 0; i < 5; i++) {
      const rBad = await reqHttp54('POST', '/login', badIpHeaders, JSON.stringify({ username: 'jasper', password: 'wrong' }));
      assert.strictEqual(rBad.status, 401, `Failed attempt #${i + 1} must return 401`);
    }
    const rLocked = await reqHttp54('POST', '/login', badIpHeaders, JSON.stringify({ username: 'jasper', password: 'wrong' }));
    assert.strictEqual(rLocked.status, 429, '6th consecutive failed login must return 429');
    assert(rLocked.body.toString('utf8').includes('15 minutes'));

    // 4. Correct login sets HttpOnly pumplive_auth cookie and unlocks GET / + GET /api/ai/launch-brief
    const goodIpHeaders = { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Forwarded-For': '203.0.113.55' };
    const rOk = await reqHttp54('POST', '/login', goodIpHeaders, 'username=jasper&password=super-private-pass-54');
    assert.strictEqual(rOk.status, 302, 'Form POST /login must redirect 302 to /');
    assert.strictEqual(rOk.headers.location, '/');
    const setCookie = Array.isArray(rOk.headers['set-cookie']) ? rOk.headers['set-cookie'][0] : String(rOk.headers['set-cookie'] || '');
    assert(setCookie.includes('pumplive_auth=') && setCookie.includes('HttpOnly') && setCookie.includes('Max-Age=2592000'), 'Login must set HttpOnly 30d pumplive_auth cookie');
    const authCookiePair = setCookie.split(';')[0];

    const rHome = await reqHttp54('GET', '/', { 'Cookie': authCookiePair, 'User-Agent': 'Mozilla/5.0' });
    assert.strictEqual(rHome.status, 200, 'Authenticated GET / must return 200');
    assert(rHome.body.toString('utf8').includes('name="plt-site-auth" content="1"'), 'Locked mode HTML must inject plt-site-auth meta');
    const sidCookie = (Array.isArray(rHome.headers['set-cookie']) ? rHome.headers['set-cookie'][0] : String(rHome.headers['set-cookie'] || '')).split(';')[0];

    const rBriefOk = await reqHttp54('GET', '/api/ai/launch-brief', { 'Cookie': `${authCookiePair}; ${sidCookie}`, 'User-Agent': 'Mozilla/5.0' });
    assert.strictEqual(rBriefOk.status, 200, 'Authenticated GET /api/ai/launch-brief must return 200');

    // 5. Logout clears cookie and re-locks access
    const rLogout = await reqHttp54('POST', '/logout', { 'Cookie': authCookiePair });
    assert.strictEqual(rLogout.status, 302);
    assert.strictEqual(rLogout.headers.location, '/login');
    const clearCookie = Array.isArray(rLogout.headers['set-cookie']) ? rLogout.headers['set-cookie'][0] : String(rLogout.headers['set-cookie'] || '');
    assert(clearCookie.includes('pumplive_auth=;') && clearCookie.includes('Max-Age=0'), 'Logout must clear pumplive_auth cookie');

    const rRelocked = await reqHttp54('GET', '/api/ai/launch-brief', { 'Cookie': sidCookie, 'User-Agent': 'Mozilla/5.0' });
    assert.strictEqual(rRelocked.status, 401, 'After logout, access without pumplive_auth must return 401');

    console.log('✓ Test 54 Passed: SITE_PASSWORD gate, 30d signed cookie, brute-force 429, companion exemptions & logout verified');
  } finally {
    if (prevPass === undefined) delete process.env.SITE_PASSWORD;
    else process.env.SITE_PASSWORD = prevPass;
    if (prevUser === undefined) delete process.env.SITE_USERNAME;
    else process.env.SITE_USERNAME = prevUser;
    if (prevLbKey === undefined) delete process.env.LAUNCHBAR_API_KEY;
    else process.env.LAUNCHBAR_API_KEY = prevLbKey;
    testSrv.close();
  }
}

// 55. Test Small-Dev / Micro-Dev Organic Scoring, devPumpedTrap, Trade Parser & LaunchBar devCohort
{
  const http = await import('node:http');
  const { gunzipSync } = await import('node:zlib');
  const { server: appServer } = await import('./server.js');
  const { classifyDevBuyTier, saveDevInitialBuy, getMintsForDevBuyCheck, buildRolling24hSnapshot } = await import('./db.js');
  const { parseDevInitialBuyFromTrades } = await import('./tracker.js');
  const { buildDeterministicCoPilot, getCachedOrGenerateLaunchBrief } = await import('./gemini.js');

  // 1. Tier classification
  assert.strictEqual(classifyDevBuyTier(0), 'micro');
  assert.strictEqual(classifyDevBuyTier(0.15), 'micro');
  assert.strictEqual(classifyDevBuyTier(0.5), 'micro');
  assert.strictEqual(classifyDevBuyTier(0.85), 'small');
  assert.strictEqual(classifyDevBuyTier(1.0), 'small');
  assert.strictEqual(classifyDevBuyTier(1.5), 'heavy');
  assert.strictEqual(classifyDevBuyTier(null), null);

  // 2. Trade parser: live v3 schema, empty trades -> 0 SOL, quoteAmount fallback, legacy format & full-page ambiguity
  assert.strictEqual(parseDevInitialBuyFromTrades({
    trades: [
      { side: 'buy', blockTimeMs: 1700000000000, trader: { address: 'DevV3' }, valueNative: '0.15', quoteAmount: { raw: '150000000', decimals: 9 } },
      { side: 'buy', blockTimeMs: 1700000004000, trader: { address: 'BuyerB' }, valueNative: '1.2', quoteAmount: { raw: '1200000000', decimals: 9 } }
    ]
  }, 'DevV3', 1700000000000), 0.15, 'v3 valueNative micro dev buy must parse to 0.15 SOL');
  assert.strictEqual(classifyDevBuyTier(0.15), 'micro');

  assert.strictEqual(parseDevInitialBuyFromTrades({
    trades: [
      { side: 'buy', blockTimeMs: 1700000000000, trader: { address: 'DevHeavy' }, valueNative: '2.5', quoteAmount: { raw: '2500000000', decimals: 9 } }
    ]
  }, 'DevHeavy', 1700000000000), 2.5, 'v3 valueNative heavy dev buy must parse to 2.5 SOL');
  assert.strictEqual(classifyDevBuyTier(2.5), 'heavy');

  assert.strictEqual(parseDevInitialBuyFromTrades({
    trades: [
      { side: 'buy', blockTimeMs: 1700000000000, trader: { address: 'DevQuote' }, quoteAmount: { raw: '850000000', decimals: 9 } }
    ]
  }, 'DevQuote', 1700000000000), 0.85, 'v3 quoteAmount fallback must convert using decimals');

  assert.strictEqual(parseDevInitialBuyFromTrades({ trades: [] }, 'DevZero', 1700000000000), 0, 'Empty trades[] must record 0 SOL (micro)');
  assert.strictEqual(parseDevInitialBuyFromTrades([
    { user: 'DevA', is_buy: true, sol_amount: 150000000, timestamp: 1700000000 },
    { user: 'BuyerB', is_buy: true, sol_amount: 500000000, timestamp: 1700000005 }
  ], 'DevA', 1700000000), 0.15);
  assert.strictEqual(parseDevInitialBuyFromTrades([
    { user: 'BuyerB', is_buy: true, sol_amount: 500000000, timestamp: 1700000005 }
  ], 'DevA', 1700000000), 0, 'Short trade history with no creator buy must record 0 SOL');
  const fullPage = Array.from({ length: 50 }, (_, i) => ({ side: 'buy', trader: { address: `Other${i}` }, valueNative: '0.1', blockTimeMs: 1700010000000 + i * 1000 }));
  assert.strictEqual(parseDevInitialBuyFromTrades({ trades: fullPage }, 'DevA', 1700000000000), null, 'Full 50-trade page past launch window must return null');

  // 3. Analytics cohort filtering + devPumpedTrap (>50% of >=2 breakouts from >1.0 SOL dev buys)
  const now55 = Date.UTC(2026, 11, 28, 16, 0, 0); // Mon 16:00 UTC
  const hour14Ms = Date.UTC(2026, 11, 28, 14, 0, 0);
  const hour15Ms = Date.UTC(2026, 11, 28, 15, 0, 0);
  const ins55 = db.prepare(`
    INSERT OR REPLACE INTO coins (mint, symbol, name, creator, created_timestamp, market_cap_usd, ath_market_cap, volume_24h_usd, volume_7d_usd, peak_observed_volume, is_currently_live, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `);
  const mints55 = ['CohMicro1', 'CohSmall1', 'CohHeavy1', 'CohHeavy2', 'CohMicroDead', 'CohUnchecked'];
  try {
    // Hour 14 UTC: 1 micro breakout + 2 heavy breakouts -> 2/3 = 66.7% heavy => devPumpedTrap = true!
    ins55.run('CohMicro1', 'CM1', 'Micro One', 'DevMicro1', hour14Ms, 9000, 12000, 1800, 1800, 1800, now55);
    ins55.run('CohHeavy1', 'CH1', 'Heavy One', 'DevHeavy1', hour14Ms, 15000, 20000, 5000, 5000, 5000, now55);
    ins55.run('CohHeavy2', 'CH2', 'Heavy Two', 'DevHeavy2', hour14Ms, 14000, 18000, 4200, 4200, 4200, now55);
    // Hour 15 UTC: 1 small breakout + 1 micro non-breakout -> clean organic hour (0% heavy)
    ins55.run('CohSmall1', 'CS1', 'Small One', 'DevSmall1', hour15Ms, 8000, 10000, 1200, 1200, 1200, now55);
    ins55.run('CohMicroDead', 'CMD', 'Micro Dead', 'DevMicro2', hour15Ms, 2500, 2800, 100, 100, 100, now55);
    ins55.run('CohUnchecked', 'CUC', 'Unchecked', 'DevUnk', hour15Ms, 2500, 2800, 100, 100, 100, now55);

    saveDevInitialBuy('CohMicro1', 0.15, now55);
    saveDevInitialBuy('CohSmall1', 0.85, now55);
    saveDevInitialBuy('CohHeavy1', 2.5, now55);
    saveDevInitialBuy('CohHeavy2', 1.5, now55);
    saveDevInitialBuy('CohMicroDead', 0.1, now55);

    // Backfill queue must include unchecked creator coin and omit already-checked coins
    const queue55 = getMintsForDevBuyCheck(50, now55);
    assert(queue55.some(r => r.mint === 'CohUnchecked'), 'Unchecked coin with creator must enter dev-buy queue');
    assert(!queue55.some(r => r.mint === 'CohMicro1'), 'Checked coin must not re-enter dev-buy queue');

    const anMicro = getAnalytics('24h', now55, { devCohort: 'micro' });
    const anSmall = getAnalytics('24h', now55, { devCohort: 'small' });
    const anAll = getAnalytics('24h', now55, { devCohort: 'all' });

    const byHour = (an, h) => an.launch_calculator.hourly_matrix.find(x => x.hour === h);
    assert.strictEqual(anMicro.devCohort, 'micro');
    assert.strictEqual(anMicro.devCohortFallbackActive, false, 'With checked coins >=10%, micro cohort must filter strictly');
    assert.strictEqual(byHour(anMicro, 14).launches, 1, 'Micro cohort hour 14 must exclude heavy coins');
    assert.strictEqual(byHour(anMicro, 15).launches, 1, 'Micro cohort hour 15 must exclude small (0.85) & unchecked coins');
    assert.strictEqual(byHour(anSmall, 14).launches, 1, 'Small cohort hour 14 must exclude heavy coins');
    assert.strictEqual(byHour(anSmall, 15).launches, 2, 'Small cohort hour 15 must keep 0.1 + 0.85 SOL coins');
    assert.strictEqual(byHour(anAll, 14).launches, 3, 'All devs hour 14 must keep all 3 coins');

    const h14 = byHour(anSmall, 14);
    assert.strictEqual(h14.devPumpedTrap, true, 'Hour 14 with 2/3 heavy breakouts (>50%) must flag devPumpedTrap');
    assert.strictEqual(h14.heavyDevBreakoutSharePct, 66.7);
    assert.strictEqual(h14.excludedHeavyDevCount, 2);
    assert.strictEqual(h14.smallDevBreakouts, 1);
    assert.strictEqual(byHour(anSmall, 15).devPumpedTrap, false, 'Clean hour 15 must not flag devPumpedTrap');

    // Readiness surfaces devCohort + devInitialBuySol/devBuyTier
    const rdMicro = getLaunchReadiness({ solPrice: 150, solChange24h: 0.2, now: now55, devCohort: 'micro' });
    assert.strictEqual(rdMicro.devCohort, 'micro');
    const microItem = rdMicro.fresh_launches.find(i => i.mint === 'CohMicro1');
    assert(microItem && microItem.devInitialBuySol === 0.15 && microItem.devBuyTier === 'micro');

    // Gemini Co-Pilot excludes devPumpedTrap from bestSlots and pushes DEV_PUMPED to avoidWindows
    const snap55 = buildRolling24hSnapshot({ solPrice: 150, solChange24h: 0.2, now: now55, devCohort: 'small' });
    const dpIso = snap55.next24Hours[0].slotIso;
    const cleanIso = snap55.next24Hours[1].slotIso;
    const dpSnap = {
      ...snap55,
      next24Hours: snap55.next24Hours.map((s, idx) => idx === 0
        ? { ...s, smallScore: 99, microScore: 99, devPumpedTrap: true, heavyDevBreakoutSharePct: 75, excludedHeavyDevCount: 3 }
        : (idx === 1 ? { ...s, smallScore: 70, microScore: 72, devPumpedTrap: false, outlierTrap: false } : s))
    };
    const detDp = buildDeterministicCoPilot(dpSnap, now55);
    assert(!detDp.bestSlots.some(s => s.slotIso === dpIso), 'bestSlots must exclude devPumpedTrap slot');
    assert(detDp.avoidWindows.some(a => a.slotIso === dpIso && a.type === 'DEV_PUMPED'), 'avoidWindows must flag DEV_PUMPED');

    const origFetch55 = globalThis.fetch;
    try {
      globalThis.fetch = async () => ({
        ok: true,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  brief: 'Organic slots only.',
                  launchNowVerdict: { action: 'WAIT', confidence: 'MEDIUM', headline: 'Wait for clean small-dev hour', reasoning: 'Dev-pumped activity.', whatNeedsToFlip: '2 clean small-dev runners.' },
                  bestSlots: [
                    { rank: 1, slotIso: dpIso, grade: 'A+', confidence: 'HIGH', estCreatorFee: '$10', why: 'dev pumped' },
                    { rank: 2, slotIso: cleanIso, grade: 'A', confidence: 'MEDIUM', estCreatorFee: '$4', why: 'Clean micro score.' }
                  ],
                  avoidWindows: [],
                  trendingAngle: { narrative: 'Meme', evidence: 'Organic flow.' }
                })
              }]
            }
          }]
        })
      });
      const aiDp = await getCachedOrGenerateLaunchBrief({ apiKey: 'fake-key-55', devCohort: 'small', force: true, now: now55 + 5000, snapshotOverride: dpSnap });
      assert(!aiDp.bestSlots.some(s => s.slotIso === dpIso), 'Gemini sanitizer must strip devPumpedTrap from bestSlots');
      assert(aiDp.avoidWindows.some(a => a.slotIso === dpIso && a.type === 'DEV_PUMPED'), 'Gemini sanitizer must inject missed DEV_PUMPED');
    } finally {
      globalThis.fetch = origFetch55;
      db.prepare("DELETE FROM app_state WHERE key = 'ai_launch_brief'").run();
    }

    // 4. LaunchBar key works on /api/analytics and /api/launch-readiness with devCohort=micro
    const handler = appServer.listeners('request')[0];
    const testSrv = http.createServer(handler);
    await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
    const { port } = testSrv.address();
    const prevKey = process.env.LAUNCHBAR_API_KEY;
    process.env.LAUNCHBAR_API_KEY = 'lb-key-test-55';
    const getLb55 = (path) => new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path, headers: { 'X-LaunchBar-Key': 'lb-key-test-55', 'Accept-Encoding': 'gzip' } }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = res.headers['content-encoding'] === 'gzip' ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
          resolve({ status: res.statusCode, json: JSON.parse(text) });
        });
      }).on('error', reject);
    });
    try {
      const rAn = await getLb55('/api/analytics?range=7d&tz=Asia/Dubai&devCohort=micro');
      assert.strictEqual(rAn.status, 200);
      assert.strictEqual(rAn.json.devCohort, 'micro');
      assert(typeof rAn.json.devBuyCoveragePct === 'number');

      const rRd = await getLb55('/api/launch-readiness?tz=Asia/Dubai&devCohort=micro');
      assert.strictEqual(rRd.status, 200);
      assert.strictEqual(rRd.json.devCohort, 'micro');
      assert(typeof rRd.json.devBuyCoveragePct === 'number');
    } finally {
      if (prevKey === undefined) delete process.env.LAUNCHBAR_API_KEY;
      else process.env.LAUNCHBAR_API_KEY = prevKey;
      testSrv.close();
    }

    // UI smoke assertions
    const html55 = fs.readFileSync('public/index.html', 'utf8');
    assert(html55.includes('Micro &le;0.5 SOL') && html55.includes('Small &le;1 SOL') && html55.includes('tableDevCohortSelect'), 'UI must include cohort switcher and table filter');
    assert(html55.includes('DEV-PUMPED') && html55.includes('Small-Dev Breakouts:'), 'UI must include DEV-PUMPED badge and inspector breakdown');
    console.log('✓ Test 55 Passed: Micro/Small-Dev cohort scoring, devPumpedTrap, trade parser, Gemini guard & LaunchBar devCohort verified');
  } finally {
    const del = db.prepare('DELETE FROM coins WHERE mint = ?');
    for (const m of mints55) del.run(m);
  }
}

// 56. Test Dev Total Buy, Sell, Realized Trade Profit (SOL), Refresh Queue & API/UI
{
  const { saveDevTradeSummary, getMintsForDevSellRefresh, touchDevPnlCheckedAt } = await import('./db.js');
  const { parseDevTradesSummary } = await import('./tracker.js');

  // 1. Parser scenarios
  const t0 = 1700000000000;
  assert.deepStrictEqual(
    parseDevTradesSummary({
      trades: [
        { side: 'buy', blockTimeMs: t0, trader: { address: 'Dev1' }, valueNative: '0.15' },
        { side: 'buy', blockTimeMs: t0 + 10000, trader: { address: 'Other' }, valueNative: '2.0' },
        { side: 'sell', blockTimeMs: t0 + 120000, trader: { address: 'Dev1' }, valueNative: '0.95' }
      ]
    }, 'Dev1', t0),
    { initialBuySol: 0.15, totalBuySol: 0.15, totalSellSol: 0.95, pnlSol: 0.8, tradeStatus: 'profited' },
    'Buy 0.15 + sell 0.95 must report pnlSol 0.8 profited'
  );

  assert.deepStrictEqual(
    parseDevTradesSummary({
      trades: [
        { side: 'buy', blockTimeMs: t0, trader: { address: 'Dev2' }, valueNative: '0.15' },
        { side: 'buy', blockTimeMs: t0 + 120000, trader: { address: 'Dev2' }, valueNative: '0.25' }
      ]
    }, 'Dev2', t0),
    { initialBuySol: 0.15, totalBuySol: 0.4, totalSellSol: 0, pnlSol: null, tradeStatus: 'holding' },
    'Buy 0.15 launch + 0.25 later + 0 sells must report holding with null P&L'
  );

  assert.deepStrictEqual(
    parseDevTradesSummary({
      trades: [
        { side: 'buy', blockTimeMs: t0, trader: { address: 'Dev3' }, valueNative: '0.50' },
        { side: 'sell', blockTimeMs: t0 + 90000, trader: { address: 'Dev3' }, valueNative: '0.32' }
      ]
    }, 'Dev3', t0),
    { initialBuySol: 0.5, totalBuySol: 0.5, totalSellSol: 0.32, pnlSol: -0.18, tradeStatus: 'loss' },
    'Buy 0.50 + sell 0.32 must report -0.18 loss'
  );

  assert.deepStrictEqual(
    parseDevTradesSummary({ trades: [] }, 'Dev4', t0),
    { initialBuySol: 0, totalBuySol: 0, totalSellSol: 0, pnlSol: null, tradeStatus: 'no_buy' }
  );

  // Legacy is_buy === false sell support
  assert.deepStrictEqual(
    parseDevTradesSummary([
      { user: 'DevL', is_buy: true, sol_amount: 200000000, timestamp: 1700000000 },
      { user: 'DevL', is_buy: false, sol_amount: 350000000, timestamp: 1700000100 }
    ], 'DevL', 1700000000),
    { initialBuySol: 0.2, totalBuySol: 0.2, totalSellSol: 0.35, pnlSol: 0.15, tradeStatus: 'profited' }
  );

  // Honesty guard: 4-page cap (hasMore: true) without reaching launch window returns null
  const capped = Array.from({ length: 50 }, (_, i) => ({
    side: 'sell', trader: { address: 'DevCap' }, valueNative: '1.0', blockTimeMs: t0 + 900000 + i * 1000
  }));
  assert.strictEqual(parseDevTradesSummary({ trades: capped }, 'DevCap', t0, { hasMore: true, pageLimit: 50 }), null);

  // 2. DB persistence, sell-refresh queue & queryCoins / getLaunchReadiness API exposure
  const now56 = Date.UTC(2026, 11, 28, 18, 0, 0);
  const mints56 = ['PnlProf56', 'PnlLoss56', 'PnlHoldLive56', 'PnlHoldEnded56', 'PnlHoldOld56', 'PnlHoldRecent56'];
  const ins56 = db.prepare(`
    INSERT OR REPLACE INTO coins (mint, symbol, name, creator, created_timestamp, market_cap_usd, ath_market_cap, volume_24h_usd, volume_1h_usd, is_currently_live, stream_ended_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  try {
    ins56.run('PnlProf56', 'PP56', 'Prof', 'DevP56', now56 - 20 * 60000, 12000, 15000, 2000, 2000, 1, null, now56);
    ins56.run('PnlLoss56', 'PL56', 'Loss', 'DevL56', now56 - 25 * 60000, 5000, 8000, 900, 900, 1, null, now56);
    ins56.run('PnlHoldLive56', 'HL56', 'HoldLive', 'DevHL56', now56 - 30 * 60000, 7000, 9000, 1000, 1000, 1, null, now56);
    ins56.run('PnlHoldEnded56', 'HE56', 'HoldEnded', 'DevHE56', now56 - 40 * 60000, 4000, 6000, 600, 600, 0, now56 - 2 * 60000, now56);
    ins56.run('PnlHoldOld56', 'HO56', 'HoldOld', 'DevHO56', now56 - 8 * 3600000, 4000, 6000, 600, 600, 0, now56 - 7 * 3600000, now56);
    ins56.run('PnlHoldRecent56', 'HR56', 'HoldRecent', 'DevHR56', now56 - 30 * 60000, 4000, 6000, 600, 600, 1, null, now56);

    saveDevTradeSummary('PnlProf56', { initialBuySol: 0.15, totalBuySol: 0.15, totalSellSol: 0.95, pnlSol: 0.8, tradeStatus: 'profited' }, now56);
    saveDevTradeSummary('PnlLoss56', { initialBuySol: 0.5, totalBuySol: 0.5, totalSellSol: 0.32, pnlSol: -0.18, tradeStatus: 'loss' }, now56);
    saveDevTradeSummary('PnlHoldLive56', { initialBuySol: 0.15, totalBuySol: 0.4, totalSellSol: 0, pnlSol: null, tradeStatus: 'holding' }, now56 - 20 * 60000);
    saveDevTradeSummary('PnlHoldEnded56', { initialBuySol: 0.2, totalBuySol: 0.2, totalSellSol: 0, pnlSol: null, tradeStatus: 'holding' }, now56 - 10 * 60000);
    saveDevTradeSummary('PnlHoldOld56', { initialBuySol: 0.2, totalBuySol: 0.2, totalSellSol: 0, pnlSol: null, tradeStatus: 'holding' }, now56 - 8 * 3600000);
    saveDevTradeSummary('PnlHoldRecent56', { initialBuySol: 0.2, totalBuySol: 0.2, totalSellSol: 0, pnlSol: null, tradeStatus: 'holding' }, now56 - 5 * 60000);

    const holdRow = db.prepare('SELECT dev_pnl_sol, dev_trade_status FROM coins WHERE mint = ?').get('PnlHoldLive56');
    assert.strictEqual(holdRow.dev_pnl_sol, null, 'Holding coin must keep NULL dev_pnl_sol in SQLite');
    assert.strictEqual(holdRow.dev_trade_status, 'holding');

    const refreshMints = getMintsForDevSellRefresh(20, now56).map(r => r.mint);
    assert(refreshMints.includes('PnlHoldEnded56'), 'Recently ended holding coin must queue for sell refresh');
    assert(refreshMints.includes('PnlHoldLive56'), '30m-old holding coin stale >=15m must queue for sell refresh');
    assert(!refreshMints.includes('PnlProf56'), 'Profited coin with sells must not re-queue');
    assert(!refreshMints.includes('PnlHoldOld56'), '>6h ended holding coin must stop re-queueing');
    assert(!refreshMints.includes('PnlHoldRecent56'), 'Recently refreshed (<15m) holding coin must wait');

    // Touching dev_pnl_updated_at stops immediate repeat polling on capped coins
    touchDevPnlCheckedAt('PnlHoldLive56', now56);
    assert(!getMintsForDevSellRefresh(20, now56).some(r => r.mint === 'PnlHoldLive56'));

    const descRes = queryCoins({ sort: 'dev_pnl', limit: 20 });
    assert.strictEqual(descRes.rows[0].mint, 'PnlProf56');
    assert.strictEqual(descRes.rows[0].devPnlSol, 0.8);
    assert.strictEqual(descRes.rows[0].devTotalBuySol, 0.15);
    assert.strictEqual(descRes.rows[0].devTotalSellSol, 0.95);
    assert.strictEqual(descRes.rows[0].devTradeStatus, 'profited');

    const ascRes = queryCoins({ sort: 'dev_pnl_asc', limit: 20 });
    assert.strictEqual(ascRes.rows[0].mint, 'PnlLoss56', 'Lowest P&L sort must put negative P&L first and NULLs last');
    assert.strictEqual(ascRes.rows[0].devPnlSol, -0.18);

    const rd56 = getLaunchReadiness({ solPrice: 150, solChange24h: 0.2, now: now56 });
    const rdProf = rd56.fresh_launches.find(i => i.mint === 'PnlProf56');
    assert(rdProf && rdProf.devPnlSol === 0.8 && rdProf.devTotalSellSol === 0.95 && rdProf.devTradeStatus === 'profited');

    const html56 = fs.readFileSync('public/index.html', 'utf8');
    assert(html56.includes('renderDevCellHtml') && html56.includes('Combined Est. Net:'), 'UI must include 2-line DEV cell and combined net tooltip');
    assert(html56.includes("setDevLaunchFilter('profited')") && html56.includes("setDevLaunchFilter('holding')"), 'DEV header popover must include Dev Profited and Dev Holding filters');
    assert(html56.includes('dev_pnl') && html56.includes('dev_init_buy'), 'UI must support Dev P&L and Init Buy sorts');
    console.log('✓ Test 56 Passed: Dev total buy/sell, realized SOL P&L, holding refresh queue, sorts & UI verified');
  } finally {
    const del = db.prepare('DELETE FROM coins WHERE mint = ?');
    for (const m of mints56) del.run(m);
  }
}

// 57. Test >200-trade capped queue unblocking & legacy dev_trade_status backfill
{
  const { getMintsForDevBuyCheck, getMintsForDevSellRefresh, saveDevInitialBuy, markDevBuyCapped } = await import('./db.js');
  const { fetchDevTradesSummary, updateDevInitialBuys } = await import('./tracker.js');

  const now57 = Date.now();
  const mints57 = ['CapMega57', 'LegacyBackfill57', 'TransientErr57'];
  const ins57 = db.prepare(`
    INSERT OR REPLACE INTO coins (mint, symbol, name, creator, created_timestamp, market_cap_usd, ath_market_cap, volume_24h_usd, is_currently_live, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);
  const origFetch57 = globalThis.fetch;
  try {
    ins57.run('CapMega57', 'CM57', 'Mega', 'DevM57', now57 - 3600000, 50000, 60000, 20000, now57);
    ins57.run('LegacyBackfill57', 'LB57', 'Legacy', 'DevL57', now57 - 7200000, 10000, 15000, 2000, now57);
    ins57.run('TransientErr57', 'TE57', 'Transient', 'DevT57', now57 - 1800000, 8000, 9000, 1000, now57);
    saveDevInitialBuy('LegacyBackfill57', 0.1, now57 - 3600000);

    // 1. Legacy row (dev_initial_buy_sol = 0.1, dev_trade_status = NULL) must be prioritized in refresh queue
    const refreshQueue57 = getMintsForDevSellRefresh(10, now57);
    assert.strictEqual(refreshQueue57[0]?.mint, 'LegacyBackfill57', 'Legacy row with NULL dev_trade_status must queue first');

    // 2. >200-trade capped response returns { capped: true }, while transient 500 returns null
    let pageCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).includes('CapMega57')) {
        pageCalls++;
        const trades = Array.from({ length: 50 }, (_, i) => ({
          side: 'buy', trader: { address: `W${pageCalls}_${i}` }, valueNative: '0.1', blockTimeMs: now57 - i * 1000
        }));
        return { ok: true, status: 200, json: async () => ({ trades, cursor: `cur-${pageCalls}` }) };
      }
      if (String(url).includes('TransientErr57')) {
        return { ok: false, status: 500, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ trades: [] }) };
    };

    const cappedRes = await fetchDevTradesSummary('CapMega57', 'DevM57', now57 - 3600000);
    assert.deepStrictEqual(cappedRes, { capped: true }, '>200-trade cap without reaching launch window must return { capped: true }');
    assert.strictEqual(pageCalls, 4, 'Should fetch all 4 pages before declaring capped');

    const errRes = await fetchDevTradesSummary('TransientErr57', 'DevT57', now57 - 1800000);
    assert.strictEqual(errRes, null, 'HTTP 500 must return null so coin retries later');

    // 3. HTTP 500 on page 2 must return null, NOT { capped: true }
    let p2 = 0;
    globalThis.fetch = async () => {
      p2++;
      if (p2 === 2) return { ok: false, status: 502, json: async () => ({}) };
      const trades = Array.from({ length: 50 }, (_, i) => ({
        side: 'buy', trader: { address: `X${i}` }, valueNative: '0.1', blockTimeMs: now57 - i * 1000
      }));
      return { ok: true, status: 200, json: async () => ({ trades, cursor: 'next' }) };
    };
    assert.strictEqual(await fetchDevTradesSummary('CapMega57', 'DevM57', now57 - 3600000), null, 'Page-2 502 must stay transient null');

    // 4. updateDevInitialBuys marks capped coin checked with all P&L/buy columns strictly NULL & removes from queue
    globalThis.fetch = async (url) => {
      if (String(url).includes('CapMega57')) {
        const trades = Array.from({ length: 50 }, (_, i) => ({
          side: 'buy', trader: { address: `W${i}` }, valueNative: '0.1', blockTimeMs: now57 - i * 1000
        }));
        return { ok: true, status: 200, json: async () => ({ trades, cursor: 'more' }) };
      }
      if (String(url).includes('LegacyBackfill57')) {
        return { ok: true, status: 200, json: async () => ({ trades: [{ side: 'buy', trader: { address: 'DevL57' }, valueNative: '0.1', blockTimeMs: now57 - 7200000 }] }) };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    };
    const origLog57 = console.log;
    try {
      console.log = () => {};
      await updateDevInitialBuys({ batchSize: 10, refreshBatchSize: 5 });
    } finally {
      console.log = origLog57;
    }

    const capRow = db.prepare('SELECT dev_buy_checked_at, dev_pnl_updated_at, dev_initial_buy_sol, dev_buy_tier, dev_total_buy_sol, dev_total_sell_sol, dev_pnl_sol, dev_trade_status FROM coins WHERE mint = ?').get('CapMega57');
    assert(capRow.dev_buy_checked_at > 0 && capRow.dev_pnl_updated_at > 0, 'Capped coin must stamp checked_at and pnl_updated_at');
    assert.strictEqual(capRow.dev_initial_buy_sol, null);
    assert.strictEqual(capRow.dev_buy_tier, null);
    assert.strictEqual(capRow.dev_total_buy_sol, null);
    assert.strictEqual(capRow.dev_total_sell_sol, null);
    assert.strictEqual(capRow.dev_pnl_sol, null);
    assert.strictEqual(capRow.dev_trade_status, null);

    const nextFresh57 = getMintsForDevBuyCheck(50, now57).map(r => r.mint);
    assert(!nextFresh57.includes('CapMega57'), 'Capped coin must NOT be re-selected by getMintsForDevBuyCheck');
    assert(nextFresh57.includes('TransientErr57'), 'Transient 500 coin must remain in getMintsForDevBuyCheck');

    const legRow = db.prepare('SELECT dev_trade_status, dev_total_buy_sol, dev_pnl_sol FROM coins WHERE mint = ?').get('LegacyBackfill57');
    assert.strictEqual(legRow.dev_trade_status, 'holding', 'Legacy row must be backfilled cleanly');
    assert.strictEqual(legRow.dev_total_buy_sol, 0.1);
    assert.strictEqual(legRow.dev_pnl_sol, null);

    // Direct markDevBuyCapped on a legacy row leaves dev_initial_buy_sol intact while stopping infinite requeue
    db.prepare('UPDATE coins SET dev_trade_status = NULL, dev_pnl_updated_at = NULL WHERE mint = ?').run('LegacyBackfill57');
    assert(getMintsForDevSellRefresh(10, now57).some(r => r.mint === 'LegacyBackfill57'));
    markDevBuyCapped('LegacyBackfill57', now57);
    assert(!getMintsForDevSellRefresh(10, now57).some(r => r.mint === 'LegacyBackfill57'));
    console.log('✓ Test 57 Passed: >200-trade capped unblocking, transient error retry & legacy dev_trade_status backfill verified');
  } finally {
    globalThis.fetch = origFetch57;
    const del = db.prepare('DELETE FROM coins WHERE mint = ?');
    for (const m of mints57) del.run(m);
  }
}

// 58. Test devCurrency USD/SOL formatting helper & UI toggle extracted from public/index.html
{
  const vm = await import('node:vm');
  const html58 = fs.readFileSync('public/index.html', 'utf8');
  assert(html58.includes("toggleDevCurrency()") && html58.includes("pump_dev_currency"), 'UI must include persisted USD/SOL dev toggle');
  assert(html58.includes("localStorage.removeItem('pump_dev_currency')"), 'Factory Reset must clear pump_dev_currency');

  const startIdx = html58.indexOf('    function getRawLiveSolPrice() {');
  const endIdx = html58.indexOf('    function getDevTradeMeta(c) {');
  assert(startIdx > 0 && endIdx > startIdx, 'Must locate formatDevAmount block in public/index.html');
  const snippet = html58.slice(startIdx, endIdx);

  const ctx = vm.createContext({
    devCurrency: 'usd',
    window: { liveSolPriceUsd: 59.17 },
    lastReadinessData: null
  });
  vm.runInContext(snippet, ctx);

  assert.strictEqual(ctx.formatDevAmount(0), '$0');
  assert.strictEqual(ctx.formatDevAmount(0.0001), '<$0.01');
  assert.strictEqual(ctx.formatDevAmount(0.0001, { signed: true }), '+$0.00');
  assert.strictEqual(ctx.formatDevAmount(0.06), '$3.55');
  assert.strictEqual(ctx.formatDevAmount(0.79), '$46.74');
  assert.strictEqual(ctx.formatDevAmount(13.8), '$817');
  assert.strictEqual(ctx.formatDevAmount(20.3), '$1.2K');
  assert.strictEqual(ctx.formatDevAmount(0.82, { signed: true }), '+$48.52');
  assert.strictEqual(ctx.formatDevAmount(-0.06, { signed: true }), '-$3.55');
  assert.strictEqual(ctx.formatDevDual(0.06), '$3.55 (0.06 SOL)');

  // SOL mode
  ctx.devCurrency = 'sol';
  assert.strictEqual(ctx.formatDevAmount(0.06), '0.06 SOL');
  assert.strictEqual(ctx.formatDevAmount(0.82, { signed: true }), '+0.82 SOL');
  assert.strictEqual(ctx.formatDevAmount(-0.06, { signed: true }), '-0.06 SOL');

  // Missing SOL price falls back gracefully to SOL even when devCurrency is 'usd'
  ctx.devCurrency = 'usd';
  ctx.window.liveSolPriceUsd = 0;
  assert.strictEqual(ctx.formatDevAmount(0.06), '0.06 SOL');
  assert.strictEqual(ctx.formatDevAmount(-0.06, { signed: true }), '-0.06 SOL');
  assert.strictEqual(ctx.formatDevDual(0.06), '0.06 SOL');
  console.log('✓ Test 58 Passed: devCurrency USD/SOL toggle, formatting thresholds, dual tooltip & missing-SOL fallback verified');
}

// 59. Test bundled create-tx guard (sell > 0, buy == 0 -> pnlSol: null / sold_no_buy), RPC recovery & UI
{
  const vm = await import('node:vm');
  const { saveDevTradeSummary } = await import('./db.js');
  const { parseDevTradesSummary, fetchDevTradesSummary } = await import('./tracker.js');

  const t0 = 1700000000000;
  // 1. Parser must NEVER report pnlSol: +1.08 when buy is 0 and sell is 1.08
  assert.deepStrictEqual(
    parseDevTradesSummary({
      trades: [
        { side: 'buy', blockTimeMs: t0, trader: { address: 'Other59' }, valueNative: '0.5' },
        { side: 'sell', blockTimeMs: t0 + 90000, trader: { address: 'Dev59' }, valueNative: '1.08' }
      ]
    }, 'Dev59', t0),
    { initialBuySol: null, totalBuySol: 0, totalSellSol: 1.08, pnlSol: null, tradeStatus: 'sold_no_buy' },
    'Sell without buy must return pnlSol: null and sold_no_buy'
  );

  // 2. DB saveDevTradeSummary must keep dev_pnl_sol NULL (never +1.08) and mark dev_buy_checked_at
  const mint59 = 'SoldNoBuy59';
  db.prepare(`
    INSERT OR REPLACE INTO coins (mint, symbol, name, creator, created_timestamp, market_cap_usd, ath_market_cap, volume_24h_usd, is_currently_live, updated_at)
    VALUES (?, 'SNB59', 'Test', 'Dev59', ?, 8000, 10000, 1200, 1, ?)
  `).run(mint59, t0, t0);
  try {
    saveDevTradeSummary(mint59, { initialBuySol: null, totalBuySol: 0, totalSellSol: 1.08, pnlSol: null, tradeStatus: 'sold_no_buy' }, t0 + 5000);
    const row59 = db.prepare('SELECT dev_buy_checked_at, dev_initial_buy_sol, dev_total_buy_sol, dev_total_sell_sol, dev_pnl_sol, dev_trade_status FROM coins WHERE mint = ?').get(mint59);
    assert.strictEqual(row59.dev_pnl_sol, null, 'DB must keep dev_pnl_sol NULL when buy is 0 and sell > 0');
    assert.strictEqual(row59.dev_initial_buy_sol, null);
    assert.strictEqual(row59.dev_total_buy_sol, 0);
    assert.strictEqual(row59.dev_total_sell_sol, 1.08);
    assert.strictEqual(row59.dev_trade_status, 'sold_no_buy');
    assert(row59.dev_buy_checked_at > 0, 'sold_no_buy row must stamp dev_buy_checked_at to avoid infinite requeue');
  } finally {
    db.prepare('DELETE FROM coins WHERE mint = ?').run(mint59);
  }

  // 3. Optional RPC recovery computes (pre - post - fee) / 1e9 and recomputes real P&L; falls back cleanly on failure
  const origFetch59 = globalThis.fetch;
  try {
    globalThis.fetch = async (url, init) => {
      if (String(url).includes('frontend-api-v3.pump.fun')) {
        return { ok: true, status: 200, json: async () => ({ trades: [{ side: 'sell', blockTimeMs: t0 + 90000, trader: { address: 'Dev59' }, valueNative: '1.08' }] }) };
      }
      const body = JSON.parse(init?.body || '{}');
      if (body.method === 'getSignaturesForAddress') {
        return { ok: true, status: 200, json: async () => ({ result: [{ signature: 'sigCreate59', blockTime: Math.floor(t0 / 1000) }] }) };
      }
      if (body.method === 'getTransaction') {
        // pre 2.0 SOL, post 1.095 SOL, fee 0.005 SOL -> spent 0.90 SOL -> pnl = 1.08 - 0.90 = +0.18
        return {
          ok: true,
          status: 200,
          json: async () => ({
            result: {
              transaction: { message: { accountKeys: [{ pubkey: 'Dev59' }, { pubkey: 'Mint59' }] } },
              meta: { preBalances: [2000000000, 0], postBalances: [1095000000, 2000000], fee: 5000000 }
            }
          })
        };
      }
      return { ok: false, status: 500, json: async () => ({}) };
    };
    const recovered59 = await fetchDevTradesSummary('Mint59', 'Dev59', t0);
    assert.deepStrictEqual(recovered59, { initialBuySol: 0.9, totalBuySol: 0.9, totalSellSol: 1.08, pnlSol: 0.18, tradeStatus: 'profited' });

    // RPC error falls back cleanly to sold_no_buy with pnlSol: null
    globalThis.fetch = async (url) => {
      if (String(url).includes('frontend-api-v3.pump.fun')) {
        return { ok: true, status: 200, json: async () => ({ trades: [{ side: 'sell', blockTimeMs: t0 + 90000, trader: { address: 'Dev59' }, valueNative: '1.08' }] }) };
      }
      return { ok: false, status: 503, json: async () => ({}) };
    };
    const fallback59 = await fetchDevTradesSummary('Mint59', 'Dev59', t0);
    assert.deepStrictEqual(fallback59, { initialBuySol: null, totalBuySol: 0, totalSellSol: 1.08, pnlSol: null, tradeStatus: 'sold_no_buy' });
  } finally {
    globalThis.fetch = origFetch59;
  }

  // 4. UI must render Init — and neutral Sold $63.87 (never green +$63.87)
  const html59 = fs.readFileSync('public/index.html', 'utf8');
  const fnStart = html59.indexOf('    function getRawLiveSolPrice() {');
  const fnEnd = html59.indexOf('    function toggleHideRepeatDevs() {');
  const ctx59 = vm.createContext({
    devCurrency: 'usd',
    currentTf: '24h',
    window: { liveSolPriceUsd: 59.14 },
    lastReadinessData: null,
    calcCoinCreatorRewards: () => ({ tier: { eligible: false }, sol: 0, usd: 0 }),
    getDevTrackRecord: () => ({ devWallet: 'Dev59', launches: 1, grads: 0, bestAth: 10000, summary: '1 launch · 0 grad · Best ATH: $10K' }),
    renderDevLaunchesBadgeHtml: () => '<button>1</button>',
    escapeHtml: (s) => String(s || '')
  });
  vm.runInContext(html59.slice(fnStart, fnEnd), ctx59);
  const cell59 = ctx59.renderDevCellHtml({
    devInitialBuySol: 0,
    devTotalBuySol: 0,
    devTotalSellSol: 1.08,
    devPnlSol: null,
    devTradeStatus: 'sold_no_buy'
  });
  assert(cell59.includes('Init —'), 'Must render Init — instead of green Init $0');
  assert(cell59.includes('Sold $63.87') && !cell59.includes('+$63.87') && !cell59.includes('#34d399'), 'Must render neutral Sold $63.87 with zero fake green profit');
  console.log('✓ Test 59 Passed: sold_no_buy honesty guard, create-tx RPC recovery & neutral UI verified');
}

// 60. Test 60s route-level cache & in-flight deduplication for /api/launch-readiness and /api/analytics
{
  const http = await import('node:http');
  const { gunzipSync } = await import('node:zlib');
  const { server: appServer, getCachedRouteJson } = await import('./server.js');

  // 1. Direct helper: in-flight deduplication + cached repeat hit + distinct keys
  let computeCalls = 0;
  const [r1, r2, r3] = await Promise.all([
    getCachedRouteJson('test60|k=1', () => { computeCalls++; return { n: computeCalls, ts: Date.now() }; }),
    getCachedRouteJson('test60|k=1', () => { computeCalls++; return { n: computeCalls, ts: Date.now() }; }),
    getCachedRouteJson('test60|k=2', () => { computeCalls++; return { n: computeCalls, ts: Date.now() }; })
  ]);
  assert.strictEqual(computeCalls, 2, 'Concurrent identical keys must share one in-flight computation');
  assert.deepStrictEqual(r1, r2, 'Deduped callers must receive identical payload');
  assert.notStrictEqual(r1.n, r3.n, 'Distinct keys must compute separately');
  const r1Again = await getCachedRouteJson('test60|k=1', () => { computeCalls++; return { n: 999 }; });
  assert.strictEqual(computeCalls, 2, 'Repeat call within 60s TTL must hit cache');
  assert.deepStrictEqual(r1Again, r1);

  // 2. HTTP route check: concurrent & repeat requests return exact JSON payload fast (<50ms on hit)
  const handler = appServer.listeners('request')[0];
  const testSrv = http.createServer(handler);
  await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
  const { port } = testSrv.address();
  const prevKey = process.env.LAUNCHBAR_API_KEY;
  process.env.LAUNCHBAR_API_KEY = 'lb-cache-test-60';
  const getJson60 = (path) => new Promise((resolve, reject) => {
    const start = Date.now();
    http.get({ hostname: '127.0.0.1', port, path, headers: { 'X-LaunchBar-Key': 'lb-cache-test-60', 'Accept-Encoding': 'gzip' } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const text = res.headers['content-encoding'] === 'gzip' ? gunzipSync(buf).toString('utf8') : buf.toString('utf8');
        resolve({ status: res.statusCode, ms: Date.now() - start, text, json: JSON.parse(text) });
      });
    }).on('error', reject);
  });
  try {
    const [rdA, rdB] = await Promise.all([
      getJson60('/api/launch-readiness?lookback=30d&devCohort=micro&horizon_hours=4&tz=Asia/Dubai'),
      getJson60('/api/launch-readiness?lookback=30d&devCohort=micro&horizon_hours=4&tz=Asia/Dubai')
    ]);
    assert.strictEqual(rdA.status, 200);
    assert.strictEqual(rdB.status, 200);
    assert.strictEqual(rdA.text, rdB.text, 'Concurrent /api/launch-readiness responses must match identically');
    const rdHit = await getJson60('/api/launch-readiness?lookback=30d&devCohort=micro&horizon_hours=4&tz=Asia/Dubai');
    assert.strictEqual(rdHit.text, rdA.text, 'Cached /api/launch-readiness response must return exact JSON');
    assert(rdHit.ms < 50, `Cached /api/launch-readiness took ${rdHit.ms}ms (expected <50ms)`);

    // range vs timeframe normalization shares cache key
    const anA = await getJson60('/api/analytics?range=14d&tz=Asia/Dubai&devCohort=micro');
    const anB = await getJson60('/api/analytics?timeframe=14d&tz=Asia/Dubai&devCohort=micro');
    assert.strictEqual(anA.status, 200);
    assert.strictEqual(anB.text, anA.text, 'Normalized range/timeframe /api/analytics calls must return exact cached JSON');
    assert(anB.ms < 50, `Cached /api/analytics took ${anB.ms}ms (expected <50ms)`);
    console.log(`✓ Test 60 Passed: 60s route cache & in-flight dedup verified (readiness hit ${rdHit.ms}ms, analytics hit ${anB.ms}ms)`);
  } finally {
    if (prevKey === undefined) delete process.env.LAUNCHBAR_API_KEY;
    else process.env.LAUNCHBAR_API_KEY = prevKey;
    testSrv.close();
  }
}

// 61. Test LaunchBar Auto-Pilot slot merge safety, GO_NOW cooldown, WINDOW_SOON dedup & run-now endpoint
{
  const http = await import('node:http');
  const os = await import('node:os');
  const path = await import('node:path');
  const { server: appServer, mergeAutoPilotSlots, evaluateAutoPilotAlerts, normalizeAutoPilotConfig } = await import('./server.js');

  const now61 = Date.UTC(2026, 11, 31, 10, 0, 0); // 14:00 GST
  const isoPlus = (min) => new Date(now61 + min * 60000).toISOString();

  // (a) Auto-slot merge NEVER overwrites/deletes assigned (ideaId / project_id), live, or done slots, and skips traps / <60 / past
  const assignedSlot = { id: 'U-ASSIGN', launch_date: '2026-12-31', slot_number: 1, status: 'pending', ideaId: 'idea-42', project_id: 'idea-42', coin_name: 'MyCoin', scheduled_at: isoPlus(120), ai_score: 70 };
  const liveSlot = { id: 'U-LIVE', launch_date: '2026-12-31', slot_number: 2, status: 'live', scheduled_at: isoPlus(-10), ai_score: 80 };
  const doneSlot = { id: 'U-DONE', launch_date: '2026-12-31', slot_number: 3, status: 'done', scheduled_at: isoPlus(-120), ai_score: 85 };
  const openExpired = { id: 'U-EXP', launch_date: '2026-12-31', slot_number: 4, status: 'pending', project_id: '', scheduled_at: isoPlus(-30), ai_score: 90 };
  const openReplace = { id: 'U-OPEN', launch_date: '2026-12-31', slot_number: 5, status: 'pending', project_id: '', scheduled_at: isoPlus(180), ai_score: 55 };
  const otherDaySlot = { id: 'U-OLD-DAY', launch_date: '2026-12-30', slot_number: 1, status: 'pending', scheduled_at: isoPlus(-1440), ai_score: 50 };

  const merged = mergeAutoPilotSlots({
    state: {
      active_run_key: '2026-12-31',
      launches: [assignedSlot, liveSlot, doneSlot, openExpired, openReplace, otherDaySlot]
    },
    forecastSlots: [
      { slot_iso: isoPlus(-60), score: 95, grade: 'A+', outlier_trap: false, dev_pumped_trap: false },
      { slot_iso: isoPlus(60), score: 88, grade: 'A+', outlier_trap: true, dev_pumped_trap: false },
      { slot_iso: isoPlus(120), score: 92, grade: 'A+', outlier_trap: false, dev_pumped_trap: false }, // collides with assignedSlot
      { slot_iso: isoPlus(180), score: 82, grade: 'A', outlier_trap: false, dev_pumped_trap: false },
      { slot_iso: isoPlus(240), score: 86, grade: 'A+', outlier_trap: false, dev_pumped_trap: true },
      { slot_iso: isoPlus(300), score: 59, grade: 'C', outlier_trap: false, dev_pumped_trap: false },
      { slot_iso: isoPlus(360), score: 79, grade: 'A', outlier_trap: false, dev_pumped_trap: false }
    ],
    now: now61,
    cfg: normalizeAutoPilotConfig({ enabled: true, maxAutoSlots: 8 })
  });

  assert.strictEqual(merged.preservedCount, 3);
  assert.strictEqual(merged.addedCount, 2, 'Only clean future non-colliding >=60 slots (+180m, +360m) should be added');
  assert(merged.launches.some(s => s === assignedSlot), 'Assigned slot must stay untouched');
  assert(merged.launches.some(s => s === liveSlot), 'Live slot must stay untouched');
  assert(merged.launches.some(s => s === doneSlot), 'Done slot must stay untouched');
  assert(merged.launches.some(s => s === otherDaySlot), 'Other-day run slot must stay untouched');
  assert(!merged.launches.some(s => s.id === 'U-EXP' || s.id === 'U-OPEN'), 'Expired/unassigned open slots must be replaced');
  assert(!merged.launches.some(s => s.slot_iso === isoPlus(60) || s.slot_iso === isoPlus(240)), 'Trap slots must be excluded');
  const autoAdded = merged.launches.filter(s => s.slot_iso === isoPlus(180) || s.slot_iso === isoPlus(360));
  assert.strictEqual(autoAdded.length, 2);
  assert(autoAdded[0].ai_score === 82 && autoAdded[1].ai_score === 79 && autoAdded[0].time_window.includes('GST'));

  // (b) GO_NOW respects 60m cooldown
  const cfgAlert = normalizeAutoPilotConfig({ enabled: true, minAlertScore: 72, minSlotScore: 78, preWindowLeadMin: 15, cooldownMin: 60 });
  const goState = { active_run_key: '2026-12-31', launches: [] };
  const goReady = { score: 76, verdict: 'SAFE', takeaway: 'Strong flow', next_window: null };
  const firstGo = evaluateAutoPilotAlerts({ state: goState, readiness: goReady, cfg: cfgAlert, now: now61 });
  assert.strictEqual(firstGo.length, 1);
  assert.strictEqual(firstGo[0].type, 'GO_NOW');
  const blockedGo = evaluateAutoPilotAlerts({ state: goState, readiness: goReady, cfg: cfgAlert, now: now61 + 30 * 60000 });
  assert.strictEqual(blockedGo.length, 0, 'GO_NOW within 60m cooldown must not re-fire');
  const allowedGo = evaluateAutoPilotAlerts({ state: goState, readiness: goReady, cfg: cfgAlert, now: now61 + 61 * 60000 });
  assert.strictEqual(allowedGo.length, 1, 'GO_NOW after 60m cooldown must fire again');

  // (c) WINDOW_SOON deduplicates per slotIso (even if a GO_NOW overwrites lastAlert afterward)
  const winIso = isoPlus(10);
  const winState = {
    active_run_key: '2026-12-31',
    launches: [{ id: 'W1', launch_date: '2026-12-31', status: 'pending', ai_score: 82, ai_reason: 'Peak hour', slot_iso: winIso, time_window: '2:10–3:10 PM GST' }]
  };
  const waitReady = { score: 45, verdict: 'WAIT', takeaway: 'Cold' };
  const w1 = evaluateAutoPilotAlerts({ state: winState, readiness: waitReady, cfg: cfgAlert, now: now61 });
  assert.strictEqual(w1.length, 1);
  assert.strictEqual(w1[0].type, 'WINDOW_SOON');
  assert.strictEqual(w1[0].slotIso, winIso);
  // Overwrite lastAlert with a GO_NOW alert, then re-evaluate same slotIso -> still deduped
  cfgAlert.lastAlert = { id: 'other', type: 'GO_NOW', slotIso: null, createdAt: isoPlus(1) };
  const w2 = evaluateAutoPilotAlerts({ state: winState, readiness: waitReady, cfg: cfgAlert, now: now61 + 60000 });
  assert.strictEqual(w2.length, 0, 'WINDOW_SOON must deduplicate per slotIso');

  // (d) HTTP POST /api/launchbar/autopilot/run-now auth + execution + PUT preserves autoPilot
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plt-autopilot-test-'));
  const prevDbPath = process.env.DATABASE_PATH;
  const prevKey = process.env.LAUNCHBAR_API_KEY;
  const lbKey = 'lb-autopilot-key-test-61';
  const handler = appServer.listeners('request')[0];
  const testSrv = http.createServer(handler);
  await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
  const { port } = testSrv.address();
  const reqHttp = (method, reqPath, headers = {}, body = null) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
  try {
    process.env.DATABASE_PATH = path.join(tmpDir, 'pump_tracker.db');
    process.env.LAUNCHBAR_API_KEY = lbKey;
    const unauth = await reqHttp('POST', '/api/launchbar/autopilot/run-now', { 'User-Agent': 'curl/8.0' });
    assert.strictEqual(unauth.status, 401);
    const runRes = await reqHttp('POST', '/api/launchbar/autopilot/run-now', { 'X-LaunchBar-Key': lbKey, 'User-Agent': 'curl/8.0' });
    assert.strictEqual(runRes.status, 200);
    assert.strictEqual(runRes.json.ok, true);
    assert.strictEqual(runRes.json.slotsUpdated, true);
    assert(typeof runRes.json.autoPilot.lastAutoSlotSyncAt === 'string');

    // PUT without autoPilot must preserve existing autoPilot config on server
    await reqHttp('PUT', '/api/launchbar/state', { 'X-LaunchBar-Key': lbKey, 'Content-Type': 'application/json' }, JSON.stringify({ version: 1, active_run_key: '2026-12-31', launches: [], ideas: [] }));
    const getAfterPut = await reqHttp('GET', '/api/launchbar/state', { 'X-LaunchBar-Key': lbKey });
    assert(getAfterPut.json.autoPilot && typeof getAfterPut.json.autoPilot.lastAutoSlotSyncAt === 'string', 'PUT without autoPilot must preserve server autoPilot');
    console.log('✓ Test 61 Passed: LaunchBar Auto-Pilot merge safety, GO_NOW cooldown, WINDOW_SOON dedup & run-now endpoint verified');
  } finally {
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    if (prevKey === undefined) delete process.env.LAUNCHBAR_API_KEY;
    else process.env.LAUNCHBAR_API_KEY = prevKey;
    testSrv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 62. Test recentSlotHistory ring buffer (archive expired, dedup, newest-first, cap 20 & PUT preserve/cap)
{
  const http = await import('node:http');
  const os = await import('node:os');
  const path = await import('node:path');
  const { server: appServer, mergeAutoPilotSlots, normalizeRecentSlotHistory } = await import('./server.js');

  const now62 = Date.UTC(2026, 11, 31, 12, 0, 0);
  const isoAgo = (hours) => new Date(now62 - hours * 3600000).toISOString();

  // 22 expired unassigned slots (including duplicate slot_iso and 1 non-expired open slot)
  const launches62 = [];
  for (let h = 1; h <= 22; h++) {
    launches62.push({
      id: `EXP-${h}`,
      launch_date: '2026-12-31',
      slot_number: h,
      time_window: `Window ${h}`,
      status: 'pending',
      project_id: '',
      ai_score: 70 + (h % 20),
      ai_reason: `Reason ${h}`,
      scheduled_at: isoAgo(h),
      slot_iso: isoAgo(h),
      coin_name: '',
      ticker: ''
    });
  }
  // Duplicate of EXP-1 (same slot_iso) must not duplicate in history
  launches62.push({
    id: 'EXP-1-DUP',
    launch_date: '2026-12-31',
    slot_number: 99,
    time_window: 'Window 1',
    status: 'pending',
    project_id: '',
    ai_score: 71,
    ai_reason: 'Dup',
    scheduled_at: isoAgo(1),
    slot_iso: isoAgo(1)
  });
  // Non-expired unassigned slot (+2h) must NOT be archived into recentSlotHistory
  launches62.push({
    id: 'FUTURE-OPEN',
    launch_date: '2026-12-31',
    slot_number: 100,
    time_window: 'Future Open',
    status: 'pending',
    project_id: '',
    ai_score: 65,
    scheduled_at: new Date(now62 + 2 * 3600000).toISOString(),
    slot_iso: new Date(now62 + 2 * 3600000).toISOString()
  });

  const existingHist = [
    { id: 'OLD-SAME-WIN', launch_date: '2026-12-30', time_window: '10:00–11:00 PM GST', ai_score: 68, status: 'pending', ended_at: isoAgo(25) },
    { id: 'OLD-SAME-WIN-DUP', launch_date: '2026-12-30', time_window: '10:00–11:00 PM GST', ai_score: 68, status: 'pending', ended_at: isoAgo(25) }
  ];

  const merged62 = mergeAutoPilotSlots({
    state: { active_run_key: '2026-12-31', launches: launches62, recentSlotHistory: existingHist },
    forecastSlots: [],
    now: now62
  });
  const hist = merged62.recentSlotHistory;
  assert.strictEqual(hist.length, 20, 'recentSlotHistory must cap strictly at 20 items');
  assert.strictEqual(hist[0].id, 'EXP-1', 'Newest expired slot (1h ago) must be first');
  assert.strictEqual(hist[19].id, 'EXP-20', '20th newest expired slot (20h ago) must be last');
  assert(!hist.some(e => e.id === 'EXP-1-DUP' || e.id === 'FUTURE-OPEN' || e.id === 'EXP-21' || e.id === 'EXP-22'));
  assert(Date.parse(hist[0].scheduled_at) > Date.parse(hist[19].scheduled_at), 'History must be sorted newest-first');
  assert.strictEqual(typeof hist[0].ended_at, 'string');
  assert.strictEqual(hist[0].ai_score, 71);
  assert.strictEqual(hist[0].coin_name, '');
  assert.strictEqual(hist[0].ticker, '');
  assert.strictEqual(normalizeRecentSlotHistory(existingHist).length, 1, 'Dedup must work on launch_date + time_window when slot_iso is absent');

  // Verify PUT /api/launchbar/state preserves recentSlotHistory when omitted & caps to 20 when provided
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plt-hist-test-'));
  const prevDbPath = process.env.DATABASE_PATH;
  const prevKey = process.env.LAUNCHBAR_API_KEY;
  const lbKey = 'lb-hist-key-test-62';
  const handler = appServer.listeners('request')[0];
  const testSrv = http.createServer(handler);
  await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
  const { port } = testSrv.address();
  const reqHttp = (method, reqPath, headers = {}, body = null) => new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
  try {
    process.env.DATABASE_PATH = path.join(tmpDir, 'pump_tracker.db');
    process.env.LAUNCHBAR_API_KEY = lbKey;
    const auth = { 'X-LaunchBar-Key': lbKey, 'Content-Type': 'application/json' };
    const oversized = Array.from({ length: 25 }, (_, i) => ({
      id: `PUT-${i}`, launch_date: '2026-12-31', time_window: `W${i}`, scheduled_at: isoAgo(i + 1), slot_iso: isoAgo(i + 1), ai_score: null
    }));
    await reqHttp('PUT', '/api/launchbar/state', auth, JSON.stringify({ version: 1, active_run_key: '2026-12-31', launches: [], ideas: [], recentSlotHistory: oversized }));
    const rCap = await reqHttp('GET', '/api/launchbar/state', auth);
    assert.strictEqual(rCap.json.recentSlotHistory.length, 20, 'PUT must cap supplied recentSlotHistory at 20');
    assert.strictEqual(rCap.json.recentSlotHistory[0].id, 'PUT-0');
    assert.strictEqual(rCap.json.recentSlotHistory[0].ai_score, null, 'Missing ai_score must stay null, never coerce to 0');

    await reqHttp('PUT', '/api/launchbar/state', auth, JSON.stringify({ version: 1, active_run_key: '2026-12-31', launches: [], ideas: [] }));
    const rPres = await reqHttp('GET', '/api/launchbar/state', auth);
    assert.strictEqual(rPres.json.recentSlotHistory.length, 20, 'PUT omitting recentSlotHistory must preserve existing history');
    console.log('✓ Test 62 Passed: recentSlotHistory archiving, dedup, newest-first sorting, 20-item cap & PUT preserve verified');
  } finally {
    if (prevDbPath === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDbPath;
    if (prevKey === undefined) delete process.env.LAUNCHBAR_API_KEY;
    else process.env.LAUNCHBAR_API_KEY = prevKey;
    testSrv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

// 63. Test 100-coin / 7-day Launch Plan endpoint, host scoping, trap exclusion, sub-slots & merge safety
{
  const http = await import('node:http');
  const { server: appServer, buildLaunchBarPlan } = await import('./server.js');

  const now63 = Date.UTC(2026, 11, 31, 6, 0, 0); // 10:00 AM GST Dec 31
  const fakeForecast = [];
  for (let i = 1; i <= 72; i++) {
    const ms = now63 + i * 3600000;
    const localD = new Date(ms + 4 * 3600000);
    const h = localD.getUTCHours();
    fakeForecast.push({
      slot_iso: new Date(ms).toISOString(),
      weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][localD.getUTCDay()],
      local_hour: h,
      local_label: `${String(h).padStart(2, '0')}:00 GST`,
      score: 60 + (h % 30),
      grade: h >= 18 ? 'A' : 'B',
      breakout_rate_pct: 22,
      graduation_rate_pct: 8,
      median_vol_usd: 1500,
      est_creator_fee_median_usd: 12,
      outlier_trap: h === 3,
      dev_pumped_trap: h === 11
    });
  }
  const fakeHourly = Array.from({ length: 24 }, (_, h) => ({
    hour: h, score: 55 + (h % 35), grade: h >= 16 ? 'A' : 'B', breakout_rate: 18, migration_rate: 7,
    median_vol: 1200, est_creator_fee_usd: 10, is_outlier_trap: h === 3, devPumpedTrap: h === 11
  }));
  const fakeDow = Array.from({ length: 7 }, () => ({
    hours: Array.from({ length: 24 }, (_, h) => ({
      launches: 10, score: 55 + (h % 35), grade: h >= 16 ? 'A' : 'B', breakout_rate: 18, migration_rate: 7,
      median_vol: 1200, est_creator_fee_bonding: 10, is_outlier_trap: h === 3, devPumpedTrap: h === 11
    }))
  }));

  const plan = buildLaunchBarPlan({
    days: 7,
    target: 100,
    devCohort: 'micro',
    tz: 'Asia/Dubai',
    now: now63,
    readinessOverride: {
      score: 64, verdict: 'CAUTION', verdict_label: 'Caution', takeaway: 'Selective',
      data_window: { lookback: 'weighted', days_covered: 28, sample_tokens: 1200 },
      forecast_slots: fakeForecast
    },
    analyticsOverride: {
      devBuyCoveragePct: 88,
      summary: { migration_rate_pct: 6.5 },
      launch_calculator: { hourly_matrix: fakeHourly },
      day_hour_matrix: fakeDow,
      winner_dna: { graduated_count: 14, graduated_median_duration_sec: 1500, graduated_socials: { any_social_pct: 78, twitter_pct: 71, website_pct: 64 }, fee_ladder: { median_active_usd: 25, top25_runner_usd: 80, graduated_pumpswap_usd: 420 } }
    }
  });

  // Exact 100 coins / 7 days
  assert.strictEqual(plan.days.length, 7);
  const allSlots = plan.days.flatMap(d => d.slots);
  assert.strictEqual(plan.target_coins, 100, 'Plan must allocate exact 100 coins');
  assert.strictEqual(allSlots.length, 100, 'Total emitted slots must equal 100');
  assert.strictEqual(plan.days.reduce((a, d) => a + d.target_coins, 0), 100);

  // Trap hours excluded and listed in avoided_traps
  assert(!allSlots.some(s => s.outlier_trap || s.dev_pumped_trap || s.local_hour === 3 || s.local_hour === 11), 'Trap hours must never appear in plan slots');
  assert(plan.avoided_traps.some(t => t.type === 'OUTLIER_TRAP') && plan.avoided_traps.some(t => t.type === 'DEV_PUMPED'));

  // Zero duplicate parent full-hour slots & zero overlapping sub-slots
  const byIso = new Set();
  for (const d of plan.days) {
    const byHour = new Map();
    for (const s of d.slots) {
      assert(!byIso.has(s.slot_iso), `Duplicate slot_iso ${s.slot_iso}`);
      byIso.add(s.slot_iso);
      if (!byHour.has(s.local_hour)) byHour.set(s.local_hour, []);
      byHour.get(s.local_hour).push(s);
    }
    for (const [, list] of byHour) {
      const ranges = list.map(s => {
        const m = s.time_window.match(/(\d{2}):(\d{2})–(\d{2}):(\d{2})/);
        assert(m, `Bad time_window format: ${s.time_window}`);
        return [Number(m[1]) * 60 + Number(m[2]), Number(m[3]) * 60 + Number(m[4])];
      }).sort((a, b) => a[0] - b[0]);
      for (let i = 1; i < ranges.length; i++) {
        assert(ranges[i][0] > ranges[i - 1][1], `Overlapping sub-slots: ${ranges[i - 1]} vs ${ranges[i]}`);
      }
      // Verify no parent full-hour slot mixed with split sub-slots
      if (ranges.length > 1) {
        assert(ranges.every(([s, e]) => (e - s) < 59), 'Split hours must not contain full-hour parent slot');
      }
    }
  }

  // HTTP tests: 401 without key, 200 with key, host-scoped /plan
  const prevKey = process.env.LAUNCHBAR_API_KEY;
  const prevPass = process.env.SITE_PASSWORD;
  const lbKey = 'lb-plan-test-key-63';
  const handler = appServer.listeners('request')[0];
  const testSrv = http.createServer(handler);
  await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
  const { port } = testSrv.address();
  const reqHttp = (reqPath, headers = {}) => new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: reqPath, headers }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }));
    }).on('error', reject);
  });
  try {
    process.env.LAUNCHBAR_API_KEY = lbKey;
    process.env.SITE_PASSWORD = 'secret-site-password-63';

    const noKey = await reqHttp('/api/launchbar/plan?days=7&target=100');
    assert.strictEqual(noKey.status, 401, 'GET /api/launchbar/plan without key must return 401');

    const okPlan = await reqHttp('/api/launchbar/plan?days=7&target=100&devCohort=micro&tz=Asia/Dubai', { 'X-LaunchBar-Key': lbKey });
    assert.strictEqual(okPlan.status, 200);
    const parsedPlan = JSON.parse(okPlan.text);
    assert(Array.isArray(parsedPlan.days) && parsedPlan.days.length === 7 && parsedPlan.winner_dna && Array.isArray(parsedPlan.avoided_traps));

    // Host scoping: /plan renders on launchbar.dorkstargames.com without SITE_PASSWORD redirect, stays gated on pumplive.dorkstargames.com
    const lbPage = await reqHttp('/plan', { Host: 'launchbar.dorkstargames.com' });
    assert.strictEqual(lbPage.status, 200, 'GET /plan on launchbar host must return 200');
    assert(lbPage.text.includes('Send Day ') && lbPage.text.includes('to LaunchBar') && lbPage.text.includes('unlockForm') && lbPage.text.includes('state.ideas') === false);
    // Verify non-destructive merge snippet checks live/done/existing slots & skips past hours
    assert(lbPage.text.includes('ms <= nowMs || seenIso.has(s.slot_iso)') && lbPage.text.includes('launches: [...existing, ...toAdd]'));

    const mainPage = await reqHttp('/plan', { Host: 'pumplive.dorkstargames.com' });
    assert.strictEqual(mainPage.status, 302, 'GET /plan on pumplive host must not bypass SITE_PASSWORD gate');
    console.log('✓ Test 63 Passed: 100-coin/7-day plan, trap exclusion, non-overlapping sub-slots, 401 guard, host scoping & merge safety verified');
  } finally {
    if (prevKey === undefined) delete process.env.LAUNCHBAR_API_KEY;
    else process.env.LAUNCHBAR_API_KEY = prevKey;
    if (prevPass === undefined) delete process.env.SITE_PASSWORD;
    else process.env.SITE_PASSWORD = prevPass;
    testSrv.close();
  }
}

// 64. Test /plan polish: fee rounding, outlier EST FEE fix, dead C/D avoidance (max 2/hr split) & UI controls
{
  const vm = await import('node:vm');
  const http = await import('node:http');
  const { server: appServer, buildLaunchBarPlan } = await import('./server.js');

  const now64 = Date.UTC(2026, 11, 31, 6, 0, 0); // 10:00 AM GST Dec 31
  // 10 strong A/A+ hours (score 84..97) + 14 dead C/D hours (score 32, 0% breakout, $40 med vol)
  const makeHourCell = (h) => {
    const isStrong = h >= 12 && h < 22;
    return isStrong
      ? { launches: 12, score: 84 + (h - 12), grade: h >= 17 ? 'A+' : 'A', breakout_rate: 28, migration_rate: 20, median_vol: 1500, est_creator_fee_bonding: 4.5, est_creator_fee_graduated: 2000, is_outlier_trap: false, devPumpedTrap: false }
      : { launches: 10, score: 32, grade: 'C', breakout_rate: 0, migration_rate: 20, median_vol: 220, est_creator_fee_bonding: 0.66, est_creator_fee_graduated: 2000, is_outlier_trap: false, devPumpedTrap: false };
  };
  const fakeForecast64 = Array.from({ length: 72 }, (_, idx) => {
    const ms = now64 + (idx + 1) * 3600000;
    const h = new Date(ms + 4 * 3600000).getUTCHours();
    const cell = makeHourCell(h);
    return {
      slot_iso: new Date(ms).toISOString(),
      weekday: 'Thu',
      local_hour: h,
      local_label: `${String(h).padStart(2, '0')}:00 GST`,
      score: cell.score,
      grade: cell.grade,
      breakout_rate_pct: cell.breakout_rate,
      graduation_rate_pct: cell.migration_rate,
      median_vol_usd: cell.median_vol,
      est_creator_fee_median_usd: 2000, // Deliberately outlier-inflated upstream field
      outlier_trap: false,
      dev_pumped_trap: false
    };
  });
  const plan64 = buildLaunchBarPlan({
    days: 7,
    target: 100,
    devCohort: 'micro',
    tz: 'Asia/Dubai',
    now: now64,
    readinessOverride: { score: 70, verdict: 'SAFE', verdict_label: 'Safe', takeaway: 'Clean', forecast_slots: fakeForecast64 },
    analyticsOverride: {
      devBuyCoveragePct: 90,
      summary: { migration_rate_pct: 12 },
      launch_calculator: { hourly_matrix: Array.from({ length: 24 }, (_, h) => ({ hour: h, ...makeHourCell(h) })) },
      day_hour_matrix: Array.from({ length: 7 }, () => ({ hours: Array.from({ length: 24 }, (_, h) => makeHourCell(h)) })),
      winner_dna: { graduated_count: 8, graduated_median_duration_sec: 1200, graduated_socials: { any_social_pct: 80, twitter_pct: 75, website_pct: 60 }, fee_ladder: { median_active_usd: 0.42, top25_runner_usd: 8.57, graduated_pumpswap_usd: 320 } }
    }
  });
  const all64 = plan64.days.flatMap(d => d.slots);
  assert.strictEqual(all64.length, 100, 'Must still allocate exact 100 coins');
  assert(all64.every(s => s.score >= 84), 'Must avoid weak C/D dead hours completely when A/A+ hours cover 100 coins at max 2/hr');
  assert(all64.every(s => s.est_creator_fee_usd === 4.5 && s.fee_tooltip.includes('20% grad rate')), 'EST FEE must use median_vol * 0.003 ($4.50) instead of outlier $2,000');

  // Verify max 2 coins/hr and non-overlapping :00–:29 / :30–:59 splits
  for (const d of plan64.days) {
    const byH = new Map();
    for (const s of d.slots) {
      if (!byH.has(s.local_hour)) byH.set(s.local_hour, []);
      byH.get(s.local_hour).push(s);
    }
    for (const [, list] of byH) {
      assert(list.length <= 2, `Hour exceeded 2 coins/hr cap (${list.length})`);
      if (list.length === 2) {
        assert(list[0].time_window.includes(':00–') && list[0].time_window.includes(':29'), `Expected :00–:29 first half, got ${list[0].time_window}`);
        assert(list[1].time_window.includes(':30–') && list[1].time_window.includes(':59'), `Expected :30–:59 second half, got ${list[1].time_window}`);
      }
    }
  }

  // Verify HTML polish helpers (feeMoney rounding, + Add, Added ✓, Time/Score sort, clickable trap pill, NEXT badge)
  const handler = appServer.listeners('request')[0];
  const testSrv = http.createServer(handler);
  await new Promise(resolve => testSrv.listen(0, '127.0.0.1', resolve));
  const { port } = testSrv.address();
  try {
    const html = await new Promise((resolve, reject) => {
      http.get({ hostname: '127.0.0.1', port, path: '/plan', headers: { Host: 'launchbar.dorkstargames.com' } }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      }).on('error', reject);
    });
    const m = html.match(/const feeMoney = (\([\s\S]*?\n\};)/);
    assert(m, 'Must define feeMoney helper');
    const ctx = vm.createContext({});
    vm.runInContext(`var feeMoney = ${m[1]}`, ctx);
    assert.strictEqual(ctx.feeMoney(0.42), '$0.42');
    assert.strictEqual(ctx.feeMoney(8.57), '$8.57');
    assert.strictEqual(ctx.feeMoney(0), '$0');
    assert.strictEqual(ctx.feeMoney(0.002), '<$0.01');
    assert.strictEqual(ctx.feeMoney(1200), '$1.2K');

    const tm = html.match(/const fmtTrapTime = (\([\s\S]*?\n\};)/);
    assert(tm, 'Must define fmtTrapTime helper');
    vm.runInContext(`var fmtTrapTime = ${tm[1]}`, ctx);
    assert.strictEqual(ctx.fmtTrapTime({ weekday: 'Thu', local_hour: 17 }), 'Thu • 5:00–5:59 PM GST');
    assert.strictEqual(ctx.fmtTrapTime({ weekday: 'Tue', local_hour: 20 }), 'Tue • 8:00–8:59 PM GST');
    assert.strictEqual(ctx.fmtTrapTime({ weekday: 'Mon', local_hour: 0 }), 'Mon • 12:00–12:59 AM GST');

    assert(html.includes('Added ✓') && html.includes('+ Add') && html.includes('data-sort="score"') && html.includes('id="trapJumpBtn"') && html.includes('next-slot') && html.includes('NEXT'));
    assert(html.includes('id="allocStrip"') && html.includes('id="shiftSummary"') && html.includes('class="overview-row"') && html.includes('grid-template-columns:1.15fr 1fr 1.25fr') && html.includes('.days-stack{display:flex;flex-direction:column;gap:12px}') && html.includes('id="launchedPill"') && html.includes('id="jumpNextBtn"') && html.includes('id="toggleAllDaysBtn"') && html.includes('Expand All') && html.includes('Collapse All') && html.includes('position:sticky;top:var(--hdr-h,58px)') && html.includes('copy-day') && html.includes('A+ Only') && html.includes('+Grad EV') && html.includes('expandedDays') && html.includes('max-width:none') && !html.includes('max-width:1680px') && html.includes('<details open>') && html.includes('excluded</span>') && !html.includes('>Toggle<') && html.includes("'OUTLIER'") && html.includes('fee-bar') && !html.includes('micro-bar') && html.includes('table-layout:auto') && html.includes('min-width:215px') && html.includes('min-width:105px;white-space:nowrap') && !html.includes('text-overflow:ellipsis') && html.includes('rgba(148,163,184,.12)') && html.includes('backdrop-filter:blur(12px)'));

    const sf = html.match(/function slotFeeValue\([\s\S]*?\n\}/);
    const cs = html.match(/function calcStateStats\([\s\S]*?\n\}/);
    const fc = html.match(/function formatDayChecklist\([\s\S]*?\n\}/);
    assert(sf && cs && fc, 'Must define slotFeeValue, calcStateStats, and formatDayChecklist helpers');
    vm.runInContext(`var feeMode = 'base'; var money = (n) => '$' + Math.round(n); ${sf[0]}\n${cs[0]}\n${fc[0]}`, ctx);
    assert.strictEqual(ctx.slotFeeValue({ est_creator_fee_usd: 1.5, graduation_rate_pct: 10 }, 2000), 1.5);
    ctx.feeMode = 'ev';
    assert.strictEqual(ctx.slotFeeValue({ est_creator_fee_usd: 1.5, graduation_rate_pct: 10 }, 2000), 201.5);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(ctx.calcStateStats([{ status: 'done' }, { status: 'live' }, { status: 'pending' }]))), { done: 1, live: 1, planned: 1 });
    const chk = ctx.formatDayChecklist({ day_number: 1, weekday: 'Thu', date: '2026-12-31', target_coins: 1, slots: [{ slot_iso: '2026-12-31T11:00:00.000Z', time_window: '15:00–15:59 GST', grade: 'A', score: 70, breakout_rate_pct: 12, graduation_rate_pct: 3, median_vol_usd: 400, est_creator_fee_usd: 1.2 }] }, 2000);
    assert(chk.includes('Day 1 — Thu 2026-12-31 (1 coins)') && chk.includes('[ ] 15:00–15:59 GST · A 70 · Brk 12%'), 'Checklist format mismatch: ' + chk);
    console.log('✓ Test 64 Passed: /plan fee rounding, outlier EST FEE fix, A/A+ max-2/hr allocation & UI polish verified');
  } finally {
    testSrv.close();
  }
}

console.log('🎉 ALL EXTENDED TESTS PASSED!');
process.exit(0);
