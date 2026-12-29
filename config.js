'use strict';

// ---------- تنظیمات بات از متغیرهای محیطی (Env) ----------
// همهٔ مقادیر پیش‌فرض منطقی دارند؛ در GitHub Actions فقط دو Secret لازم است:
//   TG_BOT_TOKEN و TG_CHAT_ID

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

// کلید عمومی (anon) سرویس دادهٔ fundbase — این کلید از باندل عمومی وب‌سایت استخراج شده
// و برای استفادهٔ عمومی طراحی شده؛ در صورت تغییر از متغیر FUNDBASE_API_KEY قابل عوض‌کردن است.
const DEFAULT_FUNDBASE_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJyb2xlIjoiYW5vbiIsImlzcyI6InN1cGFiYXNlIiwiaWF0IjoxNzk3ODkxMzA5LCJleHAiOjIxMTMyNTEzMDl9.P9ZolofYpkWwTkngIgQk3Lfc54cYhH03CVhgkQ2JH5E';

// شناسهٔ دستهٔ «در سهام - سهامی اهرمی» در جدول categories همان سرویس
const DEFAULT_LEVERAGED_CATEGORY_ID = '26eb984b-7ce0-4837-9e95-db0a68b83594';

const config = {
  // تلگرام
  TG_BOT_TOKEN: str('TG_BOT_TOKEN', ''),
  TG_CHAT_ID: str('TG_CHAT_ID', ''),

  // منبع داده (PostgREST / Supabase)
  FUNDBASE_URL: str('FUNDBASE_URL', 'https://api.fundbase.ir/rest/v1'),
  FUNDBASE_API_KEY: str('FUNDBASE_API_KEY', DEFAULT_FUNDBASE_KEY),
  LEVERAGED_CATEGORY_ID: str('LEVERAGED_CATEGORY_ID', DEFAULT_LEVERAGED_CATEGORY_ID),

  // منطق خروجی
  TOP_N: num('TOP_N', 10),                 // فقط ۱۰ سهم برتر
  MIN_FUNDS: num('MIN_FUNDS', 2),          // حداقل تعداد صندوقِ نگهدارنده تا سهم در لیست بیاید
  MIN_WEIGHT_PCT: num('MIN_WEIGHT_PCT', 0),// حداقل وزن سهم در پرتفوی صندوق (درصد) — 0 یعنی همهٔ ردیف‌ها
  SHOW_WEIGHT: bool('SHOW_WEIGHT', false), // 1 = وزن کل سهم هم در پیام تلگرام بیاید
  EXCLUDE_SYMBOLS: strList('EXCLUDE_SYMBOLS', []), // حذف دستی نمادها (با کاما)

  // ارسال پیام
  SEND_IF_UNCHANGED: bool('SEND_IF_UNCHANGED', false), // 1 = حتی اگر لیست عوض نشده هم هر بار پیام بده
  HEARTBEAT_HOURS: num('HEARTBEAT_HOURS', 24),          // هر چند ساعت یک پیام «بات زنده است» وقتی لیست ثابت است
  SKIP_MARKET_CLOSED: bool('SKIP_MARKET_CLOSED', false),// 1 = خارج از ساعات معاملهٔ بورس اجرا نکن

  // شبکه
  HTTP_TIMEOUT_MS: num('HTTP_TIMEOUT_MS', 15000),
  HTTP_RETRIES: num('HTTP_RETRIES', 3),
  FETCH_CONCURRENCY: num('FETCH_CONCURRENCY', 3),
  SYMBOLS_TTL_HOURS: num('SYMBOLS_TTL_HOURS', 24), // طول عمر کش جدول طبقه‌بندی نمادها
};

module.exports = config;
