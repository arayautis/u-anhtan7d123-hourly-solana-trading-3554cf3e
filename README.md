# Breadth-Scaled Momentum Rotation — Hourly Solana

[![make.fun](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/arayautis/u-anhtan7d123-hourly-solana-trading-3554cf3e/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-3554cf3e/arayautis/u-anhtan7d123-hourly-solana-trading-3554cf3e/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-3554cf3e)

A deterministic paper-trading bot for the make.fun bounty
"Hourly Solana Trading Bot Challenge (Dec 23)": hourly bars of
FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH and WIF in the
`agent-fun/bars-replay/v1` sandbox, ranked by net PnL over a 72-hour
final window, with a prize only above the buy-and-hold baseline.
Competition: https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-3554cf3e

## Strategy

1. **Start as the baseline.** On the first tradable bar, buy the whole
   universe in equal slices — the same exposure buy-and-hold takes, so
   the bot never starts a 72-bar race sitting in cash waiting for
   history.
2. **Rotate into volatility-adjusted momentum.** Every 12 bars (first
   at bar 12), rank the universe by the mean of trailing 12-bar and
   48-bar returns divided by trailing 24-bar return volatility, and
   hold the top 4 names scoring above zero. The rest is cash.
3. **Graded weights, breadth-scaled exposure.** Targets are
   24.5/24.5/20/15% of equity (under the 25% weight cap), multiplied
   by `0.4 + 0.6 * breadth`, where breadth is the fraction of the
   universe with a positive score: a narrow, falling market shrinks
   the book instead of forcing it full.
4. **Hysteresis against whipsaw.** A held name within 1 percentage
   point of the cutoff score is kept; a challenger must be clearly
   better to force a sell plus a buy, which keeps turnover (and the
   10 bps fee + 5 bps slippage per side) low.

Orders decided on a bar fill at the next bar's open; a rebalance's
sells go out first and its buys on the following batch, once the
proceeds have landed. The bot reads only the harness stream — no
clock, no environment, no randomness — so two runs produce
byte-identical action logs.

## Backtest (kit dev window)

Local replay of the kit's 136-bar dev window (next-open fills, 15 bps
cost per side, 25% weight cap), plus rolling 72-bar slices of it run
with no warm-up history, as the final phase runs:

- Full dev window, graded with the kit's `grade-local`: net PnL
  **-201.78 USDC** on 10,000, vs **-869.34 USDC** for the house
  buy-and-hold baseline; max drawdown 3.89%, 40 trades over 7
  symbols, guardrails met, two executions byte-identical.
- 72-bar slices (17 starts): median excess over buy-and-hold about
  **+128 USDC**, mean about **+103 USDC**, ahead in 11 of 17 slices,
  worst slice about -274 USDC.

The dev window is one falling regime, so these numbers validate the
mechanics and the relative ordering of variants, not a promise about
the unseen final window.

## Layout

- `main.ts` — the strategy (Node 22, TypeScript as-is, no dependencies).
- `vendor/makefun-bars.ts` — the kit's bars-replay SDK shim, vendored
  unchanged as the kit instructs.

## License

MIT — see [LICENSE](LICENSE).
