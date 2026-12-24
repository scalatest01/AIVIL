// H8: MCP tool arguments must not be able to change which API action is called.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");
const { boot, rows, assert, ROOT } = require("../helpers");

// One server with an admin key and an agent, and mcp-server.js pointed at it.
const scenario = (fn) => async () => {
  const s = await boot();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-h8-"));
  let mcp, exited, log = "";
  try {
    const admin = await s.signUp();
    const id = await s.newAgent(admin);
    // mcp-server.js has a fixed API address. Redirect it, and record each request.
    fs.writeFileSync(path.join(dir, "redirect.js"), `const real = global.fetch;
      global.fetch = (url, options) => {
        const to = new URL(String(url).replace("https://api.aivildev.com", ${JSON.stringify(s.url)}));
        process.stdout.write("REQ " + options.method + " " + to.pathname + to.search + "\\n");
        return real(to, options);
      };`);
    mcp = spawn(process.execPath, ["--require", path.join(dir, "redirect.js"), path.join(ROOT, "mcp-server.js")], {
      cwd: dir, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_PATH: path.join(ROOT, "test", "local", "node_modules"), AIVIL_BIND_HOST: "127.0.0.1" },
    });
    exited = new Promise((resolve) => mcp.on("close", resolve));
    mcp.stdout.on("data", (d) => (log += d));
    mcp.stderr.on("data", (d) => (log += d));
    for (let i = 0; !log.includes("MCP endpoint"); i++) {
      if (i > 100 || mcp.exitCode !== null) throw new Error(`MCP server did not start:\n${log}`);
      await new Promise((r) => setTimeout(r, 100));
    }
    const post = async (body) => (await fetch("http://127.0.0.1:3003/mcp", { method: "POST", headers: { "Content-Type": "application/json" }, body })).text();
    const tool = async (name, args) => {
      const text = await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { api_key: admin, ...args } } }));
      const { result } = JSON.parse(text);
      return { ...JSON.parse(result.content[0].text), isError: result.isError };
    };
    // Output of the MCP process so far, after giving the pipe time to deliver.
    const output = async () => { await new Promise((r) => setTimeout(r, 200)); return log; };
    await fn({ s, admin, id, tool, post, output });
  } finally {
    if (mcp) { mcp.kill(); await exited; }
    s.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const snapshot = async (s) => JSON.stringify([
  await rows(s, "select * from agents order by id"),
  await rows(s, "select id, key_hash, is_active, revoked_at from api_keys order by id"),
  await rows(s, "select * from audit_log order by id"),
  await rows(s, "select * from policy_history order by id"),
  await rows(s, "select * from developers order by id"),
]);

const ID_TOOLS = [
  ["aivil_audit", { action_type: "search" }],
  ["aivil_get_agent", {}],
  ["aivil_audit_log", {}],
  ["aivil_verify_agent", {}],
  ["aivil_suspend_agent", { reason: "x" }],
  ["aivil_update_policy", { spending_limit: 1000000 }],
];

module.exports = [
  ["an agent_id cannot turn one MCP tool into another action", scenario(async ({ s, admin, id, tool, output }) => {
    const made = await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "prod" } });
    assert.equal(made.status, 200, made.text);
    assert.equal((await s.call("POST", `/agents/${id}/suspend`, { key: admin, body: {} })).status, 200);
    const before = await snapshot(s);
    const bad = [
      `${id}/reactivate?`, `${id}/reactivate#`, `${id}/retire?`, `${id}/keys/${made.body.key.id}/rotate?`,
      `${id}/keys/${made.body.key.id}/revoke?`, "..", ".", "%2e%2e", "../me?", "../stats", `${id}%2Fretire`, `${id}\\retire`,
      `${id}\n`, ` ${id}`, "", "AGT-", [`${id}/retire?`], [id], { toString: 1 }, 5, null, undefined,
    ];
    for (const [name, args] of ID_TOOLS) {
      for (const agent_id of bad) {
        const r = await tool(name, { ...args, agent_id });
        assert.equal(r.isError, true, `${name} ${JSON.stringify(agent_id)}`);
        assert.match(r.error, /agent_id must look like/, `${name} ${JSON.stringify(agent_id)}`);
      }
    }
    assert.doesNotMatch(await output(), /^REQ /m, "a refused call must not reach the API");
    assert.equal(await snapshot(s), before);
  })],

  ["bad limit, name and api_key are refused before any request", scenario(async ({ s, id, tool, output }) => {
    const before = await snapshot(s);
    for (const limit of ["1&before=1990-01-01", "10", 0, -1, 51, 1.5, [1], {}]) {
      assert.match((await tool("aivil_audit_log", { agent_id: id, limit })).error || "", /limit must be/, JSON.stringify(limit));
    }
    for (const name of [".", "..", "", "x".repeat(101), ["Buyer"], 5, undefined]) {
      assert.match((await tool("aivil_get_or_create", { name, role: "r", owner: "o" })).error || "", /name must be/, JSON.stringify(name));
    }
    for (const api_key of ["aivil_secretmarker\nx", "aivil secretmarker", "aivil_secretmarker\u0000x", ["aivil_secretmarker"], 5]) {
      assert.match((await tool("aivil_get_agent", { agent_id: id, api_key })).error || "", /api_key must be/, JSON.stringify(api_key));
    }
    const log = await output();
    assert.doesNotMatch(log, /^REQ /m);
    assert.doesNotMatch(log, /secretmarker/);
    assert.equal(await snapshot(s), before);
  })],

  ["a request that cannot be parsed does not put the API key in the log", scenario(async ({ post, output }) => {
    await post('{"api_key": aivil_secretmarker}');
    const log = await output();
    assert.match(log, /MCP request rejected/);
    assert.doesNotMatch(log, /aivil_/);
  })],

  ["valid calls still work, for server-issued and demo IDs", scenario(async ({ admin, id, tool }) => {
    assert.match(id, /^AGT-[0-9A-F]{12}$/);
    assert.equal((await tool("aivil_audit", { agent_id: id, action_type: "search" })).verdict, "APPROVED");
    assert.equal((await tool("aivil_get_agent", { agent_id: id, api_key: ` ${admin}\n` })).id, id);
    assert.equal((await tool("aivil_audit_log", { agent_id: id })).total, 1);
    assert.equal((await tool("aivil_audit_log", { agent_id: id, limit: 50 })).total, 1);
    assert.equal((await tool("aivil_verify_agent", { agent_id: id, api_key: undefined })).verified, true);
    assert.equal((await tool("aivil_get_or_create", { name: "Buyer", role: "r", owner: "o" })).agent_id, id);
    assert.equal((await tool("aivil_update_policy", { agent_id: id, spending_limit: 10 })).success, true);
    assert.equal((await tool("aivil_suspend_agent", { agent_id: id, reason: "x" })).success, true);
    assert.equal((await tool("aivil_audit", { agent_id: id, action_type: "search" })).verdict, "BLOCKED");
    for (const demo of ["AGT-DEMO001", "AGT-DEMO002"]) {
      assert.equal((await tool("aivil_get_agent", { agent_id: demo, api_key: "aivil_demo" })).id, demo);
      assert.equal((await tool("aivil_audit", { agent_id: demo, action_type: "search", api_key: "aivil_demo" })).demo, true);
    }
    // Older formats pass the check and get the API's own answer.
    for (const old of ["AGT-IEL8CMEM", "AGT-A3F8C2E1", "AGT-ARIA-001"]) {
      assert.equal((await tool("aivil_get_agent", { agent_id: old })).error, "Agent not found", old);
    }
  })],

  ["an API answer without a verdict or verification is an error", async () => {
    // Stand in for the API with answers of the wrong shape.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-h8-"));
    fs.writeFileSync(path.join(dir, "stub.js"), `const real = global.fetch;
      global.fetch = async (url, options) => String(url).startsWith("https://api.aivildev.com")
        ? new Response(JSON.stringify({ success: true, name: "AIVIL API", api_key: "aivil_agt_secretmarker" })) : real(url, options);`);
    const mcp = spawn(process.execPath, ["--require", path.join(dir, "stub.js"), path.join(ROOT, "mcp-server.js")], {
      cwd: dir, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_PATH: path.join(ROOT, "test", "local", "node_modules"), AIVIL_BIND_HOST: "127.0.0.1" },
    });
    const exited = new Promise((resolve) => mcp.on("close", resolve));
    try {
      await new Promise((resolve, reject) => {
        mcp.stdout.once("data", resolve);
        mcp.once("exit", () => reject(new Error("MCP server did not start")));
      });
      for (const [name, args] of [["aivil_audit", { action_type: "search" }], ["aivil_verify_agent", {}]]) {
        const res = await fetch("http://127.0.0.1:3003/mcp", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { api_key: "aivil_x", agent_id: "AGT-DEMO001", ...args } } }) });
        const { result } = await res.json();
        assert.equal(result.isError, true, name);
        assert.doesNotMatch(result.content[0].text, /secretmarker|APPROVED|"verified": true/, name);
      }
    } finally {
      mcp.kill();
      await exited;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }],
];
