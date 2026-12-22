'use strict';

const fs = require('fs');
const path = require('path');
const state = require('./state-file');
const { runScan } = require('./scan');

const BOT_VERSION = '4.4';
const REGIME_FA = { on: 'صعودی (ریسک‌آن)', neutral: 'خنثی', off: 'ریسک‌آف', unknown: 'نامشخص؛ سیگنال جدید متوقف است' };
const EVENT_FA = { schedule: 'زمان‌بندی‌شده', workflow_dispatch: 'دستی', push: 'push' };

function readPreferredProvider() {
  try {
    const value = fs.readFileSync(path.join(__dirname, '.state', 'provider.txt'), 'utf8').trim();
    return value || null;
  } catch (error) {
    return null;
  }
}

function writePreferredProvider(provider) {
  fs.mkdirSync(path.join(__dirname, '.state'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, '.state', 'provider.txt'), String(provider));
}

async function main() {
  const runEvent = EVENT_FA[process.env.RUN_EVENT] || process.env.RUN_EVENT || 'نامشخص';
  console.log(`[bot] نسخه ${BOT_VERSION} | اجرا: ${runEvent}`);
  state.load();
  const preferred = readPreferredProvider();
  if (preferred) console.log(`[bot] صرافی ترجیحی قبلی: ${preferred}`);
  const result = await runScan({ log: (...args) => console.log('[bot]', ...args), preferredProvider: preferred });
  if (result.provider) writePreferredProvider(result.provider);
  state.save();
  console.log(`[bot] صرافی=${result.provider || '—'} | تحلیل=${result.analyzed} | پیشنهاد=${result.predictions.length} | باز=${result.pendingCount || 0} | ارسال=${result.sent}`);

  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const lines = [];
    lines.push(`## CryptoBot ${BOT_VERSION}`);
    lines.push('');
    lines.push(`- زمان: ${new Date().toISOString()}`);
    lines.push(`- نوع اجرا: ${runEvent}`);
    lines.push(`- صرافی: ${result.provider || '—'}`);
    lines.push(`- ارزهای بازار: ${result.topN || 0} | جفت‌ارز معتبر: ${result.matchedPairs || 0} | تحلیل موفق: ${result.analyzed || 0}`);
    lines.push(`- رژیم BTC: ${REGIME_FA[result.regime] || result.regime || '—'}`);
    lines.push(`- پیشنهاد جدید: ${result.predictions.length} از هدف ${result.predictionTarget || 5} | کمبود: ${result.predictionShortfall || 0} | پیش‌بینی باز: ${result.pendingCount || 0} | نتیجه بسته‌شده: ${(result.evaluated || []).length}`);
    lines.push(`- ارسال تلگرام: ${result.telegramDelivered ? 'موفق' : 'ناموفق یا تنظیم‌نشده'} | مدت اجرا: ${(result.durationMs / 1000).toFixed(1)} ثانیه`);
    if (result.predictions.length) {
      lines.push('');
      lines.push('| نماد | ستاپ | امتیاز | ورود | هدف | حدضرر | R/R |');
      lines.push('|---|---|---:|---:|---:|---:|---:|');
      for (const prediction of result.predictions) {
        lines.push(`| ${prediction.symbol} | ${prediction.setup} | ${prediction.score} | ${prediction.entryLow}–${prediction.entryHigh} | ${prediction.target} | ${prediction.sl} | ${prediction.rr.toFixed(2)} |`);
      }
    }
    if (result.evaluated && result.evaluated.length) {
      lines.push('');
      lines.push('### نتایج بسته‌شده');
      for (const item of result.evaluated) lines.push(`- ${item.symbol}: ${item.status}${Number.isFinite(item.netReturnPct) ? `، بازده خالص تخمینی ${item.netReturnPct.toFixed(2)}٪` : ''}`);
    }
    if (result.errors.length) {
      lines.push('');
      lines.push('### هشدارها');
      for (const error of result.errors.slice(0, 10)) lines.push(`- ${error}`);
    }
    fs.appendFileSync(summaryPath, lines.join('\n') + '\n');
  }

  if (!result.ok) {
    console.error('[bot] اجرا ناموفق بود:', result.error || 'خطای نامشخص');
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error('[bot] خطای توقف‌کننده:', error.message);
  try {
    state.save();
  } catch (saveError) {
    console.error('[bot] ذخیرهٔ State ناموفق بود:', saveError.message);
  }
  process.exitCode = 1;
});
