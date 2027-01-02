#!/usr/bin/env node
// AIVIL Gate: an MCP server that sits in front of another MCP server. The agent
// sees that server's tools, but a call reaches it only after AIVIL approves it.
// Anything that is not a clear approval is not forwarded.
//
//   AIVIL_API_KEY=<agent key> AIVIL_AGENT_ID=AGT-... node gate.js gate.json
const fs = require("fs");
const path = require("path");
const readline = require("readline");
const { spawn } = require("child_process");

const CHECK = "aivil_check";
const MAX_DESCRIPTION = 2000;
const TIMEOUT_MS = 30000;

const stop = (why) => { process.stderr.write(`aivil-gate: ${why}\n`); process.exit(1); };

const { AIVIL_API_KEY: KEY, AIVIL_AGENT_ID: AGENT } = process.env;
const API = (process.env.AIVIL_URL || "https://api.aivildev.com").replace(/\/+$/, "");
const configPath = process.argv[2];
if (!KEY || !AGENT) stop("set AIVIL_API_KEY (the agent's key) and AIVIL_AGENT_ID");
if (!configPath) stop("usage: node gate.js <config.json>");
if (!/^https:\/\//.test(API) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(API)) stop("AIVIL_URL must be https");

let config;
try { config = JSON.parse(fs.readFileSync(configPath, "utf8")); } catch (e) { stop(`cannot read ${configPath}: ${e.message}`); }
if (!config.upstream?.command) stop("the config needs upstream.command");
const configDir = path.dirname(path.resolve(configPath));
const statePath = path.resolve(configDir, config.state || "gate-state.json");

// ─── Calls waiting for the owner ─────────────────────────────────────────────
// Only the tool and its arguments are kept. The claim is rebuilt from them, so
// AIVIL refuses it if they were edited after the owner approved.
let waiting = {};
try { waiting = JSON.parse(fs.readFileSync(statePath, "utf8")); } catch (e) { if (e.code !== "ENOENT") stop(`cannot read ${statePath}: ${e.message}`); }
const save = () => fs.writeFileSync(statePath, JSON.stringify(waiting, null, 2));

// ─── The protected server ────────────────────────────────────────────────────
// It never sees the AIVIL key.
const upstreamEnv = { ...process.env, ...config.upstream.env };
delete upstreamEnv.AIVIL_API_KEY;
delete upstreamEnv.AIVIL_AGENT_ID;
const upstream = spawn(config.upstream.command, config.upstream.args || [], {
  cwd: configDir, env: upstreamEnv, stdio: ["pipe", "pipe", "inherit"],
});
upstream.on("error", (e) => stop(`cannot start the protected server: ${e.message}`));
upstream.on("exit", (code) => stop(`the protected server stopped (code ${code})`));
upstream.stdin.on("error", () => {});

let nextId = 1;
const pending = new Map();
const toUpstream = (msg) => upstream.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
readline.createInterface({ input: upstream.stdout }).on("line", (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.method) {
    // It may not ask the agent for anything through the gate.
    if (msg.id !== undefined) toUpstream({ id: msg.id, error: { code: -32601, message: "Not supported by the gate" } });
    return;
  }
  const waiter = pending.get(msg.id);
  if (!waiter) return;
  pending.delete(msg.id);
  clearTimeout(waiter.timer);
  if (msg.error) waiter.reject(new Error(msg.error.message || "the protected server refused the call"));
  else waiter.resolve(msg.result);
});
const request = (method, params) => new Promise((resolve, reject) => {
  const id = nextId++;
  const timer = setTimeout(() => { pending.delete(id); reject(new Error("the protected server did not answer")); }, TIMEOUT_MS);
  pending.set(id, { resolve, reject, timer });
  toUpstream({ id, method, params });
});

const ready = (async () => {
  await request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "aivil-gate", version: "0.1.0" } });
  toUpstream({ method: "notifications/initialized" });
  const tools = [];
  let cursor;
  do {
    const page = await request("tools/list", cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  if (tools.some((t) => t.name === CHECK)) throw new Error(`the protected server already has a tool called ${CHECK}`);
  return tools;
})();
ready.catch((e) => stop(e.message));

// ─── AIVIL ───────────────────────────────────────────────────────────────────
const aivil = async (method, route, body) => {
  const res = await fetch(`${API}/agents/${encodeURIComponent(AGENT)}${route}`, {
    method, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.success !== true) throw new Error(data.error || `AIVIL answered ${res.status}`);
  return data;
};

const sorted = (v) => Array.isArray(v) ? v.map(sorted)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]))
  : v;

const hostOf = (text) => {
  if (/^https?:\/\//i.test(text)) return new URL(text).hostname.toLowerCase();
  const email = /^[^<>@]*<?[^<>@\s]+@([a-z0-9.-]+)>?$/i.exec(text);
  if (email) return email[1].toLowerCase();
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(text)) return text.toLowerCase();
  throw new Error(`cannot tell which website "${text.slice(0, 60)}" belongs to`);
};

