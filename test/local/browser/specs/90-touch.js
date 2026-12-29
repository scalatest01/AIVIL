// On a touch phone, buttons and menu links are big enough to tap, and the home
// page still fits.
const { withApp, assert } = require("../harness");

module.exports = [
  withApp("touch: buttons and menu links are at least 40px high", async (h) => {
    for (const where of ["/", "/docs", "/pricing", "/privacy", "/signup#register", "/app"]) {
      await h.goto(where);
      await h.page.locator("a,button").first().waitFor();
      const small = await h.page.evaluate(() => [...document.querySelectorAll("button, nav a, footer a, .info-links a")]
        .filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height < 39; })
        .map((e) => `${e.tagName} ${e.innerText.slice(0, 30)} ${Math.round(e.getBoundingClientRect().height)}`));
      assert.deepEqual(small, [], where);
      const cut = await h.page.evaluate(() => [...document.querySelectorAll("nav a, nav button")]
        .filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.innerText));
      assert.deepEqual(cut, [], `${where}: menu runs off the screen`);
      await h.shot(`touch-${where.replace(/\W+/g, "") || "home"}`);
    }
  }, { viewport: { width: 375, height: 800 }, hasTouch: true }),
];
