// A helper may borrow its parent's unused budget for a day, and the Activity
// screen says what to improve.
const fs = require("fs");
const path = require("path");
const { boot, rows, assert, ROOT } = require("../helpers");

const RULES = { spending_limit: 100, requires_human_signoff_over: 50, can_delegate: true, share_budget: true };

const setup = (fn, policy = RULES) => async () => {
  const s = await boot();
  try {
    const admin = await s.signUp();
    const id = await s.newAgent(admin, { policy });
    const key = (await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "k" } })).body.api_key;
    const child = (await s.call("POST", `/agents/${id}/delegate`, { key, body: { name: "Helper", role: "Buyer", policy: { spending_limit: 10 } } })).body;
    const ask = async (x, k, amount) => (await s.call("POST", `/agents/${x}/audit`, { key: k, body: { action: { type: "purchase", amount, domain: "paper.com" } } })).body.verdict;
    const activity = async (x) => (await s.call("GET", "/activity", { key: admin })).body.agents.find((a) => a.id === x);
    const helper = child.agent.id;
    await fn({ s, admin, id, key, helper, helperKey: child.api_key, ask, activity });
  } finally { s.stop(); }
};

module.exports = [
  ["a helper borrows only what it is short of, and the parent cannot spend it too", setup(async ({ id, key, helper, helperKey, ask, activity }) => {
    assert.equal((await ask(helper, helperKey, 40)).status, "APPROVED", "borrowed 30");
    assert.equal((await activity(helper)).borrowed_today, 30);
    assert.equal((await activity(id)).lent_today, 30);
    // The parent had 90, lent 30.
    assert.equal((await ask(id, key, 49)).status, "APPROVED");
    assert.equal((await ask(id, key, 12)).status, "BLOCKED", "spent money that was lent");
    assert.equal((await ask(id, key, 11)).status, "APPROVED");
    assert.equal((await ask(helper, helperKey, 1)).status, "BLOCKED", "nothing left to borrow");
  })],

  ["borrowing changes no rules, and ends with the day", setup(async ({ s, admin, id, helper, helperKey, ask, activity }) => {
    assert.equal((await ask(helper, helperKey, 40)).status, "APPROVED");
    const policy = async (x) => (await s.call("GET", `/agents/${x}`, { key: admin })).body.agent.policy.spending_limit;
    assert.deepEqual([await policy(id), await policy(helper)], [90, 10]);
    await s.supabase.db.exec("update budget_loans set day = day - 1");
    assert.equal((await activity(id)).lent_today, 0);
  })],

  ["nothing is borrowed without sharing, or for what a person must approve", setup(async ({ s, admin, id, helper, helperKey, ask }) => {
    assert.notEqual((await ask(helper, helperKey, 60)).status, "APPROVED");
    await s.call("PATCH", `/agents/${id}/policy`, { key: admin, body: { policy: { share_budget: false } } });
    assert.equal((await ask(helper, helperKey, 20)).status, "BLOCKED");
    assert.equal((await rows(s, "select * from budget_loans")).length, 0);
  })],

  ["stopping a borrower cannot create money", setup(async ({ s, admin, id, key, helper, helperKey, ask }) => {
    assert.equal((await ask(helper, helperKey, 40)).status, "APPROVED");
    await s.call("POST", `/agents/${helper}/suspend`, { key: admin, body: {} });
    // 100 for the day, 40 of it spent by the helper.
    assert.equal((await ask(id, key, 49)).status, "APPROVED");
    assert.equal((await ask(id, key, 12)).status, "BLOCKED");
    assert.equal((await ask(id, key, 11)).status, "APPROVED");
  })],

  ["the owner is told what to improve", setup(async ({ helper, helperKey, ask, activity }) => {
    assert.deepEqual((await activity(helper)).suggestions, []);
    for (let i = 0; i < 3; i++) assert.equal((await ask(helper, helperKey, 200)).status, "BLOCKED");
    assert.match((await activity(helper)).suggestions.join(), /Refused 3 times this week/);
  })],

  ["schema.sql and the migration are the same, and it can run twice", setup(async ({ s }) => {
    const text = (file) => fs.readFileSync(path.join(ROOT, file), "utf8").replace(/\r\n/g, "\n");
    const cut = (t) => t.slice(t.indexOf("-- BEGIN budget_sharing"), t.indexOf("-- END budget_sharing"));
    assert.equal(cut(text("schema.sql")), cut(text("migrations/014_budget_sharing.sql")));
    await s.supabase.db.exec(text("migrations/014_budget_sharing.sql"));
    await s.supabase.db.exec(text("migrations/014_budget_sharing.sql"));
  })],
];
