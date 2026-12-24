// The safety rules for supabase-check.js. Nothing in this file opens a
// connection, so the rules can be tested without one.
const { spawnSync } = require("child_process");
const { X509Certificate } = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const tls = require("tls");

// An error whose message is safe to print: it never quotes a setting's value.
class Refusal extends Error {}

const REQUIRED = ["TEST_PROJECT_REF", "CONFIRM_NOT_PRODUCTION", "TEST_SUPABASE_URL", "TEST_SERVICE_KEY", "TEST_ANON_KEY", "TEST_DB_URL"];

function readSettings(file) {
  let text;
  // The path is not echoed: a mistyped argument could itself be a secret.
  try { text = fs.readFileSync(file, "utf8"); }
  catch { throw new Refusal("The settings file could not be read. See the top of supabase-check.js."); }
  const cfg = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*"?(.*?)"?\s*$/);
    if (!m) continue;
    if (Object.hasOwn(cfg, m[1])) throw new Refusal(`${m[1]} appears twice in the settings file`);
    cfg[m[1]] = m[2];
  }
  return cfg;
}

// Replaces every secret, however short, in one pass.
function makeRedactor() {
  const secrets = new Set();
  return {
    add: (...values) => values.forEach((v) => v && secrets.add(String(v))),
    redact(text) {
      if (!secrets.size) return String(text);
      const escaped = [...secrets].sort((a, b) => b.length - a.length).map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      return String(text).replace(new RegExp(escaped.join("|"), "g"), "[secret]");
    },
  };
}

const parseUrl = (cfg, name) => {
  // Node's own error quotes the whole input, so it must not escape from here.
  try { return new URL(cfg[name]); }
  catch { throw new Refusal(`${name} is not a valid URL`); }
};
const decode = (value, name) => {
  try { return decodeURIComponent(value); }
  catch { throw new Refusal(`${name} contains a badly encoded character`); }
};

// verify-full checks the server's certificate chain and host name against this
// file. Without a usable one there is no connection at all.
function trustedCaFile(file) {
  if (!file) throw new Refusal("Missing TEST_DB_CA_CERT: the database certificate cannot be verified without the CA file");
  if (!path.isAbsolute(file)) throw new Refusal("TEST_DB_CA_CERT must be the full path of the CA file");
  let certs;
  try {
    const pems = fs.readFileSync(file, "utf8").match(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g) || [];
    certs = pems.map((pem) => new X509Certificate(pem));
  } catch { throw new Refusal("TEST_DB_CA_CERT could not be read as a certificate file"); }
  if (!certs.some((c) => c.ca && Date.parse(c.validTo) > Date.now())) {
    throw new Refusal("TEST_DB_CA_CERT holds no unexpired CA certificate");
  }
  return file;
}

// Makes this process trust only the root certificates shipped with Node, as the
// server child does. Certificate and host name checks stay on.
function pinHttpsTrust(api = tls) {
  if (typeof api.setDefaultCACertificates !== "function") {
    throw new Refusal("This Node version cannot pin the trusted certificates. Use Node 24 or newer.");
  }
  const bundled = api.getCACertificates("bundled");
  api.setDefaultCACertificates(bundled);
  if (api.getCACertificates("default").length !== bundled.length) throw new Refusal("The trusted certificates could not be pinned");
  return bundled.length;
}

// Offline checks on a key, so that a swapped or foreign one is caught before any
// connection. Neither message quotes the key.
function checkKey(cfg, name, ref, role, prefix) {
  const key = cfg[name];
  if (key.startsWith(prefix)) return;
  const parts = key.split(".");
  let claims = null;
  try { claims = JSON.parse(Buffer.from(parts[1], "base64url").toString()); } catch { /* not a JWT */ }
  if (parts.length !== 3 || !claims) throw new Refusal(`${name} is neither a ${prefix}... key nor a ${role} key`);
  if (claims.role !== role) throw new Refusal(`${name} is not the ${role} key`);
  if (claims.ref !== ref) throw new Refusal(`${name} belongs to another project`);
}

// Read-only requests that prove both keys work, and are the right way round,
// before anything is written.
async function verifyApiKeys(apiUrl, serviceKey, anonKey, get = fetch) {
  const status = async (route, key) => {
    try {
      const res = await get(`${apiUrl}${route}`, { headers: { apikey: key, Authorization: `Bearer ${key}` }, redirect: "error" });
      await res.arrayBuffer();
      return res.status;
    } catch (e) { throw new Refusal(`The project API could not be reached (${e.cause?.code || e.name})`); }
  };
  const admin = "/auth/v1/admin/users?page=1&per_page=1";
  const service = await status(admin, serviceKey);
  if (service !== 200) throw new Refusal(`The project did not accept TEST_SERVICE_KEY as a service key (HTTP ${service})`);
  const anon = await status("/auth/v1/settings", anonKey);
  if (anon !== 200) throw new Refusal(`The project did not accept TEST_ANON_KEY (HTTP ${anon})`);
  const asAdmin = await status(admin, anonKey);
  if (asAdmin !== 401 && asAdmin !== 403) throw new Refusal(`TEST_ANON_KEY was not refused by the admin API (HTTP ${asAdmin})`);
}

