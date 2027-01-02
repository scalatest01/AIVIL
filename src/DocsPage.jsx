import { useState } from "react";
import { InfoLinks } from "./InfoPages";

const C = {
  bg:"#04060c", surface:"#080c14", card:"#0d1220",
  border:"#151f30", borderHover:"#2a3a60",
  gold:"#c9a84c", goldDim:"rgba(201,168,76,0.08)",
  text:"#dde4f0", textDim:"#7b8bae", textMid:"#7a90b8",
  green:"#00d68f", red:"#ff4d6a", blue:"#4fc3f7", purple:"#c792ea",
};

const NAV_SECTIONS = [
  { id:"quickstart", label:"Quick Start" },
  { id:"mcp", label:"MCP Server ✦ New" },
  { id:"agent-keys", label:"Admin & Agent Keys" },
  { id:"admin-keys", label:"Managing Admin Keys" },
  { id:"authentication", label:"Authentication" },
  { id:"agents", label:"Agents" },
  { id:"audit", label:"Audit" },
  { id:"sharing", label:"Sharing the Record" },
  { id:"policy", label:"Policy Engine" },
  { id:"approvals", label:"Human Approval" },
  { id:"webhooks", label:"Webhooks" },
  { id:"security", label:"Security & Rogue Detection" },
  { id:"api-reference", label:"API Reference" },
  { id:"examples", label:"Code Examples" },
  { id:"errors", label:"Errors" },
];

const Code = ({ children, lang = "javascript" }) => (
  <div style={{ background:"#030508", border:`1px solid ${C.border}`, borderRadius:8, overflow:"hidden", marginBottom:16 }}>
    <div style={{ padding:"8px 16px", borderBottom:`1px solid ${C.border}`, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
      <span style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2 }}>{lang.toUpperCase()}</span>
      <button onClick={()=>navigator.clipboard.writeText(children)} style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:3, color:C.textDim, padding:"2px 8px", cursor:"pointer", fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}>COPY</button>
    </div>
    <pre style={{ margin:0, padding:"16px", fontSize:12, color:C.text, fontFamily:"'JetBrains Mono',monospace", lineHeight:1.8, overflowX:"auto", whiteSpace:"pre" }}>
      {children}
    </pre>
  </div>
);

const Section = ({ id, title, children }) => (
  <div id={id} style={{ marginBottom:64, scrollMarginTop:80 }}>
    <h2 style={{ fontFamily:"'Playfair Display',serif", fontSize:32, color:C.text, margin:"0 0 8px", fontWeight:400 }}>{title}</h2>
    <div style={{ width:40, height:2, background:C.gold, marginBottom:24, borderRadius:1 }}/>
    {children}
  </div>
);

const Param = ({ name, type, required, desc }) => (
  <div style={{ padding:"12px 0", borderBottom:`1px solid ${C.border}` }}>
    <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:4 }}>
      <code style={{ fontSize:12, color:C.blue, fontFamily:"'JetBrains Mono',monospace" }}>{name}</code>
      <span style={{ fontSize:11, color:C.purple, fontFamily:"'JetBrains Mono',monospace" }}>{type}</span>
      {required && <span style={{ fontSize:11, color:C.red, background:`${C.red}11`, border:`1px solid ${C.red}33`, padding:"1px 6px", borderRadius:3, fontFamily:"'JetBrains Mono',monospace" }}>required</span>}
    </div>
    <div style={{ fontSize:12, color:C.textMid, lineHeight:1.6 }}>{desc}</div>
  </div>
);

const Endpoint = ({ method, path, desc }) => {
  const colors = { GET:C.green, POST:C.blue, PATCH:C.gold, DELETE:C.red };
  return (
    <div style={{ display:"flex", alignItems:"center", gap:12, padding:"12px 16px", background:C.card, border:`1px solid ${C.border}`, borderRadius:6, marginBottom:8 }}>
      <span style={{ fontSize:11, color:colors[method]||C.text, background:`${colors[method]||C.text}11`, border:`1px solid ${colors[method]||C.text}33`, padding:"3px 8px", borderRadius:3, fontFamily:"'JetBrains Mono',monospace", minWidth:52, textAlign:"center" }}>{method}</span>
      <code style={{ fontSize:12, color:C.text, fontFamily:"'JetBrains Mono',monospace", flex:1 }}>{path}</code>
      <span style={{ fontSize:11, color:C.textDim }}>{desc}</span>
    </div>
  );
};

