// HSKSwap V3 adapter — HashKey Chain testnet (chain 133).
//
// HSKSwap is a Uniswap V3 fork, so this is the standard V3 surface:
//   quotes  -> QuoterV2.quoteExactInputSingle   (via staticCall, never a tx)
//   swaps   -> SwapRouter02.exactInputSingle    (min-out slippage guard)
//   price   -> pool slot0()                     (sqrtPriceX96)
//   wrap    -> WHSK.deposit() / withdraw()      (WETH9 semantics)
//
// Discipline ported from the GIWA flip engine:
//   * staticCall pre-flight before every state-changing call
//   * exact-amount ERC20 approvals only (never unlimited)
//   * every trade verified by TX RECEIPT + balance delta — the testnet RPC
//     is load-balanced across nodes at different sync heights, so block
//     numbers are never trusted for accounting.

const ethers = require('./ethers');
const config = require('./config');

const ERC20_ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function decimals() view returns (uint8)',
  'function symbol() view returns (string)',
  'function allowance(address owner, address spender) view returns (uint256)',
  'function approve(address spender, uint256 amount) returns (bool)',
  'event Transfer(address indexed from, address indexed to, uint256 value)',
];
const WETH_ABI = [
  'function deposit() payable',
  'function withdraw(uint256 amount)',
];
const QUOTER_ABI = [
  'function quoteExactInputSingle(tuple(address tokenIn, address tokenOut, uint256 amountIn, uint24 fee, uint160 sqrtPriceLimitX96) params) returns (uint256 amountOut, uint160 sqrtPriceX96After, uint32 initializedTicksCrossed, uint256 gasEstimate)',
];
const ROUTER_ABI = [
  // SwapRouter02 signature: NO per-call deadline field (that was the
  // original SwapRouter). Verified live in phase 2 — the deadline-style
  // call reverts with empty data on this deployment. See BUILD-LOG.
  'function exactInputSingle(tuple(address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)',
];
const POOL_ABI = [
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function fee() view returns (uint24)',
  'function liquidity() view returns (uint128)',
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
];

class V3Adapter {
  constructor(provider, signer = null) {
    this.provider = provider;
    this.signer = signer;
    const c = config.contracts;
    const rw = signer || provider;
    this.usdt = new ethers.Contract(c.usdt, ERC20_ABI, rw);
    this.whsk = new ethers.Contract(c.whsk, [...ERC20_ABI, ...WETH_ABI], rw);
    this.quoter = new ethers.Contract(c.quoter, QUOTER_ABI, provider);
    this.router = new ethers.Contract(c.router, ROUTER_ABI, rw);
    this.pool = new ethers.Contract(c.pool, POOL_ABI, provider);
    this.fee = c.fee;
    this.decimals = { usdt: 18, whsk: 18 }; // verified on-chain; both 18 on testnet
  }

  token(symbol) {
    return symbol === 'USDT' ? this.usdt : this.whsk;
  }
  tokenAddress(symbol) {
    return symbol === 'USDT' ? config.contracts.usdt : config.contracts.whsk;
  }

  async balanceOf(symbol, address) {
    const raw = await this.token(symbol).balanceOf(address);
    return { raw, human: Number(ethers.formatUnits(raw, this.decimals[symbol.toLowerCase()])) };
  }

  async nativeBalance(address) {
    const raw = await this.provider.getBalance(address);
    return { raw, human: Number(ethers.formatEther(raw)) };
  }

  /**
   * Pool spot price in USDT per 1 WHSK, derived from slot0.
   * price(token1/token0) = (sqrtPriceX96 / 2^96)^2, decimal-adjusted.
   */
  async poolPrice() {
    const slot0 = await this.pool.slot0();
    const sqrt = Number(slot0.sqrtPriceX96) / 2 ** 96;
    const whskPerUsdt = sqrt * sqrt * 10 ** (this.decimals.usdt - this.decimals.whsk);
    return { usdtPerWhsk: 1 / whskPerUsdt, tick: Number(slot0.tick) };
  }

