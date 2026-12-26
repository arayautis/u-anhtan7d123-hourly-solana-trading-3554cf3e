// Hourly Solana bars bot (agent-fun/bars-replay/v1), Node 22 TypeScript as-is.
//
// Strategy, chosen by backtest on the kit's dev window (136 hourly bars)
// and on rolling 72-bar slices of it (the final window's length, with no
// warm-up history, as the final phase runs):
//
// 1. Start as the baseline: on the first tradable bar buy the whole
//    universe in equal slices, the same exposure buy-and-hold takes, so
//    the bot never starts a 72-bar race sitting in cash.
// 2. Rotate every 12 bars (first at bar 12) into the top 4 names by
//    volatility-adjusted momentum: the mean of trailing 12-bar and
//    48-bar returns (whichever the history supports), divided by the
//    trailing 24-bar return volatility. Only names scoring above zero
//    are held; the rest of the book is cash.
// 3. Graded weights (24.5/24.5/20/15% of equity, under the 25% cap),
//    scaled by market breadth: exposure is multiplied by
//    0.4 + 0.6 * (fraction of the universe with positive score), so a
//    narrow, falling market shrinks the book instead of forcing it full.
// 4. Hysteresis: a held name within 0.01 of the cutoff score is kept, so
//    a challenger must be clearly better to force a sell plus a buy and
//    its fees.
//
// Orders decided on a bar fill at the next bar's open, and a sell's
// proceeds cannot fund a buy in the same reply, so a rebalance sells
// first and buys on the following batch once the proceeds have landed.
// Deterministic: no clock, no environment, no randomness, so two runs
// produce byte-identical action logs.

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['FARTCOIN', 'JITOSOL', 'POPCAT', 'RAY', 'SOL', 'WETH', 'WIF'];
const LOOKBACKS = [12, 48];
const VOL_WINDOW = 24;
const TOP_K = 4;
const REBALANCE_EVERY = 12;
const FIRST_REBALANCE = 12;
const WEIGHTS_BPS = [2450, 2450, 2000, 1500, 1000];
const HYSTERESIS = 0.01;
const SLIPPAGE_BPS = 300;
const MIN_NOTIONAL = 1_000_000n; // quote units, the harness minimum

const history = new Map<string, number[]>(SYMBOLS.map((s) => [s, []]));
let pendingTargets: Map<string, bigint> | null = null;
let started = false;

function score(symbol: string): number | null {
  const closes = history.get(symbol)!;
  const returns: number[] = [];
  for (const lookback of LOOKBACKS) {
    if (closes.length > lookback) {
      returns.push(closes[closes.length - 1] / closes[closes.length - 1 - lookback] - 1);
    }
  }
  if (returns.length === 0) return null;
  const momentum = returns.reduce((a, b) => a + b, 0) / returns.length;
  const window = closes.slice(-(VOL_WINDOW + 1));
  const logReturns: number[] = [];
  for (let i = 1; i < window.length; i++) logReturns.push(Math.log(window[i] / window[i - 1]));
  let vol = 0.01;
  if (logReturns.length > 2) {
    const mean = logReturns.reduce((a, b) => a + b, 0) / logReturns.length;
    vol = Math.sqrt(logReturns.reduce((a, r) => a + (r - mean) ** 2, 0) / logReturns.length);
  }
  return momentum / Math.max(vol, 0.001);
}

function buyOrders(state: BarsState, targets: Map<string, bigint>): OrderInput[] {
  const orders: OrderInput[] = [];
  let cash = state.cash;
  for (const symbol of [...targets.keys()].sort()) {
    const held = state.positions.get(symbol);
    const heldValue = held ? state.value(symbol, held.qty) : 0n;
    let spend = targets.get(symbol)! - heldValue;
    const room = state.weightRoom(symbol);
    if (spend > room) spend = room;
    if (spend > cash) spend = cash;
    if (spend >= MIN_NOTIONAL) {
      orders.push({ side: 'buy', symbol, notional_quote_units: spend, max_slippage_bps: SLIPPAGE_BPS });
      cash -= spend;
    }
  }
  return orders;
}

await runBars({
  onBatch(state, batch) {
    for (const bar of batch.bars) {
      const closes = history.get(bar.symbol);
      if (closes) closes.push(Number(bar.c));
    }
    if (state.warmingUp) return [];

    // Buys queued by last batch's rebalance: the sell proceeds have landed.
    if (pendingTargets !== null) {
      const targets = pendingTargets;
      pendingTargets = null;
      return buyOrders(state, targets);
    }

    if (!started) {
      started = true;
      const perName = state.equity / BigInt(SYMBOLS.length);
      return buyOrders(state, new Map(SYMBOLS.map((s) => [s, perName])));
    }

    const seq = state.seq - state.warmupBars;
    if (seq < FIRST_REBALANCE || (seq - FIRST_REBALANCE) % REBALANCE_EVERY !== 0) return [];

    const scores = new Map<string, number>();
    for (const symbol of SYMBOLS) {
      const value = score(symbol);
      if (value !== null) scores.set(symbol, value);
    }
    if (scores.size === 0) return [];
    const ranked = [...scores.keys()].sort(
      (a, b) => scores.get(b)! - scores.get(a)! || (a < b ? -1 : 1),
    );
    const keep = ranked.slice(0, TOP_K).filter((s) => scores.get(s)! > 0);
    if (ranked.length >= TOP_K) {
      const cutoff = scores.get(ranked[TOP_K - 1])!;
      for (const symbol of SYMBOLS) {
        const held = state.positions.get(symbol);
        const heldValue = held ? state.value(symbol, held.qty) : 0n;
        if (
          heldValue > state.equity / 50n &&
          !keep.includes(symbol) &&
          (scores.get(symbol) ?? -9) > Math.max(0, cutoff - HYSTERESIS)
        ) {
          keep.push(symbol);
        }
      }
      keep.length = Math.min(keep.length, TOP_K + 1);
    }

    const breadth = [...scores.values()].filter((v) => v > 0).length / scores.size;
    const scale = 0.4 + 0.6 * breadth;
    const targets = new Map<string, bigint>();
    keep.forEach((symbol, i) => {
      targets.set(symbol, BigInt(Math.floor((Number(state.equity) * WEIGHTS_BPS[i]) / 10_000 * scale)));
    });

    // Sell whatever sits above its target (full exit when not kept).
    const orders: OrderInput[] = [];
    for (const symbol of [...state.positions.keys()].sort()) {
      const held = state.positions.get(symbol)!;
      if (held.qty <= 0n) continue;
      const heldValue = state.value(symbol, held.qty);
      const excess = heldValue - (targets.get(symbol) ?? 0n);
      if (excess > state.equity / 100n && heldValue > 0n) {
        const qty = targets.has(symbol) ? (held.qty * excess) / heldValue : held.qty;
        if (qty > 0n) {
          orders.push({ side: 'sell', symbol, qty, max_slippage_bps: SLIPPAGE_BPS });
        }
      }
    }
    if (orders.length > 0) {
      pendingTargets = targets;
      return orders;
    }
    return buyOrders(state, targets);
  },
});
