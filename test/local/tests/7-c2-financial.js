const { boot, rows, assert } = require("../helpers");

const withAgent = (fn) => async () => {
  const s = await boot();
  try {
    const key = await s.signUp();
    const id = await s.newAgent(key);
    await fn(s, (body, k = key, agent = id) => s.call("POST", `/agents/${agent}/audit`, { key: k, ...(typeof body === "string" ? { raw: body } : { body }) }));
  } finally { s.stop(); }
};
const logCount = async (s) => (await rows(s, "select count(*)::int as n from audit_log"))[0].n;
const refusedAll = async (s, audit, bodies) => {
  for (const body of bodies) {
    const r = await audit(body);
    assert.equal(r.status, 400, `${typeof body === "string" ? body : JSON.stringify(body)} gave ${r.status}: ${r.text}`);
    assert.equal(r.body.verdict, undefined);
  }
  assert.equal(await logCount(s), 0);
};

module.exports = [
  ["a financial or unknown action without an amount is refused", withAgent(async (s, audit) => {
    const types = ["purchase", "transfer", "payment", "api_call", "refund", "Purchase", "Search", "web_search ", "", "unknown"];
    await refusedAll(s, audit, [
      ...types.map((type) => ({ action: { type, description: "x" } })),
      ...types.filter(Boolean).map((type) => ({ type })),
      { action: {} }, { action: { description: "buy a licence", domain: "a.com" } },
    ]);
  })],
  ["misspelled and misplaced amount fields are refused", withAgent(async (s, audit) => {
    await refusedAll(s, audit, [
      { action: { type: "search", Amount: 5000 } }, { action: { type: "search", amout: 5000 } },
      { action: { type: "search", amount_usd: 5000 } }, { action: { type: "search", value: 5000 } },
      { action: { type: "purchase", amount: 1, price: 5000 } }, { action: { type: "search", details: { amount: 5000 } } },
      { action: { type: "search" }, amount: 5000 }, { action: { type: "search" }, amount_usd: 5000 },
      { type: "search", amount_usd: 5000 }, { type: "purchase", amount: 1, action_amount: 5000 },
      { type: "search", action_type: "purchase", amount: 1 }, { amount: 5000 },
    ]);
  })],
  ["malformed amounts are refused, including fractions of a cent", withAgent(async (s, audit) => {
    const values = ["-1", '"10"', "null", "NaN", "Infinity", "-Infinity", "1e999", '""', "[10]", '{"v":1}', "true", "100.004", "0.001", "1000000001"];
    await refusedAll(s, audit, values.flatMap((v) => [
      `{"action":{"type":"purchase","amount":${v}}}`, `{"action":{"type":"search","amount":${v}}}`, `{"type":"purchase","amount":${v}}`,
    ]));
  })],
  ["non-financial actions still work, and any amount on them is checked", withAgent(async (s, audit) => {
    for (const type of ["search", "web_search", "send_email", "read"]) {
      assert.equal((await audit({ action: { type } })).body.verdict?.status, "APPROVED", type);
      assert.equal((await audit({ type })).body.verdict?.status, "APPROVED", type);
    }
    assert.equal((await audit({ action: { type: "search", amount: 500 } })).body.verdict.status, "BLOCKED");
    assert.equal((await audit({ action: { type: "purchase", amount: 19.99 } })).body.verdict.status, "APPROVED");
    assert.equal((await audit({ action: { type: "api_call", amount: 0 } })).body.verdict.status, "APPROVED");
  })],
  ["the demo key follows the same rules", withAgent(async (s, audit) => {
    for (const action of [{ type: "purchase" }, { type: "purchase", amount_usd: 9 }, {}]) {
      assert.equal((await audit({ action }, "aivil_demo", "AGT-DEMO001")).status, 400);
    }
  })],
];
