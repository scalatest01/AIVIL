// Tasks, failures, cost, last seen, duplicate work and stopping every agent.
const fs = require("fs");
const path = require("path");
const { boot, rows, assert, ROOT } = require("../helpers");

const setup = (fn) => async () => {
  const s = await boot();
  try {
    const admin = await s.signUp();
    const make = async () => {
      const id = await s.newAgent(admin, { policy: { spending_limit: 100 } });
      const key = (await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "k" } })).body.api_key;
      return { id, key,
        start: (name) => s.call("POST", `/agents/${id}/tasks`, { key, body: { name } }),
        finish: (task, body) => s.call("POST", `/agents/${id}/tasks/${task}`, { key, body }),
        beat: () => s.call("POST", `/agents/${id}/heartbeat`, { key, body: {} }) };
    };
    const activity = async () => (await s.call("GET", "/activity", { key: admin })).body;
    await fn({ s, admin, make, activity });
  } finally { s.stop(); }
};

module.exports = [
  ["tasks record results, cost and when the agent was last heard from", setup(async ({ make, activity }) => {
    const a = await make();
    const one = (await a.start("Send invoices")).body.task_id;
    assert.equal((await a.finish(one, { status: "done", cost_usd: 0.25 })).status, 200);
    assert.equal((await a.finish(one, { status: "failed" })).status, 404, "finished twice");
    const two = (await a.start("Send invoices")).body.task_id;
    await a.finish(two, { status: "failed", note: "mail server down", cost_usd: 0.05 });
    const view = await activity();
    const [row] = view.agents;
    assert.deepEqual([row.done, row.failed, row.running, row.success_rate, row.cost_30d], [1, 1, 0, 50, 0.3]);
    assert.ok(row.last_seen && view.tasks.length === 2);
  })],

  ["the same running task is not started twice, by any agent", setup(async ({ s, admin, make }) => {
    const [a, b] = [await make(), await make()];
    const first = (await a.start("Order boxes")).body.task_id;
    const again = await b.start("order BOXES");
    assert.equal(again.status, 409, again.text);
    assert.equal(again.body.code, "DUPLICATE_TASK");
    assert.equal((await b.finish(first, { status: "done" })).status, 404, "another agent finished it");
    assert.equal((await s.call("POST", `/activity/tasks/${first}/close`, { key: admin, body: {} })).status, 200);
    assert.equal((await b.start("Order boxes")).status, 200);
  })],

  ["a daily cost limit stops new tasks", setup(async ({ s, admin, make }) => {
    const a = await make();
    const r = await s.call("PATCH", `/agents/${a.id}/policy`, { key: admin, body: { policy: { daily_cost_limit: 1 } } });
    assert.equal(r.status, 200, r.text);
    const t = (await a.start("one")).body.task_id;
    await a.finish(t, { status: "done", cost_usd: 1 });
    assert.equal((await a.start("two")).body.code, "COST_LIMIT");
  })],

  ["stop all suspends every agent, and an agent key cannot use it or see others", setup(async ({ s, admin, make, activity }) => {
    const [a, b] = [await make(), await make()];
    assert.equal((await a.beat()).body.proceed, true);
    assert.equal((await s.call("POST", "/agents/suspend-all", { key: a.key, body: {} })).status, 403);
    assert.equal((await s.call("GET", "/activity", { key: a.key })).status, 403);
    assert.equal((await s.call("POST", `/agents/${b.id}/tasks`, { key: a.key, body: { name: "x" } })).status, 403);
    assert.equal((await s.call("POST", "/agents/suspend-all", { key: admin, body: {} })).body.suspended, 2);
    assert.equal((await a.beat()).body.proceed, false);
    assert.equal((await b.start("x")).body.code, "AGENT_NOT_ACTIVE");
    assert.ok((await activity()).agents.every((x) => x.status === "suspended"));
    assert.equal((await rows(s, "select * from audit_log where action_type = 'SUSPEND'")).length, 2);
  })],

  ["another account sees and changes nothing", setup(async ({ s, make, activity }) => {
    const a = await make();
    const task = (await a.start("private")).body.task_id;
    const other = await s.signUp("other@example.test");
    assert.deepEqual((await s.call("GET", "/activity", { key: other })).body.tasks, []);
    assert.equal((await s.call("POST", `/activity/tasks/${task}/close`, { key: other, body: {} })).status, 404);
    assert.equal((await s.call("POST", `/agents/${a.id}/tasks`, { key: other, body: { name: "x" } })).status, 404);
    assert.equal((await s.call("POST", "/agents/suspend-all", { key: other, body: {} })).body.suspended, 0);
    assert.equal((await activity()).agents[0].status, "active");
  })],

  ["schema.sql and migration 009 agree, and the migration runs twice", setup(async ({ s }) => {
    const text = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
    const cut = (t) => t.slice(t.indexOf("-- BEGIN agent_tasks"), t.indexOf("-- END agent_tasks"));
    assert.equal(cut(text("schema.sql")), cut(text("migrations/009_agent_tasks.sql")));
    await s.supabase.db.exec(text("migrations/009_agent_tasks.sql"));
    await s.supabase.db.exec(text("migrations/009_agent_tasks.sql"));
  })],
];
