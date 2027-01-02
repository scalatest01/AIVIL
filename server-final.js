require("dotenv").config();
const { sendRogueAlert, sendApprovalNotice } = require("./email");
const { risksIn } = require("./risks");
const { outsideScope, poorRecord, RECENT } = require("./scope");
const companyModule = require("./company");

const express = require("express");
const cors    = require("cors");
const webhooks = require("./webhooks");
const crypto  = require("crypto");
const { subtle } = crypto.webcrypto;
const { createClient } = require("@supabase/supabase-js");
const { rateLimit, ipKeyGenerator } = require("express-rate-limit");

// ─── REQUIRED ENV — FAIL FAST ─────────────────────────────────────────────────
const SIGNING_SECRET = process.env.AIVIL_SIGNING_SECRET;
if (!SIGNING_SECRET) {
  console.error("FATAL: AIVIL_SIGNING_SECRET not set. Run: echo \"AIVIL_SIGNING_SECRET=$(openssl rand -hex 32)\" >> .env");
  process.exit(1);
}
if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
  console.error("FATAL: SUPABASE_URL or SUPABASE_SERVICE_KEY not set.");
  process.exit(1);
}

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

// Logins use their own client: signing a user in on `supabase` would make its
// later database queries run as that user instead of the service role.
const newAuthClient = () => createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY,
  { auth: { persistSession: false, autoRefreshToken: false } }
);

const API_BASE      = process.env.API_URL      || "https://api.aivildev.com";
const REGISTRY_BASE = process.env.REGISTRY_URL || "https://aivildev.com";

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", 1);
// The database still has unused trust_score columns. Never send them.
app.set("json replacer", (key, value) => (key === "trust_score" ? undefined : value));

// Express 4 does not catch a rejected promise, which would end the Node process.
// Every route registered below passes its errors to the error handler instead.
const wrap = (fn) => (req, res, next) => {
  try { return Promise.resolve(fn(req, res, next)).catch(next); } catch (e) { return next(e); }
};
for (const method of ["get", "post", "patch"]) {
  const register = app[method].bind(app);
  app[method] = (route, ...handlers) => (handlers.length ? register(route, ...handlers.map(wrap)) : register(route));
}
// Last resort for background work: log it and keep serving.
process.on("unhandledRejection", (e) => console.error("Unhandled rejection:", e));

// Stripe webhook needs raw body BEFORE express.json()
app.use("/webhooks/stripe", express.raw({ type: "application/json" }));
app.use(express.json({ limit: "256kb" }));

// ─── CORS ─────────────────────────────────────────────────────────────────────
const allowedOrigins = [
  "https://aivildev.com",
  "https://www.aivildev.com",
  "https://aivil-lake.vercel.app",
  ...(process.env.NODE_ENV !== "production"
    ? ["http://localhost:3000", "http://localhost:3001", "http://localhost:5173"]
    : []),
];

app.use(cors({
  origin: (origin, cb) => {
    if (!origin) return cb(null, true); // SDK / curl / server-to-server
    if (allowedOrigins.includes(origin)) return cb(null, true);
    return cb(Object.assign(new Error("Not allowed by CORS"), { status: 403, expose: "Origin not allowed" }));
  },
  credentials: true,
}));

// ─── RATE LIMITING ────────────────────────────────────────────────────────────
// Limits count per IP address. The Authorization header is chosen by the caller,
// so keying on it would let anyone reset a limit by changing it.
const byIp = (req) => ipKeyGenerator(req.ip || "unknown");
// Only for audits, where the general per-IP limit still applies on top.
const byApiKey = (req) => req.headers.authorization || byIp(req);

const makeLimiter = (windowMs, max, message, keyGenerator = byIp) => rateLimit({
  windowMs, max,
  message: { error: message },
  keyGenerator,
  standardHeaders: true, legacyHeaders: false,
  validate: { xForwardedForHeader: false },
  skip: (req) => req.path === "/webhooks/stripe",
});

const generalLimiter = makeLimiter(15 * 60 * 1000, 300, "Too many requests. Please slow down.");
const auditLimiter   = makeLimiter(60 * 1000,       100, "Audit rate limit exceeded.", byApiKey);
const authLimiter    = makeLimiter(60 * 60 * 1000,  10,  "Too many auth attempts. Try again later.");
const registerLimiter = makeLimiter(60 * 60 * 1000, 5,   "Too many registrations from this IP. Try again in 1 hour.");

app.use(generalLimiter);

// ─── INPUT CHECKS ─────────────────────────────────────────────────────────────
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && !Buffer.isBuffer(v);
const optionalStr = (v, max) => v === undefined || v === null || (typeof v === "string" && v.length <= max);
// Postgres cannot store a NUL character, so it would make a later write fail.
const hasNul = (v) =>
  typeof v === "string" ? v.includes("\u0000")
    : v !== null && typeof v === "object" && Object.entries(v).some(([k, x]) => hasNul(k) || hasNul(x));
const badRequest = (res, error) => res.status(400).json({ error });

app.use((req, res, next) => {
  if (req.path === "/webhooks/stripe") return next();
  if (req.body !== undefined && !isObject(req.body)) return badRequest(res, "Request body must be a JSON object");
  if (hasNul(req.body) || hasNul(req.query)) return badRequest(res, "Input must not contain null characters");
  next();
});

// Supabase reports failures in the result. "No rows" (PGRST116) is an answer;
// anything else is a failure and must not be read as "not found" or "zero".
const must = (result) => {
  if (result.error && result.error.code !== "PGRST116") {
    throw new Error(`Database error: ${result.error.code || ""} ${result.error.message}`);
  }
  return result;
};

const company = companyModule({ supabase, must });

// ─── PLAN LIMITS ──────────────────────────────────────────────────────────────
const PLAN_LIMITS = {
  free:       { agents: 5,        audits_per_month: 1000 },
  pro:        { agents: 50,       audits_per_month: 50000 },
  enterprise: { agents: Infinity, audits_per_month: Infinity },
};

// ─── HELPERS ──────────────────────────────────────────────────────────────────
const validStr = (v, max) => typeof v === "string" && v.length > 0 && v.length <= max;

// Real SHA-256 hash
const realHash = async (data) => {
  const encoded = new TextEncoder().encode(typeof data === "string" ? data : JSON.stringify(data));
  const buf = await subtle.digest("SHA-256", encoded);
  return "sha256:" + Buffer.from(buf).toString("hex");
};

// Verify ECDSA signature from agent
const verifyAgentSignature = async (data, signature, publicKeyJwk) => {
  try {
    const key = await subtle.importKey("jwk", publicKeyJwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const encoded = new TextEncoder().encode(typeof data === "string" ? data : JSON.stringify(data));
    return await subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, Buffer.from(signature, "base64"), encoded);
  } catch { return false; }
};

// Real HMAC countersignature — requires secret, no fallback
const signVerdict = async (verdict) => {
  const hash = await realHash(verdict);
  return crypto.createHmac("sha256", SIGNING_SECRET).update(hash).digest("hex");
};

// Cryptographically secure agent ID with collision retry
const generateAgentId = async () => {
  for (let i = 0; i < 5; i++) {
    const id = `AGT-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
    const { data } = must(await supabase.from("agents").select("id").eq("id", id).single());
    if (!data) return id; // no collision
  }
  throw new Error("Failed to generate unique agent ID");
};

// Policy version as ISO timestamp — no parseInt bug
const nextPolicyVersion = () => `v-${new Date().toISOString()}`;

const buildDIDDocument = (agentId, publicKeyJwk, bornAt) => ({
  "@context": ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/suites/jws-2020/v1"],
  id: `did:aivil:${agentId}`,
  verificationMethod: [{
    id: `did:aivil:${agentId}#key-1`, type: "JsonWebKey2020",
    controller: `did:aivil:${agentId}`, publicKeyJwk,
  }],
  authentication:        [`did:aivil:${agentId}#key-1`],
  assertionMethod:       [`did:aivil:${agentId}#key-1`],
  capabilityInvocation:  [`did:aivil:${agentId}#key-1`],
  service: [{ id: `did:aivil:${agentId}#aivil-registry`, type: "AIVILRegistry", serviceEndpoint: `${API_BASE}/verify/${agentId}` }],
  created: bornAt, updated: bornAt,
});

// Agent keys start differently so that people can tell them apart. What a key may
// do comes only from its database row, never from the text of the key.
const generateApiKey = (scope = "admin") => {
  const start = scope === "agent" ? "aivil_agt_" : "aivil_";
  const key  = start + crypto.randomBytes(32).toString("hex");
  const hash = crypto.createHash("sha256").update(key).digest("hex");
  return { key, hash, prefix: key.slice(0, start.length + 6) };
};

const hashApiKey = (key) => crypto.createHash("sha256").update(key).digest("hex");

