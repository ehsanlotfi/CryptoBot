'use strict';

// ---------- لایهٔ داده ----------
// CoinGecko برای «۱۰۰ ارز برتر از نظر مارکت‌کپ»
// + زنجیرهٔ fallback بین صرافی‌ها: binance → bybit → okx → gate → kucoin
// هر صرافی که تیکرهایش را بدهد، برای کندل‌ها هم همان استفاده می‌شود.

const config = require('./config');

const INTERVAL_SEC = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400 };
const PROVIDER_ORDER = ['binance', 'bybit', 'okx', 'gate', 'kucoin'];
const TF = ['15m', '1h', '4h'];

let memoryProvider = null; // صرافی موفقِ قبلی در همین نمونهٔ اجرا
let memoryDeadProviders = []; // صرافی‌هایی که در همین اجرا خطا داده‌اند

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function jfetch(url, opts = {}, timeout = config.HTTP_TIMEOUT_MS) {
  // تلاش مجدد روی 429/5xx با backoff — رانرهای گیت‌هاب گاهی محدودیت نرخ صرافی‌ها را می‌گیرند
  let lastErr = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetch(url, {
        ...opts,
        signal: ctl.signal,
        headers: { accept: 'application/json', ...(opts.headers || {}) },
      });
      if (res.ok) return await res.json();
      lastErr = new Error(`HTTP ${res.status}`);
      lastErr.status = res.status;
      const ra = Number(res.headers.get('retry-after'));
      if (Number.isFinite(ra) && ra > 0) lastErr.retryAfterMs = Math.min(ra * 1000, 5000);
    } catch (e) {
      lastErr = e;
    } finally {
      clearTimeout(timer);
    }
    const retryable = lastErr && (lastErr.status === 429 || (lastErr.status >= 500 && lastErr.status < 600) || !lastErr.status);
    if (!retryable || attempt === 3) throw lastErr;
    await sleep(lastErr.retryAfterMs || 1200 * attempt);
  }
  throw lastErr;
}

