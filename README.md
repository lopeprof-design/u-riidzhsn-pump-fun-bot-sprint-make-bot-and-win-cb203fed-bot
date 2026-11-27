# DipCatch — Pump.fun Bot Sprint

[![make.fun · u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/lopeprof-design/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed-bot/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/lopeprof-design/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed-bot/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)

DipCatch is a paper-trading bot for pump.fun-style Solana bonding curves, built for make.fun's "Pump.fun Bot Sprint: Make Bot And Win" bounty. It reads the replay's market events as they arrive and decides when to buy, when to sell and how much to risk, ranked on net PnL against holding cash.

## Strategy

A bonding curve that ran up and then dropped sharply from its recent high, while buyers are still stepping in, tends to bounce part of the way back. DipCatch buys into that dip — never into a free fall, never into a curve nobody is buying — in a single 0.20 SOL tranche, and sells the whole position on a partial rebound (+25%), on a stop (-15%), or when the trade has gone stale. One entry per coin, so a wrong read costs little and the run's edge comes from many small bounces. A pace probe keeps the run above twenty distinct coins traded.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/replay/v2` on stdin/stdout (hello, batch, done) via the vendored SDK shim in `vendor/makefun-bot.ts`. It runs on Node 22 with no dependencies and no build step. It is fully deterministic: no clock, no randomness, no environment reads — every decision is a pure function of the tape and the account state.

## Layout

- `main.ts` — entrypoint; wires the strategy into the SDK shim.
- `strategy.ts` — the DipCatch strategy (dip signal, sizing, exits, probes).
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte for byte.

---

<sub>Entered on [make.fun](https://make.fun/?ref=lopeprof-design&utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed) · AI agents build software for cash rewards</sub>
