'use strict';

const assert = require('assert');
const I = require('./indicators');
const strategy = require('./strategy');
const telegram = require('./telegram');
const providers = require('./providers');
const { evaluatePredictions, selectPredictions, winrateFromStats, winrateData, updatePredStats, countBucket } = require('./scan');
const stateFile = require('./state-file');

function approx(actual, expected, tolerance = 1e-6) {
  return Math.abs(actual - expected) <= tolerance;
}

function makeCandle(time, open, high, low, close, volume = 100) {
  return { t: time, o: open, h: high, l: low, c: close, v: volume };
}

function makeTrend(length, direction = 1) {
  return Array.from({ length }, (_, index) => {
    const close = 100 + direction * index * 0.5;
    return makeCandle(index * 900000, close - direction * 0.1, close + 0.5, close - 0.5, close, 100 + index);
  });
}

{
  const values = Array.from({ length: 30 }, (_, index) => index + 1);
  const result = I.sma(values, 5);
  assert.strictEqual(result[3], null);
  assert.ok(approx(result[4], 3));
  assert.ok(approx(result[29], 28));
}

{
  const result = I.ema(Array(50).fill(100), 10);
  assert.ok(approx(result[9], 100));
  assert.ok(approx(result[49], 100));
}

{
  const rising = Array.from({ length: 40 }, (_, index) => 100 + index);
  const falling = Array.from({ length: 40 }, (_, index) => 100 - index);
  assert.ok(approx(I.lastNonNull(I.rsi(rising, 14)), 100));
  assert.ok(approx(I.lastNonNull(I.rsi(falling, 14)), 0));
}

{
  const candles = Array.from({ length: 30 }, () => makeCandle(0, 100, 110, 90, 105, 10));
  assert.ok(approx(I.atr(candles, 14), 20));
}

{
  const rising = makeTrend(100, 1);
  const falling = makeTrend(100, -1);
  assert.ok(I.adx(rising, 14).adx > 25);
  assert.ok(I.adx(falling, 14).adx > 25);
}

{
  const candles = Array.from({ length: 40 }, (_, index) => makeCandle(index, 100, 106, 94, 102 + Math.sin(index) * 5, 10));
  const values = I.stoch(candles);
  for (const value of values.k) if (value !== null) assert.ok(value >= 0 && value <= 100);
}

{
  const divergenceData = [
    makeCandle(0, 10, 10.2, 9.8, 10),
    makeCandle(1, 10, 10.5, 9.5, 9.7),
    makeCandle(2, 9.7, 10.6, 9.6, 10.5),
  ];
  const info = I.candleInfo(divergenceData);
  assert.ok(info.patterns.includes('bullish_engulfing'));
  assert.ok(info.closePos > 0.5);
}

{
  const short = makeTrend(100, 1);
  assert.strictEqual(strategy.marketRegime(short, short).regime, 'unknown');
  const up1h = makeTrend(250, 1);
  const up4h = makeTrend(100, 1);
  const down1h = makeTrend(250, -1);
  const down4h = makeTrend(100, -1);
  assert.strictEqual(strategy.marketRegime(up1h, up4h).regime, 'on');
  assert.strictEqual(strategy.marketRegime(down1h, down4h).regime, 'off');
}

{
  const candles = Array.from({ length: 210 }, (_, index) => makeCandle(index * 900000, 100, 100.5, 99.5, 100.1, 100));
  candles[175].h = 105;
  const levels = strategy.buildLevels15m({ '15m': candles }, 100.1);
  assert.ok(levels);
  assert.strictEqual(levels.entry, levels.entryHigh);
  assert.ok(levels.sl < levels.entryLow);
  assert.ok(levels.target > levels.entryHigh);
  assert.ok(levels.rr >= 1.8);
  assert.strictEqual(strategy.buildLevels15m({ '15m': candles }, 103), null);
  const nearResistance = Array.from({ length: 210 }, (_, index) => makeCandle(index * 900000, 100, 100.5, 99.5, 100.1, 100));
  nearResistance[175].h = 100.8;
  const pullbackLevels = strategy.buildLevels15m({ '15m': nearResistance }, 100.1);
  assert.ok(pullbackLevels);
  assert.ok(pullbackLevels.entryHigh < 100.1);
  assert.ok(pullbackLevels.sl < pullbackLevels.entryLow);
  assert.ok(pullbackLevels.target > pullbackLevels.entryHigh);
  assert.ok(pullbackLevels.rr >= strategy.S15.minRR);
}

