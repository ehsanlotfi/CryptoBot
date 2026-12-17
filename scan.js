'use strict';

// ---------- موتور اسکن: اجرای یک دور کامل بررسی بازار ----------

const config = require('./config');
const providers = require('./providers');
const strategy = require('./strategy');
const state = require('./state-file');
const tg = require('./telegram');

async function runScan(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : (() => {});
  const dryRun = !!opts.dryRun;
  const t0 = Date.now();
  const result = {
    ok: false,
    durationMs: 0, provider: null, topN: 0, matchedPairs: 0,
    analyzed: 0, candidates: [], predictions: [], reviewEvaluated: [], near: [],
    sent: 0, skippedDup: 0, errors: [], stateBackend: state.backend(),
    telegramConfigured: !!config.TG_BOT_TOKEN, // TG_CHAT_ID می‌تواند خالی باشد؛ بات خودش کشفش می‌کند
    messages: [],
  };

  try {
    // ۱) صرافی فعال (با زنجیرهٔ fallback) — صرافی ترجیحی از اجرای قبلیِ موفق اول تلاش می‌شود
    const { provider, tickers, errors: tErr } = await providers.getTickers(opts.preferredProvider || null);
    result.provider = provider;
    if (tErr.length) result.errors.push(...tErr);
    log(`صرافی داده: ${provider} (${tickers.length} جفت‌ارز)`);

    // ۲) ۱۰۰ ارز برتر از نظر مارکت‌کپ (CoinGecko) — با جایگزینِ حجمی
    const coins = await providers.getTopCoins();
    if (!coins) result.errors.push('CoinGecko در دسترس نبود؛ رتبه‌بندی حجمی جایگزین شد');
    const { universe, skippedNoPair } = strategy.buildUniverse(coins, tickers);
    result.topN = coins ? coins.length : tickers.length;
    result.matchedPairs = universe.length;
    log(`universe: ${universe.length} ارز از ${result.topN} (بدون جفت‌ارز در ${provider}: ${skippedNoPair.length})`);

    // ۳) کاندیدها (پری‌فیلتر ارزان روی همهٔ universe)
    const candidates = strategy.preselectCandidates(universe);
    result.candidates = candidates.map(c => c.symbol);
    log(`کاندیدهای تحلیل عمیق (${candidates.length}): ${result.candidates.join(', ')}`);

    // ۴) وضعیت بازار: BTC + شاخص ترس و طمع
    const btcEntry = candidates.find(c => c.symbol === 'BTC');
    let btcData = null;
    if (btcEntry) {
      try {
        btcData = await providers.getKlines(provider, 'BTC', config.QUOTE, '1h', config.KLINE_1H_LIMIT);
      } catch (e) { result.errors.push(`BTC 1h: ${e.message}`); }
    }
    const ctx = strategy.marketRegime(btcData);
    const fng = await providers.getFearGreed();
    if (fng) ctx.fng = fng;
    result.regime = ctx.regime;
    result.fng = fng;
    log(`وضعیت بازار: ${ctx.regime}${fng ? ` | ترس‌و‌طمع: ${fng.value} (${fng.label})` : ''}`);

    // ۵) دریافت کندل‌های ۳ تایم‌فریمی برای همهٔ کاندیدها به‌صورت موازی
    const analyzed = [];
    const kErr = [];
    const jobs = candidates.map(c => ({ c }));
    const results = await providers.mapLimit(jobs, config.FETCH_CONCURRENCY, async (job) => {
      const data = {};
      for (const tf of strategy.TF) {
        const limit = tf === '15m' ? config.KLINE_15M_LIMIT : (tf === '1h' ? config.KLINE_1H_LIMIT : config.KLINE_4H_LIMIT);
        data[tf] = await providers.getKlines(provider, job.c.symbol, config.QUOTE, tf, limit);
      }
      return data;
    });
    results.forEach((r, i) => {
      const c = jobs[i].c;
      if (r.ok) {
        try {
          const res = strategy.analyzeSymbol(c, r.value, ctx);
          if (res) analyzed.push(res);
          else kErr.push(`${c.symbol}: دادهٔ ناکافی`);
        } catch (e) {
          kErr.push(`${c.symbol}: تحلیل ناموفق (${e.message})`);
        }
      } else {
        kErr.push(`${c.symbol}: ${r.error.message}`);
      }
    });
    result.analyzed = analyzed.length;
    if (kErr.length) result.errors.push(...kErr.slice(0, 5));
    log(`تحلیل کامل شد: ${analyzed.length} ارز`);

    // ۶) پیش‌بینی‌ها: ارزیابی pendingهای قبلی با آخرین قیمت‌ها + انتخاب پیش‌بینی‌های جدید
    const priceMap = new Map();
    for (const t of tickers) {
      const base = String(t.pair || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (base.endsWith(config.QUOTE) && base.length > config.QUOTE.length) {
        const sym = base.slice(0, base.length - config.QUOTE.length);
        if (Number.isFinite(t.last) && !priceMap.has(sym)) priceMap.set(sym, t.last);
      }
    }
    const priceOf = (sym) => priceMap.get(sym);
    const nowMs = Date.now();
    const ttlMs = config.PREDICTION_TTL_HOURS * 3600 * 1000;
    const stats = state.getPredStats(); // آمار hit/miss تاریخی هر ارز
    const { evaluated, stillPending, statUpdates } = evaluatePredictions(state.getPredictions(), priceOf, nowMs, ttlMs);
    for (const u of statUpdates) updatePredStats(stats, u.symbol, u.status);
    const pendingSymbols = stillPending.map(p => p.symbol);
    const newPreds = selectPredictions(analyzed, pendingSymbols, config.PREDICTION_THRESHOLD, config.PREDICTION_COUNT, stats, nowMs, ttlMs);
    // ادغام + سقف نگهداری (قدیمی‌ترین pendingها حذف می‌شوند)
    let tracked = [...stillPending, ...newPreds];
    if (tracked.length > config.PREDICTION_MAX_TRACKED) tracked = tracked.slice(tracked.length - config.PREDICTION_MAX_TRACKED);
    state.setPredictions(tracked);
    state.setPredStats(stats);
    result.predictions = newPreds;
    result.reviewEvaluated = evaluated.map(p => `${p.symbol}:${p.status === 'hit' ? 'Hit' : 'Miss'}${p.expired ? '(منقضی)' : ''}`);
    if (evaluated.length) log(`ارزیابی پیش‌بینی‌ها: ${result.reviewEvaluated.join(', ')}`);
    log(`پیش‌بینی‌های جدید (${newPreds.length}): ${newPreds.map(p => p.symbol).join(', ') || '—'}`);

    // ۷) ارسال دو باکس به تلگرام — دقیقاً مطابق قالب، بدون هیچ توضیح اضافه
    if (!dryRun) {
      const reviewText = tg.buildReviewMessage([...evaluated, ...stillPending]);
      if (reviewText) {
        const r = await tg.sendTelegram(reviewText, null);
        if (r.note) log(r.note);
        if (r.sent && r.reason) log(r.reason);
        result.messages.push({ symbol: '_review_', ok: r.sent, reason: r.reason, text: reviewText });
        if (r.sent) { result.sent++; log('باکس ۱ (بررسی) ارسال شد'); }
        else log(`ارسال باکس ۱ ناموفق: ${r.reason}`);
      }
      const predText = tg.buildPredictionsMessage(newPreds);
      if (predText) {
        const r = await tg.sendTelegram(predText, null);
        if (r.note) log(r.note);
        if (r.sent && r.reason) log(r.reason);
        result.messages.push({ symbol: '_predictions_', ok: r.sent, reason: r.reason, text: predText });
        if (r.sent) { result.sent++; log('باکس ۲ (پیش‌بینی‌ها) ارسال شد'); }
        else log(`ارسال باکس ۲ ناموفق: ${r.reason}`);
      }
      if (!reviewText && !predText) log('هیچ باکسی برای ارسال نبود');
    } else {
      // dry-run: باکس‌ها را می‌سازیم ولی نمی‌فرستیم
      const reviewText = tg.buildReviewMessage([...evaluated, ...stillPending]);
      if (reviewText) result.messages.push({ symbol: '_review_', ok: false, reason: 'dry-run', text: reviewText });
      const predText = tg.buildPredictionsMessage(newPreds);
      if (predText) result.messages.push({ symbol: '_predictions_', ok: false, reason: 'dry-run', text: predText });
    }

    result.ok = true;
  } catch (e) {
    result.ok = false;
    result.error = e.message;
    result.errors.push(e.message);
  }

  result.durationMs = Date.now() - t0;
  return result;
}

// ---------- توابع خالص پیش‌بینی (قابل تست) ----------
// چرخهٔ هر پیش‌بینی: pending → (قیمت به بازهٔ ورود برسد → entered) → Hit (تارگت) / Miss (حدضرر یا انقضا)
// قواعد ضد «همه pending ماندن»: ① تا قیمت به بازهٔ ورود نزده باشد شمرده نمی‌شود؛ ② هر پیش‌بینی حداکثر
// PREDICTION_TTL_HOURS ساعت عمر دارد — بعد از آن Miss (منقضی) می‌شود و جایش برای پیش‌بینی تازه آزاد می‌شود.
function evaluatePredictions(tracked, priceOf, nowMs = Date.now(), ttlMs = 24 * 3600 * 1000) {
  const evaluated = [], stillPending = [], statUpdates = [];
  for (const raw of (tracked || []).filter(x => x && x.status === 'pending')) {
    const p = { ...raw, entered: !!raw.entered, createdAt: raw.createdAt || nowMs, expiresAt: raw.expiresAt || (raw.createdAt || nowMs) + ttlMs };
    const expired = nowMs > p.expiresAt;
    const price = priceOf(p.symbol);
    if (Number.isFinite(price) && !p.entered && price >= p.entryLow && price <= p.entryHigh) {
      p.entered = true; // قیمت به بازهٔ ورود خورد — از اینجا معامله فعال است
    }
    if (Number.isFinite(price) && p.entered) {
      if (price <= p.sl) { evaluated.push({ ...p, status: 'miss' }); statUpdates.push({ symbol: p.symbol, status: 'miss' }); continue; } // حدضرر اول — محافظه‌کارانه
      if (price >= p.target) { evaluated.push({ ...p, status: 'hit' }); statUpdates.push({ symbol: p.symbol, status: 'hit' }); continue; }
    }
    if (expired) { evaluated.push({ ...p, status: 'miss', expired: true }); statUpdates.push({ symbol: p.symbol, status: 'miss' }); continue; } // انقضای افق ۲۴ ساعته
    stillPending.push(p);
  }
  return { evaluated, stillPending, statUpdates };
}

// وین‌ریت تاریخی هر ارز از آمار Hit/Miss — بدون سابقه → null (در باکس «new» نمایش داده می‌شود)
function winrateFromStats(stats, symbol) {
  const s = stats && stats[symbol];
  if (!s || !((s.hit + s.miss) > 0)) return null;
  return (s.hit / (s.hit + s.miss)) * 100;
}

// به‌روزرسانی آمار وین‌ریت هر ارز (hit/miss تعداد کل)
function updatePredStats(stats, symbol, status) {
  if (!stats || (status !== 'hit' && status !== 'miss')) return stats;
  const s = stats[symbol] || (stats[symbol] = { hit: 0, miss: 0 });
  s[status]++;
  return stats;
}

// انتخاب پیش‌بینی‌های جدید: امتیاز >= آستانه (winrate هدف 50%)، بدون نمونهٔ pending تکراری، اولویت امتیاز بالاتر
function selectPredictions(scored, pendingSymbols, threshold, count, stats, nowMs = Date.now(), ttlMs = 24 * 3600 * 1000) {
  const taken = new Set(pendingSymbols || []);
  return (scored || [])
    .filter(s => s && s.levels && Number.isFinite(s.score) && s.score >= threshold && !taken.has(s.symbol))
    .sort((a, b) => b.score - a.score)
    .slice(0, count)
    .map(s => ({
      symbol: s.symbol,
      entryLow: s.levels.entryLow, entryHigh: s.levels.entryHigh,
      target: s.levels.target, targetPct: s.levels.targetPct,
      sl: s.levels.sl, slPct: s.levels.slPct,
      score: s.score,
      winrate: winrateFromStats(stats, s.symbol),
      status: 'pending', entered: false,
      createdAt: nowMs, expiresAt: nowMs + ttlMs,
    }));
}

module.exports = { runScan, evaluatePredictions, selectPredictions, winrateFromStats, updatePredStats };
