'use strict';

// ---------- اسکن اشتراک سهام صندوق‌های اهرمی ----------
// جریان: فهرست صندوق‌ها → پرتفوی هر صندوق → جدول طبقه‌بندی نمادها → شمارش اشتراک → رتبه‌بندی

const config = require('./config');
const providers = require('./providers');
const { buildOverlap, rankOverlap, summarizeReportDates } = require('./analyze');

async function mapLimit(items, limit, worker) {
  const out = new Array(items.length);
  let index = 0;
  const concurrency = Math.max(1, Math.min(Number.isFinite(limit) && limit > 0 ? limit : items.length, items.length || 1));

  async function lane() {
    while (index < items.length) {
      const i = index++;
      try {
        out[i] = await worker(items[i], i);
      } catch (error) {
        out[i] = { error, item: items[i] };
      }
    }
  }

  await Promise.all(Array.from({ length: concurrency }, lane));
  return out;
}

function parseFundFilter() {
  const raw = process.env.FUND_FILTER;
  if (!raw) return new Set();
  return new Set(
    String(raw)
      .split(/[,;\s]+/)
      .map(s => s.trim())
      .filter(Boolean)
  );
}

// اجرای کامل یک اسکن؛ log تابع چاپگر است تا run.js و test.js بتوانند خودشان تزریق کنند
async function runScan({ log = () => {}, stateData = null } = {}) {
  const started = Date.now();
  const errors = [];

  // ۱) فهرست صندوق‌ها (بدون محدودیت تعداد صندوق‌ها مگر اینکه FUND_FILTER داده شده باشد)
  const { funds, source: fundsSource } = await providers.fetchLeveragedFunds(log);
  const fundFilter = parseFundFilter();
  const selectedFunds = fundFilter.size ? funds.filter(f => fundFilter.has(f.name)) : funds;

  if (!selectedFunds.length) {
    return {
      ok: false,
      error: fundFilter.size
        ? `هیچ صندوقی با نام‌های ${[...fundFilter].join('، ')} پیدا نشد`
        : 'هیچ صندوقی برای بررسی پیدا نشد',
      fundsCount: 0,
      errors: [],
      durationMs: Date.now() - started,
    };
  }

  log(
    `صندوق‌های بررسی‌شده (${selectedFunds.length} از منبع ${fundsSource === 'api' ? 'API' : 'فهرست ثابت'}): ` +
    selectedFunds.map(f => f.name).join('، ')
  );

  // ۲) جدول طبقه‌بندی نمادها (با کش بین اجراها) — برای حذف ETF/آپشن/اوراق/سپرده از شمارش
  let industries = null;
  try {
    const symbolsTable = await providers.fetchSymbolIndustries(stateData && stateData.symbolCache);
    industries = symbolsTable.map;
    if (symbolsTable.cached) {
      log(`طبقه‌بندی ${industries.size} نماد از کش state خوانده شد`);
    } else if (stateData) {
      stateData.symbolCache = {
        fetchedAt: new Date().toISOString(),
        map: [...industries.entries()],
      };
      log(`جدول طبقه‌بندی نمادها دریافت شد: ${industries.size} نماد`);
    }
  } catch (error) {
    const msg = `دریافت جدول طبقه‌بندی نمادها ناموفق (${error.message}) — فیلتر جایگزین بر اساس طول/کلیدواژهٔ نماد استفاده می‌شود`;
    errors.push(msg);
    log(msg);
  }

  // ۳) دریافت پرتفوی همهٔ صندوق‌های انتخاب‌شده با همزمانی کنترل‌شده
  const results = await mapLimit(selectedFunds, config.FETCH_CONCURRENCY, async (fund) => {
    const holdingsData = await providers.fetchFundHoldings(fund.id);
    return { fund, ...holdingsData };
  });

  const holdingsByFund = new Map();
  const reportDates = [];
  const fundSummary = [];

  for (const r of results) {
    const fundName = (r && r.fund && r.fund.name) || (r && r.item && r.item.name) || 'صندوق ناشناخته';
    if (r && r.error) {
      errors.push(`${fundName}: ${r.error.message}`);
      continue;
    }

    const holdings = Array.isArray(r.holdings) ? r.holdings : [];
    holdingsByFund.set(fundName, holdings);

    if (r.reportDate) reportDates.push(r.reportDate);
    fundSummary.push({
      name: fundName,
      reportDate: r.reportDate || '—',
      rows: holdings.length,
    });
  }

  if (!holdingsByFund.size) {
    return {
      ok: false,
      error: 'پرتفوی هیچ صندوقی با موفقیت دریافت نشد',
      fundsCount: 0,
      errors,
      fundSummary,
      durationMs: Date.now() - started,
    };
  }

  // ۴) محاسبهٔ اشتراک و رتبه‌بندی (اگر TOP_N <= 0 باشد، همهٔ مواردِ واجد شرایط برگردانده می‌شوند)
  const overlapMap = buildOverlap(holdingsByFund, {
    industries,
    excludeSymbols: config.EXCLUDE_SYMBOLS,
  });

  const topList = rankOverlap(overlapMap, {
    topN: config.TOP_N,
    minFunds: config.MIN_FUNDS,
  });

  const reportMonths = summarizeReportDates(reportDates);

  return {
    ok: true,
    fundsSource,
    fundsCount: holdingsByFund.size,
    overlapSize: overlapMap.size,
    topList,
    reportDates,
    reportMonths,
    fundSummary,
    errors,
    durationMs: Date.now() - started,
  };
}

module.exports = { runScan, mapLimit };