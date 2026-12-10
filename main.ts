// Ledgerline — BTC Ledger (btc-ledger/v1) trading program.
//
// Strategy in one paragraph: buy the strongest trend, size small, then get
// out of the way. A position is opened only when an asset prints a fresh
// 24-candle high *while* its fast EMA sits at least 0.8% above its slow EMA
// and the slow EMA itself is rising — a bar that stays out of counter-trend
// bounces in falling markets. Each position is 25% of total holdings (three
// assets, at most 75% invested, the rest stays in BTC). A position is held
// until an 8% trailing stop from its peak close, or until total equity falls
// 5% from its peak, in which case every position is sold and entries pause
// for 16 candles. If no trade has filled by step 144, one 25% probe buy is
// placed so the entry clears the "at least one filled trade" bar. No
// take-profit, no trend exit, no re-entries on the same move: on 15-minute
// candles the noise is large relative to any tight exit, and every extra
// trade pays 0.3% and adds drawdown. The score is final BTC times
// (1 - worst drawdown), so the design buys the drawdown first and the
// upside second.
//
// Books are kept in integer pBTC (10^-12 BTC) with BigInt, exactly like the
// house engine: balances only move at fills, fills happen at the open of the
// next candle, and the 0.3% fee is floor(spend * 9970 / 10000). Floats are
// used only for EMAs and ratios, never for money. The program is fully
// deterministic: no randomness, no clock, no I/O besides stdin/stdout.
//
// Protocol: read one JSON line per asset per 15-minute candle from stdin,
// write exactly one decision line per input line to stdout, exit on EOF.
//
//   {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}
//   N is a whole number, 20 <= N <= 100.

const PBTC: bigint = 10n ** 12n;
const START_BALANCE: bigint = 1_000_000_000_000n; // 1.0 BTC in pBTC
const FEE_NUM: bigint = 9970n; // 0.3% fee: keep 9970/10000
const FEE_DEN: bigint = 10000n;
const STEP_MS = 900_000; // 15 minutes

// ---- Strategy parameters (chosen on the practice window, then checked on
// a reversed (down-trend) and a return-shuffled (choppy) copy of the same
// data; see STRATEGY.md for the numbers). ----
const ASSETS = ["ETH", "SOL", "RAY"] as const;
type Asset = (typeof ASSETS)[number];

const FAST = 12; // fast EMA span
const SLOW = 48; // slow EMA span
const NBRK = 24; // breakout lookback, in candles
const SIZE = 25; // position size, % of total holdings per buy
const MIN_TREND = 0.008; // fast EMA must exceed slow EMA by 0.8%
const SLOW_WIN = 24; // slow EMA must be rising over this many candles
const TRAIL = 0.08; // trailing stop, 8% below the position's peak close
const DD_MAX = 0.05; // global drawdown guard: sell all at 5% from equity peak
const COOL = 16; // candles to pause entries after the guard fires
const CUTOFF = 288; // no new entries at/after this step
const PROBE_STEP = 144; // if nothing filled by this step, place a probe buy
const MAX_POS = 3;

// ---- Integer money helpers (mirror the house engine exactly). ----
function valueOf(qty: bigint, price: bigint): bigint {
  return (qty * price) / PBTC;
}
function afterFee(amount: bigint): bigint {
  return (amount * FEE_NUM) / FEE_DEN;
}

// ---- Per-asset state. ----
interface Pending {
  side: "buy" | "sell";
  amount: bigint; // buy: pBTC to spend; sell: quantity (10^-12 units) to sell
  t: number; // candle close ms at which the order was placed
  probe: boolean; // true when this pending buy is the eligibility probe
}

interface AssetState {
  closes: bigint[];
  emaF: number;
  emaS: number;
  emaSHist: number[];
  prevF: number;
  held: boolean;
  probe: boolean; // current position is the eligibility probe
  peakClose: bigint; // highest close seen while holding
  pending: Pending | null;
}

