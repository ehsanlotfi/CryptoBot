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
  const items = universe.filter(item => item.ticker.quoteVol >= config.MIN_QUOTE_VOLUME_USD && Number.isFinite(item.ticker.chg24) && Number.isFinite(item.ticker.last) && item.ticker.last > 0);
  if (!items.length) return [];
  const btc = items.find(item => item.symbol === btcSym);
  const btcChange = btc ? btc.ticker.chg24 : 0;
  const relative = items.map(item => item.ticker.chg24 - btcChange);
  const volumes = items.map(item => Math.log10(Math.max(1, item.ticker.quoteVol)));
  const momentum = items.map(item => Math.max(-8, Math.min(12, item.ticker.chg24)));
  const rank = (values, value) => values.length ? values.filter(item => item <= value).length / values.length : 0;
  const scored = items.map(item => {
    const ticker = item.ticker;
    const range = ticker.high24 - ticker.low24;
    const position = range > 0 ? (ticker.last - ticker.low24) / range : 0.5;
    const relativeStrength24 = ticker.chg24 - btcChange;
    const stableMomentum = ticker.chg24 >= -3 && ticker.chg24 <= 12 ? 1 : 0;
    const positionScore = Math.max(0, 1 - Math.abs(position - 0.72) / 0.72);
    const score = 0.38 * rank(relative, relativeStrength24)
      + 0.32 * rank(volumes, Math.log10(Math.max(1, ticker.quoteVol)))
      + 0.18 * rank(momentum, Math.max(-8, Math.min(12, ticker.chg24)))
      + 0.07 * positionScore
      + 0.05 * stableMomentum;
    return { ...item, relativeStrength24, candScore: score };
  });
  scored.sort((a, b) => b.candScore - a.candScore);
  const picked = [];
  const selected = new Set();
  for (const symbol of [btcSym, 'ETH']) {
    const match = scored.find(item => item.symbol === symbol);
    if (match && picked.length < config.CANDIDATES_LIMIT) {
      picked.push(match);
      selected.add(symbol);
    }
  }
  for (const item of scored) {
    if (picked.length >= config.CANDIDATES_LIMIT) break;
    if (!selected.has(item.symbol)) {
      picked.push(item);
      selected.add(item.symbol);
    }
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
function marketRegime(btc1h, btc4h, btcTicker = null) {
  if (!btc1h || btc1h.length < 220 || !btc4h || btc4h.length < 60) {
    if (btcTicker && Number.isFinite(btcTicker.chg24)) {
      const change = btcTicker.chg24;
      const regime = change <= -4 ? 'off' : change >= 3 ? 'on' : 'neutral';
      return { regime, fng: null, btcChg24: change, detail: `BTC 24h fallback=${change.toFixed(2)}%` };
    }
    return { regime: 'unknown', fng: null, detail: 'BTC market data unavailable' };
  }
  const one = computeTf(btc1h);
  const four = computeTf(btc4h);
  const close1 = I.last(btc1h).c;
  const close4 = I.last(btc4h).c;
  const ema20_1 = I.last(one.ema20);
  const ema50_1 = I.last(one.ema50);
  const ema20_4 = I.last(four.ema20);
  const ema50_4 = I.last(four.ema50);
  const rsi1 = I.lastNonNull(one.rsi);
  const hist1 = I.lastNonNull(one.macd.hist);
  const trend1 = [close1 > ema50_1, ema20_1 > ema50_1, I.slope(one.ema50, 5) > 0, rsi1 >= 50, hist1 > 0].filter(Boolean).length;
  const trend4 = [close4 > ema50_4, ema20_4 > ema50_4, I.slope(four.ema50, 3) > 0].filter(Boolean).length;
  const weak1 = [close1 < ema50_1, ema20_1 < ema50_1, I.slope(one.ema50, 5) < 0, rsi1 < 48, hist1 < 0].filter(Boolean).length;
  const weak4 = [close4 < ema50_4, ema20_4 < ema50_4, I.slope(four.ema50, 3) < 0].filter(Boolean).length;
  const regime = trend1 >= 4 && trend4 >= 2 ? 'on' : (weak1 >= 4 && weak4 >= 2 ? 'off' : 'neutral');
  const ret1h24 = btc1h.length > 24 ? ((close1 / btc1h[btc1h.length - 25].c) - 1) * 100 : null;
  const ret4h24 = btc4h.length > 6 ? ((close4 / btc4h[btc4h.length - 7].c) - 1) * 100 : null;
  const btcChg24 = btcTicker && Number.isFinite(btcTicker.chg24) ? btcTicker.chg24 : null;
  return {
    regime,
    fng: null,
    btcChg24,
    btcRet1h24: ret1h24,
    btcRet4h24: ret4h24,
    detail: `BTC 1h RSI=${rsi1.toFixed(1)}، 1h trend=${trend1}/5، 4h trend=${trend4}/3`,
  };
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
  const meanPreviousVolume = candles => {
    const values = candles.slice(-21, -1).map(item => item.v).filter(Number.isFinite);
    return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null;
  };
  const previousVolume1h = meanPreviousVolume(c1);
  const previousVolume15m = meanPreviousVolume(c15);
  const volRatio = previousVolume1h > 0 ? candle.v / previousVolume1h : null;
  const volRatio15 = previousVolume15m > 0 ? I.last(c15).v / previousVolume15m : null;
  const obvDelta = I.slope(f1.obv, 10);
  const res40 = Math.max(...c1.slice(-41, -1).map(x => x.h));
  const sup10 = Math.min(...c1.slice(-10).map(x => x.l));
  const sup5 = Math.min(...c1.slice(-5).map(x => x.l));
  const low30 = c1.length >= 720 ? Math.min(...c1.slice(-720).map(item => item.l)) : null;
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
    if (stK != null && stD != null && stK > stD && stK < 85) { pts += 2; rs.push(`15m: استوکاستیک صعودی (K=${stK.toFixed(0)})`); }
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

  // ۱۰) قدرت نسبی و جریمه‌ها
  const relativeStrength24 = Number.isFinite(t.chg24) && Number.isFinite(ctx.btcChg24) ? t.chg24 - ctx.btcChg24 : null;
  if (relativeStrength24 != null) {
    if (relativeStrength24 >= 5) add(6, `قدرت نسبی ۲۴ساعته نسبت به BTC: +${relativeStrength24.toFixed(1)}٪`);
    else if (relativeStrength24 >= 2) add(3, `عملکرد بهتر از BTC در ۲۴ ساعت: +${relativeStrength24.toFixed(1)}٪`);
    else if (relativeStrength24 <= -5) pen(8, `ضعف نسبی نسبت به BTC: ${relativeStrength24.toFixed(1)}٪`);
    else if (relativeStrength24 <= -2) pen(4, `عملکرد ضعیف‌تر از BTC: ${relativeStrength24.toFixed(1)}٪`);
  }
  if (sym !== 'BTC' && sym !== 'ETH' && ctx.regime === 'off') pen(12, 'بازار ریسک‌آف؛ ورود آلت‌کوین محدود شود');
  else if (sym !== 'BTC' && ctx.regime === 'neutral') pen(5, 'بازار خنثی؛ نیاز به تأیید قوی‌تر');
  if (rsi1 != null && rsi1 > 78) pen(6, `اشباع خرید کوتاه‌مدت (RSI=${rsi1.toFixed(0)})`);
  if (distAtr > 4) pen(8, `فاصلهٔ پارابولیک از میانگین (${distAtr.toFixed(1)}×ATR)`);
  if (ema200_1 != null && close < ema200_1) pen(6, 'قیمت زیر EMA200 در 1h (روند کلان ضعیف)');
  if ((t.chg24 || 0) < -12) pen(6, `ریزش سنگین ۲۴ساعته (${fmtPct(t.chg24)})`);
  if (low30 != null && close <= low30 * 1.002) pen(12, 'قیمت نزدیک کف واقعی ۳۰ روزه — ریسک ادامهٔ ریزش');

  score = Math.max(0, Math.min(100, Math.round(score)));

  // ================= نوع ستاپ =================
  const multiTfAligned = (close > ema20_4 || close > ema50_4) && close > ema20_1 && I.last(c15).c > I.last(f15.ema20);
  let setup = detectSetup({ close, res40, volRatio, rsi1, stK: stK1h, stD: stD1h, atr1, ema20_1, ema50_1, adx1, pullbackDepth, cInfo1, hh, hl, f1 });
  if (setup === 'MIXED' && multiTfAligned && rsi1 >= 48 && rsi1 <= 68 && distAtr <= 3 && distAtr >= -1.5) setup = 'CONFLUENCE';

  // ================= سطوح معامله (روی کندل ۱۵ دقیقه — نزدیک قیمت واقعی اجرا) =================
  const levels = buildLevels15m(data, t.last);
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
      regime: ctx.regime, fng: ctx.fng, relativeStrength24,
      multiTfAligned,
    },
  };
}