// ---------- CoinGecko: ۱۰۰ ارز برتر مارکت‌کپ ----------
async function getTopCoins() {
  const headers = config.COINGECKO_API_KEY ? { 'x-cg-demo-api-key': config.COINGECKO_API_KEY } : {};
  const url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${config.TOP_N}&page=1&sparkline=false`;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const data = await jfetch(url, { headers });
      if (!Array.isArray(data) || !data.length) throw new Error('پاسخ خالی CoinGecko');
      return data.map(x => ({
        symbol: String(x.symbol || '').toUpperCase(),
        id: String(x.id || ''),
        name: x.name,
        mcap: Number(x.market_cap),
        price: Number(x.current_price),
        chg24: Number(x.price_change_percentage_24h),
        rank: x.market_cap_rank,
      })).filter(c => c.symbol && !c.symbol.includes('-'));
    } catch (e) {
      if (attempt === 1) return null;
      await sleep(900);
    }
  }
  return null;
}

// ---------- تیکرهای 24h هر صرافی → فرمت یکسان ----------
// normalized: { pair, last, chg24(%), high24, low24, quoteVol }

async function tickersBinance() {
  const rows = await jfetch('https://api.binance.com/api/v3/ticker/24hr');
  return rows.map(r => ({
    pair: r.symbol,
    last: +r.lastPrice,
    chg24: +r.priceChangePercent,
    high24: +r.highPrice,
    low24: +r.lowPrice,
    quoteVol: +r.quoteVolume,
  }));
}

async function tickersBybit() {
  const d = await jfetch('https://api.bybit.com/v5/market/tickers?category=spot');
  const list = (d.result && d.result.list) || [];
  return list.map(r => ({
    pair: r.symbol,
    last: +r.lastPrice,
    chg24: (+r.price24hPcnt || 0) * 100,
    high24: +r.highPrice24h,
    low24: +r.lowPrice24h,
    quoteVol: +r.turnover24h,
  }));
}

async function tickersOkx() {
  const d = await jfetch('https://www.okx.com/api/v5/market/tickers?instType=SPOT');
  const list = d.data || [];
  return list.map(r => {
    const lastP = +r.last, openP = +r.open24h;
    return {
      pair: r.instId,
      last: lastP,
      chg24: openP > 0 ? ((lastP - openP) / openP) * 100 : 0,
      high24: +r.high24h,
      low24: +r.low24h,
      quoteVol: +r.volCcy24h, // در OKX اسپات، حجم ارز مبلغ (quote)
    };
  });
}

async function tickersGate() {
  const rows = await jfetch('https://api.gateio.ws/api/v4/spot/tickers');
  return rows.map(r => ({
    pair: r.currency_pair,
    last: +r.last,
    chg24: +(r.change_percentage || 0),
    high24: +r.high_24h,
    low24: +r.low_24h,
    quoteVol: +r.quote_volume,
  }));
}

async function tickersKucoin() {
  const d = await jfetch('https://api.kucoin.com/api/v1/market/allTickers');
  const list = (d.data && d.data.ticker) || [];
  return list.map(r => ({
    pair: r.symbol,
    last: +r.last,
    chg24: (+r.changeRate || 0) * 100,
    high24: +r.high,
    low24: +r.low,
    quoteVol: +r.volValue,
  }));
}

const TICKERS_FN = { binance: tickersBinance, bybit: tickersBybit, okx: tickersOkx, gate: tickersGate, kucoin: tickersKucoin };

async function getTickers(preferred) {
  memoryDeadProviders = [];
  // ترتیب تلاش: صرافی ترجیحی (از اجرای قبلیِ موفق) → صرافیِ موفقِ همین نمونه → ترتیب پیش‌فرض
  const order = config.PROVIDER !== 'auto'
    ? [config.PROVIDER]
    : (preferred && PROVIDER_ORDER.includes(preferred))
      ? [preferred, ...PROVIDER_ORDER.filter(p => p !== preferred)]
      : (memoryProvider && PROVIDER_ORDER.includes(memoryProvider))
        ? [memoryProvider, ...PROVIDER_ORDER.filter(p => p !== memoryProvider)]
        : PROVIDER_ORDER;
  const errors = [];
  for (const p of order) {
    try {
      const rows = await TICKERS_FN[p]();
      const norm = (rows || []).filter(r => Number.isFinite(r.last) && r.last > 0 && Number.isFinite(r.quoteVol));
      if (norm.length < 30) throw new Error(`دیتای ناکافی (${norm.length} جفت‌ارز)`);
      memoryProvider = p;
      return { provider: p, tickers: norm, errors };
    } catch (e) {
      memoryDeadProviders.push(p);
      errors.push(`${p}: ${e.message}`);
    }
  }
  throw new Error('هیچ صرافی‌ای در دسترس نبود ← ' + errors.join(' | '));
}

// ---------- کندل‌ها ----------
// pairFormat هر صرافی + نگاشت اسم اینتروال
const PAIR_FN = {
  binance: (b, q) => `${b}${q}`,
  bybit: (b, q) => `${b}${q}`,
  okx: (b, q) => `${b}-${q}`,
  gate: (b, q) => `${b}_${q}`,
  kucoin: (b, q) => `${b}-${q}`,
};
const IV_MAP = {
  binance: { '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h' },
  bybit: { '5m': '5', '15m': '15', '1h': '60', '4h': '240' },
  okx: { '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H' },
  gate: { '5m': '5m', '15m': '15m', '1h': '1h', '4h': '4h' },
  kucoin: { '5m': '5min', '15m': '15min', '1h': '1hour', '4h': '4hour' },
};

function cleanRows(rows) {
  const unique = new Map();
  for (const raw of Array.isArray(rows) ? rows : []) {
    const row = { t: Math.round(raw.t), o: raw.o, h: raw.h, l: raw.l, c: raw.c, v: raw.v };
    if (![row.t, row.o, row.h, row.l, row.c, row.v].every(Number.isFinite)) continue;
    if (!(row.o > 0 && row.h >= row.l && row.h > 0 && row.l > 0 && row.c > 0 && row.v >= 0)) continue;
    unique.set(row.t, row);
  }
  return [...unique.values()].sort((a, b) => a.t - b.t);
}

async function klinesBinance(pair, iv, limit) {
  const rows = await jfetch(`https://api.binance.com/api/v3/klines?symbol=${pair}&interval=${iv}&limit=${limit}`);
  return cleanRows(rows.map(r => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] })));
}

