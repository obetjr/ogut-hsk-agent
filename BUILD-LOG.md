# BUILD LOG — HSK Chain Horizon Hackathon, Track 1 (AI Agent Trading)

Build started: Sun 2026-11-29 ~18:05 WIB. Deadline: Wed 3 Dec 11:00 WIB.
Target: HashKey Chain **testnet** (chain 133) only. No mainnet, no real funds.

---

## Step 0 — Chain state verified live (2026-11-29 18:0x WIB)

Read-only probe (`probe.js`) against https://testnet.hsk.xyz:

- chainId = 133 ✓
- Pool `0xff2b7e501c870980bf5641b4a70d0f9fb0f6f6ab`: token0 = USDT
  `0x98B6173A8B7DFc52ce8bc88f1184a918A1CCaa4F` (**18 decimals** on testnet),
  token1 = WHSK `0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6` (18 dec), fee = 500,
  `factory.getPool(USDT, WHSK, 500)` returns the pool ✓
- Pool liquidity ≈ 4.36×10²⁴ (deep), slot0 tick −43228 → pool price ≈
  **75.38 USDT per WHSK** (testnet seeding price; real HSK trades ≈ $0.080 —
  see signal note below).
- Burner `0xB6d5f4Af84d3124d0351D41cefB75d5F3203c039`: **0 tHSK, 0 USDT, 0 WHSK**.

## Step 1 — FUNDING: BLOCKED on a human captcha step (details + exact fix)

Programmatic routes attempted 2026-11-29:

1. **Official faucet** — faucet.hsk.xyz → redirects to faucet.hskchain.net/faucet.
   Claim API = `POST https://faucet-api.hashkeychain.net/api/faucet/drip`
   with body `{token, address}` where `token` is a **Google reCAPTCHA v2**
   response, and the request must also carry an `X-Signature` HMAC header
   (direct probe without it → `401 {"message":"Missing X-Signature header"}`).
   → Cannot be claimed from a script; needs a human in a browser.
2. **thirdweb faucet** (0.01 tHSK/day, chain page) — wallet-connect + captcha
   UI flow; no programmatic claim path.
3. **Bridge route (Sepolia → HSK testnet)** — the burner holds ≈1.028 Sepolia
   ETH, so this route is funded on the L1 side. But the bridge
   (testnet-bridge.hashkeychain.net, a Superbridge-style UI) does not publish
   its L1 contract addresses in docs, HashKey is not in the Optimism
   superchain registry, and the L1 bridge/portal addresses could not be
   identified programmatically in the time box → deposit is a UI step too
   (connect wallet → wrap ETH to WETH on Sepolia → deposit).

**EXACT HUMAN STEP NEEDED (pick one, ~2 minutes):**
- Go to **https://faucet.hsk.xyz**, enter address
  `0xB6d5f4Af84d3124d0351D41cefB75d5F3203c039`, complete the reCAPTCHA, claim.
  (A hackathon peer reports the official faucet drips 0.1 HSK — plenty.)
- Or claim 0.01 tHSK at the thirdweb HashKey Chain Testnet chain page faucet.

Everything below is built and verified read-only so that the moment tHSK
lands, `node scripts/fund.js` + `node src/agent.js` run the first live
round trip with no further code changes.

## Signal design note (important, honest-demo decision)

CEX reference price IS reachable from this VM: Gate.io `HSK_USDT` last =
**$0.08012**, CoinGecko ≈ $0.0799 (Binance geo-blocked, Bybit geo-blocked,
OKX has no HSK spot pair). But the testnet pool prices WHSK at ≈75 USDT —
a ~940× dislocation that is a testnet seeding artefact, not an arbitrage.
So the agent implements BOTH signal modes:
- `twap` (default on testnet): deviation of spot pool price from the pool's
  own rolling TWAP — fires on real pool dislocations (incl. staged ones).
- `reference`: pool vs CEX reference — the true arbitrage mode, correct on
  mainnet where the pool tracks the market; on testnet it is reported for
  context only and does not drive trades by default.

