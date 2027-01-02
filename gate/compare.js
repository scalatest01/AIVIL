#!/usr/bin/env node
// Proof that nothing went around the gate: every order the service itself
// received must have its own AIVIL approval. Run by the owner, never the agent.
//
//   AIVIL_ADMIN_KEY=aivil_... node compare.js orders.jsonl shop [since]
//
// orders.jsonl: one JSON object per line, as exported from the service: the
// fields that were sent to it, and "at" (the time it received them) if known.
// Exit code: 0 all covered, 1 something is not, 2 it could not be checked.
const fs = require("fs");
const { isDeepStrictEqual } = require("util");

const CLOCKS = 60000; // how far the service's clock may differ from AIVIL's
const cannot = (why) => { process.stderr.write(`compare: ${why}\n`); process.exit(2); };

const [file, service, sinceArg] = process.argv.slice(2);
const key = process.env.AIVIL_ADMIN_KEY;
if (!file || !service || !key) cannot("usage: AIVIL_ADMIN_KEY=... node compare.js <orders.jsonl> <service> [since]");
const API = (process.env.AIVIL_URL || "https://api.aivildev.com").replace(/\/+$/, "");
if (!/^https:\/\//.test(API) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(API)) cannot("AIVIL_URL must be https");
const since = new Date(sinceArg || Date.now() - 30 * 86400000);
if (Number.isNaN(since.getTime())) cannot("since must be a date");

// The body inside a description such as: POST /s/shop/orders {"item":"box"}
const bodyOf = (description) => {
  for (let i = description.indexOf(" {"); i >= 0; i = description.indexOf(" {", i + 1)) {
    try { return JSON.parse(description.slice(i + 1)); } catch { /* not the start of the body */ }
  }
  return null;
};

(async () => {
  let orders;
  try {
    orders = fs.readFileSync(file, "utf8").split("\n").filter((line) => line.trim()).map((line) => JSON.parse(line));
  } catch (e) { cannot(`cannot read ${file}: ${e.message}`); }
  if (orders.some((o) => !o || typeof o !== "object" || !Object.keys(o).some((k) => k !== "at"))) cannot("every line must be an object with the fields that were sent");

  const res = await fetch(`${API}/audit/approved?since=${encodeURIComponent(since.toISOString())}`,
    { redirect: "error", signal: AbortSignal.timeout(30000), headers: { Authorization: `Bearer ${key}` } }).catch((e) => cannot(e.message));
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success !== true) cannot(data.error || `AIVIL answered ${res.status}`);
  if (data.complete !== true) cannot("too many approvals to read at once: give a later 'since' date");

  const free = data.approved.filter((a) => a.type === `${service}.write`)
    .map((a) => ({ ...a, body: bodyOf(a.description) })).filter((a) => a.body)
    .sort((a, b) => a.at.localeCompare(b.at));
  const checked = orders.filter((o) => !o.at || new Date(o.at) >= since).sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const uncovered = checked.filter((order) => {
    const { at, ...fields } = order;
    const i = free.findIndex((a) => Object.entries(fields).every(([k, v]) => isDeepStrictEqual(a.body[k], v))
      && (!at || new Date(a.at).getTime() <= new Date(at).getTime() + CLOCKS));
    if (i >= 0) free.splice(i, 1);
    return i < 0;
  });
  for (const order of uncovered) process.stdout.write(`NOT APPROVED: ${JSON.stringify(order)}\n`);
  process.stdout.write(`${checked.length} orders checked since ${since.toISOString()}: ${checked.length - uncovered.length} have an approval, ${uncovered.length} do not.\n`);
  process.exitCode = uncovered.length ? 1 : 0;
})();
