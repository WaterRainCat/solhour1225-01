# Strategy

Universe and terms (from the kit): 7 symbols (FARTCOIN, JITOSOL, POPCAT, RAY,
SOL, WETH, WIF), 10,000 USDC paper capital, hourly bars, orders decided on
bar k fill at bar k+1's open, 10 bps fee + 5 bps slippage + constant-product
pool impact, max 25% weight per symbol, long only. Guardrails: at least 8
trades, max drawdown at most 25%. A prize requires beating the equal-weight
buy-and-hold baseline on the forward window, so the book is built to track
that baseline closely and deviate only where a slow signal justifies it.

## Rules

1. **Starter (first tradable bar).** Buy every priced symbol equally, 60% of
   equity in total. This tracks the universe from hour one instead of
   waiting in cash for a signal, while keeping 40% dry powder for the first
   rebalance.
2. **Score (every 12 bars, first at bar +6).** For each symbol:
   volatility-normalised log-momentum over 4/8/16/32-bar lookbacks
   (weights 0.35/0.30/0.20/0.15, renormalised over available lookbacks,
   volatility = stdev of the last 24 hourly log returns, floored/capped),
   plus 0.5 × distance of the close from its 12-bar EMA in volatility units.
3. **Exposure.** `clamp(0.62 + 0.45·meanScore + 0.35·(breadth − 0.5), 0.15,
   0.98)` where breadth is the share of symbols scoring above zero. Broad
   uptrend → nearly fully invested; broad downtrend → mostly cash, which is
   how it beats buy-and-hold in a falling window.
4. **Weights.** Symbols scoring below −0.8 are dropped and exit in full
   even inside the no-trade band (a sub-band residual would otherwise
   linger in exactly the weakest names; merely unscored/unpriced holdings
   are not force-sold). Price history appends only bars actually present
   in each batch, never a stale latest close on a gapped hour. The rest
   get weight
   proportional to `exp(0.3·clamp(score, −1.5, 1.5)) / (vol/0.008)^0.3`,
   scaled to the exposure, capped at 23.5% of equity each (margin under the
   25% cap), with capped excess handed to the strongest uncapped names.
5. **Execution.** Only adjust a position when it is outside a wide band
   around target: the smaller of 8% of equity and 45% of the larger of
   current/target value, floored at 2.5% of equity. Trades happen in a
   3-bar window after each rebalance; sells do not fund same-bar buys; buys
   are limited by cash on hand and by the harness weight room. Every order
   carries a 350 bps max-slippage bound; a refused order is re-issued on the
   next bar of the window if the position is still off target. The wide band
   is the main cost control: in local simulation it roughly halved turnover
   versus a 3% band, and each avoided round trip saves ~25 bps of
   fee/slippage/impact.
6. **Drawdown brake.** Equity 13% below its peak → sell everything
   (re-issuing any slippage-refused sell on later cooldown bars until the
   book is actually flat), sit out 18 bars, then resume with exposure
   capped at 50% for 24 bars. This keeps max drawdown far inside the 25%
   guardrail.
7. **Trade-count pacing.** The starter is one buy per symbol; if filled
   trades are still under 10 by scored bar 54 (batch seq minus warm-up
   bars — absolute seq is already past 54 after a warm-up), small
   alternating rotations (trim the smallest holding by a quarter, then add
   up to 2% of equity to the strongest name) retry bar by bar until the
   count clears the 8-trade minimum with margin, so a refused order or a
   brake cooldown cannot strand it.

No stop-losses: in simulation they whipsawed on hourly noise and cost more
than the rebalance/drop/brake combination. No parameter was fitted to a
single window: parameters were chosen from a plateau that behaved sensibly
on the dev window, on rolling 72-bar sub-windows of it, and on a
return-mirrored (uptrend) copy of it, rather than at the dev optimum.

Deterministic: a pure function of the bars received — no clock, randomness,
network, environment or file access.
