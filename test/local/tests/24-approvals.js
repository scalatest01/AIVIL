// Human approval of escalated actions: only the owner decides, only for exactly
// what was asked, once, and never past the daily limit.
const fs = require("fs");
const path = require("path");
const AIVIL = require("../../../sdk/index.js");
const { boot, rows, assert, ROOT } = require("../helpers");

const PASSWORD = "local-test-password";
const ACTION = { type: "purchase", amount: 60, domain: "vendor.com", description: "Buy licences" };

// An agent with a $100 daily limit and sign-off from $50, its own key, and the
// owner's signed-in session.
const scenario = (fn, policy = { spending_limit: 100, requires_human_signoff_over: 50 }) => async () => {
  const s = await boot();
  try {
    const admin = await s.signUp();
    const id = await s.newAgent(admin, { policy });
    const [{ id: developer }] = await rows(s, "select id from developers where email = 'dev@example.test'");
    const owner = s.supabase.accessToken(developer);
    const newKey = async (agent = id) => (await s.call("POST", `/agents/${agent}/keys`, { key: admin, body: { name: "k" } })).body;
    const made = await newKey();
    const key = made.api_key;
    const x = { s, admin, id, developer, owner, key, keyId: made.key.id, newKey };
    x.ask = (action = ACTION, as = key) => s.call("POST", `/agents/${id}/audit`, { key: as, body: { action } });
    x.request = async (action = ACTION) => {
      const r = await x.ask(action);
      assert.equal(r.body.verdict?.status, "ESCALATE", r.text);
      assert.ok(r.body.verdict.approval_id, r.text);
      return r.body.verdict.approval_id;
    };
    x.approve = (rid, as = owner, password = PASSWORD) => s.call("POST", `/approvals/${rid}/approve`, { key: as, body: { password } });
    x.reject = (rid, as = owner) => s.call("POST", `/approvals/${rid}/reject`, { key: as, body: {} });
    x.claim = (rid, action = ACTION, as = key) => s.call("POST", `/agents/${id}/approvals/${rid}/claim`, { key: as, body: { action } });
    x.report = (rid, outcome, as = key) => s.call("POST", `/agents/${id}/approvals/${rid}/result`, { key: as, body: { outcome, reference: "tx-1" } });
    x.state = async (rid) => (await rows(s, `select state from approval_requests where id = '${rid}'`))[0].state;
    x.spent = async () => Number((await rows(s, `select spent_today from agents where id = '${id}'`))[0].spent_today);
    x.events = async (rid) => (await rows(s, `select event, detail from approval_events where request_id = '${rid}' order by id`))
      .map((e) => (e.detail.code ? `${e.event}:${e.detail.code}` : e.event));
    // Time passes: only possible by switching off the guard, as the database owner.
    x.age = (rid, change) => s.supabase.db.exec(`alter table approval_requests disable trigger approval_requests_guard;
      update approval_requests set ${change} where id = '${rid}';
      alter table approval_requests enable trigger approval_requests_guard;`);
    await fn(x);
  } finally { s.stop(); }
};

const code = (r) => r.body?.code;
// Makes every change to a request slow, so that concurrent calls really overlap.
const slowDecisions = (x) => x.s.supabase.db.exec(`create function slow_decision() returns trigger language plpgsql as
  $$ begin perform pg_sleep(0.15); return new; end $$;
  create trigger zz_slow_decision before update on approval_requests for each row execute function slow_decision();`);