// What AIVIL is asked about. Everything the tool will receive is in the
// description, so the owner approves exactly what runs.
const actionFor = (tool, args) => {
  const rule = config.tools?.[tool] || {};
  const hosts = new Set([rule.domainFrom || []].flat()
    .flatMap((name) => [args[name] ?? []].flat())
    .flatMap((value) => String(value).split(/[,;]/)).map((v) => v.trim()).filter(Boolean)
    .map(hostOf));
  if (hosts.size > 1) throw new Error("send to one website or mail domain at a time");
  const amount = rule.amountFrom ? args[rule.amountFrom] : 0;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) throw new Error(`${rule.amountFrom} must be a number`);
  const description = `${tool} ${JSON.stringify(sorted(args))}`;
  if (description.length > MAX_DESCRIPTION) {
    throw new Error(`this call is too long to show the owner in full (${description.length} of ${MAX_DESCRIPTION} characters): shorten it`);
  }
  return { type: (rule.type || tool).slice(0, 64), amount, domain: [...hosts][0] || "", description };
};

const say = (text, isError = false) => ({ content: [{ type: "text", text }], ...(isError && { isError: true }) });
const notDone = (why) => say(`NOT done. ${why}`, true);
const forward = (tool, args) => request("tools/call", { name: tool, arguments: args });

const guarded = async (tool, args) => {
  let verdict;
  try {
    verdict = (await aivil("POST", "/audit", { action: actionFor(tool, args) })).verdict;
  } catch (e) {
    return notDone(`AIVIL gave no approval: ${e.message}`);
  }
  if (verdict?.status === "APPROVED" && !verdict.demo && verdict.agent_id === AGENT && !verdict.flags?.includes("NEEDS_SIGNOFF")) {
    return forward(tool, args);
  }
  if (verdict?.status === "ESCALATE" && verdict.approval_id) {
    waiting[verdict.approval_id] = { tool, args };
    save();
    return say(`WAITING, not done. The owner must approve this first (${verdict.reason}). ` +
      `Ask them to approve it in the AIVIL dashboard, then call ${CHECK} with approval_id "${verdict.approval_id}".`);
  }
  return notDone(`AIVIL answered ${verdict?.status || "nothing"}: ${verdict?.reason || "no reason given"}`);
};

const check = async ({ approval_id: id }) => {
  const held = typeof id === "string" && Object.hasOwn(waiting, id) ? waiting[id] : null;
  if (!held) return notDone("The gate has nothing waiting under that approval_id.");
  const route = `/approvals/${encodeURIComponent(id)}`;
  let action;
  try {
    const { approval } = await aivil("GET", route);
    if (approval.status === "pending") return say("WAITING, not done. The owner has not answered yet.");
    if (approval.status !== "approved") {
      delete waiting[id]; save();
      return notDone(`The request is ${approval.status}.`);
    }
    action = actionFor(held.tool, held.args);
    const claim = await aivil("POST", `${route}/claim`, { action });
    if (claim.claimed !== true || claim.approval_id !== id) throw new Error("AIVIL did not confirm the claim");
  } catch (e) {
    return notDone(e.message);
  }
  // Forgotten before it runs: one approval, at most one attempt.
  delete waiting[id]; save();
  const report = (outcome) => aivil("POST", `${route}/result`, { outcome })
    .catch((e) => process.stderr.write(`aivil-gate: could not report ${id}: ${e.message}\n`));
  let result;
  try {
    result = await forward(held.tool, held.args);
  } catch (e) {
    return say(`UNKNOWN. The approved call was started but gave no answer (${e.message}). Check before trying again.`, true);
  }
  await report(result.isError ? "failed" : "executed");
  return result;
};

const CHECK_TOOL = {
  name: CHECK,
  description: "Run a call that was WAITING for the owner, once they have approved it. Wait at least 10 seconds between checks.",
  inputSchema: { type: "object", properties: { approval_id: { type: "string" } }, required: ["approval_id"], additionalProperties: false },
};

// ─── The agent's side ────────────────────────────────────────────────────────
const handle = async ({ method, params }) => {
  if (method === "initialize") {
    return { protocolVersion: params?.protocolVersion || "2025-06-18", capabilities: { tools: {} },
      serverInfo: { name: "aivil-gate", version: "0.1.0" } };
  }
  if (method === "ping") return {};
  if (method === "tools/list") return { tools: [...await ready, CHECK_TOOL] };
  if (method === "tools/call") {
    const args = params?.arguments ?? {};
    if (params?.name === CHECK) return check(args);
    if (!(await ready).some((t) => t.name === params?.name)) return notDone("No such tool.");
    return guarded(params.name, args);
  }
  // Nothing else is passed through, so nothing goes around the check.
  throw Object.assign(new Error("Method not found"), { code: -32601 });
};

const reply = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n");
const agentSide = readline.createInterface({ input: process.stdin });
agentSide.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id === undefined || !msg.method) return;
  try {
    reply({ id: msg.id, result: await handle(msg) });
  } catch (e) {
    reply({ id: msg.id, error: { code: e.code || -32603, message: e.message } });
  }
});
agentSide.on("close", () => { upstream.removeAllListeners("exit"); upstream.kill(); process.exit(0); });
