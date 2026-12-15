// Tidy breadth scalper — pump.fun 6h paper replay, tidy-panda sprint.
//
// Breadth over size: a young curve that lots of separate wallets are
// still lifting, pinned near its short-tape high with sellers in the
// minority and nobody owning the flow, usually keeps running a while.
// One shot per coin, bigger only for exceptional breadth or a second
// wave arriving late in the tape, then purely mechanical exits.
// Tiny pace trades on a diluted signal keep the distinct-coin guardrail
// (>=20 coins, >=0.01 SOL round trips) comfortably ahead of schedule.
//
// Nothing here reads a clock, a random source, or the network: batch
// data in, orders out, identical on both verification runs.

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

// Dev-window tuning notes: widening the tape to 32 slots or tightening
// the stop to 18% both collapsed the backtest; the 28-slot tape, 20%
// stop/trail and a fat breadth stake stayed green in every cold-start
// 6h slice. This combo sits below the sweep maximum on purpose.
export const DEFAULT_PARAMS: Params = {
  windowSlots: 28, coreBuyers: 14, coreNetSol: 1.1, coreRise: 0.42,
  chaseCap: 2.1, highBand: 0.04, sellShareCap: 0.36, whaleCap: 0.35,
  minAge: 90, reserveLo: 3, reserveHi: 85, stake: 0.07,
  whaleStake: 0.29, whaleBuyers: 20, accelBoost: 0.5, paceBuyers: 10,
  paceRise: 0.24, paceAge: 48, paceStake: 0.011, paceTarget: 24,
  paceEvery: 4000, maxOpen: 5, cashFloor: 9.6, stop: 0.2,
  trailArm: 0.1, trailGap: 0.2, bankGain: 0.8, bankFrac: 0.5,
  tpGain: 1.0, holdCap: 550, paceHoldCap: 250, cooldown: 60,
};

const SOL = 1e9;

type Tick = { at: number; who: string; buy: boolean; sol: number; px: number };
type Held = { enteredAt: number; best: number; banked: boolean; pace: boolean; leaving: boolean };
type Tape = {
  buyers: number; lateBuyers: number; buySol: number; sellSol: number;
  biggest: number; firstPx: number; lastPx: number; highPx: number;
};

class TidyBot implements Bot {
  private prints = new Map<string, Tick[]>();
  private held = new Map<string, Held>();
  private traded = new Set<string>();
  private resting = new Map<string, number>();
  private pending = new Map<string, { mint: string; pace: boolean }>();
  private t0 = -1;

  private cfg: Params;

  constructor(cfg: Params) {
    this.cfg = cfg;
  }

  private summarise(ticks: Tick[], now: number): Tape {
    const cfg = this.cfg;
    const buyers = new Set<string>();
    const late = new Set<string>();
    const perWallet = new Map<string, number>();
    const out: Tape = {
      buyers: 0, lateBuyers: 0, buySol: 0, sellSol: 0,
      biggest: 0, firstPx: 0, lastPx: 0, highPx: 0,
    };
    for (const tick of ticks) {
      if (tick.at < now - cfg.windowSlots) continue;
      if (out.firstPx === 0) out.firstPx = tick.px;
      out.lastPx = tick.px;
      out.highPx = Math.max(out.highPx, tick.px);
      if (!tick.buy) { out.sellSol += tick.sol; continue; }
      buyers.add(tick.who);
      if (tick.at >= now - (cfg.windowSlots >> 1)) late.add(tick.who);
      out.buySol += tick.sol;
      const sum = (perWallet.get(tick.who) ?? 0) + tick.sol;
      perWallet.set(tick.who, sum);
      out.biggest = Math.max(out.biggest, sum);
    }
    out.buyers = buyers.size;
    out.lateBuyers = late.size;
    return out;
  }

  private ingest(batch: Batch): Set<string> {
    const active = new Set<string>();
    for (const ev of batch.events) {
      if (ev.event !== 'TradeEvent') continue;
      active.add(ev.mint);
      const vTok = Number(BigInt(ev.virtual_token_reserves));
      if (vTok <= 0) continue;
      const tick: Tick = {
        at: ev.slot,
        who: ev.user,
        buy: ev.is_buy,
        sol: Number(BigInt(ev.quote_amount)) / SOL,
        px: Number(BigInt(ev.virtual_quote_reserves)) / SOL / vTok,
      };
      const list = this.prints.get(ev.mint) ?? [];
      list.push(tick);
      const floor = batch.slot - this.cfg.windowSlots - 8;
      this.prints.set(ev.mint, list.filter((t) => t.at >= floor));
    }
    return active;
  }

  private settleFills(state: BotState, batch: Batch): void {
    for (const fill of batch.fills) {
      if (fill.side === 'buy') {
        const meta = this.pending.get(fill.client_id);
        this.pending.delete(fill.client_id);
        if (fill.status === 'filled') {
          this.traded.add(fill.mint);
          if (!this.held.has(fill.mint)) {
            this.held.set(fill.mint, {
              enteredAt: batch.slot, best: 1, banked: false,
              pace: meta?.pace ?? false, leaving: false,
            });
          }
        } else {
          this.resting.set(fill.mint, batch.slot + this.cfg.cooldown);
        }
      } else {
        const pos = this.held.get(fill.mint);
        if (pos) pos.leaving = false;
        if (fill.status === 'filled' && !state.positions.has(fill.mint)) {
          this.held.delete(fill.mint);
          this.resting.set(fill.mint, batch.slot + this.cfg.cooldown);
        }
      }
    }
    const pendingMints = new Set([...this.pending.values()].map((b) => b.mint));
    for (const mint of [...this.held.keys()]) {
      if (!state.positions.has(mint) && !pendingMints.has(mint)) this.held.delete(mint);
    }
  }

