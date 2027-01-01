// The daily summary: one email per active account, honest amounts, no agent markup.
const path = require("path");
const { execFile } = require("child_process");
const { boot, assert, ROOT } = require("../helpers");

module.exports = [
  ["daily summary: counts only approved amounts and escapes what agents sent", async () => {
    const s = await boot();
    try {
      const admin = await s.signUp();
      await s.signUp("quiet@example.test");
      const id = await s.newAgent(admin, { policy: { spending_limit: 100, requires_human_signoff_over: 50 } });
      const ask = (amount, domain) => s.call("POST", `/agents/${id}/audit`, { key: admin, body: { action: { type: "purchase", amount, domain, description: "Buy" } } });
      await ask(10, "v.com");
      await ask(60, "v.com");
      assert.equal((await ask(500, '<a href="x">win</a>')).body.verdict.status, "BLOCKED");
      // The summary covers yesterday.
      await s.supabase.db.exec(`alter table audit_log disable trigger all; update audit_log set created_at = created_at - interval '1 day'; alter table audit_log enable trigger all`);

      const out = await new Promise((resolve, reject) => execFile(process.execPath,
        ["--require", path.join(__dirname, "..", "summary-preload.js"), path.join(ROOT, "daily-summary.js")],
        { cwd: path.join(__dirname, ".."), env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_PATH: path.join(__dirname, "..", "node_modules"),
          SUPABASE_URL: s.supabase.url, SUPABASE_SERVICE_KEY: "local-service-key", RESEND_API_KEY: "re_local_test" }, timeout: 30000 },
        (error, stdout, stderr) => (error ? reject(new Error(stderr || error.message)) : resolve(stdout))));

      const emails = out.split("\n").filter((l) => l.startsWith("EMAIL ")).map((l) => JSON.parse(l.slice(6)));
      assert.equal(emails.length, 1, out);
      assert.ok(emails[0].html.includes("$10.00"), "only the approved $10 counts");
      assert.ok(!emails[0].html.includes('<a href="x">'), "agent text must not become markup");
    } finally { await s.stop(); }
  }],
];
