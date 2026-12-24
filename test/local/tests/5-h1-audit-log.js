const { boot, rows, assert } = require("../helpers");

const withAgent = (fn) => async () => {
  const s = await boot();
  try {
    const key = await s.signUp();
    const id = await s.newAgent(key);
    await fn(s, key, id);
  } finally { s.stop(); }
};
const agent = async (s) => (await rows(s, "select * from agents"))[0];
const logs = async (s) => rows(s, "select * from audit_log");
const spend = (s, key, id, extra = {}) =>
  s.call("POST", `/agents/${id}/audit`, { key, body: { action: { amount: 10, domain: "a.com", ...extra } } });
const refused = (r) => {
  assert.ok(r.status >= 500, `expected a server error, got ${r.status}: ${r.text}`);
  assert.equal(r.body.verdict, undefined, r.text);
  assert.doesNotMatch(r.text, /APPROVED|INTERNAL-DB-DETAIL/);
};

module.exports = [
  ["no verdict when the audit record cannot be saved", withAgent(async (s, key, id) => {
    s.supabase.fail.add("POST record_audit");
    refused(await spend(s, key, id));
    s.supabase.fail.clear();
    assert.equal((await logs(s)).length, 0);
    assert.equal(Number((await agent(s)).spent_today), 0, "spend was counted for a refused action");
    assert.equal((await spend(s, key, id)).body.verdict.status, "APPROVED");
  })],
  ["a record the database rejects is not approved", withAgent(async (s, key, id) => {
    await s.supabase.db.exec("alter table audit_log add constraint no_x check (action_description <> 'reject me')");
    refused(await spend(s, key, id, { description: "reject me" }));
  })],
  ["no verdict when the spend total cannot be updated", withAgent(async (s, key, id) => {
    await s.supabase.db.exec(`
      create function break_update() returns trigger language plpgsql as 'begin raise exception ''no updates''; end';
      create trigger break_update before update on agents for each row execute function break_update();`);
    refused(await spend(s, key, id));
    assert.equal((await logs(s)).length, 0, "an approval was left in the log");
  })],
  ["no verdict when the monthly quota or agent cannot be read", withAgent(async (s, key, id) => {
    for (const fail of ["HEAD audit_log", "GET agents"]) {
      s.supabase.fail.add(fail);
      refused(await spend(s, key, id));
      s.supabase.fail.clear();
    }
  })],
  ["an agent is not reactivated unless it is recorded", withAgent(async (s, key, id) => {
    await s.call("POST", `/agents/${id}/suspend`, { key, body: {} });
    s.supabase.fail.add("POST audit_log");
    assert.equal((await s.call("POST", `/agents/${id}/reactivate`, { key, body: {} })).status, 500);
    assert.equal((await agent(s)).status, "suspended");
  })],
  ["suspension still happens if it cannot be recorded, and says so", withAgent(async (s, key, id) => {
    s.supabase.fail.add("POST audit_log");
    const r = await s.call("POST", `/agents/${id}/suspend`, { key, body: {} });
    assert.equal(r.status, 500, r.text);
    assert.equal((await agent(s)).status, "suspended");
  })],
  ["a policy change is not applied without its history", withAgent(async (s, key, id) => {
    s.supabase.fail.add("POST policy_history");
    const r = await s.call("PATCH", `/agents/${id}/policy`, { key, body: { policy: { spending_limit: 9999 } } });
    assert.equal(r.status, 500, r.text);
    assert.equal((await agent(s)).policy.spending_limit, 100);
  })],
];
