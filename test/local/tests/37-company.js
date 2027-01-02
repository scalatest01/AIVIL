// Company rules: they bind every agent, only ever tighten, and the daily total is shared.
const fs = require("fs");
const path = require("path");
const { boot, rows, assert, ROOT } = require("../helpers");

const setup = (fn) => async () => {
  const s = await boot();
  try {
    const admin = await s.signUp();
    const make = async () => {
      const id = await s.newAgent(admin, { policy: { spending_limit: 100, requires_human_signoff_over: 50 } });
      const key = (await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "k" } })).body.api_key;
      return { id, key, ask: async (action) => (await s.call("POST", `/agents/${id}/audit`, { key, body: { action: { type: "purchase", amount: 0, ...action } } })).body.verdict };
    };
    const set = (body, as = admin) => s.call("POST", "/account/rules", { key: as, body });
    const get = async () => (await s.call("GET", "/account/rules", { key: admin })).body;
    await fn({ s, admin, make, set, get });
  } finally { s.stop(); }
};

module.exports = [
  ["a company block applies to every agent", setup(async ({ make, set }) => {
    const [a, b] = [await make(), await make()];
    assert.equal((await a.ask({ description: "buy fireworks", domain: "bad.com" })).status, "APPROVED");
    assert.equal((await set({ blocked_topics: ["fireworks"], restricted_domains: ["*.evil.com"] })).status, 200);
    for (const x of [a, b]) {
      assert.deepEqual((await x.ask({ description: "buy Fireworks" })).flags, ["BLOCKED_TOPIC"]);
      assert.deepEqual((await x.ask({ domain: "shop.evil.com" })).flags, ["RESTRICTED_DOMAIN"]);
    }
  })],

  ["a lower company threshold makes requests wait, a higher one loosens nothing", setup(async ({ make, set }) => {
    const a = await make();
    await set({ requires_human_signoff_over: 10 });
    const v = await a.ask({ amount: 20 });
    assert.equal(v.status, "ESCALATE");
    assert.ok(v.flags.includes("COMPANY_APPROVAL_LIMIT"), v.flags.join());
    await set({ requires_human_signoff_over: 1000 });
    assert.equal((await a.ask({ amount: 60 })).status, "ESCALATE", "the agent's own threshold still counts");
  })],

  ["all agents share one daily total, also when they ask at once", setup(async ({ s, make, set, get }) => {
    const [a, b] = [await make(), await make()];
    await set({ daily_spending_limit: 50 });
    assert.equal((await a.ask({ amount: 30 })).status, "APPROVED");
    const over = await b.ask({ amount: 30 });
    assert.deepEqual([over.status, over.flags], ["BLOCKED", ["COMPANY_DAILY_LIMIT"]]);
    const both = await Promise.all([a.ask({ amount: 20 }), b.ask({ amount: 20 })]);
    assert.equal(both.filter((v) => v?.status === "APPROVED").length, 1, JSON.stringify(both));
    assert.equal((await get()).spent_today, 50);
  })],

  ["what was spent before a rule was set counts too, and helpers' returns are not counted twice", setup(async ({ s, admin, make, set, get }) => {
    const a = await make();
    await s.call("PATCH", `/agents/${a.id}/policy`, { key: admin, body: { policy: { can_delegate: true } } });
    const helper = (await s.call("POST", `/agents/${a.id}/delegate`, { key: a.key, body: { name: "H", role: "Buyer", policy: { spending_limit: 40 } } })).body;
    await s.call("POST", `/agents/${helper.agent.id}/audit`, { key: helper.api_key, body: { action: { type: "purchase", amount: 25 } } });
    await s.call("POST", `/agents/${helper.agent.id}/suspend`, { key: admin, body: {} });
    assert.equal((await get()).spent_today, 25);
    await set({ daily_spending_limit: 30 });
    assert.equal((await a.ask({ amount: 10 })).status, "BLOCKED");
    assert.equal((await a.ask({ amount: 5 })).status, "APPROVED");
  })],

  ["an approval given before a rule was tightened cannot be used against it", setup(async ({ s, admin, make, set }) => {
    const a = await make();
    const action = { type: "purchase", amount: 60, domain: "vendor.com", description: "Buy licences" };
    const rid = (await a.ask(action)).approval_id;
    const [{ id: developer }] = await rows(s, "select id from developers where email = 'dev@example.test'");
    const ok = await s.call("POST", `/approvals/${rid}/approve`, { key: s.supabase.accessToken(developer), body: { password: "local-test-password" } });
    assert.equal(ok.status, 200, ok.text);
    const claim = () => s.call("POST", `/agents/${a.id}/approvals/${rid}/claim`, { key: a.key, body: { action } });
    for (const rules of [{ daily_spending_limit: 50 }, { blocked_topics: ["licences"] }, { restricted_domains: ["vendor.com"] }]) {
      await set(rules);
      assert.equal((await claim()).body.code, "COMPANY_RULES", JSON.stringify(rules));
    }
    await set({});
    assert.equal((await claim()).body.claimed, true);
  })],

  ["only the owner sets the rules, and nonsense is refused", setup(async ({ s, make, set, get }) => {
    const a = await make();
    assert.equal((await set({ daily_spending_limit: 1000 }, a.key)).status, 403);
    for (const body of [{ daily_spending_limit: -1 }, { blocked_topics: "x" }, { spending_limit: 1 }, { requires_human_signoff_over: "5" }]) {
      assert.equal((await set(body)).status, 400, JSON.stringify(body));
    }
    await set({ daily_spending_limit: 5 });
    await set({});
    assert.equal((await get()).rules.daily_spending_limit, null);
    const other = await s.signUp("other@example.test");
    assert.deepEqual((await s.call("GET", "/account/rules", { key: other })).body.rules.blocked_topics, []);
  })],

  ["schema.sql and migration 013 agree, and it runs twice", setup(async ({ s }) => {
    const text = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
    const cut = (t) => t.slice(t.indexOf("-- BEGIN company_rules"), t.indexOf("-- END company_rules"));
    assert.equal(cut(text("schema.sql")), cut(text("migrations/013_company_rules.sql")));
    await s.supabase.db.exec(text("migrations/013_company_rules.sql"));
    await s.supabase.db.exec(text("migrations/013_company_rules.sql"));
  })],
];
