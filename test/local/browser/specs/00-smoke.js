const fs = require("fs");
const path = require("path");
const { withApp, assert, ROOT } = require("../harness");

module.exports = [
  ["the built site holds no secret keys, private keys or server settings", async () => {
    const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => f.isDirectory() ? files(path.join(dir, f.name)) : [path.join(dir, f.name)]);
    const patterns = {
      "private key": /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
      "token": /eyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{10,}/,
      "Supabase key or address": /sb_secret_|service_role|[a-z]{20}\.supabase\.co/,
      "payment, webhook or email key": /\b(sk_live_|sk_test_|whsec_|re_)[A-Za-z0-9]{16,}/,
      "full AIVIL key": /aivil_(agent_)?[a-f0-9]{32,}/,
      "server setting": /SUPABASE_SERVICE_KEY|AIVIL_SIGNING_SECRET|STRIPE_SECRET_KEY|RESEND_API_KEY/,
    };
    const found = [];
    for (const file of files(path.join(ROOT, "build"))) {
      const content = fs.readFileSync(file, "utf8");
      for (const [kind, pattern] of Object.entries(patterns)) if (pattern.test(content)) found.push(kind + " in " + path.basename(file));
    }
    assert.deepEqual(found, []);
  }],

  withApp("every page renders, and nothing leaves this machine", async (h) => {
    for (const where of ["/", "/signup", "/app", "/docs", "/pricing", "/reset-password", "/agent/AGT-NOPE", "/beta", "/limitations", "/privacy", "/terms"]) {
      await h.goto(where);
      await h.page.waitForFunction(() => document.querySelector("#root")?.innerText.length > 20);
      await h.shot(`page${where.replace(/\W+/g, "-")}`);
    }
    assert.ok(h.external.every((u) => /google|gstatic/.test(u)), h.external.join(" "));
  }),

  withApp("legal pages name the operator and a contact", async (h) => {
    for (const where of ["/privacy", "/terms"]) {
      await h.goto(where);
      await h.page.getByRole("heading", { level: 1 }).waitFor();
      const text = await h.page.locator("main").innerText();
      assert.match(text, /Utkarsh Tripathi, Berlin/, where);
      assert.match(text, /support@aivildev\.com/, where);
      assert.doesNotMatch(text, /Draft/, where);
    }
  }),

  withApp("the server refuses a page from another origin", async (h) => {
    const preflight = (origin) => h.server.call("OPTIONS", "/agents", { headers: { Origin: origin, "Access-Control-Request-Method": "GET" } });
    assert.equal((await preflight("https://aivildev.com")).status, 204);
    assert.equal((await preflight("https://elsewhere.example")).status, 403);
  }),
];