// What the run needs from the database, asked with a SELECT only.
async function databaseProblems(query) {
  const [p] = await query(`select current_setting('transaction_read_only') = 'on' as read_only,
    pg_is_in_recovery() as standby,
    has_schema_privilege(current_user, 'public', 'create') as can_create,
    (select count(*)::int from pg_roles where rolname in ('anon', 'authenticated', 'service_role')) as roles`);
  return [
    p.read_only && "the database session is read-only",
    p.standby && "the database is a read-only replica",
    !p.can_create && "the database user may not create objects in the public schema",
    p.roles !== 3 && "the roles anon, authenticated and service_role do not all exist",
  ].filter(Boolean);
}

// nodejs/node#63620: a silent crash on Windows, reported for Node 24.0 to 24.15.
function crashingNode(version, platform) {
  const [major, minor] = version.replace(/^v/, "").split(".").map(Number);
  return platform === "win32" && major === 24 && minor < 16;
}

// Returns the only values the harness may connect with.
function validateTarget(cfg) {
  for (const k of REQUIRED) if (!cfg[k]) throw new Refusal(`Missing ${k} in the settings file`);
  const ref = cfg.TEST_PROJECT_REF;
  if (cfg.CONFIRM_NOT_PRODUCTION !== ref) throw new Refusal("CONFIRM_NOT_PRODUCTION must repeat TEST_PROJECT_REF exactly");

  const api = parseUrl(cfg, "TEST_SUPABASE_URL");
  const db = parseUrl(cfg, "TEST_DB_URL");
  const user = decode(db.username, "TEST_DB_URL");
  const password = decode(db.password, "TEST_DB_URL");
  if (!["postgres:", "postgresql:"].includes(db.protocol)) throw new Refusal("TEST_DB_URL must start with postgresql://");
  if (db.search || db.hash) throw new Refusal("TEST_DB_URL must not have parameters");
  if (api.username || api.password || api.search || api.hash || api.pathname !== "/") {
    throw new Refusal("TEST_SUPABASE_URL must be only the project address");
  }

  // The self-test talks to a stand-in on this machine, and nothing else.
  if (cfg.SELF_TEST !== undefined) {
    if (cfg.SELF_TEST !== "localhost" || ref !== "selftest" || api.protocol !== "http:" ||
        api.hostname !== "127.0.0.1" || db.hostname !== "127.0.0.1") {
      throw new Refusal("SELF_TEST is only for an API and database both on 127.0.0.1");
    }
    return { ref, selfTest: true, apiUrl: api.origin, db: target(db, user, password) };
  }

  if (!/^[a-z0-9]{20}$/.test(ref)) throw new Refusal("TEST_PROJECT_REF is not a 20-character project reference");
  if (api.protocol !== "https:") throw new Refusal("TEST_SUPABASE_URL must use https");
  if (api.hostname !== `${ref}.supabase.co` || api.port) throw new Refusal("TEST_SUPABASE_URL does not match TEST_PROJECT_REF");

  const direct = db.hostname === `db.${ref}.supabase.co`;
  const pooler = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(db.hostname);
  if (!direct && !pooler) throw new Refusal("TEST_DB_URL is not this project's direct host or a Supabase pooler");
  if (direct && user !== "postgres") throw new Refusal("A direct TEST_DB_URL must use the user postgres");
  if (pooler && user !== `postgres.${ref}`) throw new Refusal("A pooler TEST_DB_URL must use the user postgres.<TEST_PROJECT_REF>");
  if (!["", "5432", "6543"].includes(db.port)) throw new Refusal("TEST_DB_URL has an unexpected port");
  if (db.pathname !== "/postgres") throw new Refusal("TEST_DB_URL must name the database postgres");
  const caFile = trustedCaFile(cfg.TEST_DB_CA_CERT);
  checkKey(cfg, "TEST_SERVICE_KEY", ref, "service_role", "sb_secret_");
  checkKey(cfg, "TEST_ANON_KEY", ref, "anon", "sb_publishable_");
  return { ref, selfTest: false, apiUrl: api.origin, caFile, db: target(db, user, password) };
}
const target = (db, user, password) => ({
  host: db.hostname, port: db.port || "5432", user, password, database: db.pathname.slice(1) || "postgres",
});

