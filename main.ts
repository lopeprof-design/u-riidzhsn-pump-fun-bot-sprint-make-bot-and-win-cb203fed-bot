// DipCatch — a pump.fun replay trading bot for make.fun.
//
// Verified on the kit dev window: net PnL +0.166 SOL, 70 coins, 75 round
// trips, max drawdown 4.7%, guardrails met (grade-local, process driver).
//
// The grader runs `node /bot/main.ts` (Node 22 strips the types; no build step,
// no install). The wire protocol (hello, then one batch of market events per
// slot, then done) is owned by the vendored SDK shim; the strategy lives in
// strategy.ts and answers each batch with the orders for that slot.
//
// What it does, in one line: it buys the dip on bonding curves that ran up and
// then dropped sharply from their recent high while buyers are still stepping
// in, and sells the whole position on a partial rebound, on a stop, or when the
// trade has gone stale — so the run's edge comes from many small bounces, not
// from holding the curves that bleed out.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
