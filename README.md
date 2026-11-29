# HSK Horizon Agent

An autonomous AI trading agent for **HSKSwap** (the Uniswap V3 fork on
HashKey Chain), built for the **HSK Chain Horizon Hackathon — Track 1:
AI Agent Trading**.

The agent watches the USDT/WHSK pool on HashKey Chain testnet, detects
price dislocations against an anchor price, and trades them autonomously —
with a strict risk layer (position caps, take-profit / stop-loss tiers,
max-hold, daily loss cap, and a hard kill switch) enforced *before* any
transaction is signed. Every trade is verified by transaction receipt and
recorded in a persistent PnL ledger.

> Testnet only (chain 133). No real funds. The same code ports to mainnet
> (chain 177) by swapping the address map in `src/config.js` — HSKSwap uses
> the same SDK layout on both networks.

## How it works

```
        ┌─────────────┐   slot0 price    ┌──────────────┐
        │  HSKSwap V3 │ ───────────────► │ Signal engine │
        │ USDT/WHSK   │                  │ pool vs anchor│
        │ pool        │ ◄─────────────── │  (TWAP / CEX) │
        └─────────────┘   swaps          └──────┬───────┘
              ▲                                 │ signal
              │                        ┌────────▼───────┐
        ┌─────┴───────┐   approve /    │  Risk layer     │  kill switch,
        │  Executor   │   reject       │  TP/SL/max-hold │  caps, daily
        │ (keystore   │ ◄───────────── │  + entry gates  │  loss limit
        │  signer)    │                └────────────────┘
        └─────┬───────┘
              │ receipt-verified fills
        ┌─────▼───────┐
        │ JSON ledger │  trades, open positions, realised PnL per day
        └─────────────┘
```

**Signal.** Two anchor modes (`SIGNAL_MODE`):
- `twap` (default): anchor = the pool's own rolling TWAP. Spot deviating
  beyond `SPREAD_THRESHOLD_PCT` from TWAP = a dislocation. WHSK cheap →
  buy; WHSK expensive → sell. This is the honest mode on testnet, where
  the pool's absolute price level is a seeding artefact.
- `reference`: anchor = a public CEX price for HSK/USDT (Gate.io, with a
  CoinGecko fallback) — the classic cross-venue spread/arbitrage signal,
  and the correct mode on mainnet where the pool tracks the real market.

**Execution.** Quotes come from QuoterV2 via `staticCall`; swaps go through
SwapRouter02 `exactInputSingle` with a deadline and a min-out slippage
guard, after a `staticCall` pre-flight of the exact transaction and an
exact-amount ERC20 approval (never unlimited). Fills are accounted from
receipt-verified balance deltas — the testnet RPC is load-balanced across
nodes at different sync heights, so block numbers are never trusted.

**Risk.** Ported from a live flip-trading engine and extended:
fixed trade size with a max-position cap, take-profit / stop-loss tiers,
max hold time, a daily realised-loss cap that halts new entries, and a
**kill switch** (`KILL_SWITCH=1` or a `data/KILL` file) that stops all
trading immediately. If the wallet has no gas, the agent degrades to
OBSERVE mode (signals and decisions logged, nothing signed) instead of
crashing.

**Conversational interface.** `node src/chat.js` opens a chat-style REPL:
live positions + PnL (`status`, `positions`, `trades`), and plain
commands to retune the running agent — `size`, `freq` (poll interval),
`threshold`, `risk <conservative|balanced|aggressive>`, `tp` / `sl` /
`hold`, `mode`, `target` — plus `pause` / `resume` / `kill on|off`.
Adjustments persist to `data/runtime-config.json`, which the agent
re-reads on **every poll**, so changes take effect live with no restart
(demonstrated in the verified run below: the entry threshold was lowered
through chat mid-run and the agent entered on the next polls).

## Run it

```bash
npm install
cp .env.example .env        # point KEYSTORE_PATH / PASSWORD_PATH at your
                            # testnet keystore (kept outside the repo)

# 0. Get testnet tHSK: https://faucet.hsk.xyz (human captcha step)
# 1. Bootstrap both sides of the pair (wrap HSK->WHSK, swap half to USDT):
node scripts/fund.js

# 2. Inspect:
node src/cli.js status      # balances, pool price, CEX reference, ledger
node src/cli.js quote 10 USDT

# 3. Trade:
DRY_RUN=1 node src/agent.js # observe mode — decisions logged, no signing
node src/agent.js           # live autonomous loop
node src/agent.js --once    # a single poll

# 4. Operate it conversationally (separate terminal, agent keeps running):
node src/chat.js            # status / positions / size / freq / risk / pause…
```

