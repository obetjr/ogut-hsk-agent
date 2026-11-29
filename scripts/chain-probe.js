// probe.js — read-only chain 133 state check (no signing, no funds moved)
const { ethers } = require('/home/hatch/workspace/fastmint/ethers.umd.min.js');

const RPC = 'https://testnet.hsk.xyz';
const BURNER = '0xB6d5f4Af84d3124d0351D41cefB75d5F3203c039';
const POOL = '0xff2b7e501c870980bf5641b4a70d0f9fb0f6f6ab';
const FACTORY = '0x2dC2c21D1049F786C535bF9d45F999dB5474f3A0';

const ERC20 = [
  'function symbol() view returns (string)',
  'function decimals() view returns (uint8)',
  'function balanceOf(address) view returns (uint256)',
];
const POOL_ABI = [
  'function token0() view returns (address)',
  'function token1() view returns (address)',
  'function fee() view returns (uint24)',
  'function liquidity() view returns (uint128)',
  'function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16 observationIndex, uint16 observationCardinality, uint16 observationCardinalityNext, uint8 feeProtocol, bool unlocked)',
];
const FACTORY_ABI = ['function getPool(address,address,uint24) view returns (address)'];

async function main() {
  const p = new ethers.JsonRpcProvider(RPC, 133);
  const net = await p.getNetwork();
  console.log('chainId:', net.chainId.toString());
  const bal = await p.getBalance(BURNER);
  console.log('burner tHSK:', ethers.formatEther(bal));

  const pool = new ethers.Contract(POOL, POOL_ABI, p);
  const [t0, t1, fee, liq, slot0] = await Promise.all([
    pool.token0(), pool.token1(), pool.fee(), pool.liquidity(), pool.slot0(),
  ]);
  console.log('pool token0:', t0);
  console.log('pool token1:', t1);
  console.log('pool fee:', fee.toString());
  console.log('pool liquidity:', liq.toString());
  console.log('slot0 sqrtPriceX96:', slot0.sqrtPriceX96.toString(), 'tick:', slot0.tick.toString());

  for (const [label, addr] of [['token0', t0], ['token1', t1]]) {
    const c = new ethers.Contract(addr, ERC20, p);
    const [sym, dec, b] = await Promise.all([c.symbol(), c.decimals(), c.balanceOf(BURNER)]);
    console.log(`${label} ${addr}: symbol=${sym} decimals=${dec} burnerBalance=${ethers.formatUnits(b, dec)}`);
  }
  // price from sqrtPriceX96: price(token1/token0) = (sqrtPriceX96 / 2^96)^2
  const sp = Number(slot0.sqrtPriceX96) / 2 ** 96;
  console.log('raw price token1 per token0:', (sp * sp).toString());

  const factory = new ethers.Contract(FACTORY, FACTORY_ABI, p);
  console.log('factory.getPool(t0,t1,fee):', await factory.getPool(t0, t1, fee));
}
main().catch((e) => { console.error('FAIL:', String(e).slice(0, 500)); process.exit(1); });
