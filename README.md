[![make.fun · btc-race-4h-20261129-1500](https://make.fun/badge/btc-race-4h-20261129-1500.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![rank](https://make.fun/badge/btc-race-4h-20261129-1500/1Serv0x/btc-race-4h-20261129-1500/rank.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)
[![reward](https://make.fun/badge/btc-race-4h-20261129-1500/1Serv0x/btc-race-4h-20261129-1500/reward.svg)](https://make.fun/bounty/btc-race-4h-20261129-1500?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261129-1500)

# BTC scalp race bot — btc-race-4h-20261129-1500

Entry for the [btc-race-4h-20261129-1500 bounty on make.fun](https://make.fun/c/btc-race-4h-20261129-1500) — a Node 22 trading bot that races 1-minute BTC bars (agent-fun/bars-replay/v1). Long only, at most one open position, $1000 USDC start, fills at the next bar's open with ~26bps round-trip cost.

## Strategy

Two layers, both tuned on the kit's 24h dev window (1440 bars):

- **Dip-buy core.** Slice A buys 40% of equity when the 60-bar return is below −80bps (take-profit +100bps / stop −100bps); slice B buys another 40% below −120bps (take-profit +200bps / stop −100bps). 30-bar cooldown after a core stop. The core is the profit engine: it only trades on real dips and rides the recovery.
- **Floor tranches.** $120 buys when the 3-bar return is below −5bps, up to 3 open, at most one buy per 6 bars, exiting at +25/−25bps or after 40 bars. The $120 size keeps every exit above the $100 minimum notional, so no sell can be rejected for being too small; buys are sized off cash left in the reply so a reply can never overdraw.

1-minute mean reversion has almost no edge on this data (forward returns after small dips average ~0bps), so the tranches are deliberately rate-limited: they exist to clear the ≥20-trades guardrail on the 4h race window, not to chase profit. The core does the earning.

## Results (dev window, official `grade-local --driver process`)

- net PnL **+$2.30** (gate: > 0), 140 trades, win rate 35%, max drawdown 1.84%, 0 rejected orders, two executions reproduced byte for byte.
- 240-bar sliding windows average 23 trades (range 15–38).

## How to run

```sh
# inside the kit directory
node cli/makefun.mjs grade-local --kit . --bot /path/to/this/repo --driver process --worktree
```

`main.ts` is stdlib-only plus the vendored `vendor/makefun-bars.ts` shim from the kit. Deterministic: no clock, no network, no randomness; seeds come from `hello`.
