'use strict';

// ---------- ارسال پیام تلگرام + قالب‌بندی پیام‌های سیگنال ----------

const config = require('./config');
const { fmtPrice, fmtUsd, fmtPct, escapeHtml, SETUP_FA, REGIME_FA } = require('./format');

// آی‌دی چت فعال: از Secret می‌آید؛ اگر اشتباه یا خالی باشد، از getUpdates خودکار کشف می‌شود
let activeChatId = (config.TG_CHAT_ID || '').trim() || null;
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

async function postMessage(chatId, text) {
  const res = await fetch(`https://api.telegram.org/bot${config.TG_BOT_TOKEN}/sendMessage`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      parse_mode: 'HTML',
      disable_web_page_preview: true,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const j = await res.json().catch(() => ({}));
  return { res, j };
}

async function sendTelegram(text) {
  if (!config.TG_BOT_TOKEN) return { sent: false, reason: 'Secret TG_BOT_TOKEN تنظیم نشده (Settings → Secrets and variables → Actions)' };

  // حالت ۱: آی‌دی چت داریم → ارسال؛ اگر chat not found بود، یک بار خودکار کشف و تلاش مجدد
  if (activeChatId) {
    const { res, j } = await postMessage(activeChatId, text);
    if (res.ok && j.ok) return { sent: true };
    const desc = j.description || ('HTTP ' + res.status);
    if (/unauthorized/i.test(desc)) return { sent: false, reason: 'توکن بات نامعتبر است (Unauthorized) — TG_BOT_TOKEN را از BotFather چک کنید' };
    if (/chat not found/i.test(desc) && !discoveryTried) {
      discoveryTried = true;
      const d = await discoverChatId();
      if (d.error) return { sent: false, reason: `تلگرام: ${desc} | کشف خودکار آی‌دی هم ناموفق بود: ${d.error}` };
      if (!d.candidates.length) {
        return { sent: false, reason: `تلگرام: ${desc} — راه‌حل: اول در تلگرام به بات یک پیام بدهید (مثلاً /start)، بعد TG_CHAT_ID درست را از آدرس api.telegram.org/bot<TOKEN>/getUpdates بردارید و در Secrets جایگزین کنید` };
      }
      const pick = d.candidates.find(c => c.type === 'private') || d.candidates[0];
      activeChatId = pick.id;
      const note = `TG_CHAT_ID خودکار کشف شد: ${activeChatId} (${pick.type}) — برای پایداری، همین عدد را در Secret TG_CHAT_ID هم ثبت کنید`;
      const r2 = await postMessage(activeChatId, text);
      if (r2.res.ok && r2.j.ok) return { sent: true, note };
      return { sent: false, reason: `تلگرام: ${r2.j.description || ('HTTP ' + r2.res.status)}`, note };
    }
    if (res.status === 429) {
      const ra = Number(j.parameters && j.parameters.retry_after) || 3;
      await sleep(Math.min(ra * 1000, 8000));
      const r2 = await postMessage(activeChatId, text);
      if (r2.res.ok && r2.j.ok) return { sent: true };
      return { sent: false, reason: `تلگرام: ${r2.j.description || ('HTTP ' + r2.res.status)}` };
    }
    return { sent: false, reason: `تلگرام: ${desc}` };
  }

  // حالت ۲: آی‌دی چت نداریم → کشف خودکار از getUpdates
  discoveryTried = true;
  const d = await discoverChatId();
  if (d.error) return { sent: false, reason: `Secret TG_CHAT_ID تنظیم نشده و کشف خودکار هم ناموفق بود: ${d.error}` };
  if (!d.candidates.length) {
    return { sent: false, reason: 'Secret TG_CHAT_ID تنظیم نشده و هیچ چتی اخیراً به بات پیام نداده. اول به بات /start بدهید؛ از این به بعد بات خودش آی‌دی را کشف می‌کند (یا از api.telegram.org/bot<TOKEN>/getUpdates بگیرید)' };
  }
  const pick = d.candidates.find(c => c.type === 'private') || d.candidates[0];
  activeChatId = pick.id;
  const note = `TG_CHAT_ID خودکار کشف شد: ${activeChatId} (${pick.type}) — برای پایداری، همین عدد را در Secret TG_CHAT_ID هم ثبت کنید`;
  const { res, j } = await postMessage(activeChatId, text);
  if (res.ok && j.ok) return { sent: true, note };
  return { sent: false, reason: `تلگرام: ${j.description || ('HTTP ' + res.status)}`, note };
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

module.exports = { sendTelegram, buildSignalMessage, buildNearMessage, buildStatusMessage, buildNoResultMessage, parseChatCandidates, discoverChatId };
