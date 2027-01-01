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
  ["five recent blocks stop spending without a person, and good requests restore it", async () => {
    const { s, ask } = await setup({ blocked_topics: ["casino"] });
    try {
      for (let i = 0; i < 4; i++) assert.equal((await ask({ type: "purchase", amount: 1, description: "casino" })).status, "BLOCKED");
      assert.equal((await ask({ type: "purchase", amount: 1 })).status, "APPROVED");
      await ask({ type: "purchase", amount: 1, description: "casino" });
      const held = await ask({ type: "purchase", amount: 1 });
      assert.equal(held.status, "ESCALATE");
      assert.ok(held.flags.includes("POOR_RECENT_RECORD"), JSON.stringify(held));
      assert.equal((await ask({ type: "search", amount: 0 })).status, "APPROVED");
      for (let i = 0; i < 20; i++) await ask({ type: "search", amount: 0, description: `q${i}` });
      assert.equal((await ask({ type: "purchase", amount: 1 })).status, "APPROVED");
    } finally { await s.stop(); }
  }],
];