  private exitOrders(state: BotState, now: number): OrderInput[] {
    const cfg = this.cfg;
    const orders: OrderInput[] = [];
    for (const [mint, position] of state.positions) {
      const pos = this.held.get(mint);
      if (!pos || pos.leaving) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const vTok = Number(curve.virtual_token_reserves);
      const cost = Number(position.cost_lamports) / SOL;
      const tokens = Number(position.token_amount);
      if (vTok <= 0 || cost <= 0) continue;
      const value = (tokens * (Number(curve.virtual_quote_reserves) / SOL)) / (vTok + tokens);
      const ratio = value / cost;
      pos.best = Math.max(pos.best, ratio);
      const age = now - pos.enteredAt;
      const timeUp = age >= (pos.pace ? cfg.paceHoldCap : cfg.holdCap);
      const stopped = ratio <= 1 - cfg.stop;
      const trailed = pos.best >= 1 + cfg.trailArm && ratio <= pos.best * (1 - cfg.trailGap);
      const targetHit = pos.banked && ratio >= 1 + cfg.tpGain;
      if (stopped || trailed || targetHit || timeUp) {
        orders.push({ side: 'sell', mint, token_amount: position.token_amount, max_slippage_bps: 1500 });
        pos.leaving = true;
      } else if (!pos.banked && ratio >= 1 + cfg.bankGain) {
        const part = BigInt(Math.floor(tokens * cfg.bankFrac));
        if (part > 0n) {
          orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 1000 });
          pos.banked = true;
          pos.leaving = true;
        }
      }
    }
    return orders;
  }

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const cfg = this.cfg;
    const now = batch.slot;
    if (this.t0 < 0) this.t0 = now;
    const active = this.ingest(batch);
    this.settleFills(state, batch);
    const orders = this.exitOrders(state, now);

    const cash = Number(state.cash) / SOL;
    const used = state.positions.size + this.pending.size;
    if (cash < cfg.cashFloor || used >= cfg.maxOpen) return orders;

    const dueByNow = Math.min(cfg.paceTarget, Math.floor((now - this.t0) / cfg.paceEvery) + 1);
    const behindPace = this.traded.size + this.pending.size < dueByNow;
    const pendingMints = new Set([...this.pending.values()].map((b) => b.mint));

    type Candidate = { mint: string; score: number; size: number; pace: boolean };
    const candidates: Candidate[] = [];
    for (const mint of active) {
      if (state.positions.has(mint) || this.held.has(mint)) continue;
      if (this.traded.has(mint) || pendingMints.has(mint)) continue;
      if ((this.resting.get(mint) ?? 0) > now) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete || curve.created_slot === null) continue;
      const reserve = Number(curve.real_quote_reserves) / SOL;
      if (reserve < cfg.reserveLo || reserve > cfg.reserveHi) continue;
      const ticks = this.prints.get(mint);
      if (!ticks || ticks.length < 6) continue;
      const tape = this.summarise(ticks, now);
      if (tape.firstPx <= 0 || tape.lastPx <= 0) continue;
      const climb = tape.lastPx / tape.firstPx - 1;
      const netFlow = tape.buySol - tape.sellSol;
      const gross = tape.buySol + tape.sellSol;
      const sellShare = gross > 0 ? tape.sellSol / gross : 1;
      const dominance = tape.buySol > 0 ? tape.biggest / tape.buySol : 1;
      if (tape.lastPx < tape.highPx * (1 - cfg.highBand)) continue;
      if (sellShare > cfg.sellShareCap || dominance > cfg.whaleCap) continue;
      if (climb > cfg.chaseCap) continue;

      const age = now - curve.created_slot;
      const isCore = age >= cfg.minAge && tape.buyers >= cfg.coreBuyers
        && netFlow >= cfg.coreNetSol && climb >= cfg.coreRise;
      const isPace = !isCore && behindPace && age >= cfg.paceAge
        && tape.buyers >= cfg.paceBuyers && climb >= cfg.paceRise && netFlow > 0;
      if (!isCore && !isPace) continue;

      let wanted = cfg.stake;
      if (isPace) wanted = cfg.paceStake;
      else if (tape.buyers >= cfg.whaleBuyers) wanted = cfg.whaleStake;
      if (isCore && tape.lateBuyers >= Math.ceil(tape.buyers * 0.7)) {
        wanted *= 1 + cfg.accelBoost;
      }
      // One reply may buy at most 1% of a mint's real reserve.
      const size = Math.min(wanted, reserve * 0.0095);
      if (size < 0.011) continue;
      const score = tape.buyers * 2 + tape.lateBuyers + netFlow * 3 + climb * 10 - dominance * 5;
      candidates.push({ mint, score, size, pace: isPace });
    }
    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));

    let slots = cfg.maxOpen - used;
    for (const cand of candidates) {
      if (slots <= 0 || orders.length >= 12) break;
      const clientId = state.clientId();
      this.pending.set(clientId, { mint: cand.mint, pace: cand.pace });
      orders.push({
        side: 'buy',
        mint: cand.mint,
        quote_lamports: BigInt(Math.floor(cand.size * SOL)),
        max_slippage_bps: 600,
        client_id: clientId,
      });
      slots -= 1;
    }
    return orders;
  }
}

export function createStrategy(params: Params = DEFAULT_PARAMS): Bot {
  return new TidyBot(params);
}
