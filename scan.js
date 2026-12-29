'use strict';

// ---------- اسکن اشتراک سهام صندوق‌های اهرمی ----------
// جریان: فهرست صندوق‌ها → پرتفوی هر صندوق → وایت‌لیست نمادها → شمارش اشتراک → رتبه‌بندی

const config = require('./config');
const providers = require('./providers');
const { buildOverlap, rankOverlap, summarizeReportDates } = require('./analyze');

async function mapLimit(items, limit, worker) {
  const out = new Array(items.length);
  let index = 0;
  async function lane() {
    while (index < items.length) {
      const i = index++;
      out[i] = await worker(items[i], i).catch(error => ({ error }));
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  return out;
}

// اجرای کامل یک اسکن؛ log تابع چاپگر است تا run.js و test.js بتوانند خودشان تزریق کنند
async function runScan({ log = () => {}, stateData = null } = {}) {
  const started = Date.now();
  const errors = [];

  // ۱) فهرست صندوق‌های اهرمی
  const { funds, source: fundsSource } = await providers.fetchLeveragedFunds(log);
  const fundFilter = new Set(process.env.FUND_FILTER ? String(process.env.FUND_FILTER).split(/[,;\s]+/).map(s => s.trim()).filter(Boolean) : []);
  const selectedFunds = fundFilter.size ? funds.filter(f => fundFilter.has(f.name)) : funds;
  if (!selectedFunds.length) {
    return { ok: false, error: `هیچ صندوقی با نام‌های ${[...fundFilter].join('، ')} پیدا نشد`, fundsCount: 0, errors: [] };
  }
  log(`صندوق‌های اهرمی (${selectedFunds.length} از منبع ${fundsSource === 'api' ? 'API' : 'فهرست ثابت'}): ${selectedFunds.map(f => f.name).join('، ')}`);

  // ۲) جدول طبقه‌بندی نمادها (با کش بین اجراها) — برای حذف ETF/آپشن/اوراق/سپرده از شمارش
  let industries = null;
  try {
    const symbolsTable = await providers.fetchSymbolIndustries(stateData && stateData.symbolCache);
    industries = symbolsTable.map;
    if (symbolsTable.cached) log(`طبقه‌بندی ${industries.size} نماد از کش state خوانده شد`);
    else {
      stateData.symbolCache = { fetchedAt: new Date().toISOString(), map: [...industries.entries()] };
      log(`جدول طبقه‌بندی نمادها دریافت شد: ${industries.size} نماد`);
    }
  } catch (error) {
    errors.push(`دریافت جدول طبقه‌بندی نمادها ناموفق (${error.message}) — فیلتر جایگزین بر اساس طول/کلیدواژهٔ نماد استفاده می‌شود`);
    log(errors[errors.length - 1]);
  }

  // ۳) پرتفوی هر صندوق (همزمان با محدودیت concurrency)
  const results = await mapLimit(selectedFunds, config.FETCH_CONCURRENCY, async (fund) => {
    const h = await providers.fetchFundHoldings(fund.id);
    return { fund, ...h };
  });

  const holdingsByFund = new Map();
  const reportDates = [];
  const fundSummary = [];
  for (const r of results) {
    if (r.error) {
      errors.push(`${r.fund.name}: ${r.error.message}`);
      log(`⚠️ پرتفوی ${r.fund.name} دریافت نشد: ${r.error.message}`);
      continue;
    }
    if (!r.holdings.length) {
      errors.push(`${r.fund.name}: هیچ گزارش پرتفویی یافت نشد`);
      log(`⚠️ ${r.fund.name}: گزارشی نیست`);
      continue;
    }
    holdingsByFund.set(r.fund.name, r.holdings);
    reportDates.push(r.reportDate);
    fundSummary.push({ name: r.fund.name, reportDate: r.reportDate, rows: r.holdings.length });
    log(`✅ ${r.fund.name} — گزارش ${r.reportDate} — ${r.holdings.length} ردیف`);
  }

  if (holdingsByFund.size < 2) {
    return {
      ok: false,
      error: `پرتفوی حداقل دو صندوق لازم است؛ فقط ${holdingsByFund.size} صندوق داده داشت`,
      fundsCount: selectedFunds.length,
      fundSummary,
      errors,
    };
  }

  // ۴) شمارش اشتراک و رتبه‌بندی
  const overlap = buildOverlap(holdingsByFund, { industries, excludeSymbols: config.EXCLUDE_SYMBOLS });
  const topList = rankOverlap(overlap, { topN: config.TOP_N, minFunds: config.MIN_FUNDS });
  const reportMonths = summarizeReportDates(reportDates);

  log(`اشتراک‌ها: ${overlap.size} نماد مشترک | بالای ${config.MIN_FUNDS} صندوق: ${[...overlap.values()].filter(e => e.count >= config.MIN_FUNDS).length} نماد | لیست برتر: ${topList.length} سهم`);

  return {
    ok: true,
    topList,
    overlapSize: overlap.size,
    fundsCount: holdingsByFund.size,
    fundSummary,
    reportMonths,
    reportDates,
    errors,
    durationMs: Date.now() - started,
  };
}

module.exports = { runScan, mapLimit };
