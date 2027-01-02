// The signed-in dashboard, driven by clicking and typing.
const { withApp, assert, SITE } = require("../harness");

const PASSWORD = "local-test-password";
const EMAIL = "dev@example.test";
const FULL_KEY = /^aivil_[A-Za-z0-9_-]{16,}$/;

// ── page helpers ──
const button = (scope, name) => scope.getByRole("button", { name });
const nav = (h, label) => button(h.page, new RegExp(`${label}( \\d+)?$`)).first().click();
const field = (scope, label) => scope.locator(`div:text-is("${label}") + input`);
const overlay = (h, title) => h.page.locator('div[style*="position: fixed"][style*="z-index: 200"]').filter({ hasText: title });
const keyRow = (scope, name) => scope.locator('div[style*="border-top"]').filter({ has: (scope.page ? scope.page() : scope).getByText(name, { exact: true }) });
const card = (h, name) => h.page.locator('div[style*="padding: 18px 20px"]').filter({ has: h.page.getByText(name, { exact: true }) });
const see = (scope, text) => scope.getByText(text).first().waitFor();
const until = async (check, what) => {
  for (let i = 0; i < 60; i++) { if (await check()) return; await new Promise((r) => setTimeout(r, 100)); }
  assert.fail(`timed out: ${what}`);
};

// Accepts (or refuses) every window.confirm and records the questions.
const dialogs = (h) => {
  const d = { accept: true, asked: [] };
  h.page.on("dialog", (dialog) => { d.asked.push(dialog.message()); d.accept ? dialog.accept() : dialog.dismiss(); });
  return d;
};

async function signIn(h, key) {
  await h.goto("/app");
  await h.page.getByPlaceholder(/^aivil_x/).fill(key);
  await button(h.page, /ENTER DASHBOARD/).click();
  await see(h.page, "Welcome back");
}
// Account, one agent per name, then sign in.
async function start(h, ...names) {
  const admin = await h.server.signUp();
  const ids = [];
  for (const name of names) ids.push(await h.server.newAgent(admin, { name }));
  await signIn(h, admin);
  return { admin, ids };
}
const audit = (h, id, key, action = {}) => h.server.call("POST", `/agents/${id}/audit`, {
  key, body: { action: { type: "purchase", amount: 20, domain: "vendor.com", description: "Buy paper", ...action } },
});
const agentKey = async (h, admin, id) => (await h.server.call("POST", `/agents/${id}/keys`, { key: admin, body: {} })).body.api_key;
const status = async (h, key) => (await h.server.call("GET", "/agents", { key })).status;
const shownKey = async (scope) => (await scope.getByText(FULL_KEY).textContent()).trim();

// Where a secret is allowed to be: nowhere but (for the admin key in use) sessionStorage.
async function assertNotKept(h, secrets, what) {
  const s = await h.browserState();
  for (const secret of secrets) {
    for (const where of ["url", "local", "cookies", "html", "inputs"]) {
      assert.ok(!s[where].includes(secret), `${what}: secret found in ${where}`);
    }
  }
  return s;
}

// Every journey also checks the traffic: no server errors, no key in a URL.
const test = (name, fn) => withApp(name, async (h) => {
  await fn(h);
  assert.deepEqual(h.requests.filter((r) => r.status >= 500 || r.path.includes("aivil_")), [], "bad requests");
});

