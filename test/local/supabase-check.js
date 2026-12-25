// Validates migration 001 and the running server against a real Supabase TEST
// project. It writes test users, agents and audit records that stay there
// (audit_log is append-only), so never point it at anything you care about.
//
//   node supabase-check.js [settings-file] --init [--fresh]
//
// --init is required: the project must be empty. By default the tables are first
// created as they were before record_audit, then upgraded by the migration. With
// --fresh the current schema.sql is run on its own, as on a new installation.
// The settings file (default
// ~/.aivil-supabase-test.env, keep it outside the repository) needs:
//   TEST_PROJECT_REF=          the project's 20-character reference
//   CONFIRM_NOT_PRODUCTION=    the same reference again
//   TEST_SUPABASE_URL=         https://<ref>.supabase.co
//   TEST_SERVICE_KEY=          service role / secret key
//   TEST_ANON_KEY=             anon / publishable key
//   TEST_DB_URL=               Connect -> "Session pooler" or direct connection string
//   TEST_DB_CA_CERT=           full path of the project's database CA certificate
//   PGBIN=                     optional: the folder holding psql
// Shell variables are not read for any of these. Read SUPABASE-TEST.md first.
const { spawn, execFileSync } = require("child_process");
const assert = require("assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const safety = require("./check-safety");

const ROOT = path.join(__dirname, "..", "..");
// The last commit before record_audit existed: what the migration upgrades from.
const BEFORE_RECORD_AUDIT = "c92354f2caac5a5affefd64cd7d5ea144b50e7a7";
const redactor = safety.makeRedactor();
const say = (text) => console.log(redactor.redact(text));

const LEFTOVERS = "Test users, agents, policies and audit records REMAIN in this project. Nothing deletes them.";
const INTERRUPTED = "If a run is interrupted, test triggers and functions named aivil_check* may also be left behind.";

let target, PSQL, trustedRoots, recordFile;

// NOT_STARTED       nothing was connected to
// PREFLIGHT_FAILED  connected, nothing written
// PARTIALLY_APPLIED writing began and the run did not finish
// COMPLETED         every stage ran
let state = "NOT_STARTED";
const stages = [];
// Kept beside the settings file, so a run that dies still leaves a record. It
// holds no secrets. Replaced in one step, so it is never half written.
const save = () => {
  fs.writeFileSync(`${recordFile}.tmp`, JSON.stringify({ project: target.ref, state, stages, updated: new Date().toISOString() }, null, 2));
  fs.renameSync(`${recordFile}.tmp`, recordFile);
};
// Recorded before it runs: a stage that started may have written.
const stage = async (name, fn) => {
  const entry = { name, status: "started" };
  state = "PARTIALLY_APPLIED";
  stages.push(entry);
  save();
  try { const out = await fn(); entry.status = "completed"; return out; }
  catch (e) { entry.status = "failed"; throw e; }
  finally { save(); }
};
const report = () => say(`\nRUN STATE: ${state}${stages.map((s) => `\n  ${s.status.padEnd(9)}  ${s.name}`).join("")}`);
const psql = (sql) => new Promise((resolve, reject) => {
  const child = spawn(PSQL, ["-X", "-q", "-A", "-t", "-w", "-v", "ON_ERROR_STOP=1", "-h", target.db.host, "-p", target.db.port,
    "-U", target.db.user, "-d", target.db.database], { env: safety.psqlEnv(process.env, target) });
  let out = "", err = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
  child.on("error", (e) => reject(new Error(`psql could not be started (${e.code})`)));
  child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(redactor.redact(err.trim())))));
  child.stdin.on("error", () => {});
  child.stdin.end(sql);
});
const query = async (sql) => JSON.parse(await psql(`select coalesce(json_agg(q), '[]') from (${sql}) q`));

let passed = 0, failed = 0, unverified = 0;
class Unverified extends Error {}
// The first failure ends the run: nothing further is sent to a project that misbehaves.
class Stop extends Error {}
const check = async (name, fn) => {
  try { const note = await stage(name, fn); passed++; say(`PASS  ${name}${note ? `  (${note})` : ""}`); }
  catch (e) {
    if (e instanceof Unverified) { unverified++; say(`UNVERIFIED  ${name}\n      ${e.message}`); return; }
    failed++;
    const cause = e.cause ? ` (${e.cause.code || e.cause.message})` : "";
    say(`FAIL  ${name}\n      ${String(e.message).split("\n").join("\n      ")}${cause}`);
    say("STOPPED at the first failure. The remaining checks did not run.");
    throw new Stop();
  }
};

const SIGNATURE = "public.record_audit(uuid,text,jsonb,numeric,jsonb,timestamptz,jsonb)";
const ROTATE_SIGNATURE = "public.rotate_agent_key(uuid,text,uuid,text,text)";
const ROTATE_ADMIN_SIGNATURE = "public.rotate_admin_key(uuid,uuid,text,text)";
const TABLES = ["developers", "api_keys", "agents", "audit_log", "policy_history"];
const APPROVAL_TABLES = ["approval_requests", "approval_events"];
// Everything migration 006 adds that the API roles must not be able to call.
const APPROVAL_FUNCTIONS = [
  "public.approval_event(uuid,text,text,text,jsonb)", "public.approval_held(text,uuid)", "public.expire_approvals(uuid)",
  "public.decide_approval(uuid,uuid,boolean)", "public.claim_approval(uuid,text,uuid,uuid,text,text,numeric,text)",
  "public.report_execution(uuid,text,uuid,uuid,text,text)",
];

