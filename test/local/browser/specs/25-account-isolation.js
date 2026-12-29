// Two accounts in one browser. Whoever signed in last must never be shown, or be
// acting on, the other account's data. All data here is made up.
const { withApp, assert } = require("../harness");

const PASSWORD = "local-test-password";
const A = "owner.a@example.test";
const B = "owner.b@example.test";
const A_TEXT = "Confidential purchase of account A";
const B_TEXT = "Purchase of account B";

const button = (h, name) => h.page.getByRole("button", { name });
const see = (h, text) => h.page.getByText(text).first().waitFor();
const nav = (h, label) => button(h, new RegExp(`${label}( \\d+)?$`)).first().click();
const storedKey = (h) => h.page.evaluate(() => sessionStorage.getItem("aivil_key"));
const shows = async (h, text) => (await h.page.locator("body").innerText()).includes(text);

async function account(h, email, agent, description) {
  const key = await h.server.signUp(email, PASSWORD);
  const id = await h.server.newAgent(key, { name: agent });
  const r = await h.server.call("POST", `/agents/${id}/audit`, {
    key, body: { action: { type: "purchase", amount: 10, domain: "vendor.com", description } },
  });
  assert.equal(r.body.verdict.status, "APPROVED", r.text);
  return { key, id };
}
const both = async (h) => ({ a: await account(h, A, "Agent of A", A_TEXT), b: await account(h, B, "Agent of B", B_TEXT) });

async function openDashboard(h, key) {
  await h.goto("/app");
  await h.page.getByPlaceholder(/^aivil_x/).fill(key);
  await button(h, /ENTER DASHBOARD/).click();
  await see(h, "Welcome back");
}
async function emailSignIn(h, email) {
  await h.goto("/signup");
  await h.page.getByPlaceholder("you@company.com").fill(email);
  await h.page.getByPlaceholder("••••••••").fill(PASSWORD);
  await button(h, /SIGN IN/).click();
  await see(h, "SIGNED IN AS");
}

module.exports = [
  withApp("signing in as another account forgets the first account's key and data", async (h) => {
    const { a } = await both(h);
    await openDashboard(h, a.key);
    await nav(h, "Audit Log");
    await see(h, A_TEXT);

    await emailSignIn(h, B);
    assert.equal(await storedKey(h), null, "account A's key is still stored after account B signed in");
    await h.page.getByRole("link", { name: /OPEN DASHBOARD/ }).click();
    await h.page.getByPlaceholder(/^aivil_x/).waitFor();
    assert.equal(await shows(h, A_TEXT), false);
    assert.equal(await shows(h, "Agent of A"), false);
  }),

  withApp("another open tab, and the Back button, drop the first account too", async (h) => {
    const { a } = await both(h);
    await openDashboard(h, a.key);
    await nav(h, "Audit Log");
    await see(h, A_TEXT);
    const first = h.page;

    // Account B signs in in a second tab. The first tab is still open on A.
    h.page = await h.context.newPage();
    h.page.setDefaultTimeout(8000);
    await emailSignIn(h, B);
    await first.getByPlaceholder(/^aivil_x/).waitFor();
    assert.equal(await first.evaluate(() => sessionStorage.getItem("aivil_key")), null);
    assert.equal((await first.locator("body").innerText()).includes(A_TEXT), false);

    // In one tab: dashboard, sign-in page, then Back.
    h.page = first;
    await openDashboard(h, a.key);
    await emailSignIn(h, B);
    await h.page.goBack();
    await h.page.getByPlaceholder(/^aivil_x/).waitFor();
    assert.equal(await shows(h, "Agent of A"), false);
  }),

  withApp("the dashboard says whose data it shows, and switching accounts leaves nothing behind", async (h) => {
    const { a, b } = await both(h);
    await openDashboard(h, a.key);
    await see(h, A);
    await nav(h, "Settings");
    await h.page.getByRole("button", { name: "SIGN OUT", exact: true }).click();
    await h.page.waitForURL(/aivildev\.com\/$/);
    await openDashboard(h, b.key);
    await see(h, B);
    await nav(h, "Audit Log");
    await see(h, B_TEXT);
    assert.equal(await shows(h, A_TEXT), false);
    const later = h.requests.slice(h.requests.map((r) => r.path).lastIndexOf("/me"));
    assert.ok(later.every((r) => !r.path.includes(a.id)), "a request for account A's agent after switching");
  }),

  withApp("another account cannot be mixed into the open dashboard", async (h) => {
    const { a } = await both(h);
    await openDashboard(h, a.key);
    for (const screen of ["Approvals", "Settings"]) {
      await nav(h, screen);
      await h.page.getByPlaceholder("Email").fill(B);
      await h.page.getByPlaceholder("Password", { exact: true }).fill(PASSWORD);
      await button(h, "SIGN IN").click();
      await see(h, "different account");
      assert.equal(await shows(h, "Default Key"), false, `${screen}: account B's data is listed`);
    }
  }),
];
