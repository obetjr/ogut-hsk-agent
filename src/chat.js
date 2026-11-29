// Conversational interface for the HSK Horizon Agent.
//
// A chat-style REPL (the track brief's "conversational interface"): the
// operator can inspect live positions + PnL and retune the agent in plain
// commands. Every adjustment is persisted to data/runtime-config.json,
// which the running agent re-reads on EVERY poll — changes land live,
// no restart. Pause/resume and the kill switch share the data/KILL flag
// the risk layer checks before signing anything.
//
// Usage: node src/chat.js        (type `help`; works interactively or piped)
//
// Commands:
//   status              balances + pool price + ledger totals
//   positions           open positions with live mark-to-market PnL
//   trades              recent trade history from the ledger
//   config              effective strategy/risk config (+ pending overrides)
//   size <usdt>          set trade size per entry
//   freq <seconds>      set poll interval (trade frequency)
//   threshold <pct>     set signal deviation threshold
//   risk <profile>      conservative | balanced | aggressive (TP/SL presets)
//   tp <pct> / sl <pct> set take-profit / stop-loss directly
//   mode <twap|reference>  set signal anchor mode
//   assets              show target pair / available pools
//   target <pair>       set target pair (USDT/WHSK is the liquid testnet pair)
//   pause / resume      halt / resume trading (kill-switch flag)
//   kill <on|off>       kill switch toggle (same flag as pause)
//   help / exit

const fs = require('fs');
const readline = require('readline');
const ethers = require('./ethers');
const config = require('./config');
const runtimeConfig = require('./runtime-config');
const { V3Adapter } = require('./v3');
const { Ledger } = require('./ledger');
const risk = require('./risk');

const BURNER = '0xB6d5f4Af84d3124d0351D41cefB75d5F3203c039';
const ADDRESS = process.env.AGENT_ADDRESS || BURNER;

const RISK_PROFILES = {
  conservative: { takeProfitPct: 3, stopLossPct: 2, maxHoldMs: 900000, dailyLossCapUsdt: 0.25, maxPositionUsdt: 1.0 },
  balanced: { takeProfitPct: 6, stopLossPct: 4, maxHoldMs: 1800000, dailyLossCapUsdt: 0.5, maxPositionUsdt: 1.5 },
  aggressive: { takeProfitPct: 12, stopLossPct: 6, maxHoldMs: 3600000, dailyLossCapUsdt: 1.0, maxPositionUsdt: 2.0 },
};

const fmt = (n, d = 4) => (n === null || n === undefined || Number.isNaN(n) ? 'n/a' : Number(n).toFixed(d));

let provider;
let adapter;

async function cmdStatus() {
  const [native, usdt, whsk, price] = await Promise.all([
    adapter.nativeBalance(ADDRESS), adapter.balanceOf('USDT', ADDRESS),
    adapter.balanceOf('WHSK', ADDRESS), adapter.poolPrice(),
  ]);
  const sum = new Ledger().summary(price.usdtPerWhsk);
  console.log(`wallet:         ${ADDRESS}`);
  console.log(`tHSK (native):  ${native.human}  | USDT: ${usdt.human} | WHSK: ${whsk.human}`);
  console.log(`pool price:     ${fmt(price.usdtPerWhsk)} USDT per WHSK (tick ${price.tick})`);
  console.log(`positions:      ${sum.openPositions.length} open | realised today ${fmt(sum.realisedTodayUsdt)} USDT | total realised ${fmt(sum.totalRealisedUsdt)} USDT | ledger trades ${sum.totalTrades}`);
  console.log(`kill switch:    ${risk.killSwitchActive() ? 'ACTIVE (trading halted)' : 'off'}`);
}

async function cmdPositions() {
  const { usdtPerWhsk } = await adapter.poolPrice();
  const view = new Ledger().positionsView(usdtPerWhsk);
  if (!view.length) { console.log('no open positions'); return; }
  for (const p of view) {
    console.log(`${p.id}: ${fmt(p.amountWhsk, 6)} WHSK, entry ${fmt(p.entryPrice)} -> now ${fmt(p.currentPrice)} USDT/WHSK | value ${fmt(p.valueUsdt)} USDT | unrealised ${p.unrealisedPnlUsdt >= 0 ? '+' : ''}${fmt(p.unrealisedPnlUsdt)} USDT (${fmt(p.unrealisedPct, 2)}%) | held ${Math.round(p.heldMs / 1000)}s | entry tx ${p.entryTxHash}`);
  }
}

