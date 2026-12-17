'use strict';

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '.state');
const FILE = path.join(DIR, 'state.json');
let data = null;

function normalizeStats(value) {
  if (value && (value.schema === 2 || value.schema === 3) && value.symbols && value.setups && value.regimes && value.setupRegimes) {
    value.schema = 3;
    value.global = value.global || { hit: 0, miss: 0, ambiguous: 0, timeout: 0 };
    value.symbolSetupRegimes = value.symbolSetupRegimes || {};
    value.symbolSetups = value.symbolSetups || {};
    value.symbolRegimes = value.symbolRegimes || {};
    value.legacySymbols = value.legacySymbols || {};
    return value;
  }
  const migrated = { schema: 3, global: { hit: 0, miss: 0, ambiguous: 0, timeout: 0 }, symbols: {}, setups: {}, regimes: {}, setupRegimes: {}, symbolSetups: {}, symbolRegimes: {}, symbolSetupRegimes: {}, legacySymbols: {} };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const [symbol, old] of Object.entries(value)) {
      if (symbol === 'schema' || !old || typeof old !== 'object' || !Number.isFinite(old.hit) || !Number.isFinite(old.miss)) continue;
      migrated.legacySymbols[symbol] = { hit: Math.max(0, old.hit), miss: Math.max(0, old.miss) };
    }
  }
  return migrated;
}

function load() {
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    data = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch (error) {
    data = {};
  }
  data.predictions = Array.isArray(data.predictions) ? data.predictions : [];
  data.predictionHistory = Array.isArray(data.predictionHistory) ? data.predictionHistory : [];
  data.predStats = normalizeStats(data.predStats);
  data.lastSignals = data.lastSignals && typeof data.lastSignals === 'object' && !Array.isArray(data.lastSignals) ? data.lastSignals : {};
  const now = Date.now();
  for (const key of Object.keys(data)) {
    if (typeof data[key] === 'number' && data[key] <= now) delete data[key];
  }
  return data;
}

function ensure() {
  if (!data) load();
  return data;
}

function save() {
  if (!data) return;
  fs.mkdirSync(DIR, { recursive: true });
  const temporary = `${FILE}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(data));
  fs.renameSync(temporary, FILE);
}

async function acquire(key, ttlSec) {
  const current = ensure();
  const now = Date.now();
  if (current[key] > now) return false;
  current[key] = now + ttlSec * 1000;
  return true;
}

function backend() {
  return 'github-actions-cache (.state/state.json)';
}

function getPredictions() {
  return ensure().predictions;
}

function setPredictions(items) {
  ensure().predictions = Array.isArray(items) ? items : [];
}

function getPredictionHistory() {
  return ensure().predictionHistory;
}

function appendPredictionHistory(items, maxItems = 2000) {
  const current = ensure();
  current.predictionHistory.push(...(Array.isArray(items) ? items : []));
  if (current.predictionHistory.length > maxItems) current.predictionHistory = current.predictionHistory.slice(-maxItems);
}

function getPredStats() {
  const current = ensure();
  current.predStats = normalizeStats(current.predStats);
  return current.predStats;
}

function setPredStats(stats) {
  ensure().predStats = normalizeStats(stats);
}

function getLastSignals() {
  return ensure().lastSignals;
}

function setLastSignals(items) {
  ensure().lastSignals = items && typeof items === 'object' ? items : {};
}

module.exports = {
  load,
  save,
  acquire,
  backend,
  getPredictions,
  setPredictions,
  getPredictionHistory,
  appendPredictionHistory,
  getPredStats,
  setPredStats,
  getLastSignals,
  setLastSignals,
  normalizeStats,
};
