'use strict';

// ---------- موتور استراتژی ----------
// جهت سیگنال‌ها: فقط خرید (Long / اسپات) — هیچ سیگنال فروش یا شرت تولید نمی‌شود.
// دو مرحله‌ای:
//   مرحله ۱: پری‌فیلتر ارزان روی کل ۱۰۰ ارز (از تیکرهای 24h)
//   مرحله ۲: تحلیل عمیق چندعاملی (3 تایم‌فریم) روی کاندیدها + امتیازدهی 0..100

const config = require('./config');
const I = require('./indicators');
const { fmtPrice, fmtPct, fmtUsd } = require('./format');

const TF = ['15m', '1h', '4h'];

// ================= فهرست‌های حذف =================
// استیبل‌کوین‌ها و دارایی‌های پیگ‌شده
const EXCLUDE_SYMBOLS = new Set([
  'USDT', 'USDC', 'USDS', 'DAI', 'FDUSD', 'TUSD', 'BUSD', 'USDP', 'PYUSD', 'GUSD',
  'USDD', 'FRAX', 'SUSD', 'USD1', 'USDG', 'EURC', 'EURT', 'AEUR', 'USDE', 'EURI',
  'USTC', 'USDX', 'RLUSD', 'USDTB', 'XUSD', 'USDF',
  // طلایی‌ها وwrappedها
  'PAXG', 'XAUT', 'WBTC', 'WBETH', 'STETH', 'WSTETH', 'RETH', 'CBETH', 'WEETH',
  'OETH', 'METH', 'CBBTC', 'LBTC', 'TBTC', 'RENBTC', 'EBTC', 'SOLVBTC', 'JITOSOL',
  'MSOL', 'JUPSOL', 'BNSOL', 'ETHFI_UP', 'REXETH', 'STKATOM', 'BBTC', 'ABTC', 'XBTC',
]);
// زیررشته‌های ممنوع در id کوین‌گکو
const EXCLUDE_ID_SUBSTR = ['wrapped', 'staked', 'restaked', '-peg', 'bridged', 'binance-peg', 'coinbase-wrapped', 'solvbtc', 'cdcbtc'];
// توکن‌های اهرمی/شرتsuffix
const LEVERAGED_RE = /(?:[235][LS]|BULL|BEAR)$/;

function isExcluded(coin) {
  if (!coin || !coin.symbol) return true;
  if (EXCLUDE_SYMBOLS.has(coin.symbol)) return true;
  if (LEVERAGED_RE.test(coin.symbol)) return true;
  const id = (coin.id || '').toLowerCase();
  return EXCLUDE_ID_SUBSTR.some(s => id.includes(s));
}

// ================= ساخت universe از ۱۰۰ ارز برتر =================
// coins: خروجی CoinGecko (ممکن است null باشد → حالت جایگزین بر اساس حجم)
// tickers: تیکرهای نرمال‌شده صرافی

// استخراج نماد پایه از هر قالب جفت‌ارز: BTCUSDT / BTC-USDT / BTC_USDT → BTC
function pairBase(pair, quote) {
  if (!pair || !pair.endsWith(quote)) return null;
  const base = pair.slice(0, pair.length - quote.length);
  if (!base) return null;
  return base.replace(/[-_:]/g, '').toUpperCase();
}

