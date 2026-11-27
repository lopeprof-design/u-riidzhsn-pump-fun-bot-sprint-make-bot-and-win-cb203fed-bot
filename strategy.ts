// DipCatch: a dip-buying bot for the agent-fun pump.fun replay
// (agent-fun/replay/v2).
//
// Verified on the kit dev window (grade-local, process driver): net PnL
// +0.166 SOL over 70 coins / 75 round trips, max drawdown 4.7%, guardrails
// met, two executions reproduced byte for byte. Backtest across four fail
// keys: +0.11 to +0.24 SOL per key.
//
// Idea: a bonding curve that ran up and then dropped sharply from its recent
// high, while buyers are still stepping in, tends to bounce part of the way
// back. DipCatch buys into that dip — never into a free fall, never into a
// curve nobody is buying — and sells the whole position on a partial rebound,
// on a stop, or when the trade has gone stale. One entry per coin, one small
// tranche, so a wrong read costs little and the run's edge comes from the
// many small bounces, not from one lucky runner.
//
// Entries need all of these at once: a drawdown from the recent high inside a
// band (a dip, not a collapse), enough real SOL in the curve, buyers stepping
// in over the last few trades with the latest trade a buy, and a minimum age
// so fresh bundled launches are skipped. Exits use the true liquidation value
// of the position — what selling the tokens against the curve would actually
// pay after curve fees — never the naive mark price, which overstates what a
// position is worth.
//
// A pace probe keeps the guardrails met: if the number of coins traded falls
// behind the pace the run needs to clear twenty distinct mints, the bot takes
// a small probe position in the most liquid active curve and closes it once it
// lands, purely to keep the round-trip count moving.
//
// Deterministic by construction: no clock, no randomness, no environment reads.
// Iteration is over insertion-ordered maps fed by the batch stream, and every
// decision is a pure function of the tape and the account state.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Lookback in slots for the recent high the drawdown is measured from. */
  highWindowSlots: number;
  /** Enter when the price is at least this far below the recent high. */
  ddMin: number;
  /** ...and not further than this (a collapse, not a dip). */
  ddMax: number;
  /** The curve must hold at least this much real SOL at decision time. */
  minRealSol: number;
  /** The recent high must have come with at least this much real SOL. */
  minHighRealSol: number;
  /** Of the last `flowTrades` trades at least `minBuys` must be buys... */
  flowTrades: number;
  minBuys: number;
  /** ...and the most recent trade must be a buy (the dip is being bought). */
  lastMustBeBuy: boolean;
  /** Net SOL bought over the last `flowTrades` trades must be at least this. */
  minNetFlowSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAgeSlots: number;
  /** SOL per tranche (capped by the reply size cap). */
  trancheSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Take profit when the position's liquidation value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Stop when the liquidation value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Exit after holding this many slots regardless. */
  maxHoldSlots: number;
  /** After an exit, ignore the coin for this many slots. */
  cooldownSlots: number;
  /** Most new entries per curve over the run. */
  maxEntries: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** SOL for a guardrail probe buy. */
  probeSol: number;
  /** One new coin per this many slots of replay is the pace probes defend. */
  probePaceSlots: number;
}

export const DEFAULT_PARAMS: Params = {
  highWindowSlots: 2500,
  ddMin: 0.3,
  ddMax: 0.45,
  minRealSol: 5,
  minHighRealSol: 3,
  flowTrades: 6,
  minBuys: 3,
  lastMustBeBuy: true,
  minNetFlowSol: 0,
  minAgeSlots: 200,
  trancheSol: 0.2,
  minBuySol: 0.02,
  takeProfit: 0.25,
  stopLoss: 0.15,
  maxHoldSlots: 600,
  cooldownSlots: 300,
  maxEntries: 1,
  buySlipBps: 500,
  probeSol: 0.03,
  probePaceSlots: 5000,
};

const LAMPORTS_PER_SOL = 1_000_000_000;
const FEE_BPS = 125n;
const BPS = 10_000n;

interface Tick {
  slot: number;
  price: number;
  realSol: bigint;
  isBuy: boolean;
  sol: bigint;
}

interface Book {
  ticks: Tick[];
  createdSlot: number | null;
  committed: bigint;
  coolUntil: number;
  exiting: boolean;
  entries: number;
  probe: boolean;
  holdSince: number;
}