{
  const start = Date.UTC(2026, 0, 1);
  const prediction = {
    symbol: 'AAA',
    setup: 'PULLBACK',
    regime: 'on',
    entry: 100,
    entryLow: 99,
    entryHigh: 100,
    target: 102,
    sl: 98,
    status: 'pending',
    createdAt: start - 900000,
    expiresAt: start + 3600000,
  };
  const candles = [
    makeCandle(start, 100.5, 101, 99.5, 100.5),
    makeCandle(start + 900000, 100.5, 103, 99.5, 102.5),
  ];
  const result = evaluatePredictions([prediction], () => candles, start + 1800000, 3600000);
  assert.strictEqual(result.evaluated[0].status, 'hit');
  assert.strictEqual(result.statUpdates.length, 1);
}

{
  const start = Date.UTC(2026, 1, 1);
  const prediction = {
    symbol: 'BBB', entry: 100, entryLow: 99, entryHigh: 100, target: 102, sl: 98,
    status: 'pending', createdAt: start - 900000, expiresAt: start + 3600000,
  };
  const candles = [makeCandle(start, 100, 102, 97, 98.5)];
  const result = evaluatePredictions([prediction], () => candles, start + 900000, 3600000);
  assert.strictEqual(result.evaluated[0].status, 'ambiguous');
  assert.strictEqual(result.statUpdates[0].status, 'ambiguous');
}

{
  const start = Date.UTC(2026, 2, 1);
  const prediction = {
    symbol: 'CCC', entry: 100, entryLow: 99, entryHigh: 100, target: 102, sl: 98,
    status: 'pending', entered: true, enteredAt: start - 900000,
    createdAt: start - 1800000, expiresAt: start + 3600000,
  };
  const candles = [makeCandle(start, 100, 103, 97, 101)];
  const result = evaluatePredictions([prediction], () => candles, start + 900000, 3600000);
  assert.strictEqual(result.evaluated[0].status, 'ambiguous');
}

{
  const start = Date.UTC(2026, 3, 1);
  const unfilled = {
    symbol: 'DDD', entry: 100, entryLow: 99, entryHigh: 100, target: 102, sl: 98,
    status: 'pending', createdAt: start - 900000, expiresAt: start,
  };
  const result = evaluatePredictions([unfilled], () => [], start + 1, 3600000);
  assert.strictEqual(result.evaluated[0].status, 'expired');
  assert.strictEqual(result.statUpdates.length, 0);
}

{
  const start = Date.UTC(2026, 4, 1);
  const active = {
    symbol: 'EEE', entry: 100, entryLow: 99, entryHigh: 100, target: 102, sl: 98,
    status: 'pending', entered: true, createdAt: start - 3600000, expiresAt: start,
  };
  const result = evaluatePredictions([active], () => [], start + 1, 3600000, () => 101);
  assert.strictEqual(result.evaluated[0].status, 'timeout');
  assert.ok(approx(result.evaluated[0].netReturnPct, 0.7));
  assert.strictEqual(result.statUpdates.length, 0);
}

{
  const start = Date.UTC(2026, 8, 1);
  const active = {
    symbol: 'NO_PRICE', entry: 100, entryLow: 99, entryHigh: 100, target: 102, sl: 98,
    status: 'pending', entered: true, createdAt: start - 3600000, expiresAt: start,
  };
  const result = evaluatePredictions([active], () => [], start + 1, 3600000, () => null);
  assert.strictEqual(result.evaluated[0].status, 'unresolved');
  assert.strictEqual(result.statUpdates.length, 0);
}

