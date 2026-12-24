// Preflight failures write nothing; anything after the first write is recorded.
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { assert, ROOT } = require("../helpers");
const safety = require("../check-safety");

const PGBIN = process.env.PGBIN || "C:/Program Files/PostgreSQL/19/bin";
const REF = "abcdefghijklmnopqrst";
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
const answers = (byRoute) => async (url, { headers }) => {
  const status = byRoute(new URL(url).pathname, headers.apikey);
  return { status, arrayBuffer: async () => {} };
};

module.exports = [
  ["keys for the wrong role or project are refused offline", async () => {
    const ca = path.join(os.tmpdir(), `aivil-state-ca-${process.pid}.crt`);
    const tls = require("tls"), { X509Certificate } = require("crypto");
    fs.writeFileSync(ca, tls.rootCertificates.find((pem) => Date.parse(new X509Certificate(pem).validTo) > Date.now()));
    const service = jwt({ role: "service_role", ref: REF }), anon = jwt({ role: "anon", ref: REF });
    const settings = (extra) => ({
      TEST_PROJECT_REF: REF, CONFIRM_NOT_PRODUCTION: REF, TEST_SUPABASE_URL: `https://${REF}.supabase.co`,
      TEST_SERVICE_KEY: service, TEST_ANON_KEY: anon, TEST_DB_CA_CERT: ca,
      TEST_DB_URL: `postgresql://postgres:pw@db.${REF}.supabase.co:5432/postgres`, ...extra,
    });
    try {
      assert.equal(safety.validateTarget(settings()).ref, REF);
      for (const [change, expected] of [
        [{ TEST_SERVICE_KEY: anon }, /SERVICE_KEY is not the service_role key/],
        [{ TEST_ANON_KEY: service }, /ANON_KEY is not the anon key/],
        [{ TEST_SERVICE_KEY: jwt({ role: "service_role", ref: "zyxwvutsrqponmlkjihg" }) }, /another project/],
        [{ TEST_SERVICE_KEY: "sb_publishable_x" }, /neither/],
        [{ TEST_ANON_KEY: "sb_secret_x" }, /neither/],
      ]) assert.throws(() => safety.validateTarget(settings(change)), expected);
    } finally { fs.rmSync(ca, { force: true }); }
  }],
  ["the API must accept both keys, each for its own role", async () => {
    const real = (route, key) => (route.includes("/admin/") ? (key === "S" ? 200 : 401) : key === "S" || key === "A" ? 200 : 401);
    const run = (service, anon, fn = real) => safety.verifyApiKeys("https://x.invalid", service, anon, answers(fn));
    await run("S", "A");
    await assert.rejects(run("wrong", "A"), /TEST_SERVICE_KEY/);
    await assert.rejects(run("S", "wrong"), /did not accept TEST_ANON_KEY/);
    await assert.rejects(run("S", "S"), /not refused by the admin API/);
    await assert.rejects(run("S", "A", () => { throw new TypeError("fetch failed"); }), /could not be reached/);
  }],
  ["Node versions with the Windows crash are recognised", async () => {
    for (const v of ["v24.0.0", "v24.15.0"]) assert.equal(safety.crashingNode(v, "win32"), true, v);
    for (const v of ["v24.16.0", "v24.24.0", "v25.9.0", "v22.20.0"]) assert.equal(safety.crashingNode(v, "win32"), false, v);
    assert.equal(safety.crashingNode("v24.15.0", "linux"), false);
  }],
];

