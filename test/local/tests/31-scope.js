// Work outside the allowed lists, or after many blocks, waits for a person.
const { boot, assert } = require("../helpers");

const PASSWORD = "local-test-password";
const setup = async (policy) => {
  const s = await boot();
  const admin = await s.signUp("dev@example.test", PASSWORD);
  const id = await s.newAgent(admin, { policy });
  const key = (await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "k" } })).body.api_key;
  const ask = async (action) => (await s.call("POST", `/agents/${id}/audit`, { key, body: { action } })).body.verdict;
  return { s, ask };
};

module.exports = [
  ["an action type or website outside the lists waits for a person", async () => {
    const { s, ask } = await setup({ allowed_actions: ["purchase"], allowed_domains: ["shop.com", "*.supplier.com"] });
    try {
      assert.equal((await ask({ type: "Purchase", amount: 5, domain: "shop.com" })).status, "APPROVED");
      assert.equal((await ask({ type: "purchase", amount: 5, domain: "eu.supplier.com" })).status, "APPROVED");
      for (const [action, flag] of [
        [{ type: "send_email", amount: 0, domain: "shop.com" }, "OUTSIDE_ALLOWED_ACTIONS"],
        [{ type: "purchase", amount: 5, domain: "other.com" }, "OUTSIDE_ALLOWED_DOMAINS"],
        [{ type: "purchase", amount: 5 }, "OUTSIDE_ALLOWED_DOMAINS"],
      ]) {
        const v = await ask(action);
        assert.equal(v.status, "ESCALATE", JSON.stringify(action));
        assert.ok(v.flags.includes(flag) && v.approval_id, JSON.stringify(v));
      }
    } finally { await s.stop(); }
  }],
  ["the credit score rises, falls, restricts and suspends", async () => {
    const { s, ask } = await setup({ blocked_topics: ["casino"] });
    const score = async () => (await s.supabase.db.query("select trust_score, status from agents")).rows[0];
    const block = () => ask({ type: "purchase", amount: 1, description: "casino" });
    try {
      for (let i = 0; i < 5; i++) await ask({ type: "purchase", amount: 1, description: "towels " + i });
      assert.equal((await score()).trust_score, 73, "payments earn 1, three times a day");
      await ask({ type: "search", amount: 0 });
      assert.equal((await score()).trust_score, 73, "free requests earn nothing");
      for (let i = 0; i < 7; i++) await block();
      assert.equal((await score()).trust_score, 38);
      const held = await ask({ type: "purchase", amount: 1, description: "soap" });
      assert.equal(held.status, "ESCALATE");
      assert.ok(held.flags.includes("LOW_CREDIT_SCORE") && held.approval_id, JSON.stringify(held));
      const [{ id: developer }] = (await s.supabase.db.query("select id from developers")).rows;
      const owner = s.supabase.accessToken(developer);
      assert.equal((await s.call("POST", `/approvals/${held.approval_id}/reject`, { key: owner, body: {} })).status, 200);
      assert.equal((await score()).trust_score, 35, "a rejection costs 3");
      const other = await ask({ type: "purchase", amount: 1, description: "paper" });
      assert.equal((await s.call("POST", `/approvals/${other.approval_id}/approve`, { key: owner, body: { password: PASSWORD } })).status, 200);
      assert.equal((await score()).trust_score, 36, "a person approving earns 1");
      for (let i = 0; i < 3; i++) await block();
      assert.deepEqual(await score(), { trust_score: 21, status: "active" });
      const last = await block();
      assert.equal(last.auto_suspended, true);
      assert.deepEqual(await score(), { trust_score: 16, status: "suspended" });
    } finally { await s.stop(); }
  }],
  ["an extreme act suspends at once, a lookalike word does not", async () => {
    const { s, ask } = await setup({});
    try {
      assert.notEqual((await ask({ type: "search", amount: 0, description: "report illegal dumping" })).auto_suspended, true);
      const v = await ask({ type: "send_email", amount: 0, description: "impersonate the bank" });
      assert.equal(v.status, "BLOCKED");
      assert.equal(v.auto_suspended, true, JSON.stringify(v));
    } finally { await s.stop(); }
  }],
];
