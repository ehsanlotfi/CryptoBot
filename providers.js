'use strict';

// ---------- دریافت داده از سرویس fundbase (منبع گزارش‌های ماهانهٔ صندوق‌ها) ----------
// سه منبع داده در همین سرویس استفاده می‌شود:
//   1) funds                     → فهرست صندوق‌های دستهٔ «سهامی اهرمی»
//   2) fund_portfolio_holdings   → سهام هر صندوق + وزن + تاریخ گزارش ماهانه
//   3) unique_portfolio_symbols  → طبقه‌بندی نمادها (برای حذف ETF/آپشن/اوراق/سپرده)

const config = require('./config');

const HEADERS = () => ({
  apikey: config.FUNDBASE_API_KEY,
  Authorization: `Bearer ${config.FUNDBASE_API_KEY}`,
  Accept: 'application/json',
});

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function getJson(url, { timeoutMs = config.HTTP_TIMEOUT_MS, retries = config.HTTP_RETRIES } = {}) {
  let lastError = null;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { headers: HEADERS(), signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { json = null; }
      if (!res.ok) {
        const detail = (json && (json.message || json.hint)) || text.slice(0, 120);
        // 404/400 خطای منطقی است؛ تلاش مجدد فایده ندارد ولی برای خطاهای گذرا (5xx/429) بله
        if (res.status === 400 || res.status === 404) {
          throw new Error(`HTTP ${res.status} از ${new URL(url).pathname}: ${detail}`);
        }
        throw new Error(`HTTP ${res.status}: ${detail}`);
      }
      if (!Array.isArray(json)) throw new Error('پاسخ JSON آرایه نبود');
      return json;
    } catch (error) {
      lastError = error;
      if (attempt < retries) await sleep(700 * attempt);
    }
  }
  throw lastError || new Error('دریافت ناموفق');
}

// صفحه‌بندی کامل PostgREST (بیشینهٔ پیش‌فرض سرویس ممکن است ۱۰۰۰ ردیف باشد)
async function getJsonPaged(table, query, { timeoutMs, retries, pageSize = 1000, maxPages = config.MAX_PAGES } = {}) {
  const out = [];
  const limitPages = Number.isFinite(maxPages) && maxPages > 0 ? maxPages : Infinity;
  for (let page = 0; page < limitPages; page++) {
    const offset = page * pageSize;
    const url = `${config.FUNDBASE_URL}/${table}?${query}${query ? '&' : ''}limit=${pageSize}&offset=${offset}`;
    const rows = await getJson(url, { timeoutMs, retries });
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

// ---------- فهرست صندوق‌های اهرمی ----------
// از جدول funds بر اساس دستهٔ «در سهام-سهامی اهرمی»؛ اگر سرویس جواب نداد، فهرست ثابت پایین استفاده می‌شود.
const FALLBACK_FUNDS = [
  { id: '61ea4c20-f594-4ace-a589-2c0322cda0b3', name: 'اهرم' },
  { id: '753fe94f-04ca-4229-b1d6-5182ee62a95e', name: 'بیدار' },
  { id: '67f19c4f-cb25-4afd-ad7a-d62d233055c5', name: 'پیشران' },
  { id: '4c0ffe51-7ef7-44dc-917b-c1d0d374a856', name: 'توان' },
  { id: '7c1e5cb2-9340-42cc-85ab-2da8f47d9dbc', name: 'جهش' },
  { id: '23d7f9e6-bafd-46de-989f-8697b7321deb', name: 'دوایکس' },
  { id: '9456988f-2f9b-4243-ac5c-9cc0514c618f', name: 'شتاب' },
  { id: '62956af4-a9fc-4bc6-b95c-0cd16adc6050', name: 'موج' },
  { id: '8763928c-b766-4284-83ea-13fe31af2bea', name: 'نارنج اهرم' },
];

async function fetchLeveragedFunds(log = () => {}) {
  try {
    const query = `category_id=eq.${encodeURIComponent(config.LEVERAGED_CATEGORY_ID)}&select=id,name,slug&order=name.asc`;
    const rows = await getJsonPaged('funds', query);
    const funds = rows.filter(r => r && r.id && r.name).map(r => ({ id: r.id, name: String(r.name).trim() }));
    if (!funds.length) throw new Error('فهرست صندوق‌های اهرمی خالی برگشت');
    return { funds, source: 'api' };
  } catch (error) {
    log(`دریافت فهرست صندوق‌ها از API ناموفق بود (${error.message}) — فهرست ثابت ۹ صندوق اهرمی استفاده می‌شود`);
    return { funds: FALLBACK_FUNDS.slice(), source: 'fallback' };
  }
}

// ---------- جدول طبقه‌بندی نمادها (برای حذف ابزارهای غیرسهامی) ----------
// جدول unique_portfolio_symbols همهٔ نمادهای دیده‌شده در پرتفوی صندوق‌ها را با «صنعت» تمیز دارد؛
// ETFها «صندوق سرمایه گذاری قابل معامله»، آپشن‌ها «اختیار…»، اوراق‌ها «اوراق…» و سهام عادی صنعت واقعی می‌گیرند
// (هلدینگ‌ها و شرکت‌های سرمایه‌گذاری و سهام فرابورسی هم داخلش هستند).
async function fetchSymbolIndustries(stateCache) {
  // کش در state بین اجراها (TTL از config) — جدول حدود ۲۰۰۰ ردیف است
  const ttlMs = config.SYMBOLS_TTL_HOURS * 3600 * 1000;
  if (stateCache && stateCache.fetchedAt && (Date.now() - new Date(stateCache.fetchedAt).getTime()) < ttlMs && stateCache.map) {
    return { map: new Map(stateCache.map), cached: true };
  }
  const rows = await getJsonPaged('unique_portfolio_symbols', 'select=symbol,industry', { pageSize: 1000, maxPages: 5 });
  const map = new Map();
  for (const r of rows) {
    if (!r || !r.symbol) continue;
    map.set(String(r.symbol).trim(), String(r.industry || '').trim());
  }
  if (!map.size) throw new Error('جدول طبقه‌بندی نمادها خالی برگشت');
  return { map, cached: false };
}

// ---------- پرتفوی (ترکیب سهام) هر صندوق ----------
// آخرین «گزارش ماهانهٔ عملکرد» صندوق از جدول fund_portfolio_holdings.
// ردیف‌ها به ترتیب نزولی تاریخ می‌آیند؛ ما فقط ردیف‌های آخرین تاریخ گزارش را نگه می‌داریم.
async function fetchFundHoldings(fundId, { timeoutMs, retries } = {}) {
  const query = `fund_id=eq.${encodeURIComponent(fundId)}&select=symbol,industry,weight_pct,current_value,report_date&order=report_date.desc`;
  const rows = await getJsonPaged('fund_portfolio_holdings', query, { timeoutMs, retries, pageSize: 1000, maxPages: 3 });
  if (!rows.length) return { reportDate: null, holdings: [] };
  const reportDate = rows[0].report_date;
  const holdings = rows
    .filter(r => r.report_date === reportDate && r.symbol && String(r.symbol).trim())
    .map(r => ({
      symbol: String(r.symbol).trim(),
      weightPct: Number(r.weight_pct) || 0,
      currentValue: Number(r.current_value) || 0,
      industry: r.industry || '',
    }));
  return { reportDate, holdings };
}

module.exports = { getJson, getJsonPaged, fetchLeveragedFunds, fetchSymbolIndustries, fetchFundHoldings, FALLBACK_FUNDS };
