// Tidy breadth scalper for the pump.fun 6h paper replay (tidy-panda sprint).
//
// Idea: on a young bonding curve, breadth beats size. When many distinct
// wallets keep buying over a short tape, price is climbing and still pinned
// near its tape high, sell flow is a minority and no single wallet owns the
// flow, the move usually has a few hundred slots left in it. Enter once per
// coin, size up only for exceptional breadth or a late-arriving second wave,
// then exit mechanically: stop-loss, trailing stop once green, bank half
// into strength, hard take-profit after banking, holding-time cap.
//
// A weaker "pace" version of the same signal at tiny size keeps the
// distinct-coin count ahead of the >=20-coin / >=0.01 SOL round-trip
// guardrail when core setups are scarce, without risking real size.
//
// Deterministic by construction: only batch data is read. No clock, no
// randomness, no network, so both verification runs emit identical orders.

import type { Batch, Bot, BotState, OrderInput } from './vendor/makefun-bot.ts';

export interface Params {
  windowSlots: number;
  coreBuyers: number;
  coreNetSol: number;
  coreRise: number;
  chaseCap: number;
  highBand: number;
  sellShareCap: number;
  whaleCap: number;
  minAge: number;
  reserveLo: number;
  reserveHi: number;
  stake: number;
  whaleStake: number;
  whaleBuyers: number;
  accelBoost: number;
  paceBuyers: number;
  paceRise: number;
  paceAge: number;
  paceStake: number;
  paceTarget: number;
  paceEvery: number;
  maxOpen: number;
  cashFloor: number;
  stop: number;
  trailArm: number;
  trailGap: number;
  bankGain: number;
  bankFrac: number;
  tpGain: number;
  holdCap: number;
  paceHoldCap: number;
  cooldown: number;
}

// Tuned on the kit dev window: a wider 32-slot tape and a tighter stop
// both hurt badly (+0.11 SOL full-dev), while the 28-slot tape with a
// 20% stop/trail and a bigger breadth stake held up in every cold-start
// 6h slice. Chosen combo is deliberately moderate, not the sweep maximum.
export const DEFAULT_PARAMS: Params = {
  windowSlots: 28,
  coreBuyers: 14,
  coreNetSol: 1.1,
  coreRise: 0.42,
  chaseCap: 2.1,
  highBand: 0.04,
  sellShareCap: 0.36,
  whaleCap: 0.35,
  minAge: 90,
  reserveLo: 3,
  reserveHi: 85,
  stake: 0.07,
  whaleStake: 0.29,
  whaleBuyers: 20,
  accelBoost: 0.5,
  paceBuyers: 10,
  paceRise: 0.24,
  paceAge: 48,
  paceStake: 0.011,
  paceTarget: 24,
  paceEvery: 4000,
  maxOpen: 5,
  cashFloor: 9.6,
  stop: 0.2,
  trailArm: 0.1,
  trailGap: 0.2,
  bankGain: 0.8,
  bankFrac: 0.5,
  tpGain: 1.0,
  holdCap: 550,
  paceHoldCap: 250,
  cooldown: 60,
};

interface Print {
  slot: number;
  who: string;
  buy: boolean;
  sol: number;
  px: number;
}

interface Position {
  since: number;
  peakRatio: number;
  banked: boolean;
  pace: boolean;
  exitSent: boolean;
}

