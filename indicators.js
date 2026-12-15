'use strict';

// ---------- اندیکاتورهای تکنیکال (بدون وابستگی خارجی) ----------
// همه توابع آرایه‌ای هم‌طول با ورودی برمی‌گردانند؛ مقدارهای هنوز قابل محاسبه null هستند.

function last(a) { return a.length ? a[a.length - 1] : null; }
function lastNonNull(a) {
  for (let i = a.length - 1; i >= 0; i--) if (a[i] != null) return a[i];
  return null;
}
function at(a, back = 0) { // مقدارِ «back» کندل قبل از آخرین
  const i = a.length - 1 - back;
  return i >= 0 ? a[i] : null;
}

function sma(values, period) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function smaFill(values, period) { // مثل sma اما با تحمل nullهای ابتدایی
  const out = new Array(values.length).fill(null);
  const q = [];
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    q.push(v);
    sum += v;
    if (q.length > period) sum -= q.shift();
    if (q.length === period) out[i] = sum / period;
  }
  return out;
}

function ema(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  const k = 2 / (period + 1);
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

// هموارسازی وایلدر با تحمل nullهای ابتدای آرایه
function wilder(values, period) {
  const out = new Array(values.length).fill(null);
  let count = 0, sum = 0, prev = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (prev == null) {
      sum += v;
      count++;
      if (count === period) { prev = sum / period; out[i] = prev; }
    } else {
      prev = prev + (v - prev) / period;
      out[i] = prev;
    }
  }
  return out;
}

function rsi(closes, period = 14) {
  const n = closes.length;
  const out = new Array(n).fill(null);
  if (n < period + 1) return out;
  const gains = new Array(n).fill(null), losses = new Array(n).fill(null);
  for (let i = 1; i < n; i++) {
    const ch = closes[i] - closes[i - 1];
    gains[i] = ch > 0 ? ch : 0;
    losses[i] = ch < 0 ? -ch : 0;
  }
  const ag = wilder(gains, period), al = wilder(losses, period);
  for (let i = 0; i < n; i++) {
    if (ag[i] == null || al[i] == null) continue;
    if (al[i] === 0) out[i] = ag[i] === 0 ? 50 : 100;
    else out[i] = 100 - 100 / (1 + ag[i] / al[i]);
  }
  return out;
}

function macd(closes, fast = 12, slow = 26, signalP = 9) {
  const ef = ema(closes, fast), es = ema(closes, slow);
  const line = closes.map((_, i) => (ef[i] != null && es[i] != null) ? ef[i] - es[i] : null);
  const sig = new Array(closes.length).fill(null);
  const first = line.findIndex(v => v != null);
  if (first >= 0) {
    const compact = line.slice(first).map(v => (v == null ? 0 : v));
    const es2 = ema(compact, signalP);
    for (let i = 0; i < es2.length; i++) sig[first + i] = es2[i];
  }
  const hist = line.map((v, i) => (v != null && sig[i] != null) ? v - sig[i] : null);
  return { line, signal: sig, hist };
}

function trueRanges(c) {
  const out = new Array(c.length).fill(null);
  for (let i = 0; i < c.length; i++) {
    if (i === 0) { out[i] = c[i].h - c[i].l; continue; }
    const pc = c[i - 1].c;
    out[i] = Math.max(c[i].h - c[i].l, Math.abs(c[i].h - pc), Math.abs(c[i].l - pc));
  }
  return out;
}

function atrSeries(c, period = 14) { return wilder(trueRanges(c), period); }
function atr(c, period = 14) { return lastNonNull(atrSeries(c, period)); }

function stoch(c, period = 14, smooth = 3) {
  const n = c.length;
  const raw = new Array(n).fill(null);
  for (let i = period - 1; i < n; i++) {
    let hh = -Infinity, ll = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (c[j].h > hh) hh = c[j].h;
      if (c[j].l < ll) ll = c[j].l;
    }
    raw[i] = hh === ll ? 50 : ((c[i].c - ll) / (hh - ll)) * 100;
  }
  const k = smaFill(raw, smooth);
  const d = smaFill(k, smooth);
  return { k, d };
}