// Domain rules. The input is at most 253 characters and no pattern here backtracks badly.
// The host name an action's domain refers to, however it is written: a bare name
// or a URL, in any case, with trailing dots, a port, a path or a login. null if it
// cannot be read as a host name.
const { isIPv6 } = require("net");
const hostOf = (value) => {
  try {
    // As a URL parser does: tabs and line breaks vanish, the ends are trimmed.
    let text = value.replace(/[\t\r\n]/g, "").replace(/^[\u0000-\u0020]+|[\u0000-\u0020]+$/g, "")
      // Web schemes need no slashes, or take any number of either kind.
      .replace(/^(?:(?:https?|wss?|ftp):[\/\\]*|[a-z][a-z0-9+-]*:[\/\\]{2,})/i, "");
    // Whatever still looks like a scheme cannot be told from a host, so refuse it.
    if (/^[^\/\\.?#@]*:[\/\\]/.test(text) || /^[^\/\\?#@]*:[\/\\]{2}/.test(text)) return null;
    if (isIPv6(text)) text = `[${text}]`;
    const host = new URL(`http://${text}`).hostname.replace(/\.+$/, "");
    return /^([a-z0-9_-]+(\.[a-z0-9_-]+)*|\[[0-9a-f:.]+\])$/.test(host) ? host : null;
  } catch { return null; }
};
const domainMatches = (pattern, domain) => {
  const host = domain ? hostOf(domain) : null;
  if (!host) return false;
  const rule = pattern.toLowerCase().replace(/\.+$/, "");
  return rule.startsWith("*.") ? host.endsWith(rule.slice(1)) : host === rule;
};

// Money values must already be real numbers. Anything else is refused: turning a
// bad amount into 0 would skip every spending check.
const MAX_AMOUNT = 1e9;
const isMoney = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= MAX_AMOUNT;
// Amounts are stored to the cent, so a finer value would be counted as less than it is.
const isAmount = (v) => isMoney(v) && Number(v.toFixed(2)) === v;

// Only these action types may omit an amount. Anything else, including a type we
// have never seen or no type at all, is treated as financial.
const NON_FINANCIAL_TYPES = new Set(["search", "web_search", "send_email", "read"]);
// Unknown fields are refused, so a misspelled amount cannot pass as "no amount".
const ACTION_FIELDS = new Set(["type", "amount", "domain", "description", "agent_signature", "signed_at"]);
const FLAT_FIELDS = new Set(["type", "action_type", "amount", "action_amount", "domain", "action_domain", "description"]);

// ─── POLICY VALIDATION ────────────────────────────────────────────────────────
const isList = (v, item) => Array.isArray(v) && v.length <= 100 && v.every(item);
const isLabel = (v) => validStr(v, 100);
// A lowercase hostname, optionally starting with "*.": no scheme, port or path.
const isDomainPattern = (v) =>
  validStr(v, 253) && /^(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*$/.test(v);

const POLICY_FIELDS = {
  spending_limit:              isMoney,
  requires_human_signoff_over: isMoney,
  allowed_topics:              (v) => isList(v, isLabel),
  blocked_topics:              (v) => isList(v, isLabel),
  allowed_actions:             (v) => isList(v, isLabel),
  restricted_domains:          (v) => isList(v, isDomainPattern),
  allowed_domains:             (v) => isList(v, isDomainPattern),
  enforcement_mode:            (v) => ["strict", "balanced", "permissive", "custom"].includes(v),
  rogue_detection:             (v) => ["automatic", "manual"].includes(v),
  max_requests_per_hour:       (v) => Number.isInteger(v) && v >= 0 && v <= 1e6,
  daily_cost_limit:            isMoney,
  can_delegate:                (v) => typeof v === "boolean",
  share_budget:                (v) => typeof v === "boolean",
};

// Returns what is wrong with a policy sent by a client, or null.
const policyError = (policy) => {
  if (!isObject(policy)) return "policy must be an object";
  for (const [field, value] of Object.entries(policy)) {
    if (!Object.hasOwn(POLICY_FIELDS, field)) return `Unknown policy field: ${field.slice(0, 50)}`;
    if (!POLICY_FIELDS[field](value)) return `Invalid value for policy.${field}`;
  }
  return null;
};

// Policies saved before validation existed may hold anything. Check the types the
// audit relies on, so a bad value blocks instead of slipping past a comparison.
const storedPolicyUsable = (policy) =>
  isObject(policy) &&
  ["spending_limit", "requires_human_signoff_over"].every((f) => policy[f] === undefined || policy[f] === null || isMoney(policy[f])) &&
  ["allowed_topics", "blocked_topics", "restricted_domains", "allowed_actions", "allowed_domains"].every(
    (f) => policy[f] === undefined || policy[f] === null || (Array.isArray(policy[f]) && policy[f].every((x) => typeof x === "string")));

// ─── WEBHOOK FIRE (must be before audit route) ────────────────────────────────
// Migration 004 adds developers.webhook_secret_version. Without it audits carry
// on, and only the webhook features fail.
const WEBHOOKS_NEED_MIGRATION = "Webhooks need migrations/004_webhook_secret.sql to be run on the database";
// Postgres and Supabase's API word this differently; both name the column.
const missingSecretColumn = (error) => /webhook_secret_version.*(does not exist|schema cache)/.test(error?.message || "");
const webhookSecret = (developerId, version) => webhooks.deriveSecret(SIGNING_SECRET, developerId, version);

const fireWebhook = async (developerId, event, data) => {
  try {
    const { data: dev, error } = await supabase.from("developers")
      .select("webhook_url, webhook_events, webhook_secret_version").eq("id", developerId).single();
    if (missingSecretColumn(error)) return console.error(`Webhook not sent: ${WEBHOOKS_NEED_MIGRATION}`);
    must({ error });
    if (!dev?.webhook_url) return;
    if (dev.webhook_events && !dev.webhook_events.includes(event)) return;
    await webhooks.deliver({ url: dev.webhook_url, secret: webhookSecret(developerId, dev.webhook_secret_version), event, data });
  } catch (e) { console.error(`Webhook failed (developer ${developerId}, ${event}):`, e.message); }
};

// ─── AUTH MIDDLEWARE ──────────────────────────────────────────────────────────
// ─── DEMO DEVELOPER (no signup needed) ───────────────────────────────────────
const DEMO_DEVELOPER = {
  id: "demo",
  email: "demo@aivildev.com",
  name: "Demo User",
  plan: "free",
  created_at: new Date().toISOString(),
};

// Sample data only. The demo key never touches the database.
const DEMO_AGENTS = [
    { id:"AGT-DEMO001", name:"Procurement Bot", role:"Procurement Specialist", owner:"Demo Corp", status:"active", approved_count:47, blocked_count:3, escalated_count:2, spent_today:45.50, spent_lifetime:312.75, transactions:23, jurisdiction:"Delaware_USA", policy:{ spending_limit:100, requires_human_signoff_over:50, allowed_topics:["vendors","pricing"], blocked_topics:["gambling","adult"], enforcement_mode:"balanced" } },
    { id:"AGT-DEMO002", name:"Research Agent", role:"Research Analyst", owner:"Demo Corp", status:"active", approved_count:124, blocked_count:1, escalated_count:0, spent_today:0, spent_lifetime:0, transactions:0, jurisdiction:"EU_GDPR", policy:{ spending_limit:0, allowed_topics:["research","market","technology"], blocked_topics:["gambling","adult"], enforcement_mode:"permissive" } },

];
const demoAgent = (id) => DEMO_AGENTS.find((a) => a.id === id);
const notDemoAgent = (res) => res.status(404).json({ error: "The demo key can only use demo agents (AGT-DEMO001, AGT-DEMO002)", demo: true });

// The only routes an agent key may use. Every other route, including any added
// later, needs an admin key.
const AGENT_KEY_ROUTES = new Set([
  "POST /agents/:id/audit",
  "GET /agents/:id",
  "GET /agents/name/:name",
  // Its own approvals: read one, take one, report what happened. Never decide one.
  "GET /agents/:id/approvals/:approvalId",
  "POST /agents/:id/approvals/:approvalId/claim",
  "POST /agents/:id/approvals/:approvalId/result",
  // Its own activity.
  "POST /agents/:id/heartbeat",
  "POST /agents/:id/tasks",
  "POST /agents/:id/tasks/:taskId",
  "POST /agents/:id/tasks/:taskId/start",
  // Only if its owner allowed it, and never with more than its own rules.
  "POST /agents/:id/delegate",
]);
const agentKeyForbidden = (res) => res.status(403).json({
  error: "An agent key can only submit audits for its own agent and read its details. Use an admin key for this.",
  code: "AGENT_KEY_FORBIDDEN",
});

const requireApiKey = async (req, res, next) => {
  const auth = req.headers.authorization;
  if (!auth?.startsWith("Bearer ")) return res.status(401).json({ error: "Missing API key. Use: Authorization: Bearer aivil_your_key" });
  const key = auth.replace("Bearer ", "");

  // Demo key — works without signup
  if (key === "aivil_demo") {
    req.developer   = DEMO_DEVELOPER;
    req.developerId = "demo";
    req.isDemo      = true;
    res.set("X-AIVIL-Demo", "true");
    // Read-only, apart from the simulated audit.
    const simulatedAudit = req.method === "POST" && req.route.path === "/agents/:id/audit";
    if (req.method !== "GET" && !simulatedAudit) return res.status(403).json({ error: "The demo key is read-only", demo: true });
    return next();
  }

  const keyHash = hashApiKey(key);
  const { data: keyData } = must(await supabase.from("api_keys").select("*, developers(*)").eq("key_hash", keyHash).eq("is_active", true).single());
  if (!keyData) return res.status(401).json({ error: "Invalid API key" });
  await supabase.from("api_keys").update({ last_used_at: new Date().toISOString() }).eq("id", keyData.id);
  req.developer   = keyData.developers;
  req.developerId = keyData.developer_id;
  req.keyId       = keyData.id;
  if (keyData.scope === "admin") return next();
  // No scope means migration 002 has not run. Refuse rather than guess.
  if (keyData.scope !== "agent" || !keyData.agent_id) {
    console.error("API key has no usable scope. Has migrations/002_agent_keys.sql been run?");
    return res.status(503).json({ error: "API keys cannot be checked right now" });
  }
  const ownAgent = req.params.id === undefined || req.params.id === keyData.agent_id;
  if (!AGENT_KEY_ROUTES.has(`${req.method} ${req.route.path}`) || !ownAgent) return agentKeyForbidden(res);
  req.keyAgentId = keyData.agent_id;
  next();
};

require("./tasks")(app, { supabase, must, requireApiKey, limiter: auditLimiter, fireWebhook,
  sign: (text) => crypto.createHmac("sha256", SIGNING_SECRET).update(text).digest("hex") });

const delegation = require("./delegation");
delegation(app, { supabase, must, requireApiKey, limiter: auditLimiter, policyError, validStr,
  planLimit: (developer) => PLAN_LIMITS[developer?.plan || "free"]?.agents ?? PLAN_LIMITS.free.agents,
  generateAgentId: (...a) => generateAgentId(...a), realHash: (...a) => realHash(...a), generateApiKey: (...a) => generateApiKey(...a),
  newPublicKey: () => crypto.generateKeyPairSync("ec", { namedCurve: "P-256", publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" } }).publicKey });

company.routes(app, { requireApiKey, policyError });

// ─── HEALTH ───────────────────────────────────────────────────────────────────
app.get("/", (req, res) => res.json({ name: "AIVIL API", version: "1.0.2", status: "live" }));

app.get("/test", async (req, res) => {
  const { error } = await supabase.from("agents").select("count").limit(1);
  if (error) console.error("Health check failed:", error.message);
  res.json(error ? { db: "error" } : { db: "connected", status: "ok" });
});

// ─── AUTH ─────────────────────────────────────────────────────────────────────
// Emails the link that sets a password. Failures are only logged: an answer that
// differed would show which addresses have accounts.
const sendPasswordLink = async (email) => {
  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: "https://aivildev.com/reset-password" });
  if (error) console.error("Password email failed:", error.message);
};

// Sign-up gives out nothing usable: no API key, and a password nobody knows.
// Whoever controls the mailbox sets the password from the emailed link, signs in
// and creates a key with POST /account/keys.
app.post("/auth/register", registerLimiter, authLimiter, async (req, res) => {
  const { email, name, company } = req.body;
  if (!validStr(email, 200)) return badRequest(res, "Email required");
  if (!optionalStr(name, 200) || !optionalStr(company, 200)) return badRequest(res, "name and company must be text of up to 200 characters");

  const password = crypto.randomBytes(32).toString("base64url");
  const { data: authData, error: authError } = await supabase.auth.admin.createUser({ email, password, email_confirm: true });
  if (authError && !/already/i.test(authError.message)) {
    console.error("Sign-up failed:", authError.message);
    return res.status(400).json({ error: "Could not create the account" });
  }

  // An address that already has an account gets the same email and answer.
  if (!authError) {
    const { error: devError } = await supabase.from("developers").insert({ id: authData.user.id, email, name, company });
    if (devError) {
      await supabase.auth.admin.deleteUser(authData.user.id).catch(() => {});
      throw new Error(`Developer insert failed: ${devError.message}`);
    }
  }
  await sendPasswordLink(email);

  res.json({ success: true, message: "Check your email for a link to set your password" });
});

app.post("/auth/login", authLimiter, async (req, res) => {
  const { email, password } = req.body;
  if (!validStr(email, 200) || !validStr(password, 128)) return badRequest(res, "Email and password required");
  const { data, error } = await newAuthClient().auth.signInWithPassword({ email, password });
  if (error) {
    console.error("Login failed:", error.message);
    return res.status(401).json({ error: "Invalid email or password" });
  }
  const { data: dev } = must(await supabase.from("developers").select("*").eq("id", data.user.id).single());
  res.json({ success: true, token: data.session.access_token, developer: dev });
});

app.post("/auth/reset-password", authLimiter, async (req, res) => {
  const { email } = req.body;
  if (!validStr(email, 200)) return badRequest(res, "Email required");
  await sendPasswordLink(email);
  res.json({ success: true, message: "If that address has an account, a password reset email is on its way" });
});

// getUser has already checked the token's signature, so its claims can be read.
// Only a session opened from an emailed link or code may set a new password. An
// ordinary login must not, or a stolen session could pass every password check.
const fromEmailedLink = (token) => {
  try {
    const { amr } = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
    return !amr.some((m) => m.method === "password") &&
      amr.some((m) => ["otp", "recovery", "magiclink"].includes(m.method) && Date.now() / 1000 - m.timestamp < 3600);
  } catch { return false; }
};

// Update password with recovery token — keeps Supabase anon key off the client
app.post("/auth/update-password", authLimiter, async (req, res) => {
  const { token, password } = req.body;
  if (!token || !password) return res.status(400).json({ error: "token and password required" });
  if (!validStr(token, 4096) || !validStr(password, 128)) return badRequest(res, "Invalid input");
  if (password.length < 8) return res.status(400).json({ error: "Password must be at least 8 characters" });
  const user = (await supabase.auth.getUser(token))?.data?.user;
  const userId = user?.id;
  if (!userId) return res.status(401).json({ error: "This reset link is invalid or has expired" });
  if (!fromEmailedLink(token)) return res.status(403).json({ error: "Use the link in a password reset email to set a new password" });
  // The emailed link has just proved the address, so it is also confirmed.
  const { error } = await supabase.auth.admin.updateUserById(userId, { password, email_confirm: true });
  if (error) {
    console.error("Password update failed:", error.message);
    return res.status(400).json({ error: "Could not update the password" });
  }
  // A login made outside sign-up has no developer account yet.
  const { data: dev } = must(await supabase.from("developers").select("id").eq("id", userId).single());
  if (!dev) must(await supabase.from("developers").insert({ id: userId, email: user.email }));
  res.json({ success: true, message: "Password updated" });
});

// ─── AGENTS ───────────────────────────────────────────────────────────────────
// Only the public half of a P-256 key is ever stored or shown. These standard
// labels are accepted and dropped. Anything else, above all "d" (the private
// key), makes the whole key unusable.
const JWK_LABELS = new Set(["key_ops", "ext", "alg", "kid", "use"]);
const publicJwk = (jwk) => {
  if (!isObject(jwk)) return null;
  const { kty, crv, x, y, ...rest } = jwk;
  if (kty !== "EC" || crv !== "P-256" || Object.keys(rest).some((k) => !JWK_LABELS.has(k))) return null;
  if (![x, y].every((v) => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v))) return null;
  try { crypto.createPublicKey({ key: { kty, crv, x, y }, format: "jwk" }); } catch { return null; } // not on the curve
  return { kty, crv, x, y };
};

// Every agent row leaves through this, so a row stored before the check above
// cannot show a private key. public_key holds a PEM key or a JWK as text.
const publicKeyText = (text) => {
  if (typeof text !== "string") return "";
  if (/^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+-----END PUBLIC KEY-----\n?$/.test(text)) return text;
  let jwk = null;
  try { jwk = publicJwk(JSON.parse(text)); } catch {}
  return jwk ? JSON.stringify(jwk) : "";
};
const shownAgent = (agent) => ({ ...agent, public_key: publicKeyText(agent.public_key), public_key_jwk: publicJwk(agent.public_key_jwk) });

app.post("/agents", requireApiKey, async (req, res) => {
  const { name, role, owner, purpose, jurisdiction, policy, public_key_jwk: sentJwk, public_key_hex } = req.body;
  if (!name || !role || !owner) return res.status(400).json({ error: "name, role, and owner required" });
  if (!validStr(name, 100) || !validStr(role, 100) || !validStr(owner, 100)) return res.status(400).json({ error: "name, role, owner must be 1–100 characters" });
  if (!optionalStr(purpose, 1000)) return res.status(400).json({ error: "purpose must be under 1000 characters" });
  if (!optionalStr(jurisdiction, 64)) return badRequest(res, "jurisdiction must be text of up to 64 characters");
  if (!optionalStr(public_key_hex, 500)) return badRequest(res, "public_key_hex must be text");
  // A compressed or uncompressed point. A bare private key (64 hex digits) is neither.
  if (public_key_hex && !/^(0[23][0-9a-f]{64}|04[0-9a-f]{128})$/i.test(public_key_hex)) return badRequest(res, "public_key_hex must be a P-256 public key point in hex. If you sent a private key, treat it as exposed and make a new key pair.");
  if (sentJwk !== undefined && sentJwk !== null && !isObject(sentJwk)) return badRequest(res, "public_key_jwk must be an object");
  const public_key_jwk = sentJwk ? publicJwk(sentJwk) : null;
  if (sentJwk && !public_key_jwk) return badRequest(res, "public_key_jwk must be a P-256 public key: kty \"EC\", crv \"P-256\", x and y, and never the private field d. If you sent a private key, treat it as exposed and make a new key pair.");

  const invalidPolicy = policy === undefined ? null : policyError(policy);
  if (invalidPolicy) return badRequest(res, invalidPolicy);

  // Enforce plan agent limit
  const plan  = req.developer?.plan || "free";
  const limit = PLAN_LIMITS[plan]?.agents ?? PLAN_LIMITS.free.agents;
  if (limit !== Infinity) {
    const { count } = must(await supabase.from("agents").select("id", { count: "exact", head: true }).eq("developer_id", req.developerId));
    if (count !== null && count >= limit) return res.status(403).json({ error: `Agent limit reached for ${plan} plan (${limit}). Upgrade at https://aivildev.com/pricing` });
  }

  const agentId = await generateAgentId();
  const did     = `did:aivil:${agentId}`;
  const bornAt  = new Date().toISOString();

  let publicKeyPem, birthHash;
  if (public_key_jwk) {
    birthHash = await realHash({ agentId, did, name, role, owner, publicKeyHex: public_key_hex || "", bornAt });
  } else {
    const { publicKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "P-256",
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    publicKeyPem = publicKey;
    birthHash = await realHash({ agentId, did, name, role, owner, bornAt });
  }

  const policyVersion = "v1.0";
  const agentPolicy = {
    version: policyVersion,
    spending_limit: policy?.spending_limit ?? 100,
    requires_human_signoff_over: policy?.requires_human_signoff_over ?? 50,
    allowed_topics: policy?.allowed_topics ?? [],
    blocked_topics: policy?.blocked_topics ?? [],
    restricted_domains: policy?.restricted_domains ?? ["*.gambling", "*.adult"],
    allowed_actions: policy?.allowed_actions ?? [],
    allowed_domains: policy?.allowed_domains ?? [],
    enforcement_mode: policy?.enforcement_mode ?? "balanced",
    rogue_detection: policy?.rogue_detection ?? "automatic",
    max_requests_per_hour: policy?.max_requests_per_hour ?? 200,
    jurisdiction: jurisdiction || "Delaware_USA",
    ...(policy?.daily_cost_limit !== undefined && { daily_cost_limit: policy.daily_cost_limit }),
    ...(policy?.can_delegate !== undefined && { can_delegate: policy.can_delegate }),
    ...(policy?.share_budget !== undefined && { share_budget: policy.share_budget }),
  };

  const { data: agent, error } = await supabase.from("agents").insert({
    id: agentId, did, developer_id: req.developerId,
    name, role, owner, purpose,
    jurisdiction: jurisdiction || "Delaware_USA",
    public_key: publicKeyPem || JSON.stringify(public_key_jwk || {}),
    public_key_jwk: public_key_jwk || null,
    birth_hash: birthHash,
    policy: agentPolicy,
  }).select().single();
  if (error) throw new Error(`Agent insert failed: ${error.message}`);

  const { error: phError } = await supabase.from("policy_history").insert({
    agent_id: agentId, version: policyVersion, policy: agentPolicy,
    changed_by: req.developerId, change_reason: "Initial policy",
  });
  if (phError) console.error("Policy history insert failed:", phError.message);

  res.json({
    success: true,
    agent: {
      id: agent.id, did: agent.did, name: agent.name, role: agent.role, owner: agent.owner, status: agent.status,
      public_key: publicKeyPem || public_key_hex || "",
      birth_certificate: { agent_id: agentId, did, name, born_at: bornAt, hash: birthHash, issued_by: "AIVIL Registry", cryptography: "ECDSA P-256" },
      did_document: public_key_jwk ? buildDIDDocument(agentId, public_key_jwk, bornAt) : null,
      policy: agentPolicy,
      registry_url: `${REGISTRY_BASE}/agent/${agentId}`,
    },
    warning: public_key_jwk ? "Store your private key securely. AIVIL does not store it."
      : "No private key was issued. To sign actions, create the agent with your own public_key_jwk.",
  });
});

app.get("/agents", requireApiKey, async (req, res) => {
  // Demo mode — return demo agents
  if (req.isDemo) return res.json({ success: true, demo: true, agents: DEMO_AGENTS });
  const { data: agents, error } = await supabase.from("agents").select("*").eq("developer_id", req.developerId).order("born_at", { ascending: false });
  if (error) throw new Error(`Agent list failed: ${error.message}`);
  res.json({ success: true, agents: agents.map(shownAgent), count: agents.length });
});

app.get("/agents/name/:name", requireApiKey, async (req, res) => {
  if (req.isDemo) {
    const found = DEMO_AGENTS.find((a) => a.name === req.params.name);
    return found ? res.json({ success: true, demo: true, agent: found }) : notDemoAgent(res);
  }
  // An agent key looks only at its own agent. Any other name is refused, whether
  // or not such an agent exists.
  if (req.keyAgentId) {
    const { data: own } = must(await supabase.from("agents").select("*").eq("developer_id", req.developerId).eq("id", req.keyAgentId).single());
    return own?.name === req.params.name ? res.json({ success: true, agent: shownAgent(own) }) : agentKeyForbidden(res);
  }
  const { data: agent } = must(await supabase.from("agents").select("*").eq("developer_id", req.developerId).eq("name", req.params.name).limit(1).single());
  if (!agent) return res.status(404).json({ error: "Agent not found" });
  res.json({ success: true, agent: shownAgent(agent) });
});

app.get("/agents/:id", requireApiKey, async (req, res) => {
  if (req.isDemo) {
    const found = demoAgent(req.params.id);
    return found ? res.json({ success: true, demo: true, agent: found }) : notDemoAgent(res);
  }
  const { data: agent } = must(await supabase.from("agents").select("*").eq("id", req.params.id).eq("developer_id", req.developerId).single());
  if (!agent) return res.status(404).json({ error: "Agent not found" });
  res.json({ success: true, agent: shownAgent(agent) });
});

// A parent's tighter rules reach its helpers, and theirs. A helper left with
// nothing it may do is suspended, because an empty list would mean "anything".
const tightenHelpers = async (parentId, parentPolicy, newLimit, developerId) => {
  const { data: helpers } = must(await supabase.from("agents").select("id, policy").eq("parent_id", parentId).eq("developer_id", developerId));
  for (const h of helpers) {
    const limit = Math.min(h.policy.spending_limit ?? 100, newLimit ?? Infinity);
    const next = { ...delegation.tighten(parentPolicy, { ...h.policy, spending_limit: limit }), version: nextPolicyVersion() };
    const emptied = ["allowed_actions", "allowed_domains", "allowed_topics"].some((f) => h.policy[f]?.length && parentPolicy[f]?.length && !next[f].length);
    if (emptied) {
      must(await supabase.from("agents").update({ status: "suspended" }).eq("id", h.id).eq("status", "active"));
      continue;
    }
    must(await supabase.from("agents").update({ policy: next }).eq("id", h.id));
    must(await supabase.from("policy_history").insert({ agent_id: h.id, version: next.version, policy: next, changed_by: developerId, change_reason: "Parent's rules changed" }));
    await tightenHelpers(h.id, next, undefined, developerId);
  }
};

app.patch("/agents/:id/policy", requireApiKey, async (req, res) => {
  const { policy, change_reason } = req.body;
  if (!isObject(policy) || Object.keys(policy).length === 0) return res.status(400).json({ error: "policy object required" });
  const invalidPolicy = policyError(policy);
  if (invalidPolicy) return badRequest(res, invalidPolicy);

  if (!optionalStr(change_reason, 1000)) return badRequest(res, "change_reason must be text of up to 1000 characters");
  const { data: agent } = must(await supabase.from("agents").select("policy, policy_updated_at, parent_id").eq("id", req.params.id).eq("developer_id", req.developerId).single());
  if (!agent) return res.status(404).json({ error: "Agent not found" });

  // 24-hour change lock — enforced server-side
  if (agent.policy_updated_at) {
    const hoursSince = (Date.now() - new Date(agent.policy_updated_at).getTime()) / 36e5;
    if (hoursSince < 24) return res.status(429).json({ error: `Policy can only be changed once every 24 hours. Try again in ${Math.ceil(24 - hoursSince)} hour(s).` });
  }

  const newPolicy = { ...agent.policy, ...policy, version: nextPolicyVersion() };
  if (agent.parent_id) {
    const { data: parent } = must(await supabase.from("agents").select("policy").eq("id", agent.parent_id).single());
    const tooMuch = policy.spending_limit > (agent.policy.spending_limit ?? 100)
      ? "A helper's budget comes from its parent: delegate a new helper for more" : delegation.exceeds(parent.policy, newPolicy, true);
    if (tooMuch) return res.status(403).json({ error: tooMuch, code: "MORE_THAN_PARENT" });
  }
  const now = new Date().toISOString();

  // Claim the change first. Of two edits made from the same reading only one gets
  // the row, so neither can silently undo the other or slip past the 24h lock.
  const claim = supabase.from("agents").update({ policy_updated_at: now }).eq("id", req.params.id);
  const { data: claimed } = must(await (agent.policy_updated_at
    ? claim.eq("policy_updated_at", agent.policy_updated_at)
    : claim.is("policy_updated_at", null)).select("id"));
  if (!claimed?.length) return res.status(409).json({ error: "The policy was changed by another request. Read it again before changing it." });
  const release = () => supabase.from("agents").update({ policy_updated_at: agent.policy_updated_at }).eq("id", req.params.id);

  must(await supabase.from("policy_history").update({ active_to: now }).eq("agent_id", req.params.id).is("active_to", null));
  const { error: phErr } = await supabase.from("policy_history").insert({ agent_id: req.params.id, version: newPolicy.version, policy: newPolicy, changed_by: req.developerId, change_reason: change_reason || "Policy update" });
  if (phErr) { await release(); throw new Error(`Policy history insert failed: ${phErr.message}`); }

  const { error: updateErr } = await supabase.from("agents").update({ policy: newPolicy }).eq("id", req.params.id);
  if (updateErr) { await release(); throw new Error(`Policy update failed: ${updateErr.message}`); }

  await tightenHelpers(req.params.id, newPolicy, policy.spending_limit, req.developerId);
  res.json({ success: true, policy: newPolicy });
});

app.post("/agents/:id/suspend", requireApiKey, async (req, res) => {
  const { reason } = req.body;
  if (!optionalStr(reason, 1000)) return badRequest(res, "reason must be text of up to 1000 characters");
  const { data, error } = await supabase.from("agents").update({ status: "suspended" }).eq("id", req.params.id).eq("developer_id", req.developerId).is("retired_at", null).select("id").single();
  if (error || !data) return res.status(404).json({ error: "Agent not found, not yours, or retired" });

  // Audit log — only if ownership confirmed
  const { error: logErr } = await supabase.from("audit_log").insert({
    agent_id: req.params.id, developer_id: req.developerId,
    action_type: "SUSPEND", action_description: reason || "Manual suspension",
    verdict: "BLOCKED", reason: reason || "Manually suspended by developer",
    flags: ["MANUALLY_SUSPENDED"],
    signature: crypto.createHmac("sha256", SIGNING_SECRET).update(`suspend:${req.params.id}:${Date.now()}`).digest("hex"),
  });
  if (logErr) {
    console.error("Suspension log insert failed:", logErr.message);
    return res.status(500).json({ error: "The agent was suspended, but the record could not be saved" });
  }
  res.json({ success: true, message: "Agent suspended" });
});

app.post("/agents/:id/reactivate", requireApiKey, async (req, res) => {
  const { reason } = req.body;
  if (!optionalStr(reason, 1000)) return badRequest(res, "reason must be text of up to 1000 characters");
  const { data: agent } = must(await supabase.from("agents").select("id, status, parent_id").eq("id", req.params.id).eq("developer_id", req.developerId).single());
  if (!agent) return res.status(404).json({ error: "Agent not found or not yours" });
  if (agent.status === "retired") return res.status(400).json({ error: "Retired agents cannot be reactivated" });
  if (agent.parent_id) {
    const { data: parent } = must(await supabase.from("agents").select("status").eq("id", agent.parent_id).single());
    if (parent?.status !== "active") return res.status(409).json({ error: "Reactivate the agent it works for first" });
  }

  must(await supabase.from("audit_log").insert({
    agent_id: req.params.id, developer_id: req.developerId,
    action_type: "REACTIVATE", action_description: reason || "Manual reactivation",
    verdict: "APPROVED", reason: reason || "Human review completed. Agent reactivated.",
    flags: ["MANUALLY_REACTIVATED"],
    signature: crypto.createHmac("sha256", SIGNING_SECRET).update(`reactivate:${req.params.id}:${Date.now()}`).digest("hex"),
  }));
  // Conditional, so that a retirement arriving in between is not undone.
  const { data: revived } = must(await supabase.from("agents").update({ status: "active" }).eq("id", req.params.id).is("retired_at", null).select("id"));
  if (!revived?.length) return res.status(400).json({ error: "Retired agents cannot be reactivated" });
  res.json({ success: true, message: "Agent reactivated." });
});

app.post("/agents/:id/retire", requireApiKey, async (req, res) => {
  const { data, error } = await supabase.from("agents").update({ status: "retired", retired_at: new Date().toISOString() }).eq("id", req.params.id).eq("developer_id", req.developerId).select("id").single();
  if (error || !data) return res.status(404).json({ error: "Agent not found or not yours" });
  res.json({ success: true, message: "Agent retired. Full history preserved." });
});

// ─── AGENT KEYS (admin keys only) ─────────────────────────────────────────────
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const KEY_COLUMNS = "id, name, key_prefix, is_active, created_at, last_used_at, revoked_at";
const noSuchKey = (res) => res.status(404).json({ error: "No active key with that id for this agent" });

// The developer's own agent, or null after the response has been sent.
const keyAgent = async (req, res) => {
  if (req.isDemo) { res.status(403).json({ error: "The demo key cannot manage keys", demo: true }); return null; }
  const { data: agent } = must(await supabase.from("agents").select("id, status").eq("id", req.params.id).eq("developer_id", req.developerId).single());
  if (!agent) res.status(404).json({ error: "Agent not found or not yours" });
  return agent;
};

// The key itself is returned here once and only its hash is stored.
const sendNewKey = (res, agentId, id, name, key) => res.set("Cache-Control", "no-store").json({
  success: true,
  key: { id, name, agent_id: agentId, scope: "agent" },
  api_key: key,
  message: "Save this agent key — it will not be shown again",
});

app.get("/agents/:id/keys", requireApiKey, async (req, res) => {
  const agent = await keyAgent(req, res);
  if (!agent) return;
  const { data: keys } = must(await supabase.from("api_keys").select(KEY_COLUMNS).eq("developer_id", req.developerId).eq("agent_id", agent.id).order("created_at", { ascending: false }));
  res.json({ success: true, keys });
});

app.post("/agents/:id/keys", requireApiKey, async (req, res) => {
  // Refuse anything else, so nobody believes they chose a key's permissions.
  const stray = Object.keys(req.body || {}).find((k) => k !== "name");
  if (stray !== undefined) return badRequest(res, `Unexpected field: ${stray.slice(0, 50)}`);
  const name = req.body?.name === undefined ? "Agent key" : req.body.name;
  if (!validStr(name, 100)) return badRequest(res, "name must be 1–100 characters");
  const agent = await keyAgent(req, res);
  if (!agent) return;
  if (agent.status === "retired") return badRequest(res, "Retired agents cannot get new keys");
  const { key, hash, prefix } = generateApiKey("agent");
  const { data, error } = await supabase.from("api_keys").insert({
    developer_id: req.developerId, agent_id: agent.id, scope: "agent", name, key_hash: hash, key_prefix: prefix,
  }).select("id").single();
  if (error) throw new Error(`Agent key insert failed: ${error.message}`);
  sendNewKey(res, agent.id, data.id, name, key);
});

app.post("/agents/:id/keys/:keyId/rotate", requireApiKey, async (req, res) => {
  const agent = await keyAgent(req, res);
  if (!agent) return;
  if (agent.status === "retired") return badRequest(res, "Retired agents cannot get new keys");
  if (!isUuid(req.params.keyId)) return noSuchKey(res);
  const { key, hash, prefix } = generateApiKey("agent");
  const { data } = must(await supabase.rpc("rotate_agent_key", {
    p_developer_id: req.developerId, p_agent_id: agent.id, p_key_id: req.params.keyId, p_key_hash: hash, p_key_prefix: prefix,
  }));
  if (data?.result === "not_found") return noSuchKey(res);
  if (data?.result !== "rotated") throw new Error(`Key rotation failed: ${JSON.stringify(data)}`);
  sendNewKey(res, agent.id, data.id, data.name, key);
});

app.post("/agents/:id/keys/:keyId/revoke", requireApiKey, async (req, res) => {
  const agent = await keyAgent(req, res);
  if (!agent) return;
  if (!isUuid(req.params.keyId)) return noSuchKey(res);
  // Only agent keys can be revoked here, so an admin cannot lock themselves out.
  const { data } = must(await supabase.from("api_keys").update({ is_active: false, revoked_at: new Date().toISOString() })
    .eq("id", req.params.keyId).eq("developer_id", req.developerId).eq("agent_id", agent.id).eq("scope", "agent").eq("is_active", true)
    .select("id"));
  if (!data?.length) return noSuchKey(res);
  res.json({ success: true, message: "Key revoked" });
});

// ─── ADMIN KEYS (account owner only) ──────────────────────────────────────────
// No API key works here, not even an admin key: whoever holds a leaked key must
// not be able to replace it or lock the owner out. These routes take the session
// token from /auth/login, and every change also needs the password.
const requireOwner = async (req, res, next) => {
  const auth = req.headers.authorization;
  const token = auth?.startsWith("Bearer ") ? auth.slice(7) : "";
  if (token.startsWith("aivil_")) {
    return res.status(403).json({ error: "API keys cannot manage admin keys or approvals. Sign in with your email and password.", code: "LOGIN_REQUIRED" });
  }
  const expired = () => res.status(401).json({ error: "Sign in again: your session is missing or has expired", code: "SESSION_EXPIRED" });
  if (!token || token.length > 4096) return expired();
  const { data, error } = await supabase.auth.getUser(token);
  if (error || !data?.user?.id || !data.user.email) return expired();
  const { data: dev } = must(await supabase.from("developers").select("id").eq("id", data.user.id).single());
  if (!dev) return res.status(403).json({ error: "This login has no developer account" });
  req.developerId = dev.id;
  req.ownerEmail  = data.user.email;
  res.set("Cache-Control", "no-store");
  next();
};

// Counts wrong passwords only. Counted per account and address, so guessing from
// elsewhere cannot lock the owner out.
const passwordFailureLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 5,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (req, res) => !res.locals.wrongPassword,
  keyGenerator: (req) => `${req.developerId}|${byIp(req)}`,
  message: { error: "Too many wrong passwords. Try again in 15 minutes.", code: "REAUTH_LIMITED" },
  standardHeaders: true, legacyHeaders: false,
  validate: { xForwardedForHeader: false },
});

const requirePassword = async (req, res, next) => {
  const password = req.body?.password;
  if (!validStr(password, 128)) return badRequest(res, "password is required for this action");
  const client = newAuthClient();
  const { data, error } = await client.auth.signInWithPassword({ email: req.ownerEmail, password });
  // Only a refused password counts as a guess. An outage is not the owner's fault.
  if (error && error.status !== 400) {
    console.error("Password check failed:", error.message);
    return res.status(503).json({ error: "The password could not be checked. Try again." });
  }
  if (error || data?.user?.id !== req.developerId) {
    res.locals.wrongPassword = true;
    await res.locals.onWrongPassword?.();
    return res.status(403).json({ error: "Wrong password", code: "REAUTH_FAILED" });
  }
  // The check opened a session of its own; end it.
  await client.auth.signOut({ scope: "local" }).catch(() => {});
  next();
};

const onlyFields = (req, res, fields) => {
  const stray = Object.keys(req.body || {}).find((k) => !fields.includes(k));
  if (stray !== undefined) badRequest(res, `Unexpected field: ${stray.slice(0, 50)}`);
  return stray === undefined;
};
const noSuchAdminKey = (res) => res.status(404).json({ error: "No active admin key with that id" });
const logAdminKey = (req, what, id) => console.log(`Admin key ${what}: developer=${req.developerId} key=${id}`);
// The key itself is returned here once and only its hash is stored.
const sendNewAdminKey = (res, id, name, key) => res.json({
  success: true,
  key: { id, name, scope: "admin" },
  api_key: key,
  message: "Save this admin key — it will not be shown again",
});

app.get("/account/keys", requireOwner, async (req, res) => {
  const { data: keys } = must(await supabase.from("api_keys").select(KEY_COLUMNS).eq("developer_id", req.developerId).eq("scope", "admin").order("created_at", { ascending: false }));
  res.json({ success: true, keys });
});

app.post("/account/keys", requireOwner, passwordFailureLimiter, requirePassword, async (req, res) => {
  if (!onlyFields(req, res, ["password", "name"])) return;
  const name = req.body.name === undefined ? "Admin key" : req.body.name;
  if (!validStr(name, 100)) return badRequest(res, "name must be 1–100 characters");
  const { key, hash, prefix } = generateApiKey("admin");
  const { data, error } = await supabase.from("api_keys").insert({
    developer_id: req.developerId, scope: "admin", name, key_hash: hash, key_prefix: prefix,
  }).select("id").single();
  if (error) throw new Error(`Admin key insert failed: ${error.message}`);
  logAdminKey(req, "created", data.id);
  sendNewAdminKey(res, data.id, name, key);
});

app.post("/account/keys/:keyId/rotate", requireOwner, passwordFailureLimiter, requirePassword, async (req, res) => {
  if (!onlyFields(req, res, ["password"])) return;
  if (!isUuid(req.params.keyId)) return noSuchAdminKey(res);
  const { key, hash, prefix } = generateApiKey("admin");
  const { data } = must(await supabase.rpc("rotate_admin_key", {
    p_developer_id: req.developerId, p_key_id: req.params.keyId, p_key_hash: hash, p_key_prefix: prefix,
  }));
  if (data?.result === "not_found") return noSuchAdminKey(res);
  if (data?.result !== "rotated") throw new Error(`Key rotation failed: ${JSON.stringify(data)}`);
  logAdminKey(req, "rotated", `${req.params.keyId} -> ${data.id}`);
  sendNewAdminKey(res, data.id, data.name, key);
});

// Revoking the last admin key is allowed, for emergencies: the owner can still
// sign in and create a new one.
app.post("/account/keys/:keyId/revoke", requireOwner, passwordFailureLimiter, requirePassword, async (req, res) => {
  if (!onlyFields(req, res, ["password"])) return;
  if (!isUuid(req.params.keyId)) return noSuchAdminKey(res);
  const { data } = must(await supabase.from("api_keys").update({ is_active: false, revoked_at: new Date().toISOString() })
    .eq("id", req.params.keyId).eq("developer_id", req.developerId).eq("scope", "admin").eq("is_active", true)
    .select("id"));
  if (!data?.length) return noSuchAdminKey(res);
  logAdminKey(req, "revoked", req.params.keyId);
  res.json({ success: true, message: "Key revoked" });
});

// ─── AUDIT ────────────────────────────────────────────────────────────────────
const inactiveVerdict = (res, agentId, status) => res.json({
  success: true,
  verdict: { status: "BLOCKED", reason: `Agent is ${status}.`, flags: ["AGENT_NOT_ACTIVE"], agent_id: agentId, timestamp: new Date().toISOString(), signature_status: "not_provided" }
});

// Rules that depend only on the policy and the action. Returns null if none block.
const ruleBlock = (policy, action) => {
  const block = (flag, reason) => ({ flag, reason });
  const desc = (action.description || "").toLowerCase();
  if (!storedPolicyUsable(policy)) return block("INVALID_POLICY", "This agent's saved policy is invalid. Update it before the agent can act.");

  // Universal blocks (hardcoded — cannot be overridden by policy)
  const universal = ["adult", "porn", "illegal", "piracy", "impersonate"].find((k) => desc.includes(k));
  if (universal) return block("UNIVERSAL_BLOCK", `Universal block: "${universal}" is prohibited for all agents.`);
  // A domain that cannot be read cannot be checked, so it does not get through.
  if (action.domain && policy.restricted_domains?.length && !hostOf(action.domain)) {
    return block("INVALID_DOMAIN", "The domain is not a host name, so the domain rules cannot be checked.");
  }
  if ((policy.restricted_domains || []).some((p) => domainMatches(p, action.domain))) {
    return block("RESTRICTED_DOMAIN", `Domain "${action.domain}" is restricted by policy.`);
  }
  const topic = (policy.blocked_topics || []).find((t) => desc.includes(String(t).toLowerCase()));
  if (topic) return block("BLOCKED_TOPIC", `Topic "${topic}" is blocked.`);
  const allowed = policy.allowed_topics || [];
  if (allowed.length > 0 && !allowed.some((t) => desc.includes(String(t).toLowerCase()))) {
    return block("NOT_IN_ALLOWED_TOPICS", `Outside allowed topics: ${allowed.join(", ")}.`);
  }
  return null;
};

// Every outcome the database could choose, each with its own signature.
const buildOutcomes = async (agent, action, amount, timestamp, held, companyRules, overTotal) => {
  const policy = agent.policy ?? {};
  // The agent's own rules first, then the company's blocks and its daily total.
  const blocked = ruleBlock(storedPolicyUsable(policy) ? company.addBlocks(policy, companyRules) : policy, action)
    || (overTotal && { flag: "COMPANY_DAILY_LIMIT", reason: overTotal });
  // At or above the threshold a person has to agree. "approved" is then not even
  // offered to the database, so an older record_audit cannot choose it: it fails,
  // nothing is recorded and the caller gets no verdict.
  const overThreshold = amount > 0 && amount >= (policy.requires_human_signoff_over ?? 50);
  const needsSignoff = overThreshold || held.length > 0;
  const why = [
    ...held.map((r) => r.warning),
    ...(overThreshold || !held.length ? [`$${amount} requires human approval (threshold: $${policy.requires_human_signoff_over ?? 50}).`] : ["A person must check it first."]),
  ].join(" ");
  const choices = blocked
    ? { blocked: ["BLOCKED", blocked.reason, [blocked.flag]] }
    : {
        ...(!needsSignoff && { approved: ["APPROVED", "All policy checks passed.", []] }),
        escalate:   ["ESCALATE", why, ["NEEDS_SIGNOFF", ...held.map((r) => r.flag)]],
        over_limit: ["BLOCKED", `This $${amount} action would bring daily spend to $\{projected}, exceeding the $${policy.spending_limit ?? 100} limit.`, ["EXCEEDS_DAILY_LIMIT"]],
      };
  const outcomes = {};
  for (const [name, [verdict, reason, flags]] of Object.entries(choices)) {
    for (const [suffix, all] of [["", flags], ["_suspend", [...flags, "AUTO_SUSPENDED_ROGUE"]]]) {
      const signature = await signVerdict({ status: verdict, agent_id: agent.id, timestamp, flags: all });
      outcomes[name + suffix] = { verdict, reason, flags: all, signature };
    }
  }
  return outcomes;
};

app.post("/agents/:id/audit", auditLimiter, requireApiKey, async (req, res) => {
  // ── Accept both nested { action:{...} } and flat fields ──
  let { action } = req.body;
  const allowedTop = action === undefined ? FLAT_FIELDS : new Set(["action"]);
  const strayTop = Object.keys(req.body).find((k) => !allowedTop.has(k));
  if (strayTop !== undefined) return badRequest(res, `Unexpected field: ${strayTop.slice(0, 50)}`);
  if (req.body.amount !== undefined && req.body.action_amount !== undefined) return badRequest(res, "Send one amount field");
  if (req.body.type !== undefined && req.body.action_type !== undefined) return badRequest(res, "Send one type field");
  if (action === undefined && (req.body.type || req.body.action_type)) {
    action = {
      type:        req.body.type || req.body.action_type,
      amount:      req.body.amount !== undefined ? req.body.amount : req.body.action_amount,
      domain:      req.body.domain      || req.body.action_domain      || "",
      description: req.body.description || "",
    };
  }
  if (!action || typeof action !== "object" || Array.isArray(action)) return res.status(400).json({ error: "action must be an object" });
  const strayField = Object.keys(action).find((k) => !ACTION_FIELDS.has(k));
  if (strayField !== undefined) return badRequest(res, `Unexpected field: action.${strayField.slice(0, 50)}`);
  if (!optionalStr(action.signed_at, 64)) return badRequest(res, "action.signed_at must be text");
  if (!optionalStr(action.description, 2000)) return badRequest(res, "action.description must be text of up to 2000 characters");
  if (!optionalStr(action.domain, 253)) return badRequest(res, "action.domain must be text of up to 253 characters");
  if (!optionalStr(action.type, 64)) return badRequest(res, "action.type must be text of up to 64 characters");
  if (!optionalStr(action.agent_signature, 512)) return badRequest(res, "action.agent_signature must be text");

  if (action.amount === undefined && !NON_FINANCIAL_TYPES.has(action.type)) {
    return badRequest(res, "action.amount is required for this action type (use 0 if it costs nothing)");
  }
  if (action.amount !== undefined && !isAmount(action.amount)) {
    return badRequest(res, `action.amount must be a number from 0 to ${MAX_AMOUNT} with at most 2 decimals`);
  }
  const amount = action.amount ?? 0;

  // Demo mode — run real policy logic without DB
  if (req.isDemo) {
    if (!demoAgent(req.params.id)) return notDemoAgent(res);
    const { spending_limit: limit, requires_human_signoff_over: signoff = 50 } = demoAgent(req.params.id).policy;
    const domain = (action.domain || "").toLowerCase();
    const desc   = (action.description || "").toLowerCase();
    const BLOCKED_DOMAINS = ["gambling","adult","casino","crypto","porn"];
    const BLOCKED_TOPICS  = ["gambling","adult","illegal","crypto"];
    let status = "APPROVED", reason = "All policy checks passed.", flags = [];
    if (BLOCKED_DOMAINS.some(d => domain.includes(d))) {
      status = "BLOCKED"; reason = `Domain "${domain}" is restricted by policy.`; flags = ["RESTRICTED_DOMAIN"];
    } else if (BLOCKED_TOPICS.some(t => desc.includes(t))) {
      status = "BLOCKED"; reason = "Action description contains a blocked topic."; flags = ["BLOCKED_TOPIC"];
    } else if (amount > limit) {
      status = "BLOCKED"; reason = `$${amount} exceeds demo spending limit of $${limit}.`; flags = ["EXCEEDS_SPENDING_LIMIT"];
    } else if (risksIn(action.description).length) {
      status = "ESCALATE"; reason = `${risksIn(action.description)[0].warning} A person must check it first.`; flags = ["NEEDS_SIGNOFF", risksIn(action.description)[0].flag];
    } else if (amount > 0 && amount >= signoff) {
      status = "ESCALATE"; reason = `$${amount} requires human approval (threshold: $${signoff}).`; flags = ["NEEDS_SIGNOFF"];
    }
    // Deliberately unsigned and unlogged, so it cannot pass as a real approval.
    const message = status === "APPROVED" ? "DEMO: would be approved. Nothing was authorised or recorded."
      : status === "BLOCKED" ? `DEMO: would be blocked. ${reason}` : `DEMO: would be escalated. ${reason}`;
    return res.json({ success: true, demo: true, verdict: {
      demo: true, status, reason, flags, message, agent_id: req.params.id,
      signature: null, audit_id: null, timestamp: new Date().toISOString(),
    } });
  }

  // ── Monthly quota check ──
  const devPlan     = req.developer?.plan || "free";
  const monthlyLimit = PLAN_LIMITS[devPlan]?.audits_per_month;
  if (monthlyLimit && monthlyLimit !== Infinity) {
    const startOfMonth = new Date(); startOfMonth.setDate(1); startOfMonth.setHours(0, 0, 0, 0);
    const { count: auditCount } = must(await supabase.from("audit_log").select("id", { count: "exact", head: true }).eq("developer_id", req.developerId).gte("created_at", startOfMonth.toISOString()));
    if (auditCount !== null && auditCount >= monthlyLimit) {
      return res.status(429).json({ error: `Monthly audit limit reached (${monthlyLimit.toLocaleString()}). Upgrade at https://aivildev.com/pricing`, plan: devPlan, limit: monthlyLimit, used: auditCount });
    }
  }



  // The database decides under a row lock. It only refuses to decide if the policy
  // changed after we read it, so read again and retry.
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: agent } = must(await supabase.from("agents").select("*").eq("id", req.params.id).eq("developer_id", req.developerId).single());
    if (!agent) return res.status(404).json({ error: "Agent not found" });
    if (agent.status !== "active") return inactiveVerdict(res, agent.id, agent.status);

    // ── Optional ECDSA signature ──
    // Unsigned actions are accepted, so a signature proves nothing about who else
    // may act as this agent. One that is sent must check out, or the answer is no.
    let signatureStatus = "not_provided";
    if (action.agent_signature) {
      let ok = false;
      if (agent.public_key_jwk) {
        try {
          const jwk = typeof agent.public_key_jwk === "string" ? JSON.parse(agent.public_key_jwk) : agent.public_key_jwk;
          const actionHash = await realHash({ agentId: agent.id, action: { ...action, agent_signature: undefined }, timestamp: action.signed_at });
          ok = await verifyAgentSignature(actionHash, action.agent_signature, jwk);
        } catch { ok = false; }
      }
      if (!ok) {
        const reason = agent.public_key_jwk
          ? "Agent signature verification failed. Possible tampering."
          : "A signature was sent, but this agent has no public key to check it with.";
        const tv = { status: "BLOCKED", reason, flags: ["INVALID_SIGNATURE", "POSSIBLE_TAMPERING"], agent_id: agent.id, timestamp: new Date().toISOString(), signature_status: "failed" };
        tv.signature = await signVerdict({ status: tv.status, agent_id: agent.id, timestamp: tv.timestamp, flags: tv.flags });
        return res.json({ success: true, verdict: tv });
      }
      signatureStatus = "verified";
    }

    const timestamp = new Date().toISOString();
    // Everything besides the amount that makes this wait for a person.
    const usable = storedPolicyUsable(agent.policy ?? {});
    const held = [...risksIn(action.description), ...(usable ? outsideScope(agent.policy ?? {}, action, amount, domainMatches) : [])];
    if (amount > 0) {
      const { data: past } = must(await supabase.from("audit_log").select("verdict")
        .eq("developer_id", req.developerId).eq("agent_id", agent.id)
        .order("created_at", { ascending: false }).limit(RECENT));
      held.push(...poorRecord((past || []).map((p) => p.verdict)));
    }
    const companyRules = await company.read(req.developerId);
    // A lower company threshold makes it wait, like the agent's own would.
    const threshold = companyRules.requires_human_signoff_over;
    if (threshold !== null && amount > 0 && amount >= threshold) {
      held.push({ flag: "COMPANY_APPROVAL_LIMIT", warning: `$${amount} requires human approval (company threshold: $${threshold}).` });
    }
    const overTotal = await company.overTotal(req.developerId, companyRules, amount);
    const outcomes = await buildOutcomes(agent, action, amount, timestamp, held, companyRules, overTotal);
    // A helper short of budget may borrow from the agent it works for, only for an
    // action that would otherwise be approved without a person.
    if (agent.parent_id && amount > 0 && outcomes.approved) {
      const { error: loanError } = await supabase.rpc("borrow_budget", { p_developer_id: req.developerId, p_agent_id: agent.id, p_amount: amount });
      if (loanError) console.error("Budget sharing failed:", loanError.message);
    }
    const { data, error } = await supabase.rpc("record_audit", {
      p_developer_id: req.developerId,
      p_agent_id: agent.id,
      p_policy: agent.policy,
      p_amount: amount,
      // key_id is ours, not the caller's: it binds an escalation to the key that asked.
      p_action: { type: action.type || "", domain: action.domain || "", description: action.description || "", key_id: req.keyId,
        needs_review: held.length > 0 },
      p_now: timestamp,
      p_outcomes: outcomes,
    });

    // An error means the transaction was rolled back, or we cannot tell. Either way: no verdict.
    if (!error && data?.result === "policy_changed") continue;
    if (!error && data?.result === "not_found") return res.status(404).json({ error: "Agent not found" });
    if (!error && data?.result === "inactive") return inactiveVerdict(res, agent.id, data.status);
    if (error || data?.result !== "recorded" || !data.audit_id) {
      console.error("Audit transaction failed:", error?.message || JSON.stringify(data));
      break;
    }

    const { verdict: status, reason, flags, audit_id, signature, auto_suspended } = data;
    // Present when a person can now approve this action.
    const approval = status === "ESCALATE" && data.approval_id
      ? { approval_id: data.approval_id, approval: { status: "pending", expires_at: data.approval_expires_at } } : {};
    if (approval.approval_id) {
      fireWebhook(req.developerId, "approval.requested", { agent_id: agent.id, agent_name: agent.name, approval_id: data.approval_id, amount });
      if (req.developer?.email) sendApprovalNotice(req.developerId, req.developer.email, agent.name, amount);
    }

    // ── Fire webhooks and alerts ──
    if (status === "BLOCKED") fireWebhook(req.developerId, "audit.blocked", { agent_id: agent.id, agent_name: agent.name, verdict: status, reason, flags, audit_id });
    if (auto_suspended) {
      fireWebhook(req.developerId, "agent.suspended", { agent_id: agent.id, agent_name: agent.name, reason: "Auto-suspended: too many blocked requests" });
      try { if (typeof sendRogueAlert === "function" && req.developer?.email) sendRogueAlert(req.developer.email, agent.name, agent.id); } catch (e) { console.error("Rogue alert failed:", e.message); }
    }

    return res.json({
      success: true,
      verdict: {
        status, reason, flags,
        agent_id: agent.id,
        agent_registry: `${REGISTRY_BASE}/agent/${agent.id}`,
        timestamp, signature,
        signature_status: signatureStatus,
        audit_id,
        auto_suspended,
        ...approval,
        ...(auto_suspended && { suspension_notice: "Agent auto-suspended. Human review required." }),
      }
    });
  }

  res.status(503).json({ error: "The action could not be recorded. Do not proceed." });
});

// ─── APPROVALS ────────────────────────────────────────────────────────────────
// An escalated action becomes a request. The account owner, signed in with their
// password, approves or rejects it; the agent's key then claims it, once, for
// exactly that action. AIVIL releases permission. It never performs the action
// and cannot confirm that it happened.
const APPROVAL_STATES = ["pending", "approved", "rejected", "expired", "cancelled", "claimed", "reported_executed", "reported_failed"];
const shownApproval = (r) => ({
  id: r.id, agent_id: r.agent_id, status: r.state,
  action: { type: r.action_type, domain: r.action_domain, amount: r.action_amount, description: r.action_description },
  policy_reason: r.policy_reason, warnings: risksIn(r.action_description).map((x) => x.warning), created_at: r.created_at, expires_at: r.expires_at,
  decided_at: r.decided_at, execute_by: r.execute_by, claimed_at: r.claimed_at,
  reported_at: r.reported_at, external_ref: r.external_ref, cancel_reason: r.cancel_reason,
});
const notesFor = (r, past) => {
  const notes = [];
  if (r.action_domain && past.length && !past.some((p) => p.action_domain === r.action_domain)) {
    notes.push("New website for this agent: nothing sent there has passed without approval before.");
  }
  const amounts = past.map((p) => Number(p.action_amount)).filter((n) => n > 0);
  if (amounts.length >= 5 && Number(r.action_amount) > 3 * Math.max(...amounts)) {
    notes.push("Much larger than this agent's usual amounts.");
  }
  return notes;
};
const noSuchApproval = (res) => res.status(404).json({ error: "Approval request not found" });
// Any doubt means no: an error, or an answer we do not understand, releases nothing.
const approvalsDown = (res, why) => {
  console.error("Approvals unavailable:", why);
  return res.status(503).json({ error: "Approvals cannot be reached right now. Do not proceed.", code: "APPROVALS_UNAVAILABLE" });
};
const approvalCall = async (fn, args) => {
  const { data, error } = await supabase.rpc(fn, args);
  if (error || !data) throw Object.assign(new Error(error?.message || "no result"), { approvals: true });
  return data;
};
// Records what has run out before anything is shown.
const withApprovals = (handler) => async (req, res) => {
  try {
    await approvalCall("expire_approvals", { p_developer_id: req.developerId });
    await handler(req, res);
  } catch (e) {
    if (res.headersSent) throw e;
    approvalsDown(res, e.message);
  }
};
const approvalRows = async (query) => {
  const { data, error } = await query;
  if (error && error.code !== "PGRST116") throw new Error(error.message);
  return data;
};

app.get("/approvals", requireOwner, withApprovals(async (req, res) => {
  const { status, limit = "50" } = req.query;
  if (status !== undefined && !APPROVAL_STATES.includes(status)) return badRequest(res, "Unknown status");
  const max = Number(limit);
  if (!Number.isInteger(max) || max < 1 || max > 100) return badRequest(res, "limit must be a whole number from 1 to 100");
  let query = supabase.from("approval_requests").select("*").eq("developer_id", req.developerId);
  if (status) query = query.eq("state", status);
  const found = await approvalRows(query.order("created_at", { ascending: false }).limit(max));
  const agents = await approvalRows(supabase.from("agents").select("id, name").eq("developer_id", req.developerId));
  const names = new Map(agents.map((a) => [a.id, a.name]));
  const history = new Map();
  for (const id of new Set(found.filter((r) => r.state === "pending").map((r) => r.agent_id))) {
    // Missing history only means fewer notes, never a hidden request.
    const { data } = await supabase.from("audit_log").select("action_domain, action_amount")
      .eq("developer_id", req.developerId).eq("agent_id", id).eq("verdict", "APPROVED")
      .order("created_at", { ascending: false }).limit(200);
    history.set(id, data || []);
  }
  res.json({ success: true, approvals: found.map((r) => ({ ...shownApproval(r), agent_name: names.get(r.agent_id),
    notes: r.state === "pending" ? notesFor(r, history.get(r.agent_id)) : [] })) });
}));

const ownApproval = (req) => approvalRows(supabase.from("approval_requests").select("*")
  .eq("id", req.params.approvalId).eq("developer_id", req.developerId).single());

app.get("/approvals/:approvalId", requireOwner, withApprovals(async (req, res) => {
  if (!isUuid(req.params.approvalId)) return noSuchApproval(res);
  const found = await ownApproval(req);
  if (!found) return noSuchApproval(res);
  const events = await approvalRows(supabase.from("approval_events").select("event, actor_type, detail, created_at")
    .eq("request_id", found.id).order("id", { ascending: true }));
  res.json({ success: true, approval: shownApproval(found), events });
}));

const DECISION_ERRORS = {
  expired:        [410, "This request has expired"],
  wrong_state:    [409, "This request has already been decided or used"],
  agent_inactive: [409, "The agent is not active"],
  policy_changed: [409, "The agent's policy changed after this request was made"],
  key_revoked:    [409, "The key that made this request has been revoked"],
  over_limit:     [409, "Approving this would take the agent over its daily spending limit"],
};
const decide = async (req, res, approve) => {
  if (!isUuid(req.params.approvalId)) return noSuchApproval(res);
  const data = await approvalCall("decide_approval", {
    p_developer_id: req.developerId, p_request_id: req.params.approvalId, p_approve: approve,
  });
  if (data.result === "not_found") return noSuchApproval(res);
  if (data.result === "ok" || data.result === "unchanged") {
    return res.json({ success: true, status: data.state, message: data.state === "approved"
      ? "Approved. The agent has one hour to claim it. Nothing has been carried out." : "Rejected." });
  }
  if (!Object.hasOwn(DECISION_ERRORS, data.result)) return approvalsDown(res, `unknown result ${data.result}`);
  const [code, error] = DECISION_ERRORS[data.result];
  res.status(code).json({ success: false, error, code: data.result.toUpperCase(), status: data.state });
};

// A wrong password on an approval goes into that request's history.
const recordWrongPassword = (req, res, next) => {
  res.locals.onWrongPassword = async () => {
    if (!isUuid(req.params.approvalId)) return;
    if (!(await ownApproval(req))) return;
    await approvalCall("approval_event", {
      p_request_id: req.params.approvalId, p_event: "approve_refused", p_actor_type: "owner",
      p_actor_id: req.developerId, p_detail: { code: "wrong_password" },
    }).catch((e) => e.approvals || Promise.reject(e));
  };
  next();
};

// Approving needs the password again, so a stolen session alone cannot do it.
app.post("/approvals/:approvalId/approve", requireOwner, passwordFailureLimiter, recordWrongPassword, requirePassword, withApprovals(async (req, res) => {
  if (!onlyFields(req, res, ["password"])) return;
  await decide(req, res, true);
}));

// Rejecting only takes permission away, so the session is enough.
app.post("/approvals/:approvalId/reject", requireOwner, withApprovals(async (req, res) => {
  if (!onlyFields(req, res, [])) return;
  await decide(req, res, false);
}));

app.get("/agents/:id/approvals/:approvalId", requireApiKey, async (req, res) => {
  if (req.isDemo || !isUuid(req.params.approvalId)) return noSuchApproval(res);
  await withApprovals(async () => {
    const found = await ownApproval(req);
    if (!found || found.agent_id !== req.params.id) return noSuchApproval(res);
    res.json({ success: true, approval: shownApproval(found) });
  })(req, res);
});

const CLAIM_ERRORS = {
  not_approved:    [409, "The owner has not approved this request yet"],
  rejected:        [409, "The owner rejected this request"],
  cancelled:       [409, "This request was cancelled"],
  expired:         [410, "This approval has expired"],
  already_claimed: [409, "This approval has already been used"],
  mismatch:        [409, "The action is not the one that was approved"],
  wrong_key:       [409, "Only the API key that made the request can use it"],
  key_revoked:     [409, "That API key has been revoked"],
  agent_inactive:  [409, "The agent is not active"],
  policy_changed:  [409, "The agent's policy changed after this request was made"],
  over_limit:      [409, "Using this would take the agent over its daily spending limit"],
};

app.post("/agents/:id/approvals/:approvalId/claim", auditLimiter, requireApiKey, async (req, res) => {
  if (!isUuid(req.params.approvalId)) return noSuchApproval(res);
  if (!onlyFields(req, res, ["action"])) return;
  const { action } = req.body;
  if (!isObject(action) || Object.keys(action).some((k) => !["type", "amount", "domain", "description"].includes(k))) {
    return badRequest(res, "action must hold type, amount, domain and description, as audited");
  }
  if (!optionalStr(action.type, 64) || !optionalStr(action.domain, 253) || !optionalStr(action.description, 2000)) {
    return badRequest(res, "action.type, action.domain and action.description must be text");
  }
  if (!isAmount(action.amount)) return badRequest(res, "action.amount must be the approved amount");
  await withApprovals(async () => {
    // The company's rules may have tightened since this was approved.
    const rules = await company.read(req.developerId);
    const blocked = ruleBlock(company.addBlocks({}, rules), action);
    const refusal = blocked?.reason || await company.overTotal(req.developerId, rules, action.amount);
    if (refusal) return res.status(409).json({ success: false, claimed: false, error: refusal, code: "COMPANY_RULES" });
    const data = await approvalCall("claim_approval", {
      p_developer_id: req.developerId, p_agent_id: req.params.id, p_key_id: req.keyId, p_request_id: req.params.approvalId,
      // Filled in the same way as when the request was made.
      p_type: action.type || "unknown", p_domain: action.domain || "", p_amount: action.amount, p_description: action.description || "",
    });
    if (data.result === "not_found") return noSuchApproval(res);
    if (data.result === "ok") {
      return res.json({ success: true, claimed: true, approval_id: req.params.approvalId, claimed_at: data.claimed_at,
        message: "Approval taken, once, for this action. AIVIL has not performed it and cannot confirm that it happens." });
    }
    if (!Object.hasOwn(CLAIM_ERRORS, data.result)) return approvalsDown(res, `unknown result ${data.result}`);
    const [code, error] = CLAIM_ERRORS[data.result];
    res.status(code).json({ success: false, claimed: false, error, code: data.result.toUpperCase() });
  })(req, res);
});

const REPORT_ERRORS = {
  wrong_key:   "Only the API key that claimed it can report on it",
  conflict:    "A different outcome was already reported",
  not_claimed: "This approval has not been claimed",
};

app.post("/agents/:id/approvals/:approvalId/result", auditLimiter, requireApiKey, async (req, res) => {
  if (!isUuid(req.params.approvalId)) return noSuchApproval(res);
  if (!onlyFields(req, res, ["outcome", "reference"])) return;
  const { outcome, reference } = req.body;
  if (!["executed", "failed"].includes(outcome)) return badRequest(res, "outcome must be executed or failed");
  if (!optionalStr(reference, 200)) return badRequest(res, "reference must be text of up to 200 characters");
  await withApprovals(async () => {
    const data = await approvalCall("report_execution", {
      p_developer_id: req.developerId, p_agent_id: req.params.id, p_key_id: req.keyId, p_request_id: req.params.approvalId,
      p_outcome: outcome, p_reference: reference ?? null,
    });
    if (data.result === "not_found") return noSuchApproval(res);
    if (data.result === "ok" || data.result === "unchanged") {
      return res.json({ success: true, status: data.state, message: "Recorded as reported by the agent. AIVIL has not verified it." });
    }
    if (!Object.hasOwn(REPORT_ERRORS, data.result)) return approvalsDown(res, `unknown result ${data.result}`);
    res.status(409).json({ success: false, error: REPORT_ERRORS[data.result], code: data.result.toUpperCase() });
  })(req, res);
});

// Everything AIVIL gave permission for: requests it approved, and escalated ones
// the owner approved that the agent then claimed. For comparing with a service's
// own records. Admin keys only.
app.get("/audit/approved", requireApiKey, async (req, res) => {
  const since = req.query.since ?? new Date(Date.now() - 30 * 86400000).toISOString();
  if (typeof since !== "string" || Number.isNaN(Date.parse(since))) return badRequest(res, "since must be a date");
  if (req.isDemo) return res.json({ success: true, demo: true, complete: true, approved: [] });
  const from = new Date(since).toISOString();
  const { data: logs } = must(await supabase.from("audit_log").select("agent_id, action_type, action_amount, action_description, created_at")
    .eq("developer_id", req.developerId).eq("verdict", "APPROVED").gte("created_at", from).order("created_at", { ascending: false }).limit(1000));
  const { data: claims } = must(await supabase.from("approval_requests").select("agent_id, action_type, action_amount, action_description, claimed_at")
    .eq("developer_id", req.developerId).in("state", ["claimed", "reported_executed", "reported_failed"]).gte("claimed_at", from)
    .order("claimed_at", { ascending: false }).limit(1000));
  const shown = (r, at) => ({ agent_id: r.agent_id, type: r.action_type, amount: Number(r.action_amount), description: r.action_description, at: new Date(at).toISOString() });
  res.json({ success: true, complete: logs.length < 1000 && claims.length < 1000,
    approved: [...logs.map((r) => shown(r, r.created_at)), ...claims.map((r) => shown(r, r.claimed_at))] });
});

app.get("/agents/:id/audit", requireApiKey, async (req, res) => {
  if (req.isDemo && !demoAgent(req.params.id)) return notDemoAgent(res);
  if (req.isDemo) return res.json({ success: true, demo: true, logs: [
    { id:"log1", agent_id:req.params.id, action_type:"purchase", action_domain:"vendor.com", action_amount:45.50, action_description:"Buy software licenses", verdict:"APPROVED", reason:"All policy checks passed.", flags:[], signature:null, created_at:new Date(Date.now()-3600000).toISOString() },
    { id:"log2", agent_id:req.params.id, action_type:"purchase", action_domain:"casino.gambling", action_amount:200, action_description:"Buy credits on gambling site", verdict:"BLOCKED", reason:"Domain restricted by policy.", flags:["RESTRICTED_DOMAIN"], signature:null, created_at:new Date(Date.now()-7200000).toISOString() },
    { id:"log3", agent_id:req.params.id, action_type:"purchase", action_domain:"supplier.com", action_amount:75, action_description:"Request quote for hardware", verdict:"ESCALATE", reason:"Amount requires human approval.", flags:["NEEDS_SIGNOFF"], signature:null, created_at:new Date(Date.now()-10800000).toISOString() },
  ]});
  const { before } = req.query;
  const requested = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(requested) || requested < 1) return badRequest(res, "limit must be a positive whole number");
  if (before !== undefined && (typeof before !== "string" || Number.isNaN(Date.parse(before)))) return badRequest(res, "before must be a date");
  const limit = Math.min(requested, 200);
  let query = supabase.from("audit_log").select("*").eq("agent_id", req.params.id).eq("developer_id", req.developerId).order("created_at", { ascending: false }).limit(limit);
  if (before) query = query.lt("created_at", before);
  const { data: logs, error } = await query;
  if (error) throw new Error(`Audit log read failed: ${error.message}`);
  res.json({ success: true, logs });
});

