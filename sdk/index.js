// ─────────────────────────────────────────────────────────────────────────────
// AIVIL — AI Vital Identity Layer  v3.0.0
// npm install aivil
// The civil registry for artificial intelligence
// Open source · MIT · github.com/scalatest01/AIVIL
// This is the source of the `aivil` npm package. See README.md beside this file.
// ─────────────────────────────────────────────────────────────────────────────

"use strict";

const AIVIL_VERSION   = "3.0.0";
const DEFAULT_API     = "https://api.aivildev.com";
const DEFAULT_TIMEOUT = 8000;
const MAX_RETRIES     = 2;

// ─── STARTUP MESSAGE ─────────────────────────────────────────────────────────
// Startup message moved to constructor — only shows when truly no key

// ─── CUSTOM ERRORS ────────────────────────────────────────────────────────────
class AIVILError extends Error {
  constructor(message, code, status) {
    super(message);
    this.name   = "AIVILError";
    this.code   = code   || "UNKNOWN";
    this.status = status || 500;
  }
}

class AIVILTimeoutError extends AIVILError {
  constructor(ms) {
    super(`AIVIL request timed out after ${ms}ms`, "TIMEOUT", 408);
    this.name = "AIVILTimeoutError";
  }
}

class AIVILAuthError extends AIVILError {
  constructor(msg) {
    super(msg || "Invalid API key. Check aivildev.com/app", "AUTH_ERROR", 401);
    this.name = "AIVILAuthError";
  }
}

class AIVILPlanError extends AIVILError {
  constructor(msg) {
    super(msg || "Plan limit reached. Upgrade at aivildev.com/pricing", "PLAN_LIMIT", 403);
    this.name        = "AIVILPlanError";
    this.upgradeUrl  = "https://aivildev.com/pricing";
  }
}

// An agent key was used for something only an admin key may do.
class AIVILPermissionError extends AIVILError {
  constructor(msg) {
    super(msg || "This operation needs an admin key", "AGENT_KEY_FORBIDDEN", 403);
    this.name = "AIVILPermissionError";
  }
}

// ─── FETCH WITH TIMEOUT ───────────────────────────────────────────────────────
// The timeout covers the whole response, body included. A failure is marked
// `responded` when the server had already started to answer.
const fetchWithTimeout = async (url, opts, timeout) => {
  const ctrl  = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeout);
  let responded = false;
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    responded = true;
    const text = await res.text();
    return { status: res.status, ok: res.ok, text };
  } catch (e) {
    const error = ctrl.signal.aborted ? new AIVILTimeoutError(timeout) : e;
    error.responded = responded;
    throw error;
  } finally {
    clearTimeout(timer);
  }
};

// ─── SAFETY HELPERS ───────────────────────────────────────────────────────────
const VERDICTS = ["APPROVED", "ESCALATE", "BLOCKED"];

// The connection was never made, so the server cannot have acted on the request.
const NOT_CONNECTED = ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "UND_ERR_CONNECT_TIMEOUT"];
// Everything that counts as "AIVIL is unreachable". It only words the reason:
// no failure of any kind leads to an approval.
const UNREACHABLE = [...NOT_CONNECTED, "ECONNRESET", "ECONNABORTED", "EPIPE", "ETIMEDOUT", "ENETDOWN",
  "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT"];

const errorCode = (e) => e?.cause?.code || e?.code;

// A verdict is passed on only if the server said it succeeded. An approval must
// also be about this agent and must not itself ask for sign-off.
const isVerdictFor = (data, agentId) => {
  const v = data.verdict;
  if (data.success !== true || !VERDICTS.includes(v?.status)) return false;
  if (v.status !== "APPROVED") return true;
  return v.agent_id === String(agentId) &&
    (v.flags === undefined || (Array.isArray(v.flags) && !v.flags.includes("NEEDS_SIGNOFF")));
};

