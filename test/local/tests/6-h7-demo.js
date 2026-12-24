const { boot, rows, assert } = require("../helpers");

const demo = { key: "aivil_demo" };
const withBoth = (fn) => async () => {
  const s = await boot();
  try {
    const key = await s.signUp();
    const id = await s.newAgent(key);
    await fn(s, key, id);
  } finally { s.stop(); }
};
const snapshot = async (s) => JSON.stringify(await Promise.all(
  ["developers", "api_keys", "agents", "audit_log", "policy_history"].map((t) => rows(s, `select * from ${t} order by 1`))));
const audit = (s, id, amount = 1) => s.call("POST", `/agents/${id}/audit`, { ...demo, body: { action: { amount } } });

module.exports = [
  ["the demo key cannot see or audit a real agent", withBoth(async (s, key, id) => {
    for (const [method, route, body] of [
      ["POST", `/agents/${id}/audit`, { action: { amount: 1 } }],
      ["POST", "/agents/AGT-NOTREAL/audit", { action: { amount: 1 } }],
      ["GET", `/agents/${id}`], ["GET", `/agents/${id}/audit`], ["GET", "/agents/name/Buyer"],
    ]) {
      const r = await s.call(method, route, { ...demo, body });
      assert.equal(r.status, 404, `${method} ${route} gave ${r.status}: ${r.text}`);
      assert.doesNotMatch(r.text, /APPROVED|Buyer|signature/);
    }
  })],
  ["the demo key cannot write anything", withBoth(async (s, key, id) => {
    const before = await snapshot(s);
    for (const target of [id, "AGT-DEMO001"]) {
      for (const [method, route, body] of [
        ["POST", "/agents", { name: "n", role: "r", owner: "o" }],
        ["PATCH", `/agents/${target}/policy`, { policy: { spending_limit: 5 } }],
        ["POST", `/agents/${target}/suspend`, {}], ["POST", `/agents/${target}/reactivate`, {}],
        ["POST", `/agents/${target}/retire`, {}],
        ["POST", "/webhooks/register", { url: "https://example.com/h" }],
      ]) {
        const r = await s.call(method, route, { ...demo, body });
        assert.equal(r.status, 403, `${method} ${route} gave ${r.status}: ${r.text}`);
      }
    }
    assert.equal(await snapshot(s), before);
    assert.deepEqual(s.supabase.errors, []);
  })],
  ["demo verdicts are unsigned, unlogged and marked", withBoth(async (s) => {
    for (const [amount, status] of [[1, "APPROVED"], [60, "ESCALATE"], [500, "BLOCKED"]]) {
      const r = await audit(s, "AGT-DEMO001", amount);
      const v = r.body.verdict;
      assert.equal(v.status, status, r.text);
      assert.equal(r.body.demo, true);
      assert.equal(v.demo, true);
      assert.equal(v.signature, null);
      assert.equal(v.audit_id, null);
      assert.equal(v.agent_registry, undefined);
      assert.match(v.message, /^DEMO/);
    }
  })],
  ["every demo read is marked and carries no signature", withBoth(async (s) => {
    for (const route of ["/agents", "/agents/AGT-DEMO002", "/agents/name/Research%20Agent", "/agents/AGT-DEMO001/audit", "/me", "/stats"]) {
      const r = await s.call("GET", route, demo);
      assert.equal(r.status, 200, `${route}: ${r.text}`);
      assert.equal(r.body.demo, true, route);
      for (const log of r.body.logs || []) assert.equal(log.signature, null);
    }
  })],
  ["a real key is not treated as demo", withBoth(async (s, key, id) => {
    const r = await s.call("POST", `/agents/${id}/audit`, { key, body: { action: { amount: 1 } } });
    assert.equal(r.body.demo, undefined);
    assert.match(r.body.verdict.signature, /^[0-9a-f]{64}$/);
  })],
];
