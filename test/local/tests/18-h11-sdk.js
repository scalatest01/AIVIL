// H11: the SDK never reports APPROVED unless the server said so, about this agent.
// No option and no failure approves. No database needed.
const fs = require("fs");
const http = require("http");
const https = require("https");
const path = require("path");
const assert = require("assert/strict");
const { ROOT } = require("../helpers");

// Loading the SDK may ask npm for a newer version; tests stay offline.
const load = () => {
  const real = https.request;
  https.request = () => ({ on() {}, end() {}, destroy() {} });
  try { return require(path.join(ROOT, "sdk", "index.js")); }
  finally { https.request = real; }
};
const AIVIL = load();

const scenario = (fn) => async () => {
  const s = { hits: [], reply: () => [200, '{"success":true,"verdict":{"status":"APPROVED","agent_id":"AGT-1"}}'] };
  const server = http.createServer((req, res) => {
    s.hits.push(`${req.method} ${req.url}`);
    const answer = s.reply();
    if (answer === "silent") return;
    if (answer === "reset") return req.socket.destroy();
    const [status, body, stall] = answer;
    res.writeHead(status, { "Content-Type": "application/json", Connection: "close" });
    if (stall) return res.write(body);
    res.end(body);
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  s.url = `http://127.0.0.1:${server.address().port}`;
  s.sdk = (extra) => new AIVIL({ apiKey: "test-key", baseUrl: s.url, timeout: 300, retries: 0, ...extra });
  // Everything an earlier version needed to approve during an outage.
  s.approving = (extra) => s.sdk({ fallback: "approve", allowFallbackApproval: true, ...extra });
  const warn = console.warn;
  console.warn = () => {};
  try { await fn(s); }
  finally {
    console.warn = warn;
    server.closeAllConnections();
    server.close();
  }
};

// A port with nothing listening.
const closedPort = async () => {
  const server = http.createServer();
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  await new Promise((r) => server.close(r));
  return `http://127.0.0.1:${port}`;
};

const action = { type: "search" };
const run = (sdk, opts) => sdk.audit("AGT-1", action, opts);

// What the update check prints when npm's latest is the given version.
const notice = (latest) => {
  const file = path.join(ROOT, "sdk", "index.js");
  const real = { get: https.request, log: console.log, exists: fs.existsSync, write: fs.writeFileSync };
  let printed = "";
  https.request = (options, onResponse) => ({
    on() {}, destroy() {},
    end() {
      const listeners = {};
      onResponse({ on: (name, fn) => { listeners[name] = fn; } });
      listeners.data(JSON.stringify({ version: latest }));
      listeners.end();
    },
  });
  console.log = (text) => (printed += text);
  fs.existsSync = () => false;
  fs.writeFileSync = () => {};
  delete require.cache[require.resolve(file)];
  try { require(file); }
  finally {
    https.request = real.get;
    console.log = real.log;
    fs.existsSync = real.exists;
    fs.writeFileSync = real.write;
    delete require.cache[require.resolve(file)];
  }
  return printed;
};

module.exports = [
  ["the version matches the package", async () => {
    assert.equal(AIVIL.VERSION, require(path.join(ROOT, "sdk", "package.json")).version);
  }],

  ["only a newer release is announced", async () => {
    for (const older of ["2.3.2", "3.0.0", "3.0.0-beta.1", "not a version"]) assert.equal(notice(older), "", older);
    for (const newer of ["3.0.1", "3.1.0", "10.0.0"]) assert.match(notice(newer), /Update available/, newer);
  }],

  ["no fallback setting approves during an outage or a bad answer", scenario(async (s) => {
    const settings = ["approve", "APPROVE", "approved", "APPROVED", "Approved", "allow", "block", "escalate", "", true, 1, {}];
    const answers = [
      [500, '{"error":"x"}'], [502, "<html>"], [200, "not json"], [200, "{}"], [200, "null"],
      [200, '{"success":false,"verdict":{"status":"APPROVED","agent_id":"AGT-1"}}'],
      [200, '{"success":true,"verdict":{"status":"APPROVED","agent_id":"AGT-2"}}'],
      [500, '{"success":true,"verdict":{"status":"APPROVED","agent_id":"AGT-1"}}'],
      "reset",
    ];
    const down = await closedPort();
    for (const fallback of settings) {
      for (const answer of answers) {
        s.reply = () => answer;
        for (const verdict of [await run(s.sdk({ fallback })), await run(s.sdk(), { fallback })]) {
          assert.ok(["ESCALATE", "BLOCKED"].includes(verdict.status), `${String(fallback)} ${answer}: ${verdict.status}`);
          assert.equal(verdict.fallback, true);
        }
      }
      assert.notEqual((await run(s.sdk({ fallback, baseUrl: down }))).status, "APPROVED");
    }
  })],

  ["a verdict from the server is passed on", scenario(async (s) => {
    for (const status of ["APPROVED", "ESCALATE", "BLOCKED"]) {
      s.reply = () => [200, JSON.stringify({ success: true, verdict: { status, audit_id: "a1", agent_id: "AGT-1" } })];
      assert.deepEqual(await run(s.sdk()), { status, audit_id: "a1", agent_id: "AGT-1" });
    }
    assert.deepEqual(s.hits, Array(3).fill("POST /agents/AGT-1/audit"));
    assert.equal((await run(s.sdk(), null)).status, "BLOCKED"); // opts = null
  })],

  ["an unreachable server gives ESCALATE or BLOCKED, never APPROVED by itself", scenario(async (s) => {
    for (const reply of ["silent", "reset", [200, '{"verdict":', true]]) {
      s.reply = () => reply;
      for (const [fallback, status] of [[undefined, "ESCALATE"], ["escalate", "ESCALATE"], ["block", "BLOCKED"],
        ["approve", "ESCALATE"], ["approved", "ESCALATE"], ["APPROVED", "ESCALATE"], ["bogus", "ESCALATE"], [true, "ESCALATE"]]) {
        const v = await run(s.sdk({ fallback }));
        assert.equal(v.status, status, `${String(reply)} ${fallback}`);
        assert.equal(v.fallback, true);
      }
      // A per-call option cannot stand in for the opt-in.
      assert.equal((await run(s.sdk(), { fallback: "approve" })).status, "ESCALATE");
    }
    for (const allowFallbackApproval of ["true", 1, false]) {
      assert.equal((await run(s.sdk({ fallback: "approve", allowFallbackApproval }))).status, "ESCALATE");
    }
  })],

  ["no option approves when the server never answered, however small the action", scenario(async (s) => {
    const free = [{ type: "search" }, { type: "read", amount: 0 }, { type: "purchase", amount: 1 }];
    const down = await closedPort();
    for (const reply of ["silent", "reset", "down"]) {
      s.reply = () => reply;
      for (const sent of free) {
        const sdk = s.approving(reply === "down" ? { baseUrl: down } : {});
        for (const v of [await sdk.audit("AGT-1", sent), await sdk.audit("AGT-1", sent, { fallback: "approve" })]) {
          assert.equal(v.status, "ESCALATE", reply);
          assert.deepEqual(v.flags, ["AIVIL_FALLBACK", "SERVICE_UNREACHABLE"]);
        }
        assert.equal((await sdk.audit("AGT-1", sent, { fallback: "block" })).status, "BLOCKED");
      }
    }
    // Headers arrived, the body did not.
    for (const status of [200, 500]) {
      s.reply = () => [status, "{", true];
      assert.equal((await run(s.approving())).status, "ESCALATE", `stalled ${status}`);
    }
  })],

  ["an approval needs success, this agent and no sign-off flag", scenario(async (s) => {
    const ok = { status: "APPROVED", agent_id: "AGT-1" };
    for (const body of [{ verdict: ok }, { success: "true", verdict: ok }, { success: true, verdict: { status: "APPROVED" } },
      { success: true, verdict: { ...ok, agent_id: "AGT-2" } }, { success: true, verdict: { ...ok, flags: ["NEEDS_SIGNOFF"] } },
      { success: true, verdict: { ...ok, flags: "NEEDS_SIGNOFF" } }]) {
      s.reply = () => [200, JSON.stringify(body)];
      assert.equal((await run(s.approving())).status, "ESCALATE", JSON.stringify(body));
    }
  })],

  ["an approval request or claim the server did not confirm throws", scenario(async (s) => {
    for (const body of ["{}", '{"success":true}', '{"success":true,"approval":{"id":"other","status":"approved"}}',
      '{"approval":{"id":"r1","status":"approved"}}', '{"claimed":true,"approval_id":"r1"}', '{"success":true,"claimed":true,"approval_id":"other"}']) {
      s.reply = () => [200, body];
      await assert.rejects(s.sdk().getApproval("AGT-1", "r1"), (e) => e.code === "BAD_RESPONSE", body);
      await assert.rejects(s.sdk().claimApproval("AGT-1", "r1", action), (e) => e.code === "BAD_RESPONSE", body);
    }
    s.reply = () => "silent";
    await assert.rejects(s.sdk().claimApproval("AGT-1", "r1", action), (e) => e.code === "NETWORK_ERROR");
  })],

  ["a server error or an unusable answer never approves", scenario(async (s) => {
    const replies = [[500, "<html>"], [500, '{"error":"db"}'], [500, "null"], [502, "<html>"], [503, '{"error":"Do not proceed."}'],
      [200, "<html>portal</html>"], [200, "{}"], [200, "null"], [200, '"APPROVED"'], [200, '{"verdict":"APPROVED"}'],
      [200, '{"verdict":{"status":"OK"}}'], [200, '{"verdict":{"status":"approved"}}'], [200, '{"verdict":null}'],
      [200, '{"success":false,"verdict":{"status":"APPROVED"}}'], [304, ""]];
    for (const reply of replies) {
      s.reply = () => reply;
      const v = await run(s.approving());
      assert.equal(v.status, "ESCALATE", reply.join(" "));
      assert.deepEqual(v.flags, ["AIVIL_FALLBACK", "NO_VERDICT"]);
      assert.equal((await run(s.sdk({ fallback: "block" }))).status, "BLOCKED", reply.join(" "));
    }
  })],

  ["a refused request throws a typed error", scenario(async (s) => {
    for (const [status, body, type] of [[400, '{"error":"bad"}', AIVIL.AIVILError], [401, "{}", AIVIL.AIVILAuthError],
      [401, "null", AIVIL.AIVILAuthError], [403, "{}", AIVIL.AIVILPlanError], [403, '{"code":"AGENT_KEY_FORBIDDEN"}', AIVIL.AIVILPermissionError],
      [404, "{}", AIVIL.AIVILError], [429, '{"error":"limit"}', AIVIL.AIVILError], [429, "Too many", AIVIL.AIVILError]]) {
      s.reply = () => [status, body];
      await assert.rejects(run(s.approving()), (e) => e instanceof type && e.status === status, `${status} ${body}`);
    }
  })],

  ["a broken configuration or input throws, and sends nothing", scenario(async (s) => {
    const circular = {};
    circular.self = circular;
    const bad = [
      [s.approving({ apiKey: "secret\nkey" }), action, "CONFIG_ERROR"],
      [s.approving({ baseUrl: "api.example.test" }), action, "CONFIG_ERROR"],
      [s.approving({ baseUrl: "localhost:6200" }), action, "CONFIG_ERROR"],
      [s.approving(), { amount: 1n }, "INVALID_REQUEST"],
      [s.approving(), circular, "INVALID_REQUEST"],
    ];
    for (const [sdk, sent, code] of bad) {
      await assert.rejects(sdk.audit("AGT-1", sent), (e) => e instanceof AIVIL.AIVILError && e.code === code && !e.message.includes("secret"));
    }
    const real = global.fetch;
    global.fetch = undefined;
    try { await assert.rejects(run(s.approving()), (e) => e.code === "CONFIG_ERROR"); }
    finally { global.fetch = real; }
    assert.deepEqual(s.hits, []);
  })],

  ["no kind of network failure approves", scenario(async (s) => {
    const real = global.fetch;
    const failing = (code) => async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code } }); };
    try {
      for (const code of ["ENOTFOUND", "ECONNREFUSED", "ETIMEDOUT", "CERT_HAS_EXPIRED", "DEPTH_ZERO_SELF_SIGNED_CERT", undefined]) {
        global.fetch = failing(code);
        assert.equal((await run(s.approving())).status, "ESCALATE", String(code));
      }
    } finally { global.fetch = real; }
  })],

  ["a write is sent again only if it never reached the server", scenario(async (s) => {
    const sdk = s.sdk({ retries: 1 });
    const writes = [
      () => run(sdk),
      () => sdk.createAgent({ name: "n", role: "r", owner: "o", jurisdiction: "x" }),
      () => sdk.createAgentKey("AGT-1"),
      () => sdk.updatePolicy("AGT-1", {}),
    ];
    for (const reply of ["silent", "reset", [503, "{}"]]) {
      s.reply = () => reply;
      for (const write of writes) {
        s.hits.length = 0;
        await write().catch((e) => assert.ok(e instanceof AIVIL.AIVILError));
        assert.equal(s.hits.length, 1, `${String(reply)} ${s.hits}`);
      }
    }
    s.reply = () => "silent";
    s.hits.length = 0;
    await assert.rejects(sdk.listAgents(), (e) => e.code === "NETWORK_ERROR");
    assert.equal(s.hits.length, 2, "a read is retried");

    const real = global.fetch;
    let tries = 0;
    global.fetch = async () => { tries++; throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); };
    try { assert.equal((await run(sdk)).status, "ESCALATE"); }
    finally { global.fetch = real; }
    assert.equal(tries, 2, "a refused connection is retried");
  })],

  ["an id cannot change which route is called", scenario(async (s) => {
    const sdk = s.approving();
    const calls = (id) => [
      () => sdk.audit(id, action), () => sdk.getAgent(id), () => sdk.getAuditLog(id), () => sdk.updatePolicy(id, {}),
      () => sdk.suspend(id), () => sdk.reactivate(id), () => sdk.retire(id), () => sdk.createAgentKey(id),
      () => sdk.listAgentKeys(id), () => sdk.rotateAgentKey(id, "k"), () => sdk.revokeAgentKey(id, "k"),
      () => sdk.rotateAgentKey("AGT-1", id), () => sdk.revokeAgentKey("AGT-1", id), () => sdk.verify(id),
    ];
    for (const id of ["", ".", "..", undefined, null, {}, "\ud800"]) {
      for (const call of calls(id)) await assert.rejects(call, (e) => e.code === "INVALID_ID", String(id));
    }
    assert.deepEqual(s.hits, []);
    for (const id of ["AGT-1/../AGT-2", "AGT-1?x=", "AGT-1#", "%2e%2e"]) {
      s.hits.length = 0;
      for (const call of calls(id)) await call();
      for (const hit of s.hits) assert.ok(hit.includes(encodeURIComponent(id)), hit);
      assert.equal(s.hits.length, 14);
    }
  })],

  ["verify fails with an AIVILError", scenario(async (s) => {
    s.reply = () => [500, "<html>"];
    await assert.rejects(s.sdk().verify("AGT-1"), (e) => e.code === "PARSE_ERROR" && e.status === 500);
    s.reply = () => "reset";
    await assert.rejects(s.sdk().verify("AGT-1"), (e) => e.code === "NETWORK_ERROR");
    s.reply = () => "silent";
    await assert.rejects(s.sdk().verify("AGT-1"), (e) => e instanceof AIVIL.AIVILTimeoutError);
    s.reply = () => [404, '{"verified":false}'];
    assert.deepEqual(await s.sdk().verify("AGT-1"), { verified: false });
  })],
];