function buildUniverse(coins, tickers) {
  // نگاشت نماد پایه → تیکر (با پشتیبانی از همهٔ قالب‌های صرافی‌ها)
  const byPair = new Map();
  for (const t of tickers) {
    const base = pairBase(t.pair, config.QUOTE);
    if (!base) continue;
    if (!byPair.has(base)) byPair.set(base, t);
  }
  const universe = [];
  const skippedNoPair = [];
  if (coins && coins.length) {
    const seenSymbol = new Set();
    for (const c of coins) {
      if (isExcluded(c)) continue;
      if (seenSymbol.has(c.symbol)) continue; // نماد تکراری در کوین‌گکو → اولین (بزرگ‌ترین مارکت‌کپ)
      seenSymbol.add(c.symbol);
      const t = byPair.get(c.symbol);
      if (!t || !(t.last > 0)) { skippedNoPair.push(c.symbol); continue; }
      universe.push({ symbol: c.symbol, name: c.name, rank: c.rank, mcap: c.mcap, ticker: t });
    }
  } else {
    // جایگزین: رتبه‌بندی بر اساس حجم معاملات صرافی (برای هر نماد پرحجم‌ترین جفت‌ارز)
    const bySym = new Map();
    for (const t of tickers) {
      const base = pairBase(t.pair, config.QUOTE);
      if (!base || isExcluded({ symbol: base, id: base })) continue;
      const cur = bySym.get(base);
      if (!cur || t.quoteVol > cur.quoteVol) bySym.set(base, t);
    }
    const sorted = [...bySym.values()].sort((a, b) => b.quoteVol - a.quoteVol);
    for (const t of sorted) {
      if (t.quoteVol < config.MIN_QUOTE_VOLUME_USD) break;
      universe.push({ symbol: pairBase(t.pair, config.QUOTE), name: pairBase(t.pair, config.QUOTE), rank: null, mcap: null, ticker: t });
      if (universe.length >= config.TOP_N) break;
    }
  }
  return { universe, skippedNoPair };
}

// ================= پری‌فیلتر (مرحله ۱) =================
// برای هر ارز در universe یک اسکور ارزان از تیکر 24h؛ بهترین‌ها تحلیل عمیق می‌شوند.
function preselectCandidates(universe, btcSym = 'BTC') {
  const minVol = config.MIN_QUOTE_VOLUME_USD;
  const items = universe.filter(u => u.ticker.quoteVol >= minVol && u.ticker.chg24 !== undefined);
  if (!items.length) return [];
  const vals = (fn) => items.map(fn).filter(Number.isFinite);
  const chgAbs = vals(u => Math.abs(u.ticker.chg24 || 0));
  const vols = vals(u => Math.log10(Math.max(1, u.ticker.quoteVol)));
  const rankPct = (arr, v) => {
    if (!arr.length) return 0;
    const below = arr.filter(x => x <= v).length;
    return below / arr.length;
  };
  const scored = items.map(u => {
    const t = u.ticker;
    const range = (t.high24 - t.low24);
    const posInRange = range > 0 ? (t.last - t.low24) / range : 0.5;
    const distHigh = range > 0 ? (t.high24 - t.last) / t.high24 : 1;
    const chgA = Math.abs(t.chg24 || 0);
    let s = 0.40 * rankPct(chgAbs, chgA);
    s += 0.25 * rankPct(vols, Math.log10(Math.max(1, t.quoteVol)));
    // یا نزدیک سقف ۲۴ساعته (شکست در شرف وقوع) یا عمیقاً منفی (برگشت احتمالی)
    s += 0.20 * Math.max(posInRange > 0.8 ? 1 : 0, posInRange < 0.2 ? 1 : 0);
    s += 0.15 * (1 - Math.min(1, distHigh * 3));
    return { ...u, candScore: s };
  });
  scored.sort((a, b) => b.candScore - a.candScore);
  const picked = [];
  const pickedSet = new Set();
  // BTC و ETH همیشه (برای وضعیت بازار و خط پایه)
  for (const s of scored) {
    if ((s.symbol === btcSym || s.symbol === 'ETH') && picked.length < 2) {
      picked.push(s); pickedSet.add(s.symbol);
    }
  }
  // حرکت‌های شدید را هم اجباری اضافه کن
  for (const s of scored) {
    if (picked.length >= config.CANDIDATES_LIMIT) break;
    if (pickedSet.has(s.symbol)) continue;
    if (Math.abs(s.ticker.chg24 || 0) >= 8) { picked.push(s); pickedSet.add(s.symbol); }
  }
  // بقیه بر اساس اسکور
  for (const s of scored) {
    if (picked.length >= config.CANDIDATES_LIMIT) break;
    if (!pickedSet.has(s.symbol)) { picked.push(s); pickedSet.add(s.symbol); }
  }
  return picked;
}

