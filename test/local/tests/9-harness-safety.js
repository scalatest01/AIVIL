// Safety rules of supabase-check.js. No test here can reach a remote host: the
// script is given a PGBIN that does not exist, or a database on 127.0.0.1.
const { spawn, spawnSync } = require("child_process");
const { X509Certificate } = require("crypto");
const tls = require("tls");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { PGlite } = require("@electric-sql/pglite");
const { assert, ROOT } = require("../helpers");
const safety = require("../check-safety");

const LOCAL = path.join(ROOT, "test", "local");
const SCRIPT = path.join(LOCAL, "supabase-check.js");
const PGBIN = process.env.PGBIN || "C:/Program Files/PostgreSQL/19/bin";
const REF = "abcdefghijklmnopqrst";
const OTHER = "zyxwvutsrqponmlkjihg";
const PASSWORD = "FAKE-PASSWORD-7Q9";

// Any real CA certificate will do: these tests never open a TLS connection.
const CA_FILE = path.join(os.tmpdir(), `aivil-test-ca-${process.pid}.crt`);
fs.writeFileSync(CA_FILE, tls.rootCertificates.find((pem) => Date.parse(new X509Certificate(pem).validTo) > Date.now()));
process.on("exit", () => fs.rmSync(CA_FILE, { force: true }));

const good = (extra = {}) => ({
  TEST_DB_CA_CERT: CA_FILE,
  TEST_PROJECT_REF: REF, CONFIRM_NOT_PRODUCTION: REF, TEST_SUPABASE_URL: `https://${REF}.supabase.co`,
  TEST_SERVICE_KEY: "sb_secret_FAKE41", TEST_ANON_KEY: "sb_publishable_FAKE42",
  TEST_DB_URL: `postgresql://postgres.${REF}:${PASSWORD}@aws-0-eu-west-1.pooler.supabase.com:5432/postgres`, ...extra,
});
const dbUrl = (user, host, rest = ":5432/postgres") => ({ TEST_DB_URL: `postgresql://${user}:${PASSWORD}@${host}${rest}` });

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "aivil-safety-"));
// Runs the real script with the given settings; resolves with its exit code and output.
const runScript = (settings, { args = ["--init"], env = {} } = {}) => new Promise((resolve) => {
  const dir = temp();
  const file = path.join(dir, "settings.env");
  fs.writeFileSync(file, Object.entries(settings).map(([k, v]) => `${k}=${v}`).join("\n"));
  const child = spawn(process.execPath, [SCRIPT, file, ...args], { cwd: LOCAL, env: { ...process.env, ...env } });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  child.on("close", (code) => { fs.rmSync(dir, { recursive: true, force: true }); resolve({ code, out }); });
});
const noPsql = { PGBIN: path.join(os.tmpdir(), "no-such-folder") };
const noSecrets = (out) => {
  for (const s of [PASSWORD, "sb_secret_FAKE41", "sb_publishable_FAKE42"]) assert.ok(!out.includes(s), `output contains ${s}:\n${out}`);
};

