const { boot, assert } = require("../helpers");

const withServer = (fn) => async () => {
  const s = await boot();
  try { await fn(s); assert.ok(s.alive(), "server process exited"); } finally { s.stop(); }
};
const rejects = async (s, method, route, opts, status = 400) => {
  const r = await s.call(method, route, opts);
  assert.equal(r.status, status, `${method} ${route} ${JSON.stringify(opts.body ?? opts.raw)} gave ${r.status}: ${r.text}`);
};

module.exports = [
  ["the three payloads that killed the server are refused", withServer(async (s) => {
    const key = await s.signUp();
    const id = await s.newAgent(key);
    await rejects(s, "POST", "/agents/AGT-DEMO001/audit", { key: "aivil_demo", body: { action: { domain: 5 } } });
    await rejects(s, "POST", "/auth/update-password", { body: { token: "junk", password: "password123" } }, 401);
    await rejects(s, "POST", `/agents/${id}/audit`, { key, body: { action: { description: 5 } } });
    assert.equal((await s.call("GET", "/")).status, 200);
  })],
  ["wrong input types get 400, not a crash", withServer(async (s) => {
    const key = await s.signUp();
    const id = await s.newAgent(key);
    const audit = `/agents/${id}/audit`;
    for (const action of [{ domain: {} }, { domain: ["a"] }, { description: {} }, { type: 7 }, { description: "a\u0000b" }, [], "x", null]) {
      await rejects(s, "POST", audit, { key, body: { action } });
    }
    for (const body of [{ name: 5, role: "r", owner: "o" }, { name: "n", role: "r", owner: "o", jurisdiction: 5 },
      { name: "n", role: "r", owner: "o", purpose: {} }, { name: "n", role: "r", owner: "o", public_key_jwk: "x" }]) {
      await rejects(s, "POST", "/agents", { key, body });
    }
    await rejects(s, "POST", "/auth/login", { body: { email: {}, password: [] } });
    await rejects(s, "POST", "/auth/reset-password", { body: { email: 5 } });
    await rejects(s, "POST", "/auth/update-password", { body: { token: {}, password: 123456789 } });
    await rejects(s, "POST", `/agents/${id}/suspend`, { key, body: { reason: {} } });
    await rejects(s, "POST", "/webhooks/register", { key, body: { url: "https://example.com/h", events: "all" } });
    await rejects(s, "POST", "/auth/login", { raw: "[1,2]" });
    await rejects(s, "GET", `${audit}?before[x]=1`, { key });
    await rejects(s, "GET", `${audit}?limit=-5`, { key });
  })],
  ["a valid password reset still works", withServer(async (s) => {
    await s.signUp();
    const login = await s.call("POST", "/auth/login", { body: { email: "dev@example.test", password: "local-test-password" } });
    // What the emailed reset link carries.
    const token = s.supabase.accessToken(login.body.developer.id, "otp");
    const r = await s.call("POST", "/auth/update-password", { body: { token, password: "a-new-password" } });
    assert.equal(r.status, 200, r.text);
    assert.equal((await s.call("POST", "/auth/login", { body: { email: "dev@example.test", password: "a-new-password" } })).status, 200);
  })],
  ["a database outage is an error, not a wrong answer", withServer(async (s) => {
    const key = await s.signUp();
    const id = await s.newAgent(key);
    s.supabase.fail.add("GET api_keys");
    await rejects(s, "GET", "/agents", { key }, 500);
    s.supabase.fail.clear();
    s.supabase.fail.add("HEAD agents");
    await rejects(s, "POST", "/agents", { key, body: { name: "n", role: "r", owner: "o" } }, 500);
    s.supabase.fail.clear();
    assert.equal((await s.call("GET", `/agents/${id}`, { key })).status, 200);
  })],
];
