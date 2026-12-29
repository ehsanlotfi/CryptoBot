'use strict';

// ---------- ذخیرهٔ وضعیت بین اجراها (ارسال تکراری نشود) ----------
// روی GitHub Actions با actions/cache بین اجراها بازیابی می‌شود (.state/state.json)

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '.state');
const FILE = path.join(DIR, 'state.json');
let data = null;

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    data = {};
  }
  data.schema = 1;
  data.lastSignature = typeof data.lastSignature === 'string' ? data.lastSignature : null;
  data.lastSentAt = Number(data.lastSentAt) || 0;
  data.lastHeartbeatAt = Number(data.lastHeartbeatAt) || 0;
  data.metadataCache = data.metadataCache && typeof data.metadataCache === 'object' ? data.metadataCache : null;
  return data;
}

function get() {
  if (!data) load();
  return data;
}

function save() {
  if (!data) return;
  fs.mkdirSync(DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(data, null, 1));
}

function clear() {
  data = {};
  save();
}

module.exports = { load, get, save, clear };
