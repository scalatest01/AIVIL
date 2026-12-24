const { boot, rows, assert } = require("../helpers");

const withServer = (fn) => async () => {
  const s = await boot();
  try { await fn(s, await s.signUp()); } finally { s.stop(); }
};

const invalid = [
  null, "x", [], 5,
  { unknown_field: 1 }, { version: "v9" }, { jurisdiction: "x" }, { __proto__x: 1 },
  ...["spending_limit", "requires_human_signoff_over"].flatMap((f) =>
    [-1, "100", "none", null, true, [], {}, 1e10].map((v) => ({ [f]: v }))),
  ...["allowed_topics", "blocked_topics", "allowed_actions", "restricted_domains"].flatMap((f) =>
    ["x", null, {}, [1], [""], [null], ["a".repeat(300)], Array(101).fill("a.com")].map((v) => ({ [f]: v }))),
  ...["GAMBLING.com", "https://x.com", "x.com/path", "x.com.", "*", "*.", "a b.com", "*.*.com", "x.com:443"]
    .map((d) => ({ restricted_domains: [d] })),
  { enforcement_mode: "off" }, { enforcement_mode: null }, { rogue_detection: "never" },
  { max_requests_per_hour: 1.5 }, { max_requests_per_hour: -1 }, { max_requests_per_hour: "200" },
];

module.exports = [
  ["every invalid policy is refused on create", withServer(async (s, key) => {
    for (const policy of invalid) {
      const r = await s.call("POST", "/agents", { key, body: { name: "n", role: "r", owner: "o", policy } });
      assert.equal(r.status, 400, `${JSON.stringify(policy).slice(0, 80)} gave ${r.status}: ${r.text.slice(0, 200)}`);
    }
    assert.equal((await rows(s, "select count(*)::int as n from agents"))[0].n, 0);
  })],
  ["every invalid policy is refused on update and changes nothing", withServer(async (s, key) => {
    const id = await s.newAgent(key);
    const before = (await rows(s, "select policy from agents"))[0].policy;
    for (const policy of [...invalid, {}]) {
      const r = await s.call("PATCH", `/agents/${id}/policy`, { key, body: { policy } });
      assert.equal(r.status, 400, `${JSON.stringify(policy).slice(0, 80)} gave ${r.status}: ${r.text.slice(0, 200)}`);
    }
    assert.deepEqual((await rows(s, "select policy from agents"))[0].policy, before);
  })],
  ["the fields the dashboard, docs and MCP send are accepted", withServer(async (s, key) => {
    const policy = {
      spending_limit: 0, requires_human_signoff_over: 0, allowed_topics: ["vendors"], blocked_topics: [],
      allowed_actions: [], restricted_domains: ["*.gambling", "*.adult", "evil.example.com"],
      enforcement_mode: "custom", rogue_detection: "manual", max_requests_per_hour: 0,
    };
    const id = await s.newAgent(key, { policy });
    const r = await s.call("PATCH", `/agents/${id}/policy`, { key, body: { policy: { spending_limit: 250.5 } } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.policy.spending_limit, 250.5);
  })],
  ["a bad policy already in the database blocks instead of approving", withServer(async (s, key) => {
    const id = await s.newAgent(key);
    for (const bad of [{ spending_limit: "none" }, { requires_human_signoff_over: "none" }, { restricted_domains: "x" },
      { blocked_topics: {} }, { allowed_topics: [5] }, { spending_limit: null, blocked_topics: 7 }]) {
      await s.supabase.db.query("update agents set policy = $1", [JSON.stringify(bad)]);
      const r = await s.call("POST", `/agents/${id}/audit`, { key, body: { action: { amount: 1000000, domain: "a.com" } } });
      assert.equal(r.body.verdict?.status, "BLOCKED", `${JSON.stringify(bad)}: ${r.text}`);
      assert.ok(r.body.verdict.flags.includes("INVALID_POLICY"), r.text);
    }
  })],
];