module.exports = [
  test("sign in: bad inputs are refused, an admin key gets in, reload and sign out work", async (h) => {
    const admin = await h.server.signUp();
    const id = await h.server.newAgent(admin);
    const restricted = await agentKey(h, admin, id);
    await h.goto("/app");
    const input = h.page.getByPlaceholder(/^aivil_x/);
    const enter = button(h.page, /ENTER DASHBOARD/);
    await input.fill("hello"); await enter.click();
    await see(h.page, "API key must start with aivil_");
    await input.fill("aivil_wrong_key_000000000000"); await enter.click();
    await see(h.page, "Invalid API key. Check and try again.");
    await input.fill(restricted); await enter.click();
    await see(h.page, "That is an agent key. The dashboard needs your admin key.");
    await h.shot("10-login-agent-key-refused");
    await input.fill(admin); await input.press("Enter");
    await see(h.page, "Welcome back");
    await h.shot("11-overview");

    let s = await assertNotKept(h, [admin, restricted], "signed in");
    assert.deepEqual(JSON.parse(s.session), { aivil_key: admin }, "sessionStorage holds only the admin key");
    await h.page.reload();
    await see(h.page, "Welcome back");

    await nav(h, "Settings");
    await see(h.page, EMAIL);
    await h.shot("12-settings");
    await assertNotKept(h, [admin, PASSWORD], "settings");
    await h.page.getByRole("button", { name: "SIGN OUT", exact: true }).click();
    await h.page.waitForURL(SITE + "/");
    s = await assertNotKept(h, [admin], "after sign out");
    assert.equal(s.session, "{}");
    await h.goto("/app");
    await input.waitFor();
    assert.equal(await input.inputValue(), "");
  }),

  test("create agent: every step, tags, back and cancel, then it works", async (h) => {
    const { admin } = await start(h);
    await h.shot("20-overview-empty");
    await nav(h, "My Agents");
    await button(h.page, "CREATE FIRST AGENT").click();
    await button(h.page, "CANCEL").click();
    await button(h.page, "+ NEW AGENT").click();

    await button(h.page, /NEXT/).click(); // nothing filled in
    assert.ok(await h.page.getByPlaceholder("e.g. Prometheus").isVisible(), "stays on step 1");
    await h.page.getByPlaceholder("e.g. Prometheus").fill("Atlas");
    await h.page.getByPlaceholder("e.g. Procurement Specialist").fill("Buyer");
    await h.page.getByPlaceholder("e.g. Acme Corp").fill("Acme");
    await h.page.getByPlaceholder("What is this agent for?").fill("Buys supplies");
    await h.page.locator("select").selectOption("EU_GDPR");
    await button(h.page, /NEXT/).click();
    await h.page.getByText("Strict", { exact: true }).click();
    await h.page.getByText("Manual review", { exact: true }).click();
    await button(h.page, /NEXT/).click();

    await field(h.page, "SPENDING LIMIT (USD)").fill("250");
    await field(h.page, "HUMAN SIGNOFF FROM (USD)").fill("40");
    await field(h.page, "MAX REQUESTS / HOUR").fill("30");
    const allowed = h.page.getByPlaceholder("e.g. procurement, vendors");
    await allowed.fill("Vendors, pricing, vendors"); await allowed.press("Enter");
    const blocked = h.page.getByPlaceholder("e.g. gambling, adult");
    await blocked.fill("gambling"); await button(h.page, "ADD").nth(1).click();
    await blocked.fill("temp"); await blocked.press("Enter");
    await h.page.locator('span:has-text("temp") > span').click();
    await h.shot("21-create-step3");
    await button(h.page, /NEXT/).click();

    await see(h.page, "vendors, pricing");
    const issue = button(h.page, /ISSUE BIRTH CERTIFICATE/);
    assert.ok(await issue.isDisabled(), "needs the acceptance box");
    await button(h.page, /BACK/).click();
    assert.equal(await field(h.page, "SPENDING LIMIT (USD)").inputValue(), "250", "BACK keeps the values");
    await button(h.page, /NEXT/).click();
    await h.page.getByText("I accept full responsibility").click();
    await h.shot("22-create-review");
    await issue.click();
    await see(h.page, "Connect your agent");
    await h.shot("23-agent-created");

    const [agent] = (await h.server.call("GET", "/agents", { key: admin })).body.agents;
    assert.equal(agent.name, "Atlas");
    assert.equal(agent.jurisdiction, "EU_GDPR");
    for (const [k, v] of Object.entries({ spending_limit: 250, requires_human_signoff_over: 40, max_requests_per_hour: 30,
      enforcement_mode: "strict", rogue_detection: "manual" })) assert.equal(agent.policy[k], v, k);
    assert.deepEqual(agent.policy.allowed_topics, ["vendors", "pricing"]);
    assert.deepEqual(agent.policy.blocked_topics, ["gambling"]);

    await button(h.page, /VIEW ALL AGENTS/).click();
    await see(card(h, "Atlas"), "ACTIVE");
    await button(card(h, "Atlas"), /VIEW DETAILS/).click();
    await see(card(h, "Atlas"), '"spending_limit": 250');
    await h.shot("24-agent-list-details");
  }),

  test("create agent: server validation and the plan limit reach the user", async (h) => {
    const { admin } = await start(h);
    await nav(h, "My Agents");
    const toReview = async (name) => {
      await button(h.page, "+ NEW AGENT").click();
      await h.page.getByPlaceholder("e.g. Prometheus").fill(name);
      await h.page.getByPlaceholder("e.g. Procurement Specialist").fill("r");
      await h.page.getByPlaceholder("e.g. Acme Corp").fill("o");
      await button(h.page, /NEXT/).click();
      await button(h.page, /NEXT/).click();
    };
    const submit = async () => {
      await button(h.page, /NEXT/).click();
      await h.page.getByText("I accept full responsibility").click();
      await button(h.page, /ISSUE BIRTH CERTIFICATE/).click();
    };
    await toReview("x".repeat(101));
    await submit();
    await see(h.page, "name, role, owner must be 1–100 characters");
    for (let i = 0; i < 3; i++) await button(h.page, /BACK/).click();
    await h.page.getByPlaceholder("e.g. Prometheus").fill("Fine");
    await button(h.page, /NEXT/).click(); await button(h.page, /NEXT/).click();
    await field(h.page, "SPENDING LIMIT (USD)").fill("-5");
    await button(h.page, /NEXT/).click();
    await button(h.page, /ISSUE BIRTH CERTIFICATE/).click();
    await see(h.page, "Invalid value for policy.spending_limit");
    await h.shot("25-create-server-error");
    for (let i = 0; i < 3; i++) await button(h.page, /BACK/).click();
    await button(h.page, "CANCEL").click();

    for (let i = 0; i < 5; i++) await h.server.newAgent(admin, { name: `A${i}` });
    await toReview("Sixth");
    await submit();
    await see(h.page, "Agent limit reached for free plan (5)");
    await h.shot("26-create-plan-limit");
    assert.equal((await h.server.call("GET", "/agents", { key: admin })).body.count, 5);
  }),

  test("create agent: a spending limit below 1 can be typed", async (h) => {
    await start(h);
    await nav(h, "My Agents");
    await button(h.page, "+ NEW AGENT").click();
    await h.page.getByPlaceholder("e.g. Prometheus").fill("a");
    await h.page.getByPlaceholder("e.g. Procurement Specialist").fill("r");
    await h.page.getByPlaceholder("e.g. Acme Corp").fill("o");
    await button(h.page, /NEXT/).click(); await button(h.page, /NEXT/).click();
    const limit = field(h.page, "SPENDING LIMIT (USD)");
    await limit.press("Control+a"); await limit.press("Backspace");
    await limit.pressSequentially("0");
    await h.shot("27-create-typed-zero");
    assert.equal(await limit.inputValue(), "0", "typing 0 leaves 0 in the box");
    await limit.press("Control+a"); await limit.pressSequentially("0.5");
    assert.equal(Number(await limit.inputValue()), 0.5);
  }),

  test("policy editor: save once, then locked; a stale editor shows the server's refusal", async (h) => {
    const { admin, ids: [id] } = await start(h, "Atlas");
    await nav(h, "My Agents");
    await button(card(h, "Atlas"), "EDIT POLICY").click();
    const editor = overlay(h, "Edit Policy");
    await field(editor, "SPENDING LIMIT (USD)").fill("75");
    await editor.getByText("strict", { exact: true }).click();
    const blocked = editor.getByPlaceholder("e.g. gambling, adult, illegal");
    await blocked.fill("weapons"); await blocked.press("Enter");
    await h.shot("30-policy-editor");
    await button(editor, "SAVE POLICY").click();
    await see(editor, "Policy updated successfully");
    await editor.waitFor({ state: "detached" });
    const { policy } = (await h.server.call("GET", `/agents/${id}`, { key: admin })).body.agent;
    assert.equal(policy.spending_limit, 75);
    assert.equal(policy.enforcement_mode, "strict");
    assert.deepEqual(policy.blocked_topics, ["weapons"]);

    await button(card(h, "Atlas"), "EDIT POLICY").click();
    await see(editor, "POLICY LOCKED");
    assert.ok(await field(editor, "SPENDING LIMIT (USD)").isDisabled());
    assert.equal(await button(editor, "SAVE POLICY").count(), 0);
    await h.shot("31-policy-locked");
    await button(editor, "CLOSE").click();

    // Changed elsewhere while this editor is open.
    await h.rows(`update agents set policy_updated_at = null where id = '${id}'`);
    await h.page.reload(); await nav(h, "My Agents");
    await button(card(h, "Atlas"), "EDIT POLICY").click();
    await h.server.call("PATCH", `/agents/${id}/policy`, { key: admin, body: { policy: { spending_limit: 10 } } });
    await button(editor, "SAVE POLICY").click();
    await see(editor, "once every 24 hours. Try again in");
    await h.shot("32-policy-stale-refused");
    await button(editor, "CANCEL").click();
  }),

  test("policy editor: a topic typed but not yet added is not silently dropped", async (h) => {
    const { admin, ids: [id] } = await start(h, "Atlas");
    await nav(h, "My Agents");
    await button(card(h, "Atlas"), "EDIT POLICY").click();
    const editor = overlay(h, "Edit Policy");
    await editor.getByPlaceholder("e.g. gambling, adult, illegal").fill("weapons");
    await button(editor, "SAVE POLICY").click();
    await h.page.waitForTimeout(800);
    await h.shot("33-policy-pending-tag");
    const { policy } = (await h.server.call("GET", `/agents/${id}`, { key: admin })).body.agent;
    const stillOpenWithWarning = (await editor.count()) && !(await editor.getByText("Policy updated successfully").count());
    assert.ok(policy.blocked_topics.includes("weapons") || stillOpenWithWarning,
      "said 'Policy updated' but the typed blocked topic was not saved");
  }),

  test("policy editor: a revoked key signs out, as on every other screen", async (h) => {
    const { admin } = await start(h, "Atlas");
    await nav(h, "My Agents");
    await button(card(h, "Atlas"), "EDIT POLICY").click();
    await h.rows("update api_keys set is_active = false where scope = 'admin'");
    await button(overlay(h, "Edit Policy"), "SAVE POLICY").click();
    await h.page.waitForTimeout(1500);
    await h.shot("34-policy-save-with-revoked-key");
    assert.equal(await status(h, admin), 401);
    assert.ok(await h.page.getByText("Your key is no longer valid").count(), "should return to sign-in");
  }),

  test("suspend, reactivate and retire", async (h) => {
    const { admin, ids: [id] } = await start(h, "Atlas");
    const restricted = await agentKey(h, admin, id);
    await nav(h, "My Agents");
    const atlas = card(h, "Atlas");
    await button(atlas, "SUSPEND").click();
    await see(atlas, "HUMAN REVIEW REQUIRED");
    assert.equal((await audit(h, id, restricted)).body.verdict.status, "BLOCKED");
    await h.shot("40-suspended");
    await button(atlas, "REACTIVATE").click();
    await see(atlas, "ACTIVE");
    assert.equal((await audit(h, id, restricted)).body.verdict.status, "APPROVED");

    await button(atlas, "RETIRE").click();
    await h.shot("41-retire-confirm");
    await button(overlay(h, "Retire Agent?"), "CANCEL").click();
    assert.equal((await h.server.call("GET", `/agents/${id}`, { key: admin })).body.agent.status, "active");
    await button(atlas, "RETIRE").click();
    await button(overlay(h, "Retire Agent?"), "YES, RETIRE PERMANENTLY").click();
    await see(atlas, "RETIRED");
    for (const gone of ["SUSPEND", "REACTIVATE", "RETIRE", "EDIT POLICY"]) assert.equal(await atlas.getByRole("button", { name: gone, exact: true }).count(), 0, gone);
    assert.equal((await audit(h, id, restricted)).body.verdict.status, "BLOCKED");
    await button(atlas, "KEYS").click();
    const panel = overlay(h, "Agent keys");
    await see(panel, "REVOKE");
    assert.equal(await button(panel, "CREATE KEY").count(), 0);
    assert.equal(await button(panel, "ROTATE").count(), 0);
    await h.shot("42-retired-keys");
  }),

  test("agent keys: create, copy, list, rotate, revoke", async (h) => {
    const d = dialogs(h);
    const { admin, ids: [id, other] } = await start(h, "Atlas", "Other");
    await h.context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: SITE });
    await nav(h, "My Agents");
    await button(card(h, "Atlas"), "KEYS").click();
    const panel = overlay(h, "Agent keys");
    await see(panel, "No agent keys yet.");
    await panel.getByPlaceholder("Key name, e.g. production").fill("production");
    await button(panel, "CREATE KEY").click();
    const first = await shownKey(panel);
    await h.shot("50-agent-key-shown-once");
    await button(panel, "COPY").click();
    assert.equal(await h.page.evaluate(() => navigator.clipboard.readText()), first);
    await see(keyRow(panel, "production"), "never used");

    // An agent key audits its own agent and nothing else.
    assert.equal((await audit(h, id, first)).body.verdict.status, "APPROVED");
    for (const [method, route, body] of [["GET", "/agents"], ["POST", "/agents", { name: "n", role: "r", owner: "o" }],
      ["POST", `/agents/${id}/suspend`, {}], ["POST", `/agents/${id}/retire`, {}], ["PATCH", `/agents/${id}/policy`, { policy: { spending_limit: 1e6 } }],
      ["GET", `/agents/${id}/keys`], ["POST", `/agents/${id}/keys`, {}], ["POST", `/agents/${other}/audit`, { action: { type: "x", amount: 0 } }]]) {
      assert.equal((await h.server.call(method, route, { key: first, body })).status, 403, `${method} ${route}`);
    }
    const account = await h.server.call("GET", "/account/keys", { key: first });
    assert.equal(account.status, 403);

    await button(panel, "CLOSE").click();
    await assertNotKept(h, [first], "after closing the panel");
    await button(card(h, "Atlas"), "KEYS").click();
    await see(keyRow(panel, "production"), "last used");
    await assertNotKept(h, [first], "panel reopened");

    d.accept = false;
    await button(panel, "ROTATE").click();
    assert.equal((await audit(h, id, first)).status, 200, "cancelled rotate keeps the key");
    d.accept = true;
    await button(panel, "ROTATE").click();
    await panel.getByText(FULL_KEY).waitFor();
    const second = await shownKey(panel);
    assert.notEqual(second, first);
    assert.equal((await audit(h, id, first)).status, 401, "rotated key is dead");
    assert.equal((await audit(h, id, second)).status, 200);
    await h.shot("51-agent-key-rotated");

    await panel.locator('button:text-is("REVOKE")').click();
    await panel.getByText(FULL_KEY).waitFor({ state: "detached" });
    await until(async () => (await panel.locator('button:text-is("REVOKE")').count()) === 0, "no active keys");
    assert.equal((await audit(h, id, second)).status, 401, "revoked key is dead");
    await h.shot("52-agent-key-revoked");
    assert.equal(d.asked.length, 3);
    await button(panel, "CLOSE").click();
    const s = await assertNotKept(h, [first, second], "end");
    assert.deepEqual(JSON.parse(s.session), { aivil_key: admin });
  }),

  test("admin keys in Settings: sign in, create, rotate, revoke", async (h) => {
    const d = dialogs(h);
    const { admin } = await start(h);
    await nav(h, "Settings");
    await h.page.getByPlaceholder("Email").fill(EMAIL);
    await h.page.getByPlaceholder("Password", { exact: true }).fill("not-the-password");
    await button(h.page, "SIGN IN").click();
    await h.page.getByText(/invalid|wrong|incorrect/i).first().waitFor();
    await h.shot("60-admin-keys-wrong-login");
    await h.page.getByPlaceholder("Password", { exact: true }).fill(PASSWORD);
    await button(h.page, "SIGN IN").click();
    const password = h.page.getByPlaceholder("Password (needed for every change)");
    await password.waitFor();
    await see(h.page, "Default Key");

    const newName = h.page.getByPlaceholder("Name for a new admin key");
    await newName.fill("ci");
    await button(h.page, "CREATE KEY").click();
    await see(h.page, "Enter your password first.");
    await password.fill("not-the-password");
    await button(h.page, "CREATE KEY").click();
    await see(h.page, "Wrong password");
    await password.fill(PASSWORD);
    await button(h.page, "CREATE KEY").click();
    const ci = await shownKey(h.page);
    assert.equal(await password.inputValue(), "", "password is cleared after use");
    assert.equal(await status(h, ci), 200);
    await h.shot("61-admin-key-created");

    const row = (name) => keyRow(h.page, name).filter({ has: h.page.locator('button:text-is("REVOKE")') });
    await password.fill(PASSWORD);
    await button(row("ci"), "ROTATE").click();
    await until(async () => (await status(h, ci)) === 401, "old ci key dies");
    await until(async () => (await h.page.getByText(FULL_KEY).count()) && (await shownKey(h.page)) !== ci, "new ci key shown");
    const ci2 = await shownKey(h.page);
    assert.equal(await status(h, ci2), 200);
    await password.fill(PASSWORD);
    await button(row("ci"), "REVOKE").click();
    await until(async () => (await status(h, ci2)) === 401, "revoked ci2 dies");
    await until(async () => (await row("ci").count()) === 0, "ci shown as revoked");
    await h.shot("62-admin-key-revoked");
    assert.equal(await status(h, admin), 200);
    assert.equal(d.asked.length, 2);

    await button(h.page, "SIGN OUT OF KEY MANAGEMENT").click();
    await h.page.getByPlaceholder("Email").waitFor();
    await assertNotKept(h, [ci, ci2, PASSWORD, admin], "after leaving key management");
    const s = await h.browserState();
    assert.deepEqual(JSON.parse(s.session), { aivil_key: admin }, "no session token is stored");
  }),

  test("rotating the key you are signed in with, then revoking the last key, and getting back in", async (h) => {
    const d = dialogs(h);
    const { admin } = await start(h, "Atlas");
    await nav(h, "Settings");
    const manage = async () => {
      await h.page.getByPlaceholder("Email").fill(EMAIL);
      await h.page.getByPlaceholder("Password", { exact: true }).fill(PASSWORD);
      await h.page.getByPlaceholder("Password", { exact: true }).press("Enter");
      await h.page.getByPlaceholder("Password (needed for every change)").waitFor();
    };
    const password = h.page.getByPlaceholder("Password (needed for every change)");
    await manage();
    await password.fill(PASSWORD);
    await button(h.page, "ROTATE").click();
    const next = await shownKey(h.page);
    assert.equal(await status(h, admin), 401, "old key is dead");
    assert.equal(await status(h, next), 200);
    await h.shot("63-rotated-own-key");
    // The next thing that talks to the API with the dead key signs out.
    await nav(h, "My Agents");
    await button(card(h, "Atlas"), "KEYS").click();
    await see(h.page, "Your key is no longer valid");
    await h.shot("64-signed-out-after-rotate");
    await assertNotKept(h, [next], "after forced sign out");

    await h.page.getByPlaceholder(/^aivil_x/).fill(next);
    await button(h.page, /ENTER DASHBOARD/).click();
    await see(h.page, "CONNECTED TO AIVIL"); // returns to the screen you were on
    await nav(h, "Settings");
    await manage();
    await password.fill(PASSWORD);
    await h.page.locator('button:text-is("REVOKE")').click();
    await until(async () => (await status(h, next)) === 401, "last key revoked");
    await until(async () => (await h.page.locator('button:text-is("REVOKE")').count()) === 0, "list updated");
    await h.shot("65-last-key-revoked");
    await nav(h, "Live Feed");
    await see(h.page, "Your key is no longer valid");

    // Recovery from the sign-in screen, with no key at all.
    await button(h.page, /No key yet, or lost it/).click();
    await manage();
    await password.fill(PASSWORD);
    await button(h.page, "CREATE KEY").click();
    const recovered = await shownKey(h.page);
    await h.shot("66-recovery-new-key");
    assert.equal(await status(h, recovered), 200);
    await h.page.getByPlaceholder(/^aivil_x/).fill(recovered);
    await button(h.page, /ENTER DASHBOARD/).click();
    await see(h.page, "CONNECTED TO AIVIL"); // returns to the screen you were on
    await assertNotKept(h, [recovered, next, PASSWORD], "after recovery");
    assert.equal(d.asked.length, 2);
  }),

  test("a forced sign-out does not leave the old key in the sign-in box", async (h) => {
    await start(h, "Atlas");
    await h.rows("update api_keys set is_active = false where scope = 'admin'");
    await nav(h, "My Agents");
    await button(card(h, "Atlas"), "KEYS").click();
    await see(h.page, "Your key is no longer valid");
    await h.shot("67-signed-out-key-still-in-box");
    assert.equal(await h.page.getByPlaceholder(/^aivil_x/).inputValue(), "");
  }),

  test("audit log, live feed and overview show real decisions", async (h) => {
    const { admin, ids: [id] } = await start(h, "Atlas");
    const key = await agentKey(h, admin, id);
    for (const [amount, description, domain] of [[20, "Buy paper"], [60, "Buy a desk"], [20, "Buy chips", "lucky.gambling"]]) {
      await audit(h, id, key, { amount, description, ...(domain && { domain }) });
    }
    await h.page.reload();
    await see(h.page, "Welcome back");
    await see(h.page, "Buy a desk");
    await h.shot("70-overview-activity");
    await nav(h, "Audit Log");
    await see(h.page, "3 RECORDS");
    for (const [filter, text] of [["APPROVED", "Buy paper"], ["ESCALATE", "Buy a desk"], ["BLOCKED", "Buy chips"]]) {
      await button(h.page, filter).click();
      await see(h.page, "1 RECORDS");
      await see(h.page, text);
    }
    await h.shot("71-audit-blocked");

    await nav(h, "Live Feed");
    await see(h.page, "Click for full details");
    await h.page.getByText("Click for full details").first().click();
    await see(h.page, "DECISION DETAILS");
    await see(h.page, "AUDIT SIGNATURE");
    await h.shot("72-live-details");
    await button(h.page, "×").click();
    await audit(h, id, key, { amount: 5, description: "Buy pens", type: "late_purchase" });
    await h.page.getByText("late_purchase").first().waitFor({ timeout: 15000 });
    await button(h.page, "BLOCKED (1)").click();
    await h.shot("73-live-filtered");
    await assertNotKept(h, [key], "audit screens");
  }),

  test("overview: 'blocked today' counts today's blocks only", async (h) => {
    const { admin, ids: [id] } = await start(h, "Atlas");
    await h.rows(`insert into audit_log (agent_id, developer_id, action_type, verdict, created_at)
      select id, developer_id, 'purchase', 'BLOCKED', now() - interval '3 days' from agents where id = '${id}'`);
    await h.page.reload();
    await see(h.page, "BLOCKED TODAY");
    await h.shot("74-blocked-today");
    const value = await h.page.locator('div:text-is("BLOCKED TODAY") + div').textContent();
    assert.equal(value, "0", "a block from three days ago is counted as today");
  }),

  test("live feed with no agents says so instead of loading for ever", async (h) => {
    await start(h);
    await nav(h, "Live Feed");
    await h.page.waitForTimeout(1500);
    await h.shot("75-live-no-agents");
    assert.equal(await h.page.getByText("Loading…").count(), 0);
  }),

  test("an automatic rogue suspension raises the alert", async (h) => {
    const { admin, ids: [id] } = await start(h, "Atlas");
    await h.rows(`insert into audit_log (agent_id, developer_id, action_type, verdict, reason) select a.id, a.developer_id, 'purchase', 'BLOCKED', 'seeded' from agents a, generate_series(1,29) where a.id = '${id}'`);
    const r = await audit(h, id, admin, { domain: "lucky.gambling" });
    assert.equal(r.body.verdict.auto_suspended, true, r.text);
    await h.page.reload();
    await see(h.page, "Welcome back");
    await h.shot("80-rogue-overview");
    assert.ok(await h.page.getByText("AGENT SUSPENDED").count(), "no rogue banner");
  }),

  test("security screen: suspension and reactivation", async (h) => {
    const { admin, ids: [id] } = await start(h, "Atlas");
    await nav(h, "My Agents");
    await button(card(h, "Atlas"), "SUSPEND").click();
    await see(card(h, "Atlas"), "SUSPENDED");
    await nav(h, "Security");
    await see(h.page, "SUSPENDED — HUMAN REVIEW REQUIRED");
    await h.shot("81-security-suspended");
    const claim = await h.page.getByText("Suspended automatically").count();
    await button(h.page, "REACTIVATE").click();
    await h.page.getByText("SUSPENDED — HUMAN REVIEW REQUIRED").waitFor({ state: "detached" });
    assert.equal((await h.server.call("GET", `/agents/${id}`, { key: admin })).body.agent.status, "active");
    await h.shot("82-security-reactivated");
    assert.equal(claim, 0, "a manual suspension is described as automatic");
  }),

  test("no trust score is shown or sent", async (h) => {
    const { admin, ids: [id] } = await start(h, "Atlas");
    for (const screen of ["Overview", "My Agents", "Security"]) {
      await nav(h, screen);
      assert.doesNotMatch(await h.page.locator("body").innerText(), /trust score|high risk/i, screen);
    }
    for (const path of [`/agents/${id}`, "/agents", `/verify/${id}`]) {
      assert.doesNotMatch((await h.server.call("GET", path, { key: admin })).text, /trust_score/, path);
    }
    await h.shot("83-security-no-score");
  }),

  test("activity: tasks, a cost limit and stop all", async (h) => {
    const { admin, ids: [id] } = await start(h, "Atlas");
    const task = (await h.server.call("POST", `/agents/${id}/tasks`, { key: admin, body: { name: "Send invoices" } })).body.task_id;
    await h.server.call("POST", `/agents/${id}/tasks`, { key: admin, body: { name: "File receipts", after: [task] } });
    await nav(h, "Activity");
    await see(h.page, "Send invoices");
    await see(h.page, "Waits for: Send invoices");
    await button(h.page, "CLOSE").click();
    await see(h.page, "Closed by the owner");
    await see(h.page, 'Did not start: "Send invoices" did not finish');
    await h.page.getByLabel("Daily cost limit for Atlas").fill("2");
    await h.page.getByRole("button", { name: "SET", exact: true }).click();
    await see(h.page, "limit: $2");
    await button(h.page, "STOP ALL AGENTS").click();
    await button(h.page, "YES, STOP ALL").click();
    await see(h.page, "SUSPENDED");
    await h.shot("84-activity");
    const agent = (await h.server.call("GET", `/agents/${id}`, { key: admin })).body.agent;
    assert.deepEqual([agent.status, agent.policy.daily_cost_limit], ["suspended", 2]);
    assert.ok(task);
  }),

  test("company rules are saved and shown", async (h) => {
    const { admin } = await start(h, "Atlas");
    await nav(h, "Company Rules");
    await h.page.getByLabel(/all agents together/).fill("40");
    await h.page.getByLabel(/Words no agent/).fill("fireworks, knives");
    await button(h.page, "SAVE RULES").click();
    await see(h.page, "Saved. It applies to every agent from now on.");
    await h.shot("85-company-rules");
    const { rules } = (await h.server.call("GET", "/account/rules", { key: admin })).body;
    assert.deepEqual([rules.daily_spending_limit, rules.blocked_topics], [40, ["fireworks", "knives"]]);
  }),

  test("demo mode: sample data, read-only, survives reload, exit", async (h) => {
    await h.goto("/app");
    await button(h.page, /EXPLORE LIVE DEMO/).click();
    await see(h.page, "Viewing demo data");
    await h.shot("90-demo-overview");
    await nav(h, "My Agents");
    assert.equal(await button(h.page, "KEYS").count(), 0);
    await button(card(h, "Procurement Bot"), "SUSPEND").click();
    await see(h.page, "Could not suspend the agent: The demo key is read-only");
    await h.shot("91-demo-suspend-refused");
    await button(card(h, "Procurement Bot"), "EDIT POLICY").click();
    await button(overlay(h, "Edit Policy"), "SAVE POLICY").click();
    await see(h.page, "The demo key is read-only");
    await button(overlay(h, "Edit Policy"), "CANCEL").click();
    await nav(h, "Audit Log"); await see(h.page, "6 RECORDS");
    await nav(h, "Live Feed"); await see(h.page, "Click for full details");
    await h.shot("92-demo-live");
    await nav(h, "Security"); await see(h.page, "ALL AGENTS");
    await nav(h, "Settings"); await see(h.page, "ADMIN API KEY");
    assert.equal(await h.page.getByPlaceholder("Email").count(), 0, "no key management in demo");
    await h.shot("93-demo-settings");
    await h.page.reload();
    await see(h.page, "Viewing demo data");
    await button(h.page, "EXIT DEMO").click();
    await h.page.waitForURL(SITE + "/");
    assert.equal((await h.browserState()).session, "{}");
  }),
];
