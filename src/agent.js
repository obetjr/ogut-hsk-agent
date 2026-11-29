// HSK Horizon Agent — autonomous trading loop for HSKSwap (chain 133 testnet).
//
// Loop shape ported from the GIWA flip engine:
//   poll -> signal -> manage open positions (TP/SL/max-hold) -> risk-gated
//   entry -> receipt-verified execution -> ledger.
//
// Safety posture:
//   * kill switch (env KILL_SWITCH=1 or data/KILL file) halts everything,
//     checked before any signing, every iteration
//   * if the wallet has no tHSK for gas, the agent runs in OBSERVE mode
//     (signals + decisions logged, nothing signed) instead of crashing
//   * DRY_RUN=1 forces observe mode even when funded
//
// Usage: node src/agent.js [--once]

const ethers = require('./ethers');
const config = require('./config');
const runtimeConfig = require('./runtime-config');
const { loadWallet } = require('./wallet');
const { V3Adapter } = require('./v3');
const signal = require('./signal');
const risk = require('./risk');
const { Ledger } = require('./ledger');

const fmt = (n, d = 4) => (n === null || n === undefined ? 'n/a' : Number(n).toFixed(d));
const now = () => new Date().toISOString();

async function main() {
  const once = process.argv.includes('--once');
  const provider = new ethers.JsonRpcProvider(config.chain.rpc, config.chain.id);
  const ledger = new Ledger();
  const twapTracker = new signal.TwapTracker(config.strategy.twapWindowMs);
  const reference = new signal.ReferencePrice();

  // Wallet is optional at boot: without it (or without gas) we observe.
  let wallet = null;
  let adapter = new V3Adapter(provider);
  try {
    wallet = loadWallet(provider);
    adapter = new V3Adapter(provider, wallet);
    console.log(`[${now()}] wallet loaded: ${wallet.address}`);
  } catch (e) {
    console.log(`[${now()}] no wallet (${e.message}) — OBSERVE mode`);
  }

  let observe = config.dryRun || !wallet;
  if (wallet && !config.dryRun) {
    const bal = await adapter.nativeBalance(wallet.address);
    if (bal.raw === 0n) {
      observe = true;
      console.log(`[${now()}] wallet has 0 tHSK for gas — OBSERVE mode (funding blocked, see BUILD-LOG.md)`);
    }
  }
  console.log(`[${now()}] mode=${observe ? 'OBSERVE' : 'LIVE'} signal=${config.strategy.signalMode} poll=${config.strategy.pollMs}ms`);

  let stopping = false;
  process.on('SIGINT', () => { stopping = true; });

  // eslint-disable-next-line no-constant-condition
  while (true) {
    try {
      await pollOnce({ adapter, wallet, ledger, twapTracker, reference, observe });
    } catch (e) {
      console.error(`[${now()}] poll error: ${String(e.message || e).slice(0, 300)}`);
    }
    if (once || stopping) break;
    await new Promise((r) => setTimeout(r, config.strategy.pollMs));
  }
  console.log(`[${now()}] agent stopped`);
}