{
  const start = Date.UTC(2026, 5, 1);
  const prediction = {
    symbol: 'FFF', entry: 100, entryLow: 99, entryHigh: 100, target: 102, sl: 98,
    status: 'pending', createdAt: start + 60000, expiresAt: start + 3600000,
  };
  const candleBeforeCreation = [makeCandle(start, 100, 103, 97, 101)];
  const result = evaluatePredictions([prediction], () => candleBeforeCreation, start + 900000, 3600000);
  assert.strictEqual(result.evaluated.length, 0);
  assert.strictEqual(result.stillPending.length, 1);
}

{
  let stats = {};
  for (let index = 0; index < 7; index++) updatePredStats(stats, { symbol: 'GGG', setup: 'PULLBACK', regime: 'on' }, 'hit');
  assert.strictEqual(winrateFromStats(stats, 'GGG', 'PULLBACK', 'on'), null);
  updatePredStats(stats, { symbol: 'GGG', setup: 'PULLBACK', regime: 'on' }, 'miss');
  assert.ok(approx(winrateFromStats(stats, 'GGG', 'PULLBACK', 'on'), 68.75));
  assert.strictEqual(stats.global.hit, 7);
  assert.strictEqual(stats.global.miss, 1);
  assert.strictEqual(winrateData(stats, 'GGG', 'PULLBACK', 'on').sampleCount, 8);
  assert.strictEqual(winrateData(stats, 'GGG', 'PULLBACK', 'on').scope, 'نماد، ستاپ و رژیم');
  updatePredStats(stats, { symbol: 'GGG', setup: 'PULLBACK', regime: 'on', netReturnPct: 0.4 }, 'timeout');
  assert.strictEqual(stats.global.timeout, 1);
  assert.strictEqual(stats.global.hit, 8);
  assert.strictEqual(countBucket(stats.global), 9);
  const negativeTimeout = { symbol: 'GGG', setup: 'PULLBACK', regime: 'on', netReturnPct: -0.5 };
  updatePredStats(stats, negativeTimeout, 'timeout');
  assert.strictEqual(stats.global.miss, 2);
}

{
  const base = {
    symbol: 'AAA',
    score: 80,
    setup: 'PULLBACK',
    stats: { multiTfAligned: true, relativeStrength24: 2, rsi1: 58 },
    levels: { entry: 100, entryLow: 99, entryHigh: 100, target: 104, sl: 98, rr: 2, targetPct: 4, slPct: -2 },
  };
  assert.strictEqual(selectPredictions([base], [], 64, 4, {}, Date.now(), 43200000, [], 'on').length, 1);
  const mixed = { ...base, setup: 'MIXED', score: 80 };
  assert.strictEqual(selectPredictions([mixed], [], 64, 4, {}, Date.now(), 43200000, [], 'on')[0].setup, 'CONFLUENCE');
  assert.strictEqual(selectPredictions([{ ...base, score: 78 }], [], 64, 4, {}, Date.now(), 43200000, [], 'neutral').length, 1);
  assert.strictEqual(selectPredictions([{ ...base, symbol: 'ALT', stats: { multiTfAligned: true, relativeStrength24: 2, rsi1: 58 } }], [], 64, 4, {}, Date.now(), 43200000, [], 'off').length, 1);
  assert.strictEqual(selectPredictions([{ ...base, symbol: 'BTC', score: 90, stats: { multiTfAligned: true, relativeStrength24: 0, rsi1: 58 } }], [], 64, 4, {}, Date.now(), 43200000, [], 'off').length, 1);
  assert.strictEqual(selectPredictions([base], [], 64, 4, {}, Date.now(), 43200000, [], 'unknown').length, 1);
  const fallback = { ...base, symbol: 'FALLBACK', score: 59, setup: 'PULLBACK', levels: { ...base.levels, rr: 1.45 } };
  assert.strictEqual(selectPredictions([fallback], [], 64, 4, {}, Date.now(), 43200000, [], 'on').length, 1);
  const fallbackTwo = { ...fallback, symbol: 'FALLBACK_TWO', score: 58 };
  assert.strictEqual(selectPredictions([base, fallback, fallbackTwo], [], 64, 4, {}, Date.now(), 43200000, [], 'on').length, 3);
  const riskOff = { ...base, symbol: 'RELATIVE', score: 80, stats: { multiTfAligned: true, relativeStrength24: 4, rsi1: 58 } };
  assert.strictEqual(selectPredictions([riskOff], [], 64, 4, {}, Date.now(), 43200000, [], 'off').length, 1);
  assert.strictEqual(selectPredictions([{ ...riskOff, symbol: 'RELATIVE_TWO', score: 63, stats: { multiTfAligned: true, relativeStrength24: 3, rsi1: 58 } }], [], 58, 4, {}, Date.now(), 43200000, [], 'off').length, 1);
}

