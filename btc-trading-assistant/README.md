# BTC Trading Assistant

Read the BTC market on closed 4H bars, size a trade from your own stop, and
follow it in R once you are in.

It gives **no entry signal**. You choose the direction and the stop; the script
does the arithmetic. The last row of the panel says so on every screen:
`NO VALIDATED ENTRY SIGNAL · you choose direction and stop`.

1. [Install](#1-install)
2. [Read the market](#2-read-the-market)
3. [Make a plan](#3-make-a-plan)
4. [Manage the position](#4-manage-the-position)
5. [Alerts](#5-alerts)
6. [Limits](#6-limits)

---

## 1. Install

1. Open TradingView → Pine Editor.
2. Paste [`main.pine`](./main.pine) and choose **Add to chart**.
3. Use a chart of 4H or below, with normal candles. 5m, 15m, 1H and
   4H have been checked on TradingView. Above 4H the script stops with an error.

The market view needs no settings.

**Upgrading from 1.x:** remove the indicator, add it again, type your settings
in again, and recreate every alert. The settings changed order, and a chart
saved with the old ones can put a value in the wrong field.
See the [changelog](./CHANGELOG.md).

---

## 2. Read the market

```
BTC 4H CONTEXT · closed 2026-03-04 08:00 UTC · DATA OK
MARKET        Strong uptrend    above 200d
VOLATILITY    Elevated          ATR 1.82%
POSITIONING   Normal            OI +0.41% / 24H
30D RANGE     74,210 – 84,960 · last 4H close at 65%
SET A PLAN    Enable Trade plan to size a trade
NO VALIDATED ENTRY SIGNAL · you choose direction and stop
```

| Row | What it tells you |
|---|---|
| Title | Which 4H bar the readings come from, by its closing time in UTC, and whether the data is current. The text is the same on every timeframe |
| `MARKET` | Price against the daily 200-day mean, combined with the direction of the last 12 weeks. It describes the past |
| `VOLATILITY` | How the current volatility ranks against the last 365 days |
| `POSITIONING` | Whether the 24-hour change in open interest is unusual, and its direction |
| `30D RANGE` | The highest and lowest price of the last 30 days, and where the last closed 4H bar of the reference symbol sits between them. **Not** support, resistance or a price to buy or sell at |

Every reading uses the last **closed** 4H bar, on a 4H chart too. It does not
change until the next 4H bar closes, and it is always BTC, whatever the chart
shows.

"Unusual" means rare. It never means bullish or bearish.

**When a reading is missing, the panel says why.** `Cannot compute` on
volatility means that more than 5% of the last 365 days is missing. On the 30-day
range it means that at least one 4H bar of the last 30 days is missing, because
the missing bar may have held the high or the low.

### Four screens

`Detail level`, under Display:

| Screen | Use it to |
|---|---|
| **Decision** (default) | See the market, or your plan once you have one |
| **Market detail** | See every reading with its rank and σ, what changed, recent events and the state of each feed |
| **Plan detail** | See every number behind the plan |
| **Diagnostics** | Report a problem. It shows internal state, not readings |

Warnings come first on every screen, and the screen does not change any number.

---

## 3. Make a plan

1. Switch on **Enable trade plan**.
2. Choose **Long** or **Short**.
3. Type the **Stop price**: the price at which your idea is wrong. Nothing is
   sized until you do.
4. Set **Account equity** and **Risk (%)**.

The entry follows the current price and the target is 2R until you change them.
This example has a typed entry, $10,000 of equity and 1% risk:

```
SIZE CAPPED at 1x equity · you asked to risk $100
LONG · PLANNING
ENTRY             79,800                planned
STOP              79,200                0.75%
TARGET            81,000                2R · net 1.87R
SIZE              0.125 BTC             $9,975
LOSS AT STOP      $85                   est. 0.85% · if filled at the stop · a gap or slippage loses more
COST / BREAKEVEN  $10 / 79,879.84       0.13R · 10 bp · excl. funding
PRICE→ENTRY       +2.38R                +$1,431 · 1.79%
MARKET            4H closed 2026-03-04 08:00 UTC · Uptrend · elevated vol · OI normal
30D RANGE         74,210 – 84,960 · last 4H close at 65%
NO VALIDATED ENTRY SIGNAL · you choose direction and stop
```

- **1R** is the distance from entry to stop, in price. Costs do not change R, so
  a stopped trade loses slightly more than 1R.
- **Size** is rounded down to the order step: 0.001 BTC on a BTC perpetual or dated
  contract, and on other symbols the step TradingView reports, marked `UNCONFIRMED`.
  The loss, value and cost are computed from the rounded size. Plan detail shows the
  step and where it comes from.
- **Size capped** means `Max exposure` allowed less than your risk asked for. The
  loss shown is the one you would really take.

### Settings you may want

| Setting | What it is for |
|---|---|
| `Manual entry price` | Plan from a price you will wait for. Only a typed entry can send an entry alert |
| `Use ATR stop`, `ATR multiple` | Put the planned stop at a multiple of the chart's ATR(14). A distance rule, not a prediction |
| `Custom target price`, `Target (R)` | Choose where you plan to take profit, as a price or in R |
| `Fixed cash risk` | Risk the same amount of money on every trade |
| `Max exposure` | Limit the position's value to a multiple of your equity |
| `Quantity step` | Type your exchange's order step if it is not 0.001 BTC, or if the panel says `UNCONFIRMED` or `STEP UNKNOWN` |
| `Position leverage`, `Maintenance margin rate` | Show the margin and an estimated liquidation price. They never change the size |
| `Entry cost`, `Exit cost` | Your commission plus expected slippage, per side, in basis points (1 bp = 0.01%) |

Where a setting's name says `0 = …`, leave it at 0 to get what it names.

### Costs

The two rates default to 5 bp. That is a starting point, not your fee: **enter
your own**. They are always part of the size and of every money figure. Set both
to 0 for gross figures. Funding is never included.

```
loss per unit = |entry − stop| + entry × entry cost + stop × exit cost
size          = risk ÷ loss per unit, capped by Max exposure, rounded down to the step
break-even    = long   entry × (1 + entry cost) ÷ (1 − exit cost)
                short  entry × (1 − entry cost) ÷ (1 + exit cost)
```

### Estimated liquidation

For an isolated-margin linear contract, with `m` the maintenance margin rate:

```
long   entry × (1 − 1/leverage) ÷ (1 − m)
short  entry × (1 + 1/leverage) ÷ (1 + m)
```

The panel warns when your stop is at or beyond this price. The estimate ignores
fees, funding, higher margin tiers and added margin, and exchanges liquidate on
the mark price. Check your exchange's own figure.

### When nothing is sized

| Panel says | Do this |
|---|---|
| `SET STOP` | Type the stop price |
| Stop on the wrong side of entry | Correct the stop or the direction |
| `BELOW MINIMUM ORDER` | The size is below one order step. Do not round it up: that risks more than you chose. If the panel calls the step a default and your exchange takes smaller orders, type its step in `Quantity step` |
| Non-standard chart type | Heikin Ashi, Renko and similar charts have synthetic prices. Use normal candles, or type both the entry and the stop |
| This USD contract may be coin-margined | Every perpetual or dated crypto contract quoted in USD is refused, because TradingView does not report which ones are coin-margined. A few linear ones are refused with them. Use a USDT or USDC contract chart. USD spot, such as `COINBASE:BTCUSD`, is sized |
| Non-linear instrument | One point is not worth one unit of money, as on CME futures. Use BTC spot or a USDT or USDC perpetual |

---

## 4. Manage the position

Switch on **Position opened** and type your **Actual fill price** and **Actual
quantity**. Nothing is taken from the plan, because a planned size is not a
position.

```
LONG · ACTIVE
NET P&L           +$37                  gross +0.63R / +$47 · excl. funding
STOP              79,200                1.63R away
TARGET            81,000                1.37R to go · at 2R · net 1.87R
SIZE              0.125 BTC             filled at 79,800 · $9,975
INITIAL RISK      $85                   est. 0.85% · 1R = 600
AT STOP NOW       -$85                  est. loss · if filled at the stop · a gap or slippage loses more
COST / BREAKEVEN  $10 / 79,879.84       0.13R · 10 bp · excl. funding
MARKET            4H closed 2026-03-04 08:00 UTC · Uptrend · elevated vol · OI normal
30D RANGE         74,210 – 84,960 · last 4H close at 65%
NO VALIDATED ENTRY SIGNAL · you choose direction and stop
```

- **Leave `Stop price` at your first stop.** It fixes 1R and `INITIAL RISK` for
  the whole trade.
- **When you move your stop, type it in `Current stop price`.** `AT STOP NOW`
  then shows what that stop would lose or lock in.
- Equity, risk and exposure settings no longer change the size.

### On the chart

Lines mark the entry, stop, target, break-even and 1R / 2R / 3R. Two boxes shade
the risk and the reward. `Draw the plan on the chart` shows all of it, only the
three main lines and the boxes, or nothing.

**If the lines are at the wrong height,** switch on `Daily 200MA`. If that line is
wrong too, the indicator is on the wrong price scale: right-click its name →
**Pin to Scale** → the scale the candles use. Do not choose **No Scale**: the plan
lines stay correct there, but `Daily 200MA` is drawn at the wrong price.

---

## 5. Alerts

1. For plan alerts, switch on **Enable plan alerts**. Market alerts need no setting.
2. Create an alert on the indicator with the condition **Any alert() function call**.
3. **Recreate it after any change in the settings.** TradingView keeps running
   an alert with the settings it was created with. Each plan message ends with its
   entry, stop and quantity, so you can recognise an old one.

| | Sends a message when |
|---|---|
| Planning | Price crosses your **typed** entry |
| Position open | Price crosses your current stop or your target, and 1R / 2R / 3R if you switch them on |
| Market | A closed 4H bar changes a trend or open-interest state, shows a one-bar spike, or a feed fails or returns |

- **Each level alerts once.** Everything crossed in one check is one message,
  with the stop first.
- **`Alert timing`:** `Bar close` checks once per bar and includes wicks.
  `Intrabar` checks on every price update, so one bar can send more than one message.
- **Already past the stop when the script loads:** the panel says so and nothing
  is sent. After a bar closes back on the other side the alert is ready again, from
  the next bar on.
- **Market alerts** arrive when the first chart bar of the new 4H period closes. On
  a 4H chart that is four hours after the bar they describe.

An alert is a notification. The stop order on your exchange protects the position.

---

## 6. Limits

- **No signal.** [Eight studies](./research/EVIDENCE.md) looked for a
  tradable direction rule, and none survived trading costs.
- **Every loss is an estimate.** A gap or slippage can lose more than the panel shows.
- **The order step is not read from your exchange.** TradingView can report a step
  finer than the exchange accepts. Compare the size with your order ticket.
- **A minimum order value is not checked.** An exchange can refuse a small order by
  its value as well: 50 USDT on Binance's BTCUSDT perpetual at the time of writing.
- **Market data is only as good as the feeds.** A stale feed has its readings
  withdrawn. A USD-valued open-interest feed is rejected, because it moves with price.
- **The panel hides the candles behind it.** It is opaque and drawn in front of them.
  At the default `Middle right` it can fully hide the most recent candles, most of all
  with Market detail. Change `Position` or `Panel size`, or drag the chart to the left
  to leave empty space on the right.
- **Plan lines can cross the panel.** The entry, stop, target, break-even and R lines
  are drawn over its text, where they look like a strike-through of the numbers. Move
  the panel with `Position`, or set `Draw the plan on the chart` to `Off`.
  TradingView's dashed current-price line no longer crosses it, but the price label on
  the right axis can still overlap the panel's right edge.
- **Below one order step, `COST IF STOPPED` on Plan detail reads `n/a ()`.** There is
  no size, so there is no cost.
- **Not everything is confirmed on TradingView.** Of 77 checks on real charts, 59
  passed, 5 passed after a correction and 13 are not verified. Among those 13 are
  gaps in the data, Renko charts, and the size and liquidation price against an
  exchange's own figures.
  [`TRADINGVIEW-VALIDATION.md`](./TRADINGVIEW-VALIDATION.md) has every result, and how
  to check the rest yourself.

To find price levels to plan against, use the separate
[`session-highs-and-lows-indicator`](../session-highs-and-lows-indicator/).

---

## Tests

```bash
npm ci --ignore-scripts
npm test
```

After the install, everything runs offline. The dataset is synthetic: a seeded
generator (`tests/fixtures/synthetic.mjs`) writes it, and the suite checks it
against its checksum. `npm run fixture` rewrites both.

One section at a time: `node tests/run.mjs plannerChecks`. The names are in
`tests/run.mjs`. Each section runs in its own process, four at once;
`SECTIONS_AT_ONCE=1` uses less memory.

To test against recent Binance history on your own machine, run `npm run fetch`
and then `npm run test:real`. Do not commit or share what `fetch` writes: Binance's
[terms](https://github.com/binance/binance-public-data/blob/master/TERMS_AND_CONDITIONS.md)
do not allow redistributing it.

## Licence

- **Research documents**, everything under [`research/`](./research/): [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/). Data sources and their
  terms: [`research/DATA-SOURCES.md`](./research/DATA-SOURCES.md).
- **Everything else**: MPL-2.0. See [`../LICENSE`](../LICENSE). This includes `tools/microstructure/research/`, which
  is a code directory and not the `research/` directory above.