const BAD_TARGETS = {
  "unrelated host": dbUrl(`postgres.${REF}`, "db.attacker.invalid"),
  "lookalike pooler host": dbUrl(`postgres.${REF}`, "x.pooler.supabase.com.attacker.invalid"),
  "lookalike direct host": dbUrl("postgres", `db.${REF}.supabase.co.attacker.invalid`),
  "another project's direct host": dbUrl("postgres", `db.${OTHER}.supabase.co`),
  "another project's pooler user": dbUrl(`postgres.${OTHER}`, "aws-0-eu-west-1.pooler.supabase.com"),
  "pooler user that only ends in the ref": dbUrl(`someone.${REF}`, "aws-0-eu-west-1.pooler.supabase.com"),
  "database parameters": dbUrl(`postgres.${REF}`, "aws-0-eu-west-1.pooler.supabase.com", ":5432/postgres?host=attacker.invalid"),
  "another database name": dbUrl(`postgres.${REF}`, "aws-0-eu-west-1.pooler.supabase.com", ":5432/other"),
  "mismatched URL reference": { TEST_SUPABASE_URL: `https://${OTHER}.supabase.co` },
  "HTTP URL": { TEST_SUPABASE_URL: `http://${REF}.supabase.co` },
  "URL with a port": { TEST_SUPABASE_URL: `https://${REF}.supabase.co:8443` },
  "URL with a path": { TEST_SUPABASE_URL: `https://${REF}.supabase.co/x` },
  "confirmation for another project": { CONFIRM_NOT_PRODUCTION: OTHER },
  "confirmation that is not the reference": { CONFIRM_NOT_PRODUCTION: "yes" },
  "short reference": { TEST_PROJECT_REF: "abc", CONFIRM_NOT_PRODUCTION: "abc", TEST_SUPABASE_URL: "https://abc.supabase.co" },
  "self-test switch with a remote project": { SELF_TEST: "localhost" },
  "self-test with a remote API and local database": {
    SELF_TEST: "localhost", TEST_PROJECT_REF: "selftest", CONFIRM_NOT_PRODUCTION: "selftest",
    TEST_SUPABASE_URL: `http://${REF}.supabase.co`, ...dbUrl("postgres", "127.0.0.1"),
  },
  "self-test with a local API and remote database": {
    SELF_TEST: "localhost", TEST_PROJECT_REF: "selftest", CONFIRM_NOT_PRODUCTION: "selftest",
    TEST_SUPABASE_URL: "http://127.0.0.1:1", ...dbUrl("postgres", `db.${REF}.supabase.co`),
  },
};

const MALFORMED = {
  "unclosed bracket": { TEST_DB_URL: `postgresql://postgres:${PASSWORD}@[bad` },
  "space in host": { TEST_DB_URL: `postgresql://postgres:${PASSWORD}@ho st/postgres` },
  "no scheme": { TEST_DB_URL: `postgres:${PASSWORD}@@@` },
  "bad percent encoding": { TEST_DB_URL: `postgresql://postgres:${PASSWORD}%zz@db.${REF}.supabase.co/postgres` },
  "bad port": { TEST_DB_URL: `postgresql://postgres:${PASSWORD}@host:99999999/postgres` },
  "database URL pasted into the API URL": { TEST_SUPABASE_URL: `postgresql://postgres:${PASSWORD}@[bad` },
  "password pasted as the reference": { TEST_PROJECT_REF: PASSWORD, CONFIRM_NOT_PRODUCTION: PASSWORD },
};

const emptyDatabase = async () => {
  const db = new PGlite();
  await db.exec("create schema auth; create table auth.users (id int); create schema storage; create table storage.objects (id int);");
  return { db, problems: () => safety.emptinessProblems(async (sql) => (await db.query(sql)).rows) };
};