// ================= محاسبات یک تایم‌فریم =================
function computeTf(c) {
  const closes = c.map(x => x.c);
  const vols = c.map(x => x.v);
  const bb = I.bollinger(closes, 20, 2);
  return {
    c, closes,
    ema9: I.ema(closes, 9),
    ema20: I.ema(closes, 20),
    ema50: I.ema(closes, 50),
    ema200: I.ema(closes, 200),
    rsi: I.rsi(closes, 14),
    macd: I.macd(closes),
    stoch: I.stoch(c),
    atrS: I.atrSeries(c, 14),
    atr: I.lastNonNull(I.atrSeries(c, 14)),
    adx: I.adx(c, 14),
    bb,
    obv: I.obv(c),
    volSma: I.sma(vols, 20),
    piv: I.pivots(c, 2, 2),
  };
}

// ================= وضعیت کلی بازار (BTC) =================
function marketRegime(btc1h) {
  if (!btc1h || btc1h.length < 60) return { regime: 'neutral', fng: null, detail: 'دادهٔ BTC کافی نیست' };
  const f = computeTf(btc1h);
  const close = I.last(btc1h).c;
  const ema50 = I.last(f.ema50), ema20 = I.last(f.ema20);
  const rsiV = I.lastNonNull(f.rsi);
  const hist = I.lastNonNull(f.macd.hist);
  let s = 0;
  if (close > ema50) s++;
  if (rsiV > 48) s++;
  if (hist > 0) s++;
  if (I.slope(f.ema50, 5) > 0) s++;
  const regime = s >= 3 ? 'on' : (s <= 1 ? 'off' : 'neutral');
  return { regime, fng: null, detail: `BTC: EMA50=${fmtPrice(ema50)}, RSI=${(rsiV ?? 50).toFixed(1)}, MACD-H=${hist > 0 ? '+' : ''}${hist.toPrecision(3)}` };
}

