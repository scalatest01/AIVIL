#!/usr/bin/env node
// AIVIL Web Gate: agents send their web requests here, and AIVIL is asked first.
//
//   Connected services: /s/<name>/<path>. The gate holds the service's key, the
//   full request is checked, and an escalated one waits for the owner.
//   Any other website: closed, unless the config says "websites": true. Then the
//   gate works as an HTTP proxy and sees only the site, so what an agent sends to
//   an allowed site is not checked.
//
// Each agent signs in with its own id and agent key (Basic authentication).
//
//   node web-gate.js web-gate.json
const fs = require("fs");
const path = require("path");
const http = require("http");
const net = require("net");
const dns = require("dns").promises;

const MAX_DESCRIPTION = 2000;
const MAX_BODY = 64 * 1024;
const TIMEOUT_MS = 30000;

const stop = (why) => { process.stderr.write(`aivil-web-gate: ${why}\n`); process.exit(1); };
const configPath = process.argv[2];
if (!configPath) stop("usage: node web-gate.js <config.json>");
let config;
try { config = JSON.parse(fs.readFileSync(configPath, "utf8")); } catch (e) { stop(`cannot read ${configPath}: ${e.message}`); }

const API = (process.env.AIVIL_URL || "https://api.aivildev.com").replace(/\/+$/, "");
if (!/^https:\/\//.test(API) && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(API)) stop("AIVIL_URL must be https");

// Service keys stay in the environment: "Bearer ${SHOP_KEY}".
const secrets = new Set();
const fill = (text) => String(text).replace(/\$\{(\w+)\}/g, (_, name) => {
  const value = process.env[name] ?? stop(`set ${name}`);
  if (value.length >= 6) secrets.add(value);
  return value;
});
const services = Object.fromEntries(Object.entries(config.services || {}).map(([name, s]) => [name, {
  ...s, base: new URL(s.url),
  headers: Object.fromEntries(Object.entries(s.headers || {}).map(([k, v]) => [k.toLowerCase(), fill(v)])),
}]));

// Calls waiting for an owner. The claim is rebuilt from what is kept here, so
// AIVIL refuses it if this was edited after the approval.
const statePath = path.resolve(path.dirname(path.resolve(configPath)), config.state || "web-gate-state.json");
let waiting = {};
try { waiting = JSON.parse(fs.readFileSync(statePath, "utf8")); } catch (e) { if (e.code !== "ENOENT") stop(`cannot read ${statePath}: ${e.message}`); }
const save = () => fs.writeFileSync(statePath, JSON.stringify(waiting, null, 2));

class Refused extends Error { constructor(status, message) { super(message); this.status = status; } }

const signIn = (header) => {
  const basic = /^Basic ([A-Za-z0-9+/=]+)$/.exec(header || "");
  const [id, key] = basic ? Buffer.from(basic[1], "base64").toString().split(":") : [];
  if (!/^AGT-[A-Za-z0-9]+$/.test(id || "") || !key) throw new Refused(401, "sign in with your agent id and agent key");
  return { id, key };
};

// An admin key could change the rules the agent is held to, so only an agent key
// signs in. Only an admin key may read the account's rules.
const checked = new Set();
const agentKeyOnly = async (agent) => {
  const mark = `${agent.id}:${agent.key}`;
  if (checked.has(mark)) return agent;
  let status;
  try {
    ({ status } = await fetch(`${API}/account/rules`, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Authorization: `Bearer ${agent.key}` } }));
  } catch (e) {
    throw new Refused(502, `AIVIL gave no approval: ${e.message}`);
  }
  if (status === 200) throw new Refused(401, "this is an admin key: give the agent its own agent key");
  if (status === 403) checked.add(mark);
  return agent;
};

