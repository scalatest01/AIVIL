// How the pages behave when the backend misbehaves, and over time.
const { withApp, assert, SITE, API } = require("../harness");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const text = (h) => h.page.locator("#root").innerText();
const see = (h, what, timeout = 8000) => h.page.getByText(what).first().waitFor({ timeout });
const click = (h, name) => h.page.getByRole("button", { name }).first().click();
const nav = (h, label) => h.page.locator("button", { hasText: label }).first().click();
const CORS = { "access-control-allow-origin": SITE, "access-control-allow-credentials": "true" };
const HTML = (route) => route.fulfill({ status: 502, contentType: "text/html", headers: CORS, body: "<html><h1>502 Bad Gateway nginx/1.2</h1></html>" });
const offline = (route) => route.abort("failed");
// Count what the page sends, whether or not it is answered.
const sent = (h, method, re) => {
  const seen = [];
  h.page.on("request", (r) => { const u = new URL(r.url()); if (u.origin === API && r.method() === method && re.test(u.pathname)) seen.push(r); });
  return seen;
};
const slow = (h, method, re, ms = 1500) => h.override(method, re, async (route) => {
  const u = new URL(route.request().url());
  const response = await route.fetch({ url: h.server.url + u.pathname + u.search });
  await wait(ms);
  await route.fulfill({ response }).catch(() => {});
});

// A signed-up developer with agents, already signed in to the dashboard.
async function dashboard(h, names = ["Buyer"]) {
  const key = await h.server.signUp();
  const ids = [];
  for (const name of names) ids.push(await h.server.newAgent(key, { name }));
  await h.goto("/app");
  await h.page.getByPlaceholder(/^aivil_x/).fill(key);
  await click(h, /ENTER DASHBOARD/);
  await see(h, "Welcome back");
  await h.page.waitForFunction(() => !document.body.innerText.includes("Loading your data"));
  h.page.on("dialog", (d) => d.accept());
  return { key, ids };
}
const noInternals = async (h) => assert.doesNotMatch(await text(h), /INTERNAL-DB-DETAIL|10\.0\.0\.5|nginx|Unexpected token|at .+\.js:\d+/);

