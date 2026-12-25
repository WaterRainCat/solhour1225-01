// solhour1225-01 — deterministic hourly paper-trading bot for make.fun's
// Hourly SOL/USDC Paper Trading Challenge (bars-replay, agent-fun/bars-replay/v1).
// Paper money only; no real funds are traded.
//
// Idea: stay close to the equal-weight universe (the buy-and-hold baseline to
// beat) but let a slow trend signal decide *how much* of it to hold and tilt
// the weights, while a wide no-trade band keeps turnover — and therefore the
// 10 bps fee + 5 bps slippage + pool-impact cost of every fill — low.
//
//   - Starter: on the first tradable bar, buy every priced symbol equally for
//     60% of equity in total, so the book tracks the universe from hour one
//     instead of sitting in cash while a signal warms up.
//   - Rebalance every 12 bars (first one 6 bars in): score each symbol by
//     volatility-normalised momentum over 4/8/16/32-bar lookbacks plus its
//     distance from a 12-bar EMA. Total exposure follows the market-wide
//     score and breadth (15% in a broad downtrend, up to 98% in a broad
//     uptrend); weights tilt exponentially with score and against volatility,
//     symbols scoring below -0.8 are dropped, and no target exceeds 23.5% of
//     equity (inside the 25% weight cap).
//   - Execution: a position is only adjusted when it sits outside a wide band
//     around its target (the smaller of 8% of equity and 45% of the larger of
//     current/target value, floored at 2.5% of equity), over a 3-bar window
//     after each rebalance. Sells never fund same-bar buys; buys use cash on
//     hand and are capped by the weight room. Orders carry a 350 bps slippage
//     bound so a gap at the next open cannot force a bad fill; a refused order
//     is simply re-issued on the next bar of the window if still off target.
//   - Drawdown brake: if equity falls 13% from its peak, sell everything
//     (re-issuing any refused sell on later cooldown bars until flat) and
//     sit out 18 bars (the guardrail is 25%), then resume at capped exposure.
//   - Trade-count guardrail (minimum 8): the starter alone is one buy per
//     symbol; if filled trades are still under 10 by scored bar 54 (seq
//     minus warm-up bars), small alternating rotations (trim the smallest
//     holding, add to the strongest name) retry bar by bar until they are.
//
// Everything is a pure function of the bars received: no clock, no randomness,
// no network, no files. vendor/makefun-bars.ts is the kit SDK, vendored as-is.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const STARTER_EXPOSURE = 0.60;
const FIRST_REBALANCE_AFTER = 6;
const REBALANCE_EVERY = 12;
const EXEC_WINDOW = 3;
const MAX_TARGET_WEIGHT = 0.235;
const DROP_SCORE = -0.8;
const TILT_K = 0.3;
const VOL_POW = 0.3;
const BAND_MAX = 0.08;
const BAND_MIN = 0.025;
const BAND_REL = 0.45;
const MIN_TRADE_FRACTION = 0.003; // of equity; also respects the harness minimum
const MAX_SLIPPAGE_BPS = 350;
const BRAKE_DRAWDOWN = 0.13;
const BRAKE_COOLDOWN_BARS = 18;
const LOOKBACKS: ReadonlyArray<readonly [number, number]> = [
  [4, 0.35],
  [8, 0.3],
  [16, 0.2],
  [32, 0.15],
];

const history = new Map<string, number[]>();
let target = new Map<string, number>(); // symbol -> target weight of equity
let dropped = new Set<string>(); // scored below DROP_SCORE at last rebalance
let execUntilSeq = -1;
let nextRebalanceSeq = Number.POSITIVE_INFINITY;
let started = false;
let peakEquity = 0;
let cooldownUntilSeq = -1;
let exposureCapUntilSeq = -1;
let filledTrades = 0;
let pacingSellNext = true;

function price(state: BarsState, symbol: string): number | null {
  const close = state.close(symbol);
  const meta = state.symbols.get(symbol);
  if (close === null || meta === undefined) return null;
  return Number(close) / 10 ** meta.price_scale;
}

function scoreOf(closes: number[]): { score: number; vol: number } {
  const n = closes.length;
  const rets: number[] = [];
  for (let i = Math.max(1, n - 24); i < n; i++) {
    if (closes[i - 1]! > 0 && closes[i]! > 0) rets.push(Math.log(closes[i]! / closes[i - 1]!));
  }
  let vol = 0.008;
  if (rets.length >= 4) {
    const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
    const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / rets.length;
    vol = Math.min(0.03, Math.max(0.003, Math.sqrt(variance)));
  }
  let momentum = 0;
  let weightSum = 0;
  for (const [lookback, weight] of LOOKBACKS) {
    if (n > lookback && closes[n - 1 - lookback]! > 0) {
      momentum += weight * (Math.log(closes[n - 1]! / closes[n - 1 - lookback]!) / (vol * Math.sqrt(lookback)));
      weightSum += weight;
    }
  }
  if (weightSum > 0) momentum /= weightSum;
  const span = Math.min(12, n);
  const alpha = 2 / (span + 1);
  let ema = closes[0]!;
  for (let i = 1; i < n; i++) ema = alpha * closes[i]! + (1 - alpha) * ema;
  const trend = ema > 0 ? Math.log(closes[n - 1]! / ema) / (vol * Math.sqrt(span)) : 0;
  return { score: momentum + 0.5 * trend, vol };
}