// ─── VERIFY (PUBLIC — no auth) ────────────────────────────────────────────────
app.get("/verify/:agentId", async (req, res) => {
  const { data: agent } = must(await supabase.from("agents")
    .select("id, did, name, role, owner, jurisdiction, status, born_at, public_key, birth_hash")
    .eq("id", req.params.agentId).single());
  if (!agent) return res.status(404).json({ verified: false, error: "Agent not found" });
  res.json({
    // "verified" means the record exists. Nothing here checks who is calling.
    verified: true, identity_verified: false, agent_id: agent.id, did: agent.did,
    name: agent.name, role: agent.role, owner: agent.owner,
    status: agent.status,
    born_at: agent.born_at, public_key: publicKeyText(agent.public_key),
    registry_url: `${REGISTRY_BASE}/agent/${agent.id}`,
    birth_hash: agent.birth_hash, jurisdiction: agent.jurisdiction,
    verified_by: "AIVIL Registry", verified_at: new Date().toISOString(),
  });
});

// ─── ME ──────────────────────────────────────────────────────────────────────
app.get("/me", requireApiKey, async (req, res) => {
  if (req.isDemo) return res.json({ success: true, demo: true, developer: DEMO_DEVELOPER });
  try {
    const { data: dev, error } = await supabase
      .from("developers")
      .select("name, email, plan, created_at")
      .eq("id", req.developer.id)
      .single();
    if (error && error.code === "PGRST116") return res.status(404).json({ error: "Developer not found" });
    must({ error });
    res.json({ success: true, developer: dev });
  } catch (e) {
    console.error("Account lookup failed:", e.message);
    res.status(500).json({ error: "Internal server error" });
  }
});

