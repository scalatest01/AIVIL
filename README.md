# AIVIL — AI Vital Identity Layer

> The civil registry for artificial intelligence.

Give every AI agent a **registered ID**, **spending controls**, and an **append-only audit trail**.

**AIVIL is a policy check your agent asks before it acts. It does not block the action itself: your agent's code must obey the answer.**

[![npm version](https://img.shields.io/npm/v/aivil)](https://npmjs.com/package/aivil)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## Install

```bash
npm install aivil
```

> **Read before using the npm package.** `npm install aivil` installs 2.3.2, which is older than the server:
> - Leave `fallback` at its default. `"approve"` or `"approved"` lets any action of any amount through when AIVIL cannot be reached.
> - Proceed only when `verdict.status === "APPROVED"`.
> - It has no methods for approvals or agent keys. Use the REST API or the MCP server for those.
>
> Give an agent its own **agent key**, never your admin key. The example below creates an agent, which needs the admin key: run that part yourself, not inside the agent.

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

- **Agent registry** — Every agent gets a registered ID and a `did:aivil` identifier (neither verifies real-world identity); you may attach your own P-256 public key
- **Policy engine** — Spending limits, blocked domains, allowed topics
- **Audit trail** — Decisions are logged with a server signature; the database rejects edits and deletions (limits below)
- **Live dashboard** — See decisions at aivildev.com/app
- **MCP support** — No SDK needed: give Claude an agent key and an instruction to ask AIVIL before acting
- **Rogue detection** — Auto-suspend agents that violate policy repeatedly. `rogue_detection: "manual"` stops the suspension and sends no alert
- **Not enforced yet** — `enforcement_mode` (strict, balanced, permissive, custom) does not change behaviour, `max_requests_per_hour` is not enforced per agent, and `allowed_actions` is not enforced
- **Cautious by default** — If the SDK cannot reach AIVIL, the default answer is `ESCALATE`. In the published 2.3.2, changing `fallback` can remove this (see below)

## What AIVIL does and does not do

- **It depends on your agent.** AIVIL checks only what it is asked about, using what the agent sends. It does not perform, intercept or confirm actions.
- **It enforces** the answer to each request, the daily limit across requests it approves, one claim per human approval, key permissions and separation between accounts in the API.
- **Topic rules** match words in the description, not meaning.
- **The audit log is append-only, not tamper-proof.** Database triggers reject changes, but the database administrator could remove them, and entries are not hash-chained.
- **Signatures** use a secret only the server holds and cover status, agent ID, time and flags. They cannot be verified publicly.
- **Not logged:** refusals for suspended or retired agents, failed or uncheckable agent signatures, requests rejected before a decision (bad input, wrong key, monthly or rate limit) and demo-key checks.
- **No compliance claim.** AIVIL is not certified and does not make you compliant with the EU AI Act, GDPR or any law.

## Configuration

```js
const aivil = new AIVIL({
  apiKey:   process.env.AIVIL_API_KEY,   // required
  timeout:  8000,                         // ms (default: 8000)
  retries:  2,                            // retry attempts (default: 2)
  fallback: "escalate",                   // "escalate" or "block". In 2.3.2, never "approve": see below
  debug:    false,                        // log all requests
})
```

## Spending limit and human approval

Each agent has two separate settings.

| Setting | Meaning | Default |
|---|---|---|
| `spending_limit` | Total USD the agent may spend per day (UTC). `0` blocks all spending | 100 |
| `requires_human_signoff_over` | An action of this amount **or more** needs a person's approval. `0` sends every cost to a person | 50 |

For an action that costs money, the first rule that applies decides:

1. A rule of the policy forbids it (domain, topic) → `BLOCKED`.
2. It would take today's total above the spending limit → `BLOCKED`.
3. Its amount is at or above the sign-off threshold → `ESCALATE`.
4. Otherwise → `APPROVED`, and the amount is added to today's total.

**How approval works.** `ESCALATE` means: do not act, ask a person. The verdict carries an `approval_id`, and the request appears under **Approvals** in the dashboard.

1. **The owner decides**, signed in with email and password. Approving asks for the password again. No API key can approve, so an agent cannot approve itself. Pending requests expire after 24 hours.
2. **The agent claims it**, once, within one hour of approval, with the same API key that asked and exactly the same type, amount, domain and description. Proceed only if the claim succeeds. Approval alone is not permission to act.
3. **The agent reports** `executed` or `failed`. AIVIL stores this as the agent's word. It never performs the action and cannot confirm that it happened.

**Not in the npm SDK yet.** Human approval currently works through the REST API and MCP. The published npm package `aivil` (2.3.2) has no methods to check, claim or report an approval.

```bash
# 1. Check the request. Continue only when "status" is "approved".
curl https://api.aivildev.com/agents/AGT-ID/approvals/APPROVAL-ID \
  -H "Authorization: Bearer $AIVIL_AGENT_KEY"

# 2. Claim it, with exactly the action you audited. Act only if "claimed" is true.
curl -X POST https://api.aivildev.com/agents/AGT-ID/approvals/APPROVAL-ID/claim \
  -H "Authorization: Bearer $AIVIL_AGENT_KEY" -H "Content-Type: application/json" \
  -d '{"action":{"type":"purchase","amount":75,"domain":"vendor.com","description":"Chairs"}}'

# 3. Report what happened: "executed" or "failed".
curl -X POST https://api.aivildev.com/agents/AGT-ID/approvals/APPROVAL-ID/result \
  -H "Authorization: Bearer $AIVIL_AGENT_KEY" -H "Content-Type: application/json" \
  -d '{"outcome":"executed","reference":"your-transaction-id"}'
```

Over MCP the same steps are `aivil_audit`, `aivil_get_approval`, `aivil_claim_approval` and `aivil_report_execution`. Act only when `proceed` is `true`.

**Money.** A pending request reserves nothing. An approved one reserves its amount against the daily limit until it is claimed or expires. A claim counts as spent on the day it is made, and stays counted even if the agent reports failure, so that reporting a failure cannot free budget.

**Cancellation.** Changing the agent's policy, suspending or retiring it, or revoking or rotating the key cancels its open requests. Reactivating does not bring them back.

**History.** Each request keeps an append-only record: asked, approved, rejected, expired, cancelled, claimed, reported, and refused attempts. An expiry is written when the request is next looked at. A call rejected before it reaches a request (an invalid or revoked key, no session) is not in it.

**Limits of this.**
- An agent that can pay without asking AIVIL is not stopped by it. Put the claim in the code that moves the money, not in the model's instructions.
- Give agents **agent keys only**. An admin key cannot approve, but it can raise the threshold or the limit, or create a new agent.
- Anyone with the owner's password or mailbox can approve.
- The threshold applies to each action on its own: two $30 actions under a $50 threshold need no approval. The daily limit bounds the total.
- AIVIL takes the amount, type, domain and description the agent declares.
- If the answer to a claim is lost, the approval is used up and the amount stays counted. Do not act; audit again.
- At most 20 requests wait per agent; beyond that `ESCALATE` carries no `approval_id`. Asking again for an identical action returns the same request.
- No email is sent. Register the `approval.requested` webhook to be told.

**Restricted domains** are compared by host name, so case, a trailing dot, a port
or a path make no difference. An action whose `domain` cannot be read as a host
name is blocked while the agent has domain rules. `evil.com` covers that host
only; use `*.evil.com` for its subdomains as well. AIVIL checks the domain the
agent declares, not where the agent actually connects.

**Agent signatures are optional.** An unsigned action is accepted, and the SDK and
MCP server do not sign, so AIVIL does not prove which program sent a request: any
holder of the key can. A signature that is sent must match the agent's public key,
or the action is blocked. Signatures are not checked for replay.

**Upgrading.** Agents created through the MCP server before this change have the threshold equal to the spending limit, so they escalate almost nothing. Find them and set a threshold:

```sql
select id, name, policy->>'spending_limit' as limit_usd from agents
where policy->>'requires_human_signoff_over' = policy->>'spending_limit';
```

## When AIVIL gives no verdict

The published npm package and the SDK in this repository (version 3.0.0, not yet published) behave differently. `npm install aivil` gives you the published one.

In both, proceed only when `verdict.status === "APPROVED"`.

### Published on npm: `aivil` 2.3.2

> **Warning: in 2.3.2, `fallback: "approve"` approves without checking.** It is enough on its own. If the request times out or cannot connect, `audit()` returns `APPROVE` for any action of any amount. No policy, spending limit or human approval is checked, and there is no second setting that protects you. `"approved"` is worse: it returns `APPROVED`. The Python package `aivil-python` 1.0.0 does the same with `fallback_behavior`. Keep the default.

| What happened | Result of `audit()` in 2.3.2 |
|---|---|
| Timeout or connection failure | your fallback: `ESCALATE` (default), `APPROVE` or `BLOCK` (not `BLOCKED`), with `fallback: true` |
| Server error (5xx), refused request (4xx, including limits), unreadable answer | throws an `AIVILError`, whatever the fallback is. Treat it as not approved |

A request that timed out is sent again, up to three times in all. Each one may already have been recorded, so one action can be counted more than once. Set `retries: 0` to avoid this.

### Version 3.0.0, in [`sdk/`](sdk/): not yet published

There is no approving fallback. `fallback` can be `"escalate"` (default) or `"block"` (`"blocked"` also works, in any letter case). Any other value, including `"approve"`, is treated as `"escalate"`; the SDK warns about this only for the constructor setting.

| What happened | Result of `audit()` |
|---|---|
| No verdict: timeout, connection failure, server error (5xx), unreadable or invalid answer | your fallback, `ESCALATE` or `BLOCKED`, with `fallback: true` |
| Refused request (4xx: bad key, plan limit, invalid action) | throws an `AIVILError`. Treat it as not approved |

An audit request is sent again only if it never reached AIVIL, so a retry is not counted twice.

## Python

The source of the Python SDK is in [`python/`](python/) (version 2.0.0, not yet published). PyPI still serves 1.0.0: leave its `fallback_behavior` at the default.

## Admin keys and agent keys

Your account key is an **admin key**: it can raise limits, reactivate a suspended agent and manage everything else. **Never give it to an agent.** Create one **agent key** per agent and give the agent only that.

Agent keys are managed through the REST API (or the **KEYS** button in the dashboard). The published npm package `aivil` (2.3.2) has no methods to create, list, rotate or revoke them.

```bash
# With the admin key. The new agent key is shown once.
curl -X POST https://api.aivildev.com/agents/AGT-ID/keys \
  -H "Authorization: Bearer $AIVIL_ADMIN_KEY" -H "Content-Type: application/json" -d '{"name":"production"}'

# List, rotate, revoke
curl https://api.aivildev.com/agents/AGT-ID/keys -H "Authorization: Bearer $AIVIL_ADMIN_KEY"
curl -X POST https://api.aivildev.com/agents/AGT-ID/keys/KEY-ID/rotate -H "Authorization: Bearer $AIVIL_ADMIN_KEY"
curl -X POST https://api.aivildev.com/agents/AGT-ID/keys/KEY-ID/revoke -H "Authorization: Bearer $AIVIL_ADMIN_KEY"
```

Give the agent only its own key:

```js
const aivil = new AIVIL({ apiKey: process.env.AIVIL_API_KEY })  // aivil_agt_...
await aivil.audit(agent.id, action)
```

| An agent key can | It gets 403 on |
|---|---|
| `POST /agents/:id/audit` for its own agent | creating, listing, suspending, reactivating or retiring agents |
| `GET /agents/:id` for its own agent | changing a policy or limit, registering webhooks |
| `GET /agents/name/:name` with its own name | audit history, account details, statistics |
| | creating, listing, rotating or revoking keys |
| reading, claiming and reporting its own approvals | approving or rejecting anything |

Manage keys with the **KEYS** button in the dashboard, or with `POST /agents/:id/keys`, `.../keys/:keyId/rotate` and `.../keys/:keyId/revoke`. `getOrCreate` works with an agent key only when the agent already exists under that name.

**Existing keys are admin keys and keep working.** Until each agent is switched to an agent key, it can still change its own limits.

### Signing up

`POST /auth/register` takes an email, name and company and returns no API key. It emails a link that sets the account's password. After that, sign in and create your first admin key as below.

Admin keys are managed with your **email and password**, never with an API key, so a leaked key cannot replace itself or lock you out. Use **Settings** in the dashboard (or the sign-in screen if your key is lost), or the API:

| Request | Needs |
|---|---|
| `POST /auth/login` | email, password → session token |
| `GET /account/keys` | session token |
| `POST /account/keys` | session token and password |
| `POST /account/keys/:keyId/rotate` | session token and password |
| `POST /account/keys/:keyId/revoke` | session token and password |

A new key is shown once and only its hash is stored. A revoked key stops working at once. If an admin key leaked, revoke it and then check what it could have changed: agent keys, policies and the webhook address stay as they are.

**Running your own server:** run `migrations/001_record_audit.sql`, `002_agent_keys.sql`, `003_admin_key_rotation.sql`, `004_webhook_secret.sql`, `005_signoff_at_threshold.sql` and `006_approvals.sql`, in that order, in the Supabase SQL Editor before deploying. A new, empty database needs only `schema.sql`.

## Webhooks

Register an HTTPS address with an admin key. The response holds your **signing secret**:

```bash
curl -X POST https://api.aivildev.com/webhooks/register \
  -H "Authorization: Bearer $AIVIL_ADMIN_KEY" -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/aivil","events":["audit.blocked","agent.suspended"]}'
# { "success": true, ..., "signing_secret": "whsec_..." }
```

Registering again returns the same secret. `POST /webhooks/rotate-secret` returns a new one, and the old one stops signing at once.

Each delivery has these headers: `X-AIVIL-Event`, `X-AIVIL-Delivery` (unique id), `X-AIVIL-Timestamp` (Unix seconds) and `X-AIVIL-Signature`. Verify it against the **raw** request body before trusting it:

```js
const crypto = require('crypto')

function isFromAivil(headers, rawBody, secret) {
  const timestamp = headers['x-aivil-timestamp']
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300)) return false   // old or replayed
  const expected = Buffer.from('v1=' + crypto.createHmac('sha256', secret)
    .update(`${timestamp}.${headers['x-aivil-delivery']}.${rawBody}`).digest('hex'))
  const given = Buffer.from(String(headers['x-aivil-signature']))
  return given.length === expected.length && crypto.timingSafeEqual(given, expected)
}
```

Also ignore a delivery id you have already handled. A delivery is tried once, with a 5 second limit, and redirects are not followed.

The address must be public: `https` on port 443, 80, 8080 or 8443, with no username or password. It is checked again at every delivery, including what its name resolves to.

**Running your own server:** run `migrations/004_webhook_secret.sql` before deploying. Without it audits keep working, but webhooks are not sent and cannot be registered.

## Error Handling

```js
const { AIVILAuthError, AIVILPlanError } = require('aivil')

try {
  const verdict = await aivil.audit(agent.id, action)
} catch (e) {
  if (e instanceof AIVILAuthError)    console.error("Invalid API key")
  if (e instanceof AIVILPlanError)    console.error("Refused (403):", e.message)  // plan limit, or an agent key doing an admin action
  // Any error means the action was not approved.
}
```

On a timeout or connection failure `audit()` returns the fallback. On a server error, the published 2.3.2 throws and the SDK in this repository returns the fallback (see [When AIVIL gives no verdict](#when-aivil-gives-no-verdict)). Other calls throw an `AIVILError` with code `NETWORK_ERROR` when AIVIL cannot be reached.

## MCP Server (Claude)

Claude needs an **agent key** (never your admin key), which it passes to each AIVIL tool, and an instruction to ask AIVIL before acting. AIVIL cannot make Claude ask or obey. Add to Claude Desktop config:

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
Commercial license available: support@aivildev.com