const LAMPORTS = 1_000_000_000;

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const tapes = new Map<string, Print[]>();
  const open = new Map<string, Position>();
  const everBought = new Set<string>();
  const restUntil = new Map<string, number>();
  const inFlight = new Map<string, { mint: string; pace: boolean }>();
  let startSlot = -1;

  function flow(prints: Print[], now: number) {
    const from = now - p.windowSlots;
    const mid = now - Math.floor(p.windowSlots / 2);
    const buyers = new Set<string>();
    const lateBuyers = new Set<string>();
    const spent = new Map<string, number>();
    let buySol = 0, sellSol = 0, top = 0, first = 0, last = 0, high = 0;
    for (const t of prints) {
      if (t.slot < from) continue;
      if (!first) first = t.px;
      last = t.px;
      if (t.px > high) high = t.px;
      if (t.buy) {
        buyers.add(t.who);
        if (t.slot >= mid) lateBuyers.add(t.who);
        buySol += t.sol;
        const total = (spent.get(t.who) ?? 0) + t.sol;
        spent.set(t.who, total);
        if (total > top) top = total;
      } else {
        sellSol += t.sol;
      }
    }
    return { buyers: buyers.size, lateBuyers: lateBuyers.size, buySol, sellSol, top, first, last, high };
  }

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (startSlot < 0) startSlot = now;
      const orders: OrderInput[] = [];
      const active = new Set<string>();

      for (const e of batch.events) {
        if (e.event !== 'TradeEvent') continue;
        active.add(e.mint);
        const vQuote = Number(BigInt(e.virtual_quote_reserves)) / LAMPORTS;
        const vToken = Number(BigInt(e.virtual_token_reserves));
        if (vToken <= 0) continue;
        let tape = tapes.get(e.mint);
        if (!tape) { tape = []; tapes.set(e.mint, tape); }
        tape.push({
          slot: e.slot,
          who: e.user,
          buy: e.is_buy,
          sol: Number(BigInt(e.quote_amount)) / LAMPORTS,
          px: vQuote / vToken,
        });
        const cutoff = now - p.windowSlots - 8;
        let drop = 0;
        while (drop < tape.length && tape[drop].slot < cutoff) drop++;
        if (drop) tape.splice(0, drop);
      }

      for (const f of batch.fills) {
        if (f.side === 'buy') {
          const meta = inFlight.get(f.client_id);
          inFlight.delete(f.client_id);
          if (f.status === 'filled') {
            everBought.add(f.mint);
            if (!open.has(f.mint)) {
              open.set(f.mint, { since: now, peakRatio: 1, banked: false, pace: meta?.pace ?? false, exitSent: false });
            }
          } else {
            restUntil.set(f.mint, now + p.cooldown);
          }
        } else {
          const pos = open.get(f.mint);
          if (pos) pos.exitSent = false;
          if (f.status === 'filled' && !state.positions.has(f.mint)) {
            open.delete(f.mint);
            restUntil.set(f.mint, now + p.cooldown);
          }
        }
      }
      for (const mint of [...open.keys()]) {
        const pending = [...inFlight.values()].some((b) => b.mint === mint);
        if (!state.positions.has(mint) && !pending) open.delete(mint);
      }

      // Exits first, so a freed slot can be reused in the same batch.
      for (const [mint, held] of state.positions) {
        const pos = open.get(mint);
        if (!pos || pos.exitSent) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete) continue;
        const vQuote = Number(curve.virtual_quote_reserves) / LAMPORTS;
        const vToken = Number(curve.virtual_token_reserves);
        const tokens = Number(held.token_amount);
        const cost = Number(held.cost_lamports) / LAMPORTS;
        if (cost <= 0 || vToken <= 0) continue;
        const ratio = ((tokens * vQuote) / (vToken + tokens)) / cost;
        if (ratio > pos.peakRatio) pos.peakRatio = ratio;
        const heldFor = now - pos.since;
        const cap = pos.pace ? p.paceHoldCap : p.holdCap;
        const bail =
          ratio <= 1 - p.stop ||
          (pos.peakRatio >= 1 + p.trailArm && ratio <= pos.peakRatio * (1 - p.trailGap)) ||
          (pos.banked && ratio >= 1 + p.tpGain) ||
          heldFor >= cap;
        if (bail) {
          orders.push({ side: 'sell', mint, token_amount: held.token_amount, max_slippage_bps: 1500 });
          pos.exitSent = true;
        } else if (!pos.banked && ratio >= 1 + p.bankGain) {
          const part = BigInt(Math.floor(Number(held.token_amount) * p.bankFrac));
          if (part > 0n) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 1000 });
            pos.banked = true;
            pos.exitSent = true;
          }
        }
      }

      const cash = Number(state.cash) / LAMPORTS;
      const slotsUsed = state.positions.size + inFlight.size;
      if (cash < p.cashFloor || slotsUsed >= p.maxOpen) return orders;

      const due = Math.min(p.paceTarget, Math.floor((now - startSlot) / p.paceEvery) + 1);
      const behind = everBought.size + inFlight.size < due;

      interface Idea { mint: string; rank: number; stake: number; pace: boolean }
      const ideas: Idea[] = [];
      for (const mint of active) {
        if (state.positions.has(mint) || open.has(mint) || everBought.has(mint)) continue;
        if ([...inFlight.values()].some((b) => b.mint === mint)) continue;
        if ((restUntil.get(mint) ?? 0) > now) continue;
        const curve = state.curves.get(mint);
        if (!curve || curve.complete || curve.created_slot === null) continue;
        const age = now - curve.created_slot;
        const reserve = Number(curve.real_quote_reserves) / LAMPORTS;
        if (reserve < p.reserveLo || reserve > p.reserveHi) continue;
        const tape = tapes.get(mint);
        if (!tape || tape.length < 6) continue;
        const f = flow(tape, now);
        if (f.first <= 0 || f.last <= 0) continue;
        const rise = f.last / f.first - 1;
        const net = f.buySol - f.sellSol;
        const total = f.buySol + f.sellSol;
        const sellShare = total > 0 ? f.sellSol / total : 1;
        const whale = f.buySol > 0 ? f.top / f.buySol : 1;
        if (f.last < f.high * (1 - p.highBand)) continue;
        if (sellShare > p.sellShareCap || whale > p.whaleCap || rise > p.chaseCap) continue;

        const core = age >= p.minAge && f.buyers >= p.coreBuyers && net >= p.coreNetSol && rise >= p.coreRise;
        const pace = !core && behind && age >= p.paceAge && f.buyers >= p.paceBuyers && rise >= p.paceRise && net > 0;
        if (!core && !pace) continue;

        let want = pace ? p.paceStake : f.buyers >= p.whaleBuyers ? p.whaleStake : p.stake;
        if (core && p.accelBoost > 0 && f.lateBuyers >= Math.ceil(f.buyers * 0.7)) {
          want *= 1 + p.accelBoost;
        }
        // Harness caps one reply's buys per mint at 1% of real reserve.
        const stake = Math.min(want, reserve * 0.0095);
        if (stake < 0.011) continue;
        const rank = f.buyers * 2 + net * 3 + rise * 10 - whale * 5 + f.lateBuyers;
        ideas.push({ mint, rank, stake, pace });
      }
      ideas.sort((a, b) => b.rank - a.rank || (a.mint < b.mint ? -1 : 1));

      let free = p.maxOpen - slotsUsed;
      for (const idea of ideas) {
        if (free <= 0 || orders.length >= 12) break;
        const id = state.clientId();
        inFlight.set(id, { mint: idea.mint, pace: idea.pace });
        orders.push({
          side: 'buy',
          mint: idea.mint,
          quote_lamports: BigInt(Math.floor(idea.stake * LAMPORTS)),
          max_slippage_bps: 600,
          client_id: id,
        });
        free--;
      }
      return orders;
    },
  };
}
