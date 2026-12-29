'use strict';

function str(name, def) {
  const value = process.env[name];
  if (value === undefined || value === '') return def;
  return String(value).trim();
}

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

function strList(name, def) {
  const value = str(name, '');
  if (!value) return def;
  return value.split(/[,;\s]+/).map(s => s.trim()).filter(Boolean);
}

const DEFAULT_FUNDBASE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk3ODkxMzA5LCJleHAiOjIxMTMyNTEzMDl9.P9ZolofYpkWwTkngIgQk3Lfc54cYhH03CVhgkQ2JH5E';

const DEFAULT_LEVERAGED_CATEGORY_ID = '26eb984b-7ce0-4837-9e95-db0a68b83594';

const config = {
  TG_BOT_TOKEN: str('TG_BOT_TOKEN', ''),
  TG_CHAT_ID: str('TG_CHAT_ID', ''),

  FUNDBASE_URL: str('FUNDBASE_URL', 'https://api.fundbase.ir/rest/v1'),
  FUNDBASE_API_KEY: str('FUNDBASE_API_KEY', DEFAULT_FUNDBASE_KEY),
  LEVERAGED_CATEGORY_ID: str('LEVERAGED_CATEGORY_ID', DEFAULT_LEVERAGED_CATEGORY_ID),

  // بررسی بدون محدودیت صندوق‌ها و خروجی
  UNLIMITED_FUNDS: bool('UNLIMITED_FUNDS', true),
  MAX_FUNDS: num('MAX_FUNDS', 0),
  TOP_N: num('TOP_N', 0), // 0 = بدون محدودیت تعداد نهایی
  MIN_FUNDS: num('MIN_FUNDS', 1),
  MIN_WEIGHT_PCT: num('MIN_WEIGHT_PCT', 0),
  SHOW_WEIGHT: bool('SHOW_WEIGHT', false),
  EXCLUDE_SYMBOLS: strList('EXCLUDE_SYMBOLS', []),

  // همیشه پیام بفرست حتی اگر گزارش تکراری باشد
  SEND_IF_UNCHANGED: bool('SEND_IF_UNCHANGED', true),
  HEARTBEAT_HOURS: num('HEARTBEAT_HOURS', 24),
  SKIP_MARKET_CLOSED: bool('SKIP_MARKET_CLOSED', false),

  // شبکه و صفحه‌بندی نامحدود
  HTTP_TIMEOUT_MS: num('HTTP_TIMEOUT_MS', 15000),
  HTTP_RETRIES: num('HTTP_RETRIES', 3),
  FETCH_CONCURRENCY: num('FETCH_CONCURRENCY', 3),
  SYMBOLS_TTL_HOURS: num('SYMBOLS_TTL_HOURS', 24),
  MAX_PAGES: num('MAX_PAGES', 0), // 0 = نامحدود
};

module.exports = config;