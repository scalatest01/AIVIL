// End-to-end check of a running AIVIL API with a throwaway account:
//   node test/local/live-check.js
// You run it yourself. It asks for the emailed links and passwords; it never
// prints or saves a password, token or key. It leaves one test account, agent and
// audit history behind (the history cannot be deleted).
const readline = require("readline");

async function run({ api, ask, askHidden, tokenFromLink, log }) {
  let passed = 0, failed = 0;
  const check = (name, ok, got) => {
    ok ? passed++ : failed++;
    log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok || got === undefined ? "" : `  (got: ${got})`}`);
    return ok;
  };
  const said = (r) => `${r.status} ${r.body?.code || r.body?.error || r.body?.verdict?.status || ""}`;
  const need = (name, ok, r) => { if (!check(name, ok, r && said(r))) throw new Error(`Stopped: "${name}" is needed by the later steps.`); };

  const setPasswordFromEmail = async (what) => {
    for (;;) {
      const link = (await ask(`\nCopy the link address from the ${what} email (do NOT click it) and paste it here:\n> `)).trim();
      const token = await tokenFromLink(link);
      if (token) return { link, token };
      log("  That link gave no sign-in token. It may be used, expired or not copied whole.");
      if (!/^y/i.test(await ask("  Try another link? (y/n) "))) throw new Error("Stopped: no usable email link.");
    }
  };
  const newPassword = async (label) => {
    for (;;) {
      const p = await askHidden(`${label} (8+ characters, typing stays hidden): `);
      if (p.length >= 8 && p.length <= 128) return p;
      log("  Too short.");
    }
  };

  log("\n1. Sign-up and email");
  const email = (await ask("Test address that reaches your inbox [test@aivildev.com]: ")).trim() || "test@aivildev.com";
  let r = await api("POST", "/auth/register", { body: { email } });
  need("sign-up accepted", r.status === 200, r);
  const first = await setPasswordFromEmail("sign-up");
  check("sign-up email arrived and its link works", true);
  let password = await newPassword("Choose a password for this test account");
  r = await api("POST", "/auth/update-password", { body: { token: first.token, password } });
  need("password set from the emailed link", r.status === 200, r);
  check("the same email link cannot be used twice", !(await tokenFromLink(first.link)));

  log("\n2. Login");
  r = await api("POST", "/auth/login", { body: { email, password } });
  need("login with the right password", r.status === 200 && r.body.token, r);
  let session = r.body.token;
  r = await api("POST", "/auth/login", { body: { email, password: `${password}-wrong` } });
  check("login with a wrong password is refused", r.status === 401, said(r));

  log("\n3. Keys and agent");
  r = await api("POST", "/account/keys", { key: session, body: { password, name: "live check" } });
  need("admin key created with login and password", r.status === 200 && r.body.api_key, r);
  const admin = r.body.api_key, adminId = r.body.key.id;
  r = await api("POST", "/agents", { key: admin, body: { name: `live-check-${Date.now()}`, role: "test", owner: "test", policy: { spending_limit: 200, requires_human_signoff_over: 50 } } });
  need("agent created (limit 200, sign-off from 50)", r.status === 200 && r.body.agent?.id, r);
  const agent = r.body.agent.id;
  r = await api("POST", `/agents/${agent}/keys`, { key: admin, body: { name: "live check agent" } });
  need("agent key created", r.status === 200 && r.body.api_key, r);
  const worker = r.body.api_key, workerId = r.body.key?.id;
  r = await api("GET", "/approvals", { key: worker });
  check("an agent key cannot see the owner's approvals", r.status === 401 || r.status === 403, said(r));
  r = await api("POST", "/agents", { key: worker, body: { name: "x", role: "x", owner: "x" } });
  check("an agent key cannot create agents", r.status === 403, said(r));

  log("\n4. Spending limit and approval");
  const action = (amount, description) => ({ type: "purchase", amount, domain: "example.com", description });
  const audit = async (amount, description) => api("POST", `/agents/${agent}/audit`, { key: worker, body: { action: action(amount, description) } });
  const verdict = (x) => x.body?.verdict?.status;
  r = await audit(10, "small test purchase");
  check("10 is approved", verdict(r) === "APPROVED", said(r));
  r = await audit(60, "test purchase to approve");
  need("60 is escalated with an approval request", verdict(r) === "ESCALATE" && r.body.verdict.approval_id, r);
  const toApprove = r.body.verdict.approval_id;
  const claim = (id, amount, description) => api("POST", `/agents/${agent}/approvals/${id}/claim`, { key: worker, body: { action: action(amount, description) } });
  r = await claim(toApprove, 60, "test purchase to approve");
  check("cannot claim before approval", r.status === 409 && r.body.code === "NOT_APPROVED", said(r));
  r = await api("POST", `/approvals/${toApprove}/approve`, { key: session, body: { password: `${password}-wrong` } });
  check("approval with a wrong password is refused", r.status === 403, said(r));
  r = await api("POST", `/approvals/${toApprove}/approve`, { key: session, body: { password } });
  check("owner approves with password", r.status === 200 && r.body.status === "approved", said(r));
  r = await claim(toApprove, 61, "test purchase to approve");
  check("a changed amount cannot use the approval", r.body?.code === "MISMATCH", said(r));
  r = await claim(toApprove, 60, "test purchase to approve");
  check("the approved action is claimed", r.status === 200 && r.body.claimed === true, said(r));
  r = await claim(toApprove, 60, "test purchase to approve");
  check("it cannot be claimed twice", r.body?.code === "ALREADY_CLAIMED", said(r));
  r = await api("POST", `/agents/${agent}/approvals/${toApprove}/result`, { key: worker, body: { outcome: "executed" } });
  check("result can be reported", r.status === 200, said(r));

  log("\n5. Rejection and limits");
  r = await audit(55, "test purchase to reject");
  need("55 is escalated", verdict(r) === "ESCALATE" && r.body.verdict.approval_id, r);
  const toReject = r.body.verdict.approval_id;
  r = await api("POST", `/approvals/${toReject}/reject`, { key: session, body: {} });
  check("owner rejects", r.status === 200 && r.body.status === "rejected", said(r));
  r = await claim(toReject, 55, "test purchase to reject");
  check("a rejected request cannot be claimed", r.body?.code === "REJECTED", said(r));
  // 70 is spent so far (10 approved, 60 claimed).
  const a = await audit(49, "fill one"), b = await audit(49, "fill two"), c = await audit(49, "one too many");
  check("49 and 49 are approved (168 of 200)", verdict(a) === "APPROVED" && verdict(b) === "APPROVED", `${verdict(a)}, ${verdict(b)}`);
  check("the next 49 is blocked by the daily limit", verdict(c) === "BLOCKED", said(c));

  log("\n6. Password reset");
  await ask("\nSupabase sends one email a minute to an address. Wait a minute, then press Enter.");
  r = await api("POST", "/auth/reset-password", { body: { email } });
  check("reset request accepted", r.status === 200, said(r));
  const second = await setPasswordFromEmail("password reset");
  const oldPassword = password;
  const next = await newPassword("Choose a NEW password");
  r = await api("POST", "/auth/update-password", { body: { token: second.token, password: next } });
  need("new password set from the reset link", r.status === 200, r);
  password = next;
  r = await api("POST", "/auth/login", { body: { email, password: oldPassword } });
  check("the old password no longer works", oldPassword === next || r.status === 401, said(r));
  r = await api("POST", "/auth/login", { body: { email, password } });
  need("the new password works", r.status === 200 && r.body.token, r);
  session = r.body.token;

  log("\n7. Clean up");
  r = await api("POST", `/agents/${agent}/retire`, { key: admin, body: {} });
  check("test agent retired", r.status === 200, said(r));
  r = await api("GET", `/agents/${agent}/keys`, { key: admin });
  r = await api("POST", `/agents/${agent}/keys/${workerId}/revoke`, { key: admin, body: {} });
  check("agent key revoked", r.status === 200, said(r));
  r = await api("POST", `/account/keys/${adminId}/revoke`, { key: session, body: { password } });
  check("admin key revoked", r.status === 200, said(r));

  log(`\n${passed} passed, ${failed} failed`);
  return { passed, failed };
}

const BASE = "https://api.aivildev.com";

const realApi = async (method, route, { key, body } = {}) => {
  const res = await fetch(BASE + route, {
    method, redirect: "error", signal: AbortSignal.timeout(20000),
    headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

// Follows Supabase's link by hand, so the token never reaches a web page.
const realTokenFromLink = async (link) => {
  let url;
  try { url = new URL(link); } catch { return null; }
  if (url.protocol !== "https:" || !url.hostname.endsWith(".supabase.co") || url.pathname !== "/auth/v1/verify") {
    console.log("  That is not a Supabase sign-in link (it should start https://<project>.supabase.co/auth/v1/verify).");
    return null;
  }
  const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20000) });
  let to;
  try { to = new URL(res.headers.get("location")); } catch { return null; }
  if (`${to.origin}${to.pathname}` !== "https://aivildev.com/reset-password") {
    console.log(`  FAIL  the link leads to ${to.origin}${to.pathname}, not https://aivildev.com/reset-password (check Supabase redirect URLs)`);
  }
  return new URLSearchParams(to.hash.slice(1)).get("access_token");
};

if (require.main === module) {
  let hide = false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  const write = rl._writeToOutput.bind(rl);
  rl._writeToOutput = (text) => (hide ? undefined : write(text));
  const ask = (q) => new Promise((done) => rl.question(q, done));
  const askHidden = (q) => new Promise((done) => {
    rl.question(q, (value) => { hide = false; process.stdout.write("\n"); done(value); });
    hide = true;
  });
  run({ api: realApi, ask, askHidden, tokenFromLink: realTokenFromLink, log: console.log })
    .then(({ failed }) => { process.exitCode = failed ? 1 : 0; })
    .catch((e) => { console.log(`\n${e.message}`); process.exitCode = 1; })
    .finally(() => rl.close());
}

module.exports = { run };