## Build progress

- [x] Step 0: chain/pool/wallet probe
- [x] Step 1: funding attempts (blocked — see above)
- [x] Step 2: V3 adapter (quoter + router + wrap)
- [x] Step 3: signal engine (TWAP + CEX reference)
- [x] Step 4: risk layer + kill switch
- [x] Step 5: executor loop + JSON ledger
- [ ] Step 6: first live round trip (pending funding)

## Verification run (2026-11-29 ~18:07–18:09 WIB) — everything except live fills

All read-only / observe-mode checks PASSED against the live testnet pool:

- `cli.js price` → 75.3761 USDT per WHSK (tick −43228), matches probe.
- `cli.js quote 10 USDT` → 0.132567 WHSK; `quote 1 WHSK` → 75.1887 USDT
  (QuoterV2 staticCall both directions, consistent with spot ± fee/impact).
- `cli.js status` → balances 0/0/0, CEX reference 0.08012 USD via Gate.io.
- Risk self-test: entry gate accepts 10 USDT, rejects 100 (> max 25),
  rejects at daily-loss cap; exits fire correctly (TP @ +7%, SL @ −5%,
  max-hold @ 30m+1ms); kill switch flag read correctly.
- Ledger self-test: open → mark-to-market view (+6.67% / +0.65 USDT on a
  synthetic position) → close → daily realised PnL recorded.
- Agent OBSERVE run: wallet decrypted (address matches burner), 0 tHSK
  detected → OBSERVE mode; TWAP anchor appears from poll 2, deviation
  0.00% on the flat pool, no spurious signal; with `data/KILL` present the
  loop prints KILL SWITCH ACTIVE and trades nothing (flag removed after).

**Remaining for the first live round trip:** only the faucet claim (human
step above). Then, in order:
`node scripts/fund.js` (wrap + seed swap) →
`KEYSTORE_PATH=… PASSWORD_PATH=… node src/agent.js` (live loop; force a
round trip by temporarily setting SPREAD_THRESHOLD_PCT low or staging a
dislocation with a manual swap) → record tx hashes + realised PnL here.

---

# PHASE 2 — funding, first live round trips, live run, chat interface

Phase 2 executed 2026-11-29 ~18:10–18:35 WIB. The faucet claim landed
before this phase (tx `0x075bcaa2a7b9c08591c8417384f5f450498ee70fe1662af1ff64f8adc7054ae7`,
+0.1 tHSK, receipt-verified). All activity testnet (chain 133) only.

## Two adapter bugs found live and fixed (phase 1 never exercised swaps)

1. **Approval ordering** — `V3Adapter.swap()` ran the `staticCall`
   pre-flight *before* `ensureApproval`, so the simulation reverted on any
   fresh wallet (router `transferFrom` has no allowance yet). Fixed: exact
   approval first, then pre-flight, then send.
2. **Wrong router ABI** — the adapter encoded the *original* SwapRouter
   `exactInputSingle` (with a `deadline` field, selector `0x414bf389`),
   but the testnet deployment is **SwapRouter02** (no deadline field,
   selector `0x04e45aaf`). The deadline-style call reverts with empty data.
   Proven by probe: Router02-style `staticCall` succeeded
   (0.02 WHSK → 1.50396 USDT) where the old style reverted. ABI + params
   fixed in `src/v3.js`.

## Step 1 — FUND (scripts/fund.js, split adjusted + documented in the script)

Default split (wrap ½, swap ½ of WHSK) would have left only ~0.025 WHSK
for staging dislocations, so the split was adjusted (per phase-2 brief):
keep **0.035 tHSK** native reserve (≥ ~0.03 floor), wrap the rest, swap a
fixed 0.02 WHSK slice to USDT, keep ~0.045 WHSK for staging. `fund.js` was
also made resumable (skips the wrap if a prior run already wrapped).