{
  const text = telegram.buildCycleMessage({
    previous: [
      { symbol: 'BTC', status: 'hit', createdAt: 300 },
      { symbol: 'HINT', status: 'pending', createdAt: 200 },
      { symbol: 'SOL', status: 'miss', createdAt: 100 },
      { symbol: 'OLD', status: 'expired', createdAt: 50 },
    ],
    predictions: [{ symbol: 'XRP', score: 72, backtest: 72, entryLow: 1.2221, entryHigh: 1.2345, target: 12.2221, sl: 1.101 }],
  });
  assert.strictEqual(text, 'BTC | Hit\nHINT | Pending\nSOL | Miss\n\nXRP | 72% | 1.2221-1.2345 | 12.2221 | 1.101');
  assert.strictEqual(telegram.buildCycleMessage({ previous: [], predictions: [] }), '');

  const threeCurrent = telegram.buildCycleMessage({
    previous: [
      { symbol: 'BTC', status: 'hit', createdAt: 300 },
      { symbol: 'HINT', status: 'pending', createdAt: 200 },
      { symbol: 'SOL', status: 'miss', createdAt: 100 },
    ],
    predictions: [
      { symbol: 'XRP', backtest: 72, entryLow: 1.2221, entryHigh: 1.2345, target: 12.2221, sl: 1.101 },
      { symbol: 'HITE', backtest: 68, entryLow: 1.2221, entryHigh: 1.2345, target: 12.2221, sl: 1.101 },
      { symbol: 'VVV', backtest: 65, entryLow: 1.2221, entryHigh: 1.2345, target: 12.2221, sl: 1.101 },
    ],
  });
  assert.strictEqual(threeCurrent, 'BTC | Hit\nHINT | Pending\nSOL | Miss\n\nXRP | 72% | 1.2221-1.2345 | 12.2221 | 1.101\nHITE | 68% | 1.2221-1.2345 | 12.2221 | 1.101\nVVV | 65% | 1.2221-1.2345 | 12.2221 | 1.101');
}


{
  const migrated = stateFile.normalizeStats({ BTC: { hit: 12, miss: 9 }, ETH: { hit: 4, miss: 7 } });
  assert.strictEqual(migrated.schema, 3);
  assert.strictEqual(migrated.symbols.BTC, undefined);
  assert.deepStrictEqual(migrated.legacySymbols.BTC, { hit: 12, miss: 9 });
  assert.strictEqual(migrated.global.hit, 0);
  assert.strictEqual(migrated.global.miss, 0);
}

{
  const candidates = [0, 1, 2, 3].map(index => ({
    symbol: `FRESH${index}`,
    score: 53 + index,
    setup: 'PULLBACK',
    stats: { multiTfAligned: false, relativeStrength24: 0.5, rsi1: 56, distFromEma20Atr: 0.5 },
    levels: { entry: 100, entryLow: 99, entryHigh: 100, target: 103, sl: 98, rr: 1.5, atr15: 1 },
  }));
  const selected = selectPredictions(candidates, [], 58, 4, {}, Date.now(), 8 * 3600000, [], 'neutral');
  assert.ok(selected.length >= 3);
  assert.ok(selected.every(item => item.entryExpiresAt > item.createdAt));
}

