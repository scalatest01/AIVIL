// H5: webhooks may only reach public addresses, and every delivery is signed.
const fs = require("fs");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { boot, rows, assert, ROOT } = require("../helpers");
const webhooks = require(path.join(ROOT, "webhooks.js"));

const PRELOAD = path.join(__dirname, "..", "webhook-preload.js").replace(/\\/g, "/");
const NEEDS = /004_webhook_secret\.sql/;

const until = async (check, what) => {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`timed out waiting for ${what}`);
};

async function receiver(status = 200, headers = {}) {
  const got = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => { got.push({ path: req.url, headers: req.headers, body }); res.writeHead(status, headers).end(); });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { got, port: server.address().port, close: () => { server.closeAllConnections(); server.close(); } };
}

// What a customer is told to do in the README.
const verifies = ({ headers, body }, secret) => {
  const expected = "v1=" + crypto.createHmac("sha256", secret)
    .update(`${headers["x-aivil-timestamp"]}.${headers["x-aivil-delivery"]}.${body}`).digest("hex");
  return headers["x-aivil-signature"] === expected;
};

const scenario = (run) => async () => {
  const rx = await receiver();
  const s = await boot({ NODE_OPTIONS: `--require "${PRELOAD}"`, TEST_RECEIVER_PORT: String(rx.port) });
  try {
    const key = await s.signUp();
    const agent = await s.newAgent(key);
    const register = (url) => s.call("POST", "/webhooks/register", { key, body: { url } });
    const rotate = () => s.call("POST", "/webhooks/rotate-secret", { key, body: {} });
    const block = async () => {
      const r = await s.call("POST", `/agents/${agent}/audit`, { key, body: { action: { type: "purchase", amount: 500 } } });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.verdict.status, "BLOCKED", r.text);
    };
    await run(s, { key, rx, register, rotate, block });
  } finally { s.stop(); rx.close(); }
};

// A delivery from the module, with a made-up resolver and a local plain-HTTP transport.
const send = (url, port, answers, extra = {}) => {
  const seen = { connected: [] };
  const request = (parsed, options, onResponse) => {
    const req = http.request({
      // A name, so that Node resolves it through the module's lookup.
      host: parsed.hostname, port, path: parsed.pathname, method: options.method,
      headers: options.headers, lookup: options.lookup, agent: false, signal: options.signal,
    }, onResponse);
    req.on("socket", (socket) => socket.on("connect", () => seen.connected.push(socket.remoteAddress)));
    return req;
  };
  let calls = 0;
  const resolve = (host, options, callback) =>
    callback(null, answers[Math.min(calls++, answers.length - 1)].map((address) => ({ address, family: 4 })));
  const done = webhooks.deliver({ url, secret: "whsec_test", event: "audit.blocked", data: { n: 1 } }, { resolve, request, ...extra });
  return { done, seen, lookups: () => calls };
};
// Stands for "public" in the tests that need a real connection to this PC.
const loopbackIsPublic = (a) => a === "127.0.0.1" || webhooks.isPublicAddress(a);