// ================= تحلیل عمیق یک ارز =================
// data: { '15m': candles, '1h': candles, '4h': candles }
// ticker: { last, chg24, high24, low24, quoteVol }
// ctx: { regime, fng }
function analyzeSymbol(u, data, ctx) {
  const c15 = data['15m'], c1 = data['1h'], c4 = data['4h'];
  if (!c1 || c1.length < 60 || !c15 || c15.length < 40 || !c4 || c4.length < 30) return null;

  const f1 = computeTf(c1), f15 = computeTf(c15), f4 = computeTf(c4);
  const candle = I.last(c1);
  const close = candle.c;
  const t = u.ticker;
  const sym = u.symbol;

  // ---- مقادیر کلیدی ----
  const atr1 = f1.atr;
  if (!(atr1 > 0)) return null;
  const rsi1 = I.lastNonNull(f1.rsi), rsi1Prev = I.at(f1.rsi, 3);
  const rsi15 = I.lastNonNull(f15.rsi);
  const hist1 = I.lastNonNull(f1.macd.hist), hist1Prev = I.at(f1.macd.hist, 3);
  const ema20_1 = I.last(f1.ema20), ema50_1 = I.last(f1.ema50), ema200_1 = I.lastNonNull(f1.ema200);
  const ema50_4 = I.last(f4.ema50), ema20_4 = I.last(f4.ema20);
  const adx1 = f1.adx, adx4 = f4.adx;
  const stK = I.lastNonNull(f15.stoch.k), stD = I.lastNonNull(f15.stoch.d);
  const stK1h = I.lastNonNull(f1.stoch.k), stD1h = I.lastNonNull(f1.stoch.d);
  const volRatio = f1.volSma.length && I.last(f1.volSma) > 0 ? candle.v / I.last(f1.volSma) : null;
  const volRatio15 = f15.volSma.length && I.last(f15.volSma) > 0 ? I.last(c15).v / I.last(f15.volSma) : null;
  const obvDelta = I.slope(f1.obv, 10);
  const res40 = Math.max(...c1.slice(-41, -1).map(x => x.h));
  const sup10 = Math.min(...c1.slice(-10).map(x => x.l));
  const sup5 = Math.min(...c1.slice(-5).map(x => x.l));
  const low30 = Math.min(...c1.slice(-30 * 2).map(x => x.l)); // کف ۳۰ روز (تقریبی با ۱h)
  const distAtr = (close - ema20_1) / atr1;
  const bbUp = I.last(f1.bb.upper), bbLo = I.last(f1.bb.lower);
  const pctB = (bbUp != null && bbUp > bbLo) ? (close - bbLo) / (bbUp - bbLo) : null;
  const bwRank = I.percentileRank(f1.bb.bw.slice(-100), I.last(f1.bb.bw));
  const atrRank = I.percentileRank(f1.atrS.slice(-100), atr1);
  const cInfo1 = I.candleInfo(c1);
  const div = I.bullishDivergence(c1, f1.rsi, f1.piv);

  // ساختار HH/HL
  const ph = f1.piv.highs.slice(-3), pl = f1.piv.lows.slice(-3);
  const hh = ph.length === 3 && ph[0].price < ph[1].price && ph[1].price < ph[2].price;
  const hl = pl.length === 3 && pl[0].price < pl[1].price && pl[1].price < pl[2].price;

  // عمق پولبک: از آخرین موج صعودی
  let pullbackDepth = null;
  const highIdxArr = c1.slice(-40);
  let maxH = -Infinity, idxH = -1;
  for (let i = 0; i < highIdxArr.length; i++) { if (highIdxArr[i].h > maxH) { maxH = highIdxArr[i].h; idxH = i; } }
  if (idxH >= 8) {
    const baseLow = Math.min(...highIdxArr.slice(0, idxH).map(x => x.l));
    const sinceLow = Math.min(...highIdxArr.slice(idxH).map(x => x.l));
    const leg = maxH - baseLow;
    if (leg > 0 && maxH > close) pullbackDepth = (maxH - sinceLow) / leg;
  }

  // ================= امتیازدهی =================
  let score = 0;
  const reasons = [], penalties = [];
  const add = (pts, txt) => { if (pts > 0) { score += pts; if (txt) reasons.push({ pts, txt }); } };
  const pen = (pts, txt) => { score -= pts; if (txt) penalties.push({ pts, txt }); };

  // ۱) روند بلندمدت (4h) — تا 12
  {
    let pts = 0; const rs = [];
    if (close > ema50_4) { pts += 4; rs.push('قیمت بالای EMA50 در تایم‌فریم 4h'); }
    if (I.slope(f4.ema50, 5) > 0) { pts += 3; rs.push('شیب EMA50 در 4h صعودی'); }
    if (ema20_4 > ema50_4) { pts += 3; rs.push('چیدمان EMA20>EMA50 در 4h'); }
    if (adx4.adx != null && adx4.adx >= 20 && adx4.plusDI > adx4.minusDI) { pts += 2; rs.push(`ADX 4h=${adx4.adx.toFixed(0)} با برتری خریداران`); }
    if (rs.length) add(Math.min(pts, 12), rs.join('؛ '));
  }

  // ۲) روند میان‌مدت (1h) — تا 14
  {
    let pts = 0; const rs = [];
    const e9 = I.last(f1.ema9);
    if (e9 > ema20_1 && ema20_1 > ema50_1) { pts += 6; rs.push('چیدمان کامل EMA در 1h (9>20>50)'); }
    else if (e9 > ema20_1) { pts += 3; rs.push('EMA9 بالای EMA20 در 1h'); }
    if (close > ema20_1) { pts += 4; rs.push('قیمت بالای EMA20 در 1h'); }
    if (I.slope(f1.ema20, 3) > 0) { pts += 4; rs.push('شیب EMA20 در 1h صعودی'); }
    if (rs.length) add(Math.min(pts, 14), rs.join('؛ '));
  }

  // ۳) مومنتوم — تا 14
  {
    let pts = 0; const rs = [];
    if (rsi1 != null) {
      if (rsi1 >= 45 && rsi1 <= 68) { pts += 5; rs.push(`RSI 1h=${rsi1.toFixed(1)} (بازهٔ سالم صعود)`); }
      else if (rsi1 > 50) { pts += 2; }
      if (rsi1Prev != null && rsi1 > rsi1Prev) { pts += 2; rs.push(`RSI رو به بالا (${rsi1Prev.toFixed(1)}→${rsi1.toFixed(1)})`); }
    }
    if (hist1 > 0) { pts += 3; rs.push('MACD هیستوگرام مثبت در 1h'); }
    if (hist1 != null && hist1Prev != null && hist1 > hist1Prev) { pts += 2; rs.push('هیستوگرام MACD در حال تقویت'); }
    if (stK1h != null && stD1h != null && stK1h > stD1h && stK1h < 80) { pts += 2; rs.push(`استوکاستیک 1h کراس صعودی (K=${stK1h.toFixed(0)})`); }
    if (rs.length) add(Math.min(pts, 14), rs.join('؛ '));
  }

  // ۴) حجم — تا 12
  {
    let pts = 0; const rs = [];
    if (volRatio != null) {
      if (volRatio >= 1.5) { pts += 6; rs.push(`حجم کندل ماشه ${volRatio.toFixed(1)}× میانگین ۲۰ کندلی`); }
      else if (volRatio >= 1.2) { pts += 3; rs.push(`حجم ${volRatio.toFixed(1)}× میانگین`); }
    }
    if (obvDelta != null && obvDelta > 0) { pts += 3; rs.push('OBV رو به رشد (جذب خرید)'); }
    if (t.quoteVol >= 10e6) { pts += 3; rs.push(`نقدینگی روزانه ${fmtUsd(t.quoteVol)}`); }
    if (rs.length) add(Math.min(pts, 12), rs.join('؛ '));
  }

  // ۵) ساختار بازار — تا 14
  {
    let pts = 0; const rs = [];
    if (close > res40) { pts += 8; rs.push(`شکست مقاومت ۴۰ کندلی (${fmtPrice(res40)})`); }
    else if (pullbackDepth != null && pullbackDepth >= 0.25 && pullbackDepth <= 0.7) {
      pts += 6; rs.push(`پولبک سالم با عمق ${(pullbackDepth * 100).toFixed(0)}٪ موج قبلی`);
    } else if (close >= sup10) {
      const distSup = (close - sup10) / atr1;
      if (distSup <= 0.6) { pts += 4; rs.push('قیمت چسبیده به حمایت کوتاه‌مدت'); }
    }
    if (hh && hl) { pts += 4; rs.push('ساختار سقف و کف بالاتر (HH/HL)'); }
    // R/R تخمینی: تارگت اول=res40، ریسک تا sup10/ATR
    const slEst = Math.min(sup10, close - 1.5 * atr1);
    const risk = close - slEst;
    const target = Math.max(res40, close + 1.2 * risk);
    if (risk > 0 && target > close) {
      const rr = (target - close) / risk;
      if (rr >= 2) { pts += 2; rs.push(`نسبت ریسک/ریوارد ساختاری ≥ 1:${rr.toFixed(1)}`); }
    }
    if (rs.length) add(Math.min(pts, 14), rs.join('؛ '));
  }

  // ۶) مکان‌یابی و نوسان — تا 10
  {
    let pts = 0; const rs = [];
    if (pctB != null && pctB >= 0.4 && pctB <= 0.95) { pts += 2; rs.push(`%B بولینگر=${pctB.toFixed(2)}`); }
    if (Math.abs(distAtr) <= 3) {
      if (distAtr >= 0) { pts += 3; rs.push(`فاصله از EMA20 فقط ${distAtr.toFixed(1)}×ATR (خرید پارابولیک نیست)`); }
      else { pts += 3; rs.push(`قیمت نزدیک میانگین (${Math.abs(distAtr).toFixed(1)}×ATR زیر EMA20)`); }
    }
    if (bwRank != null && bwRank <= 0.25) { pts += 3; rs.push('فشردگی بولینگر (آمادهٔ حرکت انفجاری)'); }
    if (atrRank != null && atrRank < 0.9) { pts += 2; rs.push('نوسان در محدودهٔ نرمال'); }
    add(Math.min(pts, 10), rs.join('؛ '));
  }

  // ۷) تأیید تایم‌فریم پایین (15m) — تا 10
  {
    let pts = 0; const rs = [];
    if (I.last(c15).c > I.last(f15.ema20) && I.slope(f15.ema20, 3) > 0) { pts += 4; rs.push('15m: قیمت بالای EMA20 صعودی'); }
    if (rsi15 != null && rsi15 > 50) { pts += 3; rs.push(`15m: RSI=${rsi15.toFixed(0)}`); }
    if (volRatio15 != null && volRatio15 >= 1.2) { pts += 3; rs.push(`15m: حجم ${volRatio15.toFixed(1)}×`); }
    if (stK != null && stD != null && stK > stD && stK < 85) { pts += 0; }
    if (rs.length) add(Math.min(pts, 10), rs.join('؛ '));
  }

  // ۸) کندل ماشه — تا 8
  {
    let pts = 0; const rs = [];
    if (cInfo1.patterns.includes('bullish_engulfing')) { pts += 4; rs.push('کندل انگالف صعودی'); }
    if (cInfo1.patterns.includes('hammer')) { pts += 4; rs.push('کندل همر (کوبیدن فروشندگان)'); }
    if (cInfo1.closePos != null && cInfo1.closePos >= 0.6) { pts += 2; rs.push(`پایانی در ${(cInfo1.closePos * 100).toFixed(0)}٪ بالای رنج کندل`); }
    if (candle.c > candle.o) { pts += 2; rs.push('کندل آخر سبز'); }
    add(Math.min(pts, 8), rs.join('؛ '));
  }

  // ۹) پاداش‌های هم‌راستایی و واگرایی
  {
    const multiTf = (close > ema20_4 || close > ema50_4) && close > ema20_1 && I.last(c15).c > I.last(f15.ema20);
    if (multiTf) add(4, 'هم‌راستایی سه تایم‌فریم (4h/1h/15m)');
    if (div) add(3, 'واگرایی مثبت RSI در کف اخیر');
  }

  // ۱۰) جریمه‌ها
  if (sym !== 'BTC' && sym !== 'ETH' && ctx.regime === 'off') pen(10, 'بازار ریسک‌آف (BTC ضعیف) — جریمهٔ آلت‌کوین');
  else if (sym !== 'BTC' && ctx.regime === 'neutral') pen(3, 'بازار خنثی (BTC بدون جهت)');
  if (rsi1 != null && rsi1 > 78) pen(6, `اشباع خرید کوتاه‌مدت (RSI=${rsi1.toFixed(0)})`);
  if (distAtr > 4) pen(8, `فاصلهٔ پارابولیک از میانگین (${distAtr.toFixed(1)}×ATR)`);
  if (ema200_1 != null && close < ema200_1) pen(6, 'قیمت زیر EMA200 در 1h (روند کلان ضعیف)');
  if ((t.chg24 || 0) < -12) pen(6, `ریزش سنگین ۲۴ساعته (${fmtPct(t.chg24)})`);
  if (close <= low30 * 1.002) pen(12, 'قیمت روی کف ۳۰ روزه — ریسک ادامهٔ ریزش');

  score = Math.max(0, Math.min(100, Math.round(score)));

  // ================= نوع ستاپ =================
  const setup = detectSetup({ close, res40, volRatio, rsi1, stK: stK1h, stD: stD1h, atr1, ema20_1, ema50_1, adx1, pullbackDepth, cInfo1, hh, hl, f1 });

  // ================= سطوح معامله (روی کندل ۱۵ دقیقه — نزدیک قیمت واقعی اجرا) =================
  const levels = buildLevels15m(data);
  if (!levels) return null; // ستاپ بدون حد ضرر/تارگت منطقی → بی‌ارزش

  return {
    symbol: sym,
    name: u.name,
    rank: u.rank,
    score,
    setup,
    reasons: reasons.sort((a, b) => b.pts - a.pts).slice(0, 7).map(r => r.txt),
    penalties: penalties.map(p => p.txt),
    levels,
    stats: {
      rsi1, rsi15, volRatio, quoteVol: t.quoteVol, chg24: t.chg24, atr1,
      distFromEma20Atr: distAtr, adx1: adx1 ? adx1.adx : null,
      price: close, price24hHigh: t.high24, price24hLow: t.low24,
      regime: ctx.regime, fng: ctx.fng,
      multiTfAligned: (close > ema20_4 || close > ema50_4) && close > ema20_1 && I.last(c15).c > I.last(f15.ema20),
    },
  };
}