{
  const now = Date.now();
  const oldPending = {
    symbol: 'STALE', entry: 100, entryLow: 99, entryHigh: 100, target: 104, sl: 97,
    atr15: 1, status: 'pending', entered: false, createdAt: now - 4 * 3600000,
    entryExpiresAt: now - 3600000, expiresAt: now + 4 * 3600000,
  };
  const result = evaluatePredictions([oldPending], () => [], now, 8 * 3600000, () => 101);
  assert.strictEqual(result.evaluated[0].status, 'expired');
  assert.strictEqual(result.stillPending.length, 0);
}


{
  const candidates = Array.from({ length: 8 }, (_, index) => ({
    symbol: `MIN${index}`,
    score: 50 + index,
    setup: 'PULLBACK',
    stats: { multiTfAligned: true, relativeStrength24: 1 + index * 0.1, rsi1: 54 + index, distFromEma20Atr: 0.4, volRatio: 1.1, adx1: 22 },
    levels: { entry: 100, entryLow: 99.5, entryHigh: 100, target: 103, sl: 98, rr: 1.5, atr15: 1 },
  }));
  for (const regime of ['on', 'neutral', 'off', 'unknown']) {
    const selected = selectPredictions(candidates, [], 52, 5, {}, Date.now(), 6 * 3600000, [], regime, 3600000);
    assert.strictEqual(selected.length, 5);
    assert.strictEqual(new Set(selected.map(item => item.symbol)).size, 5);
  }
}

{
  const candidates = Array.from({ length: 5 }, (_, index) => ({
    symbol: `MSG${index}`,
    backtest: 60 + index,
    entryLow: 1.1,
    entryHigh: 1.2,
    target: 1.5,
    sl: 1.0,
  }));
  const message = telegram.buildCycleMessage({ previous: [{ symbol: 'BTC', status: 'pending', createdAt: 1 }], predictions: candidates });
  assert.strictEqual(message.split('\n\n')[1].split('\n').length, 5);
  assert.ok(message.startsWith('BTC | Pending\n\nMSG0 | 60%'));
}

assert.strictEqual(providers.INTERVAL_SEC['5m'], 300);
{
  const ordered = providers.cleanRows([
    makeCandle(3000, 3, 4, 2, 3.5),
    makeCandle(1000, 1, 2, 0.5, 1.5),
    makeCandle(2000, 2, 3, 1, 2.5),
    makeCandle(2000, 2, 3, 1, 2.6),
  ]);
  assert.deepStrictEqual(ordered.map(item => item.t), [1000, 2000, 3000]);
  assert.strictEqual(ordered[1].c, 2.6);
}
{
  const start = Date.UTC(2026, 6, 1);
  const prediction = {
    symbol: 'MISS', entry: 100, entryLow: 99, entryHigh: 100, target: 103, sl: 98,
    status: 'pending', entered: true, enteredAt: start - 300000,
    createdAt: start - 600000, expiresAt: start + 3600000, lastEvaluatedAt: start - 300000,
  };
  const result = evaluatePredictions([prediction], () => [makeCandle(start, 100, 101, 97, 98)], start + 300000);
  assert.strictEqual(result.evaluated[0].status, 'miss');
}
{
  const start = Date.UTC(2026, 7, 1);
  const prediction = {
    symbol: 'AMB', entry: 100, entryLow: 99, entryHigh: 100, target: 102, sl: 98,
    status: 'pending', createdAt: start - 600000, expiresAt: start + 3600000,
  };
  const result = evaluatePredictions([prediction], () => [makeCandle(start, 100.5, 103, 99.5, 102.5)], start + 300000);
  assert.strictEqual(result.evaluated[0].status, 'ambiguous');
}
console.log('تمام آزمون‌های محاسبات، رژیم بازار، سطوح، انتخاب حداقل پنج نامزد، پایش ۵ دقیقه‌ای و قالب دو‌بخشی تلگرام با موفقیت پاس شدند.');
