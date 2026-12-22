'use strict';

const config = require('./config');
const providers = require('./providers');
const strategy = require('./strategy');
const state = require('./state-file');
const tg = require('./telegram');

function marketSymbol(pair) {
  const normalized = String(pair || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!normalized.endsWith(config.QUOTE) || normalized.length <= config.QUOTE.length) return null;
  return normalized.slice(0, -config.QUOTE.length);
}

function bucket() {
  return { hit: 0, miss: 0, ambiguous: 0, timeout: 0 };
}

function ensureBucket(collection, key) {
  if (!collection[key]) collection[key] = bucket();
  return collection[key];
}

function ensureNestedBucket(collection, first, second) {
  if (!collection[first]) collection[first] = {};
  return ensureBucket(collection[first], second);
}

function countBucket(item) {
  return item ? (item.hit || 0) + (item.miss || 0) + (item.ambiguous || 0) : 0;
}

function updatePredStats(stats, predictionOrSymbol, status) {
  const prediction = typeof predictionOrSymbol === 'string' ? { symbol: predictionOrSymbol } : (predictionOrSymbol || {});
  if (!stats || !prediction.symbol || !['hit', 'miss', 'ambiguous', 'timeout'].includes(status)) return stats;
  stats.schema = 3;
  stats.global = stats.global || bucket();
  stats.symbols = stats.symbols || {};
  stats.setups = stats.setups || {};
  stats.regimes = stats.regimes || {};
  stats.setupRegimes = stats.setupRegimes || {};
  stats.symbolSetups = stats.symbolSetups || {};
  stats.symbolRegimes = stats.symbolRegimes || {};
  stats.symbolSetupRegimes = stats.symbolSetupRegimes || {};
  const outcome = status === 'timeout'
    ? (Number.isFinite(prediction.netReturnPct) && prediction.netReturnPct > 0 ? 'hit' : 'miss')
    : status;
  const update = item => {
    if (status === 'timeout') item.timeout = (item.timeout || 0) + 1;
    item[outcome] = (item[outcome] || 0) + 1;
  };
  update(ensureBucket(stats.symbols, prediction.symbol));
  update(stats.global);
  if (prediction.setup) {
    update(ensureBucket(stats.setups, prediction.setup));
    update(ensureNestedBucket(stats.symbolSetups, prediction.symbol, prediction.setup));
  }
  if (prediction.regime) {
    update(ensureBucket(stats.regimes, prediction.regime));
    update(ensureNestedBucket(stats.symbolRegimes, prediction.symbol, prediction.regime));
  }
  if (prediction.setup && prediction.regime) {
    const key = `${prediction.setup}|${prediction.regime}`;
    update(ensureBucket(stats.setupRegimes, key));
    update(ensureNestedBucket(stats.symbolSetupRegimes, prediction.symbol, key));
  }
  return stats;
}

function winrateData(stats, symbol, setup = null, regime = null) {
  const candidates = [];
  if (setup && regime && stats && stats.symbolSetupRegimes) candidates.push({ item: stats.symbolSetupRegimes[symbol] && stats.symbolSetupRegimes[symbol][`${setup}|${regime}`], scope: 'نماد، ستاپ و رژیم' });
  if (setup && stats && stats.symbolSetups) candidates.push({ item: stats.symbolSetups[symbol] && stats.symbolSetups[symbol][setup], scope: 'نماد و ستاپ' });
  if (regime && stats && stats.symbolRegimes) candidates.push({ item: stats.symbolRegimes[symbol] && stats.symbolRegimes[symbol][regime], scope: 'نماد و رژیم' });
  candidates.push({ item: stats && stats.symbols ? stats.symbols[symbol] : null, scope: 'نماد' });
  const usable = candidates.find(candidate => countBucket(candidate.item) >= 8);
  const selected = usable || candidates.find(candidate => countBucket(candidate.item) > 0) || { item: null, scope: null };
  const sample = selected.item;
  const sampleCount = countBucket(sample);
  if (!sample || sampleCount < 8) return { winrate: null, sampleCount, scope: selected.scope };
  const priorCandidates = [];
  if (setup && regime && stats && stats.setupRegimes) priorCandidates.push(stats.setupRegimes[`${setup}|${regime}`]);
  if (setup && stats && stats.setups) priorCandidates.push(stats.setups[setup]);
  if (regime && stats && stats.regimes) priorCandidates.push(stats.regimes[regime]);
  if (stats && stats.global) priorCandidates.push(stats.global);
  const prior = priorCandidates.find(item => countBucket(item) >= 30) || { hit: 1, miss: 1, ambiguous: 0 };
  const priorCount = countBucket(prior);
  const priorRate = priorCount ? prior.hit / priorCount : 0.5;
  const strength = 8;
  return { winrate: ((sample.hit + priorRate * strength) / (sampleCount + strength)) * 100, sampleCount, scope: selected.scope };
}

