'use strict';

const fs = require('fs');
const state = require('./state-file');
const { runScan } = require('./scan');
const { sendTelegram, buildOverlapMessage, buildErrorMessage } = require('./telegram');

const BOT_VERSION = '1.0';
const EVENT_FA = { schedule: 'زمان‌بندی‌شده', workflow_dispatch: 'دستی', push: 'push' };

function signatureOf(topList) {
  return topList.map(e => `${e.symbol}:${e.count}`).join('|');
}

function writeGithubSummary({ runEvent, result, telegramResult }) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (!summaryPath) return;

  const lines = [];
  lines.push(`## بات اشتراک صندوق‌های اهرمی ${BOT_VERSION}`);
  lines.push('');
  lines.push(`- زمان: ${new Date().toISOString()} | نوع اجرا: ${runEvent}`);
  lines.push(`- صندوق‌های بررسی‌شده: ${result.fundsCount} | گزارش‌ها: ${result.reportMonths || '—'}`);
  lines.push(`- وضعیت ارسال تلگرام: ${telegramResult && telegramResult.sent ? 'موفق ✅' : 'ناموفق ❌'}`);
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
  for (const f of result.fundSummary || []) {
    lines.push(`| ${f.name} | ${f.reportDate} | ${f.rows} |`);
  }
  if (result.errors.length) {
    lines.push('');
    lines.push('### هشدارها');
    for (const e of result.errors.slice(0, 10)) lines.push(`- ${e}`);
  }
  fs.appendFileSync(summaryPath, lines.join('\n') + '\n');
}

async function main() {
  const runEvent = EVENT_FA[process.env.RUN_EVENT] || process.env.RUN_EVENT || 'نامشخص';
  console.log(`[bot] بات اشتراک صندوق‌های اهرمی — نسخه ${BOT_VERSION} | اجرا: ${runEvent}`);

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
  const message = buildOverlapMessage(result);
  const telegramResult = await sendTelegram(message);

  console.log(`[bot] ارسال تلگرام: ${telegramResult.sent ? 'موفق' : telegramResult.reason}`);
  if (telegramResult.note) console.log('[bot] نکته:', telegramResult.note);
  if (!telegramResult.sent) {
    result.errors.push(`ارسال تلگرام ناموفق: ${telegramResult.reason}`);
  } else {
    data.lastSignature = signatureOf(result.topList);
    data.lastSentAt = now;
  }
  state.save();

  console.log(`[bot] صندوق=${result.fundsCount} | اشتراک=${result.overlapSize} | لیست=${result.topList.length} | مدت=${(result.durationMs / 1000).toFixed(1)}s`);
  console.log('--- پیام ---');
  console.log(message);
  console.log('---');

  writeGithubSummary({ runEvent, result, telegramResult });
}

main().catch(error => {
  console.error('[bot] خطای توقف‌کننده:', error.message);
  try { state.save(); } catch { /* ignore */ }
  process.exitCode = 1;
});