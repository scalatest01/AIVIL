// How to connect one agent, with its real ID and key already filled in.
import { useState, useEffect, useRef } from "react";

const WAIT_MS = 6000;
const GIVE_UP_AFTER = 50; // five minutes

// A pretend purchase that should wait for a person. Where the rules cannot
// produce that, it costs nothing, so no test ever spends or breaks a limit.
const testAction = (policy = {}) => {
  const from = Number(policy.requires_human_signoff_over ?? 50), limit = Number(policy.spending_limit ?? 100);
  const amount = Math.max(from, 0.01) <= limit ? Math.max(from, 0.01) : 0;
  const topic = policy.allowed_topics?.[0];
  return { type: "purchase", amount, domain: "test.aivildev.com", description: "Test request from the AIVIL dashboard" + (topic ? `: ${topic}` : "") };
};

const snippets = (id, key) => ({
  JavaScript: `// npm install aivil
const AIVIL = require("aivil");
const aivil = new AIVIL({ apiKey: "${key}" });

const verdict = await aivil.audit("${id}", {
  type: "purchase", amount: 30, domain: "supplier.com", description: "Towels",
});

if (verdict.status === "APPROVED") {
  // do it
} else {
  // do not: ESCALATE waits for a person, BLOCKED is refused
}`,
  Python: `# pip install aivil-python
from aivil import AIVIL
aivil = AIVIL("${key}")

verdict = aivil.audit("${id}", {
    "type": "purchase", "amount": 30, "domain": "supplier.com", "description": "Towels",
})

if verdict["status"] == "APPROVED":
    pass  # do it
else:
    pass  # do not: ESCALATE waits for a person, BLOCKED is refused`,
  Claude: `1. In Claude, add a custom connector: https://mcp.aivildev.com/mcp
2. Tell Claude:

Before you buy, send or call anything, ask AIVIL using agent ID ${id}
and API key ${key}.
Act only when AIVIL answers proceed: true. Otherwise do not act, and tell me.
If it answers ESCALATE, wait for me. When I say I approved it, check the
approval. If it is approved, claim it just before acting, with exactly the same
action, and act only if the claim answers proceed: true. Then report the result.`,
  "Zapier / Make / n8n": `Add an HTTP request step before the step that acts.

Method:  POST
URL:     https://api.aivildev.com/agents/${id}/audit
Header:  Authorization: Bearer ${key}
Header:  Content-Type: application/json
Body:    {"action":{"type":"purchase","amount":30,"domain":"supplier.com","description":"Towels"}}

Then add a filter: continue only if verdict.status is exactly APPROVED.`,
});

