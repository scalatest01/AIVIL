const path = require("path");
const { spawn } = require("child_process");
const { boot, assert, ROOT } = require("../helpers");

const LEAK = /INTERNAL-DB-DETAIL|server-final|mcp-server|node_modules|<pre>|at [A-Za-z]+ \(|Database error|C:\\\\/i;
const clean = (r) => assert.doesNotMatch(r.text, LEAK, r.text.slice(0, 300));
const withServer = (fn, env) => async () => {
  const s = await boot(env);
  try { await fn(s); } finally { s.stop(); }
};

const production = { NODE_ENV: "production" };
const cases = [undefined, production].flatMap((env) => {
  const label = env ? "production" : "no NODE_ENV";
  return [
    [`bad JSON, oversized body, bad URL and bad origin are safe (${label})`, withServer(async (s) => {
      for (const [opts, status, route] of [
        [{ raw: "{not json" }, 400, "/auth/login"],
        [{ raw: JSON.stringify({ a: "x".repeat(300000) }) }, 413, "/auth/login"],
        [{ headers: { Origin: "https://evil.test" } }, 403, "/auth/login"],
        [{ body: {} }, 400, "/agents/%ZZ/suspend"],
      ]) {
        const r = await s.call("POST", route, opts);
        assert.equal(r.status, status, r.text.slice(0, 300));
        assert.ok(r.body?.error, "expected a JSON error");
        clean(r);
      }
    }, env)],
    [`database failures expose nothing and are logged (${label})`, withServer(async (s) => {
      const key = await s.signUp();
      const id = await s.newAgent(key);
      for (const [fail, method, route, body] of [
        ["GET api_keys", "GET", "/agents", undefined],
        ["GET agents", "GET", "/agents", undefined],
        ["GET agents", "GET", "/stats", undefined],
        ["GET agents", "GET", "/test", undefined],
        ["GET agents", "GET", `/verify/${id}`, undefined],
        ["POST agents", "POST", "/agents", { name: "n", role: "r", owner: "o" }],
        ["PATCH agents", "PATCH", `/agents/${id}/policy`, { policy: { spending_limit: 5 } }],
        ["GET audit_log", "GET", `/agents/${id}/audit`, undefined],
        ["POST developers", "POST", "/auth/register", { email: "b@example.test", password: "password123" }],
      ]) {
        s.supabase.fail.add(fail);
        const r = await s.call(method, route, { key, body });
        s.supabase.fail.clear();
        assert.ok(r.status >= 500 || r.body?.db === "error", `${route} gave ${r.status}`);
        clean(r);
      }
      assert.match(s.log, /INTERNAL-DB-DETAIL/, "details should reach the server log");
    }, env)],
  ];
});

module.exports = [
  ...cases,
  ["login and password errors do not echo the auth service", withServer(async (s) => {
    const r = await s.call("POST", "/auth/login", { body: { email: "no@example.test", password: "password123" } });
    assert.equal(r.status, 401);
    assert.equal(r.body.error, "Invalid email or password");
  })],
  ["the MCP server returns safe errors", async () => {
    const server = spawn(process.execPath, [path.join(ROOT, "mcp-server.js")], {
      cwd: __dirname,
      env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_PATH: path.join(__dirname, "..", "node_modules"), AIVIL_BIND_HOST: "127.0.0.1" },
    });
    try {
      await new Promise((resolve, reject) => {
        server.stdout.on("data", resolve);
        server.on("exit", () => reject(new Error("MCP server did not start")));
      });
      for (const raw of ["{not json", JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call" })]) {
        const res = await fetch("http://127.0.0.1:3003/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body: raw });
        const text = await res.text();
        clean({ text });
        assert.doesNotMatch(text, /destructure|undefined|SyntaxError|Unexpected|Expected property/, text.slice(0, 300));
      }
    } finally { server.kill(); }
  }],
];
