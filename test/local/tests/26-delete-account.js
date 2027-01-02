// scripts/delete-account.sql removes one account completely and nothing else.
const fs = require("fs");
const path = require("path");
const { boot, rows, assert, ROOT } = require("../helpers");

const SCRIPT = fs.readFileSync(path.join(ROOT, "scripts", "delete-account.sql"), "utf8");
const forEmail = (email) => SCRIPT.replace("'person@example.com'", `'${email}'`);
const TABLES = ["developers", "api_keys", "agents", "audit_log", "policy_history", "approval_requests", "approval_events", "agent_tasks"];
const count = async (s) => Object.fromEntries(await Promise.all(TABLES.map(async (t) =>
  [t, Number((await rows(s, `select count(*) as n from ${t}`))[0].n)])));

module.exports = [
  ["deleting an account removes all of its records and only its records", async () => {
    const s = await boot();
    try {
      const use = async (email) => {
        const admin = await s.signUp(email);
        const id = await s.newAgent(admin, { policy: { spending_limit: 100, requires_human_signoff_over: 50 } });
        const r = await s.call("POST", `/agents/${id}/audit`, { key: admin, body: { action: { type: "purchase", amount: 60, domain: "v.com", description: "d" } } });
        assert.ok(r.body.verdict?.approval_id, r.text);
        assert.equal((await s.call("POST", `/agents/${id}/tasks`, { key: admin, body: { name: "t" } })).status, 200);
      };
      await use("stays@example.test");
      const one = await count(s);
      for (const table of TABLES) assert.ok(one[table] > 0, `${table} has no rows, so the test proves nothing`);
      await use("leaves@example.test");

      await assert.rejects(s.supabase.db.exec(forEmail("nobody@example.test")), /nothing was deleted/);
      await s.supabase.db.exec(forEmail("LEAVES@example.test"));

      assert.deepEqual(await count(s), one);
      assert.deepEqual(await rows(s, "select email from developers"), [{ email: "stays@example.test" }]);
      // The protection is back on.
      for (const table of ["audit_log", "approval_requests", "approval_events"]) {
        await assert.rejects(s.supabase.db.exec(`delete from ${table}`), /append-only|never deleted/);
      }
    } finally { s.stop(); }
  }],
];
