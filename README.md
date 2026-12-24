# AIVIL — AI Vital Identity Layer

> The civil registry for artificial intelligence.

Give every AI agent a **verified identity**, **spending controls**, and a **tamper-proof audit trail**.

[![npm version](https://img.shields.io/npm/v/aivil)](https://npmjs.com/package/aivil)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## Install

```bash
npm install aivil
```

## Quick Start

```js
const AIVIL = require('aivil')

const aivil = new AIVIL({ apiKey: process.env.AIVIL_API_KEY })

// Get or create agent — safe to call on every startup
const { agent } = await aivil.getOrCreate({
  name: "Prometheus",
  role: "Procurement Specialist",
  owner: "Acme Corp",
  purpose: "Handle vendor search and purchasing",
  jurisdiction: "Delaware_USA",
  policy: {
    spending_limit: 100,
    requires_human_signoff_over: 50,
    allowed_topics: ["vendors", "pricing", "procurement"],
    blocked_topics: ["gambling", "adult", "illegal"],
  }
})

// Audit BEFORE every action
const verdict = await aivil.audit(agent.id, {
  type: "purchase",
  amount: 30,
  domain: "openai.com",
  description: "Buy API credits for data processing"
})

if (verdict.status === "APPROVED")  executeAction()
if (verdict.status === "ESCALATE")  notifyHuman(verdict.reason)
if (verdict.status === "BLOCKED")   logAndStop(verdict.reason)
```

## Features

- **Verified identity** — Every agent gets a real EC P-256 keypair + W3C DID
- **Policy engine** — Spending limits, blocked domains, allowed topics
- **Audit trail** — Every decision logged, HMAC-signed, tamper-proof
- **Live dashboard** — See every decision in real time at aivildev.com/app
- **MCP support** — Zero-code Claude integration via mcp.aivildev.com/mcp
- **Rogue detection** — Auto-suspend agents that violate policy repeatedly
- **Fallback mode** — Never crashes your agent if AIVIL is unreachable

## Configuration

```js
const aivil = new AIVIL({
  apiKey:   process.env.AIVIL_API_KEY,   // required
  timeout:  8000,                         // ms (default: 8000)
  retries:  2,                            // retry attempts (default: 2)
  fallback: "escalate",                   // if unreachable: "escalate"|"approve"|"block"
  debug:    false,                        // log all requests
})
```

## Admin keys and agent keys

The key you get at sign-up is an **admin key**: it can raise limits, reactivate a suspended agent and manage everything else. **Never give it to an agent.** Create one **agent key** per agent and give the agent only that.

```js
// In your own setup script, with the admin key
const admin = new AIVIL({ apiKey: process.env.AIVIL_ADMIN_KEY })
const { api_key } = await admin.createAgentKey(agent.id, "production")   // shown once

// In the agent, with its agent key
const aivil = new AIVIL({ apiKey: process.env.AIVIL_API_KEY })           // aivil_agt_...
await aivil.audit(agent.id, action)
```

| An agent key can | It gets 403 on |
|---|---|
| `POST /agents/:id/audit` for its own agent | creating, listing, suspending, reactivating or retiring agents |
| `GET /agents/:id` for its own agent | changing a policy or limit, registering webhooks |
| `GET /agents/name/:name` with its own name | audit history, account details, statistics |
| | creating, listing, rotating or revoking keys |

Manage keys with `createAgentKey`, `listAgentKeys`, `rotateAgentKey` and `revokeAgentKey`, with the **KEYS** button in the dashboard, or with `POST /agents/:id/keys`, `.../keys/:keyId/rotate` and `.../keys/:keyId/revoke`. `getOrCreate` works with an agent key only when the agent already exists under that name.

**Existing keys are admin keys and keep working.** Until each agent is switched to an agent key, it can still change its own limits.

### Managing admin keys

Admin keys are managed with your **email and password**, never with an API key, so a leaked key cannot replace itself or lock you out. Use **Settings** in the dashboard (or the sign-in screen if your key is lost), or the API:

| Request | Needs |
|---|---|
| `POST /auth/login` | email, password → session token |
| `GET /account/keys` | session token |
| `POST /account/keys` | session token and password |
| `POST /account/keys/:keyId/rotate` | session token and password |
| `POST /account/keys/:keyId/revoke` | session token and password |

A new key is shown once and only its hash is stored. A revoked key stops working at once. If an admin key leaked, revoke it and then check what it could have changed: agent keys, policies and the webhook address stay as they are.

**Running your own server:** run `migrations/001_record_audit.sql`, `002_agent_keys.sql` and `003_admin_key_rotation.sql`, in that order, in the Supabase SQL Editor before deploying. A new, empty database needs only `schema.sql`.

## Error Handling

```js
const { AIVILAuthError, AIVILPlanError, AIVILPermissionError, AIVILTimeoutError } = require('aivil')

try {
  const verdict = await aivil.audit(agent.id, action)
} catch (e) {
  if (e instanceof AIVILAuthError)    console.error("Invalid API key")
  if (e instanceof AIVILPlanError)    console.error("Plan limit —", e.upgradeUrl)
  if (e instanceof AIVILPermissionError) console.error("This needs an admin key")
  if (e instanceof AIVILTimeoutError) console.error("Request timed out")
}
```

## MCP Server (Claude)

Add to Claude Desktop config — zero code required:

```json
{
  "mcpServers": {
    "aivil": { "url": "https://mcp.aivildev.com/mcp" }
  }
}
```

## Links

- **Docs:** https://aivildev.com/docs
- **Dashboard:** https://aivildev.com/app
- **Sign up free:** https://aivildev.com/signup
- **GitHub:** https://github.com/scalatest01/AIVIL

## License

MIT — Free to use. If you run it as a hosted service, open source your changes.  
Commercial license available: ihimanshu882@gmail.com
