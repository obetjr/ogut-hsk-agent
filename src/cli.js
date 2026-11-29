// Read-only CLI tools for inspection and demos. Nothing here signs.
//   node src/cli.js status            balances + pool price + reference + ledger
//   node src/cli.js price             pool price (USDT per WHSK) + tick
//   node src/cli.js quote 10 USDT     quote 10 USDT -> WHSK (or WHSK -> USDT)

const ethers = require('./ethers');
const config = require('./config');
const { V3Adapter } = require('./v3');
const { ReferencePrice } = require('./signal');
const { Ledger } = require('./ledger');

const BURNER = '0xB6d5f4Af84d3124d0351D41cefB75d5F3203c039'; // display-only default

async function main() {
  const [cmd, arg1, arg2] = process.argv.slice(2);
  const provider = new ethers.JsonRpcProvider(config.chain.rpc, config.chain.id);
  const adapter = new V3Adapter(provider);
  const address = process.env.AGENT_ADDRESS || BURNER;

  if (cmd === 'price') {
    const p = await adapter.poolPrice();
    console.log(`pool price: ${p.usdtPerWhsk} USDT per WHSK (tick ${p.tick})`);
    return;
  }

  if (cmd === 'quote') {
    const amount = arg1 || '10';
    const tokenIn = (arg2 || 'USDT').toUpperCase();
    const tokenOut = tokenIn === 'USDT' ? 'WHSK' : 'USDT';
    const out = await adapter.quote(tokenIn, tokenOut, ethers.parseUnits(amount, 18));
    console.log(`${amount} ${tokenIn} -> ${ethers.formatUnits(out, 18)} ${tokenOut} (QuoterV2, fee ${config.contracts.fee})`);
    return;
  }

  // status (default)
  const [native, usdt, whsk, price, ref] = await Promise.all([
    adapter.nativeBalance(address),
    adapter.balanceOf('USDT', address),
    adapter.balanceOf('WHSK', address),
    adapter.poolPrice(),
    new ReferencePrice().get(),
  ]);
  console.log(`address:        ${address}`);
  console.log(`tHSK (native):  ${native.human}`);
  console.log(`USDT:           ${usdt.human}`);
  console.log(`WHSK:           ${whsk.human}`);
  console.log(`pool price:     ${price.usdtPerWhsk} USDT per WHSK (tick ${price.tick})`);
  console.log(`CEX reference:  ${ref.price ? ref.price + ' USD (' + ref.source + ')' : 'unavailable'}`);
  const ledger = new Ledger();
  const sum = ledger.summary(price.usdtPerWhsk);
  console.log(`open positions: ${sum.openPositions.length}`);
  for (const p of sum.openPositions) {
    console.log(`  ${p.id}: ${p.amountWhsk} WHSK @ ${p.entryPrice} -> now ${p.currentPrice} (${p.unrealisedPct.toFixed(2)}%, ${p.unrealisedPnlUsdt.toFixed(4)} USDT)`);
  }
  console.log(`realised today: ${sum.realisedTodayUsdt} USDT | total realised: ${sum.totalRealisedUsdt} USDT | trades: ${sum.totalTrades}`);
}

main().catch((e) => { console.error('FAIL:', String(e).slice(0, 400)); process.exit(1); });
