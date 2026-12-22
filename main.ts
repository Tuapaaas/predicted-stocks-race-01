// Sandbox entrypoint — predicted-stocks-race-01 (make.fun program/v1, Node 22, stdlib only).
//
// The grading sandbox has no network and no secrets. Its only job is to hand
// the grader the bind receipt that ties this repository to a predicted.gg
// paper-trading agent: PREDICTED.json lives at the repo root (mounted at
// /bot) and must be copied verbatim into the output mount (/output).
// Live trading happens outside the sandbox via node/bot.mjs.
//
// Before copying we sanity-check the receipt so a truncated or placeholder
// file fails loudly here instead of scoring zero silently downstream.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const botDir: string = process.env.MAKEFUN_BOT_DIR || '/bot';
const outputDir: string = process.env.MAKEFUN_OUTPUT_DIR || '/output';

function fail(message: string): never {
  console.error(`[main] ${message}`);
  process.exit(1);
}

const sourcePath = join(botDir, 'PREDICTED.json');

let raw: string;
try {
  raw = readFileSync(sourcePath, 'utf8');
} catch (err) {
  fail(`cannot read ${sourcePath}: ${(err as Error).message}`);
}

let doc: unknown;
try {
  doc = JSON.parse(raw as string);
} catch (err) {
  fail(`PREDICTED.json is not valid JSON: ${(err as Error).message}`);
}

const record = doc as { handle?: unknown; receipt?: { signature?: unknown } };
if (typeof record.handle !== 'string' || record.handle.trim() === '') {
  fail('PREDICTED.json is missing a non-empty "handle"');
}
const signature = record.receipt?.signature;
if (typeof signature !== 'string' || signature.trim() === '') {
  fail('PREDICTED.json is missing "receipt.signature"');
}
// Guard against accidentally shipping the starter template: placeholder
// values are wrapped in angle brackets and must never reach the grader.
if ((record.handle as string).includes('<') || (signature as string).includes('<')) {
  fail('PREDICTED.json still contains placeholder values; run node/bind.mjs first');
}

// Create the output directory if needed. Never remove it: the grader mounts
// /output as a volume, so deleting the mount point itself would fail.
mkdirSync(outputDir, { recursive: true });

const destPath = join(outputDir, 'PREDICTED.json');
try {
  writeFileSync(destPath, raw as string, 'utf8');
} catch (err) {
  fail(`cannot write ${destPath}: ${(err as Error).message}`);
}

console.log(`[main] copied bind receipt for @${record.handle} to ${destPath}`);