// ─── STATS ────────────────────────────────────────────────────────────────────
app.get("/stats", requireApiKey, async (req, res) => {
  if (req.isDemo) return res.json({ success: true, demo: true, stats: { total_agents:2, active_agents:2, total_spent:312.75, total_transactions:23 }});
  const { data: agents, error } = await supabase.from("agents").select("status, spent_lifetime, transactions").eq("developer_id", req.developerId);
  if (error) throw new Error(`Stats read failed: ${error.message}`);
  res.json({
    success: true,
    stats: {
      total_agents:      agents.length,
      active_agents:     agents.filter(a => a.status === "active").length,
      total_spent:       agents.reduce((s, a) => s + parseFloat(a.spent_lifetime || 0), 0),
      total_transactions: agents.reduce((s, a) => s + (a.transactions || 0), 0),
    }
  });
});

// ─── STRIPE WEBHOOK ───────────────────────────────────────────────────────────
app.post("/webhooks/stripe", async (req, res) => {
  const sig = req.headers["stripe-signature"];
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) {
    console.warn("Stripe not configured — skipping webhook");
    return res.json({ received: true });
  }
  let event;
  try {
    const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error("Stripe webhook error:", err.message);
    return res.status(400).json({ error: "Invalid Stripe signature" });
  }
  if (event.type === "checkout.session.completed") {
    const session = event.data.object;
    const email   = session.customer_details?.email;
    // An unknown plan name would have no audit limit at all.
    const plan    = Object.hasOwn(PLAN_LIMITS, session.metadata?.plan) ? session.metadata.plan : "pro";
    if (email) {
      const { data: dev } = must(await supabase.from("developers").select("id").eq("email", email).single());
      if (dev) must(await supabase.from("developers").update({ plan, stripe_customer_id: session.customer, stripe_subscription_id: session.subscription }).eq("id", dev.id));
    }
  }
  if (event.type === "customer.subscription.deleted") {
    must(await supabase.from("developers").update({ plan: "free" }).eq("stripe_customer_id", event.data.object.customer));
  }
  res.json({ received: true });
});