async function klinesBybit(pair, iv, limit) {
  const d = await jfetch(`https://api.bybit.com/v5/market/kline?category=spot&symbol=${pair}&interval=${iv}&limit=${limit}`);
  const rows = (d.result && d.result.list) || [];
  return cleanRows(rows.map(r => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] })));
}

async function klinesOkx(pair, iv, limit) {
  const d = await jfetch(`https://www.okx.com/api/v5/market/candles?instId=${pair}&bar=${iv}&limit=${Math.min(limit, 300)}`);
  const rows = d.data || [];
  return cleanRows(rows.map(r => ({ t: +r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] })));
}

async function klinesGate(pair, iv, limit) {
  const rows = await jfetch(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${pair}&interval=${iv}&limit=${limit}`);
  // ترتیب فیلدهای Gate: [ts, quoteVol, close, high, low, open, baseVol, final]
  return cleanRows(rows.map(r => ({ t: +r[0] * 1000, o: +r[5], h: +r[3], l: +r[4], c: +r[2], v: +r[6] })));
}

async function klinesKucoin(pair, iv, limit, tf) {
  const end = Math.floor(Date.now() / 1000);
  const start = end - INTERVAL_SEC[tf] * limit;
  const d = await jfetch(`https://api.kucoin.com/api/v1/market/candles?type=${iv}&symbol=${pair}&startAt=${start}&endAt=${end}`);
  const rows = d.data || [];
  // ترتیب فیلدهای KuCoin: [ts, open, close, high, low, baseVol, quoteVol] (نزولی)
  return cleanRows(rows.slice(0, limit).map(r => ({ t: +r[0] * 1000, o: +r[1], h: +r[3], l: +r[4], c: +r[2], v: +r[5] }))); 
}

const KLINES_FN = { binance: klinesBinance, bybit: klinesBybit, okx: klinesOkx, gate: klinesGate, kucoin: klinesKucoin };

// حذف کندلِ هنوز بسته‌نشده
function dropUnclosed(candles, tf) {
  const out = [...candles];
  const intervalMs = INTERVAL_SEC[tf] * 1000;
  const now = Date.now();
  while (out.length && out[out.length - 1].t + intervalMs > now + 5000) out.pop();
  return out;
}

async function getKlines(provider, base, quote, tf, limit) {
  const pair = PAIR_FN[provider](base, quote);
  const iv = IV_MAP[provider][tf];
  if (!iv) throw new Error(`تایم‌فریم پشتیبانی نمی‌شود: ${tf}`);
  let candles;
  try {
    candles = await KLINES_FN[provider](pair, iv, limit, tf);
  } catch (e) {
    throw new Error(`klines ${pair}@${tf} ناموفق: ${e.message}`);
  }
  if (!candles || candles.length < 30) throw new Error(`کندل کافی نیست (${candles ? candles.length : 0})`);
  const closed = dropUnclosed(candles, tf);
  if (closed.length < 30) throw new Error(`کندل بسته‌شدهٔ کافی نیست (${closed.length})`);
  return closed;
}

// ---------- اجرای موازی با محدودیت همروندی ----------
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let idx = 0;
  async function run() {
    while (idx < items.length) {
      const my = idx++;
      try {
        results[my] = { ok: true, value: await worker(items[my], my) };
      } catch (e) {
        results[my] = { ok: false, error: e };
      }
    }
  }
  const runners = Array.from({ length: Math.min(limit, items.length) }, run);
  await Promise.all(runners);
  return results;
}

// ---------- شاخص ترس و طمع ----------
async function getFearGreed() {
  try {
    const d = await jfetch('https://api.alternative.me/fng/?limit=1');
    const item = d.data && d.data[0];
    if (!item) return null;
    return { value: +item.value, label: item.value_classification };
  } catch (e) {
    return null;
  }
}

module.exports = {
  PROVIDER_ORDER, TF, INTERVAL_SEC,
  getTopCoins, getTickers, getKlines, mapLimit, getFearGreed,
  jfetch, sleep, cleanRows,
};