function cmdTrades() {
  const ledger = new Ledger();
  const trades = ledger.data.trades;
  if (!trades.length) { console.log('no trades in ledger yet'); return; }
  for (const t of trades.slice(-10)) {
    if (t.kind === 'entry') console.log(`${t.at} ENTRY ${t.positionId}: ${t.amountInUsdt} USDT -> ${fmt(t.amountOutWhsk, 6)} WHSK @ ${fmt(t.price)} tx=${t.txHash}`);
    else console.log(`${t.at} EXIT  ${t.positionId} (${t.reason}): @ ${fmt(t.exitPrice)} realised ${t.realisedPnlUsdt >= 0 ? '+' : ''}${fmt(t.realisedPnlUsdt)} USDT tx=${t.exitTxHash}`);
  }
  console.log(`realised today: ${fmt(ledger.realisedTodayUsdt())} USDT`);
}

function cmdConfig() {
  runtimeConfig.applyOverrides(config);
  const s = config.strategy;
  const r = config.risk;
  console.log(`target pair:   ${s.targetPair} | signal mode: ${s.signalMode} | threshold: ${s.spreadThresholdPct}% | TWAP window: ${s.twapWindowMs}ms`);
  console.log(`trade size:    ${s.tradeSizeUsdt} USDT | poll: ${s.pollMs}ms | max position: ${r.maxPositionUsdt} USDT | max open: ${r.maxOpenPositions}`);
  console.log(`TP:            ${r.takeProfitPct}% | SL: ${r.stopLossPct}% | max hold: ${r.maxHoldMs}ms | daily loss cap: ${r.dailyLossCapUsdt} USDT | slippage guard: ${r.slippagePct}%`);
  const raw = runtimeConfig.readFileOverrides();
  console.log(`overrides file: ${Object.keys(raw).length ? JSON.stringify({ strategy: raw.strategy, risk: raw.risk }) : '(none — env/default values)'}`);
}

function setKill(on) {
  fs.mkdirSync(require('path').dirname(config.killSwitch.file), { recursive: true });
  if (on) fs.writeFileSync(config.killSwitch.file, `set via chat at ${new Date().toISOString()}\n`);
  else try { fs.unlinkSync(config.killSwitch.file); } catch (_) { /* already off */ }
}

const num = (v) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : null; };

