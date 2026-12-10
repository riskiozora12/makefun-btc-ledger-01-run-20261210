# Ledgerline — BTC Ledger strategy

## What this program does

Ledgerline is a trading program for the house harness `btc-ledger/v1`. It
starts with 1.0 BTC of paper money and trades ETH, SOL and RAY against BTC
on 15-minute candles. Each step it answers one line per asset with `hold`,
`buy` or `sell` (position size 20–100% of total holdings). It is scored on
final BTC multiplied by (1 − worst drawdown), so the whole design is built
around one idea: **buy the drawdown first, the upside second**.

## How it decides

All money is tracked in integer pBTC (10⁻¹² BTC) with BigInt, exactly like
the house engine: balances move only at fills, fills happen at the open of
the next candle, and the 0.3% fee is `floor(spend × 9970 / 10000)`. Floats
are used only for EMAs and ratios, never for money. The program is fully
deterministic — no randomness, no clock, no network.

### Entry — breakout + trend confirmation (the only way in)

A position is opened only when **all three** hold for an asset:

1. **Breakout:** the close is above the highest close of the previous
   24 candles.
2. **Trend:** the 12-candle EMA sits at least **0.8% above** the 48-candle
   EMA.
3. **Slow EMA rising:** the 48-candle EMA is higher than it was 24 candles
   ago.

Each position is **25% of total holdings**, at most one position per asset
(three positions max, 75% invested, the rest stays in BTC). The strict
filter is deliberate: in a falling market, counter-trend bounces still print
fresh 24-candle highs, but the fast EMA stays below the slow EMA and the
slow EMA falls, so the bot simply does not buy. Staying in BTC is the
highest-scoring move in a down market.

### Exit — wide trailing stop, no fiddling

- **Trailing stop:** a position is sold in full when its close falls 8%
  below the highest close seen while holding it.
- **No take-profit, no trend exit, no re-entry on the same move.** On
  15-minute candles the noise is large relative to any tight exit; in
  backtests every tight exit and every re-entry cost more in fees and
  whipsaw than it saved. A position that is still in a confirmed uptrend
  is left alone.

### Global drawdown guard — the circuit breaker

If total equity falls more than **5% from its peak**, every held position is
sold and no new entry is allowed for 16 candles. This is a safety net for a
real reversal, not a trading signal; it almost never fires on the practice
window.

### Eligibility probe

The house ranks an entry with no filled trade below every traded entry. If
nothing has filled by step 144 (half the window), the bot buys one 25%
position on the first asset that will take it. In a market with no real
uptrend this is the cheapest possible trade, and it guarantees the entry
clears the minimum bar.

## Parameters

| Parameter | Value | Meaning |
|---|---|---|
| Fast / slow EMA | 12 / 48 candles | trend filter |
| Breakout lookback | 24 candles | fresh-high test |
| Min trend | 0.8% | fast EMA above slow EMA |
| Slow-EMA rising window | 24 candles | trend must be real, not a bounce |
| Position size | 25% of holdings | per asset, max 3 positions |
| Trailing stop | 8% | from peak close while holding |
| Drawdown guard | 5% | sell all, pause entries 16 candles |
| Probe step | 144 | one 25% buy if nothing filled yet |
| Entry cutoff | step 288 | no new entries at/after this step |

## Backtest (local mirror of the house engine)

Practice window (kit data, 1–4 Dec 2026, 288 candles):

| Regime | Score | Final BTC | Worst DD | Trades |
|---|---|---|---|---|
| Up (practice as-is) | **1.0326** | 1.0484 | 1.51% | 3 |
| Down (series reversed) | 0.9955 | 0.9984 | 0.29% | 1 (probe only) |
| Choppy (returns shuffled) | 1.0258 | 1.0690 | 4.05% | 4 |

For comparison on the same practice window: always-hold scores 1.0000
(0 trades); the kit's momentum baseline scores 0.6209 (440 trades —
whipsaw and fees). A buy-and-hold-everything variant scores 1.0582 on the
up window but falls to 0.9229 on the down window; the chosen parameters
give up ~2.5% of the up-window score to gain ~7% in the down window and
~6% in the choppy window. The parameters were picked for the best
worst-case across the three regimes, not for the single best practice
number — the final window is different data.

## What it will not do

- No shorting (the harness does not offer it), no leverage, no martingale.
- No trade below 20% of holdings (the minimum the harness accepts).
- No order on the last step (it could never fill).
- No behaviour that depends on the clock, randomness, or anything outside
  the candle lines it is sent.
- Defensive only: a line with a zero open or close is answered `hold` and
  never touches the EMAs or the books, and a pending order is never filled
  at a zero open (it is dropped once its fill step has passed, like any
  rejected order). Real candle data never contains a zero price; the guards
  exist so a single corrupt line cannot end the run.

## Running it

```sh
node main.ts < candles.ndjson > decisions.ndjson
```

One JSON line in, one JSON decision line out, exit on EOF. No imports,
no files, no network.
