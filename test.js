'use strict';

// ---------- تست صحت محاسبات اندیکاتورها با دادهٔ سنتزی ----------

const I = require('./indicators');
const assert = require('assert');

function approx(a, b, eps = 1e-6) {
  return Math.abs(a - b) <= eps;
}

// ۱) SMA روی دنبالهٔ 1..n
{
  const vals = Array.from({ length: 30 }, (_, i) => i + 1);
  const s = I.sma(vals, 5);
  assert.strictEqual(s[3], null);
  assert.ok(approx(s[4], 3)); // (1+2+3+4+5)/5
  assert.ok(approx(s[29], 28));
}

// ۲) EMA روی دنبالهٔ ثابت → باید همان ثابت شود
{
  const vals = Array(50).fill(100);
  const e = I.ema(vals, 10);
  assert.ok(approx(e[9], 100));
  assert.ok(approx(e[49], 100));
}

// ۳) RSI: صعود یکنواخت → 100؛ نزول یکنواخت → 0
{
  const up = Array.from({ length: 40 }, (_, i) => 100 + i);
  const dn = Array.from({ length: 40 }, (_, i) => 100 - i);
  assert.ok(approx(I.lastNonNull(I.rsi(up, 14)), 100));
  assert.ok(approx(I.lastNonNull(I.rsi(dn, 14)), 0));
}

// ۴) RSI با سری شناخته‌شده (مثل مثال کلاسیک Wilder)
// دنبالهٔ سادهٔ تکراری: قیمت‌ها 44.34,44.09,... — به‌جای آن فقط محدوده را چک می‌کنیم
{
  const mixed = [10, 11, 10.5, 11.5, 10, 12, 11, 13, 12, 14, 13, 15, 14, 16, 15, 17, 16, 18, 17, 19];
  const r = I.rsi(mixed, 14);
  const v = I.lastNonNull(r);
  assert.ok(v > 60 && v <= 100, `RSI میکس باید بالا باشد، شد: ${v}`);
}

// ۵) ATR سری ثابت با رنج ثابت → ATR = رنج
{
  const c = Array.from({ length: 30 }, () => ({ o: 100, h: 110, l: 90, c: 105, v: 1 }));
  assert.ok(approx(I.atr(c, 14), 20, 1e-9));
}

// ۶) ADX روند صعودی منظم باید بالا باشد؛ بازار رنج پایین
{
  const trend = [];
  for (let i = 0; i < 60; i++) trend.push({ o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 10 });
  const adxT = I.adx(trend, 14);
  assert.ok(adxT.adx > 25, `ADX ترند باید >25 باشد، شد ${adxT.adx}`);
  const chop = [];
  let p = 100;
  for (let i = 0; i < 60; i++) { const d = (i % 2 === 0 ? 2 : -2); chop.push({ o: p, h: p + 3, l: p - 3, c: p + d, v: 10 }); p += d; }
  const adxC = I.adx(chop, 14);
  assert.ok(adxC.adx < 30, `ADX رنج باید پایین باشد، شد ${adxC.adx}`);
}

// ۷) MACD: در روند شتاب‌دار (درجهٔ ۲) → hist مثبت و خط بالای سیگنال
// (توجه: در روند خطیِ شیب ثابت، hist به صفر میل می‌کند — رفتار درست است)
{
  const up = Array.from({ length: 80 }, (_, i) => 100 + 0.008 * i * i);
  const m = I.macd(up);
  assert.ok(I.lastNonNull(m.line) > 0);
  assert.ok(I.lastNonNull(m.hist) > 0, `hist شد ${I.lastNonNull(m.hist)}`);
}

// ۸) Stochastic محدوده 0..100
{
  const c = Array.from({ length: 40 }, (_, i) => ({ o: 100 + Math.sin(i) * 5, h: 106 + Math.sin(i) * 5, l: 94 + Math.sin(i) * 5, c: 102 + Math.sin(i) * 5, v: 1 }));
  const s = I.stoch(c);
  for (const v of s.k) if (v != null) assert.ok(v >= 0 && v <= 100);
}

// ۹) Bollinger عرض باند مثبت؛ %B بین 0..1 برای سری ثابت
{
  const vals = Array(40).fill(50);
  const bb = I.bollinger(vals, 20, 2);
  assert.ok(approx(I.last(bb.mid), 50));
  assert.ok(approx(I.last(bb.upper), 50));
  assert.ok(approx(I.last(bb.lower), 50));
}

// ۱۰) OBV جهت درست
{
  const c = [
    { o: 1, h: 2, l: 0.5, c: 1.5, v: 10 },
    { o: 1.5, h: 2.5, l: 1, c: 2.2, v: 20 },  // صعود → +20
    { o: 2.2, h: 2.4, l: 1.8, c: 1.9, v: 5 },  // نزول → −5
  ];
  const o = I.obv(c);
  assert.ok(approx(o[2], 15));
}

