// End-to-end test of server-final.js on this PC. No Supabase account, keys or
// emails involved. Run from this folder:  npm install  then  npm test

const path = require("path");
const assert = require("assert/strict");
const { spawn } = require("child_process");
const fake = require("./fake-supabase");

const ROOT = path.join(__dirname, "..", "..");
const PORT = 3999;
const API = `http://127.0.0.1:${PORT}`;
const SERVICE_KEY = "local-service-key";

async function call(method, route, { key, body } = {}) {
  const res = await fetch(API + route, {
    method,
    headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }) },
    body: body && JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

let failed = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${e.message.split("\n").join("\n      ")}`);
  }
}

async function main() {
  const supabase = await fake.start(SERVICE_KEY);
  let log = "";
  const server = spawn(process.execPath, [path.join(ROOT, "server-final.js")], {
    cwd: __dirname, // no .env here, so real credentials are never loaded
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      NODE_PATH: path.join(__dirname, "node_modules"),
      PORT: String(PORT),
      AIVIL_BIND_HOST: "127.0.0.1",
      SUPABASE_URL: supabase.url,
      SUPABASE_SERVICE_KEY: SERVICE_KEY,
      AIVIL_SIGNING_SECRET: "local-signing-secret",
    },
  });
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));

  try {
    for (let i = 0; !log.includes("running on port"); i++) {
      if (i > 100 || server.exitCode !== null) throw new Error(`Server did not start:\n${log}`);
      await new Promise((r) => setTimeout(r, 200));
    }

    const account = { email: "dev@example.test", password: "local-test-password", name: "Local Dev" };
    let key, agentId;

    const audit = async (action) => {
      const r = await call("POST", `/agents/${agentId}/audit`, { key, body: { action } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body.verdict;
    };

    await step("database reachable", async () => {
      assert.equal((await call("GET", "/test")).body.db, "connected");
    });
    await step("sign up gives no API key", async () => {
      const r = await call("POST", "/auth/register", { body: { email: account.email, name: account.name } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.api_key, undefined);
      assert.equal(supabase.mail.length, 1, "no password email sent");
    });
    await step("set a password from the emailed link", async () => {
      const token = supabase.accessToken(supabase.mail[0].userId, "recovery");
      const r = await call("POST", "/auth/update-password", { body: { token, password: account.password } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    });
    await step("log in", async () => {
      const r = await call("POST", "/auth/login", { body: account });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.developer.email, account.email);
      const made = await call("POST", "/account/keys", { key: r.body.token, body: { password: account.password } });
      assert.equal(made.status, 200, JSON.stringify(made.body));
      key = made.body.api_key;
      assert.ok(key, "no API key returned");
    });
    await step("register an agent", async () => {
      const r = await call("POST", "/agents", { key, body: { name: "Buyer", role: "Procurement", owner: "Test Co" } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      agentId = r.body.agent.id;
    });
    await step("$30 is approved", async () => {
      const v = await audit({ type: "purchase", amount: 30, domain: "vendor.com", description: "api credits" });
      assert.equal(v.status, "APPROVED", v.reason);
      assert.ok(v.audit_id, "verdict was not saved to the audit log");
    });
    await step("$60 needs a human", async () => {
      const v = await audit({ type: "purchase", amount: 60, domain: "vendor.com", description: "licence" });
      assert.equal(v.status, "ESCALATE", v.reason);
    });
    await step("$150 is blocked", async () => {
      const v = await audit({ type: "purchase", amount: 150, domain: "vendor.com", description: "hardware" });
      assert.equal(v.status, "BLOCKED", v.reason);
    });
    await step("restricted domain is blocked", async () => {
      const v = await audit({ type: "purchase", amount: 5, domain: "site.gambling", description: "credits" });
      assert.equal(v.status, "BLOCKED", v.reason);
    });
    await step("daily limit adds up across purchases", async () => {
      // $30 is already spent: 30 + 45 passes, another 45 would exceed $100.
      const first = await audit({ type: "purchase", amount: 45, domain: "vendor.com", description: "parts" });
      assert.equal(first.status, "APPROVED", first.reason);
      const second = await audit({ type: "purchase", amount: 45, domain: "vendor.com", description: "parts" });
      assert.equal(second.status, "BLOCKED", second.reason);
    });
    await step("audit log lists every verdict", async () => {
      const r = await call("GET", `/agents/${agentId}/audit`, { key });
      assert.equal(r.body.logs?.length, 6, JSON.stringify(r.body).slice(0, 200));
    });
    await step("policy can be changed", async () => {
      const r = await call("PATCH", `/agents/${agentId}/policy`, { key, body: { policy: { spending_limit: 500 } } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
    });
    await step("suspended agent is blocked, then reactivated", async () => {
      assert.equal((await call("POST", `/agents/${agentId}/suspend`, { key, body: {} })).status, 200);
      assert.equal((await audit({ type: "search", description: "look up vendors" })).status, "BLOCKED");
      assert.equal((await call("POST", `/agents/${agentId}/reactivate`, { key, body: {} })).status, 200);
      assert.equal((await audit({ type: "search", description: "look up vendors" })).status, "APPROVED");
    });
    await step("public verification", async () => {
      const r = await call("GET", `/verify/${agentId}`);
      assert.equal(r.body.verified, true, JSON.stringify(r.body));
    });
    await step("stats and account", async () => {
      assert.equal((await call("GET", "/stats", { key })).body.stats?.total_agents, 1);
      assert.equal((await call("GET", "/me", { key })).body.developer?.email, account.email);
    });
    await step("wrong API key is refused", async () => {
      assert.equal((await call("GET", "/agents", { key: "aivil_wrong" })).status, 401);
    });
    await step("changing the Authorization header does not dodge the login limit", async () => {
      let status;
      for (let i = 0; i < 12 && status !== 429; i++) {
        ({ status } = await call("POST", "/auth/login", { key: `made-up-${i}`, body: { ...account, password: "wrong" } }));
      }
      assert.equal(status, 429);
    });
    await step("no database errors", async () => {
      assert.deepEqual(supabase.errors, []);
      assert.doesNotMatch(log, /insert failed|update failed/i);
    });
  } finally {
    server.kill();
    supabase.close();
  }

  console.log(failed ? `\n${failed} step(s) failed.` : "\nAll steps passed.");
  process.exitCode = failed ? 1 : 0;
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
