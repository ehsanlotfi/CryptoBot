'use strict';

const fs = require('fs');
const state = require('./state-file');
const config = require('./config');
const { runScan } = require('./scan');
const { sendTelegram, buildOverlapMessage, buildHeartbeatMessage, buildErrorMessage, overlapLine } = require('./telegram');

const BOT_VERSION = '1.0';
const EVENT_FA = { schedule: 'زمان‌بندی‌شده', workflow_dispatch: 'دستی', push: 'push' };

// ساعت معاملهٔ بورس تهران: شنبه تا چهارشنبه 08:30–12:30 به وقت ایران (UTC+3:30)
// این گیت فقط وقتی SKIP_MARKET_CLOSED=1 مؤثر است؛ پیش‌فرض خاموش است چون گزارش‌های ماهانه
// معمولاً بعد از تعطیلی بازار منتشر می‌شوند.
function isTseMarketOpen(now = new Date()) {
  const iran = new Date(now.getTime() + 3.5 * 3600 * 1000);
  const day = iran.getUTCDay(); // 0=یکشنبه ... 4=پنجشنبه 5=جمعه 6=شنبه
  if (day === 5 || day === 4) return false; // پنجشنبه/جمعه تعطیل
  const minutes = iran.getUTCHours() * 60 + iran.getUTCMinutes();
  return minutes >= 8 * 60 + 15 && minutes <= 13 * 60 + 15;
}

function signatureOf(topList) {
  return topList.map(e => `${e.symbol}:${e.count}`).join('|');
}

async function main() {
  const runEvent = EVENT_FA[process.env.RUN_EVENT] || process.env.RUN_EVENT || 'نامشخص';
  console.log(`[bot] بات اشتراک صندوق‌های اهرمی — نسخه ${BOT_VERSION} | اجرا: ${runEvent}`);

  if (config.SKIP_MARKET_CLOSED && !isTseMarketOpen()) {
    console.log('[bot] بازار بورس تهران بسته است (SKIP_MARKET_CLOSED=1) — اجرا بدون کاری خاتمه یافت');
    return;
  }

  const data = state.load();
  const result = await runScan({ log: (...args) => console.log('[bot]', ...args), stateData: data });

  if (!result.ok) {
    console.error('[bot] اسکن ناموفق:', result.error);
    const msg = buildErrorMessage([result.error, ...(result.errors || [])]);
    const tg = await sendTelegram(msg);
    console.log('[bot] ارسال پیام خطا:', tg.sent ? 'موفق' : tg.reason);
    state.save();
    process.exitCode = 1;
    return;
  }

  const now = Date.now();
  const signature = signatureOf(result.topList);
  const changed = data.lastSignature === null || signature !== data.lastSignature;

  let message = null;
  let kind = 'none';
  if (changed || config.SEND_IF_UNCHANGED) {
    message = buildOverlapMessage(result);
    kind = 'list';
  } else {
    const heartbeatDue = (now - (data.lastHeartbeatAt || 0)) >= config.HEARTBEAT_HOURS * 3600 * 1000;
    if (heartbeatDue) {
      message = buildHeartbeatMessage({ ...result, changedAt: data.lastSentAt || null });
      kind = 'heartbeat';
    }
  }

  let telegramResult = null;
  if (message) {
    telegramResult = await sendTelegram(message);
    console.log(`[bot] ارسال تلگرام (${kind}): ${telegramResult.sent ? 'موفق' : telegramResult.reason}`);
    if (telegramResult.note) console.log('[bot] نکته:', telegramResult.note);
    if (!telegramResult.sent) result.errors.push(`ارسال تلگرام ناموفق: ${telegramResult.reason}`);
  } else {
    console.log('[bot] لیست نسبت به آخرین ارسال تغییری نکرده — پیام جدیدی فرستاده نشد');
  }

  if (kind === 'list' && telegramResult && telegramResult.sent) {
    data.lastSignature = signature;
    data.lastSentAt = now;
    data.lastHeartbeatAt = now;
  } else if (kind === 'heartbeat' && telegramResult && telegramResult.sent) {
    data.lastHeartbeatAt = now;
  }
  state.save();

  console.log(`[bot] صندوق=${result.fundsCount} | اشتراک=${result.overlapSize} | لیست=${result.topList.length} | مدت=${(result.durationMs / 1000).toFixed(1)}s`);
  console.log('--- پیام ---');
  console.log(message || '(پیامی ارسال نشد)');
  console.log('---');

  // خلاصهٔ اجرا در GitHub Actions Summary
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const lines = [];
    lines.push(`## بات اشتراک صندوق‌های اهرمی ${BOT_VERSION}`);
    lines.push('');
    lines.push(`- زمان: ${new Date().toISOString()} | نوع اجرا: ${runEvent}`);
    lines.push(`- صندوق‌های بررسی‌شده: ${result.fundsCount} | گزارش‌ها: ${result.reportMonths || '—'}`);
    lines.push(`- لیست ارسال‌شده: ${kind === 'none' ? 'تغییری نکرده (بدون پیام)' : kind === 'heartbeat' ? 'پیام وضعیت (heartbeat)' : telegramResult && telegramResult.sent ? 'موفق ✅' : 'ناموفق ❌'}`);
    lines.push('');
    lines.push('| رتبه | نماد | تعداد صندوق | وزن کل | صندوق‌ها |');
    lines.push('|---|---|---:|---:|---|');
    for (let i = 0; i < result.topList.length; i++) {
      const e = result.topList[i];
      lines.push(`| ${i + 1} | ${e.symbol} | ${e.count} | ${e.totalWeight.toFixed(1)}٪ | ${e.funds.join('، ')} |`);
    }
    lines.push('');
    lines.push('### پرتفوی صندوق‌ها');
    lines.push('');
    lines.push('| صندوق | تاریخ گزارش | تعداد ردیف |');
    lines.push('|---|---|---:|');
    for (const f of result.fundSummary || []) lines.push(`| ${f.name} | ${f.reportDate} | ${f.rows} |`);
    if (result.errors.length) {
      lines.push('');
      lines.push('### هشدارها');
      for (const e of result.errors.slice(0, 10)) lines.push(`- ${e}`);
    }
    fs.appendFileSync(summaryPath, lines.join('\n') + '\n');
  }
}

main().catch(error => {
  console.error('[bot] خطای توقف‌کننده:', error.message);
  try { state.save(); } catch { /* ignore */ }
  process.exitCode = 1;
});