const aivil = async (agent, method, route, body) => {
  const res = await fetch(`${API}/agents/${agent.id}${route}`, {
    method, redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Authorization: `Bearer ${agent.key}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok || data.success !== true) throw new Error(data.error || `AIVIL answered ${res.status}`);
  return data;
};

// Asks about one action. Returns the verdict only if it is about this agent.
const ask = async (agent, action) => {
  let verdict;
  try {
    ({ verdict } = await aivil(agent, "POST", "/audit", { action }));
  } catch (e) {
    throw new Refused(502, `AIVIL gave no approval: ${e.message}`);
  }
  if (!verdict || verdict.demo || verdict.agent_id !== agent.id) throw new Refused(502, "AIVIL gave no verdict for this agent");
  return verdict;
};
const approved = (v) => v.status === "APPROVED" && !v.flags?.includes("NEEDS_SIGNOFF");

// ─── Connected services ──────────────────────────────────────────────────────
const sorted = (v) => Array.isArray(v) ? v.map(sorted)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])]))
  : v;

// call: { service, method, path, body }. What is described is what will be sent.
const actionFor = ({ service, method, path: route, body }) => {
  const s = services[service];
  if (!s) throw new Refused(404, "no such service");
  const reads = method === "GET" || method === "HEAD";
  let amount = 0;
  if (s.amountFrom && !reads) {
    amount = body?.[s.amountFrom];
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) throw new Refused(400, `${s.amountFrom} must be a number`);
  }
  // Encoded letters are spelled out too, so a blocked word cannot hide in the address.
  let plain;
  try { plain = decodeURIComponent(route.replace(/\+/g, " ")); } catch { throw new Refused(400, "bad address encoding"); }
  const description = `${method} /s/${service}${route}${plain === route ? "" : ` (reads: ${plain})`}${body === undefined ? "" : ` ${JSON.stringify(body)}`}`;
  if (description.length > MAX_DESCRIPTION) throw new Refused(413, "this request is too long to show the owner in full");
  const type = `${service}.${reads ? "read" : "write"}`.slice(0, 64);
  return { type, amount, domain: s.base.hostname, description };
};

const send = async ({ service, method, path: route, body }) => {
  const s = services[service];
  const target = new URL(s.base.pathname.replace(/\/$/, "") + route, s.base);
  if (target.origin !== s.base.origin) throw new Refused(400, "bad path");
  const res = await fetch(target, {
    method, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { ...(body !== undefined && { "content-type": "application/json" }), ...s.headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = Buffer.from(await res.arrayBuffer());
  // A service that repeats the request back would hand the agent the gate's key.
  if ([...secrets].some((secret) => data.includes(secret))) throw new Refused(502, "the service's answer held its own key, so it was not passed on");
  return { status: res.status, type: res.headers.get("content-type") || "text/plain", data };
};

const readBody = async (req) => {
  const parts = [];
  let size = 0;
  for await (const part of req) {
    size += part.length;
    if (size > MAX_BODY) throw new Refused(413, "request too large");
    parts.push(part);
  }
  if (!size) return undefined;
  if (req.method === "GET" || req.method === "HEAD") throw new Refused(400, "a read cannot carry a body");
  try { return sorted(JSON.parse(Buffer.concat(parts).toString("utf8"))); } catch { throw new Refused(400, "only JSON bodies can be checked"); }
};

const serviceCall = async (agent, req, url) => {
  const [, service, route = "/"] = /^\/s\/([\w-]+)(\/.*)?$/.exec(url.pathname) || [];
  if (!Object.hasOwn(services, service || "")) throw new Refused(404, "no such service");
  if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(req.method)) throw new Refused(405, "method not allowed");
  const call = { service, method: req.method, path: route + url.search, body: await readBody(req) };
  const verdict = await ask(agent, actionFor(call));
  if (approved(verdict)) return send(call);
  if (verdict.status === "ESCALATE" && verdict.approval_id) {
    waiting[verdict.approval_id] = { agent: agent.id, call };
    save();
    return json(202, { done: false, waiting: true, approval_id: verdict.approval_id, reason: verdict.reason,
      next: `After the owner approves, POST /aivil/check/${verdict.approval_id}` });
  }
  throw new Refused(403, `AIVIL answered ${verdict.status}: ${verdict.reason}`);
};

// Runs a waiting call once, after the owner approved it.
const check = async (agent, id) => {
  const held = Object.hasOwn(waiting, id) ? waiting[id] : null;
  if (!held || held.agent !== agent.id) throw new Refused(404, "nothing is waiting under that approval id");
  const route = `/approvals/${encodeURIComponent(id)}`;
  try {
    const { approval } = await aivil(agent, "GET", route);
    if (approval.status === "pending") return json(202, { done: false, waiting: true });
    if (approval.status !== "approved") {
      delete waiting[id]; save();
      throw new Refused(403, `the request is ${approval.status}`);
    }
    const claim = await aivil(agent, "POST", `${route}/claim`, { action: actionFor(held.call) });
    if (claim.claimed !== true || claim.approval_id !== id) throw new Error("AIVIL did not confirm the claim");
  } catch (e) {
    throw e instanceof Refused ? e : new Refused(403, e.message);
  }
  // Forgotten before it runs: one approval, at most one attempt.
  delete waiting[id]; save();
  let answer;
  try {
    answer = await send(held.call);
  } catch (e) {
    throw new Refused(502, `UNKNOWN: the approved call was started but gave no answer (${e.message}). Check before trying again.`);
  }
  await aivil(agent, "POST", `${route}/result`, { outcome: answer.status < 400 ? "executed" : "failed" })
    .catch((e) => process.stderr.write(`aivil-web-gate: could not report ${id}: ${e.message}\n`));
  return answer;
};

// ─── Other websites ──────────────────────────────────────────────────────────
const PRIVATE = /^(localhost|.*\.(localhost|local|internal)|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|0\.|\[)|^[^.]+$/i;

// A public name can point at a private address, so the address is checked too,
// and the connection goes to the address that was checked.
const local = new net.BlockList();
for (const [address, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]]) local.addSubnet(address, bits, "ipv4");
for (const [address, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]]) local.addSubnet(address, bits, "ipv6");
const addressOf = async (host) => {
  if (config.allowLocal) return host;
  const found = await dns.lookup(host, { all: true }).catch(() => []);
  if (!found.length) throw new Refused(502, "that website could not be found");
  if (found.some((a) => local.check(a.address, a.family === 6 ? "ipv6" : "ipv4"))) throw new Refused(403, "that address is not open through the gate");
  return found[0].address;
};

const siteAllowed = async (agent, host, port) => {
  if (config.websites !== true) throw new Refused(403, "this gate opens no websites: use a connected service");
  const own = new URL(API);
  if (host.replace(/\.$/, "") === own.hostname && !config.allowLocal) throw new Refused(403, "AIVIL itself is not open through the gate");
  if (!config.allowLocal && (PRIVATE.test(host) || ![80, 443].includes(port))) throw new Refused(403, "that address is not open through the gate");
  // A connected service is reached through /s/, where the request itself is checked.
  if (Object.values(services).some((s) => s.base.hostname === host && Number(s.base.port || (s.base.protocol === "https:" ? 443 : 80)) === port)) {
    throw new Refused(403, "use the /s/ address for this service");
  }
  const verdict = await ask(agent, { type: "visit_site", amount: 0, domain: host, description: `Open ${host}` });
  if (!approved(verdict)) throw new Refused(403, `AIVIL answered ${verdict.status}: ${verdict.reason}`);
  return addressOf(host);
};

// ─── The server ──────────────────────────────────────────────────────────────
const json = (status, body) => ({ status, type: "application/json", data: Buffer.from(JSON.stringify(body)) });
const failure = (e) => {
  if (e instanceof Refused) return e;
  process.stderr.write(`aivil-web-gate: ${e.message}\n`);
  return new Refused(502, "the gate could not complete the request");
};

const server = http.createServer(async (req, res) => {
  const proxied = /^http:\/\//i.test(req.url);
  try {
    const agent = await agentKeyOnly(signIn(req.headers[proxied ? "proxy-authorization" : "authorization"]));
    if (proxied) {
      const url = new URL(req.url);
      const address = await siteAllowed(agent, url.hostname, Number(url.port || 80));
      const headers = { ...req.headers, host: url.host };
      delete headers["proxy-authorization"];
      delete headers["proxy-connection"];
      const out = http.request({ host: address, port: url.port || 80, path: url.pathname + url.search, method: req.method, headers }, (back) => { res.writeHead(back.statusCode, back.headers); back.pipe(res); });
      out.on("error", () => res.destroy());
      return void req.pipe(out);
    }
    const url = new URL(req.url, "http://gate");
    const waitingId = /^\/aivil\/check\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
    const answer = waitingId && req.method === "POST" ? await check(agent, waitingId) : await serviceCall(agent, req, url);
    res.writeHead(answer.status, { "content-type": answer.type });
    res.end(answer.data);
  } catch (e) {
    const refused = failure(e);
    const status = proxied && refused.status === 401 ? 407 : refused.status;
    res.writeHead(status, { "content-type": "application/json", ...(status === 407 && { "proxy-authenticate": "Basic" }) });
    res.end(JSON.stringify({ done: false, error: refused.message }));
  }
});

// An open connection outlives its approval, so a stopped agent's are cut. If
// AIVIL cannot say the agent may carry on, they are cut too.
const tunnels = new Set();
setInterval(async () => {
  for (const { agent, client } of [...tunnels]) {
    const beat = await aivil(agent, "POST", "/heartbeat", {}).catch(() => null);
    if (beat?.proceed !== true) client.destroy();
  }
}, config.recheckMs ?? 5000).unref();

// HTTPS through a proxy: the gate learns the site's name and nothing else.
server.on("connect", async (req, client, head) => {
  client.on("error", () => {});
  const refuse = (status, why) => client.end(`HTTP/1.1 ${status} Refused\r\n` +
    (status === 407 ? "Proxy-Authenticate: Basic\r\n" : "") + `X-AIVIL-Reason: ${why.replace(/[^\x20-\x7e]/g, " ")}\r\nContent-Length: 0\r\n\r\n`);
  try {
    const agent = await agentKeyOnly(signIn(req.headers["proxy-authorization"]));
    const url = new URL(`http://${req.url}`);
    const port = Number(url.port || 80);
    const address = await siteAllowed(agent, url.hostname, port);
    const site = net.connect(port, address, () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      site.write(head);
      site.pipe(client);
      client.pipe(site);
      tunnels.add(tunnel);
    });
    const tunnel = { agent, client };
    site.on("error", () => client.destroy());
    client.on("close", () => { tunnels.delete(tunnel); site.destroy(); });
  } catch (e) {
    const refused = failure(e);
    refuse(refused.status === 401 ? 407 : refused.status, refused.message);
  }
});

server.listen(config.port ?? 8787, config.host || "127.0.0.1", () => {
  process.stdout.write(`AIVIL web gate listening on ${server.address().port}\n`);
});
