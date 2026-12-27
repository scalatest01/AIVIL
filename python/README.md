# aivil-python

Python SDK for [AIVIL](https://aivildev.com): your agent asks before it acts, AIVIL checks
the request against the agent's policy, and your code obeys the answer.

AIVIL cannot stop an agent that acts without asking.

This README describes version 2.0.0. If PyPI shows an older version, 2.0.0 has not been
published yet. **Do not use 1.0.0 with `fallback_behavior` other than the default.**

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

This SDK has no methods for approval requests yet. Use the REST API: see
https://aivildev.com/docs.

## Changes from 1.0.0

- **Breaking:** no fallback value approves. In 1.0.0, `"approve"` returned `APPROVE` and
  `"approved"` returned `APPROVED` without any check.
- **Breaking:** `"block"` returns `BLOCKED` (1.0.0 returned `BLOCK`).
- **Breaking:** a server error or unreadable answer from `audit()` returns the fallback.
- A request that changes something is not sent twice after it has left.

MIT licence.
