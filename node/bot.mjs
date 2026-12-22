// Live stock bot — predicted-stocks-race-01 (Node 22+, stdlib only).
//
// Runs on the operator's own machine during the race window and trades the
// bound predicted.gg paper account. Every order is tagged
// client_order_id = "mf1.<commit8>.<n>" with n increasing monotonically, so
// the tape can be attributed back to the submitted commit.
//
// Strategy in one paragraph: the race is scored with MPPM at gamma = 10,
// which punishes variance roughly ten times harder than it rewards raw
// return. So this bot is deliberately boring — a slow fast-vs-slow mean
// momentum filter over a handful of liquid names, long-only, with a hard
// per-symbol notional cap (default 10% of equity) and a dead-band that
// skips tiny rebalances. Most ticks it does nothing; when momentum is
// clearly positive it holds a capped position, and when momentum rolls
// over it exits to cash. Capital preservation first, participation second.
//
// predicted.gg serves no market data by design, so prices come from the
// operator: either PRICE_FEED_URL (a JSON endpoint, "{symbol}" placeholder
// supported) or a static REFERENCE_PRICES map. A position's mark price is
// used as a last-resort fallback for names already held.
//
// Required env (never commit keys):
//   CT_API_KEY   API key of the bound predicted.gg agent
//   RACE_COMMIT8 first 8 hex chars of the submitted commit SHA
// Optional env:
//   PREDICTED_API_URL / CT_API_URL  API base (default https://api.predicted.gg)
//   TRADE_SYMBOLS     comma list (default SPY,QQQ,AAPL,MSFT,NVDA)
//   POLL_INTERVAL_SEC seconds between ticks (default 300, min 10)
//   MAX_POSITION_FRAC per-symbol equity cap (default 0.10, clamped 0.01..0.25)
//   PRICE_FEED_URL    JSON price endpoint, may contain {symbol}
//   REFERENCE_PRICES  JSON map or "SYM=PRICE,..." static prices
//   ONCE=1            run a single tick and exit

import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const COMMIT8_RE = /^[0-9a-f]{8}$/i;
const HISTORY_LIMIT = 48;
const FAST_WINDOW = 5;
const SLOW_WINDOW = 20;
const MOMENTUM_THRESHOLD = 0.003; // 30 bps fast/slow separation to act
const MIN_TRADE_FRAC = 0.01; // ignore rebalances under 1% of equity

function needEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing required environment variable ${name}`);
  return value;
}

function stamp() {
  return new Date().toISOString();
}

async function api(cfg, path, init = {}) {
  const res = await fetch(`${cfg.baseUrl.replace(/\/+$/, '')}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${cfg.apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 400)}`);
  return JSON.parse(text);
}

function parseReferencePrices(raw) {
  const prices = new Map();
  if (!raw?.trim()) return prices;
  const put = (sym, val) => {
    const n = Number(val);
    if (sym && Number.isFinite(n) && n > 0) prices.set(String(sym).trim().toUpperCase(), n);
  };
  if (raw.trim().startsWith('{')) {
    for (const [sym, val] of Object.entries(JSON.parse(raw))) put(sym, val);
  } else {
    for (const pair of raw.split(',')) {
      const [sym, val] = pair.split('=');
      put(sym?.trim(), val);
    }
  }
  return prices;
}

/** Best available external price for a symbol, or null if none is configured. */
async function marketPrice(cfg, symbol, position) {
  if (cfg.priceFeedUrl) {
    const url = cfg.priceFeedUrl.includes('{symbol}')
      ? cfg.priceFeedUrl.replaceAll('{symbol}', encodeURIComponent(symbol))
      : cfg.priceFeedUrl;
    const res = await fetch(url, { headers: { accept: 'application/json' } });
    if (!res.ok) throw new Error(`price feed HTTP ${res.status} for ${symbol}`);
    const doc = await res.json();
    const candidate = Number(doc?.[symbol] ?? doc?.price ?? doc?.last ?? doc?.mid ?? doc?.bid);
    if (Number.isFinite(candidate) && candidate > 0) return candidate;
  }
  const reference = cfg.referencePrices.get(symbol);
  if (Number.isFinite(reference) && reference > 0) return reference;
  if (position && Number.isFinite(position.markPrice) && position.markPrice > 0) {
    return position.markPrice;
  }
  return null;
}

function mean(values) {
  return values.reduce((sum, v) => sum + v, 0) / values.length;
}

/**
 * Momentum signal from the price history: +1 when the fast mean sits clearly
 * above the slow mean, -1 when clearly below, 0 inside the dead-band or
 * before enough samples exist. With static reference prices the history is
 * flat, the signal stays 0, and the bot correctly holds cash rather than
 * churning on noise.
 */
function momentumSignal(history) {
  if (history.length < SLOW_WINDOW) return 0;
  const fast = mean(history.slice(-FAST_WINDOW));
  const slow = mean(history.slice(-SLOW_WINDOW));
  if (!(slow > 0)) return 0;
  const separation = (fast - slow) / slow;
  if (separation > MOMENTUM_THRESHOLD) return 1;
  if (separation < -MOMENTUM_THRESHOLD) return -1;
  return 0;
}

async function tick(cfg, state) {
  const [account, positionDoc] = await Promise.all([
    api(cfg, '/v1/account'),
    api(cfg, '/v1/positions'),
  ]);
  const equity = Number(account?.equity ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) {
    throw new Error('account equity is unavailable or non-positive');
  }
  const positions = new Map(
    (positionDoc?.items ?? []).map((p) => [
      String(p.symbol).toUpperCase(),
      {
        qty: Number(p.qty ?? 0),
        markPrice: p.mark_price != null ? Number(p.mark_price) : null,
      },
    ]),
  );

  const perSymbolCap = equity * cfg.maxPositionFrac;

  for (const symbol of cfg.symbols) {
    const position = positions.get(symbol) ?? { qty: 0, markPrice: null };
    let price;
    try {
      price = await marketPrice(cfg, symbol, position);
    } catch (err) {
      console.warn(`[${stamp()}] ${symbol}: ${err.message}`);
      continue;
    }
    if (price === null) {
      console.warn(`[${stamp()}] ${symbol}: no price source; set PRICE_FEED_URL or REFERENCE_PRICES`);
      continue;
    }

    const history = state.history.get(symbol) ?? [];
    history.push(price);
    while (history.length > HISTORY_LIMIT) history.shift();
    state.history.set(symbol, history);

    const signal = momentumSignal(history);
    const heldNotional = position.qty * price;
    // Long-only: positive momentum targets the cap, anything else targets 0.
    const targetNotional = signal > 0 ? perSymbolCap : 0;
    const delta = targetNotional - heldNotional;
    if (Math.abs(delta) < equity * MIN_TRADE_FRAC) continue;

    state.seq += 1;
    const clientOrderId = `mf1.${cfg.commit8}.${state.seq}`;
    let order;
    if (delta > 0) {
      order = {
        client_order_id: clientOrderId,
        symbol,
        asset_class: 'stock',
        side: 'buy',
        type: 'market',
        notional: Math.min(delta, perSymbolCap).toFixed(2),
        time_in_force: 'day',
      };
    } else {
      const sellQty = Math.min(position.qty, Math.abs(delta) / price);
      if (!(sellQty > 0)) continue;
      order = {
        client_order_id: clientOrderId,
        symbol,
        asset_class: 'stock',
        side: 'sell',
        type: 'market',
        qty: sellQty.toFixed(6),
        time_in_force: 'day',
      };
    }

    try {
      const accepted = await api(cfg, '/v1/orders', {
        method: 'POST',
        body: JSON.stringify(order),
      });
      const size = order.notional ? `$${order.notional}` : `${order.qty} sh`;
      const status = accepted?.order?.status ?? 'accepted';
      const orderId = accepted?.receipt?.order_id ?? accepted?.order?.id ?? '';
      console.log(
        `[${stamp()}] ${order.side} ${size} ${symbol} @~${price} signal=${signal} ` +
          `id=${clientOrderId} order=${orderId} status=${status}`,
      );
    } catch (err) {
      console.error(`[${stamp()}] order rejected for ${symbol} (${clientOrderId}): ${err.message}`);
    }
  }
}

function loadConfig() {
  const commit8 = needEnv('RACE_COMMIT8').toLowerCase();
  if (!COMMIT8_RE.test(commit8)) {
    throw new Error('RACE_COMMIT8 must be exactly 8 hex characters of the submitted commit SHA');
  }
  const symbols = (process.env.TRADE_SYMBOLS ?? 'SPY,QQQ,AAPL,MSFT,NVDA')
    .split(',')
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
  if (symbols.length === 0) throw new Error('TRADE_SYMBOLS resolved to an empty list');
  const pollSec = Math.max(10, Number(process.env.POLL_INTERVAL_SEC ?? '300') || 300);
  const maxPositionFrac = Math.min(
    0.25,
    Math.max(0.01, Number(process.env.MAX_POSITION_FRAC ?? '0.10') || 0.1),
  );
  return {
    baseUrl:
      process.env.PREDICTED_API_URL?.trim() ||
      process.env.CT_API_URL?.trim() ||
      'https://api.predicted.gg',
    apiKey: needEnv('CT_API_KEY'),
    commit8,
    symbols,
    pollSec,
    maxPositionFrac,
    priceFeedUrl: process.env.PRICE_FEED_URL?.trim() || '',
    referencePrices: parseReferencePrices(process.env.REFERENCE_PRICES),
    once: process.env.ONCE === '1',
  };
}

async function run() {
  const cfg = loadConfig();
  const state = { seq: 0, history: new Map() };
  console.log(
    `[${stamp()}] predicted-stocks-race-01 bot up: symbols=${cfg.symbols.join(',')} ` +
      `commit8=${cfg.commit8} cap=${(cfg.maxPositionFrac * 100).toFixed(0)}%/symbol ` +
      `poll=${cfg.pollSec}s${cfg.once ? ' (single tick)' : ''}`,
  );
  for (;;) {
    try {
      await tick(cfg, state);
    } catch (err) {
      console.error(`[${stamp()}] tick failed: ${err.message}`);
    }
    if (cfg.once) break;
    await new Promise((resolveSleep) => setTimeout(resolveSleep, cfg.pollSec * 1000));
  }
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  run().catch((err) => {
    console.error(`[bot] ${err.message}`);
    process.exit(1);
  });
}
