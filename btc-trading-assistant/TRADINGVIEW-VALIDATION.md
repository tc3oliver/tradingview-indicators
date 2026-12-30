# TradingView validation

Offline tests are not a compile. They run the real `main.pine` in PineTS, a
reimplementation of Pine that checks no types, draws nothing and has no live feed.
This list is what must be checked on TradingView itself.

**Version under test: 2.0.0. Status: no item has been performed on it.**

A result counts only for the version it was obtained on. Results recorded earlier,
including those of KAN-72, apply to the versions tested then and must be
repeated for 2.0.0.

For each item record the date, the commit, the symbol and timeframe, **pass**,
**fail** or **not found**, and a screenshot of any failure. Defaults apply unless
the item says otherwise.

## Compile and load

| # | Do | Expect |
|---|---|---|
| 1 | Paste `main.pine` into the Pine Editor and save | It compiles with no error. Record every warning |
| 2 | Add it to `BINANCE:BTCUSDT.P` on 5m, 15m, 1H and 4H | The panel appears on each, with a reading in `MARKET`, `VOLATILITY`, `POSITIONING` and `30D RANGE`. **5m is not called supported until this passes** |
| 3 | Switch the chart to 1D | The script stops with an error that names the supported timeframes |
| 4 | On a long 5m chart, load the script, then pan and zoom | No timeout, no `max_bars_back` error, and panning is as smooth as with another indicator. Record the load time |
| 5 | On Diagnostics, read `Instrument` | `pointvalue` is 1 and `mintick` matches the exchange's tick. `TradingView mincontract` is what TradingView reports: 0.000001 on `BINANCE:BTCUSDT.P`, finer than the exchange's 0.001. `step used` is 0.001 there. The state is `LINEAR` |
| 6 | On Market detail, read `DATA HEALTH` | `Reference`, `Spot` and `Open interest` name the three default symbols and read `FRESH`. Open interest is not rejected as USD |

## Upgrade from 1.x

Do this once, on a chart that already has 1.2.5 with changed settings and one running alert.

| # | Do | Expect |
|---|---|---|
| 7 | Replace the code in place, without removing the indicator, and open the settings | Record every field that now holds a value typed for another one. This is why the changelog asks users to add the indicator again |
| 8 | Remove the indicator, add it again, type the settings in | Every field shows its default first, then exactly what you typed |
| 9 | Leave the old alert running, then delete and recreate it | The old alert still sends the old message format. The new one sends the new format |

## Settings dialog

| # | Do | Expect |
|---|---|---|
| 10 | Open the settings with the plan off | 33 settings. `Trade plan` (enable, direction, stop) is first. The fields that need a plan are greyed out |
| 11 | Switch on `Enable trade plan`, then `Position opened` | The planned entry and ATR stop fields grey out. Fill price, quantity and current stop become editable |
| 12 | Set `Custom target price`, `Position leverage` and `Enable plan alerts` in turn | `Target (R)` greys out; `Maintenance margin rate` and then `Alert timing` become editable |
| 13 | Give the script to someone who has not seen it and ask for a sized long | They change only direction, stop, equity and risk, and do not open the README. Record where they hesitate |

## Screens

Use a chart area of **1256 × 838** pixels and `Panel size` Normal unless the item says otherwise.

| # | Do | Expect |
|---|---|---|
| 14 | Open **Decision** with no plan, planning and with a position open | Every row is visible, from the first warning or title to `NO VALIDATED ENTRY SIGNAL · you choose direction and stop`. No text is cut |
| 15 | Open **Market detail** | The same. If a row does not fit, record how many rows are cut: the screen must then be shortened |
| 16 | Open **Plan detail** with a position open, a moved stop, leverage and alerts on | The same |
| 17 | Open **Diagnostics** | The same |
| 18 | On each screen, cause several warnings at once: an ETH chart, a price through the stop, a stop beyond liquidation | Each warning has its own row, above everything else. The statement is still the last row |
| 19 | Repeat Decision at Compact and Large, on a light and a dark chart theme | Readable, nothing cut, and the warning colours are distinguishable on both themes |
| 20 | Watch the default `Middle right` position for a session on 5m, 15m, 1H and 4H | The panel does not cover the symbol header. Record how often the current-price label crosses it |
| 21 | Read a price and a notional value | Thousands are grouped, for example `79,800` and `$9,975` |

## Market readings

