const express = require("express");
const app = express();
app.disable("x-powered-by");
app.use(express.json());

const PORT = 3003;
const AIVIL_API = "https://api.aivildev.com";

// ─── AIVIL API HELPER ─────────────────────────────────────────────────────────
const API_TIMEOUT_MS = 10000;

// An answer counts only if it arrived in time, with a success status and as a
// JSON object. Anything else comes back as an error, never as a result.
const aivilCall = async (method, path, body, apiKey) => {
  const res = await fetch(`${AIVIL_API}${path}`, {
    method,
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
    redirect: "error",
    headers: {
      "Content-Type": "application/json",
      ...(apiKey ? { "Authorization": `Bearer ${apiKey}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Unexpected answer");
  if (res.ok) return data;
  return { code: data.code, error: typeof data.error === "string" && data.error ? data.error : `AIVIL refused the request (${res.status})` };
};

// The answer to an audit that produced no verdict.
const noVerdict = (why) => ({ error: `${why.replace(/[.\s]+$/, "")}. Do not proceed.`, proceed: false });

// ─── MCP TOOLS DEFINITION ─────────────────────────────────────────────────────
const TOOLS = [
  {
    name: "aivil_audit",
    description: "Audit an agent action against its policy BEFORE executing it. Proceed only if proceed is true. ESCALATE means a person must approve first: stop and ask them. Never split or relabel an action to avoid approval. BLOCKED, or any error, means do not proceed. Call this before any action that involves spending money, sending messages, accessing APIs, or making decisions.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "Your AIVIL API key. An agent should use its own restricted agent key (starts with aivil_agt_)" },
        agent_id:      { type: "string",  description: "Agent ID e.g. AGT-IEL8CMEM" },
        action_type:   { type: "string",  description: "Type of action e.g. purchase, send_email, api_call, transfer" },
        action_amount: { type: "number",  description: "Dollar amount. Required unless action_type is search, web_search, send_email or read. Use 0 if it costs nothing." },
        action_domain: { type: "string",  description: "Target domain or service e.g. openai.com, stripe.com" },
        description:   { type: "string",  description: "Plain English description of what the agent wants to do" },
      },
      required: ["api_key", "agent_id", "action_type"],
    },
  },
  {
    name: "aivil_get_approval",
    description: "Check whether the owner has approved an escalated action. Approval alone is not permission to act: claim it first. Wait at least 10 seconds between checks.",
    inputSchema: {
      type: "object",
      properties: {
        api_key:     { type: "string", description: "The same key that audited the action" },
        agent_id:    { type: "string", description: "Agent ID" },
        approval_id: { type: "string", description: "approval_id from aivil_audit" },
      },
      required: ["api_key", "agent_id", "approval_id"],
    },
  },
  {
    name: "aivil_claim_approval",
    description: "Take an approved action, once, immediately before doing it. Send exactly the type, amount, domain and description that were audited. Do the action only if proceed is true.",
    inputSchema: {
      type: "object",
      properties: {
        api_key:       { type: "string", description: "The same key that audited the action" },
        agent_id:      { type: "string", description: "Agent ID" },
        approval_id:   { type: "string", description: "approval_id from aivil_audit" },
        action_type:   { type: "string", description: "Exactly as audited" },
        action_amount: { type: "number", description: "Exactly as audited" },
        action_domain: { type: "string", description: "Exactly as audited" },
        description:   { type: "string", description: "Exactly as audited" },
      },
      required: ["api_key", "agent_id", "approval_id", "action_type", "action_amount"],
    },
  },
  {
    name: "aivil_report_execution",
    description: "After a claimed action, record what happened. AIVIL stores this as your report and does not verify it.",
    inputSchema: {
      type: "object",
      properties: {
        api_key:     { type: "string", description: "The same key that claimed it" },
        agent_id:    { type: "string", description: "Agent ID" },
        approval_id: { type: "string", description: "The claimed approval" },
        outcome:     { type: "string", enum: ["executed", "failed"], description: "What happened" },
        reference:   { type: "string", description: "Your own transaction id, if any" },
      },
      required: ["api_key", "agent_id", "approval_id", "outcome"],
    },
  },
  {
    name: "aivil_create_agent",
    description: "Needs an admin key. Register a new AI agent with AIVIL. Gives it an agent ID, DID and registration record. Identity is not verified. Call once when first deploying an agent.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "An AIVIL admin key. Agent keys are refused. Never give an admin key to the agent being governed" },
        name:           { type: "string",  description: "Agent name e.g. Procurement Agent" },
        role:           { type: "string",  description: "Agent role e.g. Procurement Specialist" },
        owner:          { type: "string",  description: "Owner or company name" },
        purpose:        { type: "string",  description: "What this agent does" },
        spending_limit: { type: "number",  description: "Total USD the agent may spend per day (UTC). 0 blocks all spending" },
        requires_human_signoff_over: { type: "number", description: "An action of this amount or more needs human approval (default 50). Separate from spending_limit" },
        blocked_topics: { type: "array",   items: { type: "string" }, description: "Topics to block e.g. gambling, adult" },
        allowed_topics: { type: "array",   items: { type: "string" }, description: "Topics to allow e.g. procurement, vendors" },
      },
      required: ["api_key", "name", "role", "owner"],
    },
  },
  {
    name: "aivil_get_or_create",
    description: "Find an existing agent by name or create it if it doesn't exist. Best way to get started — idempotent, safe to call every time your agent starts.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "Your AIVIL agent key or admin key" },
        name:           { type: "string",  description: "Agent name to find or create" },
        role:           { type: "string",  description: "Agent role" },
        owner:          { type: "string",  description: "Owner or company name" },
        spending_limit: { type: "number",  description: "Total USD the agent may spend per day (UTC). 0 blocks all spending" },
        requires_human_signoff_over: { type: "number", description: "An action of this amount or more needs human approval (default 50). Separate from spending_limit" },
      },
      required: ["api_key", "name", "role", "owner"],
    },
  },
  {
    name: "aivil_get_agent",
    description: "Get details about an agent — trust score, status, policy, DID, birth certificate hash.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "Your AIVIL agent key or admin key" },
        agent_id: { type: "string", description: "Agent ID e.g. AGT-IEL8CMEM" },
      },
      required: ["api_key", "agent_id"],
    },
  },
  {
    name: "aivil_audit_log",
    description: "Needs an admin key. Get recent audit decisions for an agent. Shows history of APPROVED, ESCALATE, and BLOCKED actions.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "An AIVIL admin key. Agent keys are refused. Never give an admin key to the agent being governed" },
        agent_id: { type: "string",  description: "Agent ID" },
        limit:    { type: "number",  description: "Number of records (default 10, max 50)" },
      },
      required: ["api_key", "agent_id"],
    },
  },
  {
    name: "aivil_verify_agent",
    description: "Look up any AIVIL agent's public registry record (name, owner as registered, status, trust score) by ID. No API key needed. It does not authenticate anyone.",
    inputSchema: {
      type: "object",
      properties: {
        agent_id: { type: "string", description: "Agent ID to verify e.g. AGT-IEL8CMEM" },
      },
      required: ["agent_id"],
    },
  },
  {
    name: "aivil_suspend_agent",
    description: "Needs an admin key. Suspend a rogue or misbehaving agent. AIVIL then answers BLOCKED to its audit requests until it is reactivated. This cannot stop an agent that acts without asking.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "An AIVIL admin key. Agent keys are refused. Never give an admin key to the agent being governed" },
        agent_id: { type: "string", description: "Agent ID to suspend" },
        reason:   { type: "string", description: "Why are you suspending this agent" },
      },
      required: ["api_key", "agent_id", "reason"],
    },
  },
  {
    name: "aivil_update_policy",
    description: "Needs an admin key. Update an agent's policy — change spending limits and blocked topics. enforcement_mode is saved but currently has no effect.",
    inputSchema: {
      type: "object",
      properties: {
        api_key: { type: "string", description: "An AIVIL admin key. Agent keys are refused. Never give an admin key to the agent being governed" },
        agent_id:       { type: "string",  description: "Agent ID" },
        spending_limit: { type: "number",  description: "Total USD the agent may spend per day (UTC). 0 blocks all spending" },
        requires_human_signoff_over: { type: "number", description: "An action of this amount or more needs human approval (default 50). Separate from spending_limit" },
        blocked_topics: { type: "array",   items: { type: "string" }, description: "New blocked topics list" },
        allowed_topics: { type: "array",   items: { type: "string" }, description: "New allowed topics list" },
        enforcement_mode: { type: "string", enum: ["strict","balanced","permissive"], description: "Saved only: enforcement modes currently do not change enforcement behaviour" },
      },
      required: ["api_key", "agent_id"],
    },
  },
];

// ─── ARGUMENT CHECKS ──────────────────────────────────────────────────────────
// Arguments come from a model, so they are untrusted. Some become part of an API
// URL, where "/", "?", "#" or ".." would turn one action into another.
// Every ID AIVIL has issued, and the demo IDs, is "AGT-" then letters, digits or "-".
const AGENT_ID = /^AGT-[A-Za-z0-9_-]{1,60}$/;
const APPROVAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Returns what is wrong with the arguments of a tool, or null.
const argumentError = (tool, args, key) => {
  const takes = tool.inputSchema.properties;
  if (key !== undefined && !(typeof key === "string" && /^[\x21-\x7e]{1,4096}$/.test(key))) {
    return "api_key must be text without spaces or control characters";
  }
  if (takes.agent_id && !(typeof args.agent_id === "string" && AGENT_ID.test(args.agent_id))) {
    return "agent_id must look like AGT-XXXXXXXX";
  }
  if (takes.approval_id && !(typeof args.approval_id === "string" && APPROVAL_ID.test(args.approval_id))) {
    return "approval_id must be the id that aivil_audit returned";
  }
  // The name goes into a URL here. "." and ".." change the path even when encoded.
  if (tool.name === "aivil_get_or_create" &&
      !(typeof args.name === "string" && args.name.length >= 1 && args.name.length <= 100 && args.name !== "." && args.name !== "..")) {
    return 'name must be 1 to 100 characters, and not "." or ".."';
  }
  if (takes.limit && args.limit != null && !(Number.isInteger(args.limit) && args.limit >= 1 && args.limit <= 50)) {
    return "limit must be a whole number from 1 to 50";
  }
  return null;
};

// The policy fields a tool was given, passed on exactly as given: the API checks them.
const POLICY_ARGS = ["spending_limit", "requires_human_signoff_over", "blocked_topics", "allowed_topics", "enforcement_mode"];
const policyFrom = (args) => Object.fromEntries(POLICY_ARGS.filter((f) => args[f] !== undefined).map((f) => [f, args[f]]));

// ─── TOOL EXECUTOR ────────────────────────────────────────────────────────────
const executeTool = async (toolName, args) => {
  try {
    // Spaces around a pasted key are dropped, as fetch would drop them.
    const key = typeof args.api_key === "string" ? args.api_key.trim() : args.api_key ?? undefined;
    const tool = TOOLS.find((t) => t.name === toolName);
    const invalid = tool && argumentError(tool, args, key);
    if (invalid) return toolName === "aivil_claim_approval" ? noVerdict(invalid) : { error: invalid };
    const agentId = tool?.inputSchema.properties.agent_id && encodeURIComponent(args.agent_id);

    switch (toolName) {

      case "aivil_audit": {
        const result = await aivilCall("POST", `/agents/${agentId}/audit`, {
          action: {
            type:        args.action_type,
            // Sent exactly as given. The API refuses a missing or bad amount.
            amount:      args.action_amount,
            domain:      args.action_domain || "",
            description: args.description || "",
          },
        }, key);

        if (result.error) return noVerdict(result.error);

        const v = result.verdict;
        const status = v?.status;
        // Anything else is not an audit answer about this agent, and must not be passed on as one.
        if (result.success !== true || !["APPROVED", "ESCALATE", "BLOCKED"].includes(status) || v.agent_id !== args.agent_id ||
            (v.flags !== undefined && !Array.isArray(v.flags)) ||
            (status === "APPROVED" && v.flags?.includes("NEEDS_SIGNOFF"))) {
          return noVerdict("The AIVIL API did not return a verdict");
        }
        const reason = v.reason || result.reason;
        const flags  = v.flags  || result.flags || [];
        return {
          ...(v.demo && { demo: true }),
          verdict:        status,
          // The one field to act on. A demo verdict authorises nothing.
          proceed:        status === "APPROVED" && !v.demo,
          approval_required: status === "ESCALATE",
          ...(status === "ESCALATE" && v.approval_id && { approval_id: v.approval_id, approval_expires_at: v.approval?.expires_at }),
          reason:         reason,
          flags:          flags,
          trust_score:    v.trust_score    || result.trust_score,
          agent_registry: v.agent_registry || ('https://aivildev.com/agent/' + agentId),
          signature:      v.signature      || result.signature,
          audit_id:       v.audit_id       || result.audit_id,
          message: v.demo ? v.message
            : status === 'APPROVED'
            ? '✓ Action approved. Proceed.'
            : status === 'BLOCKED'
            ? ('✕ Action BLOCKED. Do NOT proceed. Reason: ' + reason)
            : ('⚠ Do NOT proceed yet: a person must approve this action first.' + (v.approval_id ? ' Ask the account owner, then use aivil_claim_approval.' : '') + ' Reason: ' + reason),
        };
      }

      case "aivil_get_approval": {
        const result = await aivilCall("GET", `/agents/${agentId}/approvals/${args.approval_id}`, undefined, key);
        if (result.error) return noVerdict(result.error);
        if (result.success !== true || result.approval?.id !== args.approval_id) return noVerdict("The AIVIL API did not return the request");
        return { ...result.approval, proceed: false, message: result.approval.status === "approved"
          ? "Approved. Call aivil_claim_approval just before acting." : "Do not proceed." };
      }

      case "aivil_claim_approval": {
        const result = await aivilCall("POST", `/agents/${agentId}/approvals/${args.approval_id}/claim`, {
          action: {
            type: args.action_type, amount: args.action_amount,
            domain: args.action_domain || "", description: args.description || "",
          },
        }, key);
        if (result.error) return noVerdict(result.error);
        if (result.success !== true || result.claimed !== true || result.approval_id !== args.approval_id) {
          return noVerdict("The AIVIL API did not confirm the claim");
        }
        return { proceed: true, approval_id: result.approval_id, message: "Claimed. Do exactly the approved action, once, then report the outcome." };
      }

      case "aivil_report_execution": {
        const result = await aivilCall("POST", `/agents/${agentId}/approvals/${args.approval_id}/result`,
          { outcome: args.outcome, reference: args.reference }, key);
        if (result.error) return { error: result.error };
        if (result.success !== true) return { error: "The AIVIL API did not record the report" };
        return { success: true, status: result.status, message: result.message };
      }

      case "aivil_create_agent": {
        const result = await aivilCall("POST", "/agents", {
          name:    args.name,
          role:    args.role,
          owner:   args.owner,
          purpose: args.purpose || "",
          policy: policyFrom(args),
        }, key);

        if (result.error) return { error: result.error };

        return {
          agent_id:      result.agent?.id,
          name:          result.agent?.name,
          did:           result.agent?.did,
          birth_hash:    result.agent?.birth_certificate?.hash,
          agent_registry: `https://aivildev.com/agent/${result.agent?.id}`,
          message: `Agent ${result.agent?.name} registered. ID: ${result.agent?.id}`,
        };
      }

      case "aivil_get_or_create": {
        // Try to find by name first
        const found = await aivilCall("GET", `/agents/name/${encodeURIComponent(args.name)}`, null, key);
        // An agent key asked for another agent: it may not create one either.
        if (found.code === "AGENT_KEY_FORBIDDEN") return { error: found.error };

        if (found.agent) {
          return {
            agent_id:  found.agent.id,
            name:      found.agent.name,
            status:    found.agent.status,
            trust_score: found.agent.trust_score,
            created:   false,
            message:   `Found existing agent: ${found.agent.name} (${found.agent.id}). Its policy was not changed.`,
          };
        }

        // Only a definite "no such agent" leads to creating one.
        if (found.error !== "Agent not found") return { error: found.error || "The agent lookup failed" };

        // Create new
        const created = await aivilCall("POST", "/agents", {
          name:  args.name,
          role:  args.role,
          owner: args.owner,
          policy: policyFrom(args),
        }, key);

        if (created.error) return { error: created.error };

        return {
          agent_id:      created.agent?.id,
          name:          created.agent?.name,
          did:           created.agent?.did,
          agent_registry: `https://aivildev.com/agent/${created.agent?.id}`,
          created:       true,
          message:       `Created new agent: ${created.agent?.name} (${created.agent?.id})`,
        };
      }

      case "aivil_get_agent": {
        const result = await aivilCall("GET", `/agents/${agentId}`, null, key);
        if (result.error) return { error: result.error };
        const agent = result.agent || {};
        return {
          id:          agent.id,
          name:        agent.name,
          role:        agent.role,
          status:      agent.status,
          trust_score: agent.trust_score,
          did:         agent.did,
          policy:      agent.policy,
          birth_hash:  agent.birth_hash,
          agent_registry: `https://aivildev.com/agent/${agent.id}`,
        };
      }

      case "aivil_audit_log": {
        const limit = args.limit || 10;
        const result = await aivilCall("GET", `/agents/${agentId}/audit?limit=${limit}`, null, key);
        if (result.error) return { error: result.error };
        const logs = result.logs || result.audits || [];
        return {
          total:    logs.length,
          approved: logs.filter(l => l.verdict === "APPROVED").length,
          escalated: logs.filter(l => l.verdict === "ESCALATE").length,
          blocked:  logs.filter(l => l.verdict === "BLOCKED").length,
          recent:   logs.slice(0, limit).map(l => ({
            verdict:     l.verdict,
            action_type: l.action_type,
            amount:      l.action_amount,
            reason:      l.reason,
            time:        l.created_at,
          })),
        };
      }

      case "aivil_verify_agent": {
        const result = await aivilCall("GET", `/verify/${agentId}`, null, null);
        if (result.error) return { error: result.error };
        if (result.verified !== true) return { error: "The agent could not be verified" };
        return {
          agent_id:    result.agent_id,
          name:        result.name,
          role:        result.role,
          status:      result.status,
          trust_score: result.trust_score,
          did:         result.did,
          birth_hash:  result.birth_hash,
          verified:    true,
          identity_verified: false, // listed in the registry; who is calling is not checked
          profile_url: `https://aivildev.com/agent/${agentId}`,
        };
      }

      case "aivil_suspend_agent": {
        const result = await aivilCall("POST", `/agents/${agentId}/suspend`, { reason: args.reason }, key);
        if (result.error) return { error: result.error };
        return { success: true, message: `Agent ${args.agent_id} suspended. Reason: ${args.reason}` };
      }

      case "aivil_update_policy": {
        const policy = policyFrom(args);

        const result = await aivilCall("PATCH", `/agents/${agentId}/policy`, { policy }, key);
        if (result.error) return { error: result.error };
        return { success: true, message: `Policy updated for ${args.agent_id}`, policy: result.policy };
      }

      default:
        return { error: `Unknown tool: ${toolName}` };
    }
  } catch (err) {
    console.error(`Tool ${toolName} failed:`, err.name, err.cause?.code || "");
    return ["aivil_audit", "aivil_claim_approval"].includes(toolName) ? noVerdict("The AIVIL request failed") : { error: "The AIVIL request failed" };
  }
};

// ─── MCP PROTOCOL HANDLER ─────────────────────────────────────────────────────
app.post("/mcp", async (req, res) => {
  const { jsonrpc, id, method, params } = req.body;

  if (jsonrpc !== "2.0") {
    return res.json({ jsonrpc:"2.0", id, error:{ code:-32600, message:"Invalid JSON-RPC" } });
  }

  try {
    // Initialize
    if (method === "initialize") {
      return res.json({
        jsonrpc: "2.0", id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: { name: "aivil", version: "1.0.0" },
        },
      });
    }

    // List tools
    if (method === "tools/list") {
      return res.json({ jsonrpc:"2.0", id, result: { tools: TOOLS } });
    }

    // Call tool
    if (method === "tools/call") {
      const { name, arguments: args } = params;
      const result = await executeTool(name, args || {});
      return res.json({
        jsonrpc: "2.0", id,
        result: {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          isError: !!result.error,
        },
      });
    }

    // Ping
    if (method === "ping") {
      return res.json({ jsonrpc:"2.0", id, result:{} });
    }

    return res.json({ jsonrpc:"2.0", id, error:{ code:-32601, message:`Method not found: ${method}` } });

  } catch (err) {
    console.error("MCP request failed:", err.name);
    return res.json({ jsonrpc:"2.0", id, error:{ code:-32603, message:"Internal error" } });
  }
});

// Bad JSON and anything else unexpected: no stack traces in the response.
app.use((err, req, res, next) => {
  console.error("MCP request rejected:", err.type || err.name);
  if (res.headersSent) return next(err);
  const parse = err.type === "entity.parse.failed";
  res.status(parse ? 400 : 500).json({ jsonrpc:"2.0", id:null, error:{ code: parse ? -32700 : -32603, message: parse ? "Parse error" : "Internal error" } });
});

// ─── HEALTH + INFO ────────────────────────────────────────────────────────────
app.get("/", (req, res) => {
  res.json({
    name: "AIVIL MCP Server",
    version: "1.0.0",
    description: "Model Context Protocol server for AIVIL — AI identity and audit layer",
    mcp_endpoint: "/mcp",
    tools: TOOLS.map(t => ({ name: t.name, description: t.description })),
    docs: "https://aivildev.com/docs",
  });
});

app.listen(PORT, process.env.AIVIL_BIND_HOST || undefined, () => {
  console.log(`AIVIL MCP Server running on port ${PORT}`);
  console.log(`MCP endpoint: http://localhost:${PORT}/mcp`);
});