function winrateFromStats(stats, symbol, setup = null, regime = null) {
  return winrateData(stats, symbol, setup, regime).winrate;
}

function selectPredictions(scored, pendingSymbols, threshold, count, stats, nowMs = Date.now(), ttlMs = 12 * 3600 * 1000, blockedSymbols = [], regime = 'unknown', entryTtlMs = 3 * 3600 * 1000) {
  const blocked = new Set([...(pendingSymbols || []), ...(blockedSymbols || [])]);
  const eligible = [];
  const market = ['on', 'neutral', 'off', 'unknown'].includes(regime) ? regime : 'unknown';
  for (const raw of scored || []) {
    if (!raw || !raw.symbol || !raw.levels || !Number.isFinite(raw.score) || blocked.has(raw.symbol)) continue;
    const levels = raw.levels;
    const rr = levels.rr;
    if (!Number.isFinite(rr) || rr < Math.max(config.MIN_RISK_REWARD, 1.4)) continue;
    const metrics = raw.stats || {};
    const relative = metrics.relativeStrength24;
    const aligned = metrics.multiTfAligned === true;
    const rsi = metrics.rsi1;
    const dist = metrics.distFromEma20Atr;
    const volumeConfirmed = Number.isFinite(metrics.volRatio) && metrics.volRatio >= 1.25;
    if (Number.isFinite(dist) && (dist > 3.8 || dist < -2.5)) continue;
    if (Number.isFinite(rsi) && (rsi < 32 || rsi > 76)) continue;
    if (Number.isFinite(relative) && relative < -4) continue;
    let setup = raw.setup;
    if (setup === 'MIXED') {
      if (!(aligned && Number.isFinite(rsi) && rsi >= 44 && rsi <= 72 && raw.score >= 54)) continue;
      setup = 'CONFLUENCE';
    }
    if (!['BREAKOUT', 'PULLBACK', 'OVERSOLD', 'TREND_CONT', 'CONFLUENCE'].includes(setup)) continue;
    const breakoutQuality = setup === 'BREAKOUT' && volumeConfirmed && Number.isFinite(rsi) && rsi < 74;
    const pullbackQuality = setup === 'PULLBACK' && Number.isFinite(rsi) && rsi >= 40 && rsi <= 70 && (!Number.isFinite(relative) || relative >= -0.5);
    const trendQuality = setup === 'TREND_CONT' && aligned && (!Number.isFinite(metrics.adx1) || metrics.adx1 >= 18);
    const oversoldQuality = setup === 'OVERSOLD' && Number.isFinite(rsi) && rsi <= 42 && aligned;
    const quality = aligned || breakoutQuality || (pullbackQuality && Number.isFinite(relative) && relative >= 0) || trendQuality || oversoldQuality;
    let tier = null;
    if (market === 'on') {
      if (raw.score >= Math.max(66, threshold + 8) && rr >= 1.65 && quality) tier = 0;
      else if (raw.score >= Math.max(59, threshold + 1) && rr >= 1.5 && quality) tier = 1;
      else if (raw.score >= Math.max(54, threshold - 4) && rr >= 1.4 && quality && (!Number.isFinite(relative) || relative >= -1.5)) tier = 2;
      else if (raw.score >= 52 && rr >= 1.4 && aligned && Number.isFinite(relative) && relative >= 1.5 && Number.isFinite(rsi) && rsi >= 40 && rsi <= 70) tier = 3;
    } else if (market === 'neutral') {
      if (raw.score >= Math.max(67, threshold + 9) && rr >= 1.7 && aligned && (!Number.isFinite(relative) || relative >= 0)) tier = 0;
      else if (raw.score >= Math.max(60, threshold + 2) && rr >= 1.5 && quality && (!Number.isFinite(relative) || relative >= -0.5)) tier = 1;
      else if (raw.score >= Math.max(56, threshold - 2) && rr >= 1.4 && quality && (!Number.isFinite(relative) || relative >= 0)) tier = 2;
      else if (raw.score >= 54 && rr >= 1.4 && aligned && Number.isFinite(relative) && relative >= 1.5 && Number.isFinite(rsi) && rsi >= 42 && rsi <= 68) tier = 3;
    } else if (market === 'off') {
      const major = raw.symbol === 'BTC' || raw.symbol === 'ETH';
      if (major && raw.score >= 67 && rr >= 1.65 && aligned) tier = 0;
      else if (!major && raw.score >= 69 && rr >= 1.7 && aligned && Number.isFinite(relative) && relative >= 5) tier = 0;
      else if (!major && raw.score >= 65 && rr >= 1.55 && aligned && Number.isFinite(relative) && relative >= 4) tier = 1;
      else if (!major && raw.score >= 62 && rr >= 1.5 && (aligned || breakoutQuality) && Number.isFinite(relative) && relative >= 2.5 && (!Number.isFinite(rsi) || rsi <= 70)) tier = 2;
    } else {
      const major = raw.symbol === 'BTC' || raw.symbol === 'ETH';
      if (major && raw.score >= 70 && rr >= 1.7 && aligned) tier = 1;
      else if (!major && raw.score >= 68 && rr >= 1.65 && aligned && Number.isFinite(relative) && relative >= 4) tier = 1;
    }
    if (tier === null) continue;
    eligible.push({ raw, setup, tier, relative: Number.isFinite(relative) ? relative : -Infinity });
  }
  const minimum = Math.min(config.PREDICTION_MIN_COUNT, count);
  if (eligible.length < minimum && (market === 'on' || market === 'neutral')) {
    const selectedSymbols = new Set(eligible.map(item => item.raw.symbol));
    const minScore = market === 'on' ? Math.max(50, threshold - 8) : Math.max(53, threshold - 5);
    for (const raw of scored || []) {
      if (!raw || !raw.symbol || selectedSymbols.has(raw.symbol) || blocked.has(raw.symbol) || !raw.levels || !Number.isFinite(raw.score)) continue;
      const metrics = raw.stats || {};
      const relative = metrics.relativeStrength24;
      const rsi = metrics.rsi1;
      const rr = raw.levels.rr;
      const aligned = metrics.multiTfAligned === true;
      const dist = metrics.distFromEma20Atr;
      if (raw.score < minScore || !Number.isFinite(rr) || rr < 1.4) continue;
      if (Number.isFinite(rsi) && (rsi < 38 || rsi > 72)) continue;
      if (Number.isFinite(dist) && (dist < -2 || dist > 3.2)) continue;
      if (Number.isFinite(relative) && relative < (market === 'on' ? -1.5 : -0.5)) continue;
      let setup = raw.setup;
      if (setup === 'MIXED') {
        if (!(aligned && Number.isFinite(rsi) && rsi >= 44 && rsi <= 70)) continue;
        setup = 'CONFLUENCE';
      }
      if (!['BREAKOUT', 'PULLBACK', 'OVERSOLD', 'TREND_CONT', 'CONFLUENCE'].includes(setup)) continue;
      const hasConfirmation = aligned
        || (setup === 'BREAKOUT' && Number.isFinite(metrics.volRatio) && metrics.volRatio >= 1.1)
        || (setup === 'PULLBACK' && Number.isFinite(rsi) && rsi >= 40 && rsi <= 70)
        || (setup === 'TREND_CONT' && Number.isFinite(metrics.adx1) && metrics.adx1 >= 18)
        || (setup === 'OVERSOLD' && Number.isFinite(rsi) && rsi <= 42 && aligned);
      if (!hasConfirmation) continue;
      eligible.push({ raw, setup, tier: 4, relative: Number.isFinite(relative) ? relative : -Infinity });
      selectedSymbols.add(raw.symbol);
      if (eligible.length >= minimum) break;
    }
  }
  eligible.sort((a, b) => a.tier - b.tier || b.raw.score - a.raw.score || b.raw.levels.rr - a.raw.levels.rr || b.relative - a.relative);
  return eligible.slice(0, count).map(({ raw: item, setup }) => {
    const historical = winrateData(stats, item.symbol, setup, market);
    const backtest = Number.isFinite(historical.winrate) ? historical.winrate : item.score;
    return {
      symbol: item.symbol,
      setup,
      regime: market,
      entry: item.levels.entry,
      entryLow: item.levels.entryLow,
      entryHigh: item.levels.entryHigh,
      target: item.levels.target,
      targetLow: Number.isFinite(item.levels.targetLow) ? item.levels.targetLow : item.levels.target,
      targetHigh: Number.isFinite(item.levels.targetHigh) ? item.levels.targetHigh : item.levels.target,
      sl: item.levels.sl,
      atr15: item.levels.atr15,
      targetPct: item.levels.targetPct,
      slPct: item.levels.slPct,
      rr: item.levels.rr,
      score: item.score,
      backtest,
      backtestSamples: historical.sampleCount,
      winrate: historical.winrate,
      winrateN: historical.sampleCount,
      winrateScope: historical.scope,
      status: 'pending',
      entered: false,
      createdAt: nowMs,
      entryExpiresAt: nowMs + entryTtlMs,
      expiresAt: nowMs + ttlMs,
      lastEvaluatedAt: 0,
    };
  });
}

