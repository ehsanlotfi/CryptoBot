#!/usr/bin/env node
'use strict';
// Iran Funds Monitor v3.3 — ALL funds, shared-stock Top10, ALWAYS send. Manual run only (no cron).
// Mode A: fipiran fund portfolios (treemap list verified, 640 funds)
// Mode B (fallback, verified TSETMC endpoints): market watch -> major shareholders -> count funds per stock

<<<<<<< HEAD
const TOKEN = process.env.TG_BOT_TOKEN || '';
const CHATS = (process.env.TG_CHAT_ID || '').split(',').map(s => s.trim()).filter(Boolean);
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const log = (...a) => console.log('[bot]', new Date().toISOString(), ...a);
const FA = n => String(n).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').replace(/\u064A/g, 'ی').replace(/\u0643/g, 'ک').replace(/\u200c/g, ' ').replace(/\s+/g, ' ').trim();
const NOT_STOCK = /(صندوق|اوراق|حق تقدم|اختیار|گواهی|اجاره|تسه)/;
const NOT_EQUITY = /(اوراق|سپرده|نقد|طلا|سکه|صندوق|اختیار|اجاره|گواهی|تعهد|شاخص|درآمد ثابت|واحد|مشارکت|گزارش|هزینه|حساب)/;

async function getJSON(url, timeout = 15000) {
  for (let i = 0; i < 2; i++) {
    const c = new AbortController();
    const t = setTimeout(() => c.abort(), timeout);
    try {
      const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': UA, Referer: 'https://www.fipiran.com/', Accept: 'application/json,text/plain,*/*' } });
      if (r.status === 429 && i === 0) { await sleep(2500); continue; }
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return JSON.parse(await r.text());
    } finally { clearTimeout(t); }
  }
  throw new Error('retry exhausted');
}

function deepLists(v, out = []) {
  if (Array.isArray(v)) {
    const objs = v.filter(x => x && typeof x === 'object');
    if (objs.length) out.push(objs);
    objs.forEach(x => deepLists(x, out));
  } else if (v && typeof v === 'object') Object.values(v).forEach(x => deepLists(x, out));
  return out;
}
const bestList = (j, min = 1) => deepLists(j).filter(l => l.length >= min).sort((a, b) => b.length - a.length)[0] || [];
const flatten = r => Object.assign({}, r, ...Object.values(r).filter(o => o && typeof o === 'object' && !Array.isArray(o)));

async function pool(items, worker, size = 4) {
  let i = 0;
  const out = new Array(items.length);
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await worker(items[idx]); } catch (e) { log('pool err:', e.message); out[idx] = null; }
    }
  }));
  return out;
}

async function getFunds() {
  for (const u of [
    'https://www.fipiran.com/services/fund/treemap',
    'https://fund.fipiran.ir/api/v1/fund/treemap',
  ]) {
    try {
      const funds = bestList(await getJSON(u)).map(flatten).map(f => ({
        regNo: f.regNo || f.regno || f.fundRegNo || null,
        name: norm(f.name || f.fundName || ''),
        sym: norm(f.smallSymbolName || f.symbol || ''),
        stockPct: Number(f.stock || 0),
      })).filter(f => f.regNo && f.name);
      if (funds.length > 20) { log('funds:', funds.length, '<-', u); return funds; }
    } catch (e) { log('list fail:', u, e.message); }
  }
  return [];
}

const holdUrls = r => [
  `https://fund.fipiran.ir/api/v1/fund/assetallocation/${r}`,
  `https://fund.fipiran.ir/api/v1/fund/assetallocation?regno=${r}`,
  `https://www.fipiran.com/services/fund/assetallocation/${r}`,
  `https://www.fipiran.com/services/fund/assets?regno=${r}`,
];

async function holdingsFipiran(f, timeout = 8000, dbg = false) {
  for (const u of holdUrls(f.regNo)) {
    try {
      const eq = bestList(await getJSON(u, timeout)).map(flatten).map(r => ({
        name: norm(r.symbol || r.assetSymbol || r.lVal18AFC || r.assetName || r.name || r.title || ''),
        type: norm(r.assetType || r.type || r.assetTypeName || r.groupName || ''),
      })).filter(x => x.name.length > 1)
        .filter(x => x.type ? /سهام/.test(x.type) : !NOT_EQUITY.test(x.name))
        .map(x => x.name);
      if (eq.length) { log('holdings:', f.name, eq.length, 'stocks'); return eq; }
    } catch (e) { if (dbg) log('A fail:', f.name, u.replace('https://', '').slice(0, 50), e.message); }
  }
  return [];
}

