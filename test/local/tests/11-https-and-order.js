// HTTPS verification of the API calls, and the order of the harness's first write.
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const https = require("https");
const os = require("os");
const path = require("path");
const { assert, ROOT } = require("../helpers");
const safety = require("../check-safety");

const PGBIN = process.env.PGBIN || "C:/Program Files/PostgreSQL/19/bin";
const OPENSSL = ["openssl", "C:/Program Files/Git/mingw64/bin/openssl.exe"].find((p) => spawnSync(p, ["version"]).status === 0);
const SAFETY = JSON.stringify(path.join(ROOT, "test", "local", "check-safety.js"));

// Runs code in a new Node process and returns its output. Not spawnSync: the
// HTTPS server it talks to lives in this process.
const node = (code, options) => new Promise((resolve) => {
  const child = spawn(process.execPath, ["-e", code], options);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  child.on("close", () => resolve(out.trim()));
});
const get = (url) => `fetch(${JSON.stringify(url)}).then((r) => process.stdout.write("HTTP " + r.status), (e) => process.stdout.write(e.cause?.code || e.message))`;

// A throwaway CA, a certificate for 127.0.0.1 and one for another name.
async function withHttps(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-https-"));
  const at = (f) => path.join(dir, f).replace(/\\/g, "/");
  fs.writeFileSync(at("openssl.cnf"), ["[req]", "distinguished_name=dn", "[dn]",
    "[ca]", "basicConstraints=critical,CA:TRUE", "keyUsage=critical,keyCertSign",
    "[good]", "basicConstraints=CA:FALSE", "subjectAltName=IP:127.0.0.1",
    "[wrong]", "basicConstraints=CA:FALSE", "subjectAltName=DNS:other.invalid"].join("\n"));
  for (const [name, section, ca] of [["ca", "ca"], ["good", "good", "ca"], ["wrong", "wrong", "ca"]]) {
    const r = spawnSync(OPENSSL, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", at("openssl.cnf"),
      "-extensions", section, "-subj", `/CN=${name}`, "-keyout", at(`${name}.key`), "-out", at(`${name}.crt`),
      ...(ca ? ["-CA", at(`${ca}.crt`), "-CAkey", at(`${ca}.key`)] : [])], { stdio: "ignore" });
    assert.equal(r.status, 0, "openssl failed");
  }
  const servers = [];
  const serve = async (name) => {
    const server = https.createServer({ key: fs.readFileSync(at(`${name}.key`)), cert: fs.readFileSync(at(`${name}.crt`)) }, (q, s) => s.end("ok"));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    servers.push(server);
    return `https://127.0.0.1:${server.address().port}/`;
  };
  try { await fn({ ca: at("ca.crt"), good: await serve("good"), wrong: await serve("wrong") }); }
  finally {
    servers.forEach((s) => { s.closeAllConnections(); s.close(); });
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = [
  ["pinning removes system and extra root certificates", async () => {
    const code = `const tls = require("tls"); const before = tls.getCACertificates("default").length;
      const n = require(${SAFETY}).pinHttpsTrust(); process.stdout.write([before, n, tls.getCACertificates("default").length, tls.getCACertificates("bundled").length].join(" "))`;
    const [before, pinned, after, bundled] = (await node(code, { env: { ...process.env, NODE_USE_SYSTEM_CA: "1" } })).split(" ").map(Number);
    assert.deepEqual([pinned, after], [bundled, bundled]);
    console.log(`        with NODE_USE_SYSTEM_CA=1: ${before} roots trusted before pinning, ${after} after`);
    assert.throws(() => safety.pinHttpsTrust({}), /cannot pin/);
  }],
  ["HTTPS checks the certificate chain and the host name", async () => {
    if (!OPENSSL) return console.log("        SKIPPED: openssl is not installed");
    await withHttps(async ({ ca, good, wrong }) => {
      const clean = safety.baseEnv(process.env);
      const trusting = { ...clean, NODE_EXTRA_CA_CERTS: ca };
      const pinned = (url) => `require(${SAFETY}).pinHttpsTrust(); ${get(url)}`;
      // Controls: these prove the certificates and servers work.
      assert.equal(await node(get(good), { env: trusting }), "HTTP 200");
      assert.equal(await node(get(wrong), { env: trusting }), "ERR_TLS_CERT_ALTNAME_INVALID");
      // Unknown CA, and an added CA after pinning, are both refused.
      assert.match(await node(get(good), { env: clean }), /SELF_SIGNED|UNABLE_TO|CERT/);
      const afterPin = await node(pinned(good), { env: trusting });
      assert.match(afterPin, /SELF_SIGNED|UNABLE_TO|CERT/);
      console.log(`        wrong host name: ERR_TLS_CERT_ALTNAME_INVALID; added CA after pinning: ${afterPin}`);
    });
  }],
  ["the server child ignores shell settings that weaken HTTPS", async () => {
    if (!OPENSSL) return console.log("        SKIPPED: openssl is not installed");
    await withHttps(async ({ ca, good }) => {
      const polluted = { ...process.env, NODE_TLS_REJECT_UNAUTHORIZED: "0", NODE_EXTRA_CA_CERTS: ca, NODE_USE_SYSTEM_CA: "1" };
      assert.match(await node(get(good), { env: polluted }), /HTTP 200/, "control: the shell settings do weaken an unprotected process");
      const options = safety.serverOptions(polluted, { port: 1, apiUrl: good, serviceKey: "k", signingSecret: "s" });
      try {
        assert.match(await node(get(good), options), /SELF_SIGNED|UNABLE_TO|CERT/);
      } finally { fs.rmSync(options.cwd, { recursive: true, force: true }); }
    });
  }],
  ["the bind check comes before the first write in the script", async () => {
    const source = fs.readFileSync(path.join(ROOT, "test", "local", "supabase-check.js"), "utf8");
    const order = ["databaseProblems(query)", "emptinessProblems(query)", "verifyApiKeys(", "requireLoopbackOnly(", "stage(created, () => psql(schema))", "psql(migration)"].map((s) => source.indexOf(s));
    assert.ok(order.every((at) => at > 0), String(order));
    assert.equal(source.indexOf("await stage(", source.indexOf("async function main")), source.indexOf("await stage(created"),"something else writes before the tables are created");
    assert.deepEqual(order, [...order].sort((a, b) => a - b));
  }],
];

// The same, by running the script against the stand-in on a real PostgreSQL.
if (process.env.AIVIL_TEST_PG) {
  module.exports.push(["the first failed check ends the run and the final state is printed", async () => {
    const s = await require("../fake-supabase").start("k1");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-stop-"));
    try {
      await s.db.exec(`do $$ declare r text; begin foreach r in array array['anon','authenticated','service_role'] loop
        if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I bypassrls', r); end if; end loop; end $$;
        drop schema public cascade; create schema public; create schema auth; create table auth.users (id int); create schema storage; create table storage.objects (id int);`);
      s.fail.add("POST record_audit");
      fs.writeFileSync(path.join(dir, "settings.env"), ["SELF_TEST=localhost", "TEST_PROJECT_REF=selftest", "CONFIRM_NOT_PRODUCTION=selftest", `PGBIN=${PGBIN}`,
        `TEST_SUPABASE_URL=${s.url}`, "TEST_SERVICE_KEY=k1", "TEST_ANON_KEY=k2", `TEST_DB_URL=postgresql://postgres:pw@127.0.0.1:${process.env.AIVIL_TEST_PG}/${s.db.database}`].join("\n"));
      const out = await new Promise((resolve) => {
        const child = spawn(process.execPath, [path.join(ROOT, "test", "local", "supabase-check.js"), path.join(dir, "settings.env"), "--init"]);
        let text = "";
        child.stdout.on("data", (d) => (text += d));
        child.stderr.on("data", (d) => (text += d));
        child.on("close", (code) => resolve(`${text}(exit ${code})`));
      });
      assert.match(out, /FAIL  valid financial request[\s\S]*STOPPED at the first failure/, out);
      assert.doesNotMatch(out, /over the limit|concurrent|record_audit refuses|cannot read agents/, out);
      assert.match(out, /Final state \(row counts\): .*"public\.audit_log":0/, out);
      assert.match(out, /Test triggers left: 0[\s\S]*1 failed[\s\S]*\(exit 1\)/, out);
    } finally { s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }]);
  module.exports.push(["a failed bind check leaves the database untouched", async () => {
    const s = await require("../fake-supabase").start("k1");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-bind-"));
    try {
      await s.db.exec("drop schema public cascade; create schema public; create schema auth; create table auth.users (id int); create schema storage; create table storage.objects (id int);");
      fs.writeFileSync(path.join(dir, "settings.env"), ["SELF_TEST=localhost", "TEST_PROJECT_REF=selftest", "CONFIRM_NOT_PRODUCTION=selftest", `PGBIN=${PGBIN}`,
        `TEST_SUPABASE_URL=${s.url}`, "TEST_SERVICE_KEY=k1", "TEST_ANON_KEY=k2", `TEST_DB_URL=postgresql://postgres:pw@127.0.0.1:${process.env.AIVIL_TEST_PG}/${s.db.database}`].join("\n"));
      // Stands in for a server that listens on every interface.
      fs.writeFileSync(path.join(dir, "lan.js"), `require(${SAFETY}).listeningAddresses = () => ["0.0.0.0:4800"];`);
      const out = await new Promise((resolve) => {
        const child = spawn(process.execPath, ["--require", path.join(dir, "lan.js"), path.join(ROOT, "test", "local", "supabase-check.js"), path.join(dir, "settings.env"), "--init"]);
        let text = "";
        child.stdout.on("data", (d) => (text += d));
        child.stderr.on("data", (d) => (text += d));
        child.on("close", (code) => resolve(`${text}(exit ${code})`));
      });
      assert.match(out, /REFUSED  The test server listens on 0\.0\.0\.0:4800/, out);
      assert.match(out, /Nothing was written[\s\S]*\(exit 2\)/);
      assert.doesNotMatch(out, /Created the tables|migration applies/);
      assert.deepEqual(await safety.emptinessProblems(async (sql) => (await s.db.query(sql)).rows), []);
    } finally { s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  }]);
}