function finishPrediction(prediction, status, exitPrice = null, reason = null) {
  const finished = { ...prediction, status, completedAt: Date.now() };
  if (reason) finished.resultReason = reason;
  if (Number.isFinite(exitPrice) && Number.isFinite(prediction.entry) && prediction.entry > 0) {
    finished.exitPrice = exitPrice;
    finished.grossReturnPct = ((exitPrice / prediction.entry) - 1) * 100;
    finished.netReturnPct = finished.grossReturnPct - config.ROUND_TRIP_COST_PCT;
  }
  return finished;
}

function evaluatePredictions(tracked, candlesOf, nowMs = Date.now(), ttlMs = 24 * 3600 * 1000, priceOf = () => null, candleIntervalMs = 5 * 60 * 1000) {
  const evaluated = [];
  const stillPending = [];
  const statUpdates = [];
  for (const raw of (tracked || []).filter(item => item && item.status === 'pending')) {
    const prediction = {
      ...raw,
      entry: Number.isFinite(raw.entryHigh) ? raw.entryHigh : (Number.isFinite(raw.entry) ? raw.entry : null),
      entered: !!raw.entered,
      createdAt: Number.isFinite(raw.createdAt) ? raw.createdAt : nowMs,
      expiresAt: Number.isFinite(raw.expiresAt) ? raw.expiresAt : (Number.isFinite(raw.createdAt) ? raw.createdAt : nowMs) + ttlMs,
      entryExpiresAt: Number.isFinite(raw.entryExpiresAt) ? raw.entryExpiresAt : (Number.isFinite(raw.createdAt) ? raw.createdAt : nowMs) + config.PREDICTION_ENTRY_TTL_HOURS * 3600000,
      lastEvaluatedAt: Number.isFinite(raw.lastEvaluatedAt) ? raw.lastEvaluatedAt : 0,
    };
    if (![prediction.entry, prediction.entryLow, prediction.entryHigh, prediction.target, prediction.sl].every(Number.isFinite)) {
      evaluated.push(finishPrediction(prediction, 'unresolved', null, 'invalid_levels'));
      continue;
    }
    const candles = (candlesOf(prediction.symbol) || [])
      .filter(candle => Number.isFinite(candle.t) && candle.t >= prediction.createdAt && candle.t > prediction.lastEvaluatedAt && candle.t < prediction.expiresAt)
      .sort((a, b) => a.t - b.t);
    let completed = null;
    let lastClose = null;
    let lastCandleTime = null;
    for (const candle of candles) {
      if (![candle.o, candle.h, candle.l, candle.c].every(Number.isFinite)) continue;
      lastClose = candle.c;
      lastCandleTime = candle.t;
      const wasEntered = prediction.entered;
      const entryTouched = !wasEntered && candle.l <= prediction.entryHigh && candle.h >= prediction.entryLow;
      const entryCandle = entryTouched || (wasEntered && Number.isFinite(prediction.enteredAt) && candle.t === prediction.enteredAt);
      if (entryTouched) {
        prediction.entered = true;
        prediction.enteredAt = candle.t;
      }
      prediction.lastEvaluatedAt = candle.t;
      if (!prediction.entered) continue;
      const stopped = candle.l <= prediction.sl;
      const targeted = candle.h >= prediction.target;
      if (entryCandle && (stopped || targeted)) {
        completed = finishPrediction(prediction, 'ambiguous', null, 'entry_and_exit_within_same_candle');
        break;
      }
      if (stopped && targeted) {
        completed = finishPrediction(prediction, 'ambiguous', null, 'stop_and_target_within_same_candle');
        break;
      }
      if (stopped) {
        completed = finishPrediction(prediction, 'miss', prediction.sl);
        break;
      }
      if (targeted) {
        completed = finishPrediction(prediction, 'hit', prediction.target);
        break;
      }
    }
    if (completed) {
      evaluated.push(completed);
      if (['hit', 'miss', 'ambiguous'].includes(completed.status)) statUpdates.push(completed);
      continue;
    }
    if (!prediction.entered) {
      const latestPrice = priceOf(prediction.symbol);
      const atr = Number.isFinite(prediction.atr15) && prediction.atr15 > 0 ? prediction.atr15 : null;
      const movedAway = Number.isFinite(latestPrice) && atr && latestPrice > prediction.entryHigh + atr * 0.8;
      const invalidated = Number.isFinite(latestPrice) && latestPrice <= prediction.sl;
      if (movedAway || invalidated || nowMs >= prediction.entryExpiresAt) {
        evaluated.push(finishPrediction(prediction, 'expired', null, movedAway ? 'entry_missed_price_moved_away' : invalidated ? 'setup_invalidated_before_entry' : 'entry_window_expired'));
        continue;
      }
    }
    if (nowMs >= prediction.expiresAt) {
      if (prediction.entered) {
        const candleIsFresh = Number.isFinite(lastCandleTime) && nowMs - (lastCandleTime + candleIntervalMs) <= 30 * 60 * 1000;
        const latestPrice = priceOf(prediction.symbol);
        const fallbackPrice = candleIsFresh && Number.isFinite(lastClose) ? lastClose : latestPrice;
        if (Number.isFinite(fallbackPrice) && fallbackPrice > 0) {
          evaluated.push(finishPrediction(prediction, 'timeout', fallbackPrice));
        } else {
          evaluated.push(finishPrediction(prediction, 'unresolved', null, 'missing_exit_price'));
        }
      } else {
        evaluated.push(finishPrediction(prediction, 'expired'));
      }
      continue;
    }
    stillPending.push(prediction);
  }
  return { evaluated, stillPending, statUpdates };
}

