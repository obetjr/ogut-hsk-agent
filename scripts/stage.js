// scripts/stage.js — manual swap used to STAGE a pool dislocation for the
// demo. Testnet has one venue and no external order flow, so the pool price
// is static until someone trades; a staged swap creates the exact kind of
// spot-vs-TWAP dislocation the agent exists to trade (the technique is
// disclosed in the README and BUILD-LOG — nothing about it is hidden).
//
//   node scripts/stage.js sell 0.04   # sell 0.04 WHSK -> USDT (pushes WHSK down)
//   node scripts/stage.js buy 4.4     # buy WHSK with 4.4 USDT (pushes WHSK up)
//
// Prints pool price before/after and the tx hash. Receipt-verified via the
// same adapter the agent uses.

const ethers = require('../src/ethers');
const config = require('../src/config');
const { loadWallet } = require('../src/wallet');
const { V3Adapter } = require('../src/v3');

async function main() {
  const [side, amount] = process.argv.slice(2);
  if (!['sell', 'buy'].includes(side) || !amount) {
    console.error('usage: node scripts/stage.js <sell|buy> <amount>');
    process.exit(1);
  }
  const provider = new ethers.JsonRpcProvider(config.chain.rpc, config.chain.id);
  const wallet = loadWallet(provider);
  const adapter = new V3Adapter(provider, wallet);

  const before = await adapter.poolPrice();
  const tokenIn = side === 'sell' ? 'WHSK' : 'USDT';
  const tokenOut = side === 'sell' ? 'USDT' : 'WHSK';
  const res = await adapter.swap({
    tokenIn, tokenOut,
    amountInRaw: ethers.parseUnits(amount, 18),
    slippagePct: config.risk.slippagePct,
    recipient: wallet.address,
  });
  const after = await adapter.poolPrice();
  const dev = ((after.usdtPerWhsk - before.usdtPerWhsk) / before.usdtPerWhsk) * 100;
  console.log(`${side} ${amount} ${tokenIn} -> ${ethers.formatUnits(res.amountOut, 18)} ${tokenOut}`);
  console.log(`tx: ${res.txHash}`);
  console.log(`pool price: ${before.usdtPerWhsk.toFixed(4)} -> ${after.usdtPerWhsk.toFixed(4)} USDT/WHSK (${dev >= 0 ? '+' : ''}${dev.toFixed(3)}%)`);
}

main().catch((e) => { console.error('FAIL:', String(e).slice(0, 500)); process.exit(1); });
