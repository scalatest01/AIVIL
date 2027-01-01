// After registering an agent: its code with the real ID and key, a pretend
// request, and "connected" once the agent itself calls.
const { withApp, assert } = require("../harness");

const PASSWORD = "local-test-password";

module.exports = [
  withApp("connect: presets, filled-in code, try it, approvals, then connected", async (h) => {
    const admin = await h.server.signUp("dev@example.test", PASSWORD);
    await h.goto("/app");
    await h.page.locator('input[type="password"]').first().fill(admin);
    await h.page.getByRole("button", { name: /ENTER DASHBOARD/ }).click();
    await h.page.getByRole("button", { name: /My Agents/ }).click();
    await h.page.getByRole("button", { name: /NEW AGENT|CREATE FIRST AGENT/ }).first().click();
    await h.page.getByPlaceholder("e.g. Prometheus").fill("Supply Agent");
    await h.page.getByPlaceholder("e.g. Procurement Specialist").fill("Buyer");
    await h.page.getByPlaceholder("e.g. Acme Corp").fill("Hotel");
    await h.page.getByRole("button", { name: /NEXT/ }).click();
    await h.page.getByRole("button", { name: /NEXT/ }).click();
    await h.page.getByRole("button", { name: "Purchasing", exact: true }).click();
    assert.equal(await h.page.getByLabel("SPENDING LIMIT (USD)").inputValue(), "500");
    await h.page.getByRole("button", { name: /NEXT/ }).click();
    await h.page.getByText("I accept full responsibility").click();
    await h.page.getByRole("button", { name: /CREATE AGENT|REGISTER|ISSUE/ }).click();

    await h.page.getByText("Connect your agent").waitFor();
    const code = h.page.locator("pre");
    await h.page.waitForFunction(() => /aivil_agt_/.test(document.querySelector("pre")?.textContent || ""));
    const text = await code.textContent();
    const id = text.match(/AGT-[A-Z0-9]+/)[0];
    const key = text.match(/aivil_agt_[A-Za-z0-9]+/)[0];
    assert.ok(!text.includes(admin), "the admin key must never be in the code");
    for (const tab of ["Python", "Claude", "Zapier / Make / n8n"]) {
      await h.page.getByRole("button", { name: tab, exact: true }).click();
      const other = await code.textContent();
      assert.ok(other.includes(id) && other.includes(key), tab);
      if (tab === "Claude") assert.match(other, /claim it just before acting[\s\S]*proceed: true/);
    }
    await h.shot("connect");

    await h.page.getByRole("button", { name: "TRY IT" }).click();
    await h.page.getByText(/^ESCALATE:/).waitFor();
    assert.equal(await h.page.getByText("Connected ✓").count(), 0, "a dashboard test is not the agent connecting");

    const real = await h.server.call("POST", `/agents/${id}/audit`, { key, body: { action: { type: "purchase", amount: 5, domain: "v.com", description: "Towels" } } });
    assert.equal(real.body.verdict.status, "APPROVED", real.text);
    await h.page.getByText("Connected ✓").waitFor({ timeout: 15000 });
    await h.shot("connect-done");

    // The same screen on a phone.
    await h.page.setViewportSize({ width: 375, height: 800 });
    await h.page.waitForTimeout(400);
    const wide = await h.page.evaluate(() => [...document.querySelectorAll(".dash-main *")]
      .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => e.tagName));
    assert.deepEqual(wide, [], "something runs off the side of the phone");
    await h.shot("connect-phone");
    await h.page.setViewportSize({ width: 1280, height: 900 });

    await h.page.getByRole("button", { name: "OPEN APPROVALS" }).click();
    await h.page.getByText(/Sign in with your email and password/).waitFor();
  }),
];

module.exports.push(withApp("warnings: a risky request cannot be approved until the warning is ticked", async (h) => {
  const admin = await h.server.signUp("dev@example.test", PASSWORD);
  const id = await h.server.newAgent(admin);
  const key = (await h.server.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "k" } })).body.api_key;
  await h.server.call("POST", `/agents/${id}/audit`, { key, body: { action: { type: "command", amount: 0, domain: "server.com", description: "DROP TABLE customers" } } });
  await h.goto("/app");
  await h.page.locator('input[type="password"]').first().fill(admin);
  await h.page.getByRole("button", { name: /ENTER DASHBOARD/ }).click();
  await h.page.getByRole("button", { name: /Approvals( \d+)?$/ }).click();
  await h.page.getByLabel("Email", { exact: true }).fill("dev@example.test");
  await h.page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await h.page.getByRole("button", { name: "SIGN IN", exact: true }).click();
  const approve = h.page.getByRole("button", { name: "APPROVE", exact: true });
  await approve.waitFor();
  await h.page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await approve.click();
  const popup = h.page.getByRole("alertdialog");
  await popup.waitFor();
  const confirm = popup.getByRole("button", { name: "APPROVE ANYWAY" });
  assert.equal(await confirm.isDisabled(), true);
  await popup.getByRole("button", { name: "CANCEL" }).click();
  assert.equal(await popup.count(), 0);
  await approve.click();
  await popup.getByText("I read the warning").click();
  await h.shot("warning");
  await h.page.setViewportSize({ width: 375, height: 700 });
  await h.shot("warning-phone");
  await confirm.click();
  await h.page.getByRole("status").waitFor();
  assert.equal(await popup.count(), 0);
}));
