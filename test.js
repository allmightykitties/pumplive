import assert from 'node:assert';
import { processLiveCoinsBatch, updateDexDataForCoins, queryCoins, getStats } from './db.js';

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
assert.strictEqual(bondingCoins.rows.length, 2, 'Both tokens are still on bonding curve (< 69k)');

// 9. Test combined preset filters (e.g. min_mcap + min_vol + migrated)
const combinedPreset = queryCoins({ min_mcap: 10000, min_vol: 4000, migrated: 'bonding' });
assert.strictEqual(combinedPreset.rows.length, 2, 'Both ALPHA and BETA match bonding + mcap >= 10k + vol >= 4k');

// 10. Test pagination (limit & offset)
const page1 = queryCoins({ limit: 1, offset: 0 });
const page2 = queryCoins({ limit: 1, offset: 1 });
assert.strictEqual(page1.rows.length, 1, 'Page 1 has 1 item');
assert.strictEqual(page2.rows.length, 1, 'Page 2 has 1 item');
assert.notStrictEqual(page1.rows[0].mint, page2.rows[0].mint, 'Page 1 and Page 2 contain different items');
assert.strictEqual(page1.total, 2, 'Total remains accurate regardless of limit');
console.log('✓ Test 7, 8, 9 & 10 Passed: ATH, migration, preset query, and pagination verified');

console.log('🎉 ALL EXTENDED TESTS PASSED!');
