'use strict';

function num(name, def) {
  const value = process.env[name];
  if (value === undefined || value === '') return def;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : def;
}

function bool(name, def) {
  const value = process.env[name];
  if (value === undefined || value === '') return def;
  return !['0', 'false', 'no', 'off'].includes(String(value).toLowerCase());
}

const config = {
  TG_BOT_TOKEN: process.env.TG_BOT_TOKEN || '',
  TG_CHAT_ID: process.env.TG_CHAT_ID || '',
  COINGECKO_API_KEY: process.env.COINGECKO_API_KEY || '',
  TOP_N: num('TOP_N', 100),
  QUOTE: (process.env.QUOTE || 'USDT').toUpperCase(),
  CANDIDATES_LIMIT: num('CANDIDATES_LIMIT', 18),
  MIN_QUOTE_VOLUME_USD: num('MIN_QUOTE_VOLUME_USD', 5000000),
  PROVIDER: (process.env.PROVIDER || 'auto').toLowerCase(),
  SIGNAL_THRESHOLD: num('SIGNAL_THRESHOLD', 72),
  NEAR_THRESHOLD: num('NEAR_THRESHOLD', 62),
  PREDICTION_THRESHOLD: num('PREDICTION_THRESHOLD', 72),
  PREDICTION_COUNT: num('PREDICTION_COUNT', 4),
  PREDICTION_TTL_HOURS: num('PREDICTION_TTL_HOURS', 24),
  PREDICTION_TRACK_KLINE_LIMIT: num('PREDICTION_TRACK_KLINE_LIMIT', 400),
  PREDICTION_HISTORY_MAX: num('PREDICTION_HISTORY_MAX', 2000),
  SYMBOL_COOLDOWN_HOURS: num('SYMBOL_COOLDOWN_HOURS', 6),
  MIN_RISK_REWARD: num('MIN_RISK_REWARD', 1.8),
  MIN_SCORE_NEUTRAL_BONUS: num('MIN_SCORE_NEUTRAL_BONUS', 7),
  ALWAYS_REPORT: bool('ALWAYS_REPORT', true),
  HTTP_TIMEOUT_MS: num('HTTP_TIMEOUT_MS', 10000),
  FETCH_CONCURRENCY: num('FETCH_CONCURRENCY', 3),
  KLINE_15M_LIMIT: num('KLINE_15M_LIMIT', 200),
  KLINE_1H_LIMIT: num('KLINE_1H_LIMIT', 750),
  KLINE_4H_LIMIT: num('KLINE_4H_LIMIT', 220),
  ROUND_TRIP_COST_PCT: num('ROUND_TRIP_COST_PCT', 0.3),
};

module.exports = config;
