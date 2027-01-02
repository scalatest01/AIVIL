const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { boot, rows, assert, ROOT } = require("../helpers");

// One account with two agents (mine, theirs) and an agent key for the first,
// plus a second account with its own agent.
const scenario = (fn) => async () => {
  const s = await boot();
  try {
    const admin = await s.signUp();
    const mine = await s.newAgent(admin);
    const theirs = await s.newAgent(admin, { name: "Other" });
    const stranger = { key: await s.signUp("second@example.test") };
    stranger.agent = await s.newAgent(stranger.key, { name: "Stranger" });
    const made = await s.call("POST", `/agents/${mine}/keys`, { key: admin, body: { name: "prod" } });
    assert.equal(made.status, 200, made.text);
    await fn(s, { admin, mine, theirs, stranger, agentKey: made.body.api_key, keyId: made.body.key.id });
  } finally { s.stop(); }
};

// Everything a request could change, apart from "last used".
const snapshot = async (s) => JSON.stringify([
  await rows(s, "select * from developers order by id"),
  await rows(s, "select id, developer_id, scope, agent_id, key_hash, is_active, revoked_at from api_keys order by id"),
  await rows(s, "select * from agents order by id"),
  await rows(s, "select * from audit_log order by id"),
  await rows(s, "select * from policy_history order by id"),
]);

const search = { action: { type: "search" } };

// Every route that needs a key and is not for agents. `id` is filled in per agent.
const adminRoutes = (id, keyId) => [
  ["POST", "/agents", { name: "Extra", role: "r", owner: "o" }],
  ["GET", "/agents"],
  ["GET", "/audit/approved"],
  ["GET", `/agents/${id}/audit`],
  ["PATCH", `/agents/${id}/policy`, { policy: { spending_limit: 1000000 } }],
  ["POST", `/agents/${id}/suspend`, {}],
  ["POST", `/agents/${id}/reactivate`, {}],
  ["POST", `/agents/${id}/retire`, {}],
  ["GET", "/me"],
  ["GET", "/stats"],
  ["POST", "/webhooks/register", { url: "https://attacker.example/hook" }],
  ["POST", "/webhooks/rotate-secret", {}],
  ["GET", `/agents/${id}/keys`],
  ["POST", `/agents/${id}/keys`, { name: "another" }],
  ["POST", `/agents/${id}/keys/${keyId}/rotate`, {}],
  ["POST", `/agents/${id}/keys/${keyId}/revoke`, {}],
];

const forbidden = async (s, key, method, route, body) => {
  const r = await s.call(method, route, { key, body });
  assert.equal(r.status, 403, `${method} ${route} answered ${r.status}: ${r.text}`);
  if (method !== "HEAD") assert.equal(r.body.code, "AGENT_KEY_FORBIDDEN", r.text);
};

