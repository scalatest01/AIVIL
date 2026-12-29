// What a visitor gets from the hosting: not-found page, icon, preview image.
const { withApp, assert } = require("../harness");

module.exports = [
  withApp("hosting: unknown addresses are not found, the app's own are", async (h) => {
    for (const where of ["/", "/app", "/signup", "/docs/", "/pricing", "/privacy", "/terms", "/beta", "/limitations", "/reset-password", "/agent/AGT-NOPE"]) {
      assert.equal((await h.goto(where)).status(), 200, where);
    }
    assert.equal((await h.goto("/nope-page")).status(), 404);
    await h.page.getByRole("heading", { name: "Page not found" }).waitFor();
  }),

  withApp("hosting: the icon and the preview image exist", async (h) => {
    await h.goto("/");
    for (const where of ["/favicon.svg", "/og.png"]) {
      assert.equal(await h.page.evaluate((u) => fetch(u).then((r) => r.status), where), 200, where);
    }
  }),
];