async function pollOnce({ adapter, wallet, ledger, twapTracker, reference, observe }) {
  // Live-tuning: re-apply chat-written overrides (data/runtime-config.json)
  // so operator changes take effect on this poll without a restart.
  runtimeConfig.applyOverrides(config);

  const s = await signal.evaluate({
    adapter,
    twapTracker,
    reference,
    mode: config.strategy.signalMode,
    thresholdPct: config.strategy.spreadThresholdPct,
  });

  const view = ledger.summary(s.poolPrice);
  console.log(
    `[${now()}] pool=${fmt(s.poolPrice)} USDT/WHSK anchor=${fmt(s.anchor)} (${s.anchorKind}) ` +
    `dev=${fmt(s.deviationPct, 2)}% ref=${s.reference.price ? fmt(s.reference.price) + ' (' + s.reference.source + ')' : 'n/a'} ` +
    `open=${view.openPositions.length} realisedToday=${fmt(view.realisedTodayUsdt, 2)} USDT ` +
    `cfg: size=${config.strategy.tradeSizeUsdt} USDT thr=${config.strategy.spreadThresholdPct}% poll=${config.strategy.pollMs}ms`
  );

  if (risk.killSwitchActive()) {
    console.log(`[${now()}] KILL SWITCH ACTIVE — no trading this poll`);
    return;
  }

  // 1) Manage open positions first (exits take priority over entries).
  for (const pos of ledger.openPositions()) {
    const exitReason = risk.evaluateExit(pos, s.poolPrice) || (s.side === 'sell' ? 'signal-flip' : null);
    if (exitReason) {
      await exitPosition({ adapter, wallet, ledger, pos, reason: exitReason, observe });
    }
  }

  // 2) Entries.
  if (s.side === 'buy') {
    const gate = risk.checkEntry({
      sizeUsdt: config.strategy.tradeSizeUsdt,
      openPositions: ledger.openPositions(),
      realisedTodayUsdt: ledger.realisedTodayUsdt(),
    });
    if (!gate.ok) {
      console.log(`[${now()}] entry blocked by risk layer: ${gate.reason}`);
      return;
    }
    await enterPosition({ adapter, wallet, ledger, observe });
  }
}

async function enterPosition({ adapter, wallet, ledger, observe }) {
  const sizeUsdt = config.strategy.tradeSizeUsdt;
  const amountIn = ethers.parseUnits(String(sizeUsdt), 18);
  if (observe) {
    const expected = await adapter.quote('USDT', 'WHSK', amountIn);
    console.log(`[${now()}] OBSERVE: would BUY ~${fmt(Number(ethers.formatUnits(expected, 18)), 6)} WHSK for ${sizeUsdt} USDT`);
    return;
  }
  const res = await adapter.swap({
    tokenIn: 'USDT', tokenOut: 'WHSK', amountInRaw: amountIn,
    slippagePct: config.risk.slippagePct, recipient: wallet.address,
  });
  const whskGot = Number(ethers.formatUnits(res.amountOut, 18));
  const entryPrice = sizeUsdt / whskGot;
  const id = `pos-${Date.now()}`;
  ledger.openPosition({
    id, openedAt: Date.now(), entryPrice,
    amountWhsk: whskGot, amountWhskRaw: res.amountOut.toString(),
    costUsdt: sizeUsdt, entryTxHash: res.txHash,
  });
  ledger.recordTrade({
    kind: 'entry', positionId: id, txHash: res.txHash,
    amountInUsdt: sizeUsdt, amountOutWhsk: whskGot, price: entryPrice,
  });
  console.log(`[${now()}] ENTRY ${id}: ${sizeUsdt} USDT -> ${fmt(whskGot, 6)} WHSK @ ${fmt(entryPrice)} tx=${res.txHash}`);
}

async function exitPosition({ adapter, wallet, ledger, pos, reason, observe }) {
  if (observe) {
    console.log(`[${now()}] OBSERVE: would EXIT ${pos.id} (${reason}) — ${fmt(pos.amountWhsk, 6)} WHSK`);
    return;
  }
  const res = await adapter.swap({
    tokenIn: 'WHSK', tokenOut: 'USDT', amountInRaw: BigInt(pos.amountWhskRaw),
    slippagePct: config.risk.slippagePct, recipient: wallet.address,
  });
  const usdtGot = Number(ethers.formatUnits(res.amountOut, 18));
  const realised = usdtGot - pos.costUsdt;
  const exitPrice = usdtGot / pos.amountWhsk;
  ledger.closePosition(pos.id, { exitPrice, exitTxHash: res.txHash, reason, realisedPnlUsdt: realised });
  console.log(`[${now()}] EXIT ${pos.id} (${reason}): ${fmt(pos.amountWhsk, 6)} WHSK -> ${fmt(usdtGot, 4)} USDT, realised ${fmt(realised, 4)} USDT tx=${res.txHash}`);
}

main().catch((e) => { console.error('FATAL:', String(e).slice(0, 500)); process.exit(1); });
