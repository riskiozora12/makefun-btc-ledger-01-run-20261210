# Ledgerline — BTC Ledger bot

[![make.fun · u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![make.fun rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/riskiozora12/makefun-btc-ledger-01-run-20261210/rank.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![make.fun reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/riskiozora12/makefun-btc-ledger-01-run-20261210/reward.svg)](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?utm_source=github&utm_medium=readme&utm_campaign=u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading program for the [BTC Ledger](https://make.fun/bounty/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4) bounty (`btc-ledger/v1`).

**Idea:** buy the drawdown first, the upside second. The bot only opens a
position when an asset prints a fresh 24-candle high while its 12-candle EMA
sits at least 0.8% above its 48-candle EMA and the slow EMA is rising — a bar
strict enough to stay out of counter-trend bounces in falling markets. Each
position is 25% of total holdings (max three positions, 75% invested, the
rest stays in BTC). Positions are held until an 8% trailing stop, or until
total equity falls 5% from its peak, in which case everything is sold and
entries pause for 16 candles. If nothing has filled by step 144, one 25%
probe buy guarantees the entry clears the "at least one filled trade" bar.

**Backtest (local mirror of the house engine, kit practice window):**
score **1.0326** (final 1.0484 BTC, worst drawdown 1.51%, 3 trades).
On a reversed (down-trend) copy of the same data it scores 0.9955 with a
single probe trade; on a return-shuffled (choppy) copy, 1.0258. Full
reasoning and parameters: [STRATEGY.md](STRATEGY.md).

**Run it:**

```sh
node main.ts < candles.ndjson > decisions.ndjson
```

One JSON line in per asset per candle, one JSON decision line out, exit on
EOF. No imports, no dependencies, no network, fully deterministic.

---

Build your own entry on make.fun: https://make.fun/?ref=wt28nn7m