// ─── WEBHOOK REGISTRATION ─────────────────────────────────────────────────────
const webhooksUnavailable = (res) => {
  console.error(WEBHOOKS_NEED_MIGRATION);
  return res.status(503).json({ error: WEBHOOKS_NEED_MIGRATION, code: "WEBHOOKS_UNAVAILABLE" });
};
const sendWebhookSecret = (res, developerId, version, extra) => {
  res.set("Cache-Control", "no-store");
  res.json({ success: true, ...extra, signing_secret: webhookSecret(developerId, version) });
};

app.post("/webhooks/register", requireApiKey, async (req, res) => {
  const { url, events } = req.body;
  if (!url || !validStr(url, 500)) return res.status(400).json({ error: "Valid url required" });
  if (events !== undefined && !(Array.isArray(events) && events.length <= 20 && events.every((e) => validStr(e, 64)))) {
    return badRequest(res, "events must be a list of event names");
  }
  const { error: urlError } = webhooks.checkWebhookUrl(url);
  if (urlError) return badRequest(res, urlError);

  // One statement: without the new column nothing is changed.
  const result = await supabase.from("developers").update({
    webhook_url: url,
    webhook_events: events || ["agent.suspended", "audit.blocked", "task.failed"],
  }).eq("id", req.developerId).select("webhook_secret_version");
  if (missingSecretColumn(result.error)) return webhooksUnavailable(res);
  const { data } = must(result);
  if (!data?.length) return res.status(404).json({ error: "Developer not found" });
  sendWebhookSecret(res, req.developerId, data[0].webhook_secret_version, { message: "Webhook registered", url });
});

