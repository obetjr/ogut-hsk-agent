// scripts/fund.js — one-shot wallet bootstrap, run AFTER the faucet claim
// lands (see BUILD-LOG.md step 1 for the human faucet step):
//   1. wrap everything above the gas reserve into WHSK
//   2. swap a small fixed slice of that WHSK into USDT through the pool
// so the agent starts out holding both sides of the USDT/WHSK pair, with
// most of the WHSK kept in reserve for staging pool dislocations (phase 2).
// Every step is receipt-verified; all tx hashes are printed.
//
// Phase-2 split (capital is only 0.1 tHSK — see BUILD-LOG phase 2):
//   reserve 0.035 tHSK native (>= the ~0.03 gas-reserve floor), wrap 0.065,
//   swap 0.02 WHSK -> ~1.5 USDT, keep ~0.045 WHSK for staging.

const ethers = require('../src/ethers');
const config = require('../src/config');
const { loadWallet } = require('../src/wallet');
const { V3Adapter } = require('../src/v3');

async function main() {
  const provider = new ethers.JsonRpcProvider(config.chain.rpc, config.chain.id);
  const wallet = loadWallet(provider);
  const adapter = new V3Adapter(provider, wallet);
  const me = wallet.address;

  const native = await adapter.nativeBalance(me);
  console.log('wallet:', me);
  console.log('tHSK balance:', native.human);
  if (native.raw === 0n) {
    console.error('BLOCKED: 0 tHSK — claim the faucet first (BUILD-LOG.md step 1).');
    process.exit(1);
  }

  // Gas reserve: keep 0.035 tHSK native (>= ~0.03 floor); wrap the rest.
  // Resumable: if a previous run already wrapped (native at/below reserve),
  // skip the wrap and continue with the swap leg.
  const reserve = ethers.parseEther('0.035');
  const wrapAmt = native.raw - reserve;
  if (wrapAmt > 0n) {
    const w = await adapter.wrap(wrapAmt, me);
    console.log(`wrap ${ethers.formatEther(wrapAmt)} HSK -> WHSK: ${w.txHash}`);
  } else {
    const existing = await adapter.balanceOf('WHSK', me);
    if (existing.raw <= 0n) {
      console.error('BLOCKED: balance too small to wrap after gas reserve, and no WHSK held.');
      process.exit(1);
    }
    console.log(`wrap skipped — native already at reserve, WHSK held: ${existing.human}`);
  }

  const whsk = await adapter.balanceOf('WHSK', me);
  // Swap only a small fixed slice into USDT; keep the rest of the WHSK for
  // staging dislocations in phase 2. Cap at half the WHSK balance for safety.
  const targetSwap = ethers.parseEther('0.02');
  const swapAmt = targetSwap < whsk.raw / 2n ? targetSwap : whsk.raw / 2n;
  const s = await adapter.swap({
    tokenIn: 'WHSK', tokenOut: 'USDT', amountInRaw: swapAmt,
    slippagePct: config.risk.slippagePct, recipient: me,
  });
  console.log(`swap ${ethers.formatUnits(swapAmt, 18)} WHSK -> ${ethers.formatUnits(s.amountOut, 18)} USDT: ${s.txHash}`);

  const [n2, u2, w2] = await Promise.all([
    adapter.nativeBalance(me), adapter.balanceOf('USDT', me), adapter.balanceOf('WHSK', me),
  ]);
  console.log('final balances — tHSK:', n2.human, '| USDT:', u2.human, '| WHSK:', w2.human);
}

main().catch((e) => { console.error('FAIL:', String(e).slice(0, 500)); process.exit(1); });