  /** Quote an exact-input swap via QuoterV2 (staticCall — no tx, no gas). */
  async quote(tokenIn, tokenOut, amountInRaw) {
    const params = {
      tokenIn: this.tokenAddress(tokenIn),
      tokenOut: this.tokenAddress(tokenOut),
      amountIn: amountInRaw,
      fee: this.fee,
      sqrtPriceLimitX96: 0n,
    };
    const [amountOut] = await this.quoter.quoteExactInputSingle.staticCall(params);
    return amountOut;
  }

  /** Approve the router for exactly `amount` if the current allowance is short. */
  async ensureApproval(tokenSymbol, owner, amount) {
    const token = this.token(tokenSymbol);
    const current = await token.allowance(owner, config.contracts.router);
    if (current >= amount) return null;
    const tx = await token.approve(config.contracts.router, amount);
    const receipt = await tx.wait();
    if (receipt.status !== 1) throw new Error(`approve failed: ${tx.hash}`);
    return tx.hash;
  }

  /**
   * Execute an exact-input swap with the full safety pipeline:
   * quote -> min-out from slippage guard -> staticCall pre-flight ->
   * exact approval -> send -> receipt verify -> actual-out from logs.
   * Returns { txHash, amountIn, amountOut, expectedOut, gasUsed } (raw BigInts
   * serialised to strings by callers that persist them).
   */
  async swap({ tokenIn, tokenOut, amountInRaw, slippagePct, recipient }) {
    if (!this.signer) throw new Error('swap requires a signer');
    const expectedOut = await this.quote(tokenIn, tokenOut, amountInRaw);
    const slippageBps = BigInt(Math.round(slippagePct * 100));
    const amountOutMinimum = (expectedOut * (10000n - slippageBps)) / 10000n;

    const params = {
      tokenIn: this.tokenAddress(tokenIn),
      tokenOut: this.tokenAddress(tokenOut),
      fee: this.fee,
      recipient,
      amountIn: amountInRaw,
      amountOutMinimum,
      sqrtPriceLimitX96: 0n,
    };

    // Approval BEFORE the pre-flight: the simulation executes the router's
    // transferFrom, so it reverts on a fresh wallet until the exact-amount
    // allowance exists. (Found live in phase 2 — see BUILD-LOG.)
    const approveTx = await this.ensureApproval(tokenIn, recipient, amountInRaw);

    // Pre-flight: simulate the exact call before spending gas on it.
    await this.router.exactInputSingle.staticCall(params, { value: 0n });

    const balBefore = await this.token(tokenOut).balanceOf(recipient);
    const tx = await this.router.exactInputSingle(params, { value: 0n });
    const receipt = await tx.wait();
    if (receipt.status !== 1) throw new Error(`swap reverted: ${tx.hash}`);
    const balAfter = await this.token(tokenOut).balanceOf(recipient);

    return {
      txHash: tx.hash,
      approveTx,
      amountIn: amountInRaw,
      amountOut: balAfter - balBefore, // actual received, from balance delta
      expectedOut,
      gasUsed: receipt.gasUsed,
    };
  }

  /** Wrap native HSK into WHSK (deposit), with staticCall pre-flight. */
  async wrap(amountRaw, owner) {
    if (!this.signer) throw new Error('wrap requires a signer');
    await this.whsk.deposit.staticCall({ value: amountRaw });
    const tx = await this.whsk.deposit({ value: amountRaw });
    const receipt = await tx.wait();
    if (receipt.status !== 1) throw new Error(`wrap reverted: ${tx.hash}`);
    return { txHash: tx.hash, gasUsed: receipt.gasUsed };
  }

  /** Unwrap WHSK back to native HSK. */
  async unwrap(amountRaw) {
    if (!this.signer) throw new Error('unwrap requires a signer');
    await this.whsk.withdraw.staticCall(amountRaw);
    const tx = await this.whsk.withdraw(amountRaw);
    const receipt = await tx.wait();
    if (receipt.status !== 1) throw new Error(`unwrap reverted: ${tx.hash}`);
    return { txHash: tx.hash, gasUsed: receipt.gasUsed };
  }
}

module.exports = { V3Adapter };