async function scanFipiran(funds) {
  const targets = funds.filter(f => f.stockPct > 0);
  if (!targets.length) return null;
  const probe = await pool(targets.slice(0, 4), async f => ({ fund: f, eq: await holdingsFipiran(f, 8000, true) }));
  if (!probe.some(p => p && p.eq.length)) { log('mode A: no portfolio data -> fallback'); return null; }
  const rest = await pool(targets.slice(4), async f => ({ fund: f, eq: await holdingsFipiran(f, 15000) }));
  const shares = new Map();
  for (const p of probe.concat(rest)) {
    if (!p) continue;
    for (const s of new Set(p.eq)) {
      if (!shares.has(s)) shares.set(s, new Set());
      shares.get(s).add(p.fund.regNo);
    }
  }
  log('mode A done: funds', probe.concat(rest).filter(p => p && p.eq.length).length, '/', targets.length);
  return shares;
}

let shRowsSeen = 0;
const shUrls = ins => [
  `https://cdn.tsetmc.com/api/Shareholder/GetInstrumentShareHolderLast/${ins}`,
  `https://cdn.tsetmc.com/api/Shareholder/${ins}/0`,
];
function fundNameInRow(r) {
  let best = '';
  for (const v of Object.values(r)) {
    if (typeof v === 'string' && /صندوق/.test(v) && v.length > best.length) best = v;
  }
  return best ? norm(best) : '';
}
async function fundHolders(ins) {
  for (const u of shUrls(ins)) {
    try {
      const rows = bestList(await getJSON(u, 12000));
      if (rows.length) shRowsSeen += rows.length;
      const fs = new Set();
      for (const r of rows.map(flatten)) {
        const nm = fundNameInRow(r);
        if (nm) fs.add(nm);
      }
      if (fs.size) return [...fs];
    } catch (e) { /* next */ }
  }
  return [];
}

async function scanTsetmc() {
  const j = await getJSON('https://cdn.tsetmc.com/api/ClosingPrice/GetMarketWatch?market=0&industrialGroup=&showTraded=false&withBestLimits=false&hEven=0&RefID=0&paperTypes[0]=1&paperTypes[1]=2&paperTypes[2]=3&paperTypes[3]=4&paperTypes[4]=5&paperTypes[5]=6&paperTypes[6]=7&paperTypes[7]=8&paperTypes[8]=9', 30000);
  const stocks = bestList(j).map(flatten).map(r => ({
    ins: String(r.insCode || r.insId || ''),
    sym: norm(r.lVal18AFC || ''),
    name: norm(r.lVal30 || r.name || ''),
  })).filter(r => r.ins && r.sym && !NOT_STOCK.test(r.sym) && !NOT_STOCK.test(r.name));
  log('mode B: stocks', stocks.length, '| keys:', Object.keys(flatten(bestList(j)[0] || {})).slice(0, 8).join('|'));
  if (!stocks.length) throw new Error('market watch: no stocks parsed');
  const res = await pool(stocks, async s => {
    await sleep(50);
    return { sym: s.sym, fs: await fundHolders(s.ins) };
  }, 6);
  const shares = new Map();
  for (const r of res) {
    if (!r || r.fs.length < 2) continue;
    shares.set(r.sym, new Set(r.fs));
  }
  log('mode B: shareholder rows seen', shRowsSeen, '| stocks with 2+ funds', shares.size);
  if (shRowsSeen > 100 && !shares.size) throw new Error('shareholders parsed but no fund names matched — send the log');
  return shares;
}

async function send(text) {
  for (const id of CHATS) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: id, text }),
      });
      log('sent:', id, r.ok ? 'OK' : 'HTTP ' + r.status);
    } catch (e) { log('send fail:', id, e.message); }
    await sleep(300);
=======
const fs = require('fs');
const path = require('path');
const state = require('./state-file');
const { runScan } = require('./scan');

const BOT_VERSION = '4.4';
const REGIME_FA = { on: 'صعودی (ریسک‌آن)', neutral: 'خنثی', off: 'ریسک‌آف', unknown: 'نامشخص؛ سیگنال جدید متوقف است' };
const EVENT_FA = { schedule: 'زمان‌بندی‌شده', workflow_dispatch: 'دستی', push: 'push' };

function readPreferredProvider() {
  try {
    const value = fs.readFileSync(path.join(__dirname, '.state', 'provider.txt'), 'utf8').trim();
    return value || null;
  } catch (error) {
    return null;
  }
}

function writePreferredProvider(provider) {
  fs.mkdirSync(path.join(__dirname, '.state'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '.state', 'provider.txt'), String(provider));
}

