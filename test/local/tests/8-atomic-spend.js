const fs = require("fs");
const path = require("path");
const { boot, rows, assert, ROOT } = require("../helpers");

const withAgent = (fn, policy) => async () => {
  const s = await boot();
  try {
    const key = await s.signUp();
    const id = await s.newAgent(key, { policy: policy || { spending_limit: 100, requires_human_signoff_over: 100 } });
    const spend = (amount, extra = {}) => s.call("POST", `/agents/${id}/audit`, { key, body: { action: { type: "purchase", amount, ...extra } } });
    await fn(s, spend, { key, id });
  } finally { s.stop(); }
};

const state = async (s) => ({
  agent: (await rows(s, "select * from agents"))[0],
  logs: await rows(s, "select * from audit_log"),
});

// The log and the agent's totals must tell the same story.
const consistent = async (s) => {
  const { agent, logs } = await state(s);
  const of = (v) => logs.filter((l) => l.verdict === v);
  const paid = of("APPROVED").reduce((sum, l) => sum + Math.round(Number(l.action_amount) * 100), 0) / 100;
  assert.equal(Number(agent.spent_today), paid);
  assert.equal(Number(agent.spent_lifetime), paid);
  assert.equal(agent.approved_count, of("APPROVED").length);
  assert.equal(agent.escalated_count, of("ESCALATE").length);
  assert.equal(agent.blocked_count, of("BLOCKED").length);
  assert.equal(agent.transactions, of("APPROVED").filter((l) => Number(l.action_amount) > 0).length);
  return { agent, logs, paid };
};

const breakOn = (s, event, table) => s.supabase.db.exec(`
  create function boom() returns trigger language plpgsql as 'begin raise exception ''INTERNAL-DB-DETAIL boom''; end';
  create trigger boom before ${event} on ${table} for each row execute function boom();`);

const rollsBack = (event, table) => withAgent(async (s, spend) => {
  assert.equal((await spend(10)).body.verdict.status, "APPROVED");
  const before = JSON.stringify(await state(s));
  await breakOn(s, event, table);
  for (const amount of [10, 500, 0]) {
    const r = await spend(amount);
    assert.equal(r.status, 503, r.text);
    assert.equal(r.body.verdict, undefined);
    assert.doesNotMatch(r.text, /APPROVED|INTERNAL-DB-DETAIL/);
  }
  assert.equal(JSON.stringify(await state(s)), before, "a failed transaction left something behind");
  await s.supabase.db.exec(`drop trigger boom on ${table}`);
  assert.equal((await spend(10)).body.verdict.status, "APPROVED");
  await consistent(s);
});

// Holds each transaction open so that concurrent requests overlap. On a real
// server each call starts its own psql, so late in the suite they arrive well
// apart; a shorter pause let the control below pass through them one by one.
const slowInserts = (s) => s.supabase.db.exec(`
  create function slow() returns trigger language plpgsql as 'begin perform pg_sleep(${process.env.AIVIL_TEST_PG ? 1 : 0.02}); return new; end';
  create trigger slow before insert on audit_log for each row execute function slow();`);

// Manual rogue detection, so repeated blocks do not suspend the agent mid-test.
const FLOOD_POLICY = { spending_limit: 100, requires_human_signoff_over: 100, rogue_detection: "manual" };

const flood = (amount, expected) => withAgent(async (s, spend) => {
  await slowInserts(s);
  const results = await Promise.all(Array.from({ length: 50 }, () => spend(amount)));
  for (const r of results) assert.equal(r.status, 200, r.text);
  const approved = results.filter((r) => r.body.verdict.status === "APPROVED");
  assert.equal(approved.length, expected, `${approved.length} of 50 approved`);
  const { logs, paid } = await consistent(s);
  assert.equal(logs.length, 50);
  assert.ok(paid <= 100, `spent ${paid}`);
  // Every answer matches its committed record.
  for (const r of results) {
    const log = logs.find((l) => l.id === r.body.verdict.audit_id);
    assert.equal(log?.verdict, r.body.verdict.status);
    assert.equal(log.reason, r.body.verdict.reason);
    assert.equal(log.signature, r.body.verdict.signature);
  }
}, FLOOD_POLICY);

