'use strict';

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

async function runScan({ log = () => {}, stateData = null } = {}) {
  const started = Date.now();
  const errors = [];

  // ۱) دریافت همهٔ صندوق‌ها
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

  // ۲) جدول طبقه‌بندی نمادها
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
    const msg = `دریافت جدول طبقه‌بندی نمادها ناموفق (${error.message}) — فیلتر جایگزین استفاده می‌شود`;
    errors.push(msg);
    log(msg);
  }

  // ۳) دریافت پرتفوی همهٔ صندوق‌ها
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
      log(`❌ ${fundName} — ${r.error.message}`);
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
    log(`✅ ${fundName} — گزارش ${r.reportDate || '—'} — ${holdings.length} ردیف`);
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

  // ۴) شمارش اشتراک و انتخاب ۱۰ سهم برتر
  const overlapMap = buildOverlap(holdingsByFund, {
    industries,
    excludeSymbols: config.EXCLUDE_SYMBOLS,
  });

  const topList = rankOverlap(overlapMap, {
    topN: config.TOP_N,
    minFunds: config.MIN_FUNDS,
  });

  const reportMonths = summarizeReportDates(reportDates);

  log(`اشتراک‌ها: ${overlapMap.size} نماد مشترک | لیست برتر: ${topList.length} سهم`);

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