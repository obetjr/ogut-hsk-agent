// Persistent JSON ledger: every executed trade, open positions, and
// realised PnL per day. This is the agent's accounting source of truth —
// PnL is computed from actual filled amounts (receipt-verified balance
// deltas recorded by the adapter), never from quotes alone.

const fs = require('fs');
const config = require('./config');

class Ledger {
  constructor(filePath = config.ledgerPath) {
    this.filePath = filePath;
    if (fs.existsSync(filePath)) {
      this.data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } else {
      this.data = { createdAt: new Date().toISOString(), trades: [], positions: [], daily: {} };
      this.save();
    }
  }

  save() {
    fs.mkdirSync(require('path').dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2));
  }

  recordTrade(trade) {
    this.data.trades.push({ ...trade, at: new Date().toISOString() });
    this.save();
  }

  openPosition(position) {
    this.data.positions.push(position);
    this.save();
    return position;
  }

  closePosition(id, { exitPrice, exitTxHash, reason, realisedPnlUsdt }) {
    const idx = this.data.positions.findIndex((p) => p.id === id);
    if (idx === -1) throw new Error(`position ${id} not found`);
    const [pos] = this.data.positions.splice(idx, 1);
    const day = new Date().toISOString().slice(0, 10);
    this.data.daily[day] = this.data.daily[day] || { realisedPnlUsdt: 0, trades: 0 };
    this.data.daily[day].realisedPnlUsdt += realisedPnlUsdt;
    this.data.daily[day].trades += 1;
    this.recordTrade({
      kind: 'exit', positionId: id, reason, exitPrice, exitTxHash, realisedPnlUsdt,
    });
    this.save();
    return pos;
  }

  openPositions() {
    return this.data.positions;
  }

  realisedTodayUsdt() {
    const day = new Date().toISOString().slice(0, 10);
    return this.data.daily[day] ? this.data.daily[day].realisedPnlUsdt : 0;
  }

  /** Mark-to-market view of open positions at the given pool price. */
  positionsView(currentPrice) {
    return this.data.positions.map((p) => {
      const unrealisedPct = ((currentPrice - p.entryPrice) / p.entryPrice) * 100;
      const valueUsdt = p.amountWhsk * currentPrice;
      return {
        ...p,
        currentPrice,
        valueUsdt,
        unrealisedPnlUsdt: valueUsdt - p.costUsdt,
        unrealisedPct,
        heldMs: Date.now() - p.openedAt,
      };
    });
  }

  summary(currentPrice) {
    const totalRealised = Object.values(this.data.daily).reduce((a, d) => a + d.realisedPnlUsdt, 0);
    return {
      openPositions: this.positionsView(currentPrice),
      realisedTodayUsdt: this.realisedTodayUsdt(),
      totalRealisedUsdt: totalRealised,
      totalTrades: this.data.trades.length,
    };
  }
}

module.exports = { Ledger };