// Counts only; no row contents.
const finalState = async () => {
  const counts = await query(`select ${[...[...TABLES, ...APPROVAL_TABLES].map((t) => `public.${t}`), "auth.users", "storage.objects"]
    .map((t) => `to_regclass('${t}') is not null as "has ${t}"`).join(", ")}`);
  const state = {};
  for (const [key, present] of Object.entries(counts[0])) {
    const table = key.slice(4);
    state[table] = present ? (await query(`select count(*)::int as n from ${table}`))[0].n : "missing";
  }
  const [{ n }] = await query("select count(*)::int as n from pg_trigger where tgname = 'aivil_check'");
  say(`Final state (row counts): ${JSON.stringify(state)}\nTest triggers left: ${n}`);
};

// Everything here runs before the first connection.
function configure() {
  const args = process.argv.slice(2);
  if (!args.includes("--init")) throw new safety.Refusal("--init is required: this check only runs on an empty project");
  const file = args.find((a) => !a.startsWith("--")) || path.join(os.homedir(), ".aivil-supabase-test.env");
  const cfg = safety.readSettings(file);
  redactor.add(cfg.TEST_SERVICE_KEY, cfg.TEST_ANON_KEY, cfg.TEST_DB_URL);
  target = safety.validateTarget(cfg);
  redactor.add(target.db.password, encodeURIComponent(target.db.password), new URL(cfg.TEST_DB_URL).password);
  // These would change how this process verifies or routes its own requests.
  for (const k of ["NODE_TLS_REJECT_UNAUTHORIZED", "NODE_USE_ENV_PROXY", "NODE_EXTRA_CA_CERTS"]) {
    if (process.env[k] !== undefined) throw new safety.Refusal(`Unset ${k} before running this check`);
  }
  if (/use-env-proxy/.test(`${process.env.NODE_OPTIONS} ${process.execArgv}`)) throw new safety.Refusal("Remove --use-env-proxy before running this check");
  // NODE_USE_SYSTEM_CA and similar would widen what this process trusts.
  trustedRoots = safety.pinHttpsTrust();
  PSQL = path.join(cfg.PGBIN || "C:/Program Files/PostgreSQL/19/bin", "psql");
  if (!target.selfTest && safety.crashingNode(process.version, process.platform)) {
    throw new safety.Refusal(`Node ${process.version} on Windows can crash in the middle of a run (nodejs/node#63620). Use Node 24.16.0 or newer.`);
  }
  // A project that has been written to is never run against again.
  recordFile = path.join(path.dirname(path.resolve(file)), `.aivil-run-${target.ref}.json`);
  if (fs.existsSync(recordFile)) {
    let previous;
    try { previous = JSON.parse(fs.readFileSync(recordFile, "utf8")).state; } catch { previous = "unreadable"; }
    if (previous !== "PREFLIGHT_FAILED") {
      throw new safety.Refusal(`An earlier run on this project is recorded as ${previous} in ${path.basename(recordFile)}, next to the settings file. Use a new project.`);
    }
  }
  return cfg;
}

