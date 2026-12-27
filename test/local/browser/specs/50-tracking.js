const { withApp, assert } = require("../harness");

const analytics = (h) => h.external.filter((u) => /googletagmanager|google-analytics/.test(u));
const rendered = (h) => h.page.waitForFunction(() => document.querySelector("#root")?.innerText.length > 20);
const running = (h) => h.page.evaluate(() => typeof window.gtag === "function" || !!document.querySelector('script[src*="googletagmanager"]'));

module.exports = [
  withApp("analytics loads on public pages only", async (h) => {
    for (const where of ["/app", "/signup", "/signup#forgot", "/reset-password", "/app/", "/anything-else", "/beta", "/limitations", "/privacy", "/terms"]) {
      await h.goto(where);
      await rendered(h);
      // An unknown path shows the home page, and is still not tracked.
      assert.equal(await running(h), false, where);
    }
    assert.deepEqual(analytics(h), []);
    for (const where of ["/", "/pricing", "/docs"]) {
      await h.goto(where);
      await rendered(h);
      assert.equal(await running(h), true, where);
    }
    assert.ok(analytics(h).length > 0);
  }),

  withApp("analytics does not follow a visitor from the home page into the dashboard or sign-up", async (h) => {
    for (const go of ["goToApp", "goToSignup"]) {
      await h.goto("/");
      await rendered(h);
      assert.equal(await running(h), true);
      await Promise.all([h.page.waitForURL(/\/(app|signup)/), h.page.evaluate((name) => window[name](), go)]);
      await rendered(h);
      assert.equal(await running(h), false, go);
    }
  }),
];