module.exports = [
  ["permitted Supabase hosts are accepted", async () => {
    for (const settings of [good(), good(dbUrl("postgres", `db.${REF}.supabase.co`)),
      good(dbUrl(`postgres.${REF}`, "aws-1-us-east-2.pooler.supabase.com", ":6543/postgres"))]) {
      const t = safety.validateTarget(settings);
      assert.equal(t.apiUrl, `https://${REF}.supabase.co`);
      assert.equal(t.selfTest, false);
    }
  }],
  ["every wrong target is refused before anything is run", async () => {
    // Control: an accepted target does try to start psql, so the check below means something.
    const control = await runScript(good(noPsql));
    // On a Node with the Windows crash, a remote target is refused one step earlier.
    assert.match(control.out, safety.crashingNode(process.version, process.platform) ? /can crash in the middle/ : /psql could not be started/);
    for (const [name, change] of Object.entries(BAD_TARGETS)) {
      const { code, out } = await runScript(good({ ...noPsql, ...change }));
      assert.equal(code, 2, `${name}:\n${out}`);
      assert.match(out, /^REFUSED /, name);
      assert.match(out, /Nothing was connected to/, name);
      assert.doesNotMatch(out, /psql/, name);
      noSecrets(out);
    }
  }],
  ["without a usable CA file there is no connection", async () => {
    const notCa = path.join(temp(), "x.crt");
    fs.writeFileSync(notCa, "not a certificate");
    for (const [value, expected] of [[undefined, /Missing TEST_DB_CA_CERT/], ["system", /full path/], ["ca.crt", /full path/],
      [path.join(os.tmpdir(), "no-such.crt"), /could not be read/], [notCa, /no unexpired CA/]]) {
      const settings = good({ ...noPsql, TEST_DB_CA_CERT: value });
      if (value === undefined) delete settings.TEST_DB_CA_CERT;
      const { code, out } = await runScript(settings);
      assert.equal(code, 2, out);
      assert.match(out, expected);
      assert.match(out, /Nothing was connected to/);
    }
    fs.rmSync(path.dirname(notCa), { recursive: true, force: true });
    assert.throws(() => safety.psqlEnv({}, { selfTest: false, db: { password: "p" } }), /cannot be verified/);
    for (const selfTest of [undefined, "yes", 1]) assert.throws(() => safety.psqlEnv({}, { selfTest, db: { password: "p" } }));
  }],
  ["--init is required", async () => {
    const { code, out } = await runScript(good(noPsql), { args: [] });
    assert.equal(code, 2);
    assert.match(out, /--init is required/);
  }],
  ["shell variables cannot turn on the self-test or supply settings", async () => {
    const env = { AIVIL_CHECK_SELFTEST: "1", TEST_DB_URL: "x", TEST_SERVICE_KEY: "x", SUPABASE_URL: "x", PGBIN: "x" };
    const settings = good(noPsql);
    delete settings.TEST_SERVICE_KEY;
    assert.match((await runScript(settings, { env })).out, /Missing TEST_SERVICE_KEY/);
    const remote = good({ ...noPsql, TEST_PROJECT_REF: "selftest", CONFIRM_NOT_PRODUCTION: "selftest", ...dbUrl("postgres", "127.0.0.1") });
    assert.equal((await runScript(remote, { env })).code, 2);
  }],
  ["settings that would weaken TLS or add a proxy are refused", async () => {
    for (const name of ["NODE_TLS_REJECT_UNAUTHORIZED", "NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS"]) {
      const { code, out } = await runScript(good(noPsql), { env: { [name]: "0" } });
      assert.equal(code, 2, out);
      assert.match(out, new RegExp(`Unset ${name}`));
    }
  }],
  ["malformed URLs never expose the password", async () => {
    for (const [name, change] of Object.entries(MALFORMED)) {
      const { code, out } = await runScript(good({ ...noPsql, ...change }));
      assert.equal(code, 2, `${name}:\n${out}`);
      noSecrets(out);
      assert.doesNotMatch(out, /node:internal|input:|\n\s+at /, name);
    }
    const dir = temp();
    const r = spawnSync(process.execPath, [SCRIPT, `postgresql://postgres:${PASSWORD}@h/postgres`, "--init"], { cwd: dir, encoding: "utf8" });
    noSecrets(r.stdout + r.stderr);
    assert.equal(r.status, 2);
    fs.rmSync(dir, { recursive: true, force: true });
  }],
  ["secrets of any length are redacted, longest first", async () => {
    const r = safety.makeRedactor();
    r.add("q", "se", "secret-token", "a.b*c", "", undefined);
    assert.equal(r.redact("q se secret-token a.b*c aXbbc"), "[secret] [secret] [secret] [secret] aXbbc");
  }],
  ["psql and the server inherit no redirecting variables", async () => {
    const polluted = {
      PATH: "p", SystemRoot: "s", PGHOST: "x", PGHOSTADDR: "x", PGSERVICE: "x", PGSERVICEFILE: "x", PGOPTIONS: "x", pgport: "1",
      SUPABASE_URL: "https://production.invalid", SUPABASE_SERVICE_KEY: "x", STRIPE_SECRET_KEY: "x", RESEND_API_KEY: "x", GIT_DIR: "x", NODE_OPTIONS: "x",
    };
    const env = safety.psqlEnv(polluted, { selfTest: false, caFile: CA_FILE, db: { password: "pw" } });
    assert.deepEqual(Object.keys(env).sort(), ["PATH", "PGCLIENTENCODING", "PGGSSENCMODE", "PGPASSWORD", "PGSSLMINPROTOCOLVERSION", "PGSSLMODE", "PGSSLROOTCERT", "SystemRoot"]);
    assert.equal(env.PGSSLMODE, "verify-full");

    const options = safety.serverOptions(polluted, { port: 1, apiUrl: "https://a.invalid", serviceKey: "k", signingSecret: "s" });
    try {
      assert.deepEqual(Object.keys(options.env).sort(), ["AIVIL_BIND_HOST", "AIVIL_SIGNING_SECRET", "NODE_PATH", "PATH", "PORT", "SUPABASE_SERVICE_KEY", "SUPABASE_URL", "SystemRoot"]);
      assert.equal(options.env.SUPABASE_URL, "https://a.invalid");
      assert.deepEqual(fs.readdirSync(options.cwd), []);
      assert.ok(!path.resolve(options.cwd).startsWith(path.resolve(ROOT)));
      // The server's own `require("dotenv").config()` finds nothing to load there.
      const loaded = spawnSync(process.execPath, ["-e", `const r = require(${JSON.stringify(require.resolve("dotenv"))}).config(); process.stdout.write(Object.keys(r.parsed || {}).length + " " + r.error?.code)`],
        { cwd: options.cwd, encoding: "utf8" });
      assert.equal(loaded.stdout, "0 ENOENT", loaded.stdout + loaded.stderr);
    } finally { fs.rmSync(options.cwd, { recursive: true, force: true }); }
  }],
  ["PGHOSTADDR cannot redirect psql", async () => {
    const psqlPath = path.join(PGBIN, "psql");
    const args = ["-X", "-w", "-h", "127.0.0.1", "-p", "1", "-U", "x", "-d", "x", "-c", "select 1"];
    const control = spawnSync(psqlPath, args, { encoding: "utf8", env: { ...process.env, PGHOSTADDR: "127.0.0.2" } });
    if (control.error) return console.log("        SKIPPED: psql is not installed");
    assert.match(control.stderr, /127\.0\.0\.2/, "control: psql obeys PGHOSTADDR when it is passed through");

    const { out } = await runScript({
      SELF_TEST: "localhost", TEST_PROJECT_REF: "selftest", CONFIRM_NOT_PRODUCTION: "selftest", PGBIN,
      TEST_SUPABASE_URL: "http://127.0.0.1:1", TEST_SERVICE_KEY: "k1", TEST_ANON_KEY: "k2",
      TEST_DB_URL: "postgresql://postgres:pw@127.0.0.1:1/postgres",
    }, { env: { PGHOSTADDR: "127.0.0.2", PGSERVICE: "no-such-service" } });
    assert.match(out, /"127\.0\.0\.1", port 1/, out);
    assert.doesNotMatch(out, /127\.0\.0\.2|no-such-service/);
  }],
  ["only PostgreSQL's 42501 counts as a refusal", async () => {
    const c = safety.classifyDenial;
    assert.equal(c(401, '{"code":"42501"}'), "denied");
    assert.equal(c(403, '{"code":"42501"}'), "denied");
    assert.equal(c(200, "[]"), "allowed");
    for (const [status, text] of [[404, '{"code":"PGRST202"}'], [404, '{"code":"42501"}'], [404, ""], [401, '{"message":"Invalid API key"}'],
      [403, "<html>"], [500, '{"code":"XX000"}'], [429, "{}"]]) {
      assert.equal(c(status, text), "unverified", `${status} ${text}`);
    }
  }],
  ["only an empty database is accepted", async () => {
    assert.deepEqual(await (await emptyDatabase()).problems(), []);
    for (const [sql, expected] of [
      ["create table public.orders (id int)", /relation orders/], ["create view public.v as select 1", /relation v/],
      ["create function public.f() returns int language sql as 'select 1'", /function f/], ["create type public.mood as enum ('a')", /type mood/],
      ["create sequence public.s", /relation s/], ["insert into auth.users values (1)", /auth\.users has 1 user/],
      ["insert into storage.objects values (1)", /storage\.objects has 1 stored file/], ["drop table auth.users", /auth\.users is missing/],
    ]) {
      const { db, problems } = await emptyDatabase();
      await db.exec(sql);
      assert.match((await problems()).join("; "), expected, sql);
    }
  }],
];