async function runScan(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : () => {};
  const dryRun = !!opts.dryRun;
  const startedAt = Date.now();
  const result = {
    ok: false,
    durationMs: 0,
    provider: null,
    topN: 0,
    matchedPairs: 0,
    analyzed: 0,
    candidates: [],
    predictions: [],
    reviewEvaluated: [],
    pendingCount: 0,
    sent: 0,
    errors: [],
    stateBackend: state.backend(),
    telegramConfigured: !!config.TG_BOT_TOKEN,
    messages: [],
  };

  try {
    const { provider, tickers, errors: tickerErrors } = await providers.getTickers(opts.preferredProvider || null);
    result.provider = provider;
    result.errors.push(...tickerErrors);
    log(`صرافی داده: ${provider} (${tickers.length} جفت‌ارز)`);

    const coins = await providers.getTopCoins();
    if (!coins) result.errors.push('CoinGecko در دسترس نبود؛ رتبه‌بندی حجمی جایگزین شد');
    const { universe, skippedNoPair } = strategy.buildUniverse(coins, tickers);
    result.topN = coins ? coins.length : tickers.length;
    result.matchedPairs = universe.length;
    log(`universe: ${universe.length} از ${result.topN}؛ بدون جفت‌ارز: ${skippedNoPair.length}`);

    const candidates = strategy.preselectCandidates(universe);
    result.candidates = candidates.map(item => item.symbol);
    log(`کاندیدهای تحلیل عمیق (${candidates.length}): ${result.candidates.join(', ')}`);

    const btcTicker = tickers.find(item => marketSymbol(item.pair) === 'BTC') || null;
    let btc1h = null;
    let btc4h = null;
    const btcResults = await Promise.allSettled([
      providers.getKlines(provider, 'BTC', config.QUOTE, '1h', config.KLINE_1H_LIMIT),
      providers.getKlines(provider, 'BTC', config.QUOTE, '4h', config.KLINE_4H_LIMIT),
    ]);
    if (btcResults[0].status === 'fulfilled') btc1h = btcResults[0].value;
    else result.errors.push(`BTC 1h: ${btcResults[0].reason.message}`);
    if (btcResults[1].status === 'fulfilled') btc4h = btcResults[1].value;
    else result.errors.push(`BTC 4h: ${btcResults[1].reason.message}`);
    const ctx = strategy.marketRegime(btc1h, btc4h, btcTicker);
    const fng = await providers.getFearGreed();
    if (fng) ctx.fng = fng;
    result.regime = ctx.regime;
    result.fng = fng;
    result.regimeDetail = ctx.detail;
    log(`رژیم بازار: ${ctx.regime} | ${ctx.detail}`);

    const analyzed = [];
    const errorsBySymbol = [];
    const jobs = candidates.map(candidate => ({ candidate }));
    const klineResults = await providers.mapLimit(jobs, config.FETCH_CONCURRENCY, async job => {
      const data = {};
      for (const timeframe of strategy.TF) {
        const limit = timeframe === '15m' ? config.KLINE_15M_LIMIT : timeframe === '1h' ? config.KLINE_1H_LIMIT : config.KLINE_4H_LIMIT;
        data[timeframe] = await providers.getKlines(provider, job.candidate.symbol, config.QUOTE, timeframe, limit);
      }
      return data;
    });
    klineResults.forEach((entry, index) => {
      const candidate = jobs[index].candidate;
      if (!entry.ok) {
        errorsBySymbol.push(`${candidate.symbol}: ${entry.error.message}`);
        return;
      }
      try {
        const analysis = strategy.analyzeSymbol(candidate, entry.value, ctx);
        if (analysis) analyzed.push(analysis);
        else errorsBySymbol.push(`${candidate.symbol}: سطوح یا دادهٔ کافی نبود`);
      } catch (error) {
        errorsBySymbol.push(`${candidate.symbol}: ${error.message}`);
      }
    });
    result.analyzed = analyzed.length;
    result.errors.push(...errorsBySymbol.slice(0, 5));
    log(`تحلیل کامل شد: ${analyzed.length} ارز از ${candidates.length}`);

    const priceMap = new Map();
    for (const ticker of tickers) {
      const symbol = marketSymbol(ticker.pair);
      if (symbol && Number.isFinite(ticker.last) && !priceMap.has(symbol)) priceMap.set(symbol, ticker.last);
    }
    const priceOf = symbol => priceMap.get(symbol);
    const nowMs = Date.now();
    const ttlMs = config.PREDICTION_TTL_HOURS * 3600000;
    const entryTtlMs = config.PREDICTION_ENTRY_TTL_HOURS * 3600000;
    const previousPending = state.getPredictions();
    const pendingDataJobs = previousPending.map(prediction => ({ prediction }));
    const pendingDataResults = await providers.mapLimit(pendingDataJobs, config.FETCH_CONCURRENCY, async job => {
      return providers.getKlines(provider, job.prediction.symbol, config.QUOTE, '5m', config.PREDICTION_TRACK_KLINE_LIMIT);
    });
    const candleMap = new Map();
    pendingDataResults.forEach((entry, index) => {
      if (entry.ok) candleMap.set(pendingDataJobs[index].prediction.symbol, entry.value);
      else result.errors.push(`پیگیری ${pendingDataJobs[index].prediction.symbol}: ${entry.error.message}`);
    });
    const evaluation = evaluatePredictions(previousPending, symbol => candleMap.get(symbol) || [], nowMs, ttlMs, priceOf);
    const stats = state.getPredStats();
    for (const prediction of evaluation.statUpdates) updatePredStats(stats, prediction, prediction.status);
    for (const prediction of evaluation.evaluated.filter(item => item.status === 'timeout')) updatePredStats(stats, prediction, 'timeout');

    const cooldownMs = config.SYMBOL_COOLDOWN_HOURS * 3600000;
    const lastSignals = state.getLastSignals();
    for (const item of evaluation.evaluated) {
      if (item.status === 'expired' && !item.entered) delete lastSignals[item.symbol];
    }
    for (const [symbol, timestamp] of Object.entries(lastSignals)) {
      if (!Number.isFinite(timestamp) || timestamp > nowMs + 3600000 || nowMs - timestamp > 48 * 3600000) delete lastSignals[symbol];
    }
    const blockedByCooldown = Object.entries(lastSignals)
      .filter(([, timestamp]) => Number.isFinite(timestamp) && nowMs - timestamp < cooldownMs)
      .map(([symbol]) => symbol);
    const pendingSymbols = evaluation.stillPending.map(item => item.symbol);
    const threshold = config.PREDICTION_THRESHOLD;
    const newPredictions = selectPredictions(
      analyzed,
      pendingSymbols,
      threshold,
      config.PREDICTION_COUNT,
      stats,
      nowMs,
      ttlMs,
      blockedByCooldown,
      ctx.regime,
      entryTtlMs,
    );
    for (const prediction of newPredictions) lastSignals[prediction.symbol] = nowMs;

    state.setPredictions([...evaluation.stillPending, ...newPredictions]);
    state.appendPredictionHistory(evaluation.evaluated, config.PREDICTION_HISTORY_MAX);
    state.setPredStats(stats);
    state.setLastSignals(lastSignals);
    result.predictions = newPredictions;
    result.reviewEvaluated = evaluation.evaluated.map(item => `${item.symbol}:${item.status}`);
    result.pendingCount = evaluation.stillPending.length + newPredictions.length;
    result.evaluated = evaluation.evaluated;
    result.activePredictions = [...evaluation.stillPending, ...newPredictions];
    log(`نتایج: کاندید=${candidates.length}، تحلیل‌شده=${analyzed.length}، بازِ قبلی=${evaluation.stillPending.length}، در Cooldown=${blockedByCooldown.length}، رژیم=${ctx.regime}، جدید=${newPredictions.length}، باز=${result.pendingCount}، بسته‌شده=${evaluation.evaluated.length}`);

    const message = tg.buildCycleMessage({
      previous: [...state.getPredictionHistory(), ...evaluation.stillPending],
      predictions: newPredictions,
    });
    const reportRequired = config.ALWAYS_REPORT || newPredictions.length || evaluation.evaluated.length;
    if (!message.trim()) {
      result.telegramDelivered = true;
      result.reportSkipped = true;
    } else if (!dryRun && reportRequired) {
      result.reportAttempted = true;
      try {
        const sent = await tg.sendTelegram(message, null);
        result.messages.push({ symbol: '_cycle_', ok: sent.sent, reason: sent.reason, text: message });
        if (sent.sent) {
          result.sent++;
          result.telegramDelivered = true;
          if (sent.note) log(sent.note);
          if (sent.reason) result.errors.push(`Telegram partial delivery: ${sent.reason}`);
          log('گزارش چرخه به تلگرام ارسال شد');
        } else {
          result.telegramDelivered = false;
          result.errors.push(`Telegram: ${sent.reason || 'ارسال ناموفق'}`);
          log(`ارسال گزارش تلگرام ناموفق: ${sent.reason}`);
        }
      } catch (error) {
        result.telegramDelivered = false;
        result.messages.push({ symbol: '_cycle_', ok: false, reason: error.message, text: message });
        result.errors.push(`Telegram: ${error.message}`);
      }
    } else {
      result.messages.push({ symbol: '_cycle_', ok: false, reason: 'dry-run یا گزارش غیرفعال', text: message });
    }
    result.ok = dryRun || !reportRequired || result.telegramDelivered === true;
    if (!result.ok) result.error = 'گزارش این اجرا به تلگرام ارسال نشد';
  } catch (error) {
    result.ok = false;
    result.error = error.message;
    result.errors.push(error.message);
  }

  result.durationMs = Date.now() - startedAt;
  return result;
}

module.exports = {
  runScan,
  evaluatePredictions,
  selectPredictions,
  winrateFromStats,
  winrateData,
  updatePredStats,
  countBucket,
};
