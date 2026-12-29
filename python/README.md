# aivil-python

Python SDK for [AIVIL](https://aivildev.com): your agent asks before it acts, AIVIL checks
the request against the agent's policy, and your code obeys the answer.

AIVIL cannot stop an agent that acts without asking.

**Upgrade from 1.0.0.** In 1.0.0, a `fallback_behavior` setting could report an approval
without any check.

```bash
pip install "aivil-python>=2"
```

```python
import os
from aivil import AIVIL

aivil = AIVIL(os.environ["AIVIL_API_KEY"])  # an agent key, never your admin key

verdict = aivil.audit(os.environ["AIVIL_AGENT_ID"], {
    "type": "purchase",
    "amount": 30,
    "domain": "openai.com",
    "description": "Buy API credits",
})

if verdict["status"] == "APPROVED":
    ...  # act
else:
    ...  # do not act: "ESCALATE" needs a person, "BLOCKED" is refused
```

**Proceed only when `status` is exactly `"APPROVED"`.**

## When AIVIL gives no verdict

No setting and no failure produces `APPROVED`. A timeout, connection failure, server error
or unreadable answer returns the fallback, `ESCALATE` (default) or `BLOCKED`, with
`"fallback": True`. A refused request (bad key, plan limit, invalid action) raises
`AIVILError`: treat it as not approved.

`fallback_behavior` can be `"escalate"` or `"block"`. Any other value, including
`"approve"`, is treated as `"escalate"`.

## Human approval

An `ESCALATE` verdict may carry `approval_id`. The account owner approves or rejects it in
the dashboard. Then claim it, once, just before acting:

```python
approval_id = verdict.get("approval_id")
if approval_id and aivil.get_approval(agent_id, approval_id)["status"] == "approved":
    aivil.claim_approval(agent_id, approval_id, action)  # raises if you must not act
    # act, then say what happened
    aivil.report_execution(agent_id, approval_id, "executed")
```

`action` is the same one you audited. These methods have no fallback: any failure raises.
If `claim_approval` raises, do not act.

## Changes in 2.1.0

- Added `get_approval`, `claim_approval` and `report_execution`.

## Changes from 1.0.0

- **Breaking:** no fallback value approves. In 1.0.0, `"approve"` returned `APPROVE` and
  `"approved"` returned `APPROVED` without any check.
- **Breaking:** `"block"` returns `BLOCKED` (1.0.0 returned `BLOCK`).
- **Breaking:** a server error or unreadable answer from `audit()` returns the fallback.
- A request that changes something is not sent twice after it has left.

MIT licence.