| # | Do | Expect |
|---|---|---|
| 22 | At the same moment, open 5m, 15m, 1H and 4H and compare the panel title | The same text on all four, naming the UTC close of the last **closed** 4H bar, never the one still forming |
| 23 | Compare every Market detail row on those four charts | The same values. `Same 4H bar` reads `ALIGNED` |
| 24 | Leave a 5m chart open across a 4H boundary | The title moves to the new close with the readings. At no time do new readings stand under the old time |
| 25 | Reload the chart one hour later, still inside the same 4H period | Every reading is unchanged |
| 26 | Check `30D RANGE` by hand on a 4H chart: the highest high and lowest low of the last 180 closed bars, and the last close between them | Both prices match the reference symbol. The percentage matches `(close − low) ÷ (high − low)` |
| 27 | Look at `VOLATILITY` on a 4H chart with more than a year of history, and again after a gap of one bar | A level and a rank appear in both cases. A single missing bar does not remove the reading |
| 28 | Compare `VOLATILITY`, `OI 24H` and the RVOL rows on a long 5m chart with a 4H chart | The same values, so `calc_bars_count` does not shorten any window |
| 29 | Set the reference symbol to an instrument with less than a year of 4H history | `VOLATILITY` reads `Cannot compute`. No rank is shown |
| 30 | Set the reference symbol to one with trading sessions | The 24-hour rows and `30D RANGE` say why they have no reading. No row shows a wrong number |
| 31 | Read the `Daily 200MA` row on an ordinary day, and in the first minutes of a UTC day | It names yesterday (UTC) and says `on time`. If the daily bar is late, the row and the title both say so |
| 32 | Set `Open interest` to a USD-valued feed | The first row is `DATA ISSUE`, the feed reads `UNIT MISMATCH` and no open-interest reading is shown |
| 33 | Set `Open interest` to a symbol that stopped updating | It reads `STALE` and its readings are withdrawn. The other rows keep theirs |

## Gaps in the data

Rare. Look for a past exchange outage, use bar replay, and record `not found` when there is none.

| # | Do | Expect |
|---|---|---|
| 34 | One feed lacks a 4H bar that the others have | The affected rows read `TIME MISMATCH` or a late state. The others keep their reading |
| 35 | The whole market lacks one 4H bar | `TREND` reads `INSUFFICIENT SAMPLE` for the next 13 bars. `30D RANGE` reads `cannot compute` for 30 days, then returns. No trend event appears unless the side changed |
| 36 | The first reading after a gap | It keeps the state from before the gap if it lies between the exit and entry thresholds. No `returned to normal` and no `near 200d` event |
| 37 | Open interest arrives late at the start of a 4H period | The rows read `TIME MISMATCH` until it arrives. No event is built from the missing value |
| 38 | Open interest arrives after the first 5m bar of the period has closed | Compare the 5m and 4H charts then, and 4 and 24 hours later. Known limit: the 5m chart can lack a reading that the 4H chart has. Record it |
| 39 | A reference bar with a price of zero or below, if any custom symbol has one | ATR and trend read `INSUFFICIENT SAMPLE` for 14 bars, then return at a normal size |

## Plan

| # | Do | Expect |
|---|---|---|
| 40 | Plan a long and a short with the stop on the correct side, then on the wrong side | The correct side gives a size. The wrong side gives a message and no size |
| 41 | Type entry, stop and target prices that are half a tick off | Entry and target round half a tick up. The stop rounds away from the entry. A price already on the tick does not move |
| 42 | Compare the planned size with the exchange's order ticket | On a BTC perpetual or dated contract with `Quantity step` at 0, a multiple of 0.001 that the ticket accepts, and Plan detail says `BTC default step 0.001`. On BTC spot the step is TradingView's, marked `UNCONFIRMED` |
| 43 | Set `Risk (%)` so small that the size is below one step | `BELOW MINIMUM ORDER` as a warning, and no size or loss. On `BINANCE:BTCUSDT.P`: equity 10, risk 0.05%, long, entry 48,400, stop 47,600. The warning calls 0.001 BTC the default step and names `Quantity step` |
| 44 | Set `Position leverage` and compare with your exchange's isolated-margin liquidation price | Close, and labelled an estimate. Record the difference |
| 45 | Switch on `Position opened` with no fill or quantity, then type both | First `SET ACTUAL FILL PRICE AND QUANTITY`, then `ACTIVE` with live P&L |
| 46 | Open Heikin Ashi and Renko charts with a live entry, with an ATR stop, and with a typed entry and stop | The first two are not sized. The third is. The warning is on every one, and market readings do not change |
| 47 | Open `BINANCE:BTCUSD.P`, a dated BTC contract quoted in USD, and `CME:BTC1!`. Then a USDT perpetual, a USDC perpetual and `COINBASE:BTCUSD` | The first three are blocked, with the reason and no size, loss or liquidation price. The other three are sized without that warning |

## Drawings

| # | Do | Expect |
|---|---|---|
| 48 | Set a long, then a short | Long: reward box above the entry, risk box below. Short: the reverse. No old box stays behind |
| 49 | Switch `Draw the plan on the chart` through its three values | Nothing; three lines and two boxes; those plus break-even and 1R / 2R / 3R |
| 50 | Scroll and zoom | The boxes move with the candles, 16 bars wide, from the last bar. The lines stay visible across the chart |
| 51 | Change the stop many times | No extra lines or boxes appear. Exactly one line is at the stop price |
| 52 | Look at both chart themes | The fills are visible, do not hide the candles, and red and green are distinguishable |

