# Data sources and licences

Licence of this directory: [CC BY-NC-SA 4.0](https://creativecommons.org/licenses/by-nc-sa/4.0/)

Everything under `btc-trading-assistant/research/`, this file included, is under that one licence. The code in
this repository is under [MPL-2.0](../../LICENSE).

This is a record of where the data came from and what the providers' terms say. It is not legal advice, and it does
not state that any use meets those terms. Binance and Tardis.dev have not reviewed, sponsored or endorsed this work.

All terms below were accessed on 2026-12-31. The quotations are short extracts; read the full terms before you rely
on them.

## Binance Vision

- **Source:** public archive downloads from `data.binance.vision`.
- **Terms:** [Binance Vision Dataset Terms](https://data.binance.vision/Binance_Vision-Terms_of_Use.pdf), version 1.1,
  last updated 2026-12-21. Binance also publishes an explanatory [FAQ](https://data.binance.vision/faq.pdf).
- **Restrictions:**
  - The datasets are provided under CC BY-NC-SA 4.0 (clause 3.1). Commercial use needs a separate written licence
    from Binance, except the personal trading the terms describe (clauses 3.4 and 3.5).
  - Data "derived from, calculated with, or extracted from the Datasets" is governed by the same terms (clause 2.4).
  - The datasets and derivative data feeds may not be licensed, sub-licensed, sold, rented, leased, hosted or
    commercially exploited, "except to the extent necessary for the personal trading and processing arrangements
    expressly permitted in these API Market Data Terms". That is the wording of the Vision terms themselves, although
    they are a different document from the API Market Data Terms. The exception does not allow making them available to
    others for their own use or download (clause 4.4).
  - For an otherwise permitted use, a storage, computing or AI provider may access the datasets or derived research
    results solely as your processor and only as far as necessary. The provider may not retain them beyond the
    processing, use them for model training or improvement, use them for its own purposes, or make them available to
    others for their own use. Anything beyond that needs Binance's prior written consent (clause 4.6).
  - A redistributed derivative work must credit Binance Vision and stay under CC BY-NC-SA 4.0 (clause 4.7).

## Binance API

- **Source:** public REST endpoints (`fapi.binance.com`) and WebSocket streams (`fstream.binance.com`).
- **Terms:** [Binance API Market Data Terms](https://bin.bnbstatic.com/static/cms/cg08ou2ak0tn7mcplvfg/file/357e770240217327e18cb0709bffb5012253c00efaa7b52eb96add4d2fdb99c9.pdf),
  version 1.0, last updated 2026-12-04. The Binance Vision FAQ (question 1) says these terms govern data
  obtained through "covered public REST API endpoints or WebSocket streams".
- **Restrictions:**
  - The datasets are provided under CC BY-NC-SA 4.0 (clause 3.1). Commercial use needs a separate written licence
    from Binance (clause 3.4).
  - Data derived from the datasets is governed by the same terms (clause 2.4).
  - The datasets may not be hosted, sold or sub-licensed (clause 4.3).
  - A redistributed derivative work must credit Binance and stay under CC BY-NC-SA 4.0 (clause 4.5).

## Tardis

- **Source:** the Tardis.dev HTTP API (`api.tardis.dev`) and downloadable CSV files (`datasets.tardis.dev`), for the
  `binance-futures` feed. Tardis.dev offers the first day of each month
  [without an API key](https://docs.tardis.dev/api/http-api-reference).
- **Terms:** [Tardis.dev Terms of Service](https://docs.tardis.dev/legal/terms-of-service), last modified 2026-10-28.
  The licence agreement in them also covers sample and trial data.
- **Restrictions:**
  - The data, and manipulated data made from it, may not be redistributed, resold or sub-licensed except as the
    agreement allows (clause 9.2).
  - What the agreement defines as "Derived Data" may be shared in "charts, statistics, research reports, academic
    papers and similar work", but not in a dataset, data feed, API, or analytics, charting or backtesting platform
    (clause 9.3(1)). Clause 9.3(2) separately covers data aggregated over at least 10 minutes.
  - The data may not be used to train or improve a foundation model offered to others, and models trained on it may
    not be published (clause 9.5).
  - Coinbase data is separate: clause 23.1 forbids passing on Coinbase data or works derived from it. A keyword search
    finds no mention of Coinbase in the documents below that name Tardis.

## Which document names which source

This table covers Binance and Tardis only. Other names found in the documents are under
[Not confirmed](#not-confirmed); that list may be incomplete. The table comes from a keyword search, so it shows which sources a document names. Naming a
source does not prove that its data was used.

| Document | Binance | Tardis |
|---|---|---|
| [`EVIDENCE.md`](./EVIDENCE.md) | Yes; Vision or API could not be confirmed | No |
| [`MIGRATION.md`](./MIGRATION.md) | No | Yes |
| [`microstructure/m2h.md`](./microstructure/m2h.md) | Yes; Vision or API could not be confirmed | Yes: API and CSV files |
| [`rejected-studies/intraday.md`](./rejected-studies/intraday.md) | Yes; Vision or API could not be confirmed | No |
| [`rejected-studies/market-regime.md`](./rejected-studies/market-regime.md) | Yes: Vision and API (REST) | No |
| [`rejected-studies/microstructure.md`](./rejected-studies/microstructure.md) | Yes: API (WebSocket) | Yes |
| [`rejected-studies/trade-plan-4h.md`](./rejected-studies/trade-plan-4h.md) | Yes; Vision or API could not be confirmed | No |

## Not confirmed

- Whether the statistics in these documents count as derivative works. The Binance Vision FAQ (question 16) says that
  whether an output is an adaptation "requires assessment".
- Which version of each provider's terms applied when the data was downloaded. The documents were first committed on
  2026-09-06, before the current version of all three.
- Whether Binance's own terms also apply to Binance market data obtained through Tardis.
- The [Binance Terms of Use](https://www.binance.com/en/about-legal/terms), which both sets of Binance terms refer to,
  could not be read: the page returned no content.
- Whether the API Market Data Terms linked above are the latest version. The developer site returned no content either.
- Whether the API Market Data Terms cover the futures endpoints listed above. Clause 2.1 says the
  datasets are made available through the developer documentation site, "including but not limited to" the spot REST
  market data page "and associated endpoints". It does not name `fapi.binance.com` or `fstream.binance.com`.
- Other providers and platforms. The documents mention the names below. Whether they use data from them was not
  confirmed, and the terms of these providers were not checked. The list comes from a keyword search and may be
  incomplete. Some names may be there for another reason: TradingView may only be mentioned as a platform, FTX only as
  an event, and arXiv and SSRN only in citations.
  - `MIGRATION.md`: Glassnode, TradingView.
  - `rejected-studies/intraday.md`: Bitfinex, Bitstamp, CME, Coinbase, Kraken, TradingView.
  - `rejected-studies/market-regime.md`: Amberdata, arXiv, CFTC, CoinGlass, CryptoQuant, FTX, Glassnode, Kaiko, SSRN,
    TradingView.
  - `rejected-studies/microstructure.md`: TradingView.
  - `rejected-studies/trade-plan-4h.md`: TradingView.
