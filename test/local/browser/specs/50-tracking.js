const { withApp, assert } = require("../harness");

module.exports = [
  withApp("no page loads analytics", async (h) => {
    for (const where of ["/", "/pricing", "/docs", "/app", "/signup", "/reset-password", "/agent/AGT-NOPE", "/beta", "/privacy", "/terms"]) {
      await h.goto(where);
      await h.page.waitForFunction(() => document.querySelector("#root")?.innerText.length > 20);
      const running = await h.page.evaluate(() => typeof window.gtag === "function" || !!document.querySelector('script[src*="googletagmanager"]'));
      assert.equal(running, false, where);
    }
    assert.deepEqual(h.external.filter((u) => /googletagmanager|google-analytics/.test(u)), []);
  }),
];
