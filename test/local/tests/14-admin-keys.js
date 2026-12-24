const fs = require("fs");
const path = require("path");
const { boot, rows, assert, ROOT } = require("../helpers");

const EMAIL = "dev@example.test";
const PASSWORD = "local-test-password";

const signIn = async (s, email = EMAIL) => {
  const r = await s.call("POST", "/auth/login", { body: { email, password: PASSWORD } });
  assert.equal(r.status, 200, r.text);
  return r.body.token;
};

// One account with its sign-up admin key, an agent, an agent key and a session.
const scenario = (fn) => async () => {
  const s = await boot();
  try {
    const admin = await s.signUp();
    const agent = await s.newAgent(admin);
    const agentKey = (await s.call("POST", `/agents/${agent}/keys`, { key: admin, body: {} })).body.api_key;
    const session = await signIn(s);
    const [{ id: adminId, developer_id: developer }] = await rows(s, "select id, developer_id from api_keys where scope = 'admin'");
    const create = (body = {}, key = session) => s.call("POST", "/account/keys", { key, body: { password: PASSWORD, ...body } });
    const act = (action, id, password = PASSWORD, key = session, headers) =>
      s.call("POST", `/account/keys/${id}/${action}`, { key, headers, body: { password } });
    await fn(s, { admin, agent, agentKey, session, adminId, developer, create, act });
  } finally { s.stop(); }
};

const snapshot = async (s) => JSON.stringify(
  await rows(s, "select id, developer_id, scope, agent_id, key_hash, is_active, revoked_at from api_keys order by id"));

const ownerRoutes = (id) => [
  ["GET", "/account/keys"],
  ["POST", "/account/keys", { password: PASSWORD }],
  ["POST", `/account/keys/${id}/rotate`, { password: PASSWORD }],
  ["POST", `/account/keys/${id}/revoke`, { password: PASSWORD }],
];

const works = async (s, key) => (await s.call("GET", "/agents", { key })).status;

