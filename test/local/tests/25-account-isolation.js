// Account B, with every kind of credential it holds, against everything of
// account A: nothing may be read and nothing may change. All data is made up.
const { boot, rows, assert } = require("../helpers");

const SECRET = "secret-of-account-a";
const PASSWORD = "local-test-password";
const action = (amount) => ({ type: "purchase", amount, domain: "vendor.com", description: SECRET });

async function scenario(fn) {
  const s = await boot();
  try {
    const account = async (email) => {
      const admin = await s.signUp(email, PASSWORD);
      const [{ id }] = await rows(s, `select id from developers where email = '${email}'`);
      return { admin, developer: id, owner: s.supabase.accessToken(id) };
    };
    const a = await account("owner.a@example.test");
    const b = await account("owner.b@example.test");
    a.agent = await s.newAgent(a.admin, { name: `${SECRET} agent`, policy: { spending_limit: 100, requires_human_signoff_over: 50 } });
    a.agentKey = (await s.call("POST", `/agents/${a.agent}/keys`, { key: a.admin, body: { name: `${SECRET} key` } })).body;
    await s.call("POST", `/agents/${a.agent}/audit`, { key: a.agentKey.api_key, body: { action: action(10) } });
    a.approval = (await s.call("POST", `/agents/${a.agent}/audit`, { key: a.agentKey.api_key, body: { action: action(60) } })).body.verdict.approval_id;
    assert.ok(a.approval);
    a.adminKeyId = (await s.call("GET", "/account/keys", { key: a.owner })).body.keys[0].id;
    b.agent = await s.newAgent(b.admin, { name: "Agent of B" });
    b.agentKey = (await s.call("POST", `/agents/${b.agent}/keys`, { key: b.admin, body: {} })).body.api_key;
    await fn(s, a, b);
  } finally { s.stop(); }
}

const snapshot = async (s, developer) => JSON.stringify(await Promise.all([
  `select status, spent_today, policy, blocked_count from agents where developer_id = '${developer}'`,
  `select id, verdict from audit_log where developer_id = '${developer}' order by created_at, id`,
  `select id, state from approval_requests where developer_id = '${developer}'`,
  `select id, is_active from api_keys where developer_id = '${developer}' order by id`,
  `select webhook_url, plan from developers where id = '${developer}'`,
].map((sql) => rows(s, sql))));

module.exports = [
  ["another account can read nothing of this one, with any of its credentials", () => scenario(async (s, a, b) => {
    const agent = `/agents/${a.agent}`;
    for (const key of [b.admin, b.agentKey, b.owner]) {
      for (const path of ["/agents", agent, `/agents/name/${encodeURIComponent(`${SECRET} agent`)}`, `${agent}/audit`, `${agent}/keys`,
        `${agent}/approvals/${a.approval}`, "/approvals", `/approvals/${a.approval}`, "/account/keys", "/me", "/stats"]) {
        const r = await s.call("GET", path, { key });
        assert.ok(!r.text.includes(SECRET) && !r.text.includes("owner.a@") && !r.text.includes(a.developer), `${path}: ${r.status} ${r.text}`);
        // The audit list answers another account with an empty list, not an error.
        if (path === `${agent}/audit` && r.status === 200) assert.deepEqual(r.body.logs, []);
        else if (path.includes(a.agent) || path.includes(a.approval)) assert.ok([401, 403, 404].includes(r.status), `${path}: ${r.status}`);
      }
    }
    assert.equal((await s.call("GET", "/stats", { key: b.admin })).body.stats?.total_transactions ?? 0, 0);
  })],

  ["another account can change nothing of this one", () => scenario(async (s, a, b) => {
    const before = await snapshot(s, a.developer);
    const agent = `/agents/${a.agent}`;
    const attempts = [
      ["PATCH", `${agent}/policy`, { policy: { spending_limit: 1e6 } }],
      ["POST", `${agent}/suspend`, {}], ["POST", `${agent}/reactivate`, {}], ["POST", `${agent}/retire`, {}],
      ["POST", `${agent}/audit`, { action: action(1) }],
      ["POST", `${agent}/keys`, {}], ["POST", `${agent}/keys/${a.agentKey.key.id}/rotate`, {}], ["POST", `${agent}/keys/${a.agentKey.key.id}/revoke`, {}],
      ["POST", `${agent}/approvals/${a.approval}/claim`, { action: action(60) }],
      ["POST", `${agent}/approvals/${a.approval}/result`, { outcome: "executed" }],
      // B's own agent in the address, A's approval or key behind it.
      ["POST", `/agents/${b.agent}/approvals/${a.approval}/claim`, { action: action(60) }],
      ["POST", `/agents/${b.agent}/keys/${a.agentKey.key.id}/revoke`, {}],
      ["POST", `/approvals/${a.approval}/approve`, { password: PASSWORD }], ["POST", `/approvals/${a.approval}/reject`, {}],
      ["POST", `/account/keys/${a.adminKeyId}/rotate`, { password: PASSWORD }], ["POST", `/account/keys/${a.adminKeyId}/revoke`, { password: PASSWORD }],
      ["POST", "/webhooks/register", { url: "https://hooks.example.test/b" }],
    ];
    for (const key of [b.admin, b.agentKey, b.owner]) {
      for (const [method, path, body] of attempts) {
        const r = await s.call(method, path, { key, body });
        assert.ok(!r.text.includes(SECRET), `${method} ${path}: ${r.text}`);
        if (path !== "/webhooks/register") assert.ok(r.status >= 400, `${method} ${path}: ${r.status} ${r.text}`);
      }
    }
    assert.equal(await snapshot(s, a.developer), before);
  })],
];
