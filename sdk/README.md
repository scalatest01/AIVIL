# aivil

SDK for [AIVIL](https://aivildev.com): your agent asks before it acts, AIVIL checks the
request against the agent's policy, and your code obeys the answer.

AIVIL cannot stop an agent that acts without asking.

This README describes version 3.0.0. If `npm view aivil version` shows an older version,
3.0.0 has not been published yet, and `npm install aivil` installs different code.

## Install

```bash
npm install aivil@^3
```

Node 18 or newer. No dependencies.

## Use

Give an agent its own **agent key** (`aivil_agt_...`). Never give it your admin key.

```js
const AIVIL = require("aivil");

const aivil = new AIVIL({ apiKey: process.env.AIVIL_API_KEY }); // agent key

const verdict = await aivil.audit(process.env.AIVIL_AGENT_ID, {
  type: "purchase",
  amount: 30,
  domain: "openai.com",
  description: "Buy API credits",
});

if (verdict.status === "APPROVED") {
  // act
} else {
  // do not act: "ESCALATE" needs a person, "BLOCKED" is refused
}
```

**Proceed only when `verdict.status` is exactly `"APPROVED"`.**

## When AIVIL gives no verdict

No setting and no failure produces `APPROVED`.

| What happened | Result of `audit()` |
|---|---|
| Timeout, connection failure, server error (5xx), unreadable or invalid answer | the fallback, `ESCALATE` (default) or `BLOCKED`, with `fallback: true` |
| Refused request (4xx: bad key, plan limit, invalid action) | throws an `AIVILError`. Treat it as not approved |

`fallback` can be `"escalate"` (default) or `"block"` (`"blocked"` also works, in any letter
case). Any other value, including `"approve"`, is treated as `"escalate"`.

An audit request is sent again only if it never reached AIVIL, so a retry is not counted twice.

## Human approval

An `ESCALATE` verdict may carry `approval_id`. The account owner approves or rejects it in
the dashboard. The SDK cannot.

```js
const request = await aivil.getApproval(agentId, verdict.approval_id);
if (request.status === "approved") {
  await aivil.claimApproval(agentId, verdict.approval_id, action); // once, with the same action
  // act, then:
  await aivil.reportExecution(agentId, verdict.approval_id, "executed", "your reference");
}
```

These methods have no fallback: any failure throws, and you must not act.

## Changes from 2.3.2

- **Breaking:** `fallback: "approve"` no longer approves. It is treated as `"escalate"`.
- **Breaking:** `fallback: "block"` returns `BLOCKED` (2.3.2 returned `BLOCK`).
- **Breaking:** a server error or unreadable answer from `audit()` now returns the fallback
  instead of throwing.
- `getOrCreate()` creates an agent only when the server says there is none.
- Added: `getApproval`, `claimApproval`, `reportExecution`, `createAgentKey`, `listAgentKeys`,
  `rotateAgentKey`, `revokeAgentKey`, `AIVILPermissionError`.

## Network use

Besides your requests to the AIVIL API, the SDK asks `registry.npmjs.org` at most once a day
whether a newer version exists, and prints a notice if so.

MIT licence.
