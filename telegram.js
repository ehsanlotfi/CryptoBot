'use strict';

// ---------- ارسال پیام تلگرام + قالب پیام لیست اشتراک سهام صندوق‌های اهرمی ----------

const config = require('./config');

// چت‌های مقصد: TG_CHAT_ID می‌تواند چند آی‌دی با کاما باشد. اگر خالی باشد، بات آی‌دی‌ها را
// از getUpdates خودکار کشف می‌کند (شرط: یک بار به بات /start داده شده باشد).
function parseChatIds(raw) {
  return String(raw || '')
    .split(/[,;\s]+/)
    .map(s => s.trim())
    .filter(Boolean);
}

let activeChatIds = parseChatIds(config.TG_CHAT_ID);
let discoveryTried = false;
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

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

  const perChat = [];
  for (const chatId of activeChatIds) {
    const { res, j } = await postMessage(chatId, text, parseMode);
    if (res.ok && j.ok) { perChat.push({ chatId, ok: true }); continue; }
    const desc = j.description || ('HTTP ' + res.status);
    if (/unauthorized/i.test(desc)) {
      return { sent: false, reason: 'توکن بات نامعتبر است (Unauthorized) — TG_BOT_TOKEN را از BotFather چک کنید' + (notes.length ? ` | ${notes.join(' | ')}` : '') };
    }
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
      perChat.push({ chatId, cid, ok: r2.res.ok && r2.j.ok, reason: r2.res.ok && r2.j.ok ? undefined : (r2.j.description || 'HTTP ' + r2.res.status) });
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

// ---------- قالب پیام لیست ----------
// خط هر سهم دقیقاً مثل تمپلیت کاربر: «وبملت (5 صندوق)»
function overlapLine(entry, { showWeight = false } = {}) {
  const base = `${entry.symbol} (${entry.count} صندوق)`;
  if (!showWeight) return base;
  const weight = entry.totalWeight >= 0.1 ? entry.totalWeight.toFixed(1) : entry.totalWeight.toFixed(2);
  return `${base} — وزن کل ${weight}٪`;
}

function buildOverlapMessage(result) {
  const lines = [];
  lines.push(`📊 <b>سهام مشترک صندوق‌های اهرمی بورس</b> — ${result.topList.length} سهم برتر از ${result.fundsCount} صندوق`);
  const months = result.reportMonths ? `📅 گزارش عملکرد: ${result.reportMonths}` : '';
  if (months) lines.push(months);
  lines.push('');
  for (const entry of result.topList) lines.push(overlapLine(entry, { showWeight: config.SHOW_WEIGHT }));
  lines.push('');
  lines.push('ℹ️ رتبه‌بندی بر اساس تعداد صندوق‌هایی است که هر سهم را در آخرین پرتفوی ماهانهٔ خود دارند.');
  lines.push('ℹ️ منبع: گزارش‌های عملکرد ماهانهٔ صندوق‌ها (کدال). خروجی الگوریتم است، نه توصیهٔ خرید.');
  return lines.join('\n');
}

function buildHeartbeatMessage(result) {
  const lines = [];
  lines.push('⏱ <b>بات صندوق‌های اهرمی — وضعیت سالم</b>');
  lines.push(`🔍 بررسی شد: ${result.fundsCount} صندوق اهرمی | گزارش: ${result.reportMonths || '—'}`);
  lines.push(`📌 لیست ${result.topList.length} سهم برتر نسبت به آخرین ارسال تغییر نکرده است؛ سرِ لیدها:`);
  for (const entry of result.topList.slice(0, 3)) lines.push(overlapLine(entry));
  if (result.changedAt) lines.push(`🕒 آخرین تغییر لیست: ${new Date(result.changedAt).toLocaleString('fa-IR')}`);
  return lines.join('\n');
}

function buildErrorMessage(errors) {
  const lines = [];
  lines.push('⚠️ <b>اسکن صندوق‌های اهرمی ناموفق بود</b>');
  for (const e of errors.slice(0, 3)) lines.push(`• ${String(e).slice(0, 200)}`);
  lines.push('');
  lines.push('ℹ️ در اجرای بعدی دوباره تلاش می‌شود. اگر تکرار شد لاگ Actions را چک کنید.');
  return lines.join('\n');
}

module.exports = { parseChatIds, sendTelegram, buildOverlapMessage, buildHeartbeatMessage, buildErrorMessage, overlapLine };