function adx(c, period = 14) {
  const n = c.length;
  const tr = trueRanges(c);
  const plusDM = new Array(n).fill(0), minusDM = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    const up = c[i].h - c[i - 1].h, dn = c[i - 1].l - c[i].l;
    plusDM[i] = (up > dn && up > 0) ? up : 0;
    minusDM[i] = (dn > up && dn > 0) ? dn : 0;
  }
  const trS = wilder(tr, period), pS = wilder(plusDM, period), mS = wilder(minusDM, period);
  const dx = new Array(n).fill(null);
  for (let i = 0; i < n; i++) {
    if (trS[i] == null || pS[i] == null || mS[i] == null) continue;
    const dip = (100 * pS[i]) / trS[i], dim = (100 * mS[i]) / trS[i];
    const sum = dip + dim;
    dx[i] = sum === 0 ? 0 : (100 * Math.abs(dip - dim)) / sum;
  }
  const adxArr = wilder(dx, period);
  const i = n - 1;
  return {
    adx: lastNonNull(adxArr),
    plusDI: (trS[i] != null && pS[i] != null && trS[i] > 0) ? (100 * pS[i]) / trS[i] : null,
    minusDI: (trS[i] != null && mS[i] != null && trS[i] > 0) ? (100 * mS[i]) / trS[i] : null,
  };
}

function bollinger(closes, period = 20, mult = 2) {
  const n = closes.length;
  const mid = sma(closes, period);
  const upper = new Array(n).fill(null), lower = new Array(n).fill(null), bw = new Array(n).fill(null);
  for (let i = period - 1; i < n; i++) {
    let s = 0;
    for (let j = i - period + 1; j <= i; j++) s += (closes[j] - mid[i]) ** 2;
    const sd = Math.sqrt(s / period);
    upper[i] = mid[i] + mult * sd;
    lower[i] = mid[i] - mult * sd;
    bw[i] = mid[i] ? (upper[i] - lower[i]) / mid[i] : null;
  }
  return { mid, upper, lower, bw };
}

function obv(c) {
  const out = new Array(c.length).fill(0);
  for (let i = 1; i < c.length; i++) {
    out[i] = out[i - 1] + (c[i].c > c[i - 1].c ? c[i].v : (c[i].c < c[i - 1].c ? -c[i].v : 0));
  }
  return out;
}

// پیوت‌های فرکتالی (چپ/راست = 2)
function pivots(c, left = 2, right = 2) {
  const highs = [], lows = [];
  for (let i = left; i < c.length - right; i++) {
    let isH = true, isL = true;
    for (let j = i - left; j <= i + right; j++) {
      if (j === i) continue;
      if (c[j].h >= c[i].h) isH = false;
      if (c[j].l <= c[i].l) isL = false;
    }
    if (isH) highs.push({ i, price: c[i].h });
    if (isL) lows.push({ i, price: c[i].l });
  }
  return { highs, lows };
}

// شیب ساده: اختلاف آخرین مقدار با n کندل قبل
function slope(arr, back = 3) {
  const cur = last(arr), prev = at(arr, back);
  if (cur == null || prev == null) return null;
  return cur - prev;
}

function percentileRank(arr, value) {
  const vals = arr.filter(v => v != null && Number.isFinite(v));
  if (!vals.length) return null;
  const below = vals.filter(v => v <= value).length;
  return below / vals.length;
}

// الگوی کندل آخر + موقعیت قیمت پایانی در رنج کندل
function candleInfo(c) {
  const n = c.length;
  const res = { patterns: [], closePos: null };
  if (n < 3) return res;
  const k = c[n - 1], p = c[n - 2];
  const body = Math.abs(k.c - k.o), range = k.h - k.l;
  if (k.c > k.o && p.c < p.o && k.c >= p.o && k.o <= p.c && body > 0) res.patterns.push('bullish_engulfing');
  if (range > 0) {
    res.closePos = (k.c - k.l) / range;
    const lowerWick = Math.min(k.c, k.o) - k.l, upperWick = k.h - Math.max(k.c, k.o);
    if (k.c > k.o && lowerWick > 2 * body && lowerWick / range > 0.55) res.patterns.push('hammer');
    if (range > 0 && body / range < 0.15) res.patterns.push('doji');
  }
  return res;
}

// واگرایی مثبت: قیمت کف پایین‌تر، RSI کف بالاتر
function bullishDivergence(c, rsiArr, piv) {
  const lows = piv.lows;
  if (lows.length < 2) return false;
  const a = lows[lows.length - 2], b = lows[lows.length - 1];
  if (b.i - a.i < 4 || b.i - a.i > 40) return false;
  const ra = rsiArr[a.i], rb = rsiArr[b.i];
  if (ra == null || rb == null) return false;
  return c[b.i].l < c[a.i].l && rb > ra && rb < 48;
}

module.exports = {
  last, lastNonNull, at,
  sma, smaFill, ema, wilder, rsi, macd,
  trueRanges, atr, atrSeries, stoch, adx, bollinger, obv,
  pivots, slope, percentileRank, candleInfo, bullishDivergence,
};