// The old secret stops signing at once.
app.post("/webhooks/rotate-secret", requireApiKey, async (req, res) => {
  const current = await supabase.from("developers").select("webhook_secret_version").eq("id", req.developerId).single();
  if (missingSecretColumn(current.error)) return webhooksUnavailable(res);
  const version = must(current).data?.webhook_secret_version;
  if (!version) return res.status(404).json({ error: "Developer not found" });
  // Only from the version just read, so two rotations cannot both report success.
  const { data } = must(await supabase.from("developers").update({ webhook_secret_version: version + 1 })
    .eq("id", req.developerId).eq("webhook_secret_version", version).select("webhook_secret_version"));
  if (!data?.length) return res.status(409).json({ error: "The secret was just rotated by another request. Try again." });
  console.log(`Webhook secret rotated: developer=${req.developerId}`);
  sendWebhookSecret(res, req.developerId, data[0].webhook_secret_version, { message: "Webhook secret rotated" });
});

// ─── ERRORS ───────────────────────────────────────────────────────────────────
// Clients get a short message. Stack traces and database detail stay in the log.
app.use((err, req, res, next) => {
  const status = err.status >= 400 && err.status < 500 ? err.status : 500;
  const requestId = crypto.randomUUID();
  // A JSON parse error quotes the body, which can hold a private key or password.
  const detail = err.type === "entity.parse.failed" ? "Invalid JSON" : status === 500 ? err.stack || err : err.message;
  console.error(`[${requestId}] ${req.method} ${req.path} failed:`, detail);
  if (res.headersSent) return next(err);
  const message = err.expose && typeof err.expose === "string" ? err.expose
    : status === 500 ? "Internal server error"
    : status === 413 ? "Request body too large"
    : err.type === "entity.parse.failed" ? "Invalid JSON"
    : "Bad request";
  res.status(status).json({ error: message, request_id: requestId });
});

// ─── START ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3002;
// AIVIL_BIND_HOST is unset in production, so Node listens on every interface as
// before. The tests set it to 127.0.0.1.
const listener = app.listen(PORT, process.env.AIVIL_BIND_HOST || undefined,
  () => console.log(`AIVIL API v1.0.2 running on port ${PORT} (address ${listener.address().address})`));