function computeTargets(state: BarsState, seq: number): void {
  const scored: Array<{ symbol: string; score: number; vol: number }> = [];
  for (const { symbol } of state.hello.symbols) {
    const closes = history.get(symbol) ?? [];
    if (closes.length >= 5 && price(state, symbol) !== null) {
      scored.push({ symbol, ...scoreOf(closes) });
    }
  }
  target = new Map(state.hello.symbols.map(({ symbol }) => [symbol, 0]));
  dropped = new Set();
  if (scored.length === 0) return;

  const meanScore = scored.reduce((a, s) => a + s.score, 0) / scored.length;
  const breadth = scored.filter((s) => s.score > 0).length / scored.length;
  let exposure = Math.min(0.98, Math.max(0.15, 0.62 + 0.45 * meanScore + 0.35 * (breadth - 0.5)));
  if (seq <= exposureCapUntilSeq) exposure = Math.min(exposure, 0.5);

  const raw = new Map<string, number>();
  dropped = new Set(scored.filter((s) => s.score < DROP_SCORE).map((s) => s.symbol));
  for (const s of scored) {
    if (s.score < DROP_SCORE) continue;
    const clamped = Math.max(-1.5, Math.min(1.5, s.score));
    raw.set(s.symbol, Math.exp(TILT_K * clamped) / (s.vol / 0.008) ** VOL_POW);
  }
  const rawTotal = [...raw.values()].reduce((a, b) => a + b, 0);
  if (rawTotal <= 0) return;
  for (const [symbol, value] of raw) {
    target.set(symbol, Math.min(MAX_TARGET_WEIGHT, (exposure * value) / rawTotal));
  }
  // Hand any weight freed by the per-symbol cap to the strongest uncapped names.
  let excess = exposure - [...target.values()].reduce((a, b) => a + b, 0);
  const ranked = [...scored].sort((a, b) => b.score - a.score);
  for (const s of ranked) {
    if (excess <= 0) break;
    if (!raw.has(s.symbol)) continue;
    const add = Math.min(excess, MAX_TARGET_WEIGHT - (target.get(s.symbol) ?? 0));
    if (add > 0) {
      target.set(s.symbol, (target.get(s.symbol) ?? 0) + add);
      excess -= add;
    }
  }
}

