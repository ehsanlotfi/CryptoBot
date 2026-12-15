'use strict';

// ---------- موتور اسکن: اجرای یک دور کامل بررسی بازار ----------

const config = require('./config');
const providers = require('./providers');
const strategy = require('./strategy');
const state = require('./state-file');
const tg = require('./telegram');

// پیام وضعیت قلبی: اگر هیچ سیگنالی ارسال نشد، هر X ساعت یک گزارش «همه‌چیز کار می‌کند»
const HEARTBEAT_HOURS = (() => {
  const v = Number(process.env.STATUS_HEARTBEAT_HOURS);
  return Number.isFinite(v) ? v : 24; // پیش‌فرض: یک بار در روز؛ 0 = خاموش
})();

async function runScan(opts = {}) {
  const log = typeof opts.log === 'function' ? opts.log : (() => {});
  const dryRun = !!opts.dryRun;
  const t0 = Date.now();
  const result = {
    ok: false,
    durationMs: 0, provider: null, topN: 0, matchedPairs: 0,
    analyzed: 0, candidates: [], signals: [], near: [],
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

    // ۶) جدا کردن سیگنال‌های کامل و «نزدیک به سیگنال»
    analyzed.sort((a, b) => b.score - a.score);
    const signals = analyzed.filter(s => s.score >= config.SIGNAL_THRESHOLD);
    const nearAll = analyzed.filter(s => s.score >= config.NEAR_THRESHOLD && s.score < config.SIGNAL_THRESHOLD);
    result.signals = signals.map(s => ({ symbol: s.symbol, score: s.score, setup: s.setup, rr: s.levels.rr }));
    result.near = nearAll.map(s => ({ symbol: s.symbol, score: s.score, setup: s.setup }));

    // ۷) ارسال سیگنال‌ها (با cooldown و سقف تعداد)
    if (!dryRun) {
      const toSend = signals.slice(0, config.MAX_SIGNALS_PER_RUN);
      for (const sig of toSend) {
        const key = `sig:${config.QUOTE}:${sig.symbol}:${sig.setup}`;
        const fresh = await state.acquire(key, config.COOLDOWN_HOURS * 3600);
        if (!fresh) { result.skippedDup++; log(`${sig.symbol}: در cooldown بود، ارسال نشد`); continue; }
        const msg = tg.buildSignalMessage(sig);
        const r = await tg.sendTelegram(msg);
        if (r.note) log(r.note);
        if (r.sent && r.reason) log(r.reason); // ارسال جزئی: بعضی چت‌ها ناموفق
        result.messages.push({ symbol: sig.symbol, ok: r.sent, reason: r.reason, text: msg });
        if (r.sent) { result.sent++; log(`ارسال شد: ${sig.symbol} (${sig.score})`); }
        else log(`ارسال ناموفق: ${sig.symbol} — ${r.reason}`);
      }
      // هیچ سیگنالی ارسال نشد → پیام وضعیت به تلگرام
      if (result.sent === 0) {
        if (config.ALWAYS_REPORT) {
          // در هر اجرا پیام «چیزی پیدا نشد» + نزدیک‌ترین‌ها (همیشه پیام بده)
          const msg = tg.buildNoResultMessage(result, ctx, nearAll, analyzed.slice(0, 3));
          const r = await tg.sendTelegram(msg);
          if (r.note) log(r.note);
          if (r.sent && r.reason) log(r.reason); // ارسال جزئی: بعضی چت‌ها ناموفق
          result.messages.push({ symbol: '_noresult_', ok: r.sent, reason: r.reason, text: msg });
          if (r.sent) result.sent++;
        } else {
          // حالت قدیمی: پیام «نزدیک به سیگنال» با cooldown + heartbeat روزانه
          if (config.SEND_NEAR && nearAll.length) {
            const nearList = nearAll.slice(0, config.NEAR_MAX_ITEMS);
            const key = `near:${config.QUOTE}:${nearList.map(n => n.symbol).sort().join('-').slice(0, 120)}`;
            const fresh = await state.acquire(key, config.NEAR_COOLDOWN_HOURS * 3600);
            if (fresh) {
              const msg = tg.buildNearMessage(nearList, ctx);
              const r = await tg.sendTelegram(msg);
              if (r.note) log(r.note);
              if (r.sent && r.reason) log(r.reason);
              result.messages.push({ symbol: '_near_', ok: r.sent, reason: r.reason, text: msg });
              if (r.sent) result.sent++;
            } else {
              result.skippedDup++;
            }
          }
          if (result.sent === 0 && HEARTBEAT_HOURS > 0) {
            const dayKey = `hb:${config.QUOTE}:${Math.floor(Date.now() / (HEARTBEAT_HOURS * 3600 * 1000))}`;
            const fresh = await state.acquire(dayKey, HEARTBEAT_HOURS * 3600 + 3600);
            if (fresh) {
              const msg = tg.buildStatusMessage(result);
              const r = await tg.sendTelegram(msg);
              if (r.note) log(r.note);
              if (r.sent && r.reason) log(r.reason);
              result.messages.push({ symbol: '_status_', ok: r.sent, reason: r.reason, text: msg });
              if (r.sent) result.sent++;
            }
          }
        }
      }
    } else {
      // dry-run: پیام‌ها را می‌سازیم ولی نمی‌فرستیم
      for (const sig of signals.slice(0, config.MAX_SIGNALS_PER_RUN)) {
        result.messages.push({ symbol: sig.symbol, ok: false, reason: 'dry-run', text: tg.buildSignalMessage(sig) });
      }
      if (signals.length === 0) {
        if (config.ALWAYS_REPORT) {
          result.messages.push({ symbol: '_noresult_', ok: false, reason: 'dry-run', text: tg.buildNoResultMessage(result, ctx, nearAll, analyzed.slice(0, 3)) });
        } else if (config.SEND_NEAR && nearAll.length) {
          result.messages.push({ symbol: '_near_', ok: false, reason: 'dry-run', text: tg.buildNearMessage(nearAll.slice(0, config.NEAR_MAX_ITEMS), ctx) });
        }
      }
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

module.exports = { runScan };
