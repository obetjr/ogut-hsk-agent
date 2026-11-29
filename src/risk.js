// Risk layer — ported from the GIWA flip engine's guardrails (fixed position
// size, TP/SL tiers, max-hold, deployed-capital caps) and extended with the
// Agentware-pattern hard KILL SWITCH and a daily realised-loss cap.
//
// Every check runs BEFORE signing. A failed check means no transaction is
// built at all — there is no "force" path.

const fs = require('fs');
const config = require('./config');

function killSwitchActive() {
  if (config.killSwitch.env) return true;
  try {
    return fs.existsSync(config.killSwitch.file);
  } catch (_) {
    return false;
  }
}

/**
 * Gate for opening a new position.
 * ctx: { sizeUsdt, openPositions: [...], realisedTodayUsdt }
 * Returns { ok, reason } — reason is set when ok is false.
 */
function checkEntry(ctx) {
  const r = config.risk;
  if (killSwitchActive()) return { ok: false, reason: 'kill switch active' };
  if (ctx.sizeUsdt > r.maxPositionUsdt) {
    return { ok: false, reason: `size ${ctx.sizeUsdt} > max position ${r.maxPositionUsdt}` };
  }
  if (ctx.openPositions.length >= r.maxOpenPositions) {
    return { ok: false, reason: `open positions ${ctx.openPositions.length} >= max ${r.maxOpenPositions}` };
  }
  if (ctx.realisedTodayUsdt <= -r.dailyLossCapUsdt) {
    return { ok: false, reason: `daily loss cap hit (${ctx.realisedTodayUsdt} <= -${r.dailyLossCapUsdt})` };
  }
  return { ok: true };
}

/**
 * Exit evaluation for one open position, GIWA-tier style.
 * position: { entryPrice, openedAt } — prices in USDT per WHSK.
 * Returns 'take-profit' | 'stop-loss' | 'max-hold' | null.
 */
function evaluateExit(position, currentPrice, now = Date.now()) {
  const r = config.risk;
  const pnlPct = ((currentPrice - position.entryPrice) / position.entryPrice) * 100;
  if (pnlPct >= r.takeProfitPct) return 'take-profit';
  if (pnlPct <= -r.stopLossPct) return 'stop-loss';
  if (now - position.openedAt >= r.maxHoldMs) return 'max-hold';
  return null;
}

module.exports = { killSwitchActive, checkEntry, evaluateExit };
