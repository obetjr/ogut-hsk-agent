// Central configuration for the HSK Horizon trading agent.
// Everything strategy/risk related is env-overridable (see .env.example) so
// the conversational interface (phase 2) can tune the agent live by writing
// config values, without touching code.

const path = require('path');

const num = (v, d) => (v === undefined || v === '' ? d : Number(v));

const ROOT = path.join(__dirname, '..');

module.exports = {
  // --- HashKey Chain testnet (chain 133) — verified on-chain 2026-11-29 ---
  chain: {
    id: 133,
    rpc: process.env.RPC_URL || 'https://testnet.hsk.xyz',
    rpcFallback: 'https://hashkeychain-testnet.alt.technology',
    explorer: 'https://testnet-explorer.hsk.xyz',
  },

  // --- HSKSwap (Uniswap V3 fork) deployment on testnet ---
  // Addresses from @hskswap/sdk-core, verified on-chain in recon.
  contracts: {
    factory: '0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0',
    router: '0xa6914E66690c6794244B5f66a09eAEbf66254237', // SwapRouter02
    quoter: '0x73820d9eE5Bf1BfcD429580320FC7A374E8fa1cC', // QuoterV2
    pool: '0xff2b7e501c870980bf5641b4a70d0f9fb0f6f6ab', // USDT/WHSK 0.05%
    usdt: '0x98B6173A8B7DFc52ce8bc88f1184a918A1CCaa4F', // pool token0, 18 dec
    whsk: '0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6', // pool token1, 18 dec
    fee: 500, // 0.05% tier
  },

  wallet: {
    // Keystore + password are referenced by PATH ONLY and never printed.
    keystorePath: process.env.KEYSTORE_PATH || '',
    passwordPath: process.env.PASSWORD_PATH || '',
  },

  strategy: {
    signalMode: process.env.SIGNAL_MODE || 'twap', // 'twap' | 'reference'
    targetPair: 'USDT/WHSK', // the one verified-liquid pool on testnet
    pollMs: num(process.env.POLL_MS, 15000),
    tradeSizeUsdt: num(process.env.TRADE_SIZE_USDT, 10),
    spreadThresholdPct: num(process.env.SPREAD_THRESHOLD_PCT, 1.5),
    twapWindowMs: num(process.env.TWAP_WINDOW_MS, 600000),
  },

  risk: {
    takeProfitPct: num(process.env.TAKE_PROFIT_PCT, 6),
    stopLossPct: num(process.env.STOP_LOSS_PCT, 4),
    maxHoldMs: num(process.env.MAX_HOLD_MS, 1800000),
    maxPositionUsdt: num(process.env.MAX_POSITION_USDT, 25),
    maxOpenPositions: num(process.env.MAX_OPEN_POSITIONS, 1),
    dailyLossCapUsdt: num(process.env.DAILY_LOSS_CAP_USDT, 5),
    slippagePct: num(process.env.SLIPPAGE_PCT, 0.8),
  },

  killSwitch: {
    env: process.env.KILL_SWITCH === '1',
    file: path.join(ROOT, 'data', 'KILL'),
  },

  dryRun: process.env.DRY_RUN === '1',
  ledgerPath: path.join(ROOT, 'data', 'ledger.json'),
};

// Live-tuning layer: data/runtime-config.json (written by the chat
// interface) overrides strategy/risk values. Applied once here at startup;
// the agent loop re-applies it on every poll (see src/runtime-config.js).
try {
  require('./runtime-config').applyOverrides(module.exports);
} catch (_) { /* no overrides yet — defaults stand */ }