- Wrap 0.065 HSK → WHSK: `0xaa6a9ce4bbe17fb28ba3743c82aad81ec8509748716843ae1d547ea053bd445b`
- Swap 0.02 WHSK → 1.503958619560670904 USDT: `0x7032b956c9b0f7399d7420a2fdf57fd26ed32b2406d95d17903a2319a57a25a3`
- Balances after funding (receipt + balance-delta verified):
  tHSK 0.034783866829309305 | USDT 1.503958619560671 | WHSK 0.045

Pool/token identity re-verified from the pool itself before trading:
token0 = USDT `0x98B6173A8B7DFc52ce8bc88f1184a918A1CCaa4F`, token1 = WHSK
`0xCA8aAceEC5Db1e91B9Ed3a344bA026c4a2B3ebF6`, fee 500 — matches config.

## Step 2 — FIRST LIVE ROUND TRIP (staged dislocation, fully disclosed)

Sizing was measured first with QuoterV2 `sqrtPriceX96After` probes (no gas
spent): the pool is deep, so a 0.04 WHSK sell moves spot ≈ −0.016%. The
agent was configured through the chat interface (runtime config):
size 1 USDT, poll 5s, TWAP window 120s, TP 6% / SL 4%, max-hold 150s,
max position 1.5 USDT, daily loss cap 0.5 USDT. It warmed up its TWAP at
threshold 0.5% (no entries), then the threshold was lowered **live** via
chat (`threshold 0.008`) — the running agent picked it up on the next poll
(visible in its log: `thr=0.5%` → `thr=0.008%`).

- Stage sell 0.04 WHSK → 3.007558216800695038 USDT:
  `0xcaa003489fcae17faa7c32946c8e1e470f7eee6758f92c75825b32e6046d54e7`
  (pool 75.2326 → 75.2206, −0.016%)
- **Agent ENTRY** (autonomous, next poll, dev −0.02% vs TWAP):
  1 USDT → 0.013287235106578157 WHSK @ 75.2602:
  `0x8b35a271f0f5d1a469b7ce59a47473adef8a2dcdc455f21bb1f80a560a0e747c`
- Stage buy-back 3.5 USDT → 0.046499788975420101 WHSK:
  `0xb1e6cd727485bbeaaac34b825e27248f6dc748a10c613bda92818edc7e739ffe`
  (pool 75.2246 → 75.2385, +0.019%)
- **Agent EXIT (signal-flip)** at dev +0.01% vs TWAP:
  0.013287 WHSK → 0.9992 USDT @ 75.1989:
  `0x63c007d43b78194e59e6c0018908f3a316a4ca7e2d2186780f1e9f1fbb9a5010`
- **Realised PnL: −0.0008147953913412165 USDT** — recorded in the ledger
  as entry + exit. Honest note: a 0.016% dislocation is smaller than the
  round-trip fee drag (0.05% pool fee per side), so this scalp could not
  profit; the point proven is the full autonomous loop
  signal → risk gate → execution → exit → accounting, with the loss
  bounded to ~0.001 USDT by the sizing caps.

## Step 3 — LIVE RUN (same agent process, ~11 min, 76 polls, autonomous)

After TWAP re-anchored (dev 0.00%), a second staged dislocation produced
a second full cycle; the rest of the run the pool was flat and the agent
correctly traded nothing.

- Stage sell #2 0.04 WHSK → 3.007636355675979941 USDT:
  `0x2a6d34b6e30e6e43312afd6407e839cf29c73d515aac16534cac0388408c26e6`
  (pool 75.2345 → 75.2225, −0.016%)
- **Agent ENTRY #2**: 1 USDT → 0.013287 WHSK @ 75.2622:
  `0xcb3ace15d898b9599317e5d10c28019108005d2937a08b574bd31791d699da6e`
- **Agent EXIT #2 (max-hold, 150s)**: 0.013287 WHSK → 0.9990 USDT:
  `0x7500d618965bc7b9eddbe34f8594507d4c0363a06abd3c28078d083ed1832c14`
  realised −0.0010 USDT