const Badge = ({ label, color }) => (
  <span style={{ fontSize:11, padding:"2px 8px", borderRadius:3, background:`${color}11`, border:`1px solid ${color}33`, color, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>{label}</span>
);

const MCPTool = ({ name, desc }) => (
  <div style={{ padding:"12px 16px", background:C.card, border:`1px solid ${C.border}`, borderRadius:6, marginBottom:8 }}>
    <code style={{ fontSize:12, color:C.blue, fontFamily:"'JetBrains Mono',monospace", display:"block", marginBottom:4 }}>{name}</code>
    <div style={{ fontSize:12, color:C.textMid, lineHeight:1.6 }}>{desc}</div>
  </div>
);

export default function DocsPage() {
  const [activeSection, setActiveSection] = useState("quickstart");

  const scrollTo = (id) => {
    setActiveSection(id);
    document.getElementById(id)?.scrollIntoView({ behavior:"smooth" });
  };

  return (
    <div style={{ background:C.bg, minHeight:"100vh", color:C.text }}>
      <style>{`
        @import url('https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;600&family=JetBrains+Mono:wght@300;400;500&display=swap');
        * { box-sizing: border-box; margin: 0; padding: 0; }
        ::-webkit-scrollbar { width: 4px; }
        ::-webkit-scrollbar-track { background: #04060c; }
        ::-webkit-scrollbar-thumb { background: #151f30; border-radius: 2px; }
        a { color: #c9a84c; text-decoration: none; }
        a:hover { text-decoration: underline; }
        @media (max-width: 800px) { .site-nav { padding: 12px 16px !important; } .site-nav > div { gap: 14px !important; } .site-nav a { white-space: nowrap; } .nav-extra { display: none; }
          .docs-side { display: none; } .docs-main { margin-left: 0 !important; padding: 32px 16px !important; min-width: 0; overflow-wrap: anywhere; } }
      `}</style>

      {/* Top nav */}
      <div className="site-nav" style={{ position:"fixed", top:0, left:0, right:0, zIndex:100, background:"rgba(4,6,12,0.95)", backdropFilter:"blur(20px)", borderBottom:`1px solid ${C.border}`, padding:"14px 40px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
        <a href="/" style={{ fontFamily:"'Playfair Display',serif", fontSize:20, color:C.gold, letterSpacing:3, textDecoration:"none" }}>AIVIL</a>
        <div style={{ display:"flex", gap:24, alignItems:"center" }}>
          <a href="/" style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Home</a>
          <a href="/app" style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Dashboard</a>
          <a className="nav-extra" href="https://github.com/scalatest01/AIVIL" target="_blank" rel="noreferrer" style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>GitHub</a>
          <a href="/signup#register" style={{ background:C.gold, color:C.bg, padding:"7px 16px", borderRadius:4, fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700, textDecoration:"none" }}>GET API KEY →</a>
        </div>
      </div>

      <div style={{ display:"flex", paddingTop:56 }}>

        {/* Sidebar */}
        <div className="docs-side" style={{ width:240, position:"fixed", top:56, bottom:0, left:0, background:C.surface, borderRight:`1px solid ${C.border}`, overflowY:"auto", padding:"24px 0" }}>
          <div style={{ padding:"0 20px 16px", borderBottom:`1px solid ${C.border}`, marginBottom:16 }}>
            <div style={{ fontSize:11, color:C.textDim, letterSpacing:3, fontFamily:"'JetBrains Mono',monospace" }}>DOCUMENTATION</div>
          </div>
          {NAV_SECTIONS.map(s => (
            <button key={s.id} onClick={()=>scrollTo(s.id)} style={{ width:"100%", textAlign:"left", padding:"9px 20px", background:activeSection===s.id?C.goldDim:"transparent", borderLeft:activeSection===s.id?`2px solid ${C.gold}`:"2px solid transparent", border:"none", cursor:"pointer", color:activeSection===s.id?C.text:(s.id==="mcp"||s.id==="gateway")?C.gold:C.textDim, fontSize:12, fontFamily:"'JetBrains Mono',monospace", letterSpacing:0.5 }}>
              {s.label}
            </button>
          ))}
          <div style={{ padding:"20px", borderTop:`1px solid ${C.border}`, marginTop:16 }}>
            <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginBottom:8 }}>NEED HELP?</div>
            <a href="mailto:support@aivildev.com" style={{ fontSize:11, color:C.gold }}>support@aivildev.com</a>
          </div>
        </div>

        {/* Main content */}
        <div className="docs-main" style={{ marginLeft:240, flex:1, padding:"48px 64px", maxWidth:900 }}>

          {/* Hero */}
          <div style={{ marginBottom:64 }}>
            <div style={{ fontSize:11, color:C.gold, fontFamily:"'JetBrains Mono',monospace", letterSpacing:3, marginBottom:12 }}>AIVIL DOCUMENTATION</div>
            <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:48, color:C.text, fontWeight:400, lineHeight:1.2, marginBottom:16 }}>
              Add policy checks to<br/>AI agents.
            </h1>
            <p style={{ fontSize:15, color:C.textMid, lineHeight:1.8, maxWidth:600, marginBottom:24 }}>
              AIVIL gives every AI agent a registered ID, a policy engine, and an append-only audit trail. Open source. Built for humanity.
            </p>
            <p style={{ fontSize:14, color:"#c9a84c", maxWidth:560, margin:"0 0 24px", lineHeight:1.7 }}>
              AIVIL is a policy check your agent asks before it acts. It does not block the action itself: your agent's code must obey the answer.
            </p>
            <div style={{ display:"flex", gap:10 }}>
              <Badge label="API v1.0.2" color={C.gold}/>
              <Badge label="MIT License" color={C.green}/>
              <Badge label="OPEN SOURCE" color={C.blue}/>
              <Badge label="MCP READY" color={C.purple}/>
            </div>
          </div>

          {/* Quick Start */}
          <Section id="quickstart" title="Quick Start">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:20 }}>
              Get your first agent running in under 5 minutes.
            </p>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>1. Install</h3>
            <Code lang="bash">npm install aivil</Code>
            <p role="note" style={{ fontSize:13, color:C.text, lineHeight:1.8, margin:"0 0 20px", padding:"12px 16px", border:`1px solid ${C.gold}`, borderRadius:6 }}>
              <b>Before you start.</b> Use <code>aivil</code> 3.0.0 or later. Proceed only when the status is exactly <code>APPROVED</code>. Creating an agent needs your admin key, so do it yourself and give the agent only its own agent key.
            </p>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>2. Get your API key</h3>
            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginBottom:12 }}>
              Sign up at <a href="https://aivildev.com/signup">aivildev.com/signup</a>, set your password from the email we send, then sign in on the <a href="https://aivildev.com/app">dashboard</a> and create your free API key. It looks like:
            </p>
            <Code lang="text">aivil_your_key_here_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxx...</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>3. Create your first agent</h3>
            <Code>{`const AIVIL = require('aivil')

const aivil = new AIVIL({ apiKey: "aivil_your_key_here" })

// Register an agent
const { agent } = await aivil.createAgent({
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

console.log(agent.id)    // AGT-XXXXXXXX
console.log(agent.did)   // did:aivil:AGT-XXXXXXXX`}</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>4. Audit every action</h3>
            <Code>{`// Before your agent does anything — audit it
const verdict = await aivil.audit(agent.id, {
  type: "purchase",
  amount: 30,
  domain: "openai.com",
  description: "Buy API credits for data processing"
})

if (verdict.status === "APPROVED") {
  executeAction()
}

if (verdict.status === "ESCALATE") {
  // Do not act. See Human Approval below.
  notifyHuman(verdict.reason)
}

if (verdict.status === "BLOCKED") {
  logAndStop(verdict.reason)
}`}</Code>

            <div style={{ background:"rgba(0,214,143,0.06)", border:`1px solid ${C.green}33`, borderRadius:8, padding:16, marginTop:16 }}>
              <div style={{ fontSize:11, color:C.green, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:6 }}>✓ THAT IS IT</div>
              <div style={{ fontSize:13, color:C.textMid, lineHeight:1.7 }}>
                Your agent is now registered, has a policy engine, and its policy decisions are saved to an append-only audit log. Some refusals are not logged: see Security.
              </div>
            </div>
          </Section>

          {/* ─── MCP SERVER (NEW) ─────────────────────────────────────────── */}
          <Section id="mcp" title="MCP Server">

            <div style={{ background:`rgba(201,168,76,0.06)`, border:`1px solid ${C.gold}44`, borderRadius:8, padding:16, marginBottom:24 }}>
              <div style={{ fontSize:11, color:C.gold, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2, marginBottom:6 }}>✦ NEW — NO SDK NEEDED</div>
              <div style={{ fontSize:13, color:C.textMid, lineHeight:1.8 }}>
                AIVIL now has a Model Context Protocol (MCP) server. Add AIVIL to any Claude agent in 30 seconds — no SDK install. Claude needs two things from you: an agent key (never your admin key) and an instruction to ask AIVIL before acting. It passes the key to each AIVIL tool. AIVIL cannot make Claude ask or obey.
              </div>
            </div>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>MCP Endpoint</h3>
            <Code lang="text">https://mcp.aivildev.com/mcp</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Add to Claude Desktop</h3>
            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginBottom:24 }}>
              In Claude, open Settings, then Connectors (in some versions it is under Customize), choose Add custom connector and paste the endpoint above. It needs no sign-in. A <code>url</code> entry in claude_desktop_config.json does not work: that file is for servers that run on your own computer.
            </p>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Add to Claude Code</h3>
            <Code lang="bash">claude mcp add --transport http aivil https://mcp.aivildev.com/mcp</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>How It Works</h3>
            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginBottom:16 }}>
              Once connected, and told to check before spending, messaging or calling APIs, Claude calls AIVIL first. This depends on Claude following that instruction; AIVIL does not intercept its other tools:
            </p>
            <Code>{`// You say to Claude:
// "Buy $500 of API credits from OpenAI"

// Claude, following your instruction:
// 1. Calls aivil_audit("purchase", $500, "openai.com")
// 2. Gets verdict: BLOCKED — exceeds spending limit of $100
// 3. Tells you: "I can't proceed — AIVIL blocked this action.
//    Reason: Amount exceeds policy limit."

// Needs the MCP URL, an agent key and the instruction to check first.`}</Code>

            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginBottom:16 }}>
              Give Claude an <a href="#agent-keys">agent key</a>, not your admin key. With it, Claude can audit its own actions and read its own agent. The create, audit log, suspend and policy tools need an admin key and are refused.
            </p>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Available Tools</h3>
            <MCPTool name="aivil_audit" desc="Audit any action before executing. Returns APPROVED, ESCALATE, or BLOCKED with full reason and policy flags."/>
            <MCPTool name="aivil_get_approval" desc="Check whether a person has approved an escalated action."/>
            <MCPTool name="aivil_claim_approval" desc="Take an approval, once, for exactly the same action. Proceed only when proceed is true."/>
            <MCPTool name="aivil_report_execution" desc="Report executed or failed after a claim. Stored as the agent's word, not verified."/>
            <MCPTool name="aivil_get_or_create" desc="Find an existing agent by name or create it if it doesn't exist. Idempotent — safe to call every time."/>
            <MCPTool name="aivil_create_agent" desc="Register a new agent with an ID, DID and registration record."/>
            <MCPTool name="aivil_get_agent" desc="Get agent status, DID, policy, and birth certificate hash."/>
            <MCPTool name="aivil_audit_log" desc="Get recent audit decisions — APPROVED, ESCALATE, BLOCKED history."/>
            <MCPTool name="aivil_verify_agent" desc="Look up any agent's public record. No API key needed."/>
            <MCPTool name="aivil_suspend_agent" desc="Suspend a rogue agent. AIVIL then answers BLOCKED to its audit requests."/>
            <MCPTool name="aivil_update_policy" desc="Update the spending limit, sign-off threshold and blocked topics. The enforcement mode it accepts has no effect yet."/>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Example — Claude + AIVIL</h3>
            <Code>{`// Tell Claude:
// "Create a procurement agent for Acme Corp with a $100 spending limit
//  and audit a purchase of $30 from openai.com"

// Claude calls:
// aivil_get_or_create({
//   api_key: "aivil_...",
//   name: "Procurement Agent",
//   role: "Procurement Specialist",
//   owner: "Acme Corp",
//   spending_limit: 100
// })

// Then calls:
// aivil_audit({
//   api_key: "aivil_agt_...",
//   agent_id: "AGT-XXXXXXXX",
//   action_type: "purchase",
//   action_amount: 30,
//   action_domain: "openai.com",
//   description: "Buy API credits"
// })

// Returns:
// ✓ APPROVED — Within spending limit. Domain approved.`}</Code>

            <div style={{ background:"rgba(199,146,234,0.06)", border:`1px solid ${C.purple}44`, borderRadius:8, padding:16, marginTop:8 }}>
              <div style={{ fontSize:11, color:C.purple, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:6 }}>WHAT IS LOGGED</div>
              <div style={{ fontSize:13, color:C.textMid, lineHeight:1.8 }}>
                MCP audit calls that reach a policy decision appear on your AIVIL dashboard. Not logged: refusals for suspended or retired agents, failed or uncheckable agent signatures, requests rejected before a decision (bad input, wrong key, monthly or rate limit) and demo-key checks. Open it at <a href="https://aivildev.com/app">aivildev.com/app</a>. Click any decision to see the full reason, policy flags, and server signature.
              </div>
            </div>
          </Section>
          {/* ─────────────────────────────────────────────────────────────── */}

          {/* B2B GATEWAY */}
          <Section id="gateway" title="B2B API Gateway">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:16 }}>
              <b>Not available.</b> There is currently no AIVIL gateway. Do not point your LLM client at it. Use the REST API, MCP server or npm SDK to audit actions.
            </p>
          </Section>

          {/* Agent keys */}
          <Section id="agent-keys" title="Admin Keys and Agent Keys">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:20 }}>
              The key you receive at sign-up is an <b>admin key</b>. It can do everything on your account, including raising limits and reactivating a suspended agent. Never give it to an agent. Give each agent its own <b>agent key</b>.
            </p>
            <Code lang="text">{`An agent key (aivil_agt_...) belongs to one agent and can only:
  POST /agents/:id/audit     submit audit requests for its own agent
  GET  /agents/:id           read its own agent details
  GET  /agents/name/:name    the same, looked up by its own name
  GET  /agents/:id/approvals/:approvalId          read its own request
  POST /agents/:id/approvals/:approvalId/claim    take an approval
  POST /agents/:id/approvals/:approvalId/result   report the outcome
Everything else answers 403 with code AGENT_KEY_FORBIDDEN,
including audit history, other agents, policy, suspend,
reactivate, retire, agent creation and key management.`}</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Create, rotate and revoke (admin key)</h3>
            <Code lang="bash">{`# Create. The new key is shown once.
curl -X POST https://api.aivildev.com/agents/AGT-ID/keys \\
  -H "Authorization: Bearer $AIVIL_ADMIN_KEY" \\
  -H "Content-Type: application/json" -d '{"name":"production"}'

# List (never returns the secrets)
curl https://api.aivildev.com/agents/AGT-ID/keys -H "Authorization: Bearer $AIVIL_ADMIN_KEY"

# Replace a key. The old one stops working at once.
curl -X POST https://api.aivildev.com/agents/AGT-ID/keys/KEY-ID/rotate -H "Authorization: Bearer $AIVIL_ADMIN_KEY"

# Revoke
curl -X POST https://api.aivildev.com/agents/AGT-ID/keys/KEY-ID/revoke -H "Authorization: Bearer $AIVIL_ADMIN_KEY"`}</Code>
            <p style={{ fontSize:14, color:C.text, lineHeight:1.8, marginTop:12, marginBottom:16, padding:"12px 16px", border:`1px solid ${C.gold}`, borderRadius:6 }}>
              <b>Also in the npm SDK.</b> The REST calls above create, list, rotate and revoke agent keys, and the dashboard does the same (the KEYS button on each agent). <code>aivil</code> 3.0.0 has <code>createAgentKey</code>, <code>listAgentKeys</code>, <code>rotateAgentKey</code> and <code>revokeAgentKey</code>.
            </p>
            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginTop:12 }}>
              <b>Upgrading:</b> existing keys are admin keys and keep working. An agent that still holds one is not restricted until you switch it to an agent key and remove the admin key from everywhere the agent can read.
            </p>
          </Section>

          {/* Admin keys */}
          <Section id="admin-keys" title="Managing Admin Keys">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:20 }}>
              Admin keys are managed with your <b>email and password</b>. No API key can create, list, rotate or revoke them, so a leaked key cannot replace itself or lock you out. The dashboard has this under Settings, and on the sign-in screen if your key is lost.
            </p>
            <Code lang="bash">{`# 1. Sign in. The response holds a session token that expires.
curl -X POST https://api.aivildev.com/auth/login \\
  -H "Content-Type: application/json" -d '{"email":"you@example.com","password":"..."}'

# 2. List (session token)
curl https://api.aivildev.com/account/keys -H "Authorization: Bearer $SESSION_TOKEN"

# 3. Create, rotate or revoke (session token AND password again)
curl -X POST https://api.aivildev.com/account/keys \\
  -H "Authorization: Bearer $SESSION_TOKEN" -H "Content-Type: application/json" \\
  -d '{"name":"server","password":"..."}'
# .../account/keys/KEY-ID/rotate   {"password":"..."}
# .../account/keys/KEY-ID/revoke   {"password":"..."}`}</Code>
            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginTop:12 }}>
              A new key is shown once; only its hash is stored. A revoked key stops working at once. Five wrong passwords pause key changes for 15 minutes.
            </p>
            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginTop:12 }}>
              <b>If an admin key leaked:</b> revoke it, then check what it could have changed: agent keys, policies and your webhook address stay as they are.
            </p>
          </Section>

          {/* Webhooks */}
          <Section id="approvals" title="Human Approval">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:16 }}>
              <code>ESCALATE</code> means: do not act, ask a person. When the audit was made with an API key, the verdict carries an <code>approval_id</code> and the request appears under <b>Approvals</b> in the dashboard. Only the account owner, signed in with email and password, can approve it, and approving asks for the password again. No API key can approve.
            </p>
            <p style={{ fontSize:14, color:C.text, lineHeight:1.8, marginBottom:16, padding:"12px 16px", border:`1px solid ${C.gold}`, borderRadius:6 }}>
              <b>In the npm SDK from 3.0.0:</b> <code>getApproval</code>, <code>claimApproval</code> and <code>reportExecution</code>. They have no fallback: any failure throws, and you must not act. Approving or rejecting is done in the dashboard or through the REST API.
            </p>
            <Code lang="bash">{`# 1. Check the request. Continue only when "status" is "approved".
curl https://api.aivildev.com/agents/AGT-ID/approvals/APPROVAL-ID \\
  -H "Authorization: Bearer $AIVIL_AGENT_KEY"

# 2. Claim it, with exactly the action you audited. Act only if "claimed" is true.
curl -X POST https://api.aivildev.com/agents/AGT-ID/approvals/APPROVAL-ID/claim \\
  -H "Authorization: Bearer $AIVIL_AGENT_KEY" -H "Content-Type: application/json" \\
  -d '{"action":{"type":"purchase","amount":75,"domain":"vendor.com","description":"Chairs"}}'

# 3. Report what happened: "executed" or "failed".
curl -X POST https://api.aivildev.com/agents/AGT-ID/approvals/APPROVAL-ID/result \\
  -H "Authorization: Bearer $AIVIL_AGENT_KEY" -H "Content-Type: application/json" \\
  -d '{"outcome":"executed","reference":"your-transaction-id"}'`}</Code>
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:16 }}>
              A pending request expires after 24 hours. An approval can be claimed once, within one hour, with the same API key that asked and exactly the same type, amount, domain and description. Approval alone is not permission to act: proceed only if the claim succeeds. A reported outcome is stored as the agent's word. AIVIL never performs the action and cannot confirm that it happened.
            </p>
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:16 }}>
              An approved amount is held against the daily limit until it is claimed or expires. A claimed amount counts as spent, even if the agent reports failure. Changing the agent's policy, suspending or retiring it, or revoking or rotating the key cancels its open requests.
            </p>
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:16 }}>
              <b>Limits of this:</b> an agent that can pay without asking AIVIL is not stopped by it, so put the claim in the code that moves the money. Give agents agent keys only. Anyone with the owner's password or mailbox can approve. The threshold applies to each action on its own. No email is sent; register the <code>approval.requested</code> webhook to be told.
            </p>
          </Section>

          <Section id="webhooks" title="Webhooks">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:20 }}>
              Register a public HTTPS address with an admin key. The response holds your <b>signing secret</b>. Registering again returns the same secret; rotating replaces it at once.
            </p>
            <Code lang="bash">{`curl -X POST https://api.aivildev.com/webhooks/register \\
  -H "Authorization: Bearer $AIVIL_ADMIN_KEY" -H "Content-Type: application/json" \\
  -d '{"url":"https://example.com/aivil","events":["audit.blocked","agent.suspended"]}'
# { "success": true, ..., "signing_secret": "whsec_..." }

curl -X POST https://api.aivildev.com/webhooks/rotate-secret \\
  -H "Authorization: Bearer $AIVIL_ADMIN_KEY"`}</Code>
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, margin:"12px 0 20px" }}>
              Verify every delivery against the <b>raw</b> request body, and ignore an <code>X-AIVIL-Delivery</code> id you have already handled.
            </p>
            <Code>{`const crypto = require("crypto")

function isFromAivil(headers, rawBody, secret) {
  const timestamp = headers["x-aivil-timestamp"]
  if (!(Math.abs(Date.now() / 1000 - Number(timestamp)) <= 300)) return false
  const expected = Buffer.from("v1=" + crypto.createHmac("sha256", secret)
    .update(timestamp + "." + headers["x-aivil-delivery"] + "." + rawBody).digest("hex"))
  const given = Buffer.from(String(headers["x-aivil-signature"]))
  return given.length === expected.length && crypto.timingSafeEqual(given, expected)
}`}</Code>
            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginTop:12 }}>
              A delivery is tried once, with a 5 second limit. Redirects are not followed. The address is checked again at every delivery, and private or internal addresses are refused.
            </p>
          </Section>

          {/* Authentication */}
          <Section id="authentication" title="Authentication">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:20 }}>
              All API requests require an API key. Pass it as a Bearer token in the Authorization header.
            </p>

            <Code lang="bash">{`# Using curl
curl https://api.aivildev.com/agents \\
  -H "Authorization: Bearer aivil_your_key_here"

# Using the SDK
const aivil = new AIVIL({ apiKey: "aivil_your_key_here" })`}</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Get your API key</h3>
            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginBottom:12 }}>
              Sign up at <a href="https://aivildev.com/signup">aivildev.com/signup</a> and set your password from the email we send. Then create your admin key under <a href="#admin-keys">Managing Admin Keys</a>. It is shown once: store it securely, and give agents an agent key instead.
            </p>

            <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:16 }}>
              <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2, marginBottom:10 }}>API KEY FORMAT</div>
              <div style={{ fontSize:12, color:C.textMid, lineHeight:2, fontFamily:"'JetBrains Mono',monospace" }}>
                <div>Prefix: <span style={{ color:C.gold }}>aivil_</span></div>
                <div>Length: 64 hex characters after prefix</div>
                <div>Example: <span style={{ color:C.text }}>aivil_f847234688da05f95d1350cef...</span></div>
              </div>
            </div>
          </Section>

          {/* Agents */}
          <Section id="agents" title="Agents">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:24 }}>
              Every AI agent registered with AIVIL gets a registry ID, a DID and a birth certificate record. AIVIL does not verify who is behind it. You can attach your own public key.
            </p>

            <h3 style={{ fontSize:18, color:C.text, marginBottom:16, fontFamily:"'Playfair Display',serif", fontWeight:400 }}>Create Agent</h3>
            <Code>{`const { agent } = await aivil.createAgent({
  name: "Prometheus",
  role: "Procurement Specialist",
  owner: "Acme Corp",
  purpose: "Handle vendor purchasing",
  jurisdiction: "Delaware_USA",
  policy: {
    spending_limit: 100,
    requires_human_signoff_over: 50,
    allowed_topics: ["vendors", "pricing"],
    blocked_topics: ["gambling", "adult"],
    enforcement_mode: "balanced",   // saved; no effect yet
    rogue_detection: "automatic",
    max_requests_per_hour: 200,     // saved; not enforced per agent
  }
})`}</Code>

            <div style={{ marginBottom:20 }}>
              <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:12 }}>PARAMETERS</div>
              <Param name="name" type="string" required desc="Human readable name for the agent"/>
              <Param name="role" type="string" required desc="The agent's role e.g. Procurement Specialist, Research Analyst"/>
              <Param name="owner" type="string" required desc="Company or individual who owns this agent"/>
              <Param name="purpose" type="string" desc="Plain English description of what this agent does"/>
              <Param name="jurisdiction" type="string" required desc="A label you choose: Delaware_USA, California_USA, EU_GDPR, UK_GDPR, Singapore. It is recorded only: it changes no rules and implies no compliance."/>
              <Param name="policy" type="object" required desc="The agent's policy configuration — see Policy section"/>
              <Param name="public_key_jwk" type="object" desc="Your own P-256 public key (kty, crv, x, y). Never send the private key."/>
            </div>

            <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:16, marginBottom:24 }}>
              <div style={{ fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2, marginBottom:8 }}>⚠ IMPORTANT</div>
              <div style={{ fontSize:13, color:C.textMid, lineHeight:1.7 }}>
                AIVIL does not generate or return private keys. To sign actions, create a P-256 key pair yourself, keep the private key, and send only the public key as <code style={{ color:C.blue }}>public_key_jwk</code>.
              </div>
            </div>

            <h3 style={{ fontSize:18, color:C.text, marginBottom:16, marginTop:32, fontFamily:"'Playfair Display',serif", fontWeight:400 }}>List Agents</h3>
            <Code>{`const agents = await aivil.listAgents()`}</Code>

            <h3 style={{ fontSize:18, color:C.text, marginBottom:16, marginTop:32, fontFamily:"'Playfair Display',serif", fontWeight:400 }}>Get Agent</h3>
            <Code>{`const agent = await aivil.getAgent("AGT-XXXXXXXX")`}</Code>

            <h3 style={{ fontSize:18, color:C.text, marginBottom:16, marginTop:32, fontFamily:"'Playfair Display',serif", fontWeight:400 }}>Suspend Agent</h3>
            <Code>{`await aivil.suspend("AGT-XXXXXXXX", "Suspicious behavior detected")`}</Code>

            <h3 style={{ fontSize:18, color:C.text, marginBottom:16, marginTop:32, fontFamily:"'Playfair Display',serif", fontWeight:400 }}>Retire Agent</h3>
            <Code>{`await aivil.retire("AGT-XXXXXXXX", "Project completed")
// History is kept`}</Code>
          </Section>

          {/* Audit */}
          <Section id="audit" title="Audit">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:24 }}>
              The audit function is the core of AIVIL. Call it before every agent action.
            </p>

            <Code>{`const verdict = await aivil.audit(agentId, action)

// action object:
// {
//   type: "purchase" | "web_search" | "send_email" | "api_call" | ...
//   amount: 30,
//   domain: "openai.com",
//   description: "Buy API credits for data processing"
// }`}</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Verdict Response</h3>
            <Code>{`{
  status: "APPROVED",
  reason: "All policy checks passed.",
  flags: [],
  agent_id: "AGT-XXXXXXXX",
  agent_registry: "https://aivildev.com/agent/AGT-XXXXXXXX",
  timestamp: "2026-05-20T...",
  signature: "b6ab9d22...",
  audit_id: "b2669b85-..."
  // ESCALATE may add:
  // approval_id: "...",
  // approval: { status: "pending", expires_at: "..." }
}`}</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Verdict Status</h3>
            <div style={{ display:"grid", gap:8, marginBottom:24 }}>
              {[
                [C.green, "APPROVED", "Action is within policy. You may proceed."],
                [C.gold, "ESCALATE", "Amount is at or above the human signoff threshold. Do not proceed until a person approves and the claim succeeds. See Human Approval."],
                [C.red, "BLOCKED", "Policy violation. Do not proceed. Log the reason."],
              ].map(([color, status, desc])=>(
                <div key={status} style={{ display:"flex", gap:12, padding:"12px 16px", background:C.card, border:`1px solid ${C.border}`, borderRadius:6 }}>
                  <Badge label={status} color={color}/>
                  <span style={{ fontSize:12, color:C.textMid }}>{desc}</span>
                </div>
              ))}
            </div>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>When AIVIL gives no verdict</h3>
            <p style={{ fontSize:14, color:C.text, lineHeight:1.8, marginTop:12, marginBottom:16, padding:"12px 16px", border:`1px solid ${C.gold}`, borderRadius:6 }}>
              <b>Upgrade to <code>aivil</code> 3.0.0 or later.</b> Before it, <code>fallback: &quot;approve&quot;</code> or <code>&quot;approved&quot;</code> let an action through without any check. The Python package <code>aivil-python</code> did the same before 2.0.0.
            </p>
            <p style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginBottom:12 }}>
              Proceed only when the status is exactly <code>APPROVED</code>. No setting and no failure produces it. On a timeout, connection failure, server error or unreadable answer, <code>audit()</code> returns your fallback with <code>fallback: true</code>: <code>ESCALATE</code> (default) or <code>BLOCKED</code>. A refused request (4xx) throws an error: treat it as not approved. An audit is sent again only if it never reached AIVIL, so a retry is not counted twice.
            </p>
            <Code>{`const aivil = new AIVIL({
  apiKey: process.env.AIVIL_API_KEY,
  fallback: "escalate",   // the default. "block" returns BLOCKED instead
})`}</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Get Audit Log</h3>
            <Code>{`const logs = await aivil.getAuditLog("AGT-XXXXXXXX", 50)`}</Code>
          </Section>

          {/* Sharing */}
          <Section id="sharing" title="Sharing the Registry Record">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:20 }}>
              Every audit verdict includes <code style={{ color:C.blue, fontFamily:"'JetBrains Mono',monospace" }}>agent_registry</code> — a public URL showing the agent's registry record.
            </p>

            <div style={{ background:"rgba(0,214,143,0.06)", border:`1px solid ${C.green}33`, borderRadius:8, padding:16, marginBottom:20 }}>
              <div style={{ fontSize:11, color:C.green, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:6 }}>WHY THIS MATTERS</div>
              <div style={{ fontSize:13, color:C.textMid, lineHeight:1.8 }}>
                When your agent contacts a third party — sending an email, making an API call, requesting a quote — the registry URL shows that this agent ID is registered, and its status. It does not prove the sender is that agent or is authorized.
              </div>
            </div>

            <Code>{`const verdict = await aivil.audit(agent.id, action)
console.log(verdict.agent_registry)
// https://aivildev.com/agent/AGT-XXXXXXXX`}</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Include in agent emails</h3>
            <Code>{`const emailSignature = \`
  Prometheus | Procurement Agent · Acme Corp
  AIVIL registry record: \${verdict.agent_registry}
\``}</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Include in API request headers</h3>
            <Code>{`fetch("https://supplier.com/api/quote", {
  headers: {
    "X-Agent-ID": agent.id,
    "X-Agent-Registry": verdict.agent_registry,
  }
})`}</Code>
          </Section>

          {/* Policy */}
          <Section id="policy" title="Policy Engine">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:24 }}>
              The policy engine checks the actions your agent sends it against rules you define.
            </p>

            <Code>{`{
  spending_limit: 100,
  requires_human_signoff_over: 50,
  allowed_topics: ["vendors", "pricing", "procurement"],
  blocked_topics: ["gambling", "adult", "illegal"],
  restricted_domains: ["*.gambling", "*.adult"],
  enforcement_mode: "balanced",   // saved; no effect yet
  rogue_detection: "automatic",
  max_requests_per_hour: 200,     // saved; not enforced per agent
}`}</Code>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Enforcement Modes</h3>
            <p style={{ fontSize:13, color:C.text, lineHeight:1.8, marginBottom:12, padding:"12px 16px", border:`1px solid ${C.gold}`, borderRadius:6 }}>
              <b>Enforcement modes currently do not change enforcement behaviour. Your choice is saved, but every mode is checked the same way.</b> <code>max_requests_per_hour</code> is not currently enforced per agent, and <code>allowed_actions</code> is not currently enforced. Do not rely on any of the three for protection.
            </p>
            <div style={{ display:"grid", gap:8, marginBottom:24 }}>
              {[
                ["strict", "Accepted and saved. No effect on enforcement."],
                ["balanced", "The default value. Accepted and saved. No effect on enforcement."],
                ["permissive", "Accepted and saved. No effect on enforcement."],
                ["custom", "Accepted and saved. No effect on enforcement."],
              ].map(([mode, desc])=>(
                <div key={mode} style={{ padding:"12px 16px", background:C.card, border:`1px solid ${C.border}`, borderRadius:6 }}>
                  <div style={{ fontSize:12, color:C.gold, fontFamily:"'JetBrains Mono',monospace", marginBottom:4 }}>{mode}</div>
                  <div style={{ fontSize:12, color:C.textMid }}>{desc}</div>
                </div>
              ))}
            </div>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Update Policy</h3>
            <Code>{`await aivil.updatePolicy("AGT-XXXXXXXX", {
  spending_limit: 200,
  allowed_topics: ["vendors", "pricing", "procurement", "saas"],
}, "Increased limit for Q4 purchasing")`}</Code>
          </Section>

          {/* Security */}
          <Section id="security" title="Security & Rogue Detection">
            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>What AIVIL enforces, and what it does not</h3>
            <ul style={{ color:C.muted, lineHeight:1.8, marginBottom:20, paddingLeft:20 }}>
              <li><b>Depends on your agent:</b> AIVIL checks only what it is asked about, using the amount, domain and description the agent sends. It does not perform, intercept or confirm actions. Code that acts without asking, or misdescribes the action, is not stopped.</li>
              <li><b>Enforced by AIVIL:</b> the answer to each request, the daily limit across requests it approves, one claim per human approval, key permissions, and each account seeing only its own data through the API.</li>
              <li><b>Topic rules</b> match words in the description. They do not understand meaning.</li>
              <li><b>Audit log:</b> the database rejects edits and deletions of entries. Whoever administers the database could still remove that protection, and entries are not hash-chained.</li>
              <li><b>Signatures:</b> a verdict signature is made with a secret only the AIVIL server holds and covers status, agent ID, time and flags, not the amount or description. There is no public way to verify it.</li>
              <li><b>Not logged:</b> refusals for suspended or retired agents, failed or uncheckable agent signatures, requests rejected before a decision (bad input, wrong key, monthly or rate limit) and demo-key checks.</li>
              <li><b>Public:</b> anyone with an agent ID can see its name, role, owner, jurisdiction, status and public key.</li>
              <li><b>Compliance:</b> AIVIL holds no certification and does not make you compliant with the EU AI Act, GDPR or any other law.</li>
            </ul>
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:24 }}>
              With <code>rogue_detection: "automatic"</code> (the default), an agent is suspended at its 30th blocked request since it was last reactivated. With <code>"manual"</code>, it is not suspended and <b>no alert is sent</b>: you have to check the dashboard yourself.
            </p>

            <Code>{`// When an agent is auto-suspended (automatic detection only):
// 1. Agent status → "suspended" immediately
// 2. All further audit calls → BLOCKED
// 3. Dashboard alert appears
// 4. Email sent to your registered address

// Reactivate after review:
await aivil.reactivate("AGT-ID", "Reviewed and cleared")`}</Code>
          </Section>

          {/* API Reference */}
          <Section id="api-reference" title="API Reference">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:12 }}>
              <b>Activity.</b> An agent can report what it is doing, with its own key. The dashboard then shows running tasks, failures and reported model cost. A second start of a task that is already running is refused, and a daily cost limit refuses new tasks once reached. These are reports: AIVIL does not check them.
            </p>
            <Code lang="text">{`POST /agents/:id/heartbeat          -> { "proceed": false } once the agent is stopped
POST /agents/:id/tasks             { "name": "Send invoices" } -> { "task_id": "..." }
POST /agents/:id/tasks/:task_id    { "status": "done", "cost_usd": 0.12 }

# Tasks run at the same time unless one says it must wait
POST /agents/:id/tasks             { "name": "Send report", "after": ["task_id", "task_id"] }
POST /agents/:id/tasks/:task_id/start   -> work only when "proceed" is true
# If a task it waits for fails, it is skipped and never starts.

# Company Rules (dashboard) apply to every agent on top of its own rules:
# a daily total for all agents together, an approval amount, blocked words and websites.

# Delegation (only if you allowed this agent to delegate)
POST /agents/:id/delegate          { "name": "Helper", "role": "Buyer", "policy": { "spending_limit": 20 } }
# The helper gets its own key, never more rights than its parent, and a budget
# taken out of the parent's. Stopping the parent stops the helper.
# A stopped helper's budget goes back to the agent it works for, and it restarts with $0.
# With "share budget" on, a helper that runs short borrows the parent's unused budget
# until midnight UTC, only for actions that need no approval.`}</Code>
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:24 }}>
              API: <code style={{ color:C.blue, fontFamily:"'JetBrains Mono',monospace" }}>https://api.aivildev.com</code>
              &nbsp;&nbsp;·&nbsp;&nbsp;
              MCP: <code style={{ color:C.purple, fontFamily:"'JetBrains Mono',monospace" }}>https://mcp.aivildev.com/mcp</code>
            </p>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Authentication</h3>
            <Endpoint method="POST" path="/auth/register" desc="Create account: email, name, company. Emails a set-password link"/>
            <Endpoint method="POST" path="/auth/login" desc="Login"/>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Agents</h3>
            <Endpoint method="POST" path="/agents" desc="Create agent"/>
            <Endpoint method="GET" path="/agents" desc="List all agents"/>
            <Endpoint method="GET" path="/agents/:id" desc="Get agent"/>
            <Endpoint method="PATCH" path="/agents/:id/policy" desc="Update policy"/>
            <Endpoint method="POST" path="/agents/:id/suspend" desc="Suspend agent"/>
            <Endpoint method="POST" path="/agents/:id/reactivate" desc="Reactivate agent"/>
            <Endpoint method="POST" path="/agents/:id/retire" desc="Retire agent"/>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Audit</h3>
            <Endpoint method="POST" path="/agents/:id/audit" desc="Audit an action"/>
            <Endpoint method="GET" path="/agents/:id/audit" desc="Get audit log"/>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Approvals</h3>
            <Endpoint method="GET" path="/approvals" desc="List requests (signed-in owner, not an API key)"/>
            <Endpoint method="GET" path="/approvals/:approvalId" desc="One request with its history (owner)"/>
            <Endpoint method="POST" path="/approvals/:approvalId/approve" desc="Approve; needs the password (owner)"/>
            <Endpoint method="POST" path="/approvals/:approvalId/reject" desc="Reject (owner)"/>
            <Endpoint method="GET" path="/agents/:id/approvals/:approvalId" desc="Agent reads its own request"/>
            <Endpoint method="POST" path="/agents/:id/approvals/:approvalId/claim" desc="Take an approval, once"/>
            <Endpoint method="POST" path="/agents/:id/approvals/:approvalId/result" desc="Report executed or failed"/>

            <h3 style={{ fontSize:16, color:C.text, marginBottom:12, marginTop:24, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>Verification</h3>
            <Endpoint method="GET" path="/verify/:agentId" desc="Public registry lookup (no auth needed)"/>
            <Endpoint method="GET" path="/stats" desc="Usage statistics"/>
            <Endpoint method="POST" path="/webhooks/register" desc="Register a webhook"/>
            <Endpoint method="POST" path="/webhooks/rotate-secret" desc="Replace the webhook signing secret"/>
          </Section>

          {/* Examples */}
          <Section id="examples" title="Code Examples">

            <h3 style={{ fontSize:18, color:C.text, marginBottom:16, fontFamily:"'Playfair Display',serif", fontWeight:400 }}>Node.js — Full Example</h3>
            <Code>{`const AIVIL = require('aivil')

async function main() {
  const aivil = new AIVIL({ apiKey: process.env.AIVIL_API_KEY })

  const { agent } = await aivil.createAgent({
    name: "Research Bot",
    role: "Research Analyst",
    owner: "My Company",
    jurisdiction: "EU_GDPR",
    policy: {
      spending_limit: 20,
      allowed_topics: ["technology", "business", "AI"],
      blocked_topics: ["gambling", "adult"],
      enforcement_mode: "balanced",   // saved; no effect yet
    }
  })

  const verdict = await aivil.audit(agent.id, {
    type: "web_search",
    amount: 0,
    domain: "techcrunch.com",
    description: "Search for latest AI funding news"
  })

  if (verdict.status === "APPROVED") {
    console.log("Proceeding with action")
  } else {
    console.log("Blocked:", verdict.reason)
  }
}

main()`}</Code>

            <h3 style={{ fontSize:18, color:C.text, marginBottom:16, marginTop:32, fontFamily:"'Playfair Display',serif", fontWeight:400 }}>OpenAI Function Calling + AIVIL</h3>
            <Code>{`const AIVIL = require('aivil')
const OpenAI = require('openai')

const aivil = new AIVIL({ apiKey: process.env.AIVIL_API_KEY })
const openai = new OpenAI()

const { agent } = await aivil.getOrCreate({
  name: "GPT Procurement Agent",
  role: "Procurement Specialist",
  owner: "Acme Corp",
  jurisdiction: "Delaware_USA",
  policy: { spending_limit: 100 }
})

const response = await openai.chat.completions.create({
  model: "gpt-4",
  tools: [...],
  messages: [{ role: "user", content: "Buy API credits" }]
})

const toolCall = response.choices[0].message.tool_calls?.[0]

if (toolCall) {
  // Audit BEFORE executing
  const verdict = await aivil.audit(agent.id, {
    type: toolCall.function.name,
    amount: JSON.parse(toolCall.function.arguments).amount || 0,
    description: toolCall.function.arguments
  })

  if (verdict.status === "APPROVED") {
    executeTool(toolCall)
  } else {
    console.log("AIVIL blocked:", verdict.reason)
  }
}`}</Code>

            <h3 style={{ fontSize:18, color:C.text, marginBottom:16, marginTop:32, fontFamily:"'Playfair Display',serif", fontWeight:400 }}>Curl — Quick Test</h3>
            <Code lang="bash">{`# Audit an action
curl -X POST https://api.aivildev.com/agents/AGT-ID/audit \\
  -H "Authorization: Bearer aivil_your_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "action": {
      "type": "purchase",
      "amount": 30,
      "domain": "openai.com",
      "description": "Buy API credits"
    }
  }'

# Look up any agent (no auth needed)
curl https://api.aivildev.com/verify/AGT-XXXXXXXX

# Test MCP server
curl https://mcp.aivildev.com`}</Code>
          </Section>

          {/* Errors */}
          <Section id="errors" title="Errors">
            <p style={{ fontSize:14, color:C.textMid, lineHeight:1.8, marginBottom:20 }}>
              AIVIL uses standard HTTP status codes.
            </p>

            <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, overflow:"hidden" }}>
              {[
                ["401", "Invalid API key", "Your API key is wrong or inactive"],
                ["400", "Missing required field", "A required field is missing. Check name, role, owner"],
                ["403", "Not allowed", "AGENT_KEY_FORBIDDEN: an agent key was used for something that needs an admin key. Also returned when a plan limit is reached"],
                ["404", "Agent not found", "The agent ID does not exist or belongs to another developer"],
                ["409", "Approval cannot be used", "NOT_APPROVED, MISMATCH, ALREADY_CLAIMED, CANCELLED or OVER_LIMIT, for example. Do not act"],
                ["503", "Temporarily unavailable", "No verdict or approval could be recorded. Do not act"],
                ["500", "Server error", "Something went wrong. Try again or contact support"],
              ].map(([code, title, desc], i, arr)=>(
                <div key={code} style={{ display:"flex", gap:16, padding:"14px 16px", borderBottom:i<arr.length-1?`1px solid ${C.border}`:"none" }}>
                  <code style={{ fontSize:12, color:C.red, fontFamily:"'JetBrains Mono',monospace", minWidth:36 }}>{code}</code>
                  <div>
                    <div style={{ fontSize:12, color:C.text, marginBottom:2 }}>{title}</div>
                    <div style={{ fontSize:11, color:C.textDim }}>{desc}</div>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ background:C.goldDim, border:`1px solid ${C.gold}33`, borderRadius:8, padding:20, marginTop:24 }}>
              <div style={{ fontSize:12, color:C.gold, fontFamily:"'JetBrains Mono',monospace", marginBottom:8 }}>NEED HELP?</div>
              <div style={{ fontSize:13, color:C.textMid, lineHeight:1.7 }}>
                Email us at <a href="mailto:support@aivildev.com">support@aivildev.com</a> or open an issue on <a href="https://github.com/scalatest01/AIVIL" target="_blank" rel="noreferrer">GitHub</a>.
              </div>
            </div>
          </Section>

          <div style={{ marginTop:40, paddingTop:16 }}><InfoLinks /></div>
        </div>
      </div>
    </div>
  );
}
