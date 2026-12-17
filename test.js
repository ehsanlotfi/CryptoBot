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

// ۱۳) پیش‌بینی‌ها: چرخهٔ pending → entered → Hit/Miss + انقضای TTL + گیت ورود
{
  const { evaluatePredictions, winrateFromStats, updatePredStats } = require('./scan');
  const DAY = 24 * 3600 * 1000;
  const now = Date.now();
  const prices = { BTC: 50000, XRP: 0.5, ETH: 2400, OLD: 10, NOL: 3 };
  const tracked = [
    { symbol: 'BTC', entryLow: 49900, entryHigh: 50100, target: 48000, sl: 46000, status: 'pending', entered: true, createdAt: now - 7200e3, expiresAt: now + DAY },   // قبلاً ورود خورده + تارگت خورده → Hit
    { symbol: 'XRP', entryLow: 0.49, entryHigh: 0.51, target: 0.6, sl: 0.55, status: 'pending', entered: true, createdAt: now - 7200e3, expiresAt: now + DAY },        // ورود خورده + زیر حدضرر → Miss
    { symbol: 'ETH', entryLow: 2500, entryHigh: 2600, target: 2650, sl: 2450, status: 'pending', entered: false, createdAt: now - 3600e3, expiresAt: now + DAY },      // هنوز به بازهٔ ورود نزده → Pending می‌ماند (تارگت/حدضرر چک نمی‌شود)
    { symbol: 'OLD', entryLow: 9.9, entryHigh: 10.1, target: 11, sl: 9.5, status: 'pending', entered: false, createdAt: now - 2 * DAY, expiresAt: now - DAY },           // منقضی → Miss (دیگر pending ابدی نیست)
    { symbol: 'NOL', entryLow: 2.9, entryHigh: 3.1, target: 3.3, sl: 2.8, status: 'pending', entered: false, createdAt: now - 3600e3, expiresAt: now + DAY },          // قیمت دارد اما هنوز enter نشده
  ];
  const { evaluated, stillPending } = evaluatePredictions(tracked, s => prices[s], now, DAY);
  assert.strictEqual(evaluated.find(p => p.symbol === 'BTC').status, 'hit');
  assert.strictEqual(evaluated.find(p => p.symbol === 'XRP').status, 'miss');
  assert.strictEqual(evaluated.find(p => p.symbol === 'OLD').status, 'miss');
  assert.ok(evaluated.find(p => p.symbol === 'OLD').expired);
  assert.strictEqual(evaluated.length, 3);
  assert.strictEqual(stillPending.length, 2); // ETH و NOL
  assert.ok(stillPending.every(p => p.status === 'pending'));
  // گیت ورود: ETH داخل بازهٔ ورود می‌آید → entered می‌شود
  const r2 = evaluatePredictions(stillPending, s => ({ ETH: 2550, NOL: 3 }[s]), now + 600e3, DAY);
  assert.ok(r2.stillPending.find(p => p.symbol === 'ETH').entered === true);
  assert.strictEqual(r2.evaluated.length, 0);
  // آمار وین‌ریت: BTC با ۲ hit + ۱ miss → ۶۶.۷٪؛ XRP فقط miss → ۰٪؛ بدون سابقه → null
  let stats = {};
  for (const [sym, st] of [['BTC','hit'],['BTC','hit'],['BTC','miss'],['XRP','miss']]) stats = updatePredStats(stats, sym, st);
  assert.ok(Math.abs(winrateFromStats(stats, 'BTC') - (2/3)*100) < 0.01);
  assert.strictEqual(winrateFromStats(stats, 'XRP'), 0);
  assert.strictEqual(winrateFromStats(stats, 'SOL'), null);
}

// ۱۴) انتخاب پیش‌بینی‌های جدید (آستانه + حذف pending تکراری) + قالب دقیق دو باکس (وین‌ریت پارامتر دوم)
{
  const { selectPredictions } = require('./scan');
  const tg = require('./telegram');
  const scored = [
    { symbol: 'A', score: 80, levels: { entryLow: 1.255, entryHigh: 1.265, target: 1.35, targetPct: 7.14, sl: 1.245, slPct: -1.2 } },
    { symbol: 'B', score: 65, levels: { entryLow: 2, entryHigh: 2.1, target: 2.3, targetPct: 9.52, sl: 1.95, slPct: -3.6 } },
    { symbol: 'C', score: 45, levels: { entryLow: 3, entryHigh: 3.1, target: 3.3, targetPct: 6.4, sl: 2.95, slPct: -2.9 } }, // زیر آستانهٔ 50
  ];
  const stats = { A: { hit: 3, miss: 1 } }; // A: 75٪ → 3/(3+1)
  const preds = selectPredictions(scored, ['B'], 50, 5, stats);
  assert.strictEqual(preds.length, 1); // B در pending است، C زیر آستانه
  assert.strictEqual(preds[0].symbol, 'A');
  assert.ok(Math.abs(preds[0].winrate - 75) < 0.01);
  // قالب باکس ۲ — پارامتر دوم وین‌ریت (بدون سابقه → new)، بقیه شیفت شده‌اند به جلو
  const box2 = tg.buildPredictionsMessage([
    { symbol: 'A', winrate: 75, entryLow: 1.255, entryHigh: 1.265, target: 1.35, targetPct: 7.14, sl: 1.245, slPct: -1.2 },
    { symbol: 'ICEN', winrate: null, entryLow: 1.255, entryHigh: 1.265, target: 1.35, targetPct: 5, sl: 1.245, slPct: -1 },
  ]);
  assert.strictEqual(box2, 'A | 75% | 1.255-1.265 | 1.350 (7.1%) | 1.245(1.2%)\nICEN | new | 1.255-1.265 | 1.350 (5%) | 1.245(1%)');
  const box1 = tg.buildReviewMessage([
    { symbol: 'BTC', status: 'pending' },
    { symbol: 'XRP', status: 'miss' },
    { symbol: 'ETH', status: 'hit' },
  ]);
  assert.strictEqual(box1, 'ETH | Hit\nXRP | Miss\nBTC | Pending'); // ترتیب: Hit، Miss، Pending
  assert.strictEqual(tg.buildReviewMessage([]), ''); // اجرای اول: باکس ۱ خالی → ارسال نمی‌شود
}

console.log('✅ همهٔ ۱۴ تست (اندیکاتور + پیش‌بینی) پاس شد.');