## Layout

| File | Role |
|---|---|
| `src/config.js` | Chain/contract addresses + all strategy & risk knobs (env-driven) |
| `src/v3.js` | HSKSwap V3 adapter: QuoterV2 quotes, SwapRouter02 swaps, wrap/unwrap, slot0 price |
| `src/signal.js` | TWAP tracker + CEX reference price + deviation evaluation |
| `src/risk.js` | Entry gates, TP/SL/max-hold exits, kill switch |
| `src/ledger.js` | Persistent JSON ledger: trades, positions, daily PnL |
| `src/agent.js` | The autonomous loop: poll → signal → risk → execute → record |
| `src/cli.js` | Read-only inspection tools (status / price / quote) |
| `src/chat.js` | Conversational interface: live positions/PnL + live retuning commands |
| `src/runtime-config.js` | Persists chat adjustments (`data/runtime-config.json`); applied by the agent every poll |
| `scripts/fund.js` | One-shot wallet bootstrap after the faucet claim (resumable) |
| `scripts/stage.js` | Manual swap used to stage a pool dislocation for the demo (disclosed technique) |
| `scripts/chain-probe.js` | Read-only chain/pool sanity probe |

## Verified on testnet (2026-11-29)

All results below are real testnet transactions from the agent wallet
`0xB6d5f4Af84d3124d0351D41cefB75d5F3203c039` on pool
`0xff2b7e501c870980bf5641b4a70d0f9fb0f6f6ab` (USDT/WHSK, 0.05%). Full
journal with every hash: `BUILD-LOG.md`.

- **Funding:** faucet 0.1 tHSK → wrap 0.065 to WHSK
  (`0xaa6a9ce4…bd445b`) → swap 0.02 WHSK → 1.50396 USDT (`0x7032b956…7a25a3`),
  keeping 0.035 tHSK as gas reserve.
- **Live autonomous run:** ~11 minutes, 76 polls. Testnet has one venue
  and no external order flow, so dislocations were *staged* with disclosed
  manual swaps (`scripts/stage.js`) — the same spot-vs-TWAP dislocation
  the agent exists to trade. The agent entered and exited **autonomously**
  both times:
  - Cycle 1: staged sell `0xcaa00348…d54e7` (−0.016%) → agent ENTRY
    1 USDT → 0.013287 WHSK (`0x8b35a271…0e747c`) → staged buy-back
    `0xb1e6cd72…9ffe` → agent EXIT on signal-flip (`0x63c007d4…a5010`),
    realised **−0.00081 USDT**.
  - Cycle 2: staged sell `0x2a6d34b6…8c26e6` → agent ENTRY
    (`0xcb3ace15…da6e`) → EXIT on max-hold 150 s (`0x7500d618…2c14`),
    realised **−0.00100 USDT**.
  - Net realised over the run: **−0.00181 USDT** (0W / 2L). Honest math:
    a 0.016% dislocation is smaller than the 0.05%-per-side pool fee, so
    these scalps could not profit — what is proven is the complete loop
    (signal → risk gate → execution → two distinct exit paths → ledger
    accounting) with losses bounded to ≈0.001 USDT per trade by the
    sizing caps. On a venue with real flow, the same engine trades
    dislocations that exceed the fee drag.
- **Live tuning proven:** the entry threshold was lowered mid-run through
  the chat interface (`threshold 0.008`); the running agent applied it on
  the next poll and entered — no restart.
- **Final balances after the run:** 0.03371 tHSK (reserve held) ·
  4.01734 USDT · 0.01150 WHSK · 0 open positions.

Two integration bugs were found *by going live* and fixed (documented in
`BUILD-LOG.md`): approval must precede the staticCall pre-flight, and the
testnet router is SwapRouter02 — its `exactInputSingle` has **no**
deadline field, so the original-SwapRouter ABI reverts with empty data.

## Roadmap

- Longer live runs against real pool flow; reference-mode (CEX spread)
  as the primary signal on mainnet, where the pool tracks the market.
- Demo video of the staged-dislocation run; mainnet config flip on request.