// ================= ساختار ۱۵ دقیقه‌ای (سطوح معامله از کندل‌های 15m) =================
// ورود/حدضرر/تارگت روی کندل ۱۵ دقیقه محاسبه می‌شوند (نه 1h) تا نزدیک قیمت‌های واقعی اجرا باشند؛
// تایم‌فریم‌های بالاتر فقط جهت و امتیاز را تعیین می‌کنند.
const S15 = {
  res: 48,   // مقاومت: سقف ۴۸ کندل 15m (۱۲ ساعت اخیر)
  sup: 24,   // حمایت کوتاه‌مدت: کف ۲۴ کندل 15m (۶ ساعت اخیر)
  sup5: 8,   // کف ۸ کندل 15m (۲ ساعت اخیر)
  swing: 96, // موج ساختاری: ۹۶ کندل 15m (۲۴ ساعت اخیر)
  atrMultSl: 1.6,  // حدضرر = حداکثر فاصله ۱.۶×ATR(15m)
  atrMultTgt: 3.5, // تارگت = حداقل ۳.۵×ATR(15m) (درصدمای سالم و قابل‌دستیابی در ۲۴h)
};

function buildLevels15m(data) {
  const c15 = data && data['15m'];
  if (!c15 || c15.length < S15.swing + 10) return null;
  const closes15 = c15.map(x => x.c);
  const atr15 = I.atrSeries(c15, 14);
  const a15 = I.lastNonNull(atr15);
  if (!(a15 > 0)) return null;
  const last = c15[c15.length - 1];
  const close = last.c;

  // سقف/کف‌های اخیر روی کندل ۱۵ دقیقه (کندل جاری را کنار می‌گذاریم)
  const res15 = Math.max(...c15.slice(-S15.res - 1, -1).map(x => x.h));
  const sup15 = Math.min(...c15.slice(-S15.sup - 1, -1).map(x => x.l));
  const sup5_15 = Math.min(...c15.slice(-S15.sup5).map(x => x.l));
  const swingHigh = Math.max(...c15.slice(-S15.swing).map(x => x.h));
  const swingLow = Math.min(...c15.slice(-S15.swing).map(x => x.l));

  // ورود: بازهٔ جاری ۱۵ دقیقه‌ای ± ۰.۳×ATR — قیمت در همین محدوده شروع می‌شود
  const entryLow = Math.max(swingLow, close - 0.3 * a15);
  const entryHigh = Math.min(swingHigh * 1.002, close + 0.3 * a15);
  if (!(entryHigh > entryLow)) return null;
  const entry = (entryLow + entryHigh) / 2;
  // حدضرر زیر کف‌های 15m — حداکثر ۱.۶×ATR دورتر
  const sl = Math.max(Math.min(sup15, sup5_15, entry - 1.6 * a15), entry - S15.atrMultSl * a15);
  if (!(sl > 0) || sl >= entry) return null;
  const risk = entry - sl;
  if (!(risk > 0)) return null;

  // تارگت: سقف ساختاری اخیر، حداقل ۳.۵×ATR و حداکثر +۸٪ (قابل‌دستیابی در افق ۲۴h)
  let target = Math.max(res15, entry + S15.atrMultTgt * a15);
  target = Math.min(target, entry * 1.08);
  const tgtPct = ((target - entry) / entry) * 100;
  if (tgtPct < 0.8) return null; // تارگت نزدیک‌تر از ۰.۸٪ → ستاپ بی‌ارزش

  const slPct = ((sl - entry) / entry) * 100;
  return {
    entry, entryLow, entryHigh, sl, risk,
    target, targetPct: tgtPct,
    rr: (target - entry) / risk,
    slPct, atr15: a15, res15, sup15,
  };
}