**Ledger summary (final):** 4 trade records (2 entries + 2 exits),
2 closed positions, 0 open, win/loss 0/2, **net realised
−0.0018145321818496818 USDT** (both losses are pure fee/impact drag on
sub-fee-sized dislocations — see the honesty note above; position sizing
kept each loss ≈0.001 USDT). Exit paths demonstrated: signal-flip and
max-hold. TP/SL did not fire (price never moved ±4–6% — correct behaviour
on a flat testnet pool).

**Final balances (on-chain, after the run):**
tHSK 0.033713257664644364 (≥ 0.03 reserve held; total gas for all
phase-2 transactions ≈ 0.0013 tHSK) | USDT 4.017338659855496 |
WHSK 0.011499788975420101.

## Step 4 — CONVERSATIONAL INTERFACE (src/chat.js + src/runtime-config.js)

Built the chat-style CLI. Operator adjustments persist to
`data/runtime-config.json`; `config.js` applies it at startup and the
agent re-applies it **every poll** (live tuning, proven in step 2).
Pause/resume + kill toggle drive the same `data/KILL` flag the risk layer
checks before signing. Demo run (piped session, 2026-11-29 ~18:16 WIB):

```
agent> help
commands: status | positions | trades | config | size <usdt> | freq <sec> | threshold <pct> | risk <conservative|balanced|aggressive> | tp <pct> | sl <pct> | hold <sec> | mode <twap|reference> | assets | target <pair> | pause | resume | kill <on|off> | exit
agent> status
wallet:         0xB6d5f4Af84d3124d0351D41cefB75d5F3203c039
tHSK (native):  0.034783866829309305  | USDT: 1.503958619560671 | WHSK: 0.045
pool price:     75.2326 USDT per WHSK (tick -43209)
positions:      0 open | realised today 0.0000 USDT | total realised 0.0000 USDT | ledger trades 0
kill switch:    off
agent> positions
no open positions
agent> config
target pair:   USDT/WHSK | signal mode: twap | threshold: 1.5% | TWAP window: 600000ms
trade size:    10 USDT | poll: 15000ms | max position: 25 USDT | max open: 1
TP:            6% | SL: 4% | max hold: 1800000ms | daily loss cap: 5 USDT | slippage guard: 0.8%
overrides file: (none — env/default values)
agent> size 1
trade size set to 1 USDT (persisted; live on the agent's next poll)
agent> freq 5
poll interval set to 5s (trade frequency; persisted, live next poll)
agent> threshold 0.5
signal threshold set to 0.5% (persisted, live next poll)
agent> risk balanced
risk profile 'balanced' applied: TP 6% / SL 4% / max hold 30min / daily loss cap 0.5 USDT / max position 1.5 USDT (persisted, live next poll)
agent> hold 150
max hold set to 150s (persisted, live next poll)
agent> tp 6
take-profit set to 6% (persisted, live next poll)
agent> sl 4
stop-loss set to 4% (persisted, live next poll)
agent> mode twap
signal mode set to 'twap' (persisted, live next poll)
agent> assets
target pair: USDT/WHSK — pool 0xff2b7e501c870980bf5641b4a70d0f9fb0f6f6ab (USDT/WHSK, fee 500), price 75.2326 USDT/WHSK
other testnet pools exist in the HSKSwap subgraph but only USDT/WHSK has verified on-chain liquidity (see RECON).
agent> target USDT/WHSK
target pair set to USDT/WHSK (persisted; note: USDT/WHSK is the only verified-liquid testnet pool)
agent> pause
PAUSED — kill switch flag set (data/KILL); the agent will not sign anything
agent> resume
RESUMED — kill switch flag cleared
agent> kill on
kill switch ON — all trading halted
agent> kill off
kill switch OFF — trading allowed (risk gates still apply)
agent> kill
kill switch is OFF (usage: kill <on|off>)
agent> trades
no trades in ledger yet
agent> exit
bye
```

(One REPL bug was found + fixed during the demo: with piped stdin, EOF
closed readline while async handlers were still queued and `rl.prompt()`
threw `ERR_USE_AFTER_CLOSE`; the loop now guards prompt-on-close and
drains the command queue before exiting.)