module.exports = [
  ["an escalated action is recorded as a request, approved, claimed once and reported", scenario(async (x) => {
    const rid = await x.request();
    const [row] = await rows(x.s, "select * from approval_requests");
    assert.deepEqual([row.agent_id, row.action_type, Number(row.action_amount), row.action_domain, row.action_description, row.state],
      [x.id, "purchase", 60, "vendor.com", "Buy licences", "pending"]);
    assert.match(row.policy_reason, /requires human approval/);
    assert.equal(row.policy.spending_limit, 100);
    assert.ok(row.created_at && row.expires_at && row.requested_by_key_id === x.keyId);

    assert.equal((await x.claim(rid)).status, 409, "claimed before approval");
    const listed = await x.s.call("GET", "/approvals?status=pending", { key: x.owner });
    assert.equal(listed.body.approvals[0].id, rid, listed.text);
    const approved = await x.approve(rid);
    assert.equal(approved.status, 200, approved.text);
    assert.equal(await x.spent(), 0, "approving is not spending");

    const claimed = await x.claim(rid);
    assert.equal(claimed.body.claimed, true, claimed.text);
    assert.equal(await x.spent(), 60);
    assert.equal((await x.report(rid, "executed")).body.status, "reported_executed");
    assert.equal(await x.spent(), 60, "a report must not count twice");
    assert.equal((await x.report(rid, "executed")).status, 200);
    assert.equal(code(await x.report(rid, "failed")), "CONFLICT");
    assert.deepEqual(await x.events(rid), ["requested", "claim_refused:not_approved", "approved", "claimed",
      "reported_executed", "report_refused:conflict"]);
    const detail = await x.s.call("GET", `/approvals/${rid}`, { key: x.owner });
    assert.equal(detail.body.events.length, 6, detail.text);
  })],

  ["a claim for anything but the approved action is refused and recorded", scenario(async (x) => {
    const rid = await x.request();
    await x.approve(rid);
    for (const change of [{ amount: 60.01 }, { amount: 59.99 }, { amount: 6000 }, { type: "transfer" }, { type: undefined },
      { domain: "vendor.co" }, { domain: "Vendor.com" }, { description: "Buy licences " }, { description: "" }]) {
      const r = await x.claim(rid, { ...ACTION, ...change });
      assert.equal(code(r), "MISMATCH", JSON.stringify(change) + r.text);
    }
    for (const body of [{ ...ACTION, amount: "60" }, { ...ACTION, amount: -60 }, { ...ACTION, extra: 1 }, {}]) {
      assert.equal((await x.claim(rid, body)).status, 400, JSON.stringify(body));
    }
    assert.equal(await x.spent(), 0);
    assert.equal((await x.claim(rid)).status, 200);
    assert.equal((await x.events(rid)).filter((e) => e === "claim_refused:mismatch").length, 9);
  })],

  ["the stored request cannot be edited, deleted or moved backwards", scenario(async (x) => {
    const rid = await x.request();
    const sql = (text) => x.s.supabase.db.exec(text);
    for (const change of ["action_amount = 90", "action_type = 't'", "action_domain = 'd'", "action_description = 'd'",
      "agent_id = agent_id || 'x'", "policy = '{}'", "expires_at = now() + interval '1 year'", "requested_by_key_id = gen_random_uuid()",
      "state = 'claimed'", "state = 'reported_executed'", "state = 'approved'"]) {
      await assert.rejects(sql(`update approval_requests set ${change} where id = '${rid}'`), undefined, change);
    }
    await x.approve(rid);
    await x.claim(rid);
    await assert.rejects(sql(`update approval_requests set state = 'approved' where id = '${rid}'`), /cannot go from/);
    await assert.rejects(sql("delete from approval_events"), /append-only/);
    await assert.rejects(sql("update approval_events set event = 'x'"), /append-only/);
    await assert.rejects(sql("delete from approval_requests"));
    await assert.rejects(sql("truncate approval_requests cascade"));
  })],

  ["only the signed-in owner can decide: no key, agent, stranger or stale session", scenario(async (x) => {
    const rid = await x.request();
    for (const [who, token] of [["the agent's key", x.key], ["an admin key", x.admin], ["the demo key", "aivil_demo"]]) {
      for (const r of [await x.approve(rid, token), await x.reject(rid, token)]) assert.equal(r.status, 403, who + r.text);
      assert.equal((await x.s.call("GET", "/approvals", { key: token })).status, 403, who);
    }
    assert.equal((await x.approve(rid, "not-a-session")).status, 401);
    assert.equal((await x.s.call("POST", `/approvals/${rid}/approve`, { body: { password: PASSWORD } })).status, 401);
    assert.equal((await x.approve(rid, x.owner, "wrong")).status, 403);
    assert.equal((await x.s.call("POST", `/approvals/${rid}/approve`, { key: x.owner, body: {} })).status, 400);

    await x.s.signUp("other@example.test");
    const [{ id: other }] = await rows(x.s, "select id from developers where email = 'other@example.test'");
    const stranger = x.s.supabase.accessToken(other);
    for (const r of [await x.approve(rid, stranger), await x.reject(rid, stranger),
      await x.s.call("GET", `/approvals/${rid}`, { key: stranger })]) assert.equal(r.status, 404, r.text);
    assert.equal((await x.s.call("GET", "/approvals", { key: stranger })).body.approvals.length, 0);

    x.s.supabase.expired.add(x.developer);
    assert.equal((await x.approve(rid)).status, 401);
    x.s.supabase.expired.clear();
    assert.equal(await x.state(rid), "pending");
    assert.deepEqual(await x.events(rid), ["requested", "approve_refused:wrong_password"]);
  })],

  ["another agent or another of the agent's keys cannot use an approval", scenario(async (x) => {
    const rid = await x.request();
    await x.approve(rid);
    const second = (await x.newKey()).api_key;
    assert.equal(code(await x.claim(rid, ACTION, second)), "WRONG_KEY");
    assert.equal(code(await x.claim(rid, ACTION, x.admin)), "WRONG_KEY");

    const agent2 = await x.s.newAgent(x.admin);
    const key2 = (await x.newKey(agent2)).api_key;
    assert.equal((await x.claim(rid, ACTION, key2)).status, 403);
    for (const r of [await x.s.call("POST", `/agents/${agent2}/approvals/${rid}/claim`, { key: key2, body: { action: ACTION } }),
      await x.s.call("GET", `/agents/${agent2}/approvals/${rid}`, { key: key2 })]) assert.equal(r.status, 404, r.text);
    assert.equal((await x.claim(rid, ACTION, "aivil_demo")).status, 403);
    assert.equal(await x.spent(), 0);
  })],

  ["a claim cannot be replayed, however it is raced", scenario(async (x) => {
    const rid = await x.request();
    await x.approve(rid);
    await slowDecisions(x);
    const all = await Promise.all(Array.from({ length: 30 }, () => x.claim(rid)));
    assert.equal(all.filter((r) => r.status === 200).length, 1, all.map((r) => code(r)).join());
    assert.ok(all.every((r) => r.status === 200 || code(r) === "ALREADY_CLAIMED"));
    assert.equal(await x.spent(), 60);
    await x.report(rid, "failed");
    assert.equal(code(await x.claim(rid)), "ALREADY_CLAIMED", "a failed report must not reopen the approval");
    assert.equal(await x.spent(), 60);
  })],

  ["concurrent approve and reject: one decision stands", scenario(async (x) => {
    for (let round = 0; round < 4; round++) {
      const rid = await x.request({ ...ACTION, amount: 50, description: `round ${round}` });
      const [a, b] = await Promise.all([x.approve(rid), x.reject(rid)]);
      const state = await x.state(rid);
      // Reject may follow an approval (withdrawal); approve may never follow a rejection.
      assert.equal(state, "rejected", `${a.text} ${b.text}`);
      assert.equal(b.status, 200);
      assert.equal((await x.claim(rid, { ...ACTION, amount: 50, description: `round ${round}` })).status, 409);
      assert.equal((await x.approve(rid)).status, 409);
    }
  })],

  ["approvals reserve the daily limit, so they cannot add up past it", scenario(async (x) => {
    const actions = [1, 2, 3, 4].map((n) => ({ ...ACTION, description: `order ${n}` }));
    const ids = [];
    for (const a of actions) ids.push(await x.request(a));
    await slowDecisions(x);
    const decided = await Promise.all(ids.map((rid) => x.approve(rid)));
    assert.equal(decided.filter((r) => r.status === 200).length, 1, decided.map((r) => r.text).join(" "));
    assert.ok(decided.every((r) => r.status === 200 || code(r) === "OVER_LIMIT"));
    // $60 is held: $41 more is too much, $40 is not.
    assert.equal((await x.ask({ type: "purchase", amount: 40.01 })).body.verdict.status, "BLOCKED");
    const small = await x.ask({ type: "purchase", amount: 40 });
    assert.equal(small.body.verdict.status, "APPROVED", small.text);
    const winner = ids[decided.findIndex((r) => r.status === 200)];
    const claimed = await x.claim(winner, actions[ids.indexOf(winner)]);
    assert.equal(claimed.status, 200, claimed.text);
    assert.equal(await x.spent(), 100);
    assert.equal((await x.ask({ type: "purchase", amount: 0.01 })).body.verdict.status, "BLOCKED");
  })],

  ["a claim is checked against the limit again", scenario(async (x) => {
    const rid = await x.request();
    await x.approve(rid);
    await x.s.supabase.db.exec(`update agents set spent_today = 50, last_audit_date = now() where id = '${x.id}'`);
    assert.equal(code(await x.claim(rid)), "OVER_LIMIT");
    // Yesterday's spending does not count today.
    await x.s.supabase.db.exec(`update agents set last_audit_date = now() - interval '2 days' where id = '${x.id}'`);
    assert.equal((await x.claim(rid)).status, 200);
    assert.equal(await x.spent(), 60);
  })],

  ["expired requests and approvals release nothing and are recorded", scenario(async (x) => {
    const stale = await x.request();
    await x.age(stale, "expires_at = now() - interval '1 second'");
    const r = await x.approve(stale);
    assert.equal(r.status, 410, r.text);
    assert.equal(await x.state(stale), "expired");
    assert.ok((await x.events(stale)).includes("expired"));

    const late = await x.request({ ...ACTION, description: "late" });
    await x.approve(late);
    await x.age(late, "execute_by = now() - interval '1 second'");
    const claimed = await x.claim(late, { ...ACTION, description: "late" });
    assert.equal(claimed.status, 410, claimed.text);
    assert.equal(await x.state(late), "expired");
    assert.equal(await x.spent(), 0);
    // Its hold is gone: the whole limit is free again.
    assert.equal((await x.ask({ type: "purchase", amount: 49 })).body.verdict.status, "APPROVED");

    const unseen = await x.request({ ...ACTION, amount: 50, description: "unseen" });
    await x.age(unseen, "expires_at = now() - interval '1 second'");
    const listed = await x.s.call("GET", "/approvals?status=expired", { key: x.owner });
    assert.ok(listed.body.approvals.some((a) => a.id === unseen), listed.text);
    assert.deepEqual(await x.events(unseen), ["requested", "expired"]);
  })],

  ["a revoked or rotated key loses its approvals, also while they are being used", scenario(async (x) => {
    const act = async (keyId, what) => x.s.call("POST", `/agents/${x.id}/keys/${keyId}/${what}`, { key: x.admin, body: {} });
    const rid = await x.request();
    await x.approve(rid);
    assert.equal((await act(x.keyId, "revoke")).status, 200);
    assert.equal((await x.claim(rid)).status, 401);
    assert.equal(await x.state(rid), "cancelled");
    assert.equal((await x.approve(rid)).status, 409);
    assert.deepEqual(await x.events(rid), ["requested", "approved", "cancelled", "approve_refused:wrong_state"]);
    // The hold went with it.
    assert.equal((await x.ask({ type: "purchase", amount: 49 }, x.admin)).body.verdict.status, "APPROVED");

    const next = await x.newKey();
    const second = (await x.ask({ ...ACTION, amount: 50 }, next.api_key)).body.verdict.approval_id;
    const rotated = await act(next.key.id, "rotate");
    assert.equal(await x.state(second), "cancelled");
    assert.equal(code(await x.claim(second, { ...ACTION, amount: 50 }, rotated.body.api_key)), "WRONG_KEY");

    for (let round = 0; round < 4; round++) {
      const made = await x.newKey();
      const action = { ...ACTION, amount: 50, description: `race ${round}` };
      const raced = (await x.ask(action, made.api_key)).body.verdict;
      if (!raced.approval_id) break; // the day's limit is used up
      await x.approve(raced.approval_id);
      const [claim, revoke] = await Promise.all([x.claim(raced.approval_id, action, made.api_key), act(made.key.id, "revoke")]);
      assert.equal(revoke.status, 200);
      const state = await x.state(raced.approval_id);
      assert.equal(state, claim.status === 200 ? "claimed" : "cancelled", claim.text);
      assert.equal((await x.claim(raced.approval_id, action, made.api_key)).status, 401);
    }
  }, { spending_limit: 1000, requires_human_signoff_over: 50 })],

  ["a policy change or suspension cancels open approvals, and reactivating does not revive them", scenario(async (x) => {
    const rid = await x.request();
    await x.approve(rid);
    const patched = await x.s.call("PATCH", `/agents/${x.id}/policy`, { key: x.admin, body: { policy: { requires_human_signoff_over: 55 } } });
    assert.equal(patched.status, 200, patched.text);
    assert.equal(await x.state(rid), "cancelled");
    assert.equal(code(await x.claim(rid)), "CANCELLED");

    const second = await x.request();
    await x.approve(second);
    await x.s.call("POST", `/agents/${x.id}/suspend`, { key: x.admin, body: { reason: "r" } });
    assert.equal(await x.state(second), "cancelled");
    await x.s.call("POST", `/agents/${x.id}/reactivate`, { key: x.admin, body: { reason: "r" } });
    assert.equal(code(await x.claim(second)), "CANCELLED");
    assert.equal(await x.spent(), 0);
  })],

  ["a suspension raced against claims leaves a consistent record", scenario(async (x) => {
    const rid = await x.request();
    await x.approve(rid);
    const [claim] = await Promise.all([x.claim(rid), x.s.call("POST", `/agents/${x.id}/suspend`, { key: x.admin, body: { reason: "r" } })]);
    const state = await x.state(rid);
    assert.equal(state, claim.status === 200 ? "claimed" : "cancelled", claim.text);
    assert.equal(await x.spent(), claim.status === 200 ? 60 : 0);
  })],

  ["asking again returns the same request, and waiting requests are capped", scenario(async (x) => {
    const first = await x.request();
    assert.equal(await x.request(), first);
    const same = await Promise.all(Array.from({ length: 10 }, () => x.request({ ...ACTION, description: "same" })));
    assert.equal(new Set(same).size, 1);
    for (let n = 0; n < 18; n++) await x.request({ ...ACTION, description: `n${n}` });
    const over = await x.ask({ ...ACTION, description: "one too many" });
    assert.equal(over.body.verdict.status, "ESCALATE", over.text);
    assert.equal(over.body.verdict.approval_id, undefined);
    assert.equal((await rows(x.s, "select count(*)::int as n from approval_requests"))[0].n, 20);
  })],

  ["nothing that is blocked or approved outright creates a request, and neither does the demo", scenario(async (x) => {
    assert.equal((await x.ask({ type: "purchase", amount: 10 })).body.verdict.approval_id, undefined);
    assert.equal((await x.ask({ type: "purchase", amount: 500 })).body.verdict.status, "BLOCKED");
    const demo = await x.s.call("POST", "/agents/AGT-DEMO001/audit", { key: "aivil_demo", body: { action: ACTION } });
    assert.equal(demo.body.verdict.approval_id, undefined);
    assert.equal((await rows(x.s, "select 1 from approval_requests")).length, 0);
    // A caller cannot name the key its request is bound to.
    assert.equal((await x.ask({ ...ACTION, key_id: x.keyId })).status, 400);
  })],

  ["a database failure at any step releases nothing", scenario(async (x) => {
    const rid = await x.request();
    const fail = x.s.supabase.fail;
    const failing = async (what, call) => {
      fail.add(what);
      const r = await call();
      fail.delete(what);
      assert.ok(r.status >= 500, `${what}: ${r.status} ${r.text}`);
      assert.doesNotMatch(r.text, /INTERNAL-DB-DETAIL/);
      assert.notEqual(r.body?.claimed, true);
      assert.notEqual(r.body?.success, true);
    };
    await failing("POST decide_approval", () => x.approve(rid));
    await failing("POST expire_approvals", () => x.approve(rid));
    // The login service being down reads as "sign in again": also a refusal.
    fail.add("GET user");
    assert.equal((await x.approve(rid)).status, 401);
    fail.delete("GET user");
    await failing("GET developers", () => x.approve(rid));
    assert.equal(await x.state(rid), "pending");
    assert.equal((await x.approve(rid)).status, 200);
    await failing("POST claim_approval", () => x.claim(rid));
    await failing("POST expire_approvals", () => x.claim(rid));
    await failing("GET api_keys", () => x.claim(rid));
    await failing("GET approval_requests", () => x.s.call("GET", "/approvals", { key: x.owner }));
    await failing("GET approval_events", () => x.s.call("GET", `/approvals/${rid}`, { key: x.owner }));

    // If the history cannot be written, the step itself does not happen.
    await x.s.supabase.db.exec(`create function no_events() returns trigger language plpgsql as $$ begin raise exception 'disk full'; end $$;
      create trigger no_events before insert on approval_events for each row execute function no_events();`);
    assert.equal((await x.claim(rid)).status, 503);
    assert.equal((await x.reject(rid)).status, 503);
    const audit = await x.ask({ ...ACTION, amount: 50, description: "unrecordable" });
    assert.equal(audit.status, 503, audit.text);
    assert.equal(await x.state(rid), "approved");
    assert.equal(await x.spent(), 0);
    await x.s.supabase.db.exec("drop trigger no_events on approval_events");
    assert.equal((await x.claim(rid)).status, 200);

    await x.s.supabase.db.exec("drop function claim_approval");
    assert.equal((await x.claim(rid)).status, 503);
  }, { spending_limit: 1000, requires_human_signoff_over: 50 })],

  ["the database's own roles: the API roles get nothing, the service role cannot rewrite", async () => {
    const s = await boot();
    try {
      const db = s.supabase.db;
      await db.exec(`do $$ begin
        if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
        if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
        if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role bypassrls; end if;
      end $$;`);
      await db.exec("alter role service_role bypassrls");
      await db.exec("alter default privileges in schema public grant all on tables to anon, authenticated, service_role; alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;");
      // A fresh install on a database with those wide default grants.
      await db.exec("drop schema public cascade; create schema public; grant usage on schema public to anon, authenticated, service_role;");
      await db.exec("alter default privileges in schema public grant all on tables to anon, authenticated, service_role; alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;");
      await db.exec(fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8"));
      for (const role of ["anon", "authenticated"]) {
        for (const sql of ["select * from approval_requests", "select * from approval_events",
          "select expire_approvals(gen_random_uuid())", "select decide_approval(gen_random_uuid(), gen_random_uuid(), true)",
          "select claim_approval(gen_random_uuid(), 'a', gen_random_uuid(), gen_random_uuid(), 't', 'd', 1, 'x')",
          "select approval_event(gen_random_uuid(), 'approved', 'owner', 'x')"]) {
          await assert.rejects(db.exec(`set role ${role}; ${sql}`), /permission denied/, `${role}: ${sql}`);
          await db.exec("reset role");
        }
      }
      // The whole flow works with only the service role's rights.
      const run = async (sql) => {
        const [{ r }] = (await db.query(`select ${sql} as r`)).rows;
        return r;
      };
      const dev = "11111111-1111-1111-1111-111111111111";
      const key = "33333333-3333-3333-3333-333333333333";
      const policy = `'{"spending_limit":100}'::jsonb`;
      const outcomes = `'{"escalate":{"verdict":"ESCALATE","reason":"r","flags":[]}}'::jsonb`;
      await db.exec(`insert into developers (id, email) values ('${dev}', 'o@example.test');
        insert into agents (id, did, developer_id, name, role, owner, public_key, birth_hash, policy)
          values ('AGT-1', 'did:1', '${dev}', 'n', 'r', 'o', 'p', 'h', ${policy});
        insert into api_keys (id, developer_id, key_hash, key_prefix, scope, agent_id) values ('${key}', '${dev}', 'h', 'p', 'agent', 'AGT-1')`);
      const asService = async (sql) => {
        await db.exec(`set role service_role; ${sql}`);
        await db.exec("reset role");
      };
      const ask = (d) => `select record_audit('${dev}', 'AGT-1', ${policy}, 60, '{"type":"p","description":"${d}","key_id":"${key}"}'::jsonb, now(), ${outcomes})`;
      await asService(ask("one"));
      await asService(ask("two"));
      const [a, b] = (await rows(s, "select id from approval_requests order by created_at")).map((r) => r.id);
      await asService(`select decide_approval('${dev}', '${a}', true)`);
      await asService(`select claim_approval('${dev}', 'AGT-1', '${key}', '${a}', 'p', '', 60, 'one')`);
      await asService(`select report_execution('${dev}', 'AGT-1', '${key}', '${a}', 'executed', null)`);
      await asService(`select expire_approvals('${dev}')`);
      await asService("update agents set status = 'suspended'");
      await asService("update api_keys set is_active = false");
      assert.deepEqual((await rows(s, "select state from approval_requests order by created_at")).map((r) => r.state),
        ["reported_executed", "cancelled"]);
      assert.equal(typeof b, "string");
      for (const sql of ["delete from approval_requests", "delete from approval_events", "update approval_events set event = 'x'",
        "truncate approval_events"]) {
        await assert.rejects(db.exec(`set role service_role; ${sql}`), /permission denied|append-only/, sql);
        await db.exec("reset role");
      }
      assert.ok(await run("approval_held('AGT-1')") !== undefined);
    } finally { s.stop(); }
  }],

  ["schema.sql and migration 006 define the same tables and functions", async () => {
    for (const block of ["approvals", "record_audit"]) {
      const cut = (file) => {
        const text = fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
        return text.slice(text.indexOf(`-- BEGIN ${block}`), text.indexOf(`-- END ${block}`));
      };
      assert.ok(cut("schema.sql").length > 500);
      assert.equal(cut("schema.sql"), cut(block === "record_audit" ? "migrations/008_remove_trust_score.sql" : "migrations/006_approvals.sql"));
    }
  }],

  ["the SDK can ask, claim and report, and has no way to decide", scenario(async (x) => {
    const sdk = new AIVIL({ apiKey: x.key, baseUrl: x.s.url, retries: 0, fallback: "approve", allowFallbackApproval: true });
    const verdict = await sdk.audit(x.id, ACTION);
    assert.equal(verdict.status, "ESCALATE");
    const rid = verdict.approval_id;
    assert.equal((await sdk.getApproval(x.id, rid)).status, "pending");
    await assert.rejects(sdk.claimApproval(x.id, rid, ACTION), (e) => e.status === 409 && e.reason === "NOT_APPROVED");
    await x.approve(rid);
    await assert.rejects(sdk.claimApproval(x.id, rid, { ...ACTION, amount: 61 }), (e) => e.reason === "MISMATCH");
    assert.equal((await sdk.claimApproval(x.id, rid, ACTION)).claimed, true);
    await assert.rejects(sdk.claimApproval(x.id, rid, ACTION), (e) => e.reason === "ALREADY_CLAIMED");
    assert.equal((await sdk.reportExecution(x.id, rid, "executed", "tx")).status, "reported_executed");
    assert.ok(!Object.getOwnPropertyNames(AIVIL.prototype).some((n) => /^(approve|reject|decide)/i.test(n)));
    // No server: a claim throws, whatever the fallback settings say.
    const down = new AIVIL({ apiKey: x.key, baseUrl: "http://127.0.0.1:1", retries: 0, fallback: "approve", allowFallbackApproval: true });
    await assert.rejects(down.claimApproval(x.id, rid, ACTION));
  })],
];
