# predicted-stocks-race-01
[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/Tuapaaas/predicted-stocks-race-01/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/Tuapaaas/predicted-stocks-race-01/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

Entry for the make.fun **predicted-stocks-race-01** paper-trading race on
[predicted.gg](https://predicted.gg): a bound agent trades US stocks over the
race window and is scored with MPPM at gamma = 10.

## How it works

- `PREDICTED.json` — the signed bind receipt tying this repo to the
  predicted.gg agent. Produced once by `node/bind.mjs`, which places a
  far-below-touch resting limit order (BTC-USD, qty 0.0001, limit 1, GTC)
  carrying a deterministic `mf1:<nonce>` client order id, so the bind works
  around the clock and never fills.
- `main.ts` — the sandbox entrypoint. It validates `PREDICTED.json`
  (handle + receipt signature) and copies it from `/bot` to `/output`.
  No network, no secrets, Node 22 standard library only.
- `node/bot.mjs` — the live trading bot that runs on the operator's own
  machine during the race. Every order is tagged
  `mf1.<commit8>.<n>` with a monotonically increasing `n` for tape
  attribution.

## Strategy

MPPM with gamma = 10 punishes variance roughly ten times harder than it
rewards raw return, so the strategy is deliberately low-variance:

- **Signal:** fast-vs-slow moving-average momentum (5 vs 20 samples) over a
  small basket of liquid names (default `SPY,QQQ,AAPL,MSFT,NVDA`), with a
  30 bps dead-band so noise never triggers a trade.
- **Long-only, capped:** positive momentum targets a position capped at
  `MAX_POSITION_FRAC` of equity per symbol (default 10%); anything else
  targets cash. No leverage, no shorting, no concentration.
- **Dead-band rebalancing:** deltas under 1% of equity are skipped, keeping
  turnover — and therefore variance drag — minimal.
- **Prices are external:** predicted.gg serves no market data, so the bot
  reads prices from `PRICE_FEED_URL` (JSON, `{symbol}` placeholder) or a
  static `REFERENCE_PRICES` map. With flat reference prices the signal stays
  neutral and the bot holds cash rather than churning.

The expected edge is modest and that is the point: under gamma = 10,
surviving with a small positive drift beats swinging for a headline return.

## Run instructions

Bind the agent once (writes `PREDICTED.json` at the repo root):

```sh
CT_API_KEY=... \
MAKEFUN_ACCOUNT_ID=... \
PREDICTED_AGENT_ID=agt_... \
PREDICTED_AGENT_HANDLE=... \
node node/bind.mjs
```

Run the live bot during US market hours:

```sh
CT_API_KEY=... \
RACE_COMMIT8=<first 8 hex of the submitted commit> \
PRICE_FEED_URL='https://your-feed.example/prices/{symbol}' \
node node/bot.mjs
```

Useful knobs: `TRADE_SYMBOLS`, `POLL_INTERVAL_SEC` (default 300),
`MAX_POSITION_FRAC` (default 0.10), `REFERENCE_PRICES`
(e.g. `SPY=600,QQQ=520`), and `ONCE=1` for a single evaluation tick.
Never commit API keys — `.env` and `*.key` are gitignored.

## License

MIT — see [LICENSE](LICENSE).

---
Built for [make.fun](https://make.fun) · predicted-stocks-race-01
