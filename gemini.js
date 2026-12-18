import { getLaunchReadiness, getLive1hStats, getAppState, setAppState, getCoinsNeedingAiTag, setCoinAiCategory } from './db.js';

export const ALLOWED_AI_CATEGORIES = [
  'Meme & Culture',
  'AI & Agents',
  'IRL / Cam Challenge',
  'Gaming & Interactive',
  'Trading / Utility',
  'Other'
];

const BRIEF_CACHE_TTL_MS = 20 * 60 * 1000;
const BRIEF_MANUAL_COOLDOWN_MS = 2 * 60 * 1000;
const GEMINI_MODEL = 'gemini-2.5-flash';

async function callGeminiJson({ apiKey, prompt, timeoutMs = 8000 }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.3,
        maxOutputTokens: 256,
        responseMimeType: 'application/json'
      }
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`Gemini HTTP ${res.status}`);
  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return JSON.parse(rawText);
}

function buildDeterministicBrief(readiness, trimmed1hVol, now) {
  const topRival = readiness.active_rivals?.[0];
  const bestBreakout = [...(readiness.fresh_launches || [])]
    .filter(x => x.survived)
    .sort((a, b) => (b.vol_usd || 0) - (a.vol_usd || 0))[0];

  const bestAngle = topRival
    ? `Best Angle: ${topRival.narrative || 'Meme & Culture'} — lead rival $${topRival.symbol} at $${Math.round(topRival.vol_1h_usd || 0).toLocaleString()} 1H vol`
    : (bestBreakout
        ? `Best Angle: ${bestBreakout.symbol} led fresh breakouts ($${Math.round(bestBreakout.peak_mcap_usd || 0).toLocaleString()} peak MCAP)`
        : (readiness.next_window
            ? `Best Angle: Prepare hook & socials for ${readiness.next_window.grade} window (${readiness.next_window.minutes_until}m away)`
            : 'Best Angle: Wait for fresh >$5K runner rotation before launching'));

  return {
    source: 'deterministic',
    verdict: readiness.takeaway,
    bestAngle,
    score: readiness.score,
    readinessVerdict: readiness.verdict,
    trimmed1hVol: Math.round(trimmed1hVol),
    generatedAt: new Date(now).toISOString()
  };
}

export async function getCachedOrGenerateLaunchBrief({
  solPrice = 0,
  solChange24h = 0,
  fearAndGreed = null,
  force = false,
  apiKey = process.env.GEMINI_API_KEY,
  now = Date.now()
} = {}) {
  const cleanKey = String(apiKey || '').trim();
  const cachedRow = getAppState('ai_launch_brief');
  if (cachedRow?.value && cachedRow.updated_at > 0) {
    const ageMs = now - cachedRow.updated_at;
    const ttl = force ? BRIEF_MANUAL_COOLDOWN_MS : BRIEF_CACHE_TTL_MS;
    if (ageMs < ttl && (cachedRow.value.source === 'gemini' || !cleanKey)) {
      return { ...cachedRow.value, cached: true };
    }
  }

  const readiness = getLaunchReadiness({ solPrice, solChange24h, fearAndGreed, now });
  const live1h = getLive1hStats(now);
  const trimmed1hVol = Math.round(live1h.trimmedTotal || 0);
  const fallback = buildDeterministicBrief(readiness, trimmed1hVol, now);

  if (!cleanKey) {
    return { ...fallback, cached: false };
  }

  try {
    const payload = {
      score: readiness.score,
      verdict: readiness.verdict,
      trimmed1hVol,
      solChange24h: Number(solChange24h || 0),
      signals: (readiness.signals || []).map(s => `${s.label}: ${s.text}`),
      topRivals: (readiness.active_rivals || []).slice(0, 3).map(r => ({
        symbol: r.symbol, narrative: r.narrative, vol1h: r.vol_1h_usd, mcap: r.mcap_usd
      })),
      hotBreakouts: (readiness.fresh_launches || []).filter(x => x.survived).slice(0, 3).map(b => ({
        symbol: b.symbol, peakMcap: b.peak_mcap_usd, vol: b.vol_usd
      }))
    };
    const prompt = [
      'You are a concise Solana Pump.fun launch strategist.',
      'Return JSON with exactly two keys: "verdict" (crisp 2-sentence launch verdict citing real numbers) and "bestAngle" (1-line best narrative/timing angle).',
      'Do not invent any numbers not in the input.',
      `Data: ${JSON.stringify(payload)}`
    ].join('\n');

    const ai = await callGeminiJson({ apiKey: cleanKey, prompt });
    const verdict = String(ai?.verdict || '').trim();
    const bestAngle = String(ai?.bestAngle || '').trim();
    if (!verdict || !bestAngle) throw new Error('Incomplete Gemini brief');

    const result = {
      source: 'gemini',
      verdict,
      bestAngle,
      score: readiness.score,
      readinessVerdict: readiness.verdict,
      trimmed1hVol,
      generatedAt: new Date(now).toISOString()
    };
    setAppState('ai_launch_brief', result, now);
    return { ...result, cached: false };
  } catch {
    return { ...fallback, cached: false };
  }
}

export async function runSmartMetaTaggingTick({ apiKey = process.env.GEMINI_API_KEY, limit = 3 } = {}) {
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) return { tagged: 0, skipped: 'no_api_key' };

  const candidates = getCoinsNeedingAiTag(limit);
  let tagged = 0;
  for (const c of candidates) {
    try {
      const prompt = [
        `Classify this Pump.fun token strictly into one category from: ${ALLOWED_AI_CATEGORIES.join(', ')}.`,
        'Return JSON: {"category": "<exact category name>"}.',
        `Token: ${JSON.stringify({ name: c.name || '', symbol: c.symbol || '', stream: c.livestream_title || '', desc: String(c.description || '').slice(0, 240) })}`
      ].join('\n');
      const ai = await callGeminiJson({ apiKey: cleanKey, prompt, timeoutMs: 6000 });
      const rawCat = String(ai?.category || '').trim();
      const matched = ALLOWED_AI_CATEGORIES.find(cat => cat.toLowerCase() === rawCat.toLowerCase()) || 'Other';
      setCoinAiCategory(c.mint, matched);
      tagged++;
    } catch {
      // Skip on transient API error; retry on next tick
    }
  }
  return { tagged };
}
