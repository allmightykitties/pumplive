import { buildRolling24hSnapshot, getAppState, setAppState, getCoinsNeedingAiTag, setCoinAiCategory } from './db.js';

export const ALLOWED_AI_CATEGORIES = [
  'Meme & Culture',
  'AI & Agents',
  'IRL / Cam Challenge',
  'Gaming & Interactive',
  'Trading / Utility',
  'Other'
];

const VALID_ACTIONS = new Set(['GO', 'CAUTION', 'WAIT']);
const VALID_CONFIDENCE = new Set(['HIGH', 'MEDIUM', 'LOW']);
const VALID_AVOID_TYPES = new Set(['OUTLIER_TRAP', 'DEV_PUMPED', 'DEAD_ZONE', 'HIGH_DILUTION', 'WHALE_RIVAL']);

const BRIEF_CACHE_TTL_MS = 20 * 60 * 1000;
const BRIEF_MANUAL_COOLDOWN_MS = 2 * 60 * 1000;

function getGeminiModel() {
  return String(process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim() || 'gemini-2.5-flash';
}

async function callGeminiJson({ apiKey, prompt, maxOutputTokens = 1800, timeoutMs = 15000 }) {
  const model = getGeminiModel();
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.25,
        maxOutputTokens,
        responseMimeType: 'application/json'
      }
    }),
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) {
    let reason = '';
    try {
      const errJson = await res.json();
      reason = String(errJson?.error?.message || '').replace(/\s+/g, ' ').slice(0, 180);
    } catch {
      try { reason = String(await res.text()).replace(/\s+/g, ' ').slice(0, 180); } catch {}
    }
    const err = new Error(`Gemini HTTP ${res.status}${reason ? `: ${reason}` : ''}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
  return JSON.parse(rawText);
}

function fmtUsdShort(v) {
  const n = Number(v || 0);
  if (n >= 1000000) return `$${(n / 1000000).toFixed(2)}M`;
  if (n >= 1000) return `$${(n / 1000).toFixed(1)}K`;
  return `$${Math.round(n)}`;
}

function slotConfidence(slot) {
  const gap = Math.abs(Number(slot.dayAwareScore || 0) - Number(slot.allDaysScore || 0));
  if (slot.avgLaunchesPerHour >= 1.5 && gap <= 15) return 'HIGH';
  if (slot.avgLaunchesPerHour >= 0.5) return 'MEDIUM';
  return 'LOW';
}

export function buildDeterministicCoPilot(snapshot, now = Date.now()) {
  const cur = snapshot.now;
  const sp = snapshot.spamAndPulse;
  const macro = cur.macro || {};
  const slots = Array.isArray(snapshot.next24Hours) ? snapshot.next24Hours : [];
  const rivals = Array.isArray(snapshot.activeRivals) ? snapshot.activeRivals : [];
  const grads = Array.isArray(snapshot.recentGraduations) ? snapshot.recentGraduations : [];

  const action = cur.verdict === 'SAFE' ? 'GO' : (cur.verdict === 'CAUTION' ? 'CAUTION' : 'WAIT');
  const confidence = (sp.freshLaunches4h >= 10 && Number(macro.live1hVolUsd || 0) > 0)
    ? 'HIGH'
    : (sp.freshLaunches4h >= 3 ? 'MEDIUM' : 'LOW');
  const headline = action === 'GO'
    ? 'GO: Broad flow supports launching now'
    : (action === 'CAUTION'
        ? 'CAUTION: Mixed flow, time the peak slot'
        : 'WAIT: Thin flow and weak survival');

  const solPart = macro.solChange24hPct !== null && macro.solChange24hPct !== undefined
    ? `SOL ${macro.solChange24hPct > 0 ? '+' : ''}${Number(macro.solChange24hPct).toFixed(1)}%`
    : 'SOL n/a';
  const rivalPart = rivals[0]
    ? `Top rival ${rivals[0].ticker} (${fmtUsdShort(rivals[0].volUsd)} vol).`
    : `${macro.activeStreams ?? 0}/${macro.liveStreams ?? 0} active streams.`;
  const reasoning = `${sp.survivors4h}/${sp.freshLaunches4h} fresh 4H survived (${sp.survivors12h ?? 0}/${sp.freshLaunches12h ?? 0} 12H), trimmed 1H flow ${fmtUsdShort(cur.trimmed1hVolUsd)}, repeat-dev share ${sp.repeatDevSharePct}%, ${solPart}. ${rivalPart}`;
  let whatNeedsToFlip = null;
  if (action !== 'GO') {
    if (sp.survivors4h < 2) whatNeedsToFlip = `Fresh 4H survival reaching >=2 runners >$5K (currently ${sp.survivors4h}/${sp.freshLaunches4h}).`;
    else if (cur.signals?.liveVol?.status === 'bad') whatNeedsToFlip = `Trimmed 1H flow lifting back toward baseline (${cur.signals.liveVol.valueText}).`;
    else if (sp.repeatDevSharePct >= 40) whatNeedsToFlip = `Repeat-dev share cooling below 40% (currently ${sp.repeatDevSharePct}%).`;
    else if (rivals[0] && rivals[0].volUsd >= 15000) whatNeedsToFlip = `Whale rival ${rivals[0].ticker} (${fmtUsdShort(rivals[0].volUsd)}) rotation cooling off.`;
    else whatNeedsToFlip = 'Readiness score climbing >=75 with sustained broad 1H flow.';
  }

  // Anti-trap: never rank outlierTrap or devPumpedTrap slots in bestSlots
  const bestSlots = [...slots]
    .filter(s => !s.outlierTrap && !s.devPumpedTrap && (s.microScore > 0 || s.smallScore > 0 || s.dayAwareScore > 0 || s.allDaysScore > 0))
    .sort((a, b) => {
      const scoreA = (a.microScore ?? a.dayAwareScore) * 0.4 + (a.smallScore ?? a.allDaysScore) * 0.35 + a.dayAwareScore * 0.25;
      const scoreB = (b.microScore ?? b.dayAwareScore) * 0.4 + (b.smallScore ?? b.allDaysScore) * 0.35 + b.dayAwareScore * 0.25;
      return scoreB - scoreA || b.medianVolUsd - a.medianVolUsd || b.breakoutRatePct - a.breakoutRatePct;
    })
    .slice(0, 3)
    .map((s, idx) => ({
      rank: idx + 1,
      slotIso: s.slotIso,
      grade: s.smallGrade || s.dayAwareGrade || s.allDaysGrade || 'C',
      confidence: slotConfidence(s),
      estCreatorFee: s.estCreatorFeeMedianUsd > 0 ? `${fmtUsdShort(s.estCreatorFeeMedianUsd)} median fee` : null,
      why: `Small/Micro organic score ${s.smallScore ?? s.allDaysScore}/${s.microScore ?? s.allDaysScore}, median vol ${fmtUsdShort(s.medianVolUsd)}, ${s.breakoutRatePct}% breakout, ${s.graduationRatePct}% grad.`
    }));

  const avoidWindows = [];
  const usedAvoid = new Set();
  for (const s of slots) {
    if (s.devPumpedTrap && avoidWindows.length < 4) {
      usedAvoid.add(s.slotIso);
      avoidWindows.push({
        slotIso: s.slotIso,
        type: 'DEV_PUMPED',
        reason: `Dev-pumped hour — ${s.heavyDevBreakoutSharePct}% of breakouts had >1 SOL dev buys (${s.excludedHeavyDevCount} heavy excluded).`
      });
    } else if (s.outlierTrap && avoidWindows.length < 4) {
      usedAvoid.add(s.slotIso);
      avoidWindows.push({
        slotIso: s.slotIso,
        type: 'OUTLIER_TRAP',
        reason: `Single-coin outlier skews volume while score stays ${s.allDaysScore} (${s.allDaysGrade}).`
      });
    }
  }
  const bestSet = new Set(bestSlots.map(b => b.slotIso));
  const avgLaunches = slots.length > 0 ? slots.reduce((sum, s) => sum + Number(s.avgLaunchesPerHour || 0), 0) / slots.length : 0;
  for (const s of [...slots].sort((a, b) => (a.dayAwareScore + a.allDaysScore) - (b.dayAwareScore + b.allDaysScore))) {
    if (avoidWindows.length >= 4) break;
    if (usedAvoid.has(s.slotIso) || bestSet.has(s.slotIso)) continue;
    if (s.dayAwareScore < 40 && s.allDaysScore < 40) {
      usedAvoid.add(s.slotIso);
      avoidWindows.push({
        slotIso: s.slotIso,
        type: 'DEAD_ZONE',
        reason: `Weak scores (${s.dayAwareGrade} ${s.dayAwareScore} day-aware / ${s.allDaysGrade} ${s.allDaysScore} all-days) with ${fmtUsdShort(s.medianVolUsd)} median vol.`
      });
    } else if (avgLaunches > 0 && s.avgLaunchesPerHour >= avgLaunches * 1.3 && s.medianVolUsd < 250) {
      usedAvoid.add(s.slotIso);
      avoidWindows.push({
        slotIso: s.slotIso,
        type: 'HIGH_DILUTION',
        reason: `Heavy dilution (~${s.avgLaunchesPerHour} launches/h) with only ${fmtUsdShort(s.medianVolUsd)} median vol.`
      });
    }
  }
  if (avoidWindows.length < 4 && rivals[0] && rivals[0].volUsd >= 15000 && slots[0] && !usedAvoid.has(slots[0].slotIso) && !bestSet.has(slots[0].slotIso)) {
    avoidWindows.push({
      slotIso: slots[0].slotIso,
      type: 'WHALE_RIVAL',
      reason: `Active whale rival ${rivals[0].ticker} holds ${fmtUsdShort(rivals[0].volUsd)} vol (${rivals[0].viewers} viewers).`
    });
  }

  // Narrative angle from real trendingMetas + recentGraduations + activeRivals + Winner DNA duration tip
  const catStats = new Map();
  for (const item of [...rivals, ...grads]) {
    const cat = item.category || 'Meme';
    const entry = catStats.get(cat) || { vol: 0, tickers: [] };
    entry.vol += Number(item.volUsd || 0);
    if (item.ticker && entry.tickers.length < 3 && !entry.tickers.includes(item.ticker)) {
      entry.tickers.push(item.ticker);
    }
    catStats.set(cat, entry);
  }
  const topCat = [...catStats.entries()].sort((a, b) => b[1].vol - a[1].vol)[0];
  const topMeta = Array.isArray(snapshot.trendingMetas) ? snapshot.trendingMetas[0] : null;
  const wd = snapshot.winnerDna;
  const dnaTip = (wd && wd.sampleSize > 0 && wd.medianStreamDurationMin > 0)
    ? ` Grad median stream: ${wd.medianStreamDurationMin}m (n=${wd.sampleSize}).`
    : '';
  const trendingAngle = topCat
    ? {
        narrative: topCat[0],
        evidence: `${topCat[1].tickers.join(', ')} leading ${topCat[0]} flow (${fmtUsdShort(topCat[1].vol)} combined vol).${dnaTip}`
      }
    : (topMeta
        ? {
            narrative: topMeta.category,
            evidence: `${topMeta.activeCount} active breakouts holding ${topMeta.volumeSharePct}% volume share (${fmtUsdShort(topMeta.volumeUsd)}).${dnaTip}`
          }
        : {
            narrative: 'No dominant meta yet',
            evidence: `No recent graduations or active rivals tracked in SQLite yet.${dnaTip}`
          });

  const brief = `${headline}. ${reasoning}`;
  return {
    source: 'deterministic',
    brief,
    summary: brief,
    verdict: brief,
    bestAngle: `${trendingAngle.narrative} — ${trendingAngle.evidence}`,
    launchNowVerdict: { action, confidence, headline, reasoning, whatNeedsToFlip },
    bestSlots,
    avoidWindows,
    trendingAngle,
    score: cur.score,
    readinessVerdict: cur.verdict,
    trimmed1hVol: Math.round(cur.trimmed1hVolUsd || 0),
    generatedAt: new Date(now).toISOString()
  };
}

function sanitizeCoPilotResponse(ai, snapshot, fallback) {
  if (!ai || typeof ai !== 'object') return null;
  const slotMap = new Map((snapshot.next24Hours || []).map(s => [s.slotIso, s]));

  const lnv = ai.launchNowVerdict || {};
  const action = VALID_ACTIONS.has(String(lnv.action || '').toUpperCase())
    ? String(lnv.action).toUpperCase()
    : fallback.launchNowVerdict.action;
  const confidence = VALID_CONFIDENCE.has(String(lnv.confidence || '').toUpperCase())
    ? String(lnv.confidence).toUpperCase()
    : fallback.launchNowVerdict.confidence;
  const headline = String(lnv.headline || '').trim();
  const reasoning = String(lnv.reasoning || '').trim();
  if (!headline || !reasoning) return null;
  const rawFlip = lnv.whatNeedsToFlip !== undefined && lnv.whatNeedsToFlip !== null
    ? String(lnv.whatNeedsToFlip).trim()
    : '';
  const whatNeedsToFlip = action === 'GO'
    ? null
    : (rawFlip && rawFlip.toLowerCase() !== 'null' ? rawFlip : fallback.launchNowVerdict.whatNeedsToFlip);

  // Enforce exact grounding + anti-trap guardrail on bestSlots
  const seenBest = new Set();
  const bestSlots = [];
  if (Array.isArray(ai.bestSlots)) {
    for (const raw of ai.bestSlots) {
      const iso = String(raw?.slotIso || '').trim();
      const slot = slotMap.get(iso);
      if (!slot || slot.outlierTrap || slot.devPumpedTrap || seenBest.has(iso)) continue;
      seenBest.add(iso);
      bestSlots.push({
        rank: bestSlots.length + 1,
        slotIso: iso,
        grade: String(raw?.grade || slot.dayAwareGrade || slot.allDaysGrade || 'C').trim(),
        confidence: VALID_CONFIDENCE.has(String(raw?.confidence || '').toUpperCase())
          ? String(raw.confidence).toUpperCase()
          : slotConfidence(slot),
        estCreatorFee: raw?.estCreatorFee ? String(raw.estCreatorFee).trim() : null,
        why: String(raw?.why || '').trim() || `Median vol ${fmtUsdShort(slot.medianVolUsd)}, ${slot.breakoutRatePct}% breakout, ${slot.graduationRatePct}% grad.`
      });
      if (bestSlots.length >= 3) break;
    }
  }
  const finalBestSlots = bestSlots.length > 0 ? bestSlots : fallback.bestSlots;

  // Enforce exact grounding on avoidWindows and always preserve real outlier traps
  const seenAvoid = new Set();
  const avoidWindows = [];
  if (Array.isArray(ai.avoidWindows)) {
    for (const raw of ai.avoidWindows) {
      const iso = String(raw?.slotIso || '').trim();
      const type = String(raw?.type || '').toUpperCase();
      if (!slotMap.has(iso) || !VALID_AVOID_TYPES.has(type) || seenAvoid.has(iso)) continue;
      const reason = String(raw?.reason || '').trim();
      if (!reason) continue;
      seenAvoid.add(iso);
      avoidWindows.push({ slotIso: iso, type, reason });
      if (avoidWindows.length >= 4) break;
    }
  }
  for (const s of snapshot.next24Hours || []) {
    if (s.devPumpedTrap && !seenAvoid.has(s.slotIso) && avoidWindows.length < 4) {
      seenAvoid.add(s.slotIso);
      avoidWindows.unshift({
        slotIso: s.slotIso,
        type: 'DEV_PUMPED',
        reason: `Dev-pumped hour — ${s.heavyDevBreakoutSharePct}% of breakouts had >1 SOL dev buys (${s.excludedHeavyDevCount} heavy excluded).`
      });
    } else if (s.outlierTrap && !seenAvoid.has(s.slotIso) && avoidWindows.length < 4) {
      seenAvoid.add(s.slotIso);
      avoidWindows.unshift({
        slotIso: s.slotIso,
        type: 'OUTLIER_TRAP',
        reason: `Single-coin outlier skews volume while score stays ${s.allDaysScore} (${s.allDaysGrade}).`
      });
    }
  }

  const ta = ai.trendingAngle || {};
  const trendingAngle = (String(ta.narrative || '').trim() && String(ta.evidence || '').trim())
    ? { narrative: String(ta.narrative).trim(), evidence: String(ta.evidence).trim() }
    : fallback.trendingAngle;

  const brief = String(ai.brief || '').trim() || `${headline}. ${reasoning}`;
  return {
    source: 'gemini',
    brief,
    summary: brief,
    verdict: brief,
    bestAngle: `${trendingAngle.narrative} — ${trendingAngle.evidence}`,
    launchNowVerdict: { action, confidence, headline, reasoning, whatNeedsToFlip },
    bestSlots: finalBestSlots,
    avoidWindows: avoidWindows.slice(0, 4),
    trendingAngle,
    score: snapshot.now.score,
    readinessVerdict: snapshot.now.verdict,
    trimmed1hVol: Math.round(snapshot.now.trimmed1hVolUsd || 0),
    generatedAt: fallback.generatedAt
  };
}

export async function getCachedOrGenerateLaunchBrief({
  solPrice = 0,
  solChange24h = 0,
  fearAndGreed = null,
  pollerStatus = 'healthy',
  lastSyncAgoSec = null,
  devCohort = 'small',
  force = false,
  apiKey = process.env.GEMINI_API_KEY,
  now = Date.now(),
  snapshotOverride = null
} = {}) {
  const cleanKey = String(apiKey || '').trim();
  const cachedRow = getAppState('ai_launch_brief');
  const hasNewSchema = Boolean(
    cachedRow?.value?.launchNowVerdict &&
    'whatNeedsToFlip' in cachedRow.value.launchNowVerdict &&
    Array.isArray(cachedRow?.value?.bestSlots)
  );
  if (hasNewSchema && cachedRow.updated_at > 0 && cachedRow.value.devCohort === devCohort) {
    const ageMs = now - cachedRow.updated_at;
    const ttl = force ? BRIEF_MANUAL_COOLDOWN_MS : BRIEF_CACHE_TTL_MS;
    if (ageMs < ttl && (cachedRow.value.source === 'gemini' || !cleanKey)) {
      return { ...cachedRow.value, cached: true };
    }
  }

  const snapshot = snapshotOverride || buildRolling24hSnapshot({
    solPrice, solChange24h, fearAndGreed, pollerStatus, lastSyncAgoSec, devCohort, now
  });
  const fallback = { ...buildDeterministicCoPilot(snapshot, now), devCohort };

  if (!cleanKey) {
    return { ...fallback, cached: false };
  }

  try {
    const prompt = [
      'You are a sharp, no-fluff quantitative Solana Pump.fun memecoin launch strategist advising a small-dev team (<= 0.5–1.0 SOL initial dev buys).',
      'Analyze the provided live rolling 24-hour UTC SQLite snapshot and return STRICT JSON matching this exact schema:',
      '{"brief":"1-2 sentence executive summary.","launchNowVerdict":{"action":"GO|CAUTION|WAIT","confidence":"HIGH|MEDIUM|LOW","headline":"Sharp 5-8 word verdict","reasoning":"1-2 sentences citing exact live metrics.","whatNeedsToFlip":"1 short concrete condition needed if WAIT/CAUTION, or null if GO"},"bestSlots":[{"rank":1,"slotIso":"exact slotIso from next24Hours","grade":"A+|A|B|C|D","confidence":"HIGH|MEDIUM|LOW","estCreatorFee":"short fee note from data or null","why":"1 concise sentence citing organic micro/small-dev score, medianVol, breakout/grad %, and Creator Fee EV."}],"avoidWindows":[{"slotIso":"exact slotIso from next24Hours","type":"DEV_PUMPED|OUTLIER_TRAP|DEAD_ZONE|HIGH_DILUTION|WHALE_RIVAL","reason":"1 concise sentence explaining the trap or risk."}],"trendingAngle":{"narrative":"short meta label from trendingMetas/recentGraduations","evidence":"1 sentence citing real live tickers/categories and Winner DNA duration tip."}}',
      'Rules:',
      '1. MICRO/SMALL-DEV PRIORITY: Prioritize windows with strong microScore (<=0.5 SOL) and smallScore (<=1.0 SOL) organic breakout rates and Creator Fee EV.',
      '2. DEV-PUMPED & ANTI-TRAP: NEVER rank any slot with devPumpedTrap=true or outlierTrap=true in bestSlots. Always put devPumpedTrap=true slots into avoidWindows with type DEV_PUMPED (e.g. "Dev-pumped hour — >50% of breakouts had >1 SOL dev buys") and outlierTrap=true slots with type OUTLIER_TRAP.',
      '3. STRICT GROUNDING: Cite exact metrics from the payload (4H/12H survival, 1H vol vs baseline, repeatDevSharePct, whale activeRivals, SOL/Fear & Greed, devBuyCoveragePct). Never invent numbers or timestamps.',
      '4. CROSS-SIGNAL VERDICT: Weigh dayAwareScore vs allDaysScore, smallScore vs microScore, 4H/12H survival, repeat-dev spam pressure, active whale rivals, and SOL/Fear & Greed together.',
      '5. ACTIONABLE PLAYBOOK: Use winnerDna (medianStreamDurationMin, creator fee ladder) and trendingMetas to suggest the strongest narrative angle + stream duration benchmark.',
      '6. Every slotIso in bestSlots (max 3) and avoidWindows (max 4) MUST come verbatim from next24Hours.',
      `Snapshot: ${JSON.stringify(snapshot)}`
    ].join('\n');

    const ai = await callGeminiJson({ apiKey: cleanKey, prompt, maxOutputTokens: 1800, timeoutMs: 15000 });
    const result = sanitizeCoPilotResponse(ai, snapshot, fallback);
    if (!result) throw new Error('Incomplete Gemini co-pilot payload');
    result.devCohort = devCohort;

    setAppState('ai_launch_brief', result, now);
    return { ...result, cached: false };
  } catch (err) {
    console.warn(`[Gemini] launch-brief failed (${getGeminiModel()}), falling back to deterministic: ${err?.message || err}`);
    return { ...fallback, cached: false };
  }
}

const META_TAG_MINT_BACKOFF_MS = 60 * 60 * 1000;
const META_TAG_429_BACKOFF_MS = 15 * 60 * 1000;
const metaTagMintBackoff = new Map();
let metaTagGlobalBackoffUntil = 0;

export async function runSmartMetaTaggingTick({
  apiKey = process.env.GEMINI_API_KEY,
  enabled = process.env.GEMINI_META_TAGGING === '1',
  limit = 3,
  now = Date.now()
} = {}) {
  if (!enabled) return { tagged: 0, skipped: 'disabled' };
  const cleanKey = String(apiKey || '').trim();
  if (!cleanKey) return { tagged: 0, skipped: 'no_api_key' };
  if (now < metaTagGlobalBackoffUntil) return { tagged: 0, skipped: 'backoff_429' };

  for (const [m, until] of metaTagMintBackoff) {
    if (now >= until) metaTagMintBackoff.delete(m);
  }
  const candidates = getCoinsNeedingAiTag(Math.max(limit * 5, 25))
    .filter(c => (metaTagMintBackoff.get(c.mint) || 0) <= now)
    .slice(0, limit);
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
      metaTagMintBackoff.delete(c.mint);
      tagged++;
    } catch (err) {
      if (metaTagMintBackoff.size >= 2000) {
        const first = metaTagMintBackoff.keys().next().value;
        if (first) metaTagMintBackoff.delete(first);
      }
      metaTagMintBackoff.set(c.mint, now + META_TAG_MINT_BACKOFF_MS);
      if (err?.status === 429 || /\bHTTP 429\b/.test(String(err?.message || ''))) {
        metaTagGlobalBackoffUntil = now + META_TAG_429_BACKOFF_MS;
        console.warn(`[Gemini] meta-tagging hit HTTP 429 (${getGeminiModel()}), pausing globally for 15m`);
        break;
      }
      console.warn(`[Gemini] meta-tagging failed (${getGeminiModel()}) for ${c.mint}: ${err?.message || err}`);
    }
  }
  return { tagged };
}