async function main(cfg) {
  say(`Project ${target.ref}${target.selfTest ? " (local self-test)" : ""}`);
  say(`WARNING  ${LEFTOVERS}\nWARNING  ${INTERRUPTED}`);
  say(target.selfTest ? "Database TLS: off (self-test on 127.0.0.1 only)" : "Database TLS: verify-full against TEST_DB_CA_CERT");
  say(`API TLS: certificate and host name verified against Node's ${trustedRoots} bundled root certificates`);

  // Everything up to the first stage() only reads.
  state = "PREFLIGHT_FAILED";
  save();
  const missingRights = await safety.databaseProblems(query);
  if (missingRights.length) throw new safety.Refusal(`The database cannot be used:\n  - ${missingRights.join("\n  - ")}`);
  const problems = await safety.emptinessProblems(query);
  if (problems.length) throw new safety.Refusal(`This project is not empty:\n  - ${problems.join("\n  - ")}`);
  say("The project is empty now. That cannot show it is new or unimportant; CONFIRM_NOT_PRODUCTION is your word for that.");
  say(`Server: ${(await query("select version() as v"))[0].v}`);

  await safety.verifyApiKeys(target.apiUrl, cfg.TEST_SERVICE_KEY, cfg.TEST_ANON_KEY);
  say("PASS  both API keys were accepted, each for its own role");
  passed++;
  const fresh = process.argv.includes("--fresh");
  const schema = fresh
    ? fs.readFileSync(path.join(ROOT, "schema.sql"), "utf8")
    : execFileSync("git", ["show", `${BEFORE_RECORD_AUDIT}:schema.sql`], { cwd: ROOT, encoding: "utf8", env: safety.baseEnv(process.env) });
  const migration = fs.readFileSync(path.join(ROOT, "migrations", "001_record_audit.sql"), "utf8");
  const keyMigration = fs.readFileSync(path.join(ROOT, "migrations", "002_agent_keys.sql"), "utf8");
  const adminMigration = fs.readFileSync(path.join(ROOT, "migrations", "003_admin_key_rotation.sql"), "utf8");
  const signoffMigration = fs.readFileSync(path.join(ROOT, "migrations", "005_signoff_at_threshold.sql"), "utf8");
  const approvalsMigration = fs.readFileSync(path.join(ROOT, "migrations", "006_approvals.sql"), "utf8");
  const webhookMigration = fs.readFileSync(path.join(ROOT, "migrations", "004_webhook_secret.sql"), "utf8");

  // The server is started and its address checked before anything is written.
  const port = 4800 + crypto.randomInt(100);
  let log = "";
  const signingSecret = crypto.randomBytes(32).toString("hex");
  redactor.add(signingSecret);
  const options = safety.serverOptions(process.env, { port, apiUrl: target.apiUrl, serviceKey: cfg.TEST_SERVICE_KEY, signingSecret });
  const server = spawn(process.execPath, [path.join(ROOT, "server-final.js")], options);
  const closed = new Promise((resolve) => server.on("close", resolve));
  server.stdout.on("data", (d) => (log += d));
  server.stderr.on("data", (d) => (log += d));
  const drop = () => psql(`drop trigger if exists aivil_check on public.audit_log; drop trigger if exists aivil_check on public.agents;
    drop function if exists public.aivil_check_fail(); drop function if exists public.aivil_check_slow();`);

  let finished = false;
  try {
    for (let i = 0; !log.includes("running on port"); i++) {
      if (i > 150 || server.exitCode !== null) {
        say(log);
        throw new safety.Refusal("The test server did not start");
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    // Asked of the operating system, not of the server.
    let bound;
    try { bound = safety.requireLoopbackOnly(safety.listeningAddresses(server.pid), port); }
    catch (e) { throw new safety.Refusal(e.message); }
    passed++;
    say(`PASS  test server listens only on ${bound}`);

  const created = fresh ? "create everything from the current schema.sql" : "create the tables as they were before this change";
  await stage(created, () => psql(schema));
  say(`Done: ${created}.`);
  const missing = (await query(`select t from unnest(array['${TABLES.join("','")}']) t where not has_table_privilege('service_role', 'public.' || t, 'select,insert,update')`)).map((r) => r.t);
  if (fresh) {
    // A new installation gets no help: schema.sql has to do all of it.
    await check("schema.sql alone lets service_role use every table", async () => assert.deepEqual(missing, []));
    await check("row level security is on for every table", async () => {
      const off = await query(`select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity`);
      assert.deepEqual(off, []);
    });
  } else {
    if (missing.length) {
      await stage("grant the tables to service_role", () => psql(`grant usage on schema public to service_role; grant select, insert, update, delete on ${TABLES.join(", ")} to service_role;`));
      say(`NOTE  this project did not grant new tables to service_role; granted them on: ${missing.join(", ")}`);
    }
    await check("migration applies", () => psql(migration).then(() => ""));
    await check("migration applies a second time", () => psql(migration).then(() => ""));
    await check("agent key migration applies", () => psql(keyMigration).then(() => ""));
    await check("agent key migration applies a second time", () => psql(keyMigration).then(() => ""));
    await check("admin key migration applies", () => psql(adminMigration).then(() => ""));
    await check("admin key migration applies a second time", () => psql(adminMigration).then(() => ""));
    await check("webhook migration applies", () => psql(webhookMigration).then(() => ""));
    await check("webhook migration applies a second time", () => psql(webhookMigration).then(() => ""));
    await check("sign-off migration applies", () => psql(signoffMigration).then(() => ""));
    await check("sign-off migration applies a second time", () => psql(signoffMigration).then(() => ""));
    await check("approvals migration applies", () => psql(approvalsMigration).then(() => ""));
    await check("approvals migration applies a second time", () => psql(approvalsMigration).then(() => ""));
  }

  await check("function security settings and EXECUTE permissions", async () => {
    const [fn] = await query(`select prosecdef as security_definer, proconfig as settings, proacl::text as acl,
      (select count(*)::int from aclexplode(proacl) where grantee = 0) as public_grants,
      has_function_privilege('anon', '${SIGNATURE}', 'execute') as anon,
      has_function_privilege('authenticated', '${SIGNATURE}', 'execute') as authenticated,
      has_function_privilege('service_role', '${SIGNATURE}', 'execute') as service_role
      from pg_proc where proname = 'record_audit' and pronamespace = 'public'::regnamespace`);
    say(`      ${JSON.stringify(fn)}`);
    assert.equal(fn.security_definer, false);
    assert.deepEqual(fn.settings, ["search_path=public, pg_temp"]);
    assert.deepEqual([fn.public_grants, fn.anon, fn.authenticated, fn.service_role], [0, false, false, true]);
  });

  await check("only service_role may rotate keys", async () => {
    for (const [name, signature] of [["rotate_agent_key", ROTATE_SIGNATURE], ["rotate_admin_key", ROTATE_ADMIN_SIGNATURE]]) {
      const [fn] = await query(`select prosecdef as security_definer,
        has_function_privilege('anon', '${signature}', 'execute') as anon,
        has_function_privilege('authenticated', '${signature}', 'execute') as authenticated,
        has_function_privilege('service_role', '${signature}', 'execute') as service_role
        from pg_proc where proname = '${name}' and pronamespace = 'public'::regnamespace`);
      assert.deepEqual([fn.security_definer, fn.anon, fn.authenticated, fn.service_role], [false, false, false, true], name);
    }
  });

    const call = async (method, route, key, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${route}`, {
        method,
        headers: { "Content-Type": "application/json", ...(key && { Authorization: `Bearer ${key}` }) },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120000),
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not JSON */ }
      return { status: res.status, body: json, text };
    };
    const developer = async () => {
      const email = `${crypto.randomBytes(6).toString("hex")}@aivil-check.test`;
      const password = crypto.randomBytes(18).toString("base64url");
      redactor.add(password);
      const r = await call("POST", "/auth/register", null, { email });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.body.api_key, undefined, "sign-up returned an API key");
      const [{ id }] = await query(`select id from public.developers where email = '${email}'`);
      // Nobody reads mail here, so ask for the same kind of link with the service key
      // and open it. This also shows that the server accepts a real recovery session.
      const { createClient } = require("@supabase/supabase-js");
      const client = () => createClient(target.apiUrl, cfg.TEST_SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
      const link = await client().auth.admin.generateLink({ type: "recovery", email });
      assert.ifError(link.error);
      const opened = await client().auth.verifyOtp({ type: "recovery", token_hash: link.data.properties.hashed_token });
      assert.ifError(opened.error);
      redactor.add(opened.data.session.access_token);
      redactor.add(opened.data.session.refresh_token);
      const set = await call("POST", "/auth/update-password", null, { token: opened.data.session.access_token, password });
      assert.equal(set.status, 200, set.text);
      const login = await call("POST", "/auth/login", null, { email, password });
      redactor.add(login.body?.token);
      assert.equal(login.status, 200, login.text);
      const made = await call("POST", "/account/keys", login.body.token, { password });
      redactor.add(made.body?.api_key);
      assert.equal(made.status, 200, made.text);
      return { email, password, id, key: made.body.api_key };
    };
    const agent = async (dev) => {
      const r = await call("POST", "/agents", dev.key, {
        name: "Check", role: "r", owner: "o",
        policy: { spending_limit: 100, requires_human_signoff_over: 100, rogue_detection: "manual" },
      });
      assert.equal(r.status, 200, r.text);
      return r.body.agent.id;
    };
    let a, b, main_, flood45, flood33, other;
    await stage("create test accounts and agents", async () => {
      a = await developer(); b = await developer();
      main_ = await agent(a); flood45 = await agent(a); flood33 = await agent(b); other = await agent(b);
    });

    const state = async (id) => ({
      agent: (await query(`select * from public.agents where id = '${id}'`))[0],
      logs: await query(`select * from public.audit_log where agent_id = '${id}' order by created_at, id`),
    });
    const consistent = async (id) => {
      const { agent: row, logs } = await state(id);
      const of = (v) => logs.filter((l) => l.verdict === v);
      const paid = of("APPROVED").reduce((sum, l) => sum + Math.round(Number(l.action_amount) * 100), 0) / 100;
      assert.deepEqual(
        [Number(row.spent_today), Number(row.spent_lifetime), row.approved_count, row.escalated_count, row.blocked_count],
        [paid, paid, of("APPROVED").length, of("ESCALATE").length, of("BLOCKED").length], "agent totals disagree with the audit log");
      assert.ok(paid <= 100, `spent ${paid} of 100`);
      return { logs, paid };
    };
    // One key per flood, to stay inside the audit rate limit of 100 a minute.
    const spend = (id, amount, key = id === flood33 ? b.key : a.key) => call("POST", `/agents/${id}/audit`, key, { action: { type: "purchase", amount } });
    const matches = (r, logs) => {
      const row = logs.find((l) => l.id === r.body.verdict.audit_id);
      assert.deepEqual([row?.verdict, row?.reason, row?.signature], [r.body.verdict.status, r.body.verdict.reason, r.body.verdict.signature]);
    };

    await check("valid financial request is approved and recorded", async () => {
      const r = await spend(main_, 30);
      assert.equal(r.body?.verdict?.status, "APPROVED", r.text);
      const { logs, paid } = await consistent(main_);
      matches(r, logs); assert.equal(paid, 30);
    });
    await check("request over the limit is blocked and adds no spend", async () => {
      const r = await spend(main_, 90);
      assert.equal(r.body?.verdict?.status, "BLOCKED", r.text);
      assert.ok(r.body.verdict.flags.includes("EXCEEDS_DAILY_LIMIT"));
      const { logs, paid } = await consistent(main_);
      matches(r, logs); assert.equal(paid, 30);
    });
    await check("missing, malformed, negative and string amounts are refused", async () => {
      const unchanged = JSON.stringify(await state(main_));
      const bodies = [{ type: "purchase" }, { type: "purchase", amount: null }, { type: "purchase", amount: -1 },
        { type: "purchase", amount: "10" }, { type: "purchase", amount: [10] }, { type: "purchase", amount: 1.005 },
        { type: "purchase", amount_usd: 10 }, {}];
      for (const action of bodies) {
        const r = await call("POST", `/agents/${main_}/audit`, a.key, { action });
        assert.equal(r.status, 400, `${JSON.stringify(action)}: ${r.status} ${r.text}`);
      }
      assert.equal(JSON.stringify(await state(main_)), unchanged);
      return `${bodies.length} requests`;
    });

    const injected = (name, event, table, column) => check(name, async () => {
      const unchanged = JSON.stringify(await state(main_));
      await psql(`create or replace function public.aivil_check_fail() returns trigger language plpgsql as 'begin raise exception ''injected failure''; end';
        create trigger aivil_check before ${event} on public.${table} for each row when (new.${column} = '${main_}') execute function public.aivil_check_fail();`);
      try {
        const r = await spend(main_, 10);
        assert.equal(r.status, 503, r.text);
        assert.equal(r.body.verdict, undefined);
        assert.doesNotMatch(r.text, /APPROVED|injected/);
      } finally { await drop(); }
      assert.equal(JSON.stringify(await state(main_)), unchanged, "a failed transaction left something behind");
      assert.match(log, /injected failure/, "the server did not log the database error");
    });
    await injected("a failed audit insert leaves no record and no spend", "insert", "audit_log", "agent_id");
    await injected("a failed spending update leaves no record and no spend", "update", "agents", "id");

    for (const [id, amount, expected] of [[flood45, 45, 2], [flood33, 3.3, 30]]) {
      await check(`50 concurrent $${amount} requests on a $100 limit approve exactly ${expected}`, async () => {
        // A short pause inside each transaction so that they overlap.
        await psql(`create or replace function public.aivil_check_slow() returns trigger language plpgsql as 'begin perform pg_sleep(0.05); return new; end';
          create trigger aivil_check before insert on public.audit_log for each row when (new.agent_id = '${id}') execute function public.aivil_check_slow();`);
        let results;
        try { results = await Promise.all(Array.from({ length: 50 }, () => spend(id, amount))); }
        finally { await drop(); }
        const tally = {};
        for (const r of results) { const k = r.body?.verdict?.status || r.status; tally[k] = (tally[k] || 0) + 1; }
        assert.equal(tally.APPROVED, expected, JSON.stringify(tally));
        const { logs, paid } = await consistent(id);
        assert.equal(logs.length, 50, `only ${logs.length} of 50 were recorded: ${JSON.stringify(tally)}`);
        results.forEach((r) => matches(r, logs));
        return `${JSON.stringify(tally)}, spent $${paid}`;
      });
    }

    await check("another developer's key cannot read or change the agent", async () => {
      const unchanged = JSON.stringify(await state(main_));
      for (const [method, route, body] of [
        ["POST", `/agents/${main_}/audit`, { action: { type: "purchase", amount: 1 } }],
        ["GET", `/agents/${main_}`], ["PATCH", `/agents/${main_}/policy`, { policy: { spending_limit: 1000000 } }],
        ["POST", `/agents/${main_}/reactivate`, {}], ["POST", `/agents/${main_}/retire`, {}],
      ]) {
        const r = await call(method, route, b.key, body);
        assert.equal(r.status, 404, `${method} ${route}: ${r.status} ${r.text}`);
      }
      await call("POST", `/agents/${main_}/suspend`, b.key, {});
      const history = await call("GET", `/agents/${main_}/audit`, b.key);
      assert.equal(history.body?.logs?.length || 0, 0, history.text);
      const list = await call("GET", "/agents", b.key);
      assert.deepEqual(list.body.agents.map((x) => x.id).sort(), [flood33, other].sort());
      assert.equal(JSON.stringify(await state(main_)), unchanged);
    });
    await check("record_audit refuses a developer who does not own the agent", async () => {
      const [{ r }] = await query(`select public.record_audit('${b.id}', '${main_}', '{}', 1, '{}', now(), '{}') as r`);
      assert.equal(r.result, "not_found");
    });

    let agentKey;
    await check("an agent key audits and reads only its own agent", async () => {
      const made = await call("POST", `/agents/${other}/keys`, b.key, { name: "check" });
      redactor.add(made.body?.api_key);
      assert.equal(made.status, 200, made.text);
      agentKey = { id: made.body.key.id, secret: made.body.api_key };
      const own = await call("POST", `/agents/${other}/audit`, agentKey.secret, { action: { type: "search" } });
      assert.equal(own.body?.verdict?.status, "APPROVED", own.text);
      assert.equal((await call("GET", `/agents/${other}`, agentKey.secret)).status, 200);
      const unchanged = JSON.stringify(await state(flood33));
      for (const [method, route, body] of [
        ["POST", `/agents/${flood33}/audit`, { action: { type: "search" } }], ["GET", `/agents/${flood33}`],
        ["GET", "/agents"], ["PATCH", `/agents/${other}/policy`, { policy: { spending_limit: 1000000 } }],
        ["POST", `/agents/${other}/suspend`, {}], ["POST", `/agents/${other}/reactivate`, {}],
        ["POST", `/agents/${other}/keys`, {}],
      ]) {
        const r = await call(method, route, agentKey.secret, body);
        assert.equal(r.status, 403, `${method} ${route}: ${r.text}`);
      }
      assert.equal(JSON.stringify(await state(flood33)), unchanged);
    });
    await check("rotating and revoking an agent key stops the old key at once", async () => {
      const next = await call("POST", `/agents/${other}/keys/${agentKey.id}/rotate`, b.key, {});
      redactor.add(next.body?.api_key);
      assert.equal(next.status, 200, next.text);
      assert.equal((await call("GET", `/agents/${other}`, agentKey.secret)).status, 401);
      assert.equal((await call("GET", `/agents/${other}`, next.body.api_key)).status, 200);
      assert.equal((await call("POST", `/agents/${other}/keys/${next.body.key.id}/revoke`, b.key, {})).status, 200);
      assert.equal((await call("GET", `/agents/${other}`, next.body.api_key)).status, 401);
    });

    await check("admin keys are managed only with the owner's login and password", async () => {
      const login = await call("POST", "/auth/login", null, { email: b.email, password: b.password });
      redactor.add(login.body?.token);
      assert.equal(login.status, 200, login.text);
      const session = login.body.token;
      assert.equal((await call("GET", "/account/keys", b.key)).status, 403);
      assert.equal((await call("POST", "/account/keys", session, { password: "wrong-password" })).status, 403);
      const made = await call("POST", "/account/keys", session, { password: b.password, name: "check" });
      redactor.add(made.body?.api_key);
      assert.equal(made.status, 200, made.text);
      const next = await call("POST", `/account/keys/${made.body.key.id}/rotate`, session, { password: b.password });
      redactor.add(next.body?.api_key);
      assert.equal(next.status, 200, next.text);
      assert.equal((await call("GET", "/agents", made.body.api_key)).status, 401);
      assert.equal((await call("GET", "/agents", next.body.api_key)).status, 200);
      assert.equal((await call("POST", `/account/keys/${next.body.key.id}/revoke`, session, { password: b.password })).status, 200);
      assert.equal((await call("GET", "/agents", next.body.api_key)).status, 401);
    });

    // Migrations 005 and 006: the threshold, and a person's approval.
    await check("only service_role may use the approval functions and tables", async () => {
      for (const signature of APPROVAL_FUNCTIONS) {
        const [fn] = await query(`select has_function_privilege('anon', '${signature}', 'execute') as anon,
          has_function_privilege('authenticated', '${signature}', 'execute') as authenticated,
          has_function_privilege('service_role', '${signature}', 'execute') as service_role`);
        assert.deepEqual([fn.anon, fn.authenticated, fn.service_role], [false, false, true], signature);
      }
      for (const table of APPROVAL_TABLES) {
        const [t] = await query(`select relrowsecurity as rls, has_table_privilege('anon', oid, 'select,insert,update,delete') as anon,
          has_table_privilege('authenticated', oid, 'select,insert,update,delete') as authenticated,
          has_table_privilege('service_role', oid, 'delete,truncate') as service_can_erase
          from pg_class where oid = 'public.${table}'::regclass`);
        assert.deepEqual([t.rls, t.anon, t.authenticated, t.service_can_erase], [true, false, false, false], table);
      }
    });

    const action = (amount, description) => ({ type: "purchase", amount, domain: "vendor.com", description });
    let approver, session, askKey, askKeyId, requestId;
    const claim = (id, sent) => call("POST", `/agents/${approver}/approvals/${id}/claim`, askKey, { action: sent });
    const approve = (id, password = a.password, who = session) => call("POST", `/approvals/${id}/approve`, who, { password });
    const escalate = async (sent) => {
      const r = await call("POST", `/agents/${approver}/audit`, askKey, { action: sent });
      assert.equal(r.body?.verdict?.status, "ESCALATE", r.text);
      assert.ok(r.body.verdict.approval_id, `no approval_id: ${r.text}`);
      return r.body.verdict.approval_id;
    };
    const spentBy = async (id) => Number((await state(id)).agent.spent_today);

    await check("an amount at the sign-off threshold is escalated and creates a request", async () => {
      const made = await call("POST", "/agents", a.key, {
        name: "Approver", role: "r", owner: "o",
        policy: { spending_limit: 100, requires_human_signoff_over: 50, rogue_detection: "manual" },
      });
      assert.equal(made.status, 200, made.text);
      approver = made.body.agent.id;
      const key = await call("POST", `/agents/${approver}/keys`, a.key, { name: "check" });
      redactor.add(key.body?.api_key);
      assert.equal(key.status, 200, key.text);
      [askKey, askKeyId] = [key.body.api_key, key.body.key.id];
      requestId = await escalate(action(50, "Chairs"));
      assert.equal(await spentBy(approver), 0);
    });
    await check("only the signed-in owner with the password can approve", async () => {
      const login = await call("POST", "/auth/login", null, { email: a.email, password: a.password });
      redactor.add(login.body?.token);
      assert.equal(login.status, 200, login.text);
      session = login.body.token;
      assert.equal((await claim(requestId, action(50, "Chairs"))).body?.code, "NOT_APPROVED");
      for (const key of [a.key, askKey]) assert.equal((await approve(requestId, a.password, key)).status, 403);
      assert.equal((await approve(requestId, "wrong-password")).status, 403);
      const ok = await approve(requestId);
      assert.equal(ok.body?.status, "approved", ok.text);
    });
    await check("an altered action cannot use the approval", async () => {
      const r = await claim(requestId, action(60, "Chairs"));
      assert.equal(r.body?.code, "MISMATCH", r.text);
      assert.equal(await spentBy(approver), 0);
    });
    await check("20 concurrent claims of one approval succeed exactly once", async () => {
      await psql(`create or replace function public.aivil_check_slow() returns trigger language plpgsql as 'begin perform pg_sleep(0.1); return new; end';
        create trigger aivil_check before update on public.agents for each row when (new.id = '${approver}') execute function public.aivil_check_slow();`);
      let results;
      try { results = await Promise.all(Array.from({ length: 20 }, () => claim(requestId, action(50, "Chairs")))); }
      finally { await drop(); }
      assert.equal(results.filter((r) => r.body?.claimed === true).length, 1, results.map((r) => r.body?.code || r.status).join(" "));
      assert.equal(await spentBy(approver), 50);
      const done = await call("POST", `/agents/${approver}/approvals/${requestId}/result`, askKey, { outcome: "executed" });
      assert.equal(done.body?.status, "reported_executed", done.text);
    });
    await check("a rejected request cannot be claimed", async () => {
      // 50 is spent; 50 more is still inside the limit of 100.
      const id = await escalate(action(50, "Desks"));
      assert.equal((await call("POST", `/approvals/${id}/reject`, session, {})).status, 200);
      assert.equal((await claim(id, action(50, "Desks"))).body?.code, "REJECTED");
    });
    await check("revoking the key cancels its approval", async () => {
      const id = await escalate(action(50, "Lamps"));
      assert.equal((await approve(id)).status, 200);
      assert.equal((await call("POST", `/agents/${approver}/keys/${askKeyId}/revoke`, a.key, {})).status, 200);
      assert.equal((await claim(id, action(50, "Lamps"))).status, 401);
      const [row] = await query(`select state from public.approval_requests where id = '${id}'`);
      assert.equal(row.state, "cancelled");
      assert.equal(await spentBy(approver), 50);
    });
    await check("the approval history cannot be changed or removed", async () => {
      for (const sql of ["update public.approval_events set event = 'x'", "delete from public.approval_events",
        "delete from public.approval_requests", "update public.approval_requests set action_amount = 1"]) {
        await assert.rejects(psql(sql), /append-only|never deleted|cannot be changed/, sql);
      }
    });

    // A refusal counts only if PostgreSQL itself says "permission denied".
    const anon = cfg.TEST_ANON_KEY;
    const base = target.apiUrl;
    let token = null;
    await stage("sign in as a test user", async () => {
      try {
        const login = await fetch(`${base}/auth/v1/token?grant_type=password`, {
          method: "POST", headers: { apikey: anon, "Content-Type": "application/json" },
          body: JSON.stringify({ email: a.email, password: a.password }),
        });
        token = (await login.json()).access_token || null;
      } catch { /* reported below */ }
    });
    redactor.add(token);

    for (const who of ["anon", "authenticated"]) {
      const bearer = who === "authenticated" ? token : anon.startsWith("eyJ") ? anon : null;
      const headers = { apikey: anon, "Content-Type": "application/json", ...(bearer && { Authorization: `Bearer ${bearer}` }) };
      const signedIn = () => { if (who === "authenticated" && !token) throw new Unverified("could not sign in as a test user"); };
      const describe = (status, text) => `HTTP ${status} ${(text.match(/"code":"(\w+)"/) || [])[1] || "no error code"}`;

      await check(`${who} cannot call record_audit`, async () => {
        signedIn();
        const unchanged = JSON.stringify(await state(main_));
        const res = await fetch(`${base}/rest/v1/rpc/record_audit`, {
          method: "POST", headers,
          body: JSON.stringify({ p_developer_id: a.id, p_agent_id: main_, p_policy: {}, p_amount: 1, p_action: {}, p_now: new Date().toISOString(), p_outcomes: {} }),
        });
        const text = await res.text();
        const verdict = safety.classifyDenial(res.status, text);
        assert.notEqual(verdict, "allowed", `the call was accepted: ${text}`);
        assert.equal(JSON.stringify(await state(main_)), unchanged);
        if (verdict !== "denied") throw new Unverified(`${describe(res.status, text)} does not prove permission was refused`);
        return describe(res.status, text);
      });
      await check(`${who} cannot call rotate_agent_key`, async () => {
        signedIn();
        const res = await fetch(`${base}/rest/v1/rpc/rotate_agent_key`, {
          method: "POST", headers,
          body: JSON.stringify({ p_developer_id: a.id, p_agent_id: main_, p_key_id: crypto.randomUUID(), p_key_hash: "x", p_key_prefix: "x" }),
        });
        const text = await res.text();
        const verdict = safety.classifyDenial(res.status, text);
        assert.notEqual(verdict, "allowed", `the call was accepted: ${text}`);
        if (verdict !== "denied") throw new Unverified(`${describe(res.status, text)} does not prove permission was refused`);
        return describe(res.status, text);
      });
      await check(`${who} cannot call rotate_admin_key`, async () => {
        signedIn();
        const res = await fetch(`${base}/rest/v1/rpc/rotate_admin_key`, {
          method: "POST", headers,
          body: JSON.stringify({ p_developer_id: a.id, p_key_id: crypto.randomUUID(), p_key_hash: "x", p_key_prefix: "x" }),
        });
        const text = await res.text();
        const verdict = safety.classifyDenial(res.status, text);
        assert.notEqual(verdict, "allowed", `the call was accepted: ${text}`);
        if (verdict !== "denied") throw new Unverified(`${describe(res.status, text)} does not prove permission was refused`);
        return describe(res.status, text);
      });
      for (const fn of ["decide_approval", "claim_approval"]) {
        await check(`${who} cannot call ${fn}`, async () => {
          signedIn();
          const args = fn === "decide_approval" ? { p_developer_id: a.id, p_request_id: requestId, p_approve: true }
            : { p_developer_id: a.id, p_agent_id: approver, p_key_id: askKeyId, p_request_id: requestId, p_type: "purchase", p_domain: "vendor.com", p_amount: 50, p_description: "Chairs" };
          const res = await fetch(`${base}/rest/v1/rpc/${fn}`, { method: "POST", headers, body: JSON.stringify(args) });
          const text = await res.text();
          const verdict = safety.classifyDenial(res.status, text);
          assert.notEqual(verdict, "allowed", `the call was accepted: ${text}`);
          if (verdict !== "denied") throw new Unverified(`${describe(res.status, text)} does not prove permission was refused`);
          return describe(res.status, text);
        });
      }
      for (const table of APPROVAL_TABLES) {
        await check(`${who} cannot read ${table}`, async () => {
          signedIn();
          const res = await fetch(`${base}/rest/v1/${table}?select=id`, { headers });
          const text = await res.text();
          const verdict = safety.classifyDenial(res.status, text);
          if (res.status === 200 && text === "[]") return "no rows visible";
          assert.notEqual(verdict, "allowed", `rows were returned: ${text}`);
          if (verdict !== "denied") throw new Unverified(`${describe(res.status, text)} does not prove access was refused`);
          return describe(res.status, text);
        });
      }
      await check(`${who} cannot read agents`, async () => {
        signedIn();
        const res = await fetch(`${base}/rest/v1/agents?select=id`, { headers });
        const text = await res.text();
        const verdict = safety.classifyDenial(res.status, text);
        // Row level security answers 200 with no rows, although rows exist.
        if (res.status === 200 && text === "[]") return "no rows visible";
        assert.notEqual(verdict, "allowed", `rows were returned: ${text}`);
        if (verdict !== "denied") throw new Unverified(`${describe(res.status, text)} does not prove access was refused`);
        return describe(res.status, text);
      });
    }
    finished = true;
  } finally {
    if (!finished && state === "PARTIALLY_APPLIED") say(`Server ${server.exitCode === null ? "is still running" : `exited with ${server.exitCode}`}. Last log lines:\n${log.split("\n").slice(-15).join("\n")}`);
    server.kill();
    await closed;
    fs.rmSync(options.cwd, { recursive: true, force: true });
    if (state === "PARTIALLY_APPLIED") {
      // A problem here must not hide the failure that ended the run.
      try {
        await stage("remove test triggers", drop);
        await finalState();
        if (finished) { state = "COMPLETED"; save(); }
      } catch (e) { failed++; say(`FAIL  final state could not be cleaned up or read\n      ${e.message}`); }
    }
  }
}

process.on("SIGINT", () => { say(`\nInterrupted.\nWARNING  ${LEFTOVERS}\nWARNING  ${INTERRUPTED}`); report(); process.exit(130); });
// Never let Node print an error itself: its message or stack may quote a secret.
process.on("uncaughtException", (e) => { say(`FAIL  unexpected ${e.name} ${e.code || ""}`); report(); process.exit(1); });

(async () => {
  let cfg;
  try { cfg = configure(); }
  catch (e) {
    say(`REFUSED  ${e instanceof safety.Refusal ? e.message : `unexpected ${e.name}`}\nNothing was connected to.`);
    report();
    process.exitCode = 2;
    return;
  }
  try { await main(cfg); }
  catch (e) {
    // Nothing has been written while the state is still PREFLIGHT_FAILED.
    if (state === "PREFLIGHT_FAILED") {
      say(`${e instanceof safety.Refusal ? "REFUSED" : "FAIL"}  ${e.message}\nNothing was written to the project.`);
      report();
      process.exitCode = 2;
      return;
    }
    if (!(e instanceof Stop)) { failed++; say(`FAIL  ${e.message}`); }
  }
  say(`\n${passed} passed, ${failed} failed, ${unverified} unverified`);
  say(`WARNING  ${LEFTOVERS}\nWARNING  ${INTERRUPTED}`);
  report();
  process.exitCode = state !== "COMPLETED" || failed ? 1 : unverified ? 3 : 0;
})();
