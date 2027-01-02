// Tasks that wait for others, tasks that run side by side, and performance.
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
      return { id,
        create: (name, after) => s.call("POST", `/agents/${id}/tasks`, { key, body: { name, ...(after && { after }) } }),
        go: (task) => s.call("POST", `/agents/${id}/tasks/${task}/start`, { key, body: {} }),
        finish: (task, status = "done", cost_usd = 0) => s.call("POST", `/agents/${id}/tasks/${task}`, { key, body: { status, cost_usd } }) };
    };
    const activity = async () => (await s.call("GET", "/activity", { key: admin })).body;
    await fn({ s, admin, make, activity });
  } finally { s.stop(); }
};

module.exports = [
  ["two tasks run side by side and a third waits for both", setup(async ({ make }) => {
    const [a, b] = [await make(), await make()];
    const one = (await a.create("Collect sales")).body;
    const two = (await b.create("Collect costs")).body;
    assert.deepEqual([one.status, two.status], ["running", "running"]);
    const three = (await a.create("Write report", [one.task_id, two.task_id])).body;
    assert.deepEqual([three.status, three.proceed, three.waiting_for.length], ["waiting", false, 2]);
    assert.equal((await a.finish(three.task_id)).status, 404, "finished without starting");
    await a.finish(one.task_id);
    assert.deepEqual((await a.go(three.task_id)).body.waiting_for, ["Collect costs"]);
    await b.finish(two.task_id);
    const both = await Promise.all([a.go(three.task_id), a.go(three.task_id)]);
    assert.equal(both.filter((r) => r.body.proceed === true).length, 1, "started twice: " + both.map((r) => r.text));
    assert.equal((await a.finish(three.task_id)).status, 200);
  })],

  ["a failure stops everything that waited for it", setup(async ({ make, activity }) => {
    const a = await make();
    const first = (await a.create("Download file")).body.task_id;
    const second = (await a.create("Clean file", [first])).body.task_id;
    const third = (await a.create("Send file", [second])).body.task_id;
    assert.equal((await a.create("clean FILE")).body.code, "DUPLICATE_TASK");
    await a.finish(first, "failed");
    const view = await activity();
    const status = Object.fromEntries(view.tasks.map((t) => [t.name, t.status]));
    assert.deepEqual(status, { "Download file": "failed", "Clean file": "skipped", "Send file": "skipped" });
    assert.equal((await a.go(third)).body.code, "NOT_WAITING");
    assert.equal((await a.create("Archive", [second])).body.code, "DEPENDENCY_FAILED");
    assert.equal(view.agents[0].failed, 1, "a skipped task is not a failure of the agent");
  })],

  ["the owner cancels a waiting task, and a stopped agent starts nothing", setup(async ({ s, admin, make, activity }) => {
    const [a, b] = [await make(), await make()];
    const first = (await a.create("Pack order")).body.task_id;
    const second = (await b.create("Ship order", [first])).body.task_id;
    const third = (await b.create("Bill order", [second])).body.task_id;
    assert.equal((await s.call("POST", `/activity/tasks/${second}/close`, { key: admin, body: {} })).status, 200);
    const status = Object.fromEntries((await activity()).tasks.map((t) => [t.name, t.status]));
    assert.deepEqual([status["Ship order"], status["Bill order"]], ["skipped", "skipped"]);
    const fourth = (await b.create("Thank customer", [first])).body.task_id;
    await a.finish(first);
    await s.call("POST", `/agents/${b.id}/suspend`, { key: admin, body: {} });
    assert.equal((await b.go(fourth)).body.code, "AGENT_NOT_ACTIVE");
    assert.ok(third);
  })],

  ["bad dependencies are refused", setup(async ({ s, make }) => {
    const a = await make();
    const other = await s.signUp("other@example.test");
    const theirs = await s.newAgent(other, {});
    const id = (await s.call("POST", `/agents/${theirs}/tasks`, { key: other, body: { name: "Secret" } })).body.task_id;
    assert.equal((await a.create("Peek", [id])).body.code, "DEPENDENCY_FAILED");
    for (const after of ["x", ["x"], Array(11).fill(id)]) assert.equal((await a.create("Bad", after)).status, 400, JSON.stringify(after));
  })],

  ["performance shows time, cost per finished task and the trend", setup(async ({ s, make, activity }) => {
    const a = await make();
    for (const [i, status] of ["done", "done", "done", "done", "failed", "failed"].entries()) {
      const task = (await a.create(`Job ${i}`)).body.task_id;
      await a.finish(task, status, 0.1);
    }
    // Move the first three (all done) to three weeks ago, each taking 10 minutes.
    await rows(s, `update agent_tasks set started_at = now() - interval '21 days', finished_at = now() - interval '21 days' + interval '10 minutes' where name in ('Job 0','Job 1','Job 2')`);
    const [row] = (await activity()).agents;
    assert.deepEqual([row.success_rate, row.trend, row.cost_per_done], [67, "worse", 0.15]);
    assert.ok(row.avg_minutes > 7 && row.avg_minutes < 8, String(row.avg_minutes));
  })],

  ["schema.sql and migration 012 agree, and it runs twice", setup(async ({ s }) => {
    const text = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
    const cut = (t) => t.slice(t.indexOf("-- BEGIN task_waiting"), t.indexOf("-- END task_waiting"));
    assert.equal(cut(text("schema.sql")), cut(text("migrations/012_task_waiting.sql")));
    await s.supabase.db.exec(text("migrations/012_task_waiting.sql"));
    await s.supabase.db.exec(text("migrations/012_task_waiting.sql"));
  })],
];
