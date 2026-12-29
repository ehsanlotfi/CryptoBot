'use strict';

// ---------- منطق اشتراک سهام صندوق‌های اهرمی (توابع خالص — بدون شبکه) ----------
// ورودی: پرتفوی هر صندوق { نام صندوق: [{symbol, weightPct, ...}] }
// خروجی: سهام مرتب‌شده بر اساس «تعداد صندوق‌هایی که آن سهم را دارند» و سپس وزن کل

const config = require('./config');

// ---------- فیلتر ابزارهای غیرسهامی (توابع خالص) ----------
// جدول unique_portfolio_symbols برای هر نمادِ پرتفوی‌ها یک «صنعت» تمیز دارد؛
// ابزارهای غیرسهام در آن صنعت‌های ویژه دارند که با همین قواعد تشخیص داده می‌شوند:
//   ETF → «صندوق سرمایه گذاری قابل معامله»، آپشن → «اختیار…»، اوراق/گواهی/حق تقدم،
//   سپرده بانکی، شمش/گواهی طلا و نقره.
const NON_STOCK_INDUSTRY_RULES = [
  'صندوق سرمایه گذاری قابل معامله', // ETF
  'اختیار',   // اختیارخ / اختیارف / اختیارت (با یا بدون کاراکتر RTL)
  'اوراق',    // اوراق تامین مالی، اوراق حق تقدم …
  'گواهی',    // گواهی سپرده کالا
];

// کاراکترهای کنترل جهت متن (RTL mark و…) را حذف می‌کند تا مقایسه رشته درست باشد
function stripTextMarks(value) {
  return String(value || '').replace(/[\u200b-\u200f\u202a-\u202e]/g, '');
}

function isNonStockInstrument(symbol, industry) {
  const cleanSymbol = stripTextMarks(symbol);
  const ind = stripTextMarks(industry);
  if (NON_STOCK_INDUSTRY_RULES.some(rule => ind.includes(rule))) return true;
  if (ind === 'سپرده بانکی' || ind === 'طلا' || ind === 'نقره') return true;
  if (!ind) {
    // نماد ناشناخته در جدول طبقه‌بندی (مثلاً ابزار تازه): هیوریستیک بر اساس خودِ نماد
    if (cleanSymbol.length > 15) return true;
    const symbolKeywords = ['اختیار', 'گواهی', 'اوراق', 'حق تقدم', 'حقتقدم', 'سپرده', 'شمش', 'سکه', 'دانش'];
    if (symbolKeywords.some(kw => cleanSymbol.includes(kw))) return true;
  }
  return false;
}

// فیلتر ردیف‌های پرتفوی:
//   الف) اگر جدول طبقه‌بندی موجود باشد: صنعت هر نماد چک می‌شود و نمادهای ناشناخته با هیوریستیک.
//   ب) اگر جدول در دسترس نیست: فقط هیوریستیک (نمادهای توصیفی طولانی و کلیدواژه‌دار).
function filterStockRows(rows, { industries } = {}) {
  const out = [];
  for (const row of rows) {
    const symbol = stripTextMarks(row.symbol).trim();
    if (!symbol) continue;
    if (Number.isFinite(config.MIN_WEIGHT_PCT) && row.weightPct < config.MIN_WEIGHT_PCT) continue;
    if (industries && industries.size) {
      if (isNonStockInstrument(symbol, industries.get(symbol) || '')) continue;
    } else {
      if (isNonStockInstrument(symbol, '')) continue;
    }
    out.push({ ...row, symbol });
  }
  return out;
}

// شمارش اشتراک: هر نماد در چند صندوق است + وزن کل
function buildOverlap(holdingsByFund, { industries, excludeSymbols = [] } = {}) {
  const excludes = new Set(excludeSymbols.map(s => String(s).trim()));
  const bySymbol = new Map();
  for (const [fundName, rows] of holdingsByFund.entries()) {
    const seen = new Set(); // هر صندوق برای هر نماد فقط یک‌بار بشمارد
    for (const row of filterStockRows(rows, { industries })) {
      const symbol = row.symbol;
      if (excludes.has(symbol)) continue;
      if (seen.has(symbol)) continue;
      seen.add(symbol);
      if (!bySymbol.has(symbol)) {
        bySymbol.set(symbol, { symbol, count: 0, totalWeight: 0, funds: [] });
      }
      const entry = bySymbol.get(symbol);
      entry.count += 1;
      entry.totalWeight += row.weightPct || 0;
      entry.funds.push(fundName);
    }
  }
  return bySymbol;
}

// رتبه‌بندی: تعداد صندوق نزولی → وزن کل نزولی → نماد (برای قطعی‌بودن ترتیب)
function rankOverlap(overlapMap, { topN = config.TOP_N, minFunds = config.MIN_FUNDS } = {}) {
  const list = [...overlapMap.values()]
    .filter(e => e.count >= Math.max(1, minFunds))
    .sort((a, b) => (b.count - a.count) || (b.totalWeight - a.totalWeight) || a.symbol.localeCompare(b.symbol, 'fa'));
  if (!Number.isFinite(topN) || topN <= 0) return list;
  return list.slice(0, topN);
}

// ---------- تاریخ گزارش شمسی ----------
const JALALI_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];

// "1405/08" → { year: '1405', monthIndex: 7, label: 'آبان 1405' }
function parseReportDate(reportDate) {
  const match = /^(\d{3,4})[\/-](\d{1,2})$/.exec(String(reportDate || '').trim());
  if (!match) return null;
  const year = match[1];
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) return null;
  return { year, monthIndex, label: `${JALALI_MONTHS[monthIndex]} ${year}` };
}

// خلاصهٔ تاریخ‌های گزارش چند صندوق: «آبان 1405» یا «آبان و آذر 1405»
function summarizeReportDates(reportDates) {
  const parsed = reportDates.map(parseReportDate).filter(Boolean);
  if (!parsed.length) return null;
  const byYear = new Map();
  for (const p of parsed) {
    if (!byYear.has(p.year)) byYear.set(p.year, new Set());
    byYear.get(p.year).add(p.monthIndex);
  }
  const parts = [];
  for (const [year, months] of [...byYear.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const names = [...months].sort((a, b) => a - b).map(m => JALALI_MONTHS[m]);
    if (names.length <= 3) parts.push(names.join(' و ') + ' ' + year);
    else parts.push(`${names.length} ماه 1405`);
  }
  return parts.join(' و ');
}

module.exports = { filterStockRows, buildOverlap, rankOverlap, parseReportDate, summarizeReportDates, JALALI_MONTHS, isNonStockInstrument, stripTextMarks, NON_STOCK_INDUSTRY_RULES };