// The whole script, against the stand-in on a real PostgreSQL.
if (process.env.AIVIL_TEST_PG) {
  // fn gets run(change), the database, the stand-in and the record file's reader.
  const scenario = async (fn) => {
    const s = await require("../fake-supabase").start("k1");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-state-"));
    try {
      await s.db.exec(`do $$ declare r text; begin foreach r in array array['anon','authenticated','service_role'] loop
        if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I bypassrls', r); end if; end loop; end $$;
        drop schema public cascade; create schema public; create schema auth; create table auth.users (id int); create schema storage; create table storage.objects (id int);`);
      const url = (user, port = process.env.AIVIL_TEST_PG) => `postgresql://${user}:pw@127.0.0.1:${port}/${s.db.database}`;
      const run = (change = {}, preload = "") => new Promise((resolve) => {
        const settings = { SELF_TEST: "localhost", TEST_PROJECT_REF: "selftest", CONFIRM_NOT_PRODUCTION: "selftest", PGBIN,
          TEST_SUPABASE_URL: s.url, TEST_SERVICE_KEY: "k1", TEST_ANON_KEY: "k2", TEST_DB_URL: url("postgres"), ...change };
        fs.writeFileSync(path.join(dir, "settings.env"), Object.entries(settings).map(([k, v]) => `${k}=${v}`).join("\n"));
        fs.writeFileSync(path.join(dir, "pre.js"), preload);
        const child = spawn(process.execPath, ["--require", path.join(dir, "pre.js"), path.join(ROOT, "test", "local", "supabase-check.js"), path.join(dir, "settings.env"), "--init"]);
        let out = "";
        child.stdout.on("data", (d) => (out += d));
        child.stderr.on("data", (d) => (out += d));
        child.on("close", (code) => resolve({ code, out }));
      });
      const record = () => JSON.parse(fs.readFileSync(path.join(dir, ".aivil-run-selftest.json"), "utf8"));
      const untouched = async () => assert.deepEqual(await safety.emptinessProblems(async (sql) => (await s.db.query(sql)).rows), []);
      await fn({ run, record, untouched, url, s });
    } finally { s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  };

  module.exports.push(
    ["bad credentials and missing rights write nothing", () => scenario(async ({ run, record, untouched, url, s }) => {
      await s.db.exec("drop role if exists aivil_reader; create role aivil_reader login; grant select on auth.users, storage.objects to aivil_reader; grant usage on schema auth, storage to aivil_reader;");
      for (const [name, change, expected] of [
        ["wrong service key", { TEST_SERVICE_KEY: "wrong" }, /did not accept TEST_SERVICE_KEY/],
        ["service key in the anon slot", { TEST_ANON_KEY: "k1" }, /not refused by the admin API/],
        ["API unreachable", { TEST_SUPABASE_URL: "http://127.0.0.1:1" }, /could not be reached/],
        ["database unreachable", { TEST_DB_URL: url("postgres", "1") }, /Connection refused/],
        ["no right to create", { TEST_DB_URL: url("aivil_reader") }, /may not create objects/],
      ]) {
        const { code, out } = await run(change);
        assert.equal(code, 2, `${name}:\n${out}`);
        assert.match(out, expected, name);
        assert.match(out, /Nothing was written[\s\S]*RUN STATE: PREFLIGHT_FAILED/, name);
        assert.deepEqual([record().state, record().stages], ["PREFLIGHT_FAILED", []], name);
        await untouched();
      }
    })],
    ["a failure after writing is recorded and the run is not repeated", () => scenario(async ({ run, record, s }) => {
      s.fail.add("POST api_keys");
      const first = await run();
      assert.equal(first.code, 1, first.out);
      assert.match(first.out, /RUN STATE: PARTIALLY_APPLIED[\s\S]*completed  migration applies[\s\S]*failed     create test accounts and agents/);
      assert.match(first.out, /Last log lines/);
      assert.equal(record().state, "PARTIALLY_APPLIED");
      s.fail.clear();
      const again = await run();
      assert.equal(again.code, 2, again.out);
      assert.match(again.out, /recorded as PARTIALLY_APPLIED[\s\S]*Nothing was connected to[\s\S]*RUN STATE: NOT_STARTED/);
      assert.equal(record().state, "PARTIALLY_APPLIED");
    })],
    ["a run that dies without warning still leaves its record", () => scenario(async ({ run, record }) => {
      // Stands in for a native crash while the accounts are being created.
      const { code } = await run({}, "const f = globalThis.fetch; globalThis.fetch = (u, o) => (String(u).endsWith('/auth/register') ? process.abort() : f(u, o));");
      assert.notEqual(code, 0);
      assert.equal(record().state, "PARTIALLY_APPLIED");
      assert.deepEqual(record().stages.at(-1), { name: "create test accounts and agents", status: "started" });
    })],
  );
}
