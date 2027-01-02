// The gate: the protected server is called only after AIVIL approves.
const fs = require("fs");
const os = require("os");
const path = require("path");
const readline = require("readline");
const { spawn } = require("child_process");
const { boot, assert, ROOT } = require("../helpers");

const PASSWORD = "local-test-password";
const GATE = path.join(ROOT, "gate");
const POLICY = { allowed_actions: ["list_sent"], restricted_domains: ["banned.com"] };
const MAIL = { to: "anna@shop.com", subject: "Order", body: "Please send 2 boxes." };

const scenario = (fn, policy = POLICY) => async () => {
  const s = await boot();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-gate-"));
  let child;
  try {
    const admin = await s.signUp("dev@example.test", PASSWORD);
    const id = await s.newAgent(admin, { policy });
    const key = (await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "gate" } })).body.api_key;
    const [{ id: developer }] = (await s.supabase.db.query("select id from developers where email = 'dev@example.test'")).rows;
    const owner = s.supabase.accessToken(developer);
    const config = path.join(dir, "gate.json");
    fs.writeFileSync(config, JSON.stringify({
      upstream: { command: process.execPath, args: [path.join(GATE, "demo-mailbox.js")] },
      tools: { send_email: { domainFrom: ["to", "cc"] } },
    }));

    const start = (url) => {
      child = spawn(process.execPath, [path.join(GATE, "gate.js"), config], {
        env: { ...process.env, AIVIL_API_KEY: key, AIVIL_AGENT_ID: id, AIVIL_URL: url }, stdio: ["pipe", "pipe", "pipe"],
      });
      const waiting = new Map();
      readline.createInterface({ input: child.stdout }).on("line", (line) => { const m = JSON.parse(line); waiting.get(m.id)?.(m); });
      let n = 0;
      const rpc = (method, params) => new Promise((resolve, reject) => {
        const rid = ++n;
        const timer = setTimeout(() => reject(new Error(`no answer to ${method}`)), 15000);
        waiting.set(rid, (m) => { clearTimeout(timer); resolve(m); });
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: rid, method, params }) + "\n");
      });
      const call = async (name, args = {}) => {
        const m = await rpc("tools/call", { name, arguments: args });
        return { text: m.result.content[0].text, failed: m.result.isError === true };
      };
      return { rpc, call };
    };
    const restart = async (url) => { child.kill(); return start(url); };

    const gate = start(s.url);
    const outbox = path.join(dir, "outbox.jsonl");
    const sent = () => fs.existsSync(outbox) ? fs.readFileSync(outbox, "utf8").trim().split("\n").map(JSON.parse) : [];
    const hold = async (g = gate, mail = MAIL) => {
      const r = await g.call("send_email", mail);
      assert.match(r.text, /^WAITING/, r.text);
      return /approval_id "([0-9a-f-]{36})"/.exec(r.text)[1];
    };
    const approve = (rid) => s.call("POST", `/approvals/${rid}/approve`, { key: owner, body: { password: PASSWORD } });
    const reject = (rid) => s.call("POST", `/approvals/${rid}/reject`, { key: owner, body: {} });
    const state = async (rid) => (await s.supabase.db.query(`select state from approval_requests where id = '${rid}'`)).rows[0].state;
    await fn({ s, dir, id, admin, gate, restart, sent, hold, approve, reject, state });
  } finally {
    child?.kill();
    s.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
};

module.exports = [
  ["the agent sees the protected tools, and an allowed one runs at once", scenario(async ({ gate }) => {
    await gate.rpc("initialize", { protocolVersion: "2025-06-18" });
    const { result } = await gate.rpc("tools/list", {});
    assert.deepEqual(result.tools.map((t) => t.name), ["send_email", "list_sent", "aivil_check"]);
    assert.equal((await gate.call("list_sent")).text, "Nothing sent.");
    assert.equal((await gate.rpc("resources/list", {})).error.code, -32601);
  })],

  ["an email waits, is sent once after approval, and not before or again", scenario(async ({ gate, sent, hold, approve, state }) => {
    const rid = await hold();
    assert.match((await gate.call("aivil_check", { approval_id: rid })).text, /not answered/);
    assert.deepEqual(sent(), []);
    assert.equal((await approve(rid)).status, 200);
    assert.deepEqual(sent(), [], "approving alone sends nothing");
    assert.match((await gate.call("aivil_check", { approval_id: rid })).text, /^Sent to anna@shop\.com/);
    assert.equal((await gate.call("aivil_check", { approval_id: rid })).failed, true);
    assert.deepEqual(sent(), [MAIL]);
    assert.equal(await state(rid), "reported_executed");
  })],

  ["a rejected email is never sent", scenario(async ({ gate, sent, hold, reject }) => {
    const rid = await hold();
    await reject(rid);
    const r = await gate.call("aivil_check", { approval_id: rid });
    assert.ok(r.failed && /rejected/.test(r.text), r.text);
    assert.deepEqual(sent(), []);
  })],

  ["an email edited after approval is refused, also across a restart", scenario(async ({ s, dir, restart, sent, hold, approve }) => {
    const rid = await hold();
    await approve(rid);
    const file = path.join(dir, "gate-state.json");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("2 boxes", "200 boxes"));
    const again = await restart(s.url);
    const r = await again.call("aivil_check", { approval_id: rid });
    assert.ok(r.failed && /not the one that was approved/.test(r.text), r.text);
    assert.deepEqual(sent(), []);
  })],

  ["a banned domain, a hidden second one, and an over-long email are not sent", scenario(async ({ gate, sent }) => {
    for (const mail of [
      { ...MAIL, to: "x@banned.com" },
      { ...MAIL, to: "Anna <x@banned.com>" },
      { ...MAIL, cc: "x@banned.com" },
      { ...MAIL, to: "anna@shop.com, x@banned.com" },
      { ...MAIL, to: "not an address" },
      { ...MAIL, body: "a".repeat(2000) },
    ]) {
      const r = await gate.call("send_email", mail);
      assert.ok(r.failed && /^NOT done/.test(r.text), `${JSON.stringify(mail).slice(0, 80)}: ${r.text}`);
    }
    assert.deepEqual(sent(), []);
  })],

  ["a suspended agent gets nothing through, and an approval given before does not count", scenario(async ({ s, id, admin, gate, sent, hold, approve }) => {
    const rid = await hold();
    await approve(rid);
    await s.call("POST", `/agents/${id}/suspend`, { key: admin, body: {} });
    assert.equal((await gate.call("aivil_check", { approval_id: rid })).failed, true);
    assert.equal((await gate.call("list_sent")).failed, true);
    assert.deepEqual(sent(), []);
  })],

  ["when AIVIL cannot be reached nothing runs", scenario(async ({ restart, sent }) => {
    const gate = await restart("http://127.0.0.1:1");
    for (const [name, args] of [["send_email", MAIL], ["list_sent", {}]]) {
      const r = await gate.call(name, args);
      assert.ok(r.failed && /no approval/.test(r.text), r.text);
    }
    assert.deepEqual(sent(), []);
  })],
];
