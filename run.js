#!/usr/bin/env node
'use strict';
// Iran Funds Monitor v3.1 — scan ALL funds, shared-stock report, ALWAYS send (no dedup).

const TOKEN = process.env.TG_BOT_TOKEN || '';
const CHATS = (process.env.TG_CHAT_ID || '').split(',').map(s => s.trim()).filter(Boolean);
const FORCE = String(process.env.FORCE_RUN || '').toLowerCase() === 'true';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const log = (...a) => console.log('[bot]', new Date().toISOString(), ...a);
const FA = n => String(n).replace(/\d/g, d => '۰۱۲۳۴۵۶۷۸۹'[d]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const norm = s => String(s || '').replace(/\u064A/g, 'ی').replace(/\u0643/g, 'ک').replace(/\u200c/g, ' ').replace(/\s+/g, ' ').trim();
const NOT_EQUITY = /(اوراق|سپرده|نقد|طلا|سکه|صندوق|اختیار|اجاره|گواهی|تعهد|شاخص|درآمد ثابت|واحد|مشارکت|گزارش|هزینه|حساب)/;

async function getJSON(url, timeout = 15000) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), timeout);
  try {
    const r = await fetch(url, { signal: c.signal, headers: { 'User-Agent': UA, Referer: 'https://www.fipiran.ir/', Accept: 'application/json,text/plain,*/*' } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return JSON.parse(await r.text());
  } finally { clearTimeout(t); }
}

function deepLists(v, out = []) {
  if (Array.isArray(v)) {
    const objs = v.filter(x => x && typeof x === 'object');
    if (objs.length) out.push(objs);
    objs.forEach(x => deepLists(x, out));
  } else if (v && typeof v === 'object') {
    Object.values(v).forEach(x => deepLists(x, out));
  }
  return out;
}

function inIranSession(now = new Date()) {
  const th = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Tehran' }));
  const min = th.getHours() * 60 + th.getMinutes();
  return [6, 0, 1, 2, 3].includes(th.getDay()) && min >= 8 * 60 + 30 && min <= 12 * 60 + 30;
}

async function getFunds() {
  const srcs = [
    'https://www.fipiran.ir/api/v1/fund/all',
    'https://www.fipiran.com/api/v1/fund/all',
    'https://cdn.tsetmc.com/api/Fund/GetFunds/0',
    'https://cdn.tsetmc.com/api/Fund/GetFunds/1',
  ];
  for (const u of srcs) {
    try {
      const lists = deepLists(await getJSON(u));
      const best = lists.filter(l => l.length > 0).sort((a, b) => b.length - a.length)[0];
      const funds = (best || []).map(f => ({
        regNo: f.regNo || f.regno || f.fundRegNo || null,
        name: norm(f.fundName || f.name || f.lVal30 || ''),
        sym: norm(f.symbol || f.lVal18AFC || f.shortName || ''),
      })).filter(f => f.regNo && (f.name || f.sym));
      if (funds.length > 20) { log('fund list:', funds.length, '<-', u); return funds; }
    } catch (e) { log('list fail:', u, e.message); }
  }
  return [];
}

async function getHoldings(f) {
  const base = f.regNo;
  const urls = [
    `https://www.fipiran.ir/api/v1/fund/assetallocation/${base}`,
    `https://www.fipiran.com/api/v1/fund/assetallocation/${base}`,
    `https://fundengine.fipiran.ir/api/v1/fund/assetallocation/${base}`,
  ];
  for (const u of urls) {
    try {
      const lists = deepLists(await getJSON(u, 12000));
      const rows = lists.filter(l => l.length > 0).sort((a, b) => b.length - a.length)[0] || [];
      const eq = rows.map(r => ({
        name: norm(r.symbol || r.assetSymbol || r.lVal18AFC || r.assetName || r.name || ''),
        type: norm(r.assetType || r.type || r.assetTypeName || ''),
      }))
        .filter(x => x.name.length > 1)
        .filter(x => x.type ? /سهام/.test(x.type) : !NOT_EQUITY.test(x.name))
        .map(x => x.name);
      if (eq.length) { log('holdings:', f.name || f.sym, eq.length, 'stocks'); return eq; }
    } catch (e) { log('hold fail:', f.name || f.sym, u.slice(0, 55), e.message); }
  }
  return [];
}

async function pool(items, worker, size = 4) {
  let i = 0;
  const out = new Array(items.length);
  await Promise.all(Array.from({ length: size }, async () => {
    while (i < items.length) {
      const idx = i++;
      try { out[idx] = await worker(items[idx]); } catch (e) { log('pool err', e.message); out[idx] = []; }
    }
  }));
  return out;
}

async function send(text) {
  if (!TOKEN || !CHATS.length) { log('missing TG secrets'); return; }
  for (const id of CHATS) {
    try {
      const r = await fetch(`https://api.telegram.org/bot${TOKEN}/sendMessage`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: id, text }),
      });
      log('sent:', id, r.ok ? 'OK' : 'HTTP ' + r.status);
    } catch (e) { log('send fail:', id, e.message); }
    await sleep(300);
  }
}

(async () => {
  log('v3.1 start');
  if (!TOKEN || !CHATS.length) { log('FATAL: set TG_BOT_TOKEN / TG_CHAT_ID secrets'); process.exit(1); }
  if (!FORCE && !inIranSession()) { log('outside Iran trading session (Sat-Wed 08:30-12:30) — skip'); return; }
  const funds = await getFunds();
  const shares = new Map();
  let checked = 0;
  const results = await pool(funds, async (f) => {
    await sleep(100);
    return { fund: f, eq: await getHoldings(f) };
  });
  for (const { fund, eq } of results) {
    if (eq.length) checked++;
    for (const s of new Set(eq)) {
      if (!shares.has(s)) shares.set(s, new Set());
      shares.get(s).add(fund.regNo);
    }
  }
  const rows = [...shares.entries()]
    .map(([sym, fs]) => ({ sym, n: fs.size }))
    .filter(r => r.n >= 2)
    .sort((a, b) => b.n - a.n || a.sym.localeCompare(b.sym, 'fa'))
    .slice(0, 10);
  log('checked:', checked, '/', funds.length, '| shared stocks:', rows.length);
  let msg = `بررسی شد: ${FA(funds.length)} صندوق\n`;
  msg += rows.length
    ? rows.map(r => `${r.sym} (${FA(r.n)} صندوق)`).join('\n')
    : (checked ? 'دارایی مشترکی یافت نشد' : 'دریافت داده صندوق‌ها ناموفق بود');
  await send(msg);
})().catch(async e => {
  log('FATAL:', e.message);
  try { await send('خطا: ' + e.message); } catch (_) { /* ignore */ }
});