// ================= ساختار ۱۵ دقیقه‌ای (سطوح معامله از کندل‌های 15m) =================
// ورود/حدضرر/تارگت روی کندل ۱۵ دقیقه محاسبه می‌شوند (نه 1h) تا نزدیک قیمت‌های واقعی اجرا باشند؛
// تایم‌فریم‌های بالاتر فقط جهت و امتیاز را تعیین می‌کنند.
const S15 = {
  res: 48,
  sup: 18,
  swing: 72,
  minStopAtr: 0.85,
  maxStopAtr: 4,
  minRR: 1.25,
  maxTargetRR: 3.1,
};

function buildLevels15m(data, currentPrice = null) {
  const candles = data && data['15m'];
  if (!candles || candles.length < S15.swing + 10) return null;
  const atrValue = I.atr(candles, 14);
  if (!(atrValue > 0)) return null;
  const last = candles[candles.length - 1];
  const referencePrice = Number.isFinite(currentPrice) && currentPrice > 0 ? currentPrice : last.c;
  if (Math.abs(referencePrice - last.c) > atrValue * 0.9) return null;
  const previous = candles.slice(0, -1);
  const resistanceBars = previous.slice(-S15.res);
  const supportBars = previous.slice(-S15.sup);
  const swingBars = previous.slice(-S15.swing);
  const resistance = Math.max(...resistanceBars.map(item => item.h));
  const support = Math.min(...supportBars.map(item => item.l));
  const swingLow = Math.min(...swingBars.map(item => item.l));
  let entryLow = Math.max(swingLow, referencePrice - 0.2 * atrValue);
  let entryHigh = referencePrice + 0.05 * atrValue;
  if (!(entryLow > 0 && entryHigh > entryLow)) return null;
  let entry = entryHigh;
  const structuralStop = support - 0.12 * atrValue;
  const volatilityStop = entry - S15.minStopAtr * atrValue;
  const sl = Math.min(structuralStop, volatilityStop);
  let risk = entry - sl;
  let riskAtr = risk / atrValue;
  if (!(risk > 0) || riskAtr > S15.maxStopAtr || risk / entry > 0.05) return null;
  const minimumTarget = entry + S15.minRR * risk;
  let target = entry + 1.8 * risk;
  if (resistance > entry) {
    let structuralTarget = resistance - 0.03 * atrValue;
    if (structuralTarget < minimumTarget) {
      const pullbackHigh = Math.min(referencePrice - 0.25 * atrValue, resistance - 0.55 * atrValue);
      const pullbackLow = Math.max(swingLow, pullbackHigh - 0.3 * atrValue);
      if (!(pullbackHigh > pullbackLow && pullbackLow > sl)) return null;
      entryLow = pullbackLow;
      entryHigh = pullbackHigh;
      entry = entryHigh;
      risk = entry - sl;
      riskAtr = risk / atrValue;
      if (!(risk > 0) || riskAtr > S15.maxStopAtr || risk / entry > 0.05) return null;
      structuralTarget = resistance - 0.03 * atrValue;
      if (structuralTarget < entry + S15.minRR * risk) return null;
    }
    target = Math.min(structuralTarget, entry + S15.maxTargetRR * risk);
  }
  target = Math.min(target, entry * 1.09);
  const rr = (target - entry) / risk;
  if (!(target > entry) || rr < S15.minRR) return null;
  const targetPct = ((target / entry) - 1) * 100;
  const slPct = ((sl / entry) - 1) * 100;
  const tp1 = entry + 1.5 * risk;
  const tp2 = entry + 2.2 * risk;
  const tp3 = target;
  return {
    entry,
    entryLow,
    entryHigh,
    sl,
    risk,
    target,
    targetPct,
    tp1,
    tp2,
    tp3,
    tp1Pct: ((tp1 / entry) - 1) * 100,
    tp2Pct: ((tp2 / entry) - 1) * 100,
    tp3Pct: targetPct,
    rr,
    slPct,
    atr15: atrValue,
    res15: resistance,
    sup15: support,
    riskAtr,
  };
}