// ================= تشخیص نوع ستاپ =================
function detectSetup(v) {
  const { close, res40, volRatio, rsi1, stK, stD, ema20_1, adx1, pullbackDepth, cInfo1, f1 } = v;
  const bullishCandle = cInfo1.closePos != null && cInfo1.closePos >= 0.5;
  // ۱) شکست با حجم
  if (close > res40 && volRatio != null && volRatio >= 1.5 && rsi1 != null && rsi1 < 76) return 'BREAKOUT';
  // ۲) پولبک در روند
  if (ema20_1 != null && I.last(f1.ema9) > I.last(f1.ema20)
      && Math.abs(close - ema20_1) <= 1.2 * v.atr1
      && bullishCandle && rsi1 != null && rsi1 >= 35 && rsi1 <= 60
      && (pullbackDepth == null || (pullbackDepth > 0.15 && pullbackDepth < 0.85))) return 'PULLBACK';
  // ۳) برگشت از اشباع فروش
  if (rsi1 != null && rsi1 <= 34 && stK != null && stD != null && stK > stD && bullishCandle) return 'OVERSOLD';
  // ۴) ادامهٔ روند (ADX بالا + فاز استراحت کوتاه)
  if (adx1 && adx1.adx >= 25 && adx1.plusDI > adx1.minusDI
      && close > ema20_1 && Math.abs(close - ema20_1) <= 0.8 * v.atr1
      && (pullbackDepth != null && pullbackDepth > 0.1 && pullbackDepth < 0.6)) return 'TREND_CONT';
  return 'MIXED';
}

