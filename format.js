'use strict';

// ---------- ابزارهای قالب‌بندی ----------

function fmtPrice(v) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  let s;
  if (a >= 1000) s = v.toLocaleString('en-US', { maximumFractionDigits: 2 });
  else if (a >= 100) s = v.toFixed(2);
  else if (a >= 1) s = v.toFixed(3);
  else if (a >= 0.01) s = v.toFixed(5);
  else if (a >= 0.0001) s = v.toFixed(7);
  else s = v.toPrecision(4);
  return s;
}

function fmtNum(v, d = 2) {
  if (!Number.isFinite(v)) return '—';
  return v.toLocaleString('en-US', { maximumFractionDigits: d });
}

function fmtUsd(v) {
  if (!Number.isFinite(v)) return '—';
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B$';
  if (v >= 1e6) return (v / 1e6).toFixed(1) + 'M$';
  if (v >= 1e3) return (v / 1e3).toFixed(1) + 'K$';
  return v.toFixed(0) + '$';
}

function fmtPct(v, d = 2) {
  if (!Number.isFinite(v)) return '—';
  return (v >= 0 ? '+' : '') + v.toFixed(d) + '%';
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// اسم ستاپ برای نمایش
const SETUP_FA = {
  BREAKOUT: 'شکست مقاومت با تأیید حجم',
  PULLBACK: 'پولبک در روند صعودی',
  OVERSOLD: 'برگشت از اشباع فروش',
  TREND_CONT: 'ادامهٔ روند (فاز استراحت)',
  MIXED: 'تجمیع معیارهای متعدد',
};

const TF_FA = { '15m': '۱۵ دقیقه', '1h': '۱ ساعت', '4h': '۴ ساعت' };

const REGIME_FA = { on: 'صعودی (ریسک‌آن)', neutral: 'خنثی', off: 'ضعیف (ریسک‌آف)', unknown: 'نامشخص' };

module.exports = { fmtPrice, fmtNum, fmtUsd, fmtPct, escapeHtml, SETUP_FA, TF_FA, REGIME_FA };
