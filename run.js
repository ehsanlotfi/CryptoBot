'use strict';

// ---------- نقطهٔ ورود GitHub Actions: یک دور کامل اسکن ----------
// Secrets از تنظیمات مخزن می‌آیند: TG_BOT_TOKEN و TG_CHAT_ID
// خلاصهٔ هر اجرا در صفحهٔ Summary خود run هم نمایش داده می‌شود.

const fs = require('fs');
const path = require('path');
const state = require('./state-file');
const { runScan } = require('./scan');

const REGIME_FA = { on: 'صعودی (ریسک‌آن)', neutral: 'خنثی', off: 'ضعیف (ریسک‌آف)' };

// آخرین صرافی موفق از اجرای قبلی (در .state مانده و با cache بازیابی می‌شود)
// تا مثلاً اگر binance از آی‌پی رانر بلاک است (HTTP 451)، هر بار دوباره اول تلاش نشود.
function readPreferredProvider() {
  try {
    const p = fs.readFileSync(path.join(__dirname, '.state', 'provider.txt'), 'utf8').trim();
    return p || null;
  } catch (e) { return null; }
}
function writePreferredProvider(p) {
  try {
    fs.mkdirSync(path.join(__dirname, '.state'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, '.state', 'provider.txt'), String(p));
  } catch (e) { /* بهترین تلاش */ }
}

(async () => {
  state.load();
  const preferred = readPreferredProvider();
  if (preferred) console.log('[bot] صرافی ترجیحی از اجرای قبلی:', preferred);
  const result = await runScan({ log: (...a) => console.log('[bot]', ...a), preferredProvider: preferred });
  state.save();
  if (result.ok && result.provider) writePreferredProvider(result.provider);

  console.log(`[bot] خلاصه: صرافی=${result.provider} | تحلیل=${result.analyzed} | سیگنال=${result.signals.length} | ارسال=${result.sent}${result.skippedDup ? ` | رد به‌خاطر cooldown=${result.skippedDup}` : ''}`);

  // خلاصهٔ Markdown در صفحهٔ Summary این اجرای Actions
  const summaryPath = process.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const L = [];
    L.push('## 📊 نتیجهٔ اسکن بازار');
    L.push('');
    L.push(`- **زمان:** ${new Date().toISOString()} — مدت اجرا: **${(result.durationMs / 1000).toFixed(1)} ثانیه**`);
    L.push(`- **صرافی داده:** ${result.provider || '—'} | ارزهای برتر: **${result.topN}** | تحلیل عمیق: **${result.analyzed}**`);
    L.push(`- **وضعیت بازار (BTC):** ${REGIME_FA[result.regime] || result.regime || '—'}${result.fng ? ` | ترس‌و‌طمع: **${result.fng.value}** (${result.fng.label})` : ''}`);
    L.push('');
    if (result.signals.length) {
      L.push('### 🟢 سیگنال‌های خرید (ارسال‌شده به تلگرام)');
      L.push('');
      L.push('| ارز | امتیاز | ستاپ | ریسک/ریوارد |');
      L.push('|---|---|---|---|');
      for (const s of result.signals) L.push(`| **${s.symbol}** | ${s.score}/100 | ${s.setup} | 1:${Number(s.rr).toFixed(1)} |`);
      if (result.skippedDup) L.push(`\n⏭️ ${result.skippedDup} سیگنال به‌خاطر cooldown تکراری ارسال نشد.`);
    } else {
      L.push('⚪ ستاپ خریدِ معتبری با امتیاز کافی پیدا نشد — پیامی به تلگرام ارسال نشد. (رفتار طبیعی در بازار ریسک‌آف)');
    }
    if (result.near.length) {
      L.push('');
      L.push(`### 👀 نزدیک به سیگنال (${result.near.length})`);
      L.push('');
      L.push(result.near.map(n => `- **${n.symbol}** — امتیاز ${n.score} — ${n.setup}`).join('\n'));
    }
    if (result.errors.length) {
      L.push('');
      L.push(`> ⚠️ خطاها: ${result.errors.slice(0, 5).join(' | ')}`);
    }
    try { fs.appendFileSync(summaryPath, L.join('\n') + '\n'); } catch (e) { /* ignore */ }
  }

  if (!result.ok) {
    console.error('[bot] اجرا ناموفق بود:', result.error || 'نامشخص');
    process.exit(1);
  }
})();
