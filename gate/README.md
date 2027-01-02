# AIVIL Gate (prototype)

An MCP server that sits in front of another MCP server. Your agent sees that server's
tools, but a call reaches it only after AIVIL approves it.

    agent -> AIVIL Gate -> mailbox, shop, database, ...
                 |
               AIVIL  (approve / wait for you / block)

| AIVIL answers | What the gate does |
|---|---|
| Approved | Runs the call |
| Escalate | Holds it. After you approve, `aivil_check` runs it once |
| Blocked, suspended, no answer | Does not run it |

## Try it with the pretend mailbox

You need Node and Claude Desktop. No real email is sent.

1. In the AIVIL dashboard, create an agent. Under **Allowed action types** put `list_sent`.
   Then every other tool, including `send_email`, waits for you.
2. Create a key for that agent (agent key, not your admin key).
3. Copy `gate.example.json` to `gate.json` in this folder.
4. In Claude Desktop open Settings, Developer, Edit Config, and add:

```json
{
  "mcpServers": {
    "aivil-gate": {
      "command": "node",
      "args": ["C:\\path\\to\\AIVIL\\gate\\gate.js", "C:\\path\\to\\AIVIL\\gate\\gate.json"],
      "env": { "AIVIL_API_KEY": "the agent key", "AIVIL_AGENT_ID": "AGT-..." }
    }
  }
}
```

5. Restart Claude Desktop and ask: "Send an email to anna@shop.com saying the order is ready."
6. Claude reports that it is waiting. Approve it in the dashboard, then tell Claude to check.
7. The "sent" email is in `gate/outbox.jsonl`.

## Put it in front of another server

Set `upstream` to the command that starts that MCP server (`command`, `args`, `env`).
It must talk over stdio. The tool name is the action type AIVIL sees. For each tool you
can say where the website and the money amount are:

```json
"tools": { "buy": { "type": "purchase", "domainFrom": "url", "amountFrom": "price" } }
```

`domainFrom` takes an argument name or a list of names. Without `amountFrom` a call counts
as costing nothing, so set it for every tool that spends money.

## Limits

- It holds back only what goes through it. If the agent has another way to send or buy,
  or can run commands and read files on this computer, it can go around the gate.
- The owner must see the whole call, so a call whose arguments do not fit in 2000
  characters is refused. Long emails are refused.
- Every call uses one audit from your monthly limit.
- A waiting approval works once and expires after 24 hours.

# Web gate (prototype)

For agents that do not use MCP. The agent sends its web requests to the gate.

- **Connected services** (`/s/<name>/<path>`): the gate holds the service's key, AIVIL
  checks the whole request, and an escalated one waits for you.
- **Other websites**: the agent uses the gate as its HTTP proxy. Only the site's name is
  seen, so it is opened or refused. Nothing is decrypted.

## Try it with the pretend shop

Nothing is bought. In the AIVIL dashboard create an agent with a daily limit of 500,
approval from 100, and an agent key. Then, in this folder, in PowerShell:

```powershell
Copy-Item web-gate.example.json web-gate.json
$env:SHOP_KEY = "pretend-shop-key"; node demo-shop.js
```

In a second window:

```powershell
$env:SHOP_KEY = "pretend-shop-key"; node web-gate.js web-gate.json
```

In a third window, acting as the agent (`curl.exe` asks for nothing else):

```powershell
curl.exe -u "AGT-...:the-agent-key" http://127.0.0.1:8787/s/shop/orders -H "content-type: application/json" -d '{\"item\":\"box\",\"quantity\":2,\"total\":10}'
```

A total of 10 is ordered at once. Order 1 `printer` for 120 and the answer is
`waiting` with an `approval_id`. Approve it in the dashboard, then:

```powershell
curl.exe -u "AGT-...:the-agent-key" -X POST http://127.0.0.1:8787/aivil/check/THE-APPROVAL-ID
```

For other websites, set `HTTPS_PROXY` and `HTTP_PROXY` to
`http://AGT-...:the-agent-key@127.0.0.1:8787`. Not every program obeys these.

## Connect a real service

In `web-gate.json`, give its address, the header that holds its key, and the body field
with the money amount (`amountFrom`). That field must be the total the service will
charge. Only JSON request bodies are accepted. The action types AIVIL sees are
`<name>.read` and `<name>.write`, and `visit_site` for other websites.

## Limits

- The agent must have no other way out. If it has the service's key or an open network,
  it can go around the gate. A firewall that lets the agent's machine reach only the gate
  closes that.
- `GET` requests count as costing nothing. A service that spends money on a `GET` must not
  be connected.
- The gate listens on this computer only, over plain HTTP. Do not open it to a network
  without HTTPS in front.
- One audit is used per request, and one per website connection.

## Locked box (not yet tested: needs Docker)

`locked-box/` runs the agent on a network whose only way out is the gate. The agent's
allowed actions must include `shop.read`. From that folder:

```powershell
$env:AGENT_ID = "AGT-..."; $env:AGENT_KEY = "the-agent-key"; docker compose run --rm agent node /box/check.js
```

Every line should say PASS (set SHOP_KEY to any value first). Until it has, do not tell anyone the box holds. To run your
own agent, change the `agent` service's image, files and command.

## Proving nothing went around it

Export what the service itself received, one JSON object per line (the fields sent
to it, plus `at` if it records the time), and compare with AIVIL's approvals:

```powershell
$env:AIVIL_ADMIN_KEY = "your-admin-key"; node compare.js orders.jsonl shop
```

Any line printed as `NOT APPROVED` reached the service without its own approval.
Run it yourself, never from the agent's computer. It needs the server version that
has `/audit/approved`.

## What the web gate promises, and what it does not

**Set up as described below, an agent can act on a connected service only through
the gate, and the gate sends nothing AIVIL did not approve.**

Setup that the promise depends on:

1. The agent runs in the locked box (no network but the gate). Not yet tested.
2. The agent holds only its **agent** key. The gate refuses an admin key.
3. Service keys are in the gate's environment only: never in the agent's files,
   environment, prompt or mounted folders.
4. Websites stay closed (no `"websites": true`).

Not covered:

- "Approved" means it broke none of your rules. A request no rule mentions is
  approved, so set allowed actions and limits.
- The amount is the field named in `amountFrom`. If the service works out its own
  price and ignores that field, an agent could state a smaller one.
- Reads are checked with amount 0. Only connect a service whose reads change nothing.
- With `"websites": true` only the site's name is checked, not what is sent to it.
- Whoever controls the computer running the gate controls the gate.
- The MCP gate covers only the server behind it, not the agent's other tools.