## Phase 2 status

- [x] Step 6 (phase-1 numbering): first live round trip — DONE, twice
- [x] Funding, live run, conversational interface
- [x] Git init + first commit + GitHub push-readiness check (step 5, below)

## Step 5 — REPO READINESS

- `git init` in build/; first commit `a31d361` (20 files: src, scripts,
  README, BUILD-LOG, package.json, .env.example, .gitignore,
  data/.gitkeep). Runtime state correctly excluded by .gitignore:
  `data/ledger.json`, `data/runtime-config.json`, `data/KILL`, `.env`,
  plus defense-in-depth secret patterns (`*.keystore`, `keystore*.json`,
  `*password*`). No `.env` exists in the repo; the keystore/password are
  only path-referenced via env vars and live outside the repo.
- GitHub push: **NOT possible yet** — `gh auth status` reports "You are
  not logged into any GitHub hosts" on this VM. The repo is fully
  commit-ready locally; to publish, the user needs to authenticate GitHub
  on this VM once (`gh auth login`, device flow) or provide an empty
  GitHub repo + credentials. No push was attempted.

---

# PHASE 3 — demo video + submission package (2026-11-29)

## Demo recording session (live, scripted by demo/driver.sh)

A third live session was run specifically for the demo video: a real
tmux session (agent left, chat right-top, operator right-bottom)
recorded with asciinema. Before recording, a prep swap stocked WHSK for
staging: buy 3.0 USDT → 0.039935 WHSK,
`0x2536e27616956e486cfdf16f1819328a7b10536b374f6dab91f080dab7118adc`.
Runtime config was reset to threshold 0.5% so the video shows the live
retune to 0.008% through chat.

Two more full autonomous cycles, both exited on signal-flip:

- Entry `0x37a11a5b2bc7af013d28f7166f9f449c954421a4f0dfb011b57a8be1e2d038da`
  → exit `0xa6e1af6ace9172f4ac2c4e186bbc0da151e26c9a65ae8991777f5fc5d0522f09`,
  realised −0.000841 USDT
- Entry `0x670db6557ff1de4efb9ef165ce5e0b72061c9ac242f0fbe5b0e1ba47acef465e`
  → exit `0xde19fdcd4a2dbe8f9eb0e129bf425cb44eabb7161f439bfeec5ec790d1142703`,
  realised −0.000841 USDT
- Kill switch demonstrated on camera (`kill on` → agent prints
  KILL SWITCH ACTIVE → `kill off` → clean stop).

**All-time ledger totals: 4 closed trades, 8 trade records, 0 open,
net realised −0.00349666695719808 USDT (0W / 4L)** — all fee drag on
sub-fee dislocations, as disclosed. Final balances: tHSK 0.03233 |
USDT 1.01946 | WHSK 0.05130.

## Demo video (final)

- **File:** `~/workspace/hsk-sprint/demo/ogut-trader-demo.mp4`
- **Duration:** 192.9 s (3:13) · **Size:** 11,209,724 bytes ·
  **Format:** H.264, 1920×1080, 30 fps, no audio (captions only, by design)
- Pipeline: asciinema cast (200×50 tmux, `demo/session.cast`) → trimmed
  cast → agg GIF (1.5× speed, Monokai, DejaVu Sans Mono) → ffmpeg
  (scale/pad to 1080p, ASS captions burned in, 4 s title card prepended).
- Captions: `demo/captions.ass`; verbatim script + shot list:
  `submission/DEMO-SCRIPT.md`. Verified by frame extraction (title,
  ENTRY beat, kill-switch beat all render correctly).

## Submission package

- `submission/BUIDL.md` — project name **Ogut Trader**, tagline, full
  description, ≤280-char short version, track + team.
- `submission/DEMO-SCRIPT.md` — caption script + Demo Day live notes.
- `submission/CHECKLIST.md` — form fields: everything ready except the
  Git link (blocked on GitHub auth on this VM) and DoraHacks
  registration (in progress separately).
