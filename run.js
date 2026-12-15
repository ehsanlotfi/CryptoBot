'use strict';

// ---------- نقطهٔ ورود GitHub Actions: یک دور کامل اسکن ----------
// Secrets از تنظیمات مخزن می‌آیند: TG_BOT_TOKEN و TG_CHAT_ID
// خلاصهٔ هر اجرا در صفحهٔ Summary خود run هم نمایش داده می‌شود.

const fs = require('fs');
const path = require('path');
const state = require('./state-file');
const { runScan } = require('./scan');

const REGIME_FA = { on: 'صعودی (ریسک‌آن)', neutral: 'خنثی', off: 'ضعیف (ریسک‌آف)' };

// نسخهٔ بات — در لاگ و Summary چاپ می‌شود تا مطمئن شوید آخرین کد روی گیت‌هاب دیپلوی شده است
const BOT_VERSION = '2.4';

// نوع تریگر این اجرا — از scan.yml با env RUN_EVENT می‌آید (schedule یا workflow_dispatch)
// برای عیب‌یابی: اگر در اجراهای بعدی «نوع اجرا» فقط «دستی» باشد یعنی cron هنوز نریخته است
const EVENT_FA = { schedule: 'زمان‌بندی‌شده (cron)', workflow_dispatch: 'دستی (Run workflow)', push: 'push' };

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
  const runEvent = EVENT_FA[process.env.RUN_EVENT] || process.env.RUN_EVENT || 'نامشخص';
  console.log(`[bot] نسخهٔ بات: ${BOT_VERSION} | نوع اجرا: ${runEvent}`);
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
    L.push(`## 📊 نتیجهٔ اسکن بازار — نسخهٔ بات ${BOT_VERSION}`);
    L.push('');
    if (!result.telegramConfigured) {
      L.push('> ❌ **تلگرام تنظیم نشده!** Secret با نام دقیق `TG_BOT_TOKEN` را اضافه کنید (`TG_CHAT_ID` اختیاری است؛ اگر خالی باشد بات آی‌دی را خودش کشف می‌کند — شرط: یک بار به بات /start داده شده باشد). بعد Run workflow بزنید.');
      L.push('');
    }
    L.push(`- **زمان:** ${new Date().toISOString()} — مدت اجرا: **${(result.durationMs / 1000).toFixed(1)} ثانیه** | نوع اجرا: **${runEvent}**`);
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
      // وضعیت واقعی پیام «چیزی پیدا نشد» به تلگرام را نشان بده
      const nr = result.messages.find(m => m.symbol === '_noresult_');
      if (nr && nr.ok) {
        L.push('⚪ ستاپ خریدِ معتبری با امتیاز کافی پیدا نشد — ✅ **پیام «چیزی پیدا نشد» به تلگرام ارسال شد.**');
      } else if (nr) {
        L.push(`⚪ ستاپ خریدِ معتبری با امتیاز کافی پیدا نشد — ❌ پیام تلگرام ارسال نشد (دلیل: ${nr.reason}).`);
      } else {
        L.push('⚪ ستاپ خریدِ معتبری با امتیاز کافی پیدا نشد — پیامی ساخته نشد (`ALWAYS_REPORT` خاموش است).');
      }
    }
    // وضعیت ارسال تلگرام وقتی سیگنال هم بوده
    if (result.signals.length && result.messages.length) {
      const sentOk = result.messages.filter(m => m.ok).length;
      if (sentOk === 0) L.push('❌ هیچ پیامی به تلگرام ارسال نشد' + (result.telegramConfigured ? ' — لاگ را ببینید.' : ' — Secrets تلگرام تنظیم نشده‌اند.'));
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