export default function ConnectAgent({ agent, apiKey, api, colors: C, createKey, onDone, onApprovals }) {
  const [key, setKey] = useState("");
  const [tab, setTab] = useState("JavaScript");
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState(false);
  const [trial, setTrial] = useState(null);
  const [trying, setTrying] = useState(false);
  const started = useRef(false);
  const base = `/agents/${agent.id}/keys`;
  const mono = { fontFamily:"'JetBrains Mono',monospace" };
  const button = { background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textMid, padding:"8px 12px", cursor:"pointer", fontSize:11, letterSpacing:1, ...mono };

  const makeKey = async () => {
    setError("");
    try {
      const data = await api("POST", base, { name: "Connect" }, apiKey);
      if (data.error) setError(data.error); else setKey(data.api_key);
    } catch (e) { setError("Could not create the key. Press KEYS in the agent list to try again."); }
  };
  useEffect(() => { if (createKey && !started.current) { started.current = true; makeKey(); } }, []);

  // A key's "last used" time is set the first time the agent really calls.
  useEffect(() => {
    if (connected) return undefined;
    let tries = 0;
    const timer = setInterval(async () => {
      if (++tries > GIVE_UP_AFTER) return clearInterval(timer);
      try {
        const data = await api("GET", base, null, apiKey);
        if (data.keys?.some((k) => k.is_active && k.last_used_at)) setConnected(true);
      } catch (e) { /* try again next time */ }
    }, WAIT_MS);
    return () => clearInterval(timer);
  }, [connected]);

  const tryIt = async () => {
    setTrying(true); setError(""); setTrial(null);
    try {
      const data = await api("POST", `/agents/${agent.id}/audit`, { action: testAction(agent.policy) }, apiKey);
      if (data.verdict) setTrial(data.verdict); else setError(data.error || "The test did not get an answer.");
    } catch (e) { setError("The test did not reach AIVIL."); }
    setTrying(false);
  };

  const code = snippets(agent.id, key || "YOUR_AGENT_KEY")[tab];
  const copy = async () => {
    try { await navigator.clipboard.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 2000); }
    catch (e) { setError("Could not copy. Select the text and copy it by hand."); }
  };

  return (
    <div style={{ background:C.card, border:`1px solid ${C.gold}44`, borderRadius:10, padding:24, maxWidth:680 }}>
      <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:26, color:C.text, margin:"0 0 4px" }}>Connect your agent</h1>
      <div style={{ fontSize:11, color:C.textDim, marginBottom:16, ...mono }}>{agent.name} · {agent.id}</div>
      {error && <div role="alert" style={{ fontSize:11, color:C.red, marginBottom:12, ...mono }}>{error}</div>}
      <div style={{ fontSize:12, color:C.textMid, lineHeight:1.7, marginBottom:12 }}>
        Test with a small amount first, and recheck after every change to your agent. Put the real command or message in the description, so AIVIL and you can see it.
      </div>
      {key ? (
        <div style={{ fontSize:12, color:C.text, lineHeight:1.7, border:`1px solid ${C.gold}`, borderRadius:6, padding:"8px 12px", marginBottom:14 }}>
          This code holds a new agent key, shown only now. Copy it before you leave, and keep it private.
        </div>
      ) : (
        <div style={{ fontSize:12, color:C.textMid, lineHeight:1.7, marginBottom:14 }}>
          <button onClick={makeKey} style={{ ...button, color:C.gold, border:`1px solid ${C.gold}44` }}>CREATE A KEY FOR THIS CODE</button>
        </div>
      )}
      <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginBottom:10 }}>
        {Object.keys(snippets("", "")).map((name) => (
          <button key={name} aria-pressed={tab === name} onClick={() => setTab(name)}
            style={{ ...button, ...(tab === name ? { color:C.gold, border:`1px solid ${C.gold}` } : {}) }}>{name}</button>
        ))}
      </div>
      <pre style={{ background:C.bg, border:`1px solid ${C.border}`, borderRadius:6, padding:14, margin:"0 0 10px", color:C.text, fontSize:11, lineHeight:1.7, whiteSpace:"pre-wrap", wordBreak:"break-word", ...mono }}>{code}</pre>
      <button onClick={copy} style={{ ...button, color:C.gold }}>{copied ? "COPIED" : "COPY"}</button>
      <div style={{ borderTop:`1px solid ${C.border}`, marginTop:16, paddingTop:14 }}>
        <div style={{ fontSize:12, color:C.textMid, lineHeight:1.7, marginBottom:8 }}>
          No code yet? Send a pretend request and see what AIVIL answers. It is recorded in the audit log as a test.
        </div>
        <button disabled={trying} onClick={tryIt} style={{ ...button, color:C.gold, border:`1px solid ${C.gold}44` }}>TRY IT</button>
        {trial && (
          <div role="status" style={{ fontSize:12, color:C.text, lineHeight:1.7, marginTop:10, ...mono }}>
            {trial.status}: {trial.reason}
            {trial.status === "ESCALATE" && trial.approval_id && (
              <div style={{ color:C.textMid }}>
                It is waiting in Approvals. Reject it there once you have seen it, so it does not hold part of today's limit.{" "}
                <button onClick={onApprovals} style={{ ...button, color:C.gold }}>OPEN APPROVALS</button>
              </div>
            )}
          </div>
        )}
      </div>
      <div role="status" style={{ fontSize:12, color:connected ? C.green : C.textMid, margin:"16px 0", ...mono }}>
        {connected ? "Connected ✓ Your agent has reached AIVIL." : "Waiting for your agent's first check…"}
      </div>
      <button onClick={onDone} style={{ background:C.gold, border:"none", borderRadius:4, color:C.bg, padding:"10px 20px", cursor:"pointer", fontSize:11, letterSpacing:2, fontWeight:700, ...mono }}>VIEW ALL AGENTS →</button>
    </div>
  );
}
