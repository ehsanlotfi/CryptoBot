'use strict';

// ---------- وضعیت ماندگار با فایل (مخصوص هاست روی GitHub Actions) ----------
// بین اجراهای Actions با actions/cache بازیابی و ذخیره می‌شود: .state/state.json
// کلید → زمان انقضا (ms). اگر کلید تازه باشد acquire=true یعنی اجازهٔ ارسال.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '.state', 'state.json'); // ریشهٔ مخزن (کنار run.js) — همان مسیری که actions/cache ذخیره می‌کند
let data = null;

function load() {
  try {
    data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (typeof data !== 'object' || data === null || Array.isArray(data)) data = {};
  } catch (e) {
    data = {};
  }
  // پاکسازی کلیدهای منقضی موقع بارگذاری (فقط کلیدهای عددی = timestamp انقضا؛ predictions و... دست‌نخورده می‌مانند)
  const now = Date.now();
  for (const k of Object.keys(data)) if (typeof data[k] === 'number' && !(data[k] > now)) delete data[k];
}

function save() {
  try {
    if (!data) return;
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify(data));
  } catch (e) {
    // بهترین تلاش — شکست ذخیره نباید اسکن را متوقف کند
  }
}

// آیا این کلید «تازه» است؟ اگر بله، قفلش کن با TTL.
// خروجی: true = اجازهٔ ارسال، false = تکراری (در cooldown)
async function acquire(key, ttlSec) {
  if (!data) load();
  const now = Date.now();
  if (data[key] > now) return false;
  data[key] = now + ttlSec * 1000;
  return true;
}

function backend() { return 'github-actions-cache (.state/state.json)'; }

// ---------- پیش‌بینی‌ها (دو باکس تلگرام): بین اجراها در state.json می‌مانند ----------
// هر آیتم: { symbol, entryLow, entryHigh, target, targetPct, sl, slPct, score, status: 'pending'|'hit'|'miss' }
function getPredictions() {
  if (!data) load();
  return Array.isArray(data.predictions) ? data.predictions : [];
}

function setPredictions(list) {
  if (!data) load();
  data.predictions = Array.isArray(list) ? list : [];
}

// آمار تاریخی Hit/Miss هر ارز: { SYMBOL: { hit, miss } } — برای محاسبهٔ وین‌ریت (پارامتر دوم باکس ۲)
function getPredStats() {
  if (!data) load();
  if (typeof data.predStats !== 'object' || data.predStats === null || Array.isArray(data.predStats)) return {};
  return data.predStats;
}

function setPredStats(stats) {
  if (!data) load();
  data.predStats = stats && typeof stats === 'object' ? stats : {};
}

module.exports = { load, save, acquire, backend, getPredictions, setPredictions, getPredStats, setPredStats };
