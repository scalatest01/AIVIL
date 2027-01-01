# AIVIL with Zapier, Make and n8n

The same three steps everywhere: **ask AIVIL, check the answer, then act.**
Continue only when the status is exactly `APPROVED`. If the request fails, do not act.

Use the agent's own key and ID (dashboard → My Agents → CONNECT). Never your admin key.

None of these are published in the Zapier, Make or n8n app directories.

## n8n

1. Workflows → Import from file → `n8n/aivil-check.json`.
2. In **Ask AIVIL**, replace `AGT-XXXXXXXX` with your agent ID.
3. Create a Header Auth credential: name `Authorization`, value `Bearer ` followed by your agent key.
4. Replace **Do the action here** with your own step.

## Make

1. Add **HTTP → Make a request** before the step that acts.
2. URL `https://api.aivildev.com/agents/YOUR_AGENT_ID/audit`, method `POST`.
3. Headers: `Authorization` = `Bearer YOUR_AGENT_KEY`.
4. Body type Raw, content type JSON:
   `{"action":{"type":"purchase","amount":30,"domain":"supplier.com","description":"Towels"}}`
5. Turn **Parse response** on.
6. On the link to the next step, add a filter: `data.verdict.status` **Equal to** `APPROVED`.

If you put text from earlier steps into the body, build it with Make's JSON module so that
quotes in the text cannot change the request.

## Zapier

Without the app below: add **Webhooks by Zapier → Custom Request** with the same URL, headers
and body as Make, then a **Filter** step: `verdict status` *exactly matches* `APPROVED`.

The app in `zapier/` adds four steps: Check Action, Find Approval, Claim Approval and
Report Result. To install it privately in your own Zapier account (needs Node 22):

```
cd integrations/zapier
npm install
npx zapier-platform-cli login
npx zapier-platform-cli register "AIVIL"
npx zapier-platform-cli push
```

## When the answer is ESCALATE

Nothing should happen yet. You get an email and decide in the dashboard under Approvals.
A later run then uses Find Approval, Claim Approval (once, just before acting) and
Report Result, with the `approval_id` from the first answer.
