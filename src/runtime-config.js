// Runtime config overrides — the live-tuning layer used by the
// conversational interface (src/chat.js).
//
// The chat writes operator adjustments (trade size, poll frequency, risk
// profile, signal threshold, target pair, signal mode) to
// data/runtime-config.json. The agent re-reads and applies this file on
// EVERY poll, so changes take effect on the next iteration of a running
// agent — no restart, no code edits. Static config (src/config.js) applies
// the same file once at startup so the CLI, chat and agent all agree.
//
// Only whitelisted strategy/risk keys can be overridden; chain and contract
// addresses are never runtime-tunable.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'runtime-config.json');

const STRATEGY_KEYS = ['tradeSizeUsdt', 'pollMs', 'spreadThresholdPct', 'signalMode', 'twapWindowMs', 'targetPair'];
const RISK_KEYS = ['takeProfitPct', 'stopLossPct', 'maxHoldMs', 'maxPositionUsdt', 'maxOpenPositions', 'dailyLossCapUsdt', 'slippagePct'];

function readFileOverrides() {
  try {
    if (!fs.existsSync(FILE)) return {};
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch (_) {
    return {};
  }
}

function pick(obj, keys) {
  const out = {};
  if (!obj) return out;
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  return out;
}

/** Apply data/runtime-config.json over the live config object. Returns what changed. */
function applyOverrides(config) {
  const o = readFileOverrides();
  const s = pick(o.strategy, STRATEGY_KEYS);
  const r = pick(o.risk, RISK_KEYS);
  Object.assign(config.strategy, s);
  Object.assign(config.risk, r);
  return { strategy: s, risk: r };
}

/** Merge a partial update into the file (creating it if needed). */
function saveOverrides(partial) {
  const cur = readFileOverrides();
  const next = {
    strategy: { ...(cur.strategy || {}), ...pick(partial.strategy, STRATEGY_KEYS) },
    risk: { ...(cur.risk || {}), ...pick(partial.risk, RISK_KEYS) },
    updatedAt: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(next, null, 2));
  return next;
}

module.exports = { applyOverrides, saveOverrides, readFileOverrides, FILE };
