// The dashboard on a phone: every screen fits, and nothing runs off the side.
const { withApp, assert } = require("../harness");

const PASSWORD = "local-test-password";
const PHONE = { viewport: { width: 375, height: 800 } };
const SCREENS = ["Live Feed", "Overview", "My Agents", "Approvals", "Audit Log", "Security", "Settings"];

async function fits(h, where) {
  await h.page.waitForTimeout(400);
  const found = await h.page.evaluate(() => {
    const wide = [...document.querySelectorAll(".dash *, .dash-banner *")].filter((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1);
    });
    // Text squeezed into a narrow column, a few letters to a line.
    const squashed = [...document.querySelectorAll(".dash-main *, .dash-banner *")].filter((e) => {
      const r = e.getBoundingClientRect();
      return !e.childElementCount && e.tagName !== "OPTION" && (e.innerText?.trim().length || 0) > 3 && r.width > 0 && r.height > r.width * 1.5;
    });
    wide.push(...squashed);
    return { main: document.querySelector(".dash-main").getBoundingClientRect().width,
      page: document.documentElement.scrollWidth,
      wide: wide.slice(0, 4).map((e) => `${e.tagName} "${e.innerText?.slice(0, 40)}"`) };
  });
  assert.deepEqual(found.wide, [], where);
  assert.ok(found.page <= 375, `${where}: the page is ${found.page}px wide`);
  assert.ok(found.main >= 340, `${where}: the content is only ${found.main}px wide`);
}

// Opens a dialog from My Agents, checks it, and reloads nothing: Escape is not handled.
const dialog = async (h, button, name) => {
  await h.page.getByRole("button", { name: button }).first().click();
  await fits(h, name);
  await h.shot(`phone-dialog-${name}`);
  await h.page.getByRole("button", { name: /CANCEL|CLOSE|DONE|✕|×/ }).first().click();
};

const visit = async (h, label) => {
  await h.page.getByRole("button", { name: new RegExp(`${label}( \\d+)?$`) }).first().click();
  await fits(h, label);
  await h.shot(`phone-${await h.page.locator(".dash-banner").count() ? "demo" : "real"}-${label.replace(/\W+/g, "-")}`);
};

module.exports = [
  withApp("phone: every dashboard screen fits, with real data", async (h) => {
    const key = await h.server.signUp("dev@example.test", PASSWORD);
    const id = await h.server.newAgent(key, { name: "Procurement agent with a rather long name", policy: { spending_limit: 100, requires_human_signoff_over: 50 } });
    for (const amount of [10, 60, 500]) {
      await h.server.call("POST", `/agents/${id}/audit`, { key, body: { action: { type: "purchase", amount, domain: "a-very-long-vendor-domain-name.example.com", description: "Buy software licences for the whole team for another year" } } });
    }
    await h.goto("/app");
    await h.page.locator('input[type="password"]').first().fill(key);
    await h.page.getByRole("button", { name: /ENTER DASHBOARD/ }).click();
    await h.page.locator(".dash-main").waitFor();
    for (const screen of SCREENS) await visit(h, screen);
    await visit(h, "My Agents");
    await dialog(h, /NEW AGENT/, "new-agent");
    await dialog(h, /^KEYS$/, "keys");
    await dialog(h, /EDIT POLICY/, "policy");
  }, PHONE),

  withApp("phone: the demo dashboard fits", async (h) => {
    await h.goto("/app");
    await h.page.getByRole("button", { name: /EXPLORE LIVE DEMO/ }).click();
    await h.page.locator(".dash-main").waitFor();
    for (const screen of SCREENS) await visit(h, screen);
  }, PHONE),
];