// ================= سطوح ورود/حد ضرر/تارگت =================
function buildLevels(setup, v) {
  const { close, res40, sup10, atr1 } = v;
  let entryLow = close, entryHigh = close, sl;
  if (setup === 'BREAKOUT') {
    entryLow = Math.max(res40, close * 0.998);
    entryHigh = close;
    sl = Math.min(sup10, close - 1.5 * atr1);
  } else if (setup === 'PULLBACK') {
    entryLow = close - 0.4 * atr1;
    entryHigh = close + 0.1 * atr1;
    sl = Math.min(sup10, close - 1.5 * atr1);
  } else if (setup === 'OVERSOLD') {
    entryLow = close;
    entryHigh = close + 0.3 * atr1;
    // حد ضرر زیر کف ۵ کندل اخیر یا 1.2×ATR — هر کدام نزدیک‌تر (لاگیک‌تر برای بونس)
    sl = Math.min(v.sup5 != null ? v.sup5 : close - 1.2 * atr1, close - 1.2 * atr1);
  } else {
    entryLow = close - 0.3 * atr1;
    entryHigh = close + 0.15 * atr1;
    sl = Math.min(sup10, close - 1.8 * atr1);
  }
  const entry = (entryLow + entryHigh) / 2;
  let risk = entry - sl;
  if (!(risk > 0)) return null;
  // حد ضرر خیلی نزدیک → دم صوتی؛ خیلی دور → مکان بد
  const minRisk = Math.max(0.004 * entry, 0.7 * atr1);
  if (risk < minRisk) { sl = entry - minRisk; risk = minRisk; }
  if (risk > 0.08 * entry) return null; // فاصلهٔ حد ضرر بیش از ۸٪ → لوکیشن بد
  // تارگت‌ها: اول تارگت ساختاری (سقف‌گیری‌شده)، بعد R های بعدی — همیشه صعودی
  const structural = Math.max(res40, entry + 1.2 * risk);
  const tp1 = Math.max(entry + 1.0 * risk, Math.min(structural, entry + 2.0 * risk));
  const tp2 = Math.max(entry + 2.5 * risk, tp1 + 1.0 * risk);
  const tp3 = Math.max(entry + 4.0 * risk, tp2 + 1.0 * risk);
  const rr = (tp1 - entry) / risk;
  return {
    entry, entryLow, entryHigh, sl, risk,
    tp1, tp2, tp3,
    rr,
    slPct: ((sl - entry) / entry) * 100,
    tp1Pct: ((tp1 - entry) / entry) * 100,
    tp2Pct: ((tp2 - entry) / entry) * 100,
    tp3Pct: ((tp3 - entry) / entry) * 100,
  };
}

module.exports = {
  buildUniverse, preselectCandidates, computeTf, marketRegime,
  analyzeSymbol, detectSetup, buildLevels, buildLevels15m, S15, isExcluded, TF,
};