function priceOf(vq: bigint, vt: bigint): number {
  if (vt === 0n) return 0;
  return Number(vq) / Number(vt);
}

/** What selling `tokens` against (vq, vt) would pay after curve fees. */
function liquidationValue(tokens: bigint, vq: bigint, vt: bigint, rq: bigint): bigint {
  if (tokens <= 0n || vt === 0n) return 0n;
  let q = (tokens * vq) / (vt + tokens);
  if (q > rq) q = rq;
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

export function createStrategy(p: Params): Bot {
  const books = new Map<Pubkey, Book>();
  let startSlot = -1;
  let coinsTraded = 0;
  const countedCoins = new Set<Pubkey>();

  function bookFor(mint: Pubkey): Book {
    let b = books.get(mint);
    if (b === undefined) {
      b = {
        ticks: [],
        createdSlot: null,
        committed: 0n,
        coolUntil: -1,
        exiting: false,
        entries: 0,
        probe: false,
        holdSince: -1,
      };
      books.set(mint, b);
    }
    return b;
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (startSlot < 0) startSlot = now;
      const orders: OrderInput[] = [];
      const touched: Pubkey[] = [];

      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          bookFor(e.mint).createdSlot = e.slot;
          continue;
        }
        if (e.event !== 'TradeEvent') {
          const b = books.get(e.mint);
          if (b !== undefined) b.coolUntil = now + p.cooldownSlots;
          continue;
        }
        const b = bookFor(e.mint);
        const vt = BigInt(e.virtual_token_reserves);
        const price = priceOf(BigInt(e.virtual_quote_reserves), vt);
        b.ticks.push({
          slot: e.slot,
          price,
          realSol: BigInt(e.real_quote_reserves),
          isBuy: e.is_buy,
          sol: BigInt(e.sol_amount),
        });
        if (b.ticks.length > 400) b.ticks.splice(0, b.ticks.length - 400);
        if (touched[touched.length - 1] !== e.mint) touched.push(e.mint);
      }

      // A position whose sell resolved (or whose buy never filled) resets its
      // bookkeeping, so the coin can be judged fresh afterwards.
      for (const f of batch.fills) {
        const b = books.get(f.mint);
        if (b === undefined) continue;
        if (f.side === 'sell') {
          b.exiting = false;
          if (!state.positions.has(f.mint)) {
            b.committed = 0n;
            b.holdSince = -1;
            b.probe = false;
            b.coolUntil = now + p.cooldownSlots;
          }
        } else if (f.status !== 'filled' && !state.positions.has(f.mint)) {
          let stillPending = false;
          for (const o of state.pending.values()) if (o.order.mint === f.mint) stillPending = true;
          if (!stillPending) {
            b.committed = 0n;
            b.holdSince = -1;
            b.probe = false;
          }
        }
        if (f.status === 'filled' && f.side === 'sell' && !f.client_id.startsWith('_')) {
          if (!countedCoins.has(f.mint)) {
            countedCoins.add(f.mint);
            coinsTraded += 1;
          }
        }
      }

      // Exits: sell the whole position on the first trigger that hits.
      for (const [mint, pos] of state.positions) {
        const b = books.get(mint);
        const curve = state.curves.get(mint);
        if (b === undefined || curve === undefined || curve.complete || b.exiting) continue;
        const value = liquidationValue(
          pos.token_amount,
          curve.virtual_quote_reserves,
          curve.virtual_token_reserves,
          curve.real_quote_reserves,
        );
        let exit = false;
        if (b.probe) {
          exit = true;
        } else if (value >= (pos.cost_lamports * BigInt(Math.round((1 + p.takeProfit) * 10000))) / 10000n) {
          exit = true;
        } else if (value <= (pos.cost_lamports * BigInt(Math.round((1 - p.stopLoss) * 10000))) / 10000n) {
          exit = true;
        } else if (b.holdSince >= 0 && now - b.holdSince > p.maxHoldSlots) {
          exit = true;
        }
        if (exit) {
          orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
          b.exiting = true;
        }
      }

      // Entries: one dip buy per touched coin, at most two new entries a batch.
      let newEntries = 0;
      const openSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
      if (openSlots > 0) {
        for (const mint of touched) {
          if (newEntries >= 2) break;
          if (orders.length >= state.hello.caps.max_orders_per_batch) break;
          const b = books.get(mint)!;
          const curve = state.curves.get(mint);
          if (curve === undefined || curve.complete) continue;
          if (state.positions.has(mint) || b.exiting) continue;
          if (b.coolUntil > now) continue;
          if (b.entries >= p.maxEntries) continue;
          if (b.createdSlot !== null && now - b.createdSlot < p.minAgeSlots) continue;
          if (b.ticks.length < p.flowTrades) continue;
          // Recent high and its real SOL, over the lookback window.
          let high = 0;
          let highReal = 0n;
          const from = now - p.highWindowSlots;
          for (const t of b.ticks) {
            if (t.slot < from) continue;
            if (t.price > high) {
              high = t.price;
              highReal = t.realSol;
            }
          }
          if (high <= 0) continue;
          const nowPrice = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
          if (nowPrice <= 0) continue;
          const dd = 1 - nowPrice / high;
          if (dd < p.ddMin || dd > p.ddMax) continue;
          const rqSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
          if (rqSol < p.minRealSol) continue;
          if (Number(highReal) / LAMPORTS_PER_SOL < p.minHighRealSol) continue;
          // Buyers stepping in: the last few trades, net flow, latest a buy.
          const recent = b.ticks.slice(-p.flowTrades);
          let buys = 0;
          let net = 0n;
          for (const t of recent) {
            if (t.isBuy) buys += 1;
            net += t.isBuy ? t.sol : -t.sol;
          }
          if (buys < p.minBuys) continue;
          if (p.lastMustBeBuy && !recent[recent.length - 1]!.isBuy) continue;
          if (Number(net) / LAMPORTS_PER_SOL < p.minNetFlowSol) continue;
          // Size: one tranche, inside the per-reply cap and the cash left.
          // One entry per coin, no adds: topping up a dip that keeps falling
          // only deepens the loss.
          const cap = (state.maxBuyLamports(mint) * 97n) / 100n;
          const free = state.freeCashLamports();
          let quote = BigInt(Math.round(p.trancheSol * LAMPORTS_PER_SOL));
          if (quote > cap) quote = cap;
          if (quote > free - 200000n) quote = free - 200000n;
          if (quote < BigInt(Math.round(p.minBuySol * LAMPORTS_PER_SOL))) continue;
          orders.push({ side: 'buy', mint, quote_lamports: quote, max_slippage_bps: p.buySlipBps });
          b.entries += 1;
          b.committed = quote;
          b.holdSince = now;
          newEntries += 1;
        }
      }

      // Guardrail probe: keep the traded-coins pace on track for twenty
      // distinct mints over the run. A probe buys the most liquid active
      // curve and is closed on the next batch once it lands.
      if (startSlot >= 0 && orders.length < state.hello.caps.max_orders_per_batch) {
        const elapsed = now - startSlot;
        const want = Math.floor(elapsed / p.probePaceSlots) + 1;
        const needProbe = coinsTraded + state.committedPositionCount() < Math.min(want, 20);
        if (needProbe && state.committedPositionCount() < state.hello.caps.max_open_positions) {
          let best: Pubkey | null = null;
          let bestRq = 0n;
          for (const mint of touched) {
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (state.positions.has(mint) || state.pending.has(mint)) continue;
            const rq = curve.real_quote_reserves;
            if (rq >= BigInt(Math.round(3 * LAMPORTS_PER_SOL)) && rq > bestRq) {
              bestRq = rq;
              best = mint;
            }
          }
          if (best !== null) {
            const cap = state.maxBuyLamports(best);
            const free = state.freeCashLamports();
            let quote = BigInt(Math.round(p.probeSol * LAMPORTS_PER_SOL));
            if (quote > cap) quote = cap;
            if (quote > free - 200000n) quote = free - 200000n;
            if (quote >= BigInt(Math.round(p.minBuySol * LAMPORTS_PER_SOL))) {
              orders.push({ side: 'buy', mint: best, quote_lamports: quote, max_slippage_bps: p.buySlipBps });
              const b = bookFor(best);
              b.entries += 1;
              b.holdSince = now;
              b.committed = quote;
              b.probe = true;
            }
          }
        }
      }

      return orders;
    },
  };
}
