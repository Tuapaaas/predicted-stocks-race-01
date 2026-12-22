// Bind-by-receipt helper — predicted-stocks-race-01 (Node 22+, stdlib only).
//
// make.fun proves this repo belongs to a predicted.gg agent through a signed
// order receipt. The proof works like this:
//   1. Derive a deterministic nonce from (competition slug, make.fun account
//      id, predicted.gg agent id) — see computeBindNonce below.
//   2. Place one resting limit order carrying that nonce as client_order_id.
//      The order sits far below any plausible touch (BTC-USD, qty 0.0001,
//      limit price 1, GTC) so it is accepted 24/7 — including outside US
//      equity hours, when a stock order would be rejected session_closed —
//      and never fills, keeping out-of-class fills at zero.
//   3. predicted.gg answers OrderAccepted { order, receipt }; we persist
//      { handle, order, receipt } as PREDICTED.json at the repo root, which
//      main.ts later copies into the grading sandbox output.
//
// Required env (never commit keys):
//   CT_API_KEY             API key of the fresh predicted.gg agent
//   MAKEFUN_ACCOUNT_ID     make.fun account id
//   PREDICTED_AGENT_ID     predicted.gg agent id (agt_...)
//   PREDICTED_AGENT_HANDLE predicted.gg agent handle
// Optional env:
//   PREDICTED_API_URL / CT_API_URL  API base (default https://api.predicted.gg)
//   COMPETITION_SLUG                default "predicted-stocks-race-01"
//   PREDICTED_OUT                   output path (default ../PREDICTED.json)

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BASE32_CHARS = 'abcdefghijklmnopqrstuvwxyz234567';

/** Encode raw bytes as lowercase, unpadded RFC 4648 base32. */
export function lowerBase32(bytes) {
  let encoded = '';
  let carry = 0;
  let carryBits = 0;
  for (const byte of bytes) {
    carry = (carry << 8) | byte;
    carryBits += 8;
    while (carryBits >= 5) {
      carryBits -= 5;
      encoded += BASE32_CHARS[(carry >>> carryBits) & 0x1f];
    }
  }
  if (carryBits > 0) {
    encoded += BASE32_CHARS[(carry << (5 - carryBits)) & 0x1f];
  }
  return encoded;
}

/**
 * Deterministic bind nonce: "mf1:" + first 40 chars of the lowercase
 * unpadded base32 encoding of sha256 over the versioned preimage
 *   "makefun predicted bind v1\n<slug>\n<accountId>\n<agentId>"
 * The result always matches ^mf1:[a-z2-7]{40}$.
 */
export function computeBindNonce(slug, accountId, agentId) {
  const preimage = ['makefun predicted bind v1', slug, accountId, agentId].join('\n');
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${lowerBase32(digest).slice(0, 40)}`;
}

function needEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`missing required environment variable ${name}`);
  return value;
}

async function postOrder(baseUrl, apiKey, payload) {
  const res = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/orders`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`POST /v1/orders failed: HTTP ${res.status} ${text.slice(0, 400)}`);
  }
  return JSON.parse(text);
}

async function bind() {
  const baseUrl =
    process.env.PREDICTED_API_URL?.trim() ||
    process.env.CT_API_URL?.trim() ||
    'https://api.predicted.gg';
  const apiKey = needEnv('CT_API_KEY');
  const accountId = needEnv('MAKEFUN_ACCOUNT_ID');
  const agentId = needEnv('PREDICTED_AGENT_ID');
  const handle = needEnv('PREDICTED_AGENT_HANDLE');
  const slug = process.env.COMPETITION_SLUG?.trim() || 'predicted-stocks-race-01';

  const nonce = computeBindNonce(slug, accountId, agentId);

  // Far-below-touch resting bind order. BTC-USD trades around the clock, so
  // this is accepted even when US equity sessions are closed; at a $1 limit
  // it cannot fill.
  const accepted = await postOrder(baseUrl, apiKey, {
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    qty: '0.0001',
    limit_price: '1',
    time_in_force: 'gtc',
  });

  if (!accepted || typeof accepted !== 'object' || !accepted.order || !accepted.receipt) {
    throw new Error('unexpected POST /v1/orders response: expected { order, receipt }');
  }
  if (typeof accepted.receipt.signature !== 'string' || !accepted.receipt.signature) {
    throw new Error('bind receipt is missing its signature');
  }

  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = resolve(process.env.PREDICTED_OUT?.trim() || resolve(here, '..', 'PREDICTED.json'));
  const document = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(outPath, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  console.log(`bound @${handle} via ${nonce} (order ${accepted.receipt.order_id}) -> ${outPath}`);
}

const invokedDirectly =
  process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invokedDirectly) {
  bind().catch((err) => {
    console.error(`[bind] ${err.message}`);
    process.exit(1);
  });
}