// ================= تشخیص نوع ستاپ =================
function detectSetup(v) {
  const { close, res40, volRatio, rsi1, stK, stD, ema20_1, adx1, pullbackDepth, cInfo1, f1 } = v;
  const bullishCandle = cInfo1.closePos != null && cInfo1.closePos >= 0.48;
  if (close > res40 && volRatio != null && volRatio >= 1.25 && rsi1 != null && rsi1 < 78) return 'BREAKOUT';
  if (ema20_1 != null && I.last(f1.ema9) > I.last(f1.ema20)
      && Math.abs(close - ema20_1) <= 1.4 * v.atr1
      && bullishCandle && rsi1 != null && rsi1 >= 35 && rsi1 <= 65
      && (pullbackDepth == null || (pullbackDepth > 0.1 && pullbackDepth < 0.9))) return 'PULLBACK';
  if (rsi1 != null && rsi1 <= 38 && stK != null && stD != null && stK > stD && bullishCandle) return 'OVERSOLD';
  if (adx1 && adx1.adx >= 22 && adx1.plusDI > adx1.minusDI
      && close > ema20_1 && Math.abs(close - ema20_1) <= 1.0 * v.atr1
      && (pullbackDepth != null && pullbackDepth > 0.08 && pullbackDepth < 0.7)) return 'TREND_CONT';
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