async function main() {
  const runEvent = EVENT_FA[process.env.RUN_EVENT] || process.env.RUN_EVENT || 'نامشخص';
  console.log(`[bot] نسخه ${BOT_VERSION} | اجرا: ${runEvent}`);
  state.load();
  const preferred = readPreferredProvider();
  if (preferred) console.log(`[bot] صرافی ترجیحی قبلی: ${preferred}`);
  const result = await runScan({ log: (...args) => console.log('[bot]', ...args), preferredProvider: preferred });
  if (result.provider) writePreferredProvider(result.provider);
  state.save();
  console.log(`[bot] صرافی=${result.provider || '—'} | تحلیل=${result.analyzed} | پیشنهاد=${result.predictions.length} | باز=${result.pendingCount || 0} | ارسال=${result.sent}`);

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const lines = [];
    lines.push(`## CryptoBot ${BOT_VERSION}`);
    lines.push('');
    lines.push(`- زمان: ${new Date().toISOString()}`);
    lines.push(`- نوع اجرا: ${runEvent}`);
    lines.push(`- صرافی: ${result.provider || '—'}`);
    lines.push(`- ارزهای بازار: ${result.topN || 0} | جفت‌ارز معتبر: ${result.matchedPairs || 0} | تحلیل موفق: ${result.analyzed || 0}`);
    lines.push(`- رژیم BTC: ${REGIME_FA[result.regime] || result.regime || '—'}`);
    lines.push(`- پیشنهاد جدید: ${result.predictions.length} از هدف ${result.predictionTarget || 5} | کمبود: ${result.predictionShortfall || 0} | پیش‌بینی باز: ${result.pendingCount || 0} | نتیجه بسته‌شده: ${(result.evaluated || []).length}`);
    lines.push(`- ارسال تلگرام: ${result.telegramDelivered ? 'موفق' : 'ناموفق یا تنظیم‌نشده'} | مدت اجرا: ${(result.durationMs / 1000).toFixed(1)} ثانیه`);
    if (result.predictions.length) {
      lines.push('');
      lines.push('| نماد | ستاپ | امتیاز | ورود | هدف | حدضرر | R/R |');
      lines.push('|---|---|---:|---:|---:|---:|---:|');
      for (const prediction of result.predictions) {
        lines.push(`| ${prediction.symbol} | ${prediction.setup} | ${prediction.score} | ${prediction.entryLow}–${prediction.entryHigh} | ${prediction.target} | ${prediction.sl} | ${prediction.rr.toFixed(2)} |`);
      }
    }
    if (result.evaluated && result.evaluated.length) {
      lines.push('');
      lines.push('### نتایج بسته‌شده');
      for (const item of result.evaluated) lines.push(`- ${item.symbol}: ${item.status}${Number.isFinite(item.netReturnPct) ? `، بازده خالص تخمینی ${item.netReturnPct.toFixed(2)}٪` : ''}`);
    }
    if (result.errors.length) {
      lines.push('');
      lines.push('### هشدارها');
      for (const error of result.errors.slice(0, 10)) lines.push(`- ${error}`);
    }
    fs.appendFileSync(summaryPath, lines.join('\n') + '\n');
>>>>>>> parent of 68c6d3f (fix)
  }

  if (!result.ok) {
    console.error('[bot] اجرا ناموفق بود:', result.error || 'خطای نامشخص');
    process.exitCode = 1;
  }
}

<<<<<<< HEAD
(async () => {
  log('v3.3 start');
  if (!TOKEN || !CHATS.length) { log('FATAL: set TG_BOT_TOKEN / TG_CHAT_ID secrets'); process.exit(1); }
  let mode = 'A', total = 0;
  const funds = await getFunds();
  total = funds.length;
  let shares = total ? await scanFipiran(funds) : null;
  if (!shares) {
    mode = 'B';
    shares = await scanTsetmc();
    if (!total) { const s = new Set(); shares.forEach(fs => fs.forEach(n => s.add(n))); total = s.size; }
  }
  const rows = [...shares.entries()]
    .map(([sym, fs]) => ({ sym, n: fs.size }))
    .filter(r => r.n >= 2)
    .sort((a, b) => b.n - a.n || a.sym.localeCompare(b.sym, 'fa'))
    .slice(0, 10);
  log(`mode ${mode} | funds: ${total} | shared stocks: ${rows.length}`);
  let msg = `بررسی شد: ${FA(total)} صندوق${mode === 'B' ? ' (سهامداران عمده)' : ''}\n`;
  msg += rows.length
    ? rows.map(r => `${r.sym} (${FA(r.n)} صندوق)`).join('\n')
    : 'دارایی مشترکی یافت نشد';
  await send(msg);
})().catch(async e => {
  log('FATAL:', e.message);
  try { await send('خطا: ' + e.message); } catch (_) { /* ignore */ }
=======
main().catch(error => {
  console.error('[bot] خطای توقف‌کننده:', error.message);
  try {
    state.save();
  } catch (saveError) {
    console.error('[bot] ذخیرهٔ State ناموفق بود:', saveError.message);
  }
  process.exitCode = 1;
>>>>>>> parent of 68c6d3f (fix)
});