module.exports = [
  // ── sign-up, sign-in, password ────────────────────────────────────────────
  withApp("portal: network, HTML, 500 and 429 errors are shown and the button recovers", async (h) => {
    await h.goto("/signup");
    await h.page.getByPlaceholder("you@company.com").fill("a@example.test");
    await h.page.locator("input[type=password]").fill("whatever-pass");
    for (const [label, set, expected] of [
      ["offline", () => h.override("POST", /auth\/login/, offline), /Cannot connect/],
      ["html", () => h.override("POST", /auth\/login/, HTML), /Cannot connect/],
      ["500", () => h.respond("POST", /auth\/login/, 500, { error: "Internal server error" }), /Internal server error/],
      ["429", () => h.respond("POST", /auth\/login/, 429, { error: "Too many auth attempts. Try again later." }), /Too many auth attempts/],
    ]) {
      const undo = set();
      await click(h, /SIGN IN/);
      await see(h, expected);
      await h.shot(`portal-${label}`);
      assert.ok(await h.page.getByRole("button", { name: /SIGN IN/ }).isEnabled());
      await noInternals(h);
      undo();
    }
  }),

  withApp("portal: a slow sign-up shows progress and Enter cannot submit it twice", async (h) => {
    await h.goto("/signup");
    await h.page.getByText("Create one").click();
    await h.page.getByPlaceholder("Your name").fill("Test");
    await h.page.getByPlaceholder("you@company.com").fill("slow@example.test");
    const posts = sent(h, "POST", /auth\/register/);
    slow(h, "POST", /auth\/register/);
    await h.page.getByPlaceholder("you@company.com").press("Enter");
    await h.page.getByRole("button", { name: /CREATING ACCOUNT/ }).waitFor();
    assert.ok(await h.page.getByRole("button", { name: /CREATING/ }).isDisabled());
    await h.shot("portal-slow-signup");
    await h.page.getByPlaceholder("you@company.com").press("Enter");
    await see(h, "Check your email", 10000);
    assert.equal(posts.length, 1, `register was sent ${posts.length} times`);
  }),

  withApp("reset password: bad link, HTML error, expired token, and no double submit", async (h) => {
    await h.goto("/reset-password");
    await see(h, "Invalid Reset Link");
    await h.server.signUp();
    const link = await h.emailedLink("dev@example.test");
    await h.goto("/");
    await h.goto(link);
    const [first, second] = [h.page.getByPlaceholder("Min 8 characters"), h.page.getByPlaceholder("Repeat password")];
    await first.fill("new-password-123"); await second.fill("new-password-123");
    let undo = h.override("POST", /update-password/, HTML);
    await click(h, /UPDATE PASSWORD/);
    await see(h, /Cannot connect/);
    await h.shot("reset-html-error");
    undo();
    undo = h.respond("POST", /update-password/, 401, { error: "This reset link is invalid or has expired" });
    await click(h, /UPDATE PASSWORD/);
    await see(h, /invalid or has expired/);
    await h.shot("reset-expired");
    undo();
    const posts = sent(h, "POST", /update-password/);
    slow(h, "POST", /update-password/);
    await second.press("Enter");
    await h.page.getByRole("button", { name: /UPDATING/ }).waitFor();
    await second.press("Enter");
    await see(h, "Password updated", 10000);
    await h.shot("reset-done");
    assert.equal(posts.length, 1, `update-password was sent ${posts.length} times`);
  }),

  // ── dashboard sign-in and loading ─────────────────────────────────────────
  withApp("dashboard sign-in: failures are explained, nothing is stored, Enter sends once", async (h) => {
    const key = await h.server.signUp();
    await h.goto("/app");
    const input = h.page.getByPlaceholder(/^aivil_x/);
    await input.fill(key);
    for (const [label, set, expected] of [
      ["offline", () => h.override("GET", /^\/agents$/, offline), /Cannot connect/],
      ["html", () => h.override("GET", /^\/agents$/, HTML), /Cannot connect/],
      ["429", () => h.respond("GET", /^\/agents$/, 429, { error: "Too many requests. Please slow down." }), /Too many requests/],
      ["500", () => { h.server.supabase.fail.add("GET api_keys"); return () => h.server.supabase.fail.clear(); }, /Internal server error/],
    ]) {
      const undo = set();
      await click(h, /ENTER DASHBOARD/);
      await see(h, expected);
      await h.shot(`applogin-${label}`);
      await noInternals(h);
      assert.equal(await h.page.evaluate(() => sessionStorage.getItem("aivil_key")), null);
      undo();
    }
    const gets = sent(h, "GET", /^\/agents$/);
    slow(h, "GET", /^\/agents$/, 1000);
    await input.press("Enter"); await input.press("Enter");
    await see(h, "Welcome back", 10000);
    await wait(2500);
    // One to check the key and one to load the data.
    assert.equal(gets.length, 2, `GET /agents was sent ${gets.length} times`);
  }),

  withApp("dashboard reload while /agents fails does not claim there are no agents", async (h) => {
    await dashboard(h);
    h.respond("GET", /^\/agents$/, 503, { error: "API keys cannot be checked right now" });
    await h.page.reload();
    await see(h, "API keys cannot be checked");
    await h.shot("reload-503-overview");
    assert.doesNotMatch(await text(h), /No agents yet/, "false empty state on Overview");
    await nav(h, "My Agents");
    await h.shot("reload-503-agents");
    assert.doesNotMatch(await text(h), /No agents yet|0 REGISTERED/);
  }),

  withApp("dashboard: a failing audit log or account lookup is reported, not shown as empty", async (h) => {
    await dashboard(h);
    h.server.supabase.fail.add("GET audit_log");
    h.respond("GET", /^\/me$/, 500, { error: "Internal server error" });
    await h.page.reload();
    await see(h, "Welcome back");
    await wait(1000);
    await h.shot("audit-500-overview");
    assert.match(await text(h), /Internal server error|Could not load/, "no error shown");
  }),

  withApp("demo and back button: sign out, then Back does not show account data", async (h) => {
    await dashboard(h);
    await nav(h, "Settings");
    await h.page.getByRole("button", { name: "SIGN OUT", exact: true }).click();
    await h.page.waitForURL(SITE + "/");
    await h.page.goBack();
    await see(h, "Enter your API Key");
    await h.shot("back-after-signout");
    const state = await h.browserState();
    assert.doesNotMatch(state.session + state.local, /aivil_live|aivil_[A-Za-z0-9]{16}/);
  }),

  // ── things changing while the page is open ────────────────────────────────
  withApp("a key revoked while the page is open returns to sign-in (agents and policy editor)", async (h) => {
    await dashboard(h);
    await nav(h, "My Agents");
    await click(h, /POLICY/);
    await see(h, "Edit Policy");
    await h.rows("update api_keys set is_active = false");
    await click(h, "SAVE POLICY");
    await wait(1500);
    await h.shot("revoked-policy-save");
    assert.match(await text(h), /no longer valid/, "policy editor did not sign out on 401");
  }),

  withApp("a key revoked while the live feed polls returns to sign-in", async (h) => {
    await dashboard(h);
    await nav(h, "Live Feed");
    await see(h, "No audit decisions yet");
    await h.rows("update api_keys set is_active = false");
    await see(h, /no longer valid/, 15000);
    await h.shot("revoked-live");
  }),

  withApp("an expired session in admin-key management asks to sign in again", async (h) => {
    await dashboard(h);
    await nav(h, "Settings");
    await h.page.locator("input[type=email]").fill("dev@example.test");
    await h.page.locator("input[type=password]").fill("local-test-password");
    await h.page.getByRole("button", { name: "SIGN IN", exact: true }).click();
    await see(h, "SIGN OUT OF KEY MANAGEMENT");
    const [{ id }] = await h.rows("select id from developers");
    h.server.supabase.expired.add(id);
    await h.page.locator("input[type=password]").fill("local-test-password");
    await click(h, "CREATE KEY");
    await see(h, /session is missing or has expired/);
    await h.shot("session-expired");
    assert.ok(await h.page.getByRole("button", { name: "SIGN IN", exact: true }).isVisible());
  }),

  withApp("settings: reset email failure is shown and a double click sends one email", async (h) => {
    await dashboard(h);
    await nav(h, "Settings");
    const undo = h.override("POST", /reset-password/, offline);
    await click(h, /EMAIL ME A RESET/);
    await see(h, /Could not reach/);
    await h.shot("settings-reset-offline");
    undo();
    const posts = sent(h, "POST", /reset-password/);
    slow(h, "POST", /reset-password/);
    await h.page.getByRole("button", { name: /EMAIL ME A RESET/ }).dblclick();
    await see(h, /reset link has been sent/, 10000);
    assert.equal(posts.length, 1, `reset email requested ${posts.length} times`);
  }),

  // ── dashboard actions ─────────────────────────────────────────────────────
  withApp("create agent: errors show, double click creates one, body matches the server", async (h) => {
    await dashboard(h, []);
    await nav(h, "My Agents");
    await click(h, /NEW AGENT|CREATE|REGISTER/);
    await h.page.getByPlaceholder("e.g. Prometheus").fill("Zed");
    await h.page.getByPlaceholder("e.g. Procurement Specialist").fill("r");
    await h.page.getByPlaceholder("e.g. Acme Corp").fill("o");
    for (let i = 0; i < 3; i++) await h.page.locator("button", { hasText: /NEXT|CONTINUE|REVIEW|→/ }).last().click();
    await h.page.getByText("I accept full responsibility").click();
    const issue = h.page.getByRole("button", { name: /ISSUE BIRTH|CREATING/ });
    let undo = h.override("POST", /^\/agents$/, HTML);
    await issue.click();
    await see(h, /Check your connection/);
    await h.shot("create-html-error");
    undo();
    const posts = sent(h, "POST", /^\/agents$/);
    slow(h, "POST", /^\/agents$/);
    await issue.dblclick();
    await see(h, "Connect your agent", 10000);
    assert.equal(posts.length, 1);
    assert.equal((await h.rows("select count(*)::int n from agents"))[0].n, 1);
    assert.ok((await posts[0].allHeaders()).authorization.startsWith("Bearer aivil_"));
  }),

  withApp("suspend and retire: failures are reported; retire and reactivate send once", async (h) => {
    await dashboard(h);
    await nav(h, "My Agents");
    let undo = h.override("POST", /suspend$/, offline);
    await click(h, /SUSPEND/);
    await see(h, /Could not suspend/);
    await h.shot("suspend-offline");
    undo();
    await click(h, /SUSPEND/);
    await see(h, "HUMAN REVIEW REQUIRED");
    await nav(h, "Security");
    const reacts = sent(h, "POST", /reactivate$/);
    undo = slow(h, "POST", /reactivate$/);
    await h.page.locator("button", { hasText: /REACTIVATE/ }).first().dblclick();
    await wait(2500);
    undo();
    await nav(h, "My Agents");
    await h.page.getByRole("button", { name: /RETIRE/ }).first().click();
    const retires = sent(h, "POST", /retire$/);
    slow(h, "POST", /retire$/);
    await h.page.getByRole("button", { name: /YES, RETIRE/ }).dblclick();
    await wait(500);
    await h.shot("retire-in-progress");
    await wait(2000);
    assert.deepEqual({ reactivate: reacts.length, retire: retires.length }, { reactivate: 1, retire: 1 });
  }),

  withApp("agent keys: loading and failed list do not look empty; double click makes one key", async (h) => {
    await dashboard(h);
    await nav(h, "My Agents");
    let undo = h.override("GET", /keys$/, HTML);
    await click(h, /KEYS/);
    await see(h, /Cannot connect/);
    await h.shot("agentkeys-html");
    assert.doesNotMatch(await text(h), /No agent keys yet|Loading…/);
    await click(h, "CLOSE");
    undo();
    undo = slow(h, "GET", /keys$/);
    await click(h, /KEYS/);
    await see(h, "Loading…");
    await see(h, "No agent keys yet", 10000);
    undo();
    const posts = sent(h, "POST", /keys$/);
    slow(h, "POST", /keys$/);
    await h.page.getByRole("button", { name: "CREATE KEY" }).dblclick();
    await see(h, "SHOWN ONCE", 10000);
    assert.equal(posts.length, 1);
  }),

  withApp("policy editor: server refusal is shown, request matches the server", async (h) => {
    await dashboard(h);
    await nav(h, "My Agents");
    await click(h, /POLICY/);
    const undo = h.respond("PATCH", /policy$/, 429, { error: "Policy can only be changed once every 24 hours." });
    await click(h, "SAVE POLICY");
    await see(h, /once every 24 hours/);
    await h.shot("policy-429");
    undo();
    await click(h, "SAVE POLICY");
    await see(h, "✓ SAVED");
    assert.ok(h.requests.some((r) => r.method === "PATCH" && r.status === 200));
  }),

  // ── live feed ─────────────────────────────────────────────────────────────
  withApp("live feed with no agents does not load for ever", async (h) => {
    await dashboard(h, []);
    await nav(h, "Live Feed");
    await wait(2500);
    await h.shot("live-no-agents");
    assert.doesNotMatch(await text(h), /Loading…/);
  }),

  withApp("live feed: a failed first load is not shown as 'no decisions'", async (h) => {
    await dashboard(h);
    h.override("GET", /audit$/, offline);
    await nav(h, "Live Feed");
    await see(h, "Could not reach AIVIL");
    await h.shot("live-offline");
    assert.doesNotMatch(await text(h), /No audit decisions yet/);
  }),

  withApp("live feed: a late answer for the previous agent does not replace the selected one", async (h) => {
    const { key, ids } = await dashboard(h, ["Alpha", "Beta"]);
    for (const [i, id] of ids.entries()) {
      const r = await h.server.call("POST", `/agents/${id}/audit`, { key, body: { action: { type: `action-of-${i ? "beta" : "alpha"}`, description: "x", amount: 0 } } });
      assert.equal(r.status, 200, r.text);
    }
    const listed = (await h.server.call("GET", "/agents", { key })).body.agents;
    const [first, other] = listed.map((a) => a.id);
    slow(h, "GET", new RegExp(`${first}/audit$`), 2000);
    await nav(h, "Live Feed");
    await h.page.locator("select").selectOption(other);
    await wait(3500);
    await h.shot("live-stale");
    const name = other === ids[0] ? "alpha" : "beta";
    const wrong = name === "alpha" ? "beta" : "alpha";
    assert.match(await text(h), new RegExp(`action-of-${name}`));
    assert.doesNotMatch(await text(h), new RegExp(`action-of-${wrong}`), "shows the other agent's decisions");
  }),

  // ── public profile ────────────────────────────────────────────────────────
  withApp("profile: real and missing agents", async (h) => {
    const key = await h.server.signUp();
    const id = await h.server.newAgent(key);
    await h.goto(`/agent/${id}`);
    await see(h, "LISTED IN AIVIL REGISTRY");
    await h.shot("profile-real");
    await h.goto("/agent/AGT-MISSING1");
    await see(h, "Agent not found in AIVIL registry");
    await h.shot("profile-missing");
  }),

  withApp("profile: a server error is not reported as 'agent not found'", async (h) => {
    const key = await h.server.signUp();
    const id = await h.server.newAgent(key);
    h.server.supabase.fail.add("GET agents");
    await h.goto(`/agent/${id}`);
    await h.page.waitForFunction(() => !document.body.innerText.includes("Querying"));
    await wait(300);
    await h.shot("profile-500");
    await noInternals(h);
    assert.doesNotMatch(await text(h), /Agent Not Found|not found in AIVIL/i);
  }),

  withApp("profile: offline is not headed 'Agent Not Found'", async (h) => {
    h.override("GET", /verify/, offline);
    await h.goto("/agent/AGT-ABC123");
    await see(h, "Cannot connect to AIVIL registry");
    await h.shot("profile-offline");
    assert.doesNotMatch(await text(h), /Agent Not Found/);
  }),

  withApp("a trust score of 0 is shown as 0, not 70, on the profile and Security screen", async (h) => {
    const { ids } = await dashboard(h);
    await h.rows("update agents set trust_score = 0");
    await h.page.reload();
    await see(h, "Welcome back");
    await h.page.waitForFunction(() => !document.body.innerText.includes("Loading your data"));
    await nav(h, "Security");
    await h.shot("score0-security");
    const security = await text(h);
    await h.goto(`/agent/${ids[0]}`);
    await see(h, "LISTED IN AIVIL REGISTRY");
    await h.shot("score0-profile");
    assert.match(security, /HIGH RISK\s+1/i, "score 0 not counted as high risk");
    assert.doesNotMatch(await text(h), /\b70\b\s*TRUST/);
  }),

  // ── pricing and docs ──────────────────────────────────────────────────────
  withApp("pricing: there is no sign-up form that goes nowhere", async (h) => {
    await h.goto("/pricing");
    await see(h, "Not open yet");
    assert.equal(await h.page.locator("input").count(), 0, "a form with no server behind it");
    await h.shot("pricing-paid-plans");
  }),

  withApp("pricing and docs: internal links and anchors lead somewhere", async (h) => {
    for (const where of ["/pricing", "/docs"]) {
      await h.goto(where);
      await h.page.waitForSelector("a[href]");
      const bad = await h.page.evaluate(() => {
        const known = ["/", "/app", "/signup", "/signup#register", "/docs", "/pricing", "/beta", "/limitations", "/privacy", "/terms"];
        return [...document.querySelectorAll("a[href]")].map((a) => a.getAttribute("href")).filter((href) =>
          href.startsWith("#") ? !document.getElementById(href.slice(1)) : href.startsWith("/") && !known.includes(href));
      });
      assert.deepEqual(bad, [], where);
    }
    await h.shot("docs");
    await h.goto("/pricing");
    await h.page.getByRole("link", { name: "Docs", exact: true }).first().click();
    await h.page.waitForURL(SITE + "/docs");
    await h.page.goBack();
    await see(h, "Not open yet");
  }),
];