const state = new Map<Asset, AssetState>();
for (const a of ASSETS) {
  state.set(a, {
    closes: [],
    emaF: 0,
    emaS: 0,
    emaSHist: [],
    prevF: 0,
    held: false,
    probe: false,
    peakClose: 0n,
    pending: null,
  });
}

const qty = new Map<Asset, bigint>([
  ["ETH", 0n],
  ["SOL", 0n],
  ["RAY", 0n],
]);
const latest = new Map<Asset, bigint>([
  ["ETH", 0n],
  ["SOL", 0n],
  ["RAY", 0n],
]);

let balance: bigint = START_BALANCE;
let peakEq: bigint = START_BALANCE;
let tradesDone = 0;
let openPos = 0;
let coolUntil = -1;
let step = -1; // 0-based candle index, advanced when the timestamp changes
let lastT = -1;

function equity(): bigint {
  let e = balance;
  for (const a of ASSETS) {
    const q = qty.get(a)!;
    if (q > 0n) e += valueOf(q, latest.get(a)!);
  }
  return e;
}

function anyPending(): boolean {
  for (const a of ASSETS) if (state.get(a)!.pending !== null) return true;
  return false;
}

// Apply (or drop) this asset's pending order for the candle that just
// opened. Fills happen at the candle's open, exactly one step after the
// order line; an order whose asset has no candle at the next step is
// rejected and simply disappears.
function applyPending(a: Asset, t: number, open: bigint, close: bigint): void {
  const st = state.get(a)!;
  const p = st.pending;
  if (p === null) return;
  if (open <= 0n) {
    // A zero open cannot fill (division by zero) and cannot occur in real
    // data; treat the candle as missing: drop the order only once its
    // fill step has passed, exactly like a rejected order.
    if (t > p.t + STEP_MS) st.pending = null;
    return;
  }
  if (t === p.t + STEP_MS) {
    if (p.side === "buy") {
      const q = (afterFee(p.amount) * PBTC) / open;
      if (q > 0n) {
        balance -= p.amount;
        qty.set(a, qty.get(a)! + q);
        st.held = true;
        st.probe = p.probe;
        openPos += 1;
        st.peakClose = close;
        tradesDone += 1;
      }
      // q == 0 means the fill is worthless; nothing changes.
    } else {
      const gross = valueOf(p.amount, open);
      balance += afterFee(gross);
      const remaining = qty.get(a)! - p.amount;
      qty.set(a, remaining);
      if (remaining === 0n) {
        st.held = false;
        st.probe = false;
        openPos -= 1;
      }
      tradesDone += 1;
    }
    st.pending = null;
  } else if (t > p.t + STEP_MS) {
    st.pending = null; // rejected: no candle at the next step
  }
}

function hold(): string {
  return '{"action":"hold"}';
}
function buy(pct: number): string {
  return `{"action":"buy","pct":${pct}}`;
}
function sell(pct: number): string {
  return `{"action":"sell","pct":${pct}}`;
}

