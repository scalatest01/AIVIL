// The owner is emailed when an action waits for approval, but not for every one.
// No RESEND_API_KEY here, so the server logs each email it would have sent.
const { boot, assert } = require("../helpers");

const NOTICE = /Email skipped \(RESEND_API_KEY not set\): AIVIL: an action is waiting for your approval/g;

module.exports = [
  ["approval notice: one email for a burst of escalations, none for other verdicts", async () => {
    const s = await boot();
    try {
      const admin = await s.signUp();
      const id = await s.newAgent(admin, { policy: { spending_limit: 100, requires_human_signoff_over: 50 } });
      const ask = (amount) => s.call("POST", `/agents/${id}/audit`, { key: admin, body: { action: { type: "purchase", amount, domain: "vendor.com", description: "Buy" } } });
      const sent = () => (s.log.match(NOTICE) || []).length;
      const settle = () => new Promise((r) => setTimeout(r, 300));

      assert.equal((await ask(10)).body.verdict.status, "APPROVED");
      await settle();
      assert.equal(sent(), 0, "no email for an approved action");

      const made = await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "k" } });
      const asAgent = await s.call("POST", `/agents/${id}/audit`, { key: made.body.api_key, body: { action: { type: "purchase", amount: 60, domain: "vendor.com", description: "Buy" } } });
      assert.equal(asAgent.body.verdict.status, "ESCALATE");
      assert.equal((await ask(70)).body.verdict.status, "ESCALATE");
      await settle();
      assert.equal(sent(), 1, "one email for two escalations in a row");
    } finally { await s.stop(); }
  }],
];