async function handle(line) {
  const [cmd, arg] = line.trim().split(/\s+/);
  switch ((cmd || '').toLowerCase()) {
    case '': return true;
    case 'help':
      console.log('commands: status | positions | trades | config | size <usdt> | freq <sec> | threshold <pct> | risk <conservative|balanced|aggressive> | tp <pct> | sl <pct> | hold <sec> | mode <twap|reference> | assets | target <pair> | pause | resume | kill <on|off> | exit');
      return true;
    case 'status': await cmdStatus(); return true;
    case 'positions': await cmdPositions(); return true;
    case 'trades': cmdTrades(); return true;
    case 'config': cmdConfig(); return true;
    case 'size': {
      const v = num(arg);
      if (!v) { console.log('usage: size <usdt>'); return true; }
      runtimeConfig.saveOverrides({ strategy: { tradeSizeUsdt: v } });
      console.log(`trade size set to ${v} USDT (persisted; live on the agent's next poll)`);
      return true;
    }
    case 'freq': {
      const v = num(arg);
      if (!v) { console.log('usage: freq <seconds>'); return true; }
      runtimeConfig.saveOverrides({ strategy: { pollMs: Math.round(v * 1000) } });
      console.log(`poll interval set to ${v}s (trade frequency; persisted, live next poll)`);
      return true;
    }
    case 'threshold': {
      const v = num(arg);
      if (!v) { console.log('usage: threshold <pct>'); return true; }
      runtimeConfig.saveOverrides({ strategy: { spreadThresholdPct: v } });
      console.log(`signal threshold set to ${v}% (persisted, live next poll)`);
      return true;
    }
    case 'risk': {
      const p = RISK_PROFILES[(arg || '').toLowerCase()];
      if (!p) { console.log('usage: risk <conservative|balanced|aggressive>'); return true; }
      runtimeConfig.saveOverrides({ risk: p });
      console.log(`risk profile '${arg.toLowerCase()}' applied: TP ${p.takeProfitPct}% / SL ${p.stopLossPct}% / max hold ${p.maxHoldMs / 60000}min / daily loss cap ${p.dailyLossCapUsdt} USDT / max position ${p.maxPositionUsdt} USDT (persisted, live next poll)`);
      return true;
    }
    case 'tp': case 'sl': {
      const v = num(arg);
      if (!v) { console.log(`usage: ${cmd} <pct>`); return true; }
      runtimeConfig.saveOverrides({ risk: cmd === 'tp' ? { takeProfitPct: v } : { stopLossPct: v } });
      console.log(`${cmd === 'tp' ? 'take-profit' : 'stop-loss'} set to ${v}% (persisted, live next poll)`);
      return true;
    }
    case 'hold': {
      const v = num(arg);
      if (!v) { console.log('usage: hold <seconds>'); return true; }
      runtimeConfig.saveOverrides({ risk: { maxHoldMs: Math.round(v * 1000) } });
      console.log(`max hold set to ${v}s (persisted, live next poll)`);
      return true;
    }
    case 'mode': {
      if (!['twap', 'reference'].includes((arg || '').toLowerCase())) { console.log('usage: mode <twap|reference>'); return true; }
      runtimeConfig.saveOverrides({ strategy: { signalMode: arg.toLowerCase() } });
      console.log(`signal mode set to '${arg.toLowerCase()}' (persisted, live next poll)`);
      return true;
    }
    case 'assets': {
      const { usdtPerWhsk } = await adapter.poolPrice();
      console.log(`target pair: ${config.strategy.targetPair} — pool ${config.contracts.pool} (USDT/WHSK, fee ${config.contracts.fee}), price ${fmt(usdtPerWhsk)} USDT/WHSK`);
      console.log('other testnet pools exist in the HSKSwap subgraph but only USDT/WHSK has verified on-chain liquidity (see RECON).');
      return true;
    }
    case 'target': {
      if (!arg) { console.log('usage: target <pair> (e.g. target USDT/WHSK)'); return true; }
      runtimeConfig.saveOverrides({ strategy: { targetPair: arg.toUpperCase() } });
      console.log(`target pair set to ${arg.toUpperCase()} (persisted; note: USDT/WHSK is the only verified-liquid testnet pool)`);
      return true;
    }
    case 'pause':
      setKill(true);
      console.log('PAUSED — kill switch flag set (data/KILL); the agent will not sign anything');
      return true;
    case 'resume':
      setKill(false);
      console.log('RESUMED — kill switch flag cleared');
      return true;
    case 'kill': {
      if (arg === 'on') { setKill(true); console.log('kill switch ON — all trading halted'); }
      else if (arg === 'off') { setKill(false); console.log('kill switch OFF — trading allowed (risk gates still apply)'); }
      else console.log(`kill switch is ${risk.killSwitchActive() ? 'ON' : 'OFF'} (usage: kill <on|off>)`);
      return true;
    }
    case 'exit': case 'quit':
      console.log('bye');
      return false;
    default:
      console.log(`unknown command '${cmd}' — type 'help'`);
      return true;
  }
}

async function main() {
  provider = new ethers.JsonRpcProvider(config.chain.rpc, config.chain.id);
  adapter = new V3Adapter(provider);
  console.log('HSK Horizon Agent — conversational interface');
  console.log(`agent wallet ${ADDRESS} on HashKey testnet (chain ${config.chain.id}). Type 'help'.`);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'agent> ' });
  rl.prompt();
  let closed = false;
  const closePromise = new Promise((resolve) => rl.on('close', () => { closed = true; resolve(); }));
  // Commands run strictly serially through this chain: handlers are async
  // (live chain reads), and with piped stdin every line arrives before the
  // first handler finishes — prompting a closed interface would throw.
  let chain = Promise.resolve();
  rl.on('line', (line) => {
    chain = chain.then(async () => {
      let keep = true;
      try { keep = await handle(line); } catch (e) { console.error('error:', String(e.message || e).slice(0, 300)); }
      if (!keep) rl.close(); else if (!closed) rl.prompt();
    });
  });
  await closePromise;
  await chain; // drain queued commands before exiting
}

main().catch((e) => { console.error('FATAL:', String(e).slice(0, 400)); process.exit(1); });
