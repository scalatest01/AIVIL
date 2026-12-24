// Shared by the regression tests: one fresh server and database per test file,
// so rate limits and data never carry over.
const path = require("path");
const assert = require("assert/strict");
const { spawn } = require("child_process");
const fake = require("./fake-supabase");

const ROOT = path.join(__dirname, "..", "..");
const SERVICE_KEY = "local-service-key";
let nextPort = 4100;

async function boot(extraEnv = {}) {
  const supabase = await fake.start(SERVICE_KEY);
  const port = nextPort++;
  const ctx = { supabase, log: "", url: `http://127.0.0.1:${port}` };
  const server = spawn(process.execPath, [path.join(ROOT, "server-final.js")], {
    cwd: __dirname,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot,
      NODE_PATH: path.join(__dirname, "node_modules"), PORT: String(port), AIVIL_BIND_HOST: "127.0.0.1",
      SUPABASE_URL: supabase.url, SUPABASE_SERVICE_KEY: SERVICE_KEY,
      AIVIL_SIGNING_SECRET: "local-signing-secret", ...extraEnv,
    },
  });
  server.stdout.on("data", (d) => (ctx.log += d));
  server.stderr.on("data", (d) => (ctx.log += d));
  for (let i = 0; !ctx.log.includes("running on port"); i++) {
    if (i > 100 || server.exitCode !== null) throw new Error(`Server did not start:\n${ctx.log}`);
    await new Promise((r) => setTimeout(r, 100));
  }

  ctx.alive = () => server.exitCode === null;
  ctx.stop = () => { server.kill(); supabase.close(); };
  ctx.call = async (method, route, { key, body, raw, headers } = {}) => {
    const res = await fetch(`http://127.0.0.1:${port}${route}`, {
      method,
      headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }), ...headers },
      body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
      signal: AbortSignal.timeout(Number(process.env.AIVIL_TEST_TIMEOUT || 8000)),
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = null; }
    return { status: res.status, body: json, text };
  };
  ctx.signUp = async () => {
    const r = await ctx.call("POST", "/auth/register", { body: { email: "dev@example.test", password: "local-test-password" } });
    assert.equal(r.status, 200, r.text);
    return r.body.api_key;
  };
  ctx.newAgent = async (key, extra = {}) => {
    const r = await ctx.call("POST", "/agents", { key, body: { name: "Buyer", role: "r", owner: "o", ...extra } });
    assert.equal(r.status, 200, r.text);
    return r.body.agent.id;
  };
  return ctx;
}

const rows = async (ctx, sql) => (await ctx.supabase.db.query(sql)).rows;

module.exports = { boot, rows, assert, ROOT };