// ۱۱) pivots فرکتالی
{
  const c = [
    { o: 1.05, h: 1.1, l: 1.0, c: 1.05, v: 1 },
    { o: 1.05, h: 1.2, l: 0.95, c: 1.1, v: 1 },
    { o: 1.1, h: 1.5, l: 0.9, c: 1.2, v: 1 }, // هم پیوت بالا و هم کف (2-2)
    { o: 1.2, h: 1.2, l: 0.95, c: 1.05, v: 1 },
    { o: 1.05, h: 1.1, l: 1.0, c: 1.05, v: 1 },
  ];
  const p = I.pivots(c, 2, 2);
  assert.ok(p.highs.some(x => x.i === 2));
  assert.ok(p.lows.some(x => x.i === 2));
}

// ۱۲) percentileRank و candleInfo
{
  assert.ok(approx(I.percentileRank([1, 2, 3, 4, 5], 3), 0.6));
  const c = [
    { o: 10, h: 10.2, l: 9.8, c: 10, v: 1 },
    { o: 10, h: 10.5, l: 9.5, c: 9.7, v: 1 },      // قرمز
    { o: 9.7, h: 10.6, l: 9.6, c: 10.5, v: 1 },    // سبز بزرگ پوشاننده → engulfing
  ];
  const ci = I.candleInfo(c);
  assert.ok(ci.patterns.includes('bullish_engulfing'));
  assert.ok(ci.closePos > 0.5);
}

// ۱۳) پیش‌بینی‌ها: ارزیابی Hit/Miss/Pending با آخرین قیمت‌ها
{
  const { evaluatePredictions } = require('./scan');
  const prices = { BTC: 50000, XRP: 0.5, ETH: 2400 }; // SOL قیمت ندارد → pending می‌ماند
  const tracked = [
    { symbol: 'BTC', target: 48000, sl: 46000, status: 'pending' },
    { symbol: 'XRP', target: 0.6, sl: 0.55, status: 'pending' },
    { symbol: 'ETH', target: 2500, sl: 2350, status: 'pending' },
    { symbol: 'SOL', target: 200, sl: 180, status: 'pending' },
  ];
  const { evaluated, stillPending } = evaluatePredictions(tracked, s => prices[s]);
  assert.strictEqual(evaluated.find(p => p.symbol === 'BTC').status, 'hit');
  assert.strictEqual(evaluated.find(p => p.symbol === 'XRP').status, 'miss');
  assert.strictEqual(stillPending.length, 2); // ETH و SOL
  assert.ok(stillPending.every(p => p.status === 'pending'));
}

// ۱۴) انتخاب پیش‌بینی‌های جدید (آستانه + حذف pending تکراری) + قالب دقیق دو باکس
{
  const { selectPredictions } = require('./scan');
  const tg = require('./telegram');
  const scored = [
    { symbol: 'A', score: 80, levels: { entryLow: 1.255, entryHigh: 1.265, tp1: 1.35, tp1Pct: 7.1, sl: 1.245, slPct: 1.2 } },
    { symbol: 'B', score: 65, levels: { entryLow: 2, entryHigh: 2.1, tp1: 2.3, tp1Pct: 9.5, sl: 1.95, slPct: 3.6 } },
    { symbol: 'C', score: 45, levels: { entryLow: 3, entryHigh: 3.1, tp1: 3.3, tp1Pct: 6.4, sl: 2.95, slPct: 2.9 } }, // زیر آستانهٔ 50
  ];
  const preds = selectPredictions(scored, ['B'], 50, 5);
  assert.strictEqual(preds.length, 1); // B در pending است، C زیر آستانه
  assert.strictEqual(preds[0].symbol, 'A');
  const box2 = tg.buildPredictionsMessage(preds);
  assert.strictEqual(box2, 'A | 1.255-1.265 | 1.350 (7%) | 1.245(1%)');
  const box1 = tg.buildReviewMessage([
    { symbol: 'BTC', status: 'pending' },
    { symbol: 'XRP', status: 'miss' },
    { symbol: 'ETH', status: 'hit' },
  ]);
  assert.strictEqual(box1, 'ETH | Hit\nXRP | Miss\nBTC | Pending'); // ترتیب: Hit، Miss، Pending
  assert.strictEqual(tg.buildReviewMessage([]), ''); // اجرای اول: باکس ۱ خالی → ارسال نمی‌شود
}

console.log('✅ همهٔ ۱۴ تست (اندیکاتور + پیش‌بینی) پاس شد.');
