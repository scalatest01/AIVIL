// A helper never gets more than its parent, and stops when its parent stops.
const fs = require("fs");
const path = require("path");
const { boot, rows, assert, ROOT } = require("../helpers");

const RULES = { spending_limit: 100, requires_human_signoff_over: 50, can_delegate: true,
  allowed_actions: ["purchase", "search"], allowed_domains: ["*.shop.com", "paper.com"], blocked_topics: ["casino"] };

const setup = (fn, policy = RULES) => async () => {
  const s = await boot();
  try {
    const admin = await s.signUp();
    const id = await s.newAgent(admin, { policy });
    const key = (await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "k" } })).body.api_key;
    const delegate = (rules, as = key, from = id) => s.call("POST", `/agents/${from}/delegate`, { key: as, body: { name: "Helper", role: "Buyer", policy: rules } });
    const agent = async (x) => (await s.call("GET", `/agents/${x}`, { key: admin })).body.agent;
    const ask = async (x, k, action) => (await s.call("POST", `/agents/${x}/audit`, { key: k, body: { action } })).body;
    await fn({ s, admin, id, key, delegate, agent, ask });
  } finally { s.stop(); }
};
const BUY = { type: "purchase", amount: 5, domain: "eu.shop.com" };

module.exports = [
  ["a helper gets the parent's rules and a budget taken from the parent", setup(async ({ id, delegate, agent, ask }) => {
    const r = await delegate({ spending_limit: 30, allowed_domains: ["eu.shop.com"], blocked_topics: ["weapons"] });
    assert.equal(r.status, 200, r.text);
    const child = await agent(r.body.agent.id);
    assert.equal(child.parent_id, id);
    assert.deepEqual([child.policy.spending_limit, child.policy.allowed_actions, child.policy.allowed_domains, child.policy.can_delegate],
      [30, ["purchase", "search"], ["eu.shop.com"], false]);
    assert.deepEqual(child.policy.blocked_topics, ["casino", "weapons"]);
    assert.equal((await agent(id)).policy.spending_limit, 70);
    assert.equal((await ask(child.id, r.body.api_key, BUY)).verdict.status, "APPROVED");
    assert.equal((await ask(child.id, r.body.api_key, { ...BUY, amount: 26 })).verdict.status, "BLOCKED", "spent past its budget");
  })],

  ["nothing beyond the parent can be asked for", setup(async ({ delegate, agent, id }) => {
    for (const [rules, code] of [
      [{ spending_limit: 101 }, "NO_BUDGET"],
      [{ spending_limit: 1, allowed_actions: ["delete"] }, "MORE_THAN_PARENT"],
      [{ spending_limit: 1, allowed_domains: ["evil.com"] }, "MORE_THAN_PARENT"],
      [{ spending_limit: 1, allowed_domains: ["*.com"] }, "MORE_THAN_PARENT"],
      [{ spending_limit: 1, requires_human_signoff_over: 90 }, "MORE_THAN_PARENT"],
      [{ spending_limit: 1, rogue_detection: "manual" }, "MORE_THAN_PARENT"],
    ]) {
      const r = await delegate(rules);
      assert.equal(r.body.code, code, JSON.stringify(rules) + r.text);
    }
    assert.equal((await agent(id)).policy.spending_limit, 100);
  })],

  ["two delegations at once cannot share the same money", setup(async ({ delegate, agent, id }) => {
    const both = await Promise.all([delegate({ spending_limit: 60 }), delegate({ spending_limit: 60 })]);
    assert.equal(both.filter((r) => r.status === 200).length, 1, both.map((r) => r.text).join());
    assert.equal((await agent(id)).policy.spending_limit, 40);
  })],

  ["only an allowed agent delegates, and a helper cannot raise itself", setup(async ({ s, admin, delegate }) => {
    const r = await delegate({ spending_limit: 10 });
    const child = r.body.agent.id;
    assert.equal((await delegate({ spending_limit: 1 }, r.body.api_key, child)).body.code, "DELEGATION_NOT_ALLOWED");
    assert.equal((await delegate({ spending_limit: 1 }, r.body.api_key)).status, 403, "used the parent's agent");
    assert.equal((await s.call("PATCH", `/agents/${child}/policy`, { key: r.body.api_key, body: { policy: { spending_limit: 99 } } })).status, 403);
    for (const policy of [{ spending_limit: 99 }, { allowed_actions: [] }, { blocked_topics: [] }, { can_delegate: true, allowed_domains: ["evil.com"] }]) {
      const res = await s.call("PATCH", `/agents/${child}/policy`, { key: admin, body: { policy } });
      assert.equal(res.status, 403, JSON.stringify(policy) + res.text);
    }
  })],

  ["a parent's tighter rules reach the helper", setup(async ({ s, admin, id, delegate, agent }) => {
    const child = (await delegate({ spending_limit: 30 })).body.agent.id;
    const r = await s.call("PATCH", `/agents/${id}/policy`, { key: admin, body: { policy: { allowed_actions: ["search"], spending_limit: 20 } } });
    assert.equal(r.status, 200, r.text);
    const after = await agent(child);
    assert.deepEqual([after.policy.allowed_actions, after.policy.spending_limit], [["search"], 20]);
  })],

  ["stopping the parent stops helpers, and they cannot run without it", setup(async ({ s, admin, id, delegate, agent, ask }) => {
    const r = await delegate({ spending_limit: 10, can_delegate: true });
    const child = r.body.agent.id;
    const grand = (await delegate({ spending_limit: 5 }, r.body.api_key, child)).body.agent.id;
    await s.call("POST", `/agents/${id}/suspend`, { key: admin, body: {} });
    for (const x of [child, grand]) assert.equal((await agent(x)).status, "suspended");
    assert.equal((await ask(child, r.body.api_key, BUY)).verdict?.status ?? "BLOCKED", "BLOCKED");
    assert.equal((await s.call("POST", `/agents/${child}/reactivate`, { key: admin, body: {} })).status, 409);
    await s.call("POST", `/agents/${id}/reactivate`, { key: admin, body: {} });
    assert.equal((await agent(child)).status, "suspended", "came back by itself");
    assert.equal((await s.call("POST", `/agents/${child}/reactivate`, { key: admin, body: {} })).status, 200);
    assert.equal((await s.call("POST", "/agents/suspend-all", { key: admin, body: {} })).status, 200);
    for (const x of [id, child, grand]) assert.equal((await agent(x)).status, "suspended");
  })],

  ["a stopped helper's budget goes back, and what it spent stays spent", setup(async ({ s, admin, id, delegate, agent, ask, key }) => {
    const stop = (x, how = "suspend") => s.call("POST", `/agents/${x}/${how}`, { key: admin, body: {} });
    const limit = async (x) => (await agent(x)).policy.spending_limit;
    const r = await delegate({ spending_limit: 40 });
    const child = r.body.agent.id;
    assert.equal((await ask(child, r.body.api_key, { ...BUY, amount: 25 })).verdict.status, "APPROVED");
    await stop(child);
    assert.deepEqual([await limit(id), await limit(child)], [100, 0]);
    assert.equal((await ask(id, key, { ...BUY, amount: 45 })).verdict.status, "APPROVED");
    assert.equal((await ask(id, key, { ...BUY, amount: 35 })).verdict.status, "BLOCKED", "the helper's $25 was spent twice");

    await stop(child, "reactivate");
    await stop(child);
    await stop(child, "retire");
    assert.equal(await limit(id), 100, "given back twice");
  })],

  // Two ways per test: the free plan allows five agents.
  ...[["the helper", "the top"], ["everything", "the middle by retiring"]].map((ways) => [`budgets come back up a chain when stopping ${ways.join(" or ")}`, setup(async ({ s, admin, id, delegate, agent }) => {
    const limit = async (x) => (await agent(x)).policy.spending_limit;
    const chain = async () => {
      const r = await delegate({ spending_limit: 30, can_delegate: true });
      const child = r.body.agent.id;
      const grand = (await delegate({ spending_limit: 10 }, r.body.api_key, child)).body.agent.id;
      return [child, grand];
    };
    for (const how of ways) {
      const [child, grand] = await chain();
      const r = how === "everything" ? await s.call("POST", "/agents/suspend-all", { key: admin, body: {} })
        : await s.call("POST", `/agents/${how === "the top" ? id : child}/${how.endsWith("retiring") ? "retire" : "suspend"}`, { key: admin, body: {} });
      assert.equal(r.status, 200, how + r.text);
      assert.deepEqual([await limit(id), await limit(child), await limit(grand)], [100, 0, 0], how);
      await s.call("POST", `/agents/${id}/reactivate`, { key: admin, body: {} });
    }
  })]),

  ["schema.sql and migration 011 agree, and it runs twice", setup(async ({ s }) => {
    const text = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
    const cut = (t) => t.slice(t.indexOf("-- BEGIN return_budget"), t.indexOf("-- END return_budget"));
    assert.equal(cut(text("schema.sql")), cut(text("migrations/011_return_budget.sql")));
    await s.supabase.db.exec(text("migrations/011_return_budget.sql"));
    await s.supabase.db.exec(text("migrations/011_return_budget.sql"));
  })],

  ["schema.sql and migration 010 agree, and the migration runs twice", setup(async ({ s }) => {
    const text = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
    const cut = (t) => t.slice(t.indexOf("-- BEGIN delegation"), t.indexOf("-- END delegation"));
    assert.equal(cut(text("schema.sql")), cut(text("migrations/010_delegation.sql")));
    await s.supabase.db.exec(text("migrations/010_delegation.sql"));
    await s.supabase.db.exec(text("migrations/010_delegation.sql"));
    assert.equal((await rows(s, "select has_function_privilege('anon', 'public.delegate_agent(uuid,text,jsonb,jsonb,numeric)', 'execute') as ok").catch(() => [{ ok: false }]))[0].ok, false);
  })],
];
