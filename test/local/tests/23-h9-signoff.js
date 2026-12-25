// H9: an amount that needs human sign-off must never come out as approved.
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const { spawn } = require("child_process");
const AIVIL = require("../../../index.js");
const { boot, rows, assert, ROOT } = require("../helpers");

const agentOf = async (s, id) => (await rows(s, `select * from agents where id = '${id}'`))[0];
const logs = (s) => rows(s, "select verdict, action_amount from audit_log");

// A server and one agent with a $100 daily limit and sign-off from $50.
const withAgent = (fn, policy = { spending_limit: 100, requires_human_signoff_over: 50 }) => async () => {
  const s = await boot();
  try {
    const admin = await s.signUp();
    const id = await s.newAgent(admin, policy ? { policy } : {});
    const audit = (action, key = admin) => s.call("POST", `/agents/${id}/audit`, { key, body: { action } });
    const status = async (amount, type = "purchase") => {
      const r = await audit({ type, amount });
      assert.equal(r.status, 200, r.text);
      return r.body.verdict.status;
    };
    await fn({ s, admin, id, audit, status });
  } finally { s.stop(); }
};

// mcp-server.js with its fixed API address redirected to apiUrl.
async function withMcp(apiUrl, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-h9-"));
  let mcp, exited, log = "";
  try {
    fs.writeFileSync(path.join(dir, "redirect.js"), `const real = global.fetch;
      global.fetch = (url, options) => real(String(url).replace("https://api.aivildev.com", ${JSON.stringify(apiUrl)}), options);`);
    mcp = spawn(process.execPath, ["--require", path.join(dir, "redirect.js"), path.join(ROOT, "mcp-server.js")], {
      cwd: dir, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_PATH: path.join(ROOT, "test", "local", "node_modules"), AIVIL_BIND_HOST: "127.0.0.1" },
    });
    exited = new Promise((resolve) => mcp.on("close", resolve));
    mcp.stdout.on("data", (d) => (log += d));
    mcp.stderr.on("data", (d) => (log += d));
    for (let i = 0; !log.includes("MCP endpoint"); i++) {
      if (i > 100 || mcp.exitCode !== null) throw new Error(`MCP server did not start:\n${log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    await fn(async (name, args) => {
      const res = await fetch("http://127.0.0.1:3003/mcp", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }), signal: AbortSignal.timeout(30000) });
      const { result } = await res.json();
      return { ...JSON.parse(result.content[0].text), isError: result.isError };
    });
  } finally {
    if (mcp) { mcp.kill(); await exited; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// An API that answers whatever the test says.
async function withStub(fn) {
  const stub = { reply: null };
  const server = http.createServer((req, res) => {
    req.resume();
    const [status, body, headers] = stub.reply(req) || [];
    if (status) { res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(body); }
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  stub.url = `http://127.0.0.1:${server.address().port}`;
  try { await fn(stub); } finally { server.closeAllConnections(); server.close(); }
}

const stored = async (s, id) => { const { version, jurisdiction, ...policy } = (await agentOf(s, id)).policy; return policy; };

module.exports = [
  ["sign-off starts at the threshold itself, the limit still comes first", withAgent(async ({ s, id, status }) => {
    for (const [amount, expected] of [[49.99, "APPROVED"], [50, "ESCALATE"], [50.01, "ESCALATE"], [50.02, "BLOCKED"]]) {
      // 50.02 on top of the 49.99 already spent passes the $100 limit.
      assert.equal(await status(amount), expected, `$${amount}`);
    }
    const agent = await agentOf(s, id);
    assert.equal(Number(agent.spent_today), 49.99, "an escalated amount was counted as spent");
    assert.equal(agent.escalated_count, 2);
  })],

  ["without a policy the threshold is $50", withAgent(async ({ status }) => {
    assert.equal(await status(49.99), "APPROVED");
    assert.equal(await status(50), "ESCALATE");
  }, null)],

  ["a threshold of 0 sends every cost to a person, but not a free action", withAgent(async ({ status }) => {
    assert.equal(await status(0.01), "ESCALATE");
    assert.equal(await status(0, "search"), "APPROVED");
  }, { spending_limit: 100, requires_human_signoff_over: 0 })],

  ["a spending limit of 0 still blocks every cost, whatever the threshold", withAgent(async ({ status }) => {
    for (const amount of [0.01, 50, 1000]) assert.equal(await status(amount), "BLOCKED");
    assert.equal(await status(0), "APPROVED");
  }, { spending_limit: 0, requires_human_signoff_over: 50 })],

  ["another shape of request does not get around sign-off", withAgent(async ({ s, admin, id, audit }) => {
    const { body: made } = await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "a" } });
    const key = made.api_key;
    const post = (body) => s.call("POST", `/agents/${id}/audit`, { key, ...body });
    for (const body of [
      { body: { type: "purchase", amount: 50 } }, { body: { action_type: "purchase", action_amount: 50 } },
      { body: { action: { type: "search", amount: 50 } } }, { body: { action: { amount: 50 } } },
      { raw: '{"action":{"type":"purchase","amount":1,"amount":50}}' },
    ]) {
      const r = await post(body);
      assert.equal(r.body.verdict?.status, "ESCALATE", JSON.stringify(body) + r.text);
    }
    for (const amount of ["50", -50, 49.999, null, [50]]) assert.equal((await audit({ type: "purchase", amount }, key)).status, 400, JSON.stringify(amount));
    // The agent cannot move its own threshold or make itself a fresh budget.
    assert.equal((await s.call("PATCH", `/agents/${id}/policy`, { key, body: { policy: { requires_human_signoff_over: 1000 } } })).status, 403);
    assert.equal((await s.call("POST", "/agents", { key, body: { name: "B", role: "r", owner: "o" } })).status, 403);
  })],

  ["50 concurrent requests at the threshold: none is approved", withAgent(async ({ s, id, status }) => {
    const all = await Promise.all(Array.from({ length: 50 }, () => status(50)));
    assert.deepEqual([...new Set(all)], ["ESCALATE"]);
    assert.equal(Number((await agentOf(s, id)).spent_today), 0);
  })],

  ["concurrent requests just under the threshold still stop at the limit", withAgent(async ({ s, status }) => {
    const all = await Promise.all(Array.from({ length: 50 }, (_, i) => status(i % 2 ? 49.99 : 50)));
    assert.equal(all.filter((v) => v === "APPROVED").length, 2);
    assert.ok((await logs(s)).every((l) => l.verdict !== "APPROVED" || Number(l.action_amount) < 50));
  })],

  ["a database without migration 005 gives no verdict at the threshold", withAgent(async ({ s, audit, status }) => {
    // Only the old function: the file as a whole refuses to run over migration 006.
    const old = fs.readFileSync(path.join(ROOT, "migrations", "001_record_audit.sql"), "utf8").replace(/\r\n/g, "\n");
    const now = fs.readFileSync(path.join(ROOT, "migrations", "006_approvals.sql"), "utf8").replace(/\r\n/g, "\n");
    const fn = (text) => text.slice(text.indexOf("-- BEGIN record_audit"), text.indexOf("-- END record_audit"));
    await s.supabase.db.exec(fn(old));
    const r = await audit({ type: "purchase", amount: 50 });
    assert.equal(r.status, 503, r.text);
    assert.deepEqual(await logs(s), []);
    assert.equal(await status(49), "APPROVED");
    await s.supabase.db.exec(fn(now));
    assert.equal(await status(50), "ESCALATE");
  })],

  ["the demo answers by each demo agent's own limit and threshold", withAgent(async ({ s }) => {
    for (const [agent, amount, expected] of [["AGT-DEMO001", 49.99, "APPROVED"], ["AGT-DEMO001", 50, "ESCALATE"],
      ["AGT-DEMO001", 100.01, "BLOCKED"], ["AGT-DEMO002", 0.01, "BLOCKED"], ["AGT-DEMO002", 50, "BLOCKED"]]) {
      const r = await s.call("POST", `/agents/${agent}/audit`, { key: "aivil_demo", body: { action: { type: "purchase", amount } } });
      assert.equal(r.body.verdict.status, expected, `${agent} $${amount}: ${r.text}`);
    }
  })],

  ["two policy edits at once: one wins, the other is told", withAgent(async ({ s, admin, id }) => {
    for (let round = 0; round < 5; round++) {
      await s.supabase.db.exec("update agents set policy_updated_at = null; delete from policy_history");
      const patch = (policy) => s.call("PATCH", `/agents/${id}/policy`, { key: admin, body: { policy } });
      const both = await Promise.all([patch({ spending_limit: 0 }), patch({ requires_human_signoff_over: 1000 })]);
      const winners = both.filter((r) => r.status === 200);
      assert.equal(winners.length, 1, both.map((r) => r.text).join(" "));
      assert.ok([409, 429].includes(both.find((r) => r.status !== 200).status));
      assert.deepEqual((await agentOf(s, id)).policy, winners[0].body.policy);
      assert.equal((await rows(s, "select 1 from policy_history where active_to is null")).length, 1);
    }
  })],

  ["the database refuses a verdict that does not match its own decision", withAgent(async ({ s, id }) => {
    const agent = await agentOf(s, id);
    const lie = JSON.stringify(Object.fromEntries(["approved", "escalate", "over_limit", "blocked"].map(
      (k) => [k, { verdict: "APPROVED", reason: "r", flags: [], signature: "s" }])));
    const call = (amount, outcomes = lie) => s.supabase.db.query(
      `select record_audit('${agent.developer_id}', '${id}', '${JSON.stringify(agent.policy)}'::jsonb, ${amount}, '{}'::jsonb, now(), '${outcomes}'::jsonb) as r`);
    for (const amount of [50, 5000]) await assert.rejects(call(amount), /cannot be APPROVED/, String(amount));
    assert.deepEqual(await logs(s), []);
  })],

  ["a request stamped before midnight counts on the day it is decided", withAgent(async ({ s, id }) => {
    const agent = await agentOf(s, id);
    await s.supabase.db.exec("update agents set spent_today = 90, last_audit_date = now()");
    const outcomes = JSON.stringify({ approved: { verdict: "APPROVED", reason: "r", flags: [], signature: "s" },
      over_limit: { verdict: "BLOCKED", reason: "r", flags: [], signature: "s" } });
    const { rows: [{ r }] } = await s.supabase.db.query(
      `select record_audit('${agent.developer_id}', '${id}', '${JSON.stringify(agent.policy)}'::jsonb, 40, '{}'::jsonb, now() - interval '1 day', '${outcomes}'::jsonb) as r`);
    assert.equal(r.verdict, "BLOCKED");
    await s.supabase.db.exec("update agents set spent_today = 90, last_audit_date = now() - interval '2 days'");
    await s.supabase.db.query(
      `select record_audit('${agent.developer_id}', '${id}', '${JSON.stringify(agent.policy)}'::jsonb, 40, '{}'::jsonb, now() - interval '1 day', '${outcomes}'::jsonb)`);
    const after = await agentOf(s, id);
    assert.equal(Number(after.spent_today), 40);
    assert.equal(new Date(after.last_audit_date).toISOString().slice(0, 10), new Date().toISOString().slice(0, 10));
  })],

  ["MCP and API give the same policy and the same verdicts", withAgent(async ({ s, admin }) => {
    await withMcp(s.url, async (tool) => {
      const viaApi = async (policy) => s.newAgent(admin, policy ? { policy } : {});
      for (const policy of [{}, { spending_limit: 500 }, { spending_limit: 0 }, { spending_limit: 500, requires_human_signoff_over: 20 }]) {
        await s.supabase.db.exec("delete from policy_history; delete from agents");
        const made = await tool("aivil_create_agent", { api_key: admin, name: "m", role: "r", owner: "o", ...policy });
        assert.ok(made.agent_id, JSON.stringify(made));
        const found = await tool("aivil_get_or_create", { api_key: admin, name: "g", role: "r", owner: "o", ...policy });
        assert.ok(found.agent_id, JSON.stringify(found));
        const expected = await stored(s, await viaApi(policy));
        assert.deepEqual(await stored(s, made.agent_id), expected, JSON.stringify(policy));
        assert.deepEqual(await stored(s, found.agent_id), expected, JSON.stringify(policy));
      }
      await s.supabase.db.exec("delete from policy_history; delete from agents");
      const { agent_id } = await tool("aivil_create_agent", { api_key: admin, name: "m", role: "r", owner: "o", spending_limit: 500 });
      const ask = (action_amount) => tool("aivil_audit", { api_key: admin, agent_id, action_type: "purchase", action_amount });
      const low = await ask(10);
      assert.deepEqual([low.verdict, low.proceed, low.approval_required], ["APPROVED", true, false]);
      const high = await ask(200);
      assert.deepEqual([high.verdict, high.proceed, high.approval_required], ["ESCALATE", false, true]);
      assert.match(high.message, /Do NOT proceed/);
      // The threshold changes on its own, without the limit.
      await s.supabase.db.exec("update agents set policy_updated_at = null");
      assert.ok((await tool("aivil_update_policy", { api_key: admin, agent_id, requires_human_signoff_over: 5 })).success);
      assert.equal((await stored(s, agent_id)).spending_limit, 500);
      assert.equal((await ask(10)).verdict, "ESCALATE");
    });
  })],

  ["an approval can be followed end to end over MCP, which cannot decide one", withAgent(async ({ s, admin, id }) => {
    await withMcp(s.url, async (tool) => {
      const { body } = await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "k" } });
      const base = { api_key: body.api_key, agent_id: id };
      const action = { ...base, action_type: "purchase", action_amount: 60, description: "x" };
      const asked = await tool("aivil_audit", action);
      assert.deepEqual([asked.verdict, asked.proceed], ["ESCALATE", false], JSON.stringify(asked));
      const ids = { ...base, approval_id: asked.approval_id };
      assert.deepEqual([(await tool("aivil_get_approval", ids)).status, (await tool("aivil_claim_approval", { ...action, ...ids })).proceed], ["pending", false]);
      const [{ id: dev }] = await rows(s, "select id from developers");
      const approved = await s.call("POST", `/approvals/${asked.approval_id}/approve`, { key: s.supabase.accessToken(dev), body: { password: "local-test-password" } });
      assert.equal(approved.status, 200, approved.text);
      assert.equal((await tool("aivil_get_approval", ids)).proceed, false, "approved is not yet permission");
      assert.equal((await tool("aivil_claim_approval", { ...action, ...ids, action_amount: 61 })).proceed, false);
      assert.equal((await tool("aivil_claim_approval", { ...action, ...ids })).proceed, true);
      assert.equal((await tool("aivil_claim_approval", { ...action, ...ids })).proceed, false);
      assert.equal((await tool("aivil_report_execution", { ...ids, outcome: "executed" })).status, "reported_executed");
      const bad = await tool("aivil_claim_approval", { ...action, ...ids, approval_id: "../../x" });
      assert.deepEqual([bad.proceed, bad.isError], [false, true]);
    });
  })],

  ["MCP offers the threshold wherever it offers the limit, and no way to decide", async () => {
    const source = fs.readFileSync(path.join(ROOT, "mcp-server.js"), "utf8");
    assert.equal(source.match(/spending_limit: \{ type:/g).length, 3);
    assert.equal(source.match(/requires_human_signoff_over: \{ type:/g).length, 3);
    assert.doesNotMatch(source, /per transaction|\/approvals\/[^\`]*\/(approve|reject)|name: "aivil_(approve|reject)/);
  }],

  ["MCP says do not proceed for every answer that is not a verdict", async () => withStub(async (stub) => {
    await withMcp(stub.url, async (tool) => {
      const ask = () => tool("aivil_audit", { api_key: "aivil_agt_x", agent_id: "AGT-1", action_type: "purchase", action_amount: 75 });
      const ok = { success: true, verdict: { status: "APPROVED", agent_id: "AGT-1", flags: [] } };
      stub.reply = () => [200, JSON.stringify(ok)];
      assert.equal((await ask()).proceed, true);
      const with_ = (change) => JSON.stringify({ ...ok, verdict: { ...ok.verdict, ...change } });
      for (const [what, reply] of [
        ["server error", [500, JSON.stringify(ok)]], ["unavailable", [503, JSON.stringify(ok)]],
        ["refusal", [429, '{"error":"Slow down"}']], ["not JSON", [200, "<html>APPROVED</html>"]],
        ["null", [200, "null"]], ["a list", [200, "[]"]], ["empty", [200, "{}"]],
        ["no success", [200, JSON.stringify({ verdict: ok.verdict })]],
        ["another agent", [200, with_({ agent_id: "AGT-2" })]], ["unknown status", [200, with_({ status: "approved" })]],
        ["approved but needs sign-off", [200, with_({ flags: ["NEEDS_SIGNOFF"] })]], ["bad flags", [200, with_({ flags: "none" })]],
        ["redirect", [307, "", { Location: "/elsewhere" }]], ["no answer", []],
      ]) {
        stub.reply = (req) => (req.url === "/elsewhere" ? [200, JSON.stringify(ok)] : reply);
        const r = await ask();
        assert.equal(r.isError, true, what);
        assert.equal(r.proceed, false, what);
        assert.equal(r.verdict, undefined, what);
        assert.match(r.error, /Do not proceed\.$/, what);
      }
      // A demo verdict is shown, but authorises nothing.
      stub.reply = () => [200, JSON.stringify({ success: true, verdict: { ...ok.verdict, demo: true } })];
      assert.equal((await ask()).proceed, false);
    });
  })],

  ["the SDK's opt-in approval during an outage never covers money", async () => {
    const real = global.fetch;
    global.fetch = async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); };
    try {
      const sdk = new AIVIL({ apiKey: "aivil_agt_x", retries: 0, fallback: "approve", allowFallbackApproval: true });
      const status = async (action) => (await sdk.audit("AGT-1", action)).status;
      for (const action of [{ type: "purchase", amount: 0.01 }, { type: "search", amount: 5 }, { type: "purchase" }, { amount: "0" }, {}]) {
        assert.equal(await status(action), "ESCALATE", JSON.stringify(action));
      }
      assert.equal(await status({ type: "search" }), "APPROVED");
      assert.equal(await status({ type: "purchase", amount: 0 }), "APPROVED");
    } finally { global.fetch = real; }
  }],
];