// Decide one line. Mirrors the reference implementation used for
// backtesting: same order of checks, same thresholds, same bookkeeping.
function decide(asset: Asset, t: number, open: bigint, close: bigint): string {
  if (t !== lastT) {
    step += 1;
    lastT = t;
  }
  if (close <= 0n || open <= 0n) return hold(); // never poison the EMAs
  const s = state.get(asset)!;

  applyPending(asset, t, open, close);
  latest.set(asset, close);
  s.closes.push(close);

  const c = Number(close);
  const af = 2 / (FAST + 1);
  const as = 2 / (SLOW + 1);
  if (s.closes.length === 1) {
    s.emaF = c;
    s.emaS = c;
    s.prevF = c;
  } else {
    s.prevF = s.emaF;
    s.emaF = af * c + (1 - af) * s.emaF;
    s.emaS = as * c + (1 - as) * s.emaS;
  }
  s.emaSHist.push(s.emaS);

  const E = equity();
  if (E > peakEq) peakEq = E;
  const dd = peakEq > 0n ? Number(peakEq - E) / Number(peakEq) : 0;

  // --- Exits: trailing stop from the position's peak close. ---
  if (s.held) {
    if (close > s.peakClose) s.peakClose = close;
    if (TRAIL < 1 && c < Number(s.peakClose) * (1 - TRAIL)) {
      s.pending = { side: "sell", amount: qty.get(asset)!, t, probe: false };
      return sell(100);
    }
  }

  // --- Global drawdown guard: sell everything, pause entries. ---
  if (dd > DD_MAX) {
    coolUntil = step + COOL;
    if (s.held) {
      s.pending = { side: "sell", amount: qty.get(asset)!, t, probe: false };
      return sell(100);
    }
    return hold();
  }

  // --- Entries. ---
  if (!s.held && step < CUTOFF && step >= coolUntil && openPos < MAX_POS) {
    const trend = s.emaS > 0 ? (s.emaF - s.emaS) / s.emaS : 0;
    let slowRising = true;
    if (SLOW_WIN > 0) {
      const h = s.emaSHist;
      slowRising =
        h.length > SLOW_WIN && s.emaS > h[h.length - SLOW_WIN - 1];
    }

    let enter = false;
    const hist = s.closes.slice(0, -1); // prior closes only
    if (hist.length >= NBRK) {
      let hi = 0n;
      for (let i = hist.length - NBRK; i < hist.length; i++) {
        if (hist[i] > hi) hi = hist[i];
      }
      enter = close > hi && trend > MIN_TREND && slowRising;
    }

    if (enter) {
      const spend = (E * BigInt(SIZE)) / 100n;
      let reserved = 0n;
      for (const a of ASSETS) {
        const p = state.get(a)!.pending;
        if (p !== null && p.side === "buy") reserved += p.amount;
      }
      if (spend > 0n && spend <= balance - reserved) {
        s.pending = { side: "buy", amount: spend, t, probe: false };
        return buy(SIZE);
      }
    }

    // Eligibility probe: the house ranks an entry with no filled trade
    // below every traded entry, so if nothing has filled by step 144 we
    // buy one 25% position on the first asset that will take it. The
    // strict trend filter above means this only fires in a market with no
    // real uptrend, where the cheapest possible trade is what we want.
    if (tradesDone === 0 && step >= PROBE_STEP && !anyPending()) {
      const spend = (E * BigInt(SIZE)) / 100n;
      if (spend > 0n && spend <= balance) {
        s.pending = { side: "buy", amount: spend, t, probe: true };
        return buy(SIZE);
      }
    }
  }

  return hold();
}

// ---- Main loop: one decision per input line, exit on EOF. ----
// No imports: the harness runs this file with plain Node and no module
// loading, so stdin is read through the global process object.
let buffer = "";
function handleLine(line: string): void {
  let out = hold();
  try {
    const msg = JSON.parse(line) as {
      asset?: unknown;
      t?: unknown;
      open?: unknown;
      close?: unknown;
    };
    const asset = msg.asset as Asset;
    if (
      typeof asset === "string" &&
      ASSETS.includes(asset as Asset) &&
      typeof msg.t === "number" &&
      typeof msg.open === "string" &&
      typeof msg.close === "string"
    ) {
      out = decide(asset, msg.t, BigInt(msg.open), BigInt(msg.close));
    }
  } catch {
    out = hold(); // malformed line counts as hold; never crash mid-run
  }
  process.stdout.write(out + "\n");
}
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let idx = buffer.indexOf("\n");
  while (idx >= 0) {
    const line = buffer.slice(0, idx).replace(/\r$/, "");
    buffer = buffer.slice(idx + 1);
    if (line.length > 0) handleLine(line);
    idx = buffer.indexOf("\n");
  }
});
process.stdin.on("end", () => {
  const tail = buffer.replace(/\r$/, "");
  if (tail.length > 0) handleLine(tail);
});