// An id is one path segment: it must not be able to name a different route.
const segment = (value, name) => {
  const text = typeof value === "number" ? String(value) : value;
  try {
    if (typeof text === "string" && text !== "" && text !== "." && text !== "..") return encodeURIComponent(text);
  } catch (e) {} // unpaired surrogate
  throw new AIVILError(`${name} is missing or is not a valid id`, "INVALID_ID", 400);
};

// ─── VERSION CHECK ───────────────────────────────────────────────────────────
// Only a newer release is announced: npm's "latest" can be older than this copy.
const isNewer = (latest, current) => {
  const parts = (v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const a = parts(latest), b = parts(current);
  if (!a || !b) return false;
  const i = a.findIndex((n, k) => n !== b[k]);
  return i >= 0 && a[i] > b[i];
};

const checkForUpdates = () => {
  try {
    const https = require("https");
    const options = { hostname:"registry.npmjs.org", path:"/aivil/latest", method:"GET", timeout:3000 };
    const req = https.request(options, (res) => {
      let data = "";
      res.on("data", chunk => data += chunk);
      res.on("end", () => {
        try {
          const latest = JSON.parse(data).version;
          if (isNewer(latest, AIVIL_VERSION)) {
            console.log(
              `\n  [AIVIL] Update available: ${AIVIL_VERSION} → ${latest}` +
              `\n  Run: npm install aivil@latest\n`
            );
          }
        } catch(e) {}
      });
    });
    req.on("error", () => {});
    req.on("timeout", () => { req.destroy(); });
    req.end();
  } catch(e) {}
};

// Check once per day using a temp file flag
try {
  const fs = require("fs");
  const os = require("os");
  const flagFile = require("path").join(os.tmpdir(), ".aivil_update_check");
  const lastCheck = fs.existsSync(flagFile) ? parseInt(fs.readFileSync(flagFile, "utf8")) : 0;
  if (Date.now() - lastCheck > 86400000) {
    fs.writeFileSync(flagFile, String(Date.now()));
    checkForUpdates();
  }
} catch(e) {}

// ─── MAIN CLASS ───────────────────────────────────────────────────────────────
class AIVIL {
  /**
   * @param {Object} config
   * @param {string} config.apiKey           - Agent key (aivil_agt_...) inside an agent,
   *                                           admin key (aivil_...) for managing agents
   * @param {string} [config.baseUrl]        - Custom API URL (default: api.aivildev.com)
   * @param {number} [config.timeout=8000]   - Request timeout in ms
   * @param {number} [config.retries=2]      - Retry attempts on network errors
   * @param {string} [config.fallback]       - "escalate" (default) or "block" when AIVIL gives
   *   no verdict. There is no approving fallback.
   * @param {boolean}[config.debug=false]    - Log all requests
   */
  constructor(config = {}) {
    this.apiKey   = config.apiKey
      || process.env.AIVIL_API_KEY
      || process.env.AIVIL_KEY
      || "";
    this.baseUrl  = (config.baseUrl || DEFAULT_API).replace(/\/$/, "");
    this.timeout  = config.timeout > 0 && config.timeout <= 2147483647 ? config.timeout : DEFAULT_TIMEOUT;
    this.retries  = Number.isInteger(config.retries) && config.retries >= 0 ? config.retries : MAX_RETRIES;
    this.fallback = config.fallback || "escalate";
    this._debug   = config.debug    || false;
    this._log     = this._debug ? (...a) => console.log("[AIVIL]", ...a) : () => {};

    this.isDemo = this.apiKey === "aivil_demo";

    if (!this.apiKey) {
      console.log(
        "\n  ╔════════════════════════════════════════╗" +
        "\n  ║           AIVIL v" + AIVIL_VERSION + "               ║" +
        "\n  ║   The Civil Registry for AI Agents    ║" +
        "\n  ╠════════════════════════════════════════╣" +
        "\n  ║                                        ║" +
        "\n  ║  Try instantly (no signup needed):    ║" +
        "\n  ║  new AIVIL({ apiKey: 'aivil_demo' }) ║" +
        "\n  ║                                        ║" +
        "\n  ║  Get your free key:                   ║" +
        "\n  ║  → https://aivildev.com/signup        ║" +
        "\n  ║                                        ║" +
        "\n  ╚════════════════════════════════════════╝\n"
      );
      throw new AIVILAuthError(
        "No API key provided.\n" +
        "  Try demo mode: new AIVIL({ apiKey: 'aivil_demo' })\n" +
        "  Or get your free key at: https://aivildev.com/signup"
      );
    }

    if (!this._fallbackStatus(this.fallback)) {
      console.warn(`[AIVIL] ⚠ fallback "${String(this.fallback)}" is not supported. Using "escalate".`);
    }
    if (this.isDemo) {
      console.warn("[AIVIL] ⚠ Demo key: verdicts are examples (demo: true) and authorise nothing.");
    }
  }

  // ─── FALLBACK ─────────────────────────────────────────────────────────────
  _fallbackStatus(fallback) {
    const name = typeof fallback === "string" ? fallback.toLowerCase() : "";
    if (name === "block" || name === "blocked") return "BLOCKED";
    if (name === "escalate") return "ESCALATE";
    return null;
  }

  // The verdict used when the server gave none. It is never APPROVED.
  _fallbackVerdict(agentId, fallback, failure) {
    const unreachable = failure.unreachable === true;
    const status = this._fallbackStatus(fallback) || "ESCALATE";
    console.warn(`[AIVIL] ⚠ No verdict (${failure.message}) Fallback: ${status}`);
    return {
      status,
      reason:    unreachable
        ? `AIVIL temporarily unreachable. Fallback: ${status}`
        : `AIVIL did not return a verdict. Fallback: ${status}`,
      flags:     ["AIVIL_FALLBACK", unreachable ? "SERVICE_UNREACHABLE" : "NO_VERDICT"],
      agent_id:  agentId,
      timestamp: new Date().toISOString(),
      fallback:  true,
    };
  }

  // ─── HTTP WITH RETRY ──────────────────────────────────────────────────────
  async _request(method, path, body, attempt = 0) {
    this._log(`${method} ${path} (attempt ${attempt + 1})`);
    const url  = `${this.baseUrl}${path}`;
    const opts = {
      method,
      headers: {
        "Content-Type":  "application/json",
        "Authorization": `Bearer ${this.apiKey}`,
        "User-Agent":    `aivil-sdk/${AIVIL_VERSION}`,
      },
    };

    // Faults on this side must not be mistaken for AIVIL being unreachable.
    try {
      const target = new URL(url);
      if (!/^https?:$/.test(target.protocol) || target.username || target.password) throw new Error("baseUrl must be a plain http(s) address");
      new Headers(opts.headers);
      if (typeof fetch !== "function") throw new Error("fetch is not available; Node 18 or newer is required");
    } catch (e) {
      // The message of a header error quotes the header, which holds the API key.
      const why = /header/i.test(e.message) ? "the API key contains characters that cannot be sent" : e.message;
      throw new AIVILError(`Invalid SDK configuration: ${why}`, "CONFIG_ERROR", 400);
    }
    if (body) {
      try { opts.body = JSON.stringify(body); }
      catch (e) { throw new AIVILError(`Request cannot be sent as JSON: ${e.message}`, "INVALID_REQUEST", 400); }
    }

    let res, data;
    try {
      res = await fetchWithTimeout(url, opts, this.timeout);
    } catch (e) {
      const timedOut = e instanceof AIVILTimeoutError;
      const code     = errorCode(e);
      // A request that changes something is sent again only if it never left.
      // Otherwise it may already have been carried out, and would count twice.
      const safe = method === "GET"
        ? timedOut || code === "ECONNREFUSED" || code === "ENOTFOUND"
        : NOT_CONNECTED.includes(code) && !e.responded;
      if (safe && attempt < this.retries) {
        this._log(`Retrying in 1s... (${attempt + 1}/${this.retries})`);
        await new Promise(r => setTimeout(r, 1000));
        return this._request(method, path, body, attempt + 1);
      }
      const error = new AIVILError(`Cannot connect to AIVIL (${e.message}). Check your internet connection.`, "NETWORK_ERROR");
      error.unreachable = !e.responded && (timedOut || UNREACHABLE.includes(code));
      throw error;
    }

    try {
      data = JSON.parse(res.text);
    } catch (e) {
      throw new AIVILError(`Server returned non-JSON (status ${res.status})`, "PARSE_ERROR", res.status);
    }

    if (res.status === 401) throw new AIVILAuthError(data?.error);
    if (res.status === 403 && data?.code === "AGENT_KEY_FORBIDDEN") throw new AIVILPermissionError(data.error);
    if (res.status === 403) throw new AIVILPlanError(data?.error);
    if (!res.ok) {
      const refused = new AIVILError(data?.error || `HTTP ${res.status}`, "API_ERROR", res.status);
      refused.reason = data?.code; // why, e.g. "MISMATCH" or "ALREADY_CLAIMED"
      throw refused;
    }
    if (data === null || typeof data !== "object") {
      throw new AIVILError(`Server returned an unexpected response (status ${res.status})`, "PARSE_ERROR", res.status);
    }

    return data;
  }

  // ─── CREATE AGENT ────────────────────────────────────────────────────────
  /**
   * Register a new AI agent with an ID, DID and policy.
   * @param {Object} config
   * @param {string} config.name         - Agent name
   * @param {string} config.role         - Agent role
   * @param {string} config.owner        - Owner name or company
   * @param {string} config.purpose      - What this agent does
   * @param {string} config.jurisdiction - "Delaware_USA"|"EU_GDPR"|"UK_GDPR"|"Singapore"
   * @param {Object} config.policy       - Policy rules
   * @returns {Promise<{agent, privateKeyJwk, warning}>} privateKeyJwk is always null: AIVIL
   *   issues no private key. Pass your own public key as config.public_key_jwk.
   */
  async createAgent(config) {
    const required = ["name", "role", "owner", "jurisdiction"];
    for (const f of required) {
      if (!config[f]) throw new AIVILError(`createAgent requires '${f}'`, "MISSING_FIELD");
    }
    const data = await this._request("POST", "/agents", config);
    if (data.warning) console.warn(`[AIVIL] ⚠ ${data.warning}`);
    return { agent: data.agent, privateKeyJwk: data.agent?.private_key || null, warning: data.warning };
  }

  // ─── GET OR CREATE ────────────────────────────────────────────────────────
  /**
   * Find existing agent by name or create it. Safe to call on every startup.
   * @param {Object} config - Same as createAgent
   * @returns {Promise<{agent, created}>}
   */
  async getOrCreate(config) {
    if (!config.name) throw new AIVILError("getOrCreate requires config.name", "MISSING_FIELD");
    try {
      const data = await this._request("GET", `/agents/name/${segment(config.name, "name")}`);
      if (data.agent) { this._log(`Found: ${data.agent.id}`); return { agent: data.agent, created: false }; }
    } catch (e) {
      // Create only when the server says there is no such agent. After any other
      // failure the agent may well exist.
      if (e.status !== 404) throw e;
    }
    const { agent } = await this.createAgent(config);
    this._log(`Created: ${agent.id}`);
    return { agent, created: true };
  }

  // ─── LIST AGENTS ─────────────────────────────────────────────────────────
  /** @returns {Promise<Array>} */
  async listAgents() {
    const data = await this._request("GET", "/agents");
    return data.agents || [];
  }

  // ─── GET AGENT ───────────────────────────────────────────────────────────
  /** @param {string} agentId @returns {Promise<Object>} */
  async getAgent(agentId) {
    const data = await this._request("GET", `/agents/${segment(agentId, "agentId")}`);
    return data.agent;
  }

  // ─── AUDIT ───────────────────────────────────────────────────────────────
  /**
   * Audit an agent action BEFORE executing it.
   * Policy decisions appear on your dashboard. Some refusals are not logged.
   *
   * Proceed only when status is exactly "APPROVED". When the server gives no
   * verdict (unreachable, server error, unreadable answer) the result is the
   * fallback, marked `fallback: true`. A request the server refuses (bad key,
   * limit reached, invalid action) throws an AIVILError.
   *
   * @param {string} agentId
   * @param {Object} action
   * @param {string} action.type        - "purchase"|"web_search"|"send_email"|"api_call"|...
   * @param {number} action.amount      - USD amount (0 if not financial)
   * @param {string} action.domain      - Target domain e.g. "openai.com"
   * @param {string} action.description - Plain English description
   * @param {Object} [opts]
   * @param {string} [opts.fallback]    - Override fallback: "escalate"|"block"
   * @returns {Promise<{status, reason, flags, signature, audit_id, trust_score, agent_registry}>}
   *
   * @example
   * const v = await aivil.audit(agent.id, {
   *   type: "purchase", amount: 50,
   *   domain: "openai.com", description: "Buy API credits"
   * })
   * if (v.status === "APPROVED")  proceed()
   * if (v.status === "ESCALATE")  notifyHuman(v.reason)
   * if (v.status === "BLOCKED")   stop(v.reason)
   */
  async audit(agentId, action, opts) {
    const fallback = opts?.fallback || this.fallback;
    let failure;
    try {
      const data = await this._request("POST", `/agents/${segment(agentId, "agentId")}/audit`, { action });
      if (isVerdictFor(data, agentId)) return data.verdict;
      failure = new AIVILError("The response held no valid verdict.", "BAD_RESPONSE", 502);
    } catch (e) {
      if (!(e instanceof AIVILError)) throw new AIVILError(`Audit failed: ${e?.message}`, "UNEXPECTED_ERROR");
      // The server, or the SDK itself, refused this request: that is not an outage.
      if (e.status >= 400 && e.status < 500) throw e;
      failure = e;
    }
    return this._fallbackVerdict(agentId, fallback, failure);
  }

  // ─── APPROVALS ───────────────────────────────────────────────────────────
  // An ESCALATE verdict may carry approval_id. The account owner decides in the
  // dashboard; the SDK cannot. There is no fallback here: any failure throws.

  /** @returns {Promise<Object>} status is "pending", "approved", "rejected", ... */
  async getApproval(agentId, approvalId) {
    const data = await this._request("GET", `/agents/${segment(agentId, "agentId")}/approvals/${segment(approvalId, "approvalId")}`);
    if (data.success !== true || data.approval?.id !== approvalId) {
      throw new AIVILError("The response did not hold the request. Do not proceed.", "BAD_RESPONSE", 502);
    }
    return data.approval;
  }

  /**
   * Take an approved request, once, just before acting. Proceed only if this
   * resolves. Pass the same type, amount, domain and description you audited.
   * If the answer is lost the approval may be used up: do not act.
   */
  async claimApproval(agentId, approvalId, action) {
    const { type, amount, domain, description } = action || {};
    const data = await this._request("POST", `/agents/${segment(agentId, "agentId")}/approvals/${segment(approvalId, "approvalId")}/claim`,
      { action: { type, amount, domain, description } });
    if (data.success !== true || data.claimed !== true || data.approval_id !== approvalId) {
      throw new AIVILError("The response did not confirm the claim. Do not proceed.", "BAD_RESPONSE", 502);
    }
    return data;
  }

  /** Say what happened: "executed" or "failed". AIVIL records it and does not verify it. */
  async reportExecution(agentId, approvalId, outcome, reference) {
    return this._request("POST", `/agents/${segment(agentId, "agentId")}/approvals/${segment(approvalId, "approvalId")}/result`,
      { outcome, reference });
  }

  // ─── AUDIT LOG ───────────────────────────────────────────────────────────
  /**
   * @param {string} agentId
   * @param {number} [limit=50]
   * @param {string} [before] - ISO timestamp cursor
   * @returns {Promise<Array>}
   */
  async getAuditLog(agentId, limit = 50, before = null) {
    let path = `/agents/${segment(agentId, "agentId")}/audit?limit=${Math.min(limit, 200)}`;
    if (before) path += `&before=${encodeURIComponent(before)}`;
    const data = await this._request("GET", path);
    return data.logs || [];
  }

  // ─── UPDATE POLICY ────────────────────────────────────────────────────────
  /**
   * Update agent policy. Can only be changed once every 24 hours.
   * @param {string} agentId
   * @param {Object} policy
   * @param {string} [reason]
   */
  async updatePolicy(agentId, policy, reason = "Policy update") {
    const data = await this._request("PATCH", `/agents/${segment(agentId, "agentId")}/policy`, { policy, change_reason: reason });
    return data.policy;
  }

  // ─── SUSPEND ─────────────────────────────────────────────────────────────
  async suspend(agentId, reason = "Suspended by developer") {
    return this._request("POST", `/agents/${segment(agentId, "agentId")}/suspend`, { reason });
  }

  // ─── REACTIVATE ──────────────────────────────────────────────────────────
  async reactivate(agentId, reason = "Human review completed") {
    return this._request("POST", `/agents/${segment(agentId, "agentId")}/reactivate`, { reason });
  }

  // ─── RETIRE ──────────────────────────────────────────────────────────────
  async retire(agentId, reason = "Retired by developer") {
    return this._request("POST", `/agents/${segment(agentId, "agentId")}/retire`, { reason });
  }

  // ─── AGENT KEYS (admin key required) ──────────────────────────────────────
  /**
   * Create a restricted key for one agent. It can only audit that agent's
   * actions and read its details. The key is returned once.
   * @returns {Promise<{key, api_key}>}
   */
  async createAgentKey(agentId, name = "Agent key") {
    return this._request("POST", `/agents/${segment(agentId, "agentId")}/keys`, { name });
  }

  /** @returns {Promise<Array>} keys of one agent, without the secrets */
  async listAgentKeys(agentId) {
    const data = await this._request("GET", `/agents/${segment(agentId, "agentId")}/keys`);
    return data.keys || [];
  }

  /** Revoke a key and get its replacement. The old key stops working at once. */
  async rotateAgentKey(agentId, keyId) {
    return this._request("POST", `/agents/${segment(agentId, "agentId")}/keys/${segment(keyId, "keyId")}/rotate`, {});
  }

  async revokeAgentKey(agentId, keyId) {
    return this._request("POST", `/agents/${segment(agentId, "agentId")}/keys/${segment(keyId, "keyId")}/revoke`, {});
  }

  // ─── VERIFY (PUBLIC) ─────────────────────────────────────────────────────
  async verify(agentId) {
    const url = `${this.baseUrl}/verify/${segment(agentId, "agentId")}`;
    let res;
    try {
      res = await fetchWithTimeout(url, {}, this.timeout);
    } catch (e) {
      if (e instanceof AIVILTimeoutError) throw e;
      throw new AIVILError(`Cannot connect to AIVIL (${e.message}).`, "NETWORK_ERROR");
    }
    try {
      return JSON.parse(res.text);
    } catch (e) {
      throw new AIVILError(`Server returned non-JSON (status ${res.status})`, "PARSE_ERROR", res.status);
    }
  }

  // ─── STATS ───────────────────────────────────────────────────────────────
  async stats() {
    const data = await this._request("GET", "/stats");
    return data.stats;
  }
}

// ─── EXPORTS ──────────────────────────────────────────────────────────────────
module.exports              = AIVIL;
module.exports.AIVIL        = AIVIL;
module.exports.default      = AIVIL;
module.exports.VERSION      = AIVIL_VERSION;
module.exports.AIVILError        = AIVILError;
module.exports.AIVILTimeoutError = AIVILTimeoutError;
module.exports.AIVILAuthError    = AIVILAuthError;
module.exports.AIVILPlanError    = AIVILPlanError;
module.exports.AIVILPermissionError = AIVILPermissionError;
