'use strict';

// ---------- ارسال پیام تلگرام + قالب‌بندی پیام‌های سیگنال ----------

const config = require('./config');
const { fmtPrice, fmtUsd, fmtPct, escapeHtml, SETUP_FA, REGIME_FA } = require('./format');

// چت‌های مقصد: TG_CHAT_ID می‌تواند چند آی‌دی با کاما باشد (مثلاً 111,-222,333)
// گروه‌ها با عدد منفی؛ اگر Secret خالی باشد، بات آی‌دی‌ها را از getUpdates خودکار کشف می‌کند.
function parseChatIds(raw) {
  return String(raw || '')
    .split(/[,;\s]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

let activeChatIds = parseChatIds(config.TG_CHAT_ID);
let discoveryTried = false;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

// استخراج چت‌هایی که اخیراً به بات پیام داده‌اند (تابع خالص — قابل تست)
function parseChatCandidates(json) {
  const byId = new Map();
  const upd = (json && Array.isArray(json.result)) ? json.result : [];
  for (const u of upd) {
    const chat = (u.message || u.edited_message || u.channel_post || u.my_chat_member || {}).chat;
    if (!chat || !Number.isFinite(chat.id)) continue;
    if (!['private', 'group', 'supergroup'].includes(chat.type)) continue;
    if (!byId.has(chat.id)) byId.set(chat.id, chat.type);
  }
  return [...byId.entries()].map(([id, type]) => ({ id, type }));
}

// کشف آی‌دی چت از getUpdates — شرط: یک بار به بات پیام داده شده باشد
async function discoverChatId() {
  try {
    const res = await fetch(`https://api.telegram.org/bot${config.TG_BOT_TOKEN}/getUpdates?limit=100`, {
      signal: AbortSignal.timeout(10000),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || !j.ok) return { error: j.description || ('HTTP ' + res.status) };
    return { candidates: parseChatCandidates(j) };
  } catch (e) {
    return { error: e.message };
  }
}

async function postMessage(chatId, text, parseMode = 'HTML') {
  const res = await fetch(`https://api.telegram.org/bot${config.TG_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      ...(parseMode ? { parse_mode: parseMode } : {}),
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const j = await res.json().catch(() => ({}));
  return { res, j };
}

async function sendTelegram(text, parseMode = 'HTML') {
  if (!config.TG_BOT_TOKEN) return { sent: false, reason: 'Secret TG_BOT_TOKEN تنظیم نشده (Settings → Secrets and variables → Actions)' };

  const notes = [];
  // حالت الف: Secret آی‌دی ندارد → یک بار از getUpdates کشف کن (ممکن است چند چت باشد)
  if (!activeChatIds.length && !discoveryTried) {
    discoveryTried = true;
    const d = await discoverChatId();
    if (d.error) return { sent: false, reason: `Secret TG_CHAT_ID تنظیم نشده و کشف خودکار هم ناموفق بود: ${d.error}` };
    if (!d.candidates.length) {
      return { sent: false, reason: 'Secret TG_CHAT_ID تنظیم نشده و هیچ چتی اخیراً به بات پیام نداده. اول به بات /start بدهید؛ از این به بعد بات خودش آی‌دی را کشف می‌کند (یا از api.telegram.org/bot<TOKEN>/getUpdates بگیرید)' };
    }
    activeChatIds = d.candidates.map(c => c.id);
    notes.push(`TG_CHAT_ID خودکار کشف شد: ${activeChatIds.join(', ')} — برای پایداری همین مقدار (با کاما) را در Secret TG_CHAT_ID ثبت کنید`);
  }
  if (!activeChatIds.length) return { sent: false, reason: 'هیچ آی‌دی چتی برای ارسال نیست — TG_CHAT_ID را در Secrets تنظیم کنید یا خالی بگذارید تا کشف شود' };

  // ارسال به همهٔ چت‌ها؛ نتیجهٔ هر چت جداگانه ثبت می‌شود
  const perChat = [];
  for (const chatId of activeChatIds) {
    const { res, j } = await postMessage(chatId, text, parseMode);
    if (res.ok && j.ok) { perChat.push({ chatId, ok: true }); continue; }
    const desc = j.description || ('HTTP ' + res.status);
    if (/unauthorized/i.test(desc)) {
      return { sent: false, reason: 'توکن بات نامعتبر است (Unauthorized) — TG_BOT_TOKEN را از BotFather چک کنید' + (notes.length ? ` | ${notes.join(' | ')}` : '') };
    }
    // فقط وقتی تک‌آی‌دی است که کشف خودکار جایگزین کند؛ در حالت چندآی‌دیه لیست کاربر محترم است
    if (/chat not found/i.test(desc) && !discoveryTried && activeChatIds.length === 1) {
      discoveryTried = true;
      const d = await discoverChatId();
      if (d.candidates && d.candidates.length) {
        activeChatIds = d.candidates.map(c => c.id);
        notes.push(`TG_CHAT_ID قبلی نامعتبر بود؛ خودکار کشف شد: ${activeChatIds.join(', ')} — این مقدار را در Secret TG_CHAT_ID ثبت کنید`);
        for (const cid of activeChatIds) {
          const r2 = await postMessage(cid, text, parseMode);
          perChat.push({ chatId: cid, ok: r2.res.ok && r2.j.ok, reason: r2.res.ok && r2.j.ok ? undefined : (r2.j.description || 'HTTP ' + r2.res.status) });
        }
        break;
      }
      perChat.push({ chatId, ok: false, reason: `${desc} — راه‌حل: به بات یک بار پیام بدهید (/start) و آی‌دی درست را از api.telegram.org/bot<TOKEN>/getUpdates بردارید` });
      continue;
    }
    if (res.status === 429) {
      const ra = Number(j.parameters && j.parameters.retry_after) || 3;
      await sleep(Math.min(ra * 1000, 8000));
      const r2 = await postMessage(chatId, text, parseMode);
      perChat.push({ chatId, ok: r2.res.ok && r2.j.ok, reason: r2.res.ok && r2.j.ok ? undefined : (r2.j.description || 'HTTP ' + r2.res.status) });
      continue;
    }
    perChat.push({ chatId, ok: false, reason: desc });
  }

  const okCount = perChat.filter(p => p.ok).length;
  const fails = perChat.filter(p => !p.ok);
  const out = { sent: okCount > 0 };
  if (notes.length) out.note = notes.join(' | ');
  if (fails.length) {
    const f = fails.map(x => `${x.chatId} (${x.reason})`).join(' | ');
    out.reason = out.sent ? `به ${okCount} از ${perChat.length} چت ارسال شد؛ ناموفق: ${f}` : f;
  }
  return out;
}

// ---------- پیام سیگنال خرید ----------
function buildSignalMessage(sig) {
  const L = sig.levels, S = sig.stats;
  const lines = [];
  lines.push(`🟢 <b>سیگنال خرید — ${escapeHtml(sig.symbol)}/${config.QUOTE}</b>`);
  lines.push(`🏅 امتیاز: <b>${sig.score}/100</b> | ستاپ: <b>${SETUP_FA[sig.setup] || sig.setup}</b>`);
  const regimeTxt = `${REGIME_FA[S.regime] || S.regime}`;
  const fngTxt = S.fng ? ` | ترس‌و‌طمع: ${S.fng.value} (${S.fng.label})` : '';
  lines.push(`🕒 تایم‌فریم: 1h + تأیید 15m | بازار: ${regimeTxt}${fngTxt}`);
  lines.push('');
  lines.push(`💰 ورود: ${fmtPrice(L.entryLow)} – ${fmtPrice(L.entryHigh)}`);
  lines.push(`🛑 حد ضرر: <b>${fmtPrice(L.sl)}</b> (${fmtPct(L.slPct)})`);
  lines.push(`🎯 تارگت ۱: ${fmtPrice(L.tp1)} (${fmtPct(L.tp1Pct)})`);
  lines.push(`🎯 تارگت ۲: ${fmtPrice(L.tp2)} (${fmtPct(L.tp2Pct)})`);
  lines.push(`🎯 تارگت ۳: ${fmtPrice(L.tp3)} (${fmtPct(L.tp3Pct)})`);
  lines.push(`📐 ریسک/ریوارد تارگت ۱: 1:${L.rr.toFixed(2)}`);
  // راهنمای حجم: ریسک ۱٪ از سرمایهٔ فرضی ۱۰۰۰ دلاری
  const qty = 10 / L.risk;
  lines.push(`💼 حجم (نمونه): با ریسک ۱٪ از 1000 ${config.QUOTE} ≈ ${qty < 1 ? qty.toPrecision(3) : qty.toFixed(qty < 100 ? 2 : 0)} واحد (~${fmtUsd(qty * L.entry)})`);
  lines.push('');
  lines.push(`📊 حجم روزانه: ${fmtUsd(S.quoteVol)}${sig.rank ? ` | رتبهٔ مارکت‌کپ: #${sig.rank}` : ''} | تغییر ۲۴h: ${fmtPct(S.chg24)}`);
  if (sig.reasons && sig.reasons.length) {
    lines.push('');
    lines.push('📌 <b>دلایل کلیدی:</b>');
    for (const r of sig.reasons) lines.push(`• ${escapeHtml(r)}`);
  }
  if (sig.penalties && sig.penalties.length) {
    lines.push('');
    lines.push('⚠️ <b>هشدارها / کسر امتیاز:</b>');
    for (const p of sig.penalties.slice(0, 3)) lines.push(`• ${escapeHtml(p)}`);
  }
  lines.push('');
  lines.push('ℹ️ خروجی الگوریتم است، نه توصیهٔ مالی. مدیریت ریسک و حجم با خودتان است.');
  return lines.join('\n');
}

// ---------- پیام «نزدیک به سیگنال» ----------
function buildNearMessage(nearList, ctx) {
  const lines = [];
  lines.push(`👀 <b>نزدیک به سیگنال خرید</b> (امتیاز ${config.NEAR_THRESHOLD}–${config.SIGNAL_THRESHOLD - 1})`);
  const regimeTxt = ctx.regime ? `بازار: ${REGIME_FA[ctx.regime] || ctx.regime}` : '';
  if (regimeTxt) lines.push(`🌐 ${regimeTxt}`);
  lines.push('');
  for (const n of nearList) {
    const setupTxt = SETUP_FA[n.setup] || n.setup;
    lines.push(`• <b>${escapeHtml(n.symbol)}/${config.QUOTE}</b> — امتیاز ${n.score} — ${setupTxt}`);
    if (n.topReason) lines.push(`  ↳ ${escapeHtml(n.topReason)}`);
  }
  lines.push('');
  lines.push('ℹ️ این ارزها هنوز به آستانهٔ سیگنال کامل نرسیده‌اند؛ فقط برای پایش.');
  return lines.join('\n');
}

// ---------- پیام وضعیت اسکن ----------
function buildStatusMessage(result) {
  const lines = [];
  lines.push('📡 <b>گزارش اسکن بازار</b>');
  lines.push(`⏱ زمان اجرا: ${(result.durationMs / 1000).toFixed(1)} ثانیه | صرافی داده: ${result.provider}`);
  lines.push(`🔍 بررسی شد: ${result.topN} ارز برتر | جفت‌ارز یافت‌شده: ${result.matchedPairs} | تحلیل عمیق: ${result.analyzed}`);
  if (result.signals && result.signals.length) {
    lines.push(`🟢 سیگنال ارسال‌شده: ${result.sent}`);
  } else {
    lines.push('⚪ در این اسکن ستاپ خریدِ معتبری با امتیاز کافی پیدا نشد.');
  }
  if (result.errors && result.errors.length) lines.push(`⚠️ خطاها: ${result.errors.slice(0, 3).join(' | ')}`);
  return lines.join('\n');
}

// ---------- پیام «چیزی پیدا نشد» — در حالت ALWAYS_REPORT بعد از هر اسکن بدون سیگنال ----------
function buildNoResultMessage(result, ctx, nearList, topList) {
  const lines = [];
  lines.push('🔍 <b>گزارش اسکن بازار — ستاپ خرید معتبری پیدا نشد</b>');
  const regimeTxt = ctx && ctx.regime ? (REGIME_FA[ctx.regime] || ctx.regime) : '—';
  const fngTxt = ctx && ctx.fng ? ` | ترس‌و‌طمع: ${ctx.fng.value} (${ctx.fng.label})` : '';
  lines.push(`🌐 بازار BTC: ${regimeTxt}${fngTxt}`);
  lines.push(`📊 صرافی: ${result.provider || '—'} | بررسی شد: ${result.topN} ارز برتر | تحلیل عمیق: ${result.analyzed}`);
  if (nearList && nearList.length) {
    lines.push('');
    lines.push(`👀 <b>نزدیک به سیگنال</b> (امتیاز ${config.NEAR_THRESHOLD}–${config.SIGNAL_THRESHOLD - 1}):`);
    for (const n of nearList.slice(0, 5)) lines.push(`• <b>${escapeHtml(n.symbol)}</b> — امتیاز ${n.score}/100 — ${SETUP_FA[n.setup] || n.setup}`);
  } else if (topList && topList.length) {
    lines.push('');
    lines.push('📈 بالاترین امتیازها (هنوز زیر آستانه):');
    for (const s of topList.slice(0, 3)) lines.push(`• <b>${escapeHtml(s.symbol)}</b> — امتیاز ${s.score}/100 — ${SETUP_FA[s.setup] || s.setup}`);
  }
  if (result.errors && result.errors.length) {
    lines.push('');
    lines.push(`⚠️ ${escapeHtml(result.errors[0])}`);
  }
  lines.push('');
  lines.push('ℹ️ این بات فقط سیگنال خرید (Long) صادر می‌کند؛ این پیام یعنی فعلاً هیچ ستاپ باکیفیتی برای خرید نیست.');
  return lines.join('\n');
}

// ---------- دو باکس پیش‌بینی (قالب دقیق — بدون هیچ توضیح اضافه) ----------
const PRED_LABEL = { hit: 'Hit', miss: 'Miss', pending: 'Pending' };
const PRED_ORDER = { hit: 0, miss: 1, pending: 2 };

// باکس ۱: بررسی پیش‌بینی‌های قبلی — «SYMBOL | Hit/Miss/Pending» (Hitها، بعد Missها، بعد Pendingها)
function buildReviewMessage(tracked) {
  const rows = (tracked || [])
    .filter(p => p && p.symbol && PRED_LABEL[p.status])
    .sort((a, b) => (PRED_ORDER[a.status] - PRED_ORDER[b.status]))
    .map(p => `${p.symbol} | ${PRED_LABEL[p.status]}`);
  return rows.length ? rows.join('\n') : '';
}

// درصد اعشاری هوشمند: عدد صحیح بدون اعشار، وگرنه یک رقم اعشار
function pctSmart(v) {
  if (!Number.isFinite(v)) return '—';
  const r = Math.round(v * 10) / 10;
  return Number.isInteger(r) ? String(r) : r.toFixed(1);
}

// باکس ۲: پیش‌بینی‌های جدید — «SYMBOL | winrate | ورود | تارگت (%) | حدضرر(%)» — پارامتر دوم = وین‌ریت تاریخی ارز
// winrate برحسب درصد (مثلاً 67 یا 62.5)؛ بدون سابقه → «new». همهٔ قیمت‌ها تتر.
function buildPredictionsMessage(preds) {
  const rows = (preds || [])
    .filter(p => p && p.symbol && Number.isFinite(p.target) && Number.isFinite(p.sl))
    .map(p => `${p.symbol} | ${Number.isFinite(p.winrate) ? pctSmart(p.winrate) + '%' : 'new'} | ${fmtPrice(p.entryLow)}-${fmtPrice(p.entryHigh)} | ${fmtPrice(p.target)} (${pctSmart(p.targetPct)}%) | ${fmtPrice(p.sl)}(${pctSmart(Math.abs(p.slPct))}%)`);
  return rows.length ? rows.join('\n') : '';
}

function buildCycleMessage(data) {
  const lines = [];
  const regime = REGIME_FA[data.regime] || (data.regime === 'unknown' ? 'نامشخص؛ صدور سیگنال متوقف' : data.regime || '—');
  lines.push('<b>CryptoBot | گزارش اسکن ۱۵ دقیقه‌ای</b>');
  lines.push(`زمان: ${escapeHtml(data.timestamp || new Date().toISOString())}`);
  lines.push(`صرافی: <b>${escapeHtml(data.provider || '—')}</b> | رژیم BTC: <b>${escapeHtml(regime)}</b>`);
  lines.push(`بازار: ${data.topN || 0} ارز | جفت‌ارز: ${data.matchedPairs || 0} | تحلیل موفق: ${data.analyzed || 0}`);
  if (data.fng && Number.isFinite(data.fng.value)) lines.push(`ترس و طمع: ${data.fng.value} (${escapeHtml(data.fng.label || '')})`);
  if (data.regimeDetail) lines.push(`<i>${escapeHtml(data.regimeDetail)}</i>`);
  lines.push('');
  if (data.predictions && data.predictions.length) {
    lines.push('<b>پیشنهادهای جدید</b>');
    for (const prediction of data.predictions.slice(0, 5)) {
      const wr = Number.isFinite(prediction.winrate) ? `${prediction.winrate.toFixed(1)}٪ (${prediction.winrateN} نمونه؛ ${escapeHtml(prediction.winrateScope || 'نماد')})` : `دادهٔ کافی نیست (${prediction.winrateN || 0} نمونه)`;
      lines.push(`<b>${escapeHtml(prediction.symbol)}</b> | امتیاز ${prediction.score}/100 | ${escapeHtml(SETUP_FA[prediction.setup] || prediction.setup)} | WR: ${wr}`);
      lines.push(`ورود ${fmtPrice(prediction.entryLow)}–${fmtPrice(prediction.entryHigh)} | هدف ${fmtPrice(prediction.target)} (+${prediction.targetPct.toFixed(2)}٪) | حدضرر ${fmtPrice(prediction.sl)} (${prediction.slPct.toFixed(2)}٪) | R/R ${prediction.rr.toFixed(2)}`);
    }
  } else {
    lines.push('<b>پیشنهاد جدیدی در این اسکن تأیید نشد.</b>');
  }
  if (data.evaluated && data.evaluated.length) {
    const labels = { hit: 'هدف', miss: 'حدضرر', ambiguous: 'برخورد مبهم در یک کندل (محاسبهٔ محافظه‌کارانه)', expired: 'منقضی بدون ورود', timeout: 'خروج زمانی', unresolved: 'نتیجه نامشخص؛ دادهٔ خروج کافی نبود' };
    lines.push('');
    lines.push('<b>نتایج بسته‌شده</b>');
    for (const item of data.evaluated.slice(0, 10)) {
      const pnl = Number.isFinite(item.netReturnPct) ? ` | بازده خالص تخمینی ${item.netReturnPct.toFixed(2)}٪` : '';
      lines.push(`${escapeHtml(item.symbol)}: ${labels[item.status] || item.status}${pnl}`);
    }
  }
  const pendingItems = data.pending || [];
  const pending = pendingItems.slice(0, 8);
  lines.push('');
  lines.push(`<b>پیش‌بینی‌های باز:</b> ${pendingItems.length}${pendingItems.length > pending.length ? ' مورد نمایش محدود شد' : ''}`);
  if (pending.length) lines.push(pending.map(item => escapeHtml(item.symbol)).join('، '));
  if (data.errors && data.errors.length) {
    lines.push('');
    lines.push('<b>هشدارهای اجرا</b>');
    for (const error of data.errors.slice(0, 3)) lines.push(`• ${escapeHtml(error)}`);
  }
  lines.push('');
  lines.push('این گزارش خروجی الگوریتم است؛ قبل از معامله، قیمت و شرایط اجرای سفارش را بررسی کنید.');
  let message = lines.join('\n');
  if (message.length > 3900) message = `${message.slice(0, 3850)}\n…`;
  return message;
}

module.exports = { sendTelegram, buildSignalMessage, buildNearMessage, buildStatusMessage, buildNoResultMessage, parseChatCandidates, parseChatIds, discoverChatId, buildReviewMessage, buildPredictionsMessage, buildCycleMessage };
