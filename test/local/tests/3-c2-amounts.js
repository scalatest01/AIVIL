const { boot, rows, assert } = require("../helpers");

const withAgent = (fn) => async () => {
  const s = await boot();
  try {
    const key = await s.signUp();
    const id = await s.newAgent(key);
    await fn(s, key, id);
  } finally { s.stop(); }
};
const logCount = async (s) => (await rows(s, "select count(*)::int as n from audit_log"))[0].n;

module.exports = [
  ["invalid amounts are refused and never approved", withAgent(async (s, key, id) => {
    const route = `/agents/${id}/audit`;
    const bad = [-1, -5000, "30", "$5,000", "abc", "", "NaN", "Infinity", null, true, [], [5], {}, 1e10];
    // JSON itself cannot carry NaN or Infinity; 1e999 parses to Infinity.
    const raws = [
      ...bad.map((amount) => JSON.stringify({ action: { type: "purchase", amount } })),
      '{"action":{"amount":1e999}}', '{"action":{"amount":-1e999}}', '{"action":{"amount":NaN}}',
      JSON.stringify({ type: "purchase", amount: "5000" }),
      JSON.stringify({ type: "purchase", amount: null }),
      JSON.stringify({ type: "purchase", action_amount: -3 }),
      JSON.stringify({ action: { type: "purchase" }, amount: 5000 }),
      JSON.stringify({ action: { type: "purchase", action_amount: 5000 } }),
    ];
    for (const raw of raws) {
      const r = await s.call("POST", route, { key, raw });
      assert.equal(r.status, 400, `${raw} gave ${r.status}: ${r.text}`);
      assert.equal(r.body.verdict, undefined);
    }
    assert.equal(await logCount(s), 0, "a refused request was logged as a verdict");
  })],
  ["valid amounts still work", withAgent(async (s, key, id) => {
    for (const [body, expected] of [
      [{ action: { type: "search" } }, "APPROVED"],
      [{ action: { amount: 0 } }, "APPROVED"],
      [{ action: { amount: 0.5 } }, "APPROVED"],
      [{ type: "purchase", amount: 60 }, "ESCALATE"],
      [{ type: "purchase", action_amount: 500 }, "BLOCKED"],
      [{ action: { amount: 1e9 } }, "BLOCKED"],
    ]) {
      const r = await s.call("POST", `/agents/${id}/audit`, { key, body });
      assert.equal(r.body.verdict?.status, expected, `${JSON.stringify(body)}: ${r.text}`);
    }
  })],
  ["the demo key applies the same amount rules", async () => {
    const s = await boot();
    try {
      for (const amount of [-1, "5000", null]) {
        const r = await s.call("POST", "/agents/AGT-DEMO001/audit", { key: "aivil_demo", body: { action: { amount } } });
        assert.equal(r.status, 400, r.text);
      }
    } finally { s.stop(); }
  }],
];
