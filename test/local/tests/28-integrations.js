// The Zapier steps and the n8n workflow, run against the local server.
const fs = require("fs");
const path = require("path");
const app = require("../../../integrations/zapier/app.js");
const { boot, assert, ROOT } = require("../helpers");

const API = "https://api.aivildev.com";
const PASSWORD = "local-test-password";

// The part of Zapier's z object the steps use, pointed at the local server.
const zapier = (s, authData) => {
  const z = {
    errors: { Error: class extends Error { constructor(message, code, status) { super(message); this.code = code; this.status = status; } } },
    request: async (options) => {
      const request = app.beforeRequest.reduce((r, fn) => fn(r, z, { authData }), { ...options, headers: {} });
      assert.ok(request.url.startsWith(API + "/"), request.url);
      const r = await s.call(request.method, request.url.slice(API.length), { headers: request.headers, body: request.body });
      return { status: r.status, data: r.body };
    },
  };
  return z;
};

module.exports = [
  ["zapier: check, wait for the owner, claim once, report", async () => {
    const s = await boot();
    try {
      const admin = await s.signUp("dev@example.test", PASSWORD);
      const id = await s.newAgent(admin, { policy: { spending_limit: 100, requires_human_signoff_over: 50 } });
      const apiKey = (await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "zap" } })).body.api_key;
      const authData = { apiKey, agentId: id };
      const z = zapier(s, authData);
      const run = (step, inputData) => step.operation.perform(z, { authData, inputData });

      assert.equal((await app.authentication.test(z, { authData })).id, id);
      await assert.rejects(app.authentication.test(z, { authData: { apiKey: admin, agentId: id } }), /not an admin key/);

      const small = await run(app.creates.check_action, { type: "purchase", amount: "10", domain: "v.com", description: "Towels" });
      assert.equal(small.allowed, true);
      const action = { type: "purchase", amount: "60", domain: "v.com", description: "Licences" };
      const big = await run(app.creates.check_action, action);
      assert.deepEqual([big.allowed, big.status], [false, "ESCALATE"]);

      const found = async () => (await run(app.searches.get_approval, { approval_id: big.approval_id }))[0];
      assert.equal((await found()).approved, false);
      await assert.rejects(run(app.creates.claim_approval, { ...action, approval_id: big.approval_id }), /not approved/);

      const [{ id: developer }] = (await s.supabase.db.query("select id from developers")).rows;
      const decided = await s.call("POST", `/approvals/${big.approval_id}/approve`, { key: s.supabase.accessToken(developer), body: { password: PASSWORD } });
      assert.equal(decided.status, 200, decided.text);

      assert.equal((await found()).approved, true);
      assert.equal((await run(app.creates.claim_approval, { ...action, approval_id: big.approval_id })).claimed, true);
      await assert.rejects(run(app.creates.claim_approval, { ...action, approval_id: big.approval_id }), /already been used/);
      assert.equal((await run(app.creates.report_result, { approval_id: big.approval_id, outcome: "executed" })).status, "reported_executed");

      // No answer is never an approval.
      await assert.rejects(app.creates.check_action.operation.perform(zapier(s, { apiKey: "aivil_agt_wrong", agentId: id }),
        { authData: { apiKey: "aivil_agt_wrong", agentId: id }, inputData: action }));
    } finally { await s.stop(); }
  }],
  ["n8n: the workflow's request gets a verdict its condition can read", async () => {
    const flow = JSON.parse(fs.readFileSync(path.join(ROOT, "integrations", "n8n", "aivil-check.json"), "utf8"));
    const node = (name) => flow.nodes.find((n) => n.name === name);
    for (const [from, { main }] of Object.entries(flow.connections)) {
      for (const to of [from, ...main.flat().map((c) => c.node)]) assert.ok(node(to), to);
    }
    const ask = node("Ask AIVIL").parameters;
    assert.equal(node("Approved?").parameters.conditions.conditions[0].leftValue, "={{ $json.verdict.status }}");

    const s = await boot();
    try {
      const admin = await s.signUp();
      const id = await s.newAgent(admin);
      const key = (await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "n8n" } })).body.api_key;
      const route = ask.url.slice(API.length).replace("AGT-XXXXXXXX", id);
      const r = await s.call(ask.method, route, { key, body: JSON.parse(ask.jsonBody) });
      assert.equal(r.body.verdict.status, "APPROVED", r.text);
    } finally { await s.stop(); }
  }],
];