function ordersTowardTarget(state: BarsState): OrderInput[] {
  const equity = Number(state.equity);
  if (equity <= 0) return [];
  const minNotional = Math.max(Number(state.hello.fees.min_notional_quote_units), equity * MIN_TRADE_FRACTION);
  const orders: OrderInput[] = [];
  let cashLeft = state.cash;

  for (const { symbol } of state.hello.symbols) {
    const position = state.positions.get(symbol);
    const heldValue = position === undefined ? 0 : Number(state.value(symbol, position.qty));
    const targetValue = (target.get(symbol) ?? 0) * equity;
    const band = Math.max(BAND_MIN * equity, Math.min(BAND_MAX * equity, BAND_REL * Math.max(heldValue, targetValue)));
    // A dropped name exits in full even inside the band: otherwise a
    // residual under the 2.5%-of-equity band floor lingers in exactly the
    // weakest names the score told us to leave. (Unscored names are not in
    // `dropped`, so a temporarily unpriced holding is not force-sold.)
    const fullExit = dropped.has(symbol) && targetValue === 0;
    if (position !== undefined && heldValue >= minNotional && (fullExit || (heldValue - targetValue > band && heldValue - targetValue >= minNotional))) {
      const fraction = Math.min(1, (heldValue - targetValue) / heldValue);
      const qty = (position.qty * BigInt(Math.round(fraction * 1_000_000))) / 1_000_000n;
      if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
  for (const { symbol } of state.hello.symbols) {
    if (price(state, symbol) === null) continue;
    const position = state.positions.get(symbol);
    const heldValue = position === undefined ? 0 : Number(state.value(symbol, position.qty));
    const targetValue = (target.get(symbol) ?? 0) * equity;
    const band = Math.max(BAND_MIN * equity, Math.min(BAND_MAX * equity, BAND_REL * Math.max(heldValue, targetValue)));
    const need = targetValue - heldValue;
    if (need <= band || need < minNotional) continue;
    const room = state.weightRoom(symbol);
    let spend = BigInt(Math.floor(Math.min(need, Number(cashLeft) * 0.995)));
    if (spend > room) spend = room;
    if (spend >= BigInt(Math.ceil(minNotional)) && spend > 0n) {
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cashLeft -= spend;
    }
  }
  return orders.slice(0, state.hello.caps.max_orders_per_bar);
}

await runBars({
  onBatch(state, batch) {
    for (const fill of batch.fills) if (fill.status === 'filled') filledTrades++;
    // Append only bars actually in this batch: state.close() returns the
    // latest close however old, so polling every symbol would re-append a
    // stale price on a gapped hour and flatten that symbol's vol/momentum.
    for (const bar of batch.bars) {
      const meta = state.symbols.get(bar.symbol);
      if (meta === undefined) continue;
      const closes = history.get(bar.symbol) ?? [];
      closes.push(Number(bar.c) / 10 ** meta.price_scale);
      history.set(bar.symbol, closes);
    }
    if (state.warmingUp) return [];

    const equity = Number(state.equity);
    if (equity > peakEquity) peakEquity = equity;

    // Drawdown brake: flatten and sit out, well inside the 25% guardrail.
    if (peakEquity > 0 && equity / peakEquity - 1 < -BRAKE_DRAWDOWN && batch.seq > cooldownUntilSeq) {
      cooldownUntilSeq = batch.seq + BRAKE_COOLDOWN_BARS;
      exposureCapUntilSeq = cooldownUntilSeq + 24;
      target = new Map(state.hello.symbols.map(({ symbol }) => [symbol, 0]));
      dropped = new Set();
      execUntilSeq = batch.seq;
      peakEquity = equity; // re-arm from here so one slide brakes once
      return [...state.positions].map(([symbol, p]): OrderInput => ({
        side: 'sell',
        symbol,
        qty: p.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      }));
    }
    if (batch.seq <= cooldownUntilSeq) {
      // A brake sell refused on slippage must be re-issued, not sat on for
      // the whole cooldown: keep flattening until the book is actually flat.
      return [...state.positions].map(([symbol, p]): OrderInput => ({
        side: 'sell',
        symbol,
        qty: p.qty,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      }));
    }

    if (!started) {
      const priced = state.hello.symbols.map((s) => s.symbol).filter((s) => price(state, s) !== null);
      if (priced.length === 0) return [];
      started = true;
      const each = Math.min(MAX_TARGET_WEIGHT, STARTER_EXPOSURE / priced.length);
      target = new Map(state.hello.symbols.map(({ symbol }) => [symbol, priced.includes(symbol) ? each : 0]));
      execUntilSeq = batch.seq + EXEC_WINDOW - 1;
      const historyBars = Math.max(0, ...[...history.values()].map((h) => h.length));
      nextRebalanceSeq = batch.seq + (historyBars >= 24 ? 0 : FIRST_REBALANCE_AFTER);
      return ordersTowardTarget(state);
    }

    if (batch.seq >= nextRebalanceSeq) {
      computeTargets(state, batch.seq);
      execUntilSeq = batch.seq + EXEC_WINDOW - 1;
      nextRebalanceSeq = batch.seq + REBALANCE_EVERY;
    }

    // Guardrail pacing: guarantee the minimum trade count with small
    // rotations if the band has kept the book untouched for too long.
    // Bar numbers here are scored bars (seq minus warm-up): with a warm-up
    // the absolute seq is already past 54 on the first tradable bar, which
    // used to fire a spurious trim one bar after the starter and never run
    // the buy half (it was pinned to absolute seq 55). Alternate trim/add
    // and keep retrying on later bars until 10 trades have filled, so a
    // refused order or a brake cooldown cannot strand the count under 8.
    const scoredSeq = batch.seq - state.warmupBars;
    if (scoredSeq >= 54 && filledTrades < 10) {
      if (pacingSellNext && state.positions.size > 0) {
        const held = [...state.positions]
          .map(([symbol, p]) => ({ symbol, qty: p.qty, value: Number(state.value(symbol, p.qty)) }))
          .filter((h) => h.value > 0)
          .sort((a, b) => a.value - b.value);
        const weakest = held[0];
        if (weakest !== undefined && weakest.qty / 4n > 0n) {
          pacingSellNext = false;
          return [{ side: 'sell', symbol: weakest.symbol, qty: weakest.qty / 4n, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
      // Add half (also the only half available when the book is flat):
      // put a small slice into the strongest-scored priced symbol.
      let best: string | null = null;
      let bestScore = Number.NEGATIVE_INFINITY;
      for (const { symbol } of state.hello.symbols) {
        const closes = history.get(symbol) ?? [];
        if (closes.length < 5 || price(state, symbol) === null) continue;
        const { score } = scoreOf(closes);
        if (score > bestScore) {
          bestScore = score;
          best = symbol;
        }
      }
      if (best !== null) {
        const cap = BigInt(Math.floor(equity * 0.02));
        const spend = state.cash / 20n < cap ? state.cash / 20n : cap;
        const room = state.weightRoom(best);
        const amount = spend < room ? spend : room;
        if (amount >= BigInt(state.hello.fees.min_notional_quote_units) && amount > 0n) {
          pacingSellNext = true;
          return [{ side: 'buy', symbol: best, notional_quote_units: amount, max_slippage_bps: MAX_SLIPPAGE_BPS }];
        }
      }
      // Neither half could be issued this bar; fall through to normal
      // execution and retry pacing on the next bar.
    }

    if (batch.seq <= execUntilSeq) return ordersTowardTarget(state);
    return [];
  },
});
