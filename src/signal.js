// Signal engine: pool price vs an anchor price.
//
// Two anchor modes (config.strategy.signalMode):
//   'twap'      — anchor is the pool's own rolling TWAP. A spot move away
//                 from TWAP = a pool dislocation (the only honest signal on
//                 testnet, where the pool's absolute price level is a
//                 seeding artefact). DEFAULT on testnet.
//   'reference' — anchor is a public CEX price for HSK/USDT (Gate.io,
//                 CoinGecko fallback). This is the true arbitrage/spread
//                 signal and is the correct mode on mainnet, where the pool
//                 tracks the real market. On testnet the dislocation vs CEX
//                 is ~940x (pool seeded at ~75 USDT/WHSK vs ~$0.08 real), so
//                 reference deviation is reported for context but does not
//                 drive testnet trades unless explicitly selected.
//
// Signal semantics: WHSK cheap in the pool (pool price < anchor - threshold)
// -> BUY WHSK with USDT. WHSK expensive -> SELL WHSK for USDT.

async function fetchJson(url, timeoutMs = 10000) {
  const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!r.ok) throw new Error(`${url} -> HTTP ${r.status}`);
  return r.json();
}

class ReferencePrice {
  constructor() {
    this.cache = { price: null, at: 0, source: null };
    this.ttlMs = 30000;
  }

  /** HSK price in USD from public CEX APIs. Returns null when unreachable. */
  async get() {
    if (this.cache.price && Date.now() - this.cache.at < this.ttlMs) return this.cache;
    try {
      const t = await fetchJson('https://api.gateio.ws/api/v4/spot/tickers?currency_pair=HSK_USDT');
      const price = Number(t[0].last);
      if (price > 0) return (this.cache = { price, at: Date.now(), source: 'gate.io' });
    } catch (_) { /* fall through to CoinGecko */ }
    try {
      const t = await fetchJson('https://api.coingecko.com/api/v3/simple/price?ids=hashkey-ecopoints&vs_currencies=usd');
      const price = Number(t['hashkey-ecopoints'].usd);
      if (price > 0) return (this.cache = { price, at: Date.now(), source: 'coingecko' });
    } catch (_) { /* no reference available this poll */ }
    return { price: null, at: Date.now(), source: null };
  }
}

class TwapTracker {
  constructor(windowMs) {
    this.windowMs = windowMs;
    this.samples = []; // {t, price}
  }

  push(price) {
    const now = Date.now();
    this.samples.push({ t: now, price });
    const cutoff = now - this.windowMs;
    while (this.samples.length && this.samples[0].t < cutoff) this.samples.shift();
  }

  /** Time-weighted average price over the window; null until 2+ samples. */
  twap() {
    if (this.samples.length < 2) return null;
    let weighted = 0;
    let span = 0;
    for (let i = 1; i < this.samples.length; i++) {
      const dt = this.samples[i].t - this.samples[i - 1].t;
      weighted += this.samples[i - 1].price * dt;
      span += dt;
    }
    const tail = Date.now() - this.samples[this.samples.length - 1].t;
    weighted += this.samples[this.samples.length - 1].price * tail;
    span += tail;
    return span > 0 ? weighted / span : null;
  }
}

/**
 * Evaluate the current pool price against the configured anchor.
 * Returns { poolPrice, anchor, anchorKind, deviationPct, side, reference }
 * where side is 'buy' | 'sell' | null (deviation beyond threshold only).
 */
async function evaluate({ adapter, twapTracker, reference, mode, thresholdPct }) {
  const { usdtPerWhsk } = await adapter.poolPrice();
  twapTracker.push(usdtPerWhsk);

  const ref = await reference.get();
  const twap = twapTracker.twap();

  const anchor = mode === 'reference' ? ref.price : twap;
  const anchorKind = mode === 'reference' ? `cex:${ref.source}` : 'pool-twap';

  let deviationPct = null;
  let side = null;
  if (anchor && anchor > 0) {
    deviationPct = ((usdtPerWhsk - anchor) / anchor) * 100;
    if (deviationPct <= -thresholdPct) side = 'buy'; // WHSK cheap in pool
    else if (deviationPct >= thresholdPct) side = 'sell'; // WHSK expensive in pool
  }

  return {
    poolPrice: usdtPerWhsk,
    anchor,
    anchorKind,
    deviationPct,
    side,
    reference: ref,
    twap,
  };
}

module.exports = { ReferencePrice, TwapTracker, evaluate };