## Price scale

For the report of lines at the wrong height. Use a long with the live entry and a stop at 72,940.9.

| # | Do | Expect |
|---|---|---|
| 53 | Switch on `Daily 200MA` | The line lies on the candles' own price scale. If it does not, the whole indicator is on the wrong scale |
| 54 | Record the scale of the candles and the scale in the indicator's `Pin to Scale` menu | The same scale |
| 55 | Compare the panel's stop, target and break-even with the price axis at each line's height | They agree within one tick |
| 56 | Pan and zoom vertically, switch auto-scale, and change 4H → 1H → 15m. Repeat the comparison each time | Still within one tick |
| 57 | If any of these fail: pin to the candles' scale. Then remove and add the indicator again | Record which of the two repairs it. If either does, do not change the script |
| 58 | Add `poc/scale-binding-poc.pine` and compare line **A** with line **B**, and marker **C** with line **D**, first normally and then pinned to **No Scale** | Record all four. A against B shows whether `force_overlay` affects the scale. C against D shows whether TradingView's own marker agrees with a line |
| 59 | Pin the indicator itself to **No Scale** | Record whether the lines stay correct. Write the answer in the changelog |

## Plan alerts

Create the alert with **Any alert() function call**. Use a small, unimportant price level near the market.

| # | Do | Expect |
|---|---|---|
| 60 | Bar close timing: price goes through the stop and back inside one bar | One message when the bar closes. It ends with `bar close` |
| 61 | Intrabar timing: price goes through the stop | One message at the first update through the level. It is not repeated on later updates of that bar |
| 62 | Intrabar timing: stop, then target, in the same bar | Two messages in that order, neither repeated |
| 63 | A typed planned entry is crossed | One `Entry crossed` message. An entry that follows the market sends nothing |
| 64 | A level that was crossed in the loaded history is crossed again in real time | One message |
| 65 | Load the script with price already through the stop | The panel says so and nothing is sent |
| 66 | Then let a bar **close** back inside, and price break the stop again | Nothing on the bar that closes back inside, also not at its close. One message when a later bar breaks the stop. In Intrabar timing, trading back inside **without** closing there does not arm it again |
| 67 | Change the stop in the settings and let the **old** level trade | The old alert's message shows the old stop and quantity. The panel says to recreate the alert |
| 68 | A gap over the stop | The message says `gapped through` |
| 69 | Wait until the forming bar has a wick through a price, set the stop there, and create the alert | Nothing is sent for that wick, at either timing, also not when the bar closes |
| 70 | With the same alert, let price trade through the stop again before that bar closes | One message, without `gapped through` |
| 71 | Load the script seconds before a bar opens, and let the new bar gap over the stop | One message. Loading on the first update of a bar that is already past the stop shows `already through` instead |
| 72 | On a fast market, compare the messages of the loading bar with a lower timeframe | Known limit: a price passed between two updates, inside the range the bar already had, is not reported. Record any other miss |
| 73 | **Compare the historical and the live version of a bar.** Note a bar's high and low while it is live, reload the chart, and compare | If the two feeds differ, a level between the old and the new extreme could send a wrong message or none. Record any difference and what the alert did |
| 74 | Close the browser with an alert running | The message still arrives |

## Market alerts

| # | Do | Expect |
|---|---|---|
| 75 | Wait for a market event on 15m and on 4H | One alert when the first chart bar of the new 4H period closes. On 4H that is four hours after the bar it describes |
| 76 | Find a bar with two or more new `EVENT` rows on Market detail | Exactly one alert, listing every event joined with ` + `, feed failures first, and not cut short |
| 77 | Compare an alert with the `EVENT` rows of that bar | The same events and values |

## What the offline suite already covers

`npm test` runs these on every pull request, on synthetic data:

- **Arithmetic**: size, risk, costs, break-even, R, liquidation and rounding,
  against independent formulas in JavaScript.
- **Market readings**: each one against an independent calculation, on 5m, 15m, 1H
  and 4H, with missing, repeated, late and zero-priced bars.
- **No repainting**: more data never changes a settled reading, and the forming 4H
  bar is never read.
- **Alerts**: the messages actually sent, including several updates of one bar, with
  the close of every bar executed once and twice. The rollback between updates is a
  model built from TradingView's documentation.
- **Screens**: every screen in every stage with the most rows it can have, and the
  statement last.
- **Earlier versions**: market readings and planner results against the two
  indicators this one replaced.

The offline runtime rounds function results to 10 decimals and TradingView does
not. A difference smaller than that is not a failure.