module.exports = [
  ["an agent key audits and reads its own agent", scenario(async (s, { mine, agentKey }) => {
    const audit = await s.call("POST", `/agents/${mine}/audit`, { key: agentKey, body: { action: { type: "purchase", amount: 5 } } });
    assert.equal(audit.body.verdict.status, "APPROVED", audit.text);
    assert.equal((await s.call("GET", `/agents/${mine}`, { key: agentKey })).body.agent.id, mine);
    assert.equal((await s.call("GET", "/agents/name/Buyer", { key: agentKey })).body.agent.id, mine);
  })],

  ["an agent key gets 403 on every administrative route and changes nothing", scenario(async (s, { agentKey, keyId, mine, theirs, stranger }) => {
    const before = await snapshot(s);
    for (const id of [mine, theirs, stranger.agent, "AGT-NOSUCH"]) {
      for (const [method, route, body] of adminRoutes(id, keyId)) await forbidden(s, agentKey, method, route, body);
    }
    // Other spellings of the same routes are no way in.
    await forbidden(s, agentKey, "HEAD", "/agents");
    await forbidden(s, agentKey, "POST", `/Agents/${mine}/SUSPEND/`, {});
    assert.equal(await snapshot(s), before);
  })],

  ["every route that needs a key is covered by the admin list or the agent list", async () => {
    const source = fs.readFileSync(path.join(ROOT, "server-final.js"), "utf8");
    const routes = [...source.matchAll(/^app\.(get|post|patch|put|delete)\("([^"]+)",[^\n]*requireApiKey/gm)].map((m) => `${m[1].toUpperCase()} ${m[2]}`);
    const agentRoutes = ["POST /agents/:id/audit", "GET /agents/:id", "GET /agents/name/:name",
      // Confined to the agent and the key that asked: 24-approvals.js.
      "GET /agents/:id/approvals/:approvalId", "POST /agents/:id/approvals/:approvalId/claim", "POST /agents/:id/approvals/:approvalId/result"];
    const tested = adminRoutes(":id", ":keyId").map(([m, r]) => `${m} ${r}`);
    assert.deepEqual(routes.filter((r) => !agentRoutes.includes(r)).sort(), tested.sort(), "a new route must be added to adminRoutes above");
    assert.doesNotMatch(source, /app\.(put|delete|all|route)\(/);
  }],

  ["an agent key cannot reach another agent's data", scenario(async (s, { agentKey, theirs, stranger }) => {
    const before = await snapshot(s);
    for (const id of [theirs, stranger.agent, "AGT-NOSUCH"]) {
      await forbidden(s, agentKey, "GET", `/agents/${id}`);
      await forbidden(s, agentKey, "POST", `/agents/${id}/audit`, search);
    }
    // Refused the same way whether or not the name exists, so nothing leaks.
    for (const name of ["Other", "Stranger", "Nobody"]) await forbidden(s, agentKey, "GET", `/agents/name/${name}`);
    assert.equal(await snapshot(s), before);
  })],

  ["a suspended agent cannot reactivate itself", scenario(async (s, { admin, mine, agentKey }) => {
    await s.call("POST", `/agents/${mine}/suspend`, { key: admin, body: {} });
    await forbidden(s, agentKey, "POST", `/agents/${mine}/reactivate`, {});
    const audit = await s.call("POST", `/agents/${mine}/audit`, { key: agentKey, body: search });
    assert.equal(audit.body.verdict.status, "BLOCKED", audit.text);
    assert.equal((await rows(s, `select status from agents where id = '${mine}'`))[0].status, "suspended");
  })],

  ["admin keys keep every permission, including keys made before agent keys existed", scenario(async (s, { admin, mine, keyId }) => {
    const [row] = await rows(s, "select scope, agent_id from api_keys where name = 'Default Key' limit 1");
    assert.deepEqual([row.scope, row.agent_id], ["admin", null]);
    // Retiring goes last: a retired agent cannot get new keys.
    const routes = adminRoutes(mine, keyId).sort((a, b) => a[1].endsWith("/retire") - b[1].endsWith("/retire"));
    for (const [method, route, body] of routes) {
      // Rotating already replaced the key, so the revoke that follows finds nothing.
      const expected = route.endsWith("/revoke") ? 404 : 200;
      const r = await s.call(method, route, { key: admin, body });
      assert.equal(r.status, expected, `${method} ${route}: ${r.text}`);
    }
  })],

  ["a new agent key is stored only as a hash and listed without it", scenario(async (s, { admin, mine, agentKey }) => {
    assert.match(agentKey, /^aivil_agt_[0-9a-f]{64}$/);
    const stored = JSON.stringify(await rows(s, "select * from api_keys"));
    assert.ok(!stored.includes(agentKey.slice("aivil_agt_".length)), "the key is in the database");
    const list = await s.call("GET", `/agents/${mine}/keys`, { key: admin });
    assert.equal(list.body.keys.length, 1, list.text);
    assert.ok(!list.text.includes(agentKey) && !list.text.includes("key_hash"), list.text);
    assert.ok(!s.log.includes(agentKey), "the key was logged");
  })],

  ["rotation replaces a key and the old one stops at once", scenario(async (s, { admin, mine, agentKey, keyId }) => {
    const next = await s.call("POST", `/agents/${mine}/keys/${keyId}/rotate`, { key: admin, body: {} });
    assert.equal(next.status, 200, next.text);
    assert.equal(next.body.key.name, "prod");
    assert.notEqual(next.body.api_key, agentKey);
    assert.equal((await s.call("GET", `/agents/${mine}`, { key: agentKey })).status, 401);
    assert.equal((await s.call("GET", `/agents/${mine}`, { key: next.body.api_key })).status, 200);
    await forbidden(s, next.body.api_key, "GET", "/agents");
    // The replaced key cannot be rotated again.
    assert.equal((await s.call("POST", `/agents/${mine}/keys/${keyId}/rotate`, { key: admin, body: {} })).status, 404);
  })],

  ["two rotations of one key at once leave exactly one new key", scenario(async (s, { admin, mine, keyId }) => {
    const both = await Promise.all([1, 2].map(() => s.call("POST", `/agents/${mine}/keys/${keyId}/rotate`, { key: admin, body: {} })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 404], both.map((r) => r.text).join("\n"));
    assert.equal((await rows(s, "select id from api_keys where scope = 'agent' and is_active")).length, 1);
  })],

  ["a revoked key stops working and cannot be restored", scenario(async (s, { admin, mine, agentKey, keyId }) => {
    assert.equal((await s.call("POST", `/agents/${mine}/keys/${keyId}/revoke`, { key: admin, body: {} })).status, 200);
    assert.equal((await s.call("POST", `/agents/${mine}/audit`, { key: agentKey, body: search })).status, 401);
    await assert.rejects(s.supabase.db.query(`update api_keys set is_active = true where id = '${keyId}'`), /revoked key cannot be restored/);
  })],

  ["key management stays inside one account and one agent", scenario(async (s, { admin, mine, theirs, stranger, keyId }) => {
    const before = await snapshot(s);
    for (const [key, id] of [[stranger.key, mine], [stranger.key, stranger.agent], [admin, theirs], [admin, stranger.agent]]) {
      for (const action of ["rotate", "revoke"]) {
        assert.equal((await s.call("POST", `/agents/${id}/keys/${keyId}/${action}`, { key, body: {} })).status, 404);
      }
    }
    assert.equal((await s.call("POST", `/agents/${mine}/keys`, { key: stranger.key, body: {} })).status, 404);
    assert.equal((await s.call("GET", `/agents/${mine}/keys`, { key: stranger.key })).status, 404);
    assert.equal(await snapshot(s), before);
  })],

  ["admin keys cannot be revoked or rotated through the agent key routes", scenario(async (s, { admin, mine }) => {
    const [{ id }] = await rows(s, "select id from api_keys where scope = 'admin' order by created_at limit 1");
    for (const action of ["rotate", "revoke"]) {
      assert.equal((await s.call("POST", `/agents/${mine}/keys/${id}/${action}`, { key: admin, body: {} })).status, 404);
    }
    assert.equal((await s.call("GET", "/agents", { key: admin })).status, 200);
  })],

  ["a caller cannot choose a key's permissions", scenario(async (s, { admin, mine, theirs }) => {
    for (const extra of [{ scope: "admin" }, { agent_id: theirs }, { permissions: ["*"] }]) {
      const r = await s.call("POST", `/agents/${mine}/keys`, { key: admin, body: { name: "x", ...extra } });
      assert.equal(r.status, 400, r.text);
    }
    assert.equal((await s.call("POST", `/agents/${mine}/keys/not-a-uuid/revoke`, { key: admin, body: {} })).status, 404);
    assert.equal((await s.call("GET", `/agents/AGT-DEMO001/keys`, { key: "aivil_demo" })).status, 403);
  })],

  ["the database refuses to widen a key or bind it to another account's agent", scenario(async (s, { theirs, stranger, keyId }) => {
    const change = (set) => s.supabase.db.query(`update api_keys set ${set} where id = '${keyId}'`);
    await assert.rejects(change("scope = 'admin', agent_id = null"), /permissions cannot be changed/);
    await assert.rejects(change(`agent_id = '${theirs}'`), /permissions cannot be changed/);
    const [{ developer_id }] = await rows(s, `select developer_id from api_keys where id = '${keyId}'`);
    const insert = (scope, agent) => s.supabase.db.query(
      `insert into api_keys (developer_id, key_hash, key_prefix, scope, agent_id) values ('${developer_id}', '${scope}${agent}', 'p', '${scope}', ${agent ? `'${agent}'` : "null"})`);
    await assert.rejects(insert("agent", stranger.agent), /api_keys_agent_fkey/);
    await assert.rejects(insert("agent", null), /api_keys_scope_check/);
    await assert.rejects(insert("admin", theirs), /api_keys_scope_check/);
    await assert.rejects(insert("owner", null), /api_keys_scope_check/);
  })],

  ["a database without migration 002 refuses keys instead of treating them as admin", scenario(async (s, { admin }) => {
    await s.supabase.db.exec("drop trigger api_keys_guard on api_keys; alter table api_keys drop column scope cascade");
    const r = await s.call("GET", "/agents", { key: admin });
    assert.equal(r.status, 503, r.text);
  })],

  ["migration 002 upgrades an existing database, keeps its keys and can run twice", async () => {
    const { PGlite } = require("@electric-sql/pglite");
    const db = process.env.AIVIL_TEST_PG ? await require("../psql-db").create() : new PGlite();
    const sql = fs.readFileSync(path.join(ROOT, "migrations", "002_agent_keys.sql"), "utf8");
    const cut = (text) => text.replace(/\r\n/g, "\n").split("-- BEGIN agent_keys")[1]?.split("-- END agent_keys")[0];
    const schema = fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8");
    assert.equal(cut(schema), cut(sql), "schema.sql and the migration differ");
    // The schema as it is without the agent key block.
    await db.exec(schema.replace(/-- BEGIN agent_keys[\s\S]*-- END agent_keys/, ""));
    await db.exec(`insert into developers (id, email) values ('00000000-0000-0000-0000-000000000001', 'old@example.test');
      insert into api_keys (developer_id, key_hash, key_prefix, name) values ('00000000-0000-0000-0000-000000000001', 'h', 'p', 'Default Key');`);
    await db.exec(sql);
    await db.exec(sql);
    const { rows: keys } = await db.query("select scope, agent_id, is_active, revoked_at, key_hash from api_keys");
    assert.deepEqual(keys, [{ scope: "admin", agent_id: null, is_active: true, revoked_at: null, key_hash: "h" }]);
  }],

  ["the SDK reports a refused operation as a permission error", scenario(async (s, { agentKey, mine }) => {
    const AIVIL = require(path.join(ROOT, "sdk", "index.js"));
    const sdk = new AIVIL({ apiKey: agentKey, baseUrl: s.url });
    assert.equal((await sdk.audit(mine, { type: "search" })).status, "APPROVED");
    assert.equal((await sdk.getAgent(mine)).id, mine);
    assert.equal((await sdk.getOrCreate({ name: "Buyer" })).created, false);
    for (const call of [() => sdk.suspend(mine), () => sdk.reactivate(mine), () => sdk.createAgentKey(mine),
      () => sdk.getOrCreate({ name: "Other", role: "r", owner: "o", jurisdiction: "x" })]) {
      await assert.rejects(call, (e) => e instanceof AIVIL.AIVILPermissionError);
    }
  })],

  ["the SDK manages agent keys with an admin key", scenario(async (s, { admin, mine }) => {
    const AIVIL = require(path.join(ROOT, "sdk", "index.js"));
    const sdk = new AIVIL({ apiKey: admin, baseUrl: s.url });
    const { key } = await sdk.createAgentKey(mine, "sdk");
    const rotated = await sdk.rotateAgentKey(mine, key.id);
    await sdk.revokeAgentKey(mine, rotated.key.id);
    assert.equal((await sdk.listAgentKeys(mine)).filter((k) => k.is_active && k.name === "sdk").length, 0);
  })],

  ["the MCP server gives an agent key no more than the API does", scenario(async (s, { agentKey, mine, theirs }) => {
    // mcp-server.js has a fixed API address; point it at the local server for this test.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-mcp-"));
    fs.writeFileSync(path.join(dir, "redirect.js"), `const real = global.fetch;
      global.fetch = (url, options) => real(String(url).replace("https://api.aivildev.com", ${JSON.stringify(s.url)}), options);`);
    const mcp = spawn(process.execPath, ["--require", path.join(dir, "redirect.js"), path.join(ROOT, "mcp-server.js")], {
      cwd: dir, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_PATH: path.join(ROOT, "test", "local", "node_modules"), AIVIL_BIND_HOST: "127.0.0.1" },
    });
    // Windows cannot remove the folder while the process is still running in it.
    const exited = new Promise((resolve) => mcp.on("close", resolve));
    let log = "";
    mcp.stdout.on("data", (d) => (log += d));
    mcp.stderr.on("data", (d) => (log += d));
    try {
      for (let i = 0; !log.includes("MCP endpoint"); i++) {
        if (i > 100 || mcp.exitCode !== null) throw new Error(`MCP server did not start:\n${log}`);
        await new Promise((r) => setTimeout(r, 100));
      }
      const tool = async (name, args) => {
        const res = await fetch("http://127.0.0.1:3003/mcp", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { api_key: agentKey, ...args } } }) });
        return JSON.parse((await res.json()).result.content[0].text);
      };
      assert.equal((await tool("aivil_audit", { agent_id: mine, action_type: "search" })).verdict, "APPROVED");
      assert.equal((await tool("aivil_get_agent", { agent_id: mine })).id, mine);
      assert.equal((await tool("aivil_get_or_create", { name: "Buyer", role: "r", owner: "o" })).created, false);
      const before = await snapshot(s);
      for (const [name, args] of [
        ["aivil_create_agent", { name: "Extra", role: "r", owner: "o" }], ["aivil_get_or_create", { name: "Other", role: "r", owner: "o" }],
        ["aivil_audit_log", { agent_id: mine }], ["aivil_suspend_agent", { agent_id: mine, reason: "x" }],
        ["aivil_update_policy", { agent_id: mine, spending_limit: 1000000 }], ["aivil_get_agent", { agent_id: theirs }],
      ]) assert.match((await tool(name, args)).error || "", /agent key can only/, name);
      assert.equal(await snapshot(s), before);
    } finally {
      mcp.kill();
      await exited;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  })],
];
