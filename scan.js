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

function selectPredictions(scored, pendingSymbols, threshold, count, stats, nowMs = Date.now(), ttlMs = 24 * 3600 * 1000, blockedSymbols = [], regime = 'unknown') {
  const blocked = new Set([...(pendingSymbols || []), ...(blockedSymbols || [])]);
  const dynamicThreshold = threshold + (regime === 'neutral' ? config.MIN_SCORE_NEUTRAL_BONUS : 0);
  return (scored || [])
    .filter(item => {
      if (!item || !item.symbol || !item.levels || !Number.isFinite(item.score)) return false;
      if (item.score < dynamicThreshold || item.setup === 'MIXED' || blocked.has(item.symbol)) return false;
      if (!Number.isFinite(item.levels.rr) || item.levels.rr < config.MIN_RISK_REWARD) return false;
      if (regime === 'unknown' || regime === 'off') return false;
      return true;
    })
    .sort((a, b) => b.score - a.score || b.levels.rr - a.levels.rr)
    .slice(0, count)
    .map(item => {
      const historical = winrateData(stats, item.symbol, item.setup, regime);
      return {
        symbol: item.symbol,
        setup: item.setup,
        regime,
        entry: item.levels.entry,
        entryLow: item.levels.entryLow,
        entryHigh: item.levels.entryHigh,
        target: item.levels.target,
        targetPct: item.levels.targetPct,
        sl: item.levels.sl,
        slPct: item.levels.slPct,
        rr: item.levels.rr,
        score: item.score,
        winrate: historical.winrate,
        winrateN: historical.sampleCount,
        winrateScope: historical.scope,
        status: 'pending',
        entered: false,
        createdAt: nowMs,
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
    log(`نتایج: جدید=${newPredictions.length}، باز=${result.pendingCount}، بسته‌شده=${evaluation.evaluated.length}`);

    const message = tg.buildCycleMessage({
      timestamp: new Date(nowMs).toISOString(),
      provider,
      topN: result.topN,
      matchedPairs: result.matchedPairs,
      analyzed: result.analyzed,
      regime: ctx.regime,
      regimeDetail: ctx.detail,
      fng,
      predictions: newPredictions,
      evaluated: evaluation.evaluated,
      pending: [...evaluation.stillPending, ...newPredictions],
      errors: result.errors,
    });
    const reportRequired = config.ALWAYS_REPORT || newPredictions.length || evaluation.evaluated.length;
    if (!dryRun && reportRequired) {
      result.reportAttempted = true;
      try {
        const sent = await tg.sendTelegram(message, 'HTML');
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
