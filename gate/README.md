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
