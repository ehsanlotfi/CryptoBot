'use strict';

// تنظیمات مرکزی — همه مقادیر از Environment Variables قابل تغییر هستند
function num(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? n : def;
}
function bool(name, def) {
  const v = process.env[name];
  if (v === undefined || v === '') return def;
  return !['0', 'false', 'no', 'off'].includes(String(v).toLowerCase());
}

const config = {
  // تلگرام
  TG_BOT_TOKEN: process.env.TG_BOT_TOKEN || '',
  // چند آی‌دی با کاما: 123456789,-1001234567890 — گروه‌ها با عدد منفی؛ خالی = کشف خودکار
  TG_CHAT_ID: process.env.TG_CHAT_ID || '',

  // امنیت
  CRON_SECRET: process.env.CRON_SECRET || '',

  // universe و اسکن
  TOP_N: num('TOP_N', 100),
  QUOTE: (process.env.QUOTE || 'USDT').toUpperCase(),
  CANDIDATES_LIMIT: num('CANDIDATES_LIMIT', 18),
  MIN_QUOTE_VOLUME_USD: num('MIN_QUOTE_VOLUME_USD', 3e6),
  PROVIDER: (process.env.PROVIDER || 'auto').toLowerCase(),

  // آستانه‌های سیگنال (قدیمی — در جریان جدید «دو باکس» استفاده نمی‌شوند)
  SIGNAL_THRESHOLD: num('SIGNAL_THRESHOLD', 70),
  NEAR_THRESHOLD: num('NEAR_THRESHOLD', 60),
  MAX_SIGNALS_PER_RUN: num('MAX_SIGNALS_PER_RUN', 5),
  SEND_NEAR: bool('SEND_NEAR', true),
  NEAR_MAX_ITEMS: num('NEAR_MAX_ITEMS', 6),
  ALWAYS_REPORT: bool('ALWAYS_REPORT', true),

  // پیش‌بینی‌ها (دو باکس تلگرام) — winrate هدف 50%
  PREDICTION_THRESHOLD: num('PREDICTION_THRESHOLD', 50),     // امتیاز >= 50 → پیش‌بینی
  PREDICTION_COUNT: num('PREDICTION_COUNT', 5),              // حداکثر ۵ پیش‌بینی در هر اجرا
  PREDICTION_MAX_TRACKED: num('PREDICTION_MAX_TRACKED', 15), // سقف pendingهای نگهداری‌شده
  PREDICTION_TTL_HOURS: num('PREDICTION_TTL_HOURS', 24),     // افق هر پیش‌بینی؛ بعد از آن Miss (منقضی) می‌شود

  // جلوگیری از تکرار
  COOLDOWN_HOURS: num('COOLDOWN_HOURS', 4),
  NEAR_COOLDOWN_HOURS: num('NEAR_COOLDOWN_HOURS', 6),

  // شبکه
  HTTP_TIMEOUT_MS: num('HTTP_TIMEOUT_MS', 9000),
  FETCH_CONCURRENCY: num('FETCH_CONCURRENCY', 4), // کم تا رانر گیت‌هاب محدودیت نرخ (429) صرافی‌ها را نگیرد

  // تعداد کندل برای هر تایم‌فریم
  KLINE_15M_LIMIT: num('KLINE_15M_LIMIT', 200),
  KLINE_1H_LIMIT: num('KLINE_1H_LIMIT', 300),
  KLINE_4H_LIMIT: num('KLINE_4H_LIMIT', 200),
};

module.exports = config;
