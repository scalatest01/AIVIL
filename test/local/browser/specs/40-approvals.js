// The Approvals screen, driven by clicking and typing.
const { withApp, assert } = require("../harness");

const PASSWORD = "local-test-password";
const EMAIL = "dev@example.test";
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const see = (scope, text) => scope.getByText(text).first().waitFor();

async function start(h) {
  const admin = await h.server.signUp();
  const id = await h.server.newAgent(admin, { name: "Atlas", policy: { spending_limit: 500, requires_human_signoff_over: 50 } });
  const made = await h.server.call("POST", `/agents/${id}/keys`, { key: admin, body: {} });
  const key = made.body.api_key;
  const ask = async (amount, description) => (await h.server.call("POST", `/agents/${id}/audit`, {
    key, body: { action: { type: "purchase", amount, domain: "vendor.com", description } },
  })).body.verdict.approval_id;
  const claim = (rid, amount, description) => h.server.call("POST", `/agents/${id}/approvals/${rid}/claim`, {
    key, body: { action: { type: "purchase", amount, domain: "vendor.com", description } },
  });
  await h.goto("/app");
  await h.page.getByPlaceholder(/^aivil_x/).fill(admin);
  await h.page.getByRole("button", { name: /ENTER DASHBOARD/ }).click();
  await see(h.page, "Welcome back");
  await h.page.getByRole("button", { name: /Approvals$/ }).click();
  return { admin, ask, claim };
}
const ownerSignIn = async (h) => {
  await h.page.getByPlaceholder("Email").fill(EMAIL);
  await h.page.getByPlaceholder("Password", { exact: true }).fill(PASSWORD);
  await button(h.page, "SIGN IN").click();
};
const card = (h, rid) => h.page.locator(`[data-approval="${rid}"]`);

module.exports = [
  withApp("approvals: owner signs in, approves with a password, rejects, and sees what the agent did", async (h) => {
    const { ask, claim } = await start(h);
    const first = await ask(60, "Buy paper \u202Elooks-harmless <img src=x onerror=alert(1)>");
    const second = await ask(70, "Buy chairs");
    let asked = 0;
    h.page.on("dialog", (d) => { asked++; d.accept(); });

    await see(h.page, "An API key cannot.");
    await ownerSignIn(h);
    await card(h, first).waitFor();
    // Hidden characters are spelled out, and markup stays text.
    await see(card(h, first), "Buy paper \\u202elooks-harmless <img src=x onerror=alert(1)>");
    await h.shot("40-approvals-pending");

    await button(card(h, first), "APPROVE").click();
    await see(h.page, "Enter your password to approve.");
    const password = h.page.getByPlaceholder("Password (needed to approve)");
    await password.fill("wrong password");
    await button(card(h, first), "APPROVE").click();
    await see(h.page, "Wrong password");
    await see(card(h, first), "WAITING FOR YOU");

    await password.fill(PASSWORD);
    await button(card(h, first), "APPROVE").click();
    await see(card(h, first), "APPROVED · NOT YET TAKEN");
    assert.equal(await password.inputValue(), "", "the password stayed in the field");

    await button(card(h, second), "REJECT").click();
    await see(card(h, second), "REJECTED");
    await see(h.page, "Nothing is waiting for you.");

    assert.equal((await claim(first, 60, "Buy paper \u202Elooks-harmless <img src=x onerror=alert(1)>")).status, 200);
    assert.equal((await claim(second, 70, "Buy chairs")).status, 409);
    await button(h.page, "REFRESH").click();
    await see(card(h, first), "TAKEN BY AGENT · OUTCOME NOT REPORTED");
    await h.shot("40-approvals-history");

    const kept = await h.browserState();
    for (const where of ["url", "local", "session", "cookies", "html"]) assert.ok(!kept[where].includes(PASSWORD) && !kept[where].includes("stand-in."), where);
    await button(h.page, "SIGN OUT OF APPROVALS").click();
    await h.page.getByPlaceholder("Email").waitFor();
    assert.equal(await card(h, first).count(), 0);
    assert.equal(asked, 2, "one confirmation for each attempt to approve");
  }),

  withApp("approvals: a failing service says so and shows nothing as approved", async (h) => {
    const { ask } = await start(h);
    const rid = await ask(60, "Buy paper");
    h.page.on("dialog", (d) => d.accept());
    await ownerSignIn(h);
    await card(h, rid).waitFor();
    h.respond("POST", /\/approve$/, 503, { error: "Approvals cannot be reached right now. Do not proceed." });
    await h.page.getByPlaceholder("Password (needed to approve)").fill(PASSWORD);
    await button(card(h, rid), "APPROVE").click();
    await see(h.page, "Approvals cannot be reached right now.");
    await see(card(h, rid), "WAITING FOR YOU");
    h.override("POST", /\/reject$/, (route) => route.abort());
    await button(card(h, rid), "REJECT").click();
    await see(h.page, "Nothing is confirmed");
    const [{ state }] = await h.rows(`select state from approval_requests where id = '${rid}'`);
    assert.equal(state, "pending");
  }),
];
