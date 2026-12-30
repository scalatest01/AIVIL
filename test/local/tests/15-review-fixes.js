const fs = require("fs");
const path = require("path");
const { boot, rows, assert, ROOT } = require("../helpers");

const EMAIL = "dev@example.test";
const PASSWORD = "local-test-password";

const withServer = (fn) => async () => {
  const s = await boot();
  try {
    const key = await s.signUp();
    await fn(s, key);
  } finally { s.stop(); }
};

module.exports = [
  ["only a session from an emailed link can set a new password", withServer(async (s) => {
    const login = await s.call("POST", "/auth/login", { body: { email: EMAIL, password: PASSWORD } });
    const id = login.body.developer.id;
    const set = (token) => s.call("POST", "/auth/update-password", { body: { token, password: "taken-over-password" } });
    for (const token of [login.body.token, s.supabase.accessToken(id, "password"), s.supabase.accessToken(id, "otp", 7200)]) {
      const r = await set(token);
      assert.equal(r.status, 403, r.text);
    }
    assert.equal((await s.call("POST", "/auth/login", { body: { email: EMAIL, password: PASSWORD } })).status, 200);
    for (const method of ["otp", "recovery"]) assert.equal((await set(s.supabase.accessToken(id, method))).status, 200);
  })],

  ["a retired agent cannot be brought back", withServer(async (s, key) => {
    const id = await s.newAgent(key);
    assert.equal((await s.call("POST", `/agents/${id}/retire`, { key, body: {} })).status, 200);
    assert.equal((await s.call("POST", `/agents/${id}/suspend`, { key, body: {} })).status, 404);
    assert.equal((await s.call("POST", `/agents/${id}/reactivate`, { key, body: {} })).status, 400);
    assert.equal((await rows(s, "select status from agents"))[0].status, "retired");
    const audit = await s.call("POST", `/agents/${id}/audit`, { key, body: { action: { type: "search" } } });
    assert.equal(audit.body.verdict.status, "BLOCKED", audit.text);
  })],

  ["a lookup failure never creates a second agent", withServer(async (s, key) => {
    const AIVIL = require(path.join(ROOT, "sdk", "index.js"));
    const sdk = new AIVIL({ apiKey: key, baseUrl: s.url });
    const config = { name: "Buyer", role: "r", owner: "o", jurisdiction: "x" };
    assert.equal((await sdk.getOrCreate(config)).created, true);
    // Only the lookup fails; creating would still work.
    const real = sdk._request.bind(sdk);
    sdk._request = (method, ...rest) => method === "GET"
      ? Promise.reject(new AIVIL.AIVILError("down", "API_ERROR", 500)) : real(method, ...rest);
    await assert.rejects(sdk.getOrCreate(config), (e) => e.status === 500);
    assert.equal((await rows(s, "select id from agents")).length, 1);
  })],

  ["the MCP server does not turn a zero limit into 100", async () => {
    const source = fs.readFileSync(path.join(ROOT, "mcp-server.js"), "utf8");
    // MCP fills in no default of its own; test 23 checks a limit of 0 is stored as 0.
    assert.doesNotMatch(source, /spending_limit\s*(\|\||\?\?)/);
  }],

  ["the migrations refuse a database built from the older schema", async () => {
    const { PGlite } = require("@electric-sql/pglite");
    const db = process.env.AIVIL_TEST_PG ? await require("../psql-db").create() : new PGlite();
    const schema = fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8");
    await db.exec(schema);
    await db.exec("create policy old_owner_policy on developers for all using (true)");
    const migration = (name) => fs.readFileSync(path.join(ROOT, "migrations", name), "utf8");
    for (const name of ["001_record_audit.sql", "002_agent_keys.sql"]) {
      await assert.rejects(db.exec(migration(name)), /older schema/, name);
      await db.exec("rollback");
    }
  }],
];
