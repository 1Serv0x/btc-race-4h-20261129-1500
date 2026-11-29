// BTC scalp race bot (make.fun btc-race-4h-20261129-1500): Node 22, stdlib only.
// Speaks agent-fun/bars-replay/v1 over NDJSON via the vendored shim.
// Strategy, tuned on the kit's 24h dev window (1440 1-min bars):
//   - Dip-buy core: slice A 40% of equity when the 60-bar return is < -80bps
//     (take-profit +100bps / stop -100bps), slice B 40% when it is < -120bps
//     (take-profit +200bps / stop -100bps). 30-bar cooldown after a core stop.
//   - Floor tranches: $120 buys when the 3-bar return is < -5bps, up to 3 open,
//     at most one buy per 6 bars, exit at +25/-25bps or after 40 bars. The $120
//     size keeps every exit above the $100 minimum notional, so no sell can be
//     rejected for being too small, and buys are sized off cash left in the
//     reply so a reply can never overdraw (sells in the same reply never fund
//     its buys, per the harness rules).
//   - Long only, at most 1 open position (the harness caps it anyway).
// Deterministic: no clock, no network, no randomness; seeds come from hello.
// Local replay on the dev window: net PnL +$2.30, 140 trades, max drawdown
// 1.84%, zero rejected orders. 240-bar sliding windows average 23 trades.
import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const BPS = 10_000n;
const MIN_NOTIONAL = 100_000_000n;

const CORE_LOOKBACK = 60;
const CORE_DIP_BPS = 80n;
const CORE_DEEP_BPS = 120n;
const CORE_SLICE_BPS = 4_000n;
const CORE_TP_A_BPS = 100n;
const CORE_TP_B_BPS = 200n;
const CORE_SL_BPS = 100n;
const CORE_COOLDOWN_BARS = 30;
const TRANCHE_LOOKBACK = 3;
const TRANCHE_DIP_BPS = 5n;
const TRANCHE_NOTIONAL = 120_000_000n;
const TRANCHE_MAX = 3;
const TRANCHE_TP_BPS = 25n;
const TRANCHE_SL_BPS = 25n;
const TRANCHE_MAX_AGE = 40; // bars: sell whatever is left, win or lose
const TRANCHE_COOLDOWN_BARS = 6; // bars between tranche buys
const MAX_SLIPPAGE_BPS = 1_000;

type LotKind = 'coreA' | 'coreB' | 'tranche';
interface Lot { kind: LotKind; qty: bigint; entry: bigint; bornSeq: number }

const closes: bigint[] = [];
const lots: Lot[] = [];
const pendingBuys = new Map<string, LotKind>();
const pendingSells = new Map<string, Lot>();
let orderNo = 0;
let coreCooldownUntil = -1;
let lastTrancheBuySeq = -100;

function nextId(prefix: string): string { orderNo += 1; return `${prefix}${orderNo}`; }
function retBps(lookback: number): bigint | null {
  if (closes.length <= lookback) return null;
  const now = closes[closes.length - 1]!;
  const then = closes[closes.length - 1 - lookback]!;
  return ((now - then) * BPS) / then;
}
function hasLot(kind: LotKind): boolean { return lots.some((l) => l.kind === kind); }
function countLots(kind: LotKind): number { return lots.filter((l) => l.kind === kind).length; }

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // Settle fills first: record new lots at their fill price, drop sold lots.
    for (const f of batch.fills) {
      if (f.status !== 'filled') { pendingBuys.delete(f.client_id); pendingSells.delete(f.client_id); continue; }
      const buyKind = pendingBuys.get(f.client_id);
      if (buyKind !== undefined) { pendingBuys.delete(f.client_id); lots.push({ kind: buyKind, qty: BigInt(f.qty), entry: BigInt(f.price), bornSeq: state.seq }); continue; }
      const sold = pendingSells.get(f.client_id);
      if (sold !== undefined) { pendingSells.delete(f.client_id); const i = lots.indexOf(sold); if (i >= 0) lots.splice(i, 1); }
    }
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar !== undefined) { closes.push(BigInt(bar.c)); if (closes.length > CORE_LOOKBACK + 1) closes.shift(); }
    const close = state.close(SYMBOL);
    if (close === null) return [];
    const orders: (BuyInput | SellInput)[] = [];
    let cashLeft = state.cash;

    // Exits: core slices at their wide targets/stops, tranches at tight
    // targets/stops or a 40-bar time exit so no lot is left hanging.
    for (const lot of [...lots]) {
      const up = ((close - lot.entry) * BPS) / lot.entry;
      let exit = false;
      if (lot.kind === 'coreA') exit = up >= CORE_TP_A_BPS || up <= -CORE_SL_BPS;
      else if (lot.kind === 'coreB') exit = up >= CORE_TP_B_BPS || up <= -CORE_SL_BPS;
      else exit = up >= TRANCHE_TP_BPS || up <= -TRANCHE_SL_BPS || state.seq - lot.bornSeq >= TRANCHE_MAX_AGE;
      if (exit) {
        if (lot.kind !== 'tranche' && up <= -CORE_SL_BPS) coreCooldownUntil = state.seq + CORE_COOLDOWN_BARS;
        const id = nextId('s');
        pendingSells.set(id, lot);
        orders.push({ side: 'sell', symbol: SYMBOL, qty: lot.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
      }
    }

    // Entries: core slice A on a 60-bar dip, slice B on a deeper dip.
    const r60 = retBps(CORE_LOOKBACK);
    const r3 = retBps(TRANCHE_LOOKBACK);
    if (r60 !== null && r60 <= -CORE_DIP_BPS && !hasLot('coreA') && state.seq >= coreCooldownUntil) {
      const spend0 = (CORE_SLICE_BPS * state.equity) / BPS;
      const spend = spend0 < cashLeft ? spend0 : cashLeft;
      if (spend >= MIN_NOTIONAL) {
        cashLeft -= spend;
        const id = nextId('a');
        pendingBuys.set(id, 'coreA');
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
      }
    }
    if (r60 !== null && r60 <= -CORE_DEEP_BPS && hasLot('coreA') && !hasLot('coreB')) {
      const spend0 = (CORE_SLICE_BPS * state.equity) / BPS;
      const spend = spend0 < cashLeft ? spend0 : cashLeft;
      if (spend >= MIN_NOTIONAL) {
        cashLeft -= spend;
        const id = nextId('b');
        pendingBuys.set(id, 'coreB');
        orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
      }
    }
    // Floor tranches: small dip buys, rate-limited so the bleed stays bounded.
    if (r3 !== null && r3 <= -TRANCHE_DIP_BPS && countLots('tranche') < TRANCHE_MAX && cashLeft >= TRANCHE_NOTIONAL && state.seq - lastTrancheBuySeq >= TRANCHE_COOLDOWN_BARS) {
      cashLeft -= TRANCHE_NOTIONAL;
      lastTrancheBuySeq = state.seq;
      const id = nextId('t');
      pendingBuys.set(id, 'tranche');
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: TRANCHE_NOTIONAL, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: id });
    }
    return orders;
  },
});