// Child processes get only what Windows and PATH lookups need. Nothing else is
// inherited, so no PG*, GIT_*, SUPABASE_* or NODE_* variable can redirect them.
function baseEnv(parent) {
  const env = {};
  for (const k of ["PATH", "SystemRoot", "SystemDrive", "TEMP", "TMP"]) if (parent[k] !== undefined) env[k] = parent[k];
  return env;
}
function psqlEnv(parentEnv, t) {
  const env = { ...baseEnv(parentEnv), PGPASSWORD: t.db.password, PGCLIENTENCODING: "UTF8" };
  // The only unencrypted case: the self-test, which validateTarget limits to 127.0.0.1.
  if (t.selfTest === true) return { ...env, PGSSLMODE: "disable" };
  if (!t.caFile) throw new Refusal("No CA file, so the database certificate cannot be verified");
  return {
    ...env, PGSSLMODE: "verify-full", PGSSLROOTCERT: t.caFile, PGSSLMINPROTOCOLVERSION: "TLSv1.2",
    // GSSAPI encryption, if negotiated, would replace TLS and its certificate check.
    PGGSSENCMODE: "disable",
  };
}

// The server loads .env from its working directory, so give it an empty one.
function serverOptions(parentEnv, values) {
  return {
    cwd: fs.mkdtempSync(path.join(os.tmpdir(), "aivil-check-")),
    env: {
      ...baseEnv(parentEnv), NODE_PATH: path.join(__dirname, "node_modules"), PORT: String(values.port),
      AIVIL_BIND_HOST: "127.0.0.1", SUPABASE_URL: values.apiUrl, SUPABASE_SERVICE_KEY: values.serviceKey, AIVIL_SIGNING_SECRET: values.signingSecret,
    },
  };
}

// The local addresses a process listens on, read from the operating system.
function parseNetstat(text, pid) {
  return text.split(/\r?\n/).map((l) => l.trim().split(/\s+/))
    // A listening socket has no peer: 0.0.0.0:0 or [::]:0. (The state word is translated on some systems.)
    .filter((c) => c[0] === "TCP" && /^(0\.0\.0\.0|\[::\]):0$/.test(c[2]) && c[c.length - 1] === String(pid))
    .map((c) => c[1]);
}
function listeningAddresses(pid) {
  const windows = process.platform === "win32";
  const r = windows
    ? spawnSync(path.join(process.env.SystemRoot || "C:\\Windows", "System32", "netstat.exe"), ["-ano"], { encoding: "utf8" })
    : spawnSync("lsof", ["-nP", "-a", "-p", String(pid), "-iTCP", "-sTCP:LISTEN", "-Fn"], { encoding: "utf8" });
  if (r.status !== 0) throw new Error("The listening address could not be checked");
  return windows ? parseNetstat(r.stdout, pid) : r.stdout.split("\n").filter((l) => l.startsWith("n")).map((l) => l.slice(1));
}
function requireLoopbackOnly(addresses, port) {
  if (!addresses.length) throw new Error("The test server's listening address could not be seen");
  const wrong = addresses.filter((a) => a !== `127.0.0.1:${port}`);
  if (wrong.length) throw new Error(`The test server listens on ${wrong.join(", ")}, not only on 127.0.0.1`);
  return `127.0.0.1:${port}`;
}

// Why this database is not empty. `query` runs a SELECT and returns its rows.
async function emptinessProblems(query) {
  const problems = [];
  const objects = await query(`
    select 'relation' as kind, relname::text as name from pg_class where relnamespace = 'public'::regnamespace
    union all select 'function', proname::text from pg_proc where pronamespace = 'public'::regnamespace
    union all select 'type', typname::text from pg_type where typnamespace = 'public'::regnamespace and typrelid = 0 and typelem = 0
    order by 1, 2`);
  if (objects.length) {
    const names = objects.slice(0, 10).map((o) => `${o.kind} ${o.name}`).join(", ");
    problems.push(`public already has ${objects.length} object(s): ${names}`);
  }
  for (const [table, what] of [["auth.users", "user(s)"], ["storage.objects", "stored file(s)"]]) {
    const [{ present }] = await query(`select to_regclass('${table}') is not null as present`);
    if (!present) { problems.push(`${table} is missing, so it cannot be checked`); continue; }
    const [{ n }] = await query(`select count(*)::int as n from ${table}`);
    if (n > 0) problems.push(`${table} has ${n} ${what}`);
  }
  return problems;
}

// What an API answer proves about a caller who must not have access. Only
// PostgreSQL's "insufficient privilege" (42501) proves a refusal; a 404 or a bad
// key proves nothing.
function classifyDenial(status, text) {
  let body = null;
  try { body = JSON.parse(text); } catch { /* not JSON */ }
  if ((status === 401 || status === 403) && body?.code === "42501") return "denied";
  if (status >= 200 && status < 300) return "allowed";
  return "unverified";
}

module.exports = { Refusal, readSettings, makeRedactor, validateTarget, baseEnv, psqlEnv, serverOptions, emptinessProblems, classifyDenial, parseNetstat, listeningAddresses, requireLoopbackOnly, pinHttpsTrust, verifyApiKeys, databaseProblems, crashingNode };