module.exports = [
  ["no API key, not even an admin key, can manage admin keys", scenario(async (s, { admin, agentKey, adminId }) => {
    const before = await snapshot(s);
    for (const [method, route, body] of ownerRoutes(adminId)) {
      for (const key of [admin, agentKey, "aivil_demo", "aivil_made_up"]) {
        const r = await s.call(method, route, { key, body });
        assert.equal(r.status, 403, `${method} ${route}: ${r.text}`);
        assert.equal(r.body.code, "LOGIN_REQUIRED");
      }
      for (const key of [undefined, "not-a-session", s.supabase.accessToken("00000000-0000-0000-0000-000000000000")]) {
        const r = await s.call(method, route, { key, body });
        assert.equal(r.status, 401, `${method} ${route}: ${r.text}`);
      }
    }
    assert.equal(await snapshot(s), before);
  })],

  ["a session token is not an API key", scenario(async (s, { session, agent }) => {
    assert.equal(await works(s, session), 401);
    assert.equal((await s.call("POST", `/agents/${agent}/suspend`, { key: session, body: {} })).status, 401);
  })],

  ["every admin key route requires the owner, and every change the password", async () => {
    const source = fs.readFileSync(path.join(ROOT, "server-final.js"), "utf8");
    const routes = [...source.matchAll(/^app\.(\w+)\("(\/account[^"]*)", (.*?) async /gm)].map((m) => [m[1], m[2], m[3]]);
    assert.equal(routes.length, 4);
    for (const [method, route, guards] of routes) {
      assert.equal(guards, method === "get" ? "requireOwner," : "requireOwner, passwordFailureLimiter, requirePassword,", `${method} ${route}`);
    }
  }],

  ["changes are refused without the right password", scenario(async (s, { session, adminId }) => {
    const before = await snapshot(s);
    for (const route of ["/account/keys", `/account/keys/${adminId}/rotate`, `/account/keys/${adminId}/revoke`]) {
      for (const password of [undefined, "", 12345, ["x"]]) {
        assert.equal((await s.call("POST", route, { key: session, body: { password } })).status, 400, route);
      }
    }
    const wrong = await s.call("POST", `/account/keys/${adminId}/revoke`, { key: session, body: { password: "wrong-password" } });
    assert.deepEqual([wrong.status, wrong.body.code], [403, "REAUTH_FAILED"], wrong.text);
    assert.equal(await snapshot(s), before);
  })],

  ["the owner creates an admin key that is shown once and stored only as a hash", scenario(async (s, { session, create, admin }) => {
    const res = await fetch(`${s.url}/account/keys`, {
      method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${session}` },
      body: JSON.stringify({ password: PASSWORD, name: "server" }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("cache-control"), "no-store");
    const made = await res.json();
    assert.match(made.api_key, /^aivil_[0-9a-f]{64}$/);
    assert.equal(await works(s, made.api_key), 200);
    const stored = JSON.stringify(await rows(s, "select * from api_keys"));
    assert.ok(!stored.includes(made.api_key.slice(6)), "the key is in the database");
    const list = await s.call("GET", "/account/keys", { key: session });
    assert.deepEqual(list.body.keys.map((k) => k.name).sort(), ["Default Key", "server"]);
    for (const secret of [made.api_key, admin, "key_hash"]) assert.ok(!list.text.includes(secret), list.text);
    for (const secret of [made.api_key, PASSWORD, session]) assert.ok(!s.log.includes(secret), "a secret was logged");
    assert.match(s.log, /Admin key created/);
  })],

  ["a revoked admin key stops working at once", scenario(async (s, { create, act, admin, adminId }) => {
    const second = (await create()).body.api_key;
    assert.equal(await works(s, admin), 200);
    assert.equal((await act("revoke", adminId)).status, 200);
    assert.equal(await works(s, admin), 401);
    assert.equal(await works(s, second), 200);
    assert.equal((await act("revoke", adminId)).status, 404);
    assert.equal((await act("rotate", adminId)).status, 404);
  })],

  ["rotating an admin key replaces it at once, and only once", scenario(async (s, { act, admin, adminId }) => {
    const both = await Promise.all([act("rotate", adminId), act("rotate", adminId)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 404], both.map((r) => r.text).join("\n"));
    const next = both.find((r) => r.status === 200).body;
    assert.equal(next.key.name, "Default Key");
    assert.equal(await works(s, admin), 401);
    assert.equal(await works(s, next.api_key), 200);
    assert.equal((await rows(s, "select id from api_keys where scope = 'admin' and is_active")).length, 1);
  })],

  ["an expired session can do nothing", scenario(async (s, { session, adminId, developer }) => {
    const before = await snapshot(s);
    s.supabase.expired.add(developer);
    for (const [method, route, body] of ownerRoutes(adminId)) {
      const r = await s.call(method, route, { key: session, body });
      assert.deepEqual([r.status, r.body.code], [401, "SESSION_EXPIRED"], `${method} ${route}: ${r.text}`);
    }
    assert.equal(await snapshot(s), before);
  })],

  ["revoking every admin key does not lock the owner out", scenario(async (s, { act, create, admin, adminId, agent, agentKey }) => {
    assert.equal((await act("revoke", adminId)).status, 200);
    assert.equal(await works(s, admin), 401);
    // Agent keys are separate and keep working.
    assert.equal((await s.call("POST", `/agents/${agent}/audit`, { key: agentKey, body: { action: { type: "search" } } })).status, 200);
    const fresh = await signIn(s);
    const next = await create({}, fresh);
    assert.equal(next.status, 200, next.text);
    assert.equal(await works(s, next.body.api_key), 200);
  })],

  ["wrong passwords are limited without locking out the account elsewhere", scenario(async (s, { act, session, admin, adminId }) => {
    for (let i = 0; i < 5; i++) assert.equal((await act("revoke", adminId, "guess")).status, 403);
    const blocked = await act("revoke", adminId);
    assert.deepEqual([blocked.status, blocked.body.code], [429, "REAUTH_LIMITED"], blocked.text);
    assert.equal((await act("revoke", adminId)).status, 429);
    assert.equal(await works(s, admin), 200);
    assert.equal((await s.call("GET", "/account/keys", { key: session })).status, 200);
    // The owner, on another address, is not affected.
    const elsewhere = await act("revoke", adminId, PASSWORD, session, { "X-Forwarded-For": "203.0.113.9" });
    assert.equal(elsewhere.status, 200, elsewhere.text);
  })],

  ["successful changes do not count against the password limit", scenario(async (s, { create }) => {
    for (let i = 0; i < 8; i++) assert.equal((await create()).status, 200);
  })],

  ["a password service outage is not counted as a wrong password", scenario(async (s, { create }) => {
    s.supabase.fail.add("POST token");
    for (let i = 0; i < 7; i++) assert.equal((await create()).status, 503);
    s.supabase.fail.delete("POST token");
    assert.equal((await create()).status, 200);
  })],

  ["one account cannot touch another's admin keys", scenario(async (s, { adminId, session }) => {
    const other = await s.call("POST", "/auth/register", { body: { email: "second@example.test", password: PASSWORD } });
    assert.equal(other.status, 200, other.text);
    const theirs = await signIn(s, "second@example.test");
    const before = await snapshot(s);
    for (const action of ["rotate", "revoke"]) {
      const r = await s.call("POST", `/account/keys/${adminId}/${action}`, { key: theirs, body: { password: PASSWORD } });
      assert.equal(r.status, 404, r.text);
    }
    const list = await s.call("GET", "/account/keys", { key: theirs });
    assert.equal(list.body.keys.length, 1);
    assert.notEqual(list.body.keys[0].id, adminId);
    assert.equal(await snapshot(s), before);
  })],

  ["a login without a developer account is refused", scenario(async (s) => {
    const made = await fetch(`${s.supabase.url}/auth/v1/admin/users`, { method: "POST", body: JSON.stringify({ email: "nobody@example.test", password: PASSWORD }) });
    const { id } = await made.json();
    const r = await s.call("GET", "/account/keys", { key: s.supabase.accessToken(id) });
    assert.equal(r.status, 403, r.text);
  })],

  ["the owner routes cannot manage agent keys or choose permissions", scenario(async (s, { create, act }) => {
    const [{ id }] = await rows(s, "select id from api_keys where scope = 'agent'");
    const before = await snapshot(s);
    for (const action of ["rotate", "revoke"]) assert.equal((await act(action, id)).status, 404);
    for (const extra of [{ scope: "agent" }, { agent_id: "AGT-X" }, { developer_id: "x" }]) {
      assert.equal((await create(extra)).status, 400);
    }
    assert.equal((await act("revoke", "not-a-uuid")).status, 404);
    assert.equal(await snapshot(s), before);
  })],

  ["without migration 003 rotation fails and the old key keeps working", scenario(async (s, { act, admin, adminId }) => {
    await s.supabase.db.exec("drop function rotate_admin_key");
    assert.equal((await act("rotate", adminId)).status, 500);
    assert.equal(await works(s, admin), 200);
  })],

  ["migration 003 matches schema.sql, runs twice and is for service_role only", async () => {
    const { PGlite } = require("@electric-sql/pglite");
    const db = process.env.AIVIL_TEST_PG ? await require("../psql-db").create() : new PGlite();
    const sql = fs.readFileSync(path.join(ROOT, "migrations", "003_admin_key_rotation.sql"), "utf8");
    const schema = fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8");
    const cut = (text) => text.replace(/\r\n/g, "\n").split("-- BEGIN admin_keys")[1]?.split("-- END admin_keys")[0];
    assert.equal(cut(schema), cut(sql), "schema.sql and the migration differ");
    await db.exec(schema.replace(/-- BEGIN admin_keys[\s\S]*-- END admin_keys/, ""));
    await db.exec(sql);
    await db.exec(sql);
    const { rows: [fn] } = await db.query(`select prosecdef, (select count(*)::int from aclexplode(proacl) where grantee = 0) as public_grants
      from pg_proc where proname = 'rotate_admin_key'`);
    assert.deepEqual(fn, { prosecdef: false, public_grants: 0 });
  }],
];