// The whole script against the stand-in on a real PostgreSQL (psql needs one).
if (process.env.AIVIL_TEST_PG) {
  const standIn = async () => {
    const s = await require("../fake-supabase").start("sb_secret_FAKE41");
    await s.db.exec(`do $$ declare r text; begin foreach r in array array['anon','authenticated','service_role'] loop
      if not exists (select 1 from pg_roles where rolname = r) then execute format('create role %I bypassrls', r); end if; end loop; end $$;
      drop schema public cascade; create schema public;
      create schema auth; create table auth.users (id int); create schema storage; create table storage.objects (id int);`);
    const settings = {
      SELF_TEST: "localhost", TEST_PROJECT_REF: "selftest", CONFIRM_NOT_PRODUCTION: "selftest", PGBIN,
      TEST_SUPABASE_URL: s.url, TEST_SERVICE_KEY: "sb_secret_FAKE41", TEST_ANON_KEY: "sb_publishable_FAKE42",
      TEST_DB_URL: `postgresql://postgres:${PASSWORD}@127.0.0.1:${process.env.AIVIL_TEST_PG}/${s.db.database}`,
    };
    return { s, settings };
  };
  module.exports.push(
    ["a database that is not empty is left untouched", async () => {
      const { s, settings } = await standIn();
      try {
        await s.db.exec("insert into auth.users values (1); insert into storage.objects values (1); create table public.orders (id int);");
        const { code, out } = await runScript(settings);
        assert.equal(code, 2, out);
        for (const expected of [/relation orders/, /auth\.users has 1/, /storage\.objects has 1/, /Nothing was written/]) assert.match(out, expected);
        const tables = (await s.db.query("select count(*)::int as n from pg_tables where schemaname = 'public'")).rows[0].n;
        assert.equal(tables, 1);
      } finally { s.close(); }
    }],
    ["a full run passes with a polluted shell, warns, and prints no secrets", async () => {
      const { s, settings } = await standIn();
      try {
        const env = { PGHOSTADDR: "127.0.0.2", PGDATABASE: "other", SUPABASE_URL: "https://production.invalid", GIT_DIR: "nowhere" };
        const { code, out } = await runScript(settings, { env });
        assert.equal(code, 0, out);
        assert.match(out, /13 passed|\b\d+ passed, 0 failed, 0 unverified/);
        assert.equal(out.match(/audit records REMAIN/g).length, 2);
        assert.equal(out.match(/interrupted, test triggers/g).length, 2);
        noSecrets(out);
        assert.match(out, /RUN STATE: COMPLETED/);
        assert.match(out, /completed  migration applies\n/);
        assert.ok((await s.db.query("select count(*)::int as n from audit_log")).rows[0].n > 0, "audit records were deleted");
        const again = await runScript(settings);
        assert.equal(again.code, 2, again.out);
        assert.match(again.out, /not empty/);
        console.log(out.split("\n").filter((l) => /passed, /.test(l)).map((l) => `        harness: ${l}`).join("\n"));
      } finally { s.close(); }
    }],
    ["a fresh run installs from the current schema.sql alone", async () => {
      const { s, settings } = await standIn();
      try {
        const { code, out } = await runScript(settings, { args: ["--init", "--fresh"] });
        assert.equal(code, 0, out);
        assert.match(out, /completed  create everything from the current schema\.sql\n/);
        assert.match(out, /PASS  schema\.sql alone lets service_role use every table/);
        assert.match(out, /PASS  row level security is on for every table/);
        assert.match(out, /PASS  50 concurrent \$45 requests/);
        assert.doesNotMatch(out, /migration applies|as they were before/);
        assert.match(out, /RUN STATE: COMPLETED/);
        noSecrets(out);
        console.log(out.split("\n").filter((l) => /passed, /.test(l)).map((l) => `        fresh harness: ${l}`).join("\n"));
      } finally { s.close(); }
    }],
  );
}
