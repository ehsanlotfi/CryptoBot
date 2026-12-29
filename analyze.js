'use strict';

const config = require('./config');

const NON_STOCK_INDUSTRY_RULES = [
  'صندوق سرمایه گذاری قابل معامله',
  'اختیار',
  'اوراق',
  'گواهی',
];

function stripTextMarks(value) {
  return String(value || '').replace(/[\u200b-\u200f\u202a-\u202e]/g, '');
}

function isNonStockInstrument(symbol, industry) {
  const cleanSymbol = stripTextMarks(symbol);
  const ind = stripTextMarks(industry);
  if (NON_STOCK_INDUSTRY_RULES.some(rule => ind.includes(rule))) return true;
  if (ind === 'سپرده بانکی' || ind === 'طلا' || ind === 'نقره') return true;
  if (!ind) {
    if (cleanSymbol.length > 15) return true;
    const symbolKeywords = ['اختیار', 'گواهی', 'اوراق', 'حق تقدم', 'حقتقدم', 'سپرده', 'شمش', 'سکه', 'دانش'];
    if (symbolKeywords.some(kw => cleanSymbol.includes(kw))) return true;
  }
  return false;
}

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

function buildOverlap(holdingsByFund, { industries, excludeSymbols = [] } = {}) {
  const excludes = new Set(excludeSymbols.map(s => String(s).trim()));
  const bySymbol = new Map();
  for (const [fundName, rows] of holdingsByFund.entries()) {
    const seen = new Set();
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

function rankOverlap(overlapMap, { topN = config.TOP_N, minFunds = config.MIN_FUNDS } = {}) {
  const list = [...overlapMap.values()]
    .filter(e => e.count >= Math.max(1, minFunds))
    .sort((a, b) => (b.count - a.count) || (b.totalWeight - a.totalWeight) || a.symbol.localeCompare(b.symbol, 'fa'));
  if (!Number.isFinite(topN) || topN <= 0) return list;
  return list.slice(0, topN);
}

const JALALI_MONTHS = ['فروردین', 'اردیبهشت', 'خرداد', 'تیر', 'مرداد', 'شهریور', 'مهر', 'آبان', 'آذر', 'دی', 'بهمن', 'اسفند'];

function parseReportDate(reportDate) {
  const match = /^(\d{3,4})[\/-](\d{1,2})$/.exec(String(reportDate || '').trim());
  if (!match) return null;
  const year = match[1];
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) return null;
  return { year, monthIndex, label: `${JALALI_MONTHS[monthIndex]} ${year}` };
}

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
    else parts.push(`${names.length} ماه ${year}`);
  }
  return parts.join(' و ');
}

module.exports = {
  filterStockRows,
  buildOverlap,
  rankOverlap,
  parseReportDate,
  summarizeReportDates,
  JALALI_MONTHS,
  isNonStockInstrument,
  stripTextMarks,
  NON_STOCK_INDUSTRY_RULES,
};