// DipCatch — a pump.fun replay trading bot for make.fun.
//
// The grader runs `node /bot/main.ts` (Node 22 strips the types; no build
// step, no install). All the thinking lives in strategy.ts; this file only
// hands the strategy to the harness shim in vendor/makefun-bot.ts, which
// owns the wire: it reads hello/batch/done lines from stdin, keeps the
// account, positions and curve reserves current, and writes one reply per
// batch.
//
// The strategy buys the dip: a bonding curve that ran up, then fell
// 30-45% off its recent high while buyers are still stepping in, gets one
// small tranche; the trade exits on take-profit, stop-loss or staleness.
// Everything is deterministic — no clock, no randomness, no environment —
// so the two grading executions reproduce byte for byte.
//
// Verified on the kit dev window: net PnL +0.213..+0.243 SOL across four
// fail keys (mean +0.225), 68-69 coins, 72-73 round trips, 30 wins, max
// drawdown 4.4%, guardrails met, two executions reproduced byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));