// Only a real server runs transactions side by side; PGlite has one connection.
const control = process.env.AIVIL_TEST_PG ? [
  ["control: without FOR UPDATE the same flood overspends", withAgent(async (s, spend) => {
    const sql = fs.readFileSync(path.join(ROOT, "migrations", "008_remove_trust_score.sql"), "utf8");
    // record_audit's own lock: the file has others, in the approval functions.
    const fn = sql.replace(/\r\n/g, "\n");
    const block = fn.slice(fn.indexOf("-- BEGIN record_audit"), fn.indexOf("-- END record_audit"));
    assert.equal(block.split("FOR UPDATE;").length, 2);
    await s.supabase.db.exec(block.replace("FOR UPDATE;", ";"));
    await slowInserts(s);
    const results = await Promise.all(Array.from({ length: 50 }, () => spend(45)));
    const approved = results.filter((r) => r.body.verdict.status === "APPROVED").length;
    assert.ok(approved > 2, `only ${approved} approved, so the flood test would not catch a missing lock`);
    console.log(`        without the lock, ${approved} of 50 were approved`);
  }, FLOOD_POLICY)],
] : [];

module.exports = [
  ...control,
  ["a failed audit insert rolls back the whole transaction", rollsBack("insert", "audit_log")],
  ["a failed spending update rolls back the audit record", rollsBack("update", "agents")],
  ["50 concurrent $45 requests approve exactly 2 of a $100 limit", flood(45, 2)],
  ["50 concurrent $3.30 requests stop at the limit, to the cent", flood(3.3, 30)],
  ["the limit is exact and the reason names the real total", withAgent(async (s, spend) => {
    assert.equal((await spend(99.99)).body.verdict.status, "APPROVED");
    assert.equal((await spend(0.01)).body.verdict.status, "APPROVED");
    const r = await spend(0.01);
    assert.equal(r.body.verdict.status, "BLOCKED");
    assert.deepEqual(r.body.verdict.flags, ["EXCEEDS_DAILY_LIMIT"]);
    assert.equal(r.body.verdict.reason, "This $0.01 action would bring daily spend to $100.01, exceeding the $100 limit.");
    assert.equal((await spend(0)).body.verdict.status, "APPROVED");
    await consistent(s);
  })],
  ["sign-off threshold and a new day still work", withAgent(async (s, spend) => {
    assert.equal((await spend(60)).body.verdict.status, "ESCALATE");
    await s.supabase.db.exec("update agents set spent_today = 100, last_audit_date = now() - interval '2 days'");
    assert.equal((await spend(40)).body.verdict.status, "APPROVED");
    assert.equal(Number((await state(s)).agent.spent_today), 40);
  }, { spending_limit: 100, requires_human_signoff_over: 50 })],
  ["a suspended agent is blocked and rogue agents are still suspended", withAgent(async (s, spend) => {
    await s.supabase.db.exec("insert into audit_log (agent_id, developer_id, action_type, verdict, reason) select a.id, a.developer_id, 'purchase', 'BLOCKED', 'seeded' from agents a, generate_series(1,29)");
    const r = await spend(500);
    assert.equal(r.body.verdict.auto_suspended, true, r.text);
    assert.ok(r.body.verdict.flags.includes("AUTO_SUSPENDED_ROGUE"));
    assert.equal((await state(s)).agent.status, "suspended");
    assert.deepEqual((await spend(1)).body.verdict.flags, ["AGENT_NOT_ACTIVE"]);
    assert.equal((await state(s)).logs.length, 30);
  })],
  ["blocks before a reactivation do not count again, and no score is sent", withAgent(async (s, spend, { id }) => {
    await s.supabase.db.exec("insert into audit_log (agent_id, developer_id, action_type, verdict, reason, created_at) select a.id, a.developer_id, 'purchase', 'BLOCKED', 'seeded', now() - interval '1 hour' from agents a, generate_series(1,29)");
    await s.supabase.db.exec("insert into audit_log (agent_id, developer_id, action_type, verdict, reason, flags) select a.id, a.developer_id, 'REACTIVATE', 'APPROVED', 'seeded', array['MANUALLY_REACTIVATED'] from agents a");
    const r = await spend(500);
    assert.equal(r.body.verdict.auto_suspended ?? false, false, r.text);
    assert.equal((await state(s)).agent.status, "active");
    assert.doesNotMatch(r.text, /trust_score/);
  })],
  ["the database function refuses a bad amount or a changed policy", withAgent(async (s, spend, { id }) => {
    const [{ developer_id }] = await rows(s, "select developer_id from agents");
    // Complete outcomes, so only the guard itself can reject a call.
    const outcomes = JSON.stringify(Object.fromEntries(["approved", "escalate", "over_limit"].map(
      (k) => [k, { verdict: "BLOCKED", reason: "r", flags: [], signature: "s" }])));
    const call = (amount, policy, developer = developer_id) => s.supabase.db.query(
      `select record_audit('${developer}', '${id}', '${JSON.stringify(policy)}'::jsonb, ${amount}, '{}'::jsonb, now(), '${outcomes}'::jsonb) as r`);
    const policy = (await state(s)).agent.policy;
    for (const amount of ["-1", "1.005", "'NaN'::numeric", "'Infinity'::numeric", "1000000001", "null"]) {
      // Exactly the guard's own error: PGlite gives it bare, psql prefixes "ERROR:".
      await assert.rejects(call(amount, policy), (e) => /(^|ERROR:\s+)invalid amount$/m.test(e.message), amount);
    }
    const stranger = "22222222-2222-2222-2222-222222222222";
    assert.equal((await call(1, policy, stranger)).rows[0].r.result, "not_found");
    assert.equal((await call(1, { spending_limit: 1000000 })).rows[0].r.result, "policy_changed");
    assert.equal((await state(s)).logs.length, 0);
  })],
  ["public roles cannot call the function", async () => {
    const s = await boot();
    try {
      const sql = fs.readFileSync(path.join(ROOT, "migrations", "008_remove_trust_score.sql"), "utf8");
      await s.supabase.db.exec(`do $$ declare r text; begin
        foreach r in array array['anon','authenticated','service_role'] loop
          if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I', r); end if;
        end loop; end $$;`);
      // Supabase can grant every new function to the API roles. The migration must undo that.
      await s.supabase.db.exec("drop function record_audit; alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;");
      await s.supabase.db.exec(sql);
      await s.supabase.db.exec(sql); // safe to run twice
      const can = async (role) => (await rows(s, `select has_function_privilege('${role}', 'public.record_audit(uuid,text,jsonb,numeric,jsonb,timestamptz,jsonb)', 'execute') as ok`))[0].ok;
      assert.equal(await can("anon"), false);
      assert.equal(await can("authenticated"), false);
      assert.equal(await can("service_role"), true);
      const [fn] = await rows(s, "select prosecdef, proconfig, (select count(*)::int from aclexplode(proacl) where grantee = 0) as public_grants from pg_proc where proname = 'record_audit'");
      assert.equal(fn.prosecdef, false);
      assert.deepEqual(fn.proconfig, ["search_path=public, pg_temp"]);
      assert.equal(fn.public_grants, 0);
    } finally { s.stop(); }
  }],
  ["schema.sql and the migration define the same function", async () => {
    const cut = (file) => {
      const text = fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
      return text.slice(text.indexOf("-- BEGIN record_audit"), text.indexOf("-- END record_audit"));
    };
    assert.ok(cut("schema.sql").includes("FOR UPDATE"));
    assert.equal(cut("schema.sql"), cut("migrations/008_remove_trust_score.sql"));
  }],
  ["an upgraded database without the migration refuses audits", withAgent(async (s, spend) => {
    await s.supabase.db.exec("drop function record_audit");
    const r = await spend(1);
    assert.equal(r.status, 503, r.text);
    assert.equal((await state(s)).logs.length, 0);
  })],
];
