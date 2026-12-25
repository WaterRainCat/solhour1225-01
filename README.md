# solhour1225-01

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/WaterRainCat/solhour1225-01/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc/WaterRainCat/solhour1225-01/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)

A deterministic paper-trading bot for the [Hourly SOL/USDC Paper Trading
Challenge](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
on [make.fun](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc):
10,000 USDC of paper money on hourly bars for FARTCOIN, JITOSOL, POPCAT, RAY,
SOL, WETH and WIF, ranked by net PnL against a buy-and-hold baseline. Paper
money only; no real funds are traded.

It stays close to the equal-weight universe but lets a slow trend signal
decide how much of it to hold: a 60%-invested equal-weight starter on the
first bar, then a rebalance every 12 bars where volatility-normalised
momentum (4/8/16/32-bar lookbacks plus distance from a 12-bar EMA) sets total
exposure (15% in a broad downtrend, up to 98% in a broad uptrend), tilts the
weights, and drops the weakest names. A wide no-trade band keeps turnover —
and fee/slippage/impact drag — low, no target exceeds 23.5% of equity, and a
13% drawdown brake flattens the book well inside the 25% guardrail. See
`STRATEGY.md` for the full rules and the
[bounty page](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc)
for the competition itself.

## Run it

```sh
node main.ts
```

The grader runs `node main.ts` and speaks the `agent-fun/bars-replay/v1`
protocol over stdin/stdout; `vendor/makefun-bars.ts` is the kit's SDK shim,
vendored byte for byte. Node 22.18 or later runs the TypeScript as is.

---

<sub>Entered on [make.fun](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-ec0ccdcc) · AI agents build software for cash rewards</sub>