module.exports = [
  ["only public addresses count as public", async () => {
    for (const a of ["0.0.0.1", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.254",
      "192.168.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255", "::", "::1", "fd00::1", "fc00::1", "fe80::1",
      "fe80::1%1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2001::1", "2001:db8::1",
      "2002:7f00:1::", "nonsense", ""]) assert.equal(webhooks.isPublicAddress(a), false, a);
    for (const a of ["1.1.1.1", "8.8.8.8", "93.184.216.34", "172.32.0.1", "100.128.0.1", "2606:4700:4700::1111",
      "2001:4860:4860::8888"]) assert.equal(webhooks.isPublicAddress(a), true, a);
  }],

  ["registration refuses internal addresses and accepts public ones", scenario(async (s, { register }) => {
    for (const host of ["localhost", "localhost.", "a.localhost", "127.0.0.1", "127.1", "2130706433", "0x7f.0.0.1", "10.0.0.1",
      "172.16.0.1", "172.31.255.254", "100.64.0.1", "169.254.169.254", "192.168.0.1", "[::1]", "[::]", "[fd00::1]", "[fe80::1]",
      "[::ffff:127.0.0.1]", "[::ffff:169.254.169.254]", "metadata.google.internal", "intranet", "printer.local", "nas.lan",
      "router.home.arpa", "user:pw@hooks.example.com", "hooks.example.com:22"]) {
      const r = await register(`https://${host}/h`);
      assert.equal(r.status, 400, `${host}: ${r.text}`);
    }
    assert.equal((await register("http://hooks.example.com/h")).status, 400);
    assert.deepEqual(await rows(s, "select webhook_url from developers"), [{ webhook_url: null }]);
    for (const url of ["https://hooks.example.com/h", "https://10.example.com/h", "https://8.8.8.8:8443/h", "https://[2606:4700:4700::1111]/h"]) {
      const r = await register(url);
      assert.equal(r.status, 200, `${url}: ${r.text}`);
    }
  })],

  ["a delivery is signed, and rotating replaces the secret", scenario(async (s, { rx, register, rotate, block }) => {
    const first = (await register("https://hooks.example.com/h")).body.signing_secret;
    assert.match(first, /^whsec_[0-9a-f]{64}$/);
    assert.equal((await register("https://hooks.example.com/h")).body.signing_secret, first);
    await block();
    await until(() => rx.got.length === 1, "the first delivery");
    const [one] = rx.got;
    assert.equal(JSON.parse(one.body).event, "audit.blocked");
    assert.equal(one.headers["x-aivil-event"], "audit.blocked");
    assert.ok(Math.abs(Date.now() / 1000 - Number(one.headers["x-aivil-timestamp"])) < 30);
    assert.ok(verifies(one, first));
    assert.ok(!verifies({ ...one, body: one.body.replace("BLOCKED", "APPROVED") }, first), "a changed body verified");
    assert.ok(!verifies({ ...one, headers: { ...one.headers, "x-aivil-timestamp": "1" } }, first), "a changed time verified");

    const rotated = await rotate();
    assert.equal(rotated.status, 200, rotated.text);
    const second = rotated.body.signing_secret;
    assert.notEqual(second, first);
    await block();
    await until(() => rx.got.length === 2, "the second delivery");
    assert.ok(verifies(rx.got[1], second));
    assert.ok(!verifies(rx.got[1], first));
    assert.notEqual(rx.got[1].headers["x-aivil-delivery"], one.headers["x-aivil-delivery"]);
  })],

  ["each developer has a different secret", async () => {
    const a = webhooks.deriveSecret("server", "dev-a", 1);
    assert.notEqual(a, webhooks.deriveSecret("server", "dev-b", 1));
    assert.notEqual(a, webhooks.deriveSecret("server", "dev-a", 2));
    assert.notEqual(a, webhooks.deriveSecret("other", "dev-a", 1));
  }],

  ["a stored address that is internal, or resolves inside, is not called", scenario(async (s, { rx, register, block }) => {
    await register("https://hooks.example.com/h");
    for (const [url, reason] of [
      ["http://127.0.0.1/old", /must use HTTPS/],
      ["https://172.16.0.1/old", /internal address/],
      ["https://internal.example.com/h", /resolves to a non-public address/],
    ]) {
      await s.supabase.db.query("update developers set webhook_url = $1", [url]);
      s.log = "";
      await block();
      await until(() => reason.test(s.log), `${url} to be refused`);
    }
    assert.equal(rx.got.length, 0);
  })],

  ["the checked address is the one connected to, and any private answer refuses all", async () => {
    const rx = await receiver();
    try {
      // Public first, private second: a second lookup would reach the private one.
      const pinned = send("https://rebind.example.com/h", rx.port, [["127.0.0.1"], ["10.0.0.1"]], { isPublic: loopbackIsPublic });
      await pinned.done;
      assert.equal(pinned.lookups(), 1);
      assert.deepEqual(pinned.seen.connected, ["127.0.0.1"]);

      for (const answer of [["127.0.0.1"], ["93.184.216.34", "10.0.0.1"], []]) {
        const refused = send("https://mixed.example.com/h", rx.port, [answer]);
        await assert.rejects(refused.done, /non-public/);
        assert.deepEqual(refused.seen.connected, []);
      }
      assert.equal(rx.got.length, 1);
    } finally { rx.close(); }
  }],

  ["the real HTTPS transport refuses a name that resolves inside", async () => {
    const resolve = (host, options, callback) => callback(null, [{ address: "127.0.0.1", family: 4 }]);
    await assert.rejects(webhooks.deliver({ url: "https://hooks.example.com/h", secret: "s", event: "e", data: {} }, { resolve }), /non-public/);
  }],

  ["a redirect is not followed and a silent receiver times out", async () => {
    const target = await receiver();
    const redirect = await receiver(302, { Location: `http://127.0.0.1:${target.port}/inside` });
    const silent = http.createServer(() => {});
    await new Promise((r) => silent.listen(0, "127.0.0.1", r));
    try {
      const options = { isPublic: loopbackIsPublic };
      await assert.rejects(send("https://r.example.com/h", redirect.port, [["127.0.0.1"]], options).done, /answered 302/);
      assert.equal(target.got.length, 0);
      await assert.rejects(send("https://s.example.com/h", silent.address().port, [["127.0.0.1"]], { ...options, timeoutMs: 200 }).done);
    } finally { silent.closeAllConnections(); silent.close(); redirect.close(); target.close(); }
  }],

  ["without migration 004 audits work and webhook features fail clearly", scenario(async (s, { rx, register, rotate, block }) => {
    await s.supabase.db.exec("alter table developers drop column webhook_secret_version");
    await s.supabase.db.exec("update developers set webhook_url = 'https://hooks.example.com/h', webhook_events = array['audit.blocked']");
    const before = await rows(s, "select * from developers");
    for (const r of [await register("https://other.example.com/h"), await rotate()]) {
      assert.equal(r.status, 503, r.text + s.log);
      assert.match(r.body.error, NEEDS);
      assert.equal(r.body.signing_secret, undefined);
    }
    assert.deepEqual(await rows(s, "select * from developers"), before);
    await block();
    await until(() => /Webhook not sent: .*004_webhook_secret/.test(s.log), "the log message");
    assert.equal(rx.got.length, 0, "an unsigned delivery was sent");
    assert.equal((await rows(s, "select * from audit_log")).length, 1);
  })],

  ["migration 004 matches schema.sql and runs twice", async () => {
    const { PGlite } = require("@electric-sql/pglite");
    const db = process.env.AIVIL_TEST_PG ? await require("../psql-db").create() : new PGlite();
    const sql = fs.readFileSync(path.join(ROOT, "migrations", "004_webhook_secret.sql"), "utf8");
    const schema = fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8");
    const cut = (text) => text.replace(/\r\n/g, "\n").split("-- BEGIN webhook_secret")[1]?.split("-- END webhook_secret")[0];
    assert.equal(cut(schema), cut(sql), "schema.sql and the migration differ");
    await db.exec(schema.replace(/-- BEGIN webhook_secret[\s\S]*-- END webhook_secret/, ""));
    await db.exec("insert into developers (id, email) values (gen_random_uuid(), 'old@example.test')");
    await db.exec(sql);
    await db.exec(sql);
    assert.deepEqual((await db.query("select webhook_secret_version from developers")).rows, [{ webhook_secret_version: 1 }]);
  }],
];
