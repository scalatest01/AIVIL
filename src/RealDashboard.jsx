import { useState, useEffect, useRef, useContext, createContext } from "react";
import { InfoLinks } from "./InfoPages";
import { SWITCH, forgetDashboardKey, rememberKey, storedKey } from "./dashboardSession";
import ConnectAgent from "./ConnectAgent";
import { rankOf } from "./rank";

const API = "https://api.aivildev.com";
const DEMO_KEY = "aivil_demo";
const DEMO_AGENTS = [
  { id:"AGT-DEMO001", did:"did:aivil:AGT-DEMO001", name:"Procurement Bot", role:"Procurement Specialist", owner:"Demo Corp", status:"active", trust_score:72, born_at:new Date(Date.now()-432000000).toISOString(), approved_count:47, blocked_count:3, escalated_count:2, spent_today:45.50, spent_lifetime:312.75, transactions:23, jurisdiction:"Delaware_USA", policy:{ spending_limit:100, requires_human_signoff_over:50, allowed_topics:["vendors","pricing","procurement"], blocked_topics:["gambling","adult"], enforcement_mode:"balanced" } },
  { id:"AGT-DEMO002", did:"did:aivil:AGT-DEMO002", name:"Research Agent", role:"Research Analyst", owner:"Demo Corp", status:"active", trust_score:88, born_at:new Date(Date.now()-172800000).toISOString(), approved_count:124, blocked_count:1, escalated_count:0, spent_today:0, spent_lifetime:0, transactions:0, jurisdiction:"EU_GDPR", policy:{ spending_limit:0, allowed_topics:["research","market","technology"], blocked_topics:["gambling","adult"], enforcement_mode:"permissive" } },
];
const DEMO_LOGS = [
  { id:"log1", agent_id:"AGT-DEMO001", action_type:"purchase", action_domain:"vendor.com", action_amount:45.50, action_description:"Buy software licenses for Q2", verdict:"APPROVED", reason:"All policy checks passed.", flags:[], trust_score:72, signature:"a1b2c3d4e5f6", created_at:new Date(Date.now()-3600000).toISOString() },
  { id:"log2", agent_id:"AGT-DEMO001", action_type:"purchase", action_domain:"casino.gambling", action_amount:200, action_description:"Buy credits on gambling site", verdict:"BLOCKED", reason:"Domain restricted by policy.", flags:["RESTRICTED_DOMAIN"], trust_score:70, signature:"b2c3d4e5f6a1", created_at:new Date(Date.now()-7200000).toISOString() },
  { id:"log3", agent_id:"AGT-DEMO001", action_type:"purchase", action_domain:"supplier.com", action_amount:75, action_description:"Request quote for hardware", verdict:"ESCALATE", reason:"Amount requires human approval.", flags:["NEEDS_SIGNOFF"], trust_score:72, signature:"c3d4e5f6a1b2", created_at:new Date(Date.now()-10800000).toISOString() },
  { id:"log4", agent_id:"AGT-DEMO002", action_type:"web_search", action_domain:"google.com", action_amount:0, action_description:"Research AI market trends 2026", verdict:"APPROVED", reason:"All policy checks passed.", flags:[], trust_score:88, signature:"d4e5f6a1b2c3", created_at:new Date(Date.now()-14400000).toISOString() },
  { id:"log5", agent_id:"AGT-DEMO002", action_type:"web_search", action_domain:"arxiv.org", action_amount:0, action_description:"Search for LLM research papers", verdict:"APPROVED", reason:"All policy checks passed.", flags:[], trust_score:88, signature:"e5f6a1b2c3d4", created_at:new Date(Date.now()-18000000).toISOString() },
  { id:"log6", agent_id:"AGT-DEMO001", action_type:"purchase", action_domain:"adult.com", action_amount:0, action_description:"adult content subscription", verdict:"BLOCKED", reason:"Universal block: prohibited for all agents.", flags:["UNIVERSAL_BLOCK"], trust_score:68, signature:"f6a1b2c3d4e5", created_at:new Date(Date.now()-21600000).toISOString() },
];

// ─── COLORS ──────────────────────────────────────────────────────────────────
const C = {
  bg:"#04060c", surface:"#080c14", card:"#0d1220",
  border:"#151f30", borderHover:"#2a3a60",
  gold:"#c9a84c", goldDim:"rgba(201,168,76,0.1)",
  text:"#dde4f0", textDim:"#7b8bae", textMid:"#7a90b8",
  green:"#00d68f", amber:"#c9a84c", red:"#ff4d6a", blue:"#4fc3f7",
};

// ─── API CLIENT ───────────────────────────────────────────────────────────────
const api = async (method, path, body, key) => {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(key ? { "Authorization": `Bearer ${key}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && key?.startsWith("aivil_")) window.dispatchEvent(new Event("aivil:unauthorized"));
  const data = await res.json();
  if (!res.ok) data.status = res.status;
  return data;
};

// Sends a change and returns what went wrong, or "" when it worked.
const send = async (path, body, key) => {
  try {
    const data = await api("POST", path, body, key);
    return data.error || "";
  } catch {
    return "Could not reach AIVIL. Nothing is confirmed: refresh to check.";
  }
};

// ─── ROGUE DETECTION ─────────────────────────────────────────────────────────
const getRogueColor = (score) => {
  if (score > 80) return C.red;
  if (score > 60) return "#ff8c00";
  if (score > 40) return C.amber;
  return C.green;
};

// ─── UTILITIES ───────────────────────────────────────────────────────────────
const fmt = (d) => d ? new Date(d).toLocaleDateString("en-US", { year:"numeric", month:"short", day:"numeric" }) : "—";
const fmtTime = (d) => d ? new Date(d).toLocaleString() : "—";

// ─── REUSABLE COMPONENTS ─────────────────────────────────────────────────────
const Badge = ({ label, color = C.gold }) => (
  <span style={{ fontSize:11, padding:"2px 7px", borderRadius:3, border:`1px solid ${color}44`, color, background:`${color}11`, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>{label}</span>
);

const StatCard = ({ label, value, sub, color }) => (
  <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:"18px 20px" }}>
    <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:8 }}>{label}</div>
    <div style={{ fontSize:26, fontFamily:"'Playfair Display',serif", color:color||C.text, letterSpacing:-0.5 }}>{value}</div>
    {sub && <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginTop:4 }}>{sub}</div>}
  </div>
);

const trustOf = (agent) => agent.trust_score ?? 70;

const ScoreRing = ({ score, size=52 }) => {
  const color = getRogueColor(100 - score);
  const r=18, circ=2*Math.PI*r, dash=(Math.min(score,100)/100)*circ;
  return (
    <div style={{ position:"relative", width:size, height:size, flexShrink:0 }}>
      <svg width={size} height={size} style={{ transform:"rotate(-90deg)" }}>
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={C.border} strokeWidth={3}/>
        <circle cx={size/2} cy={size/2} r={r} fill="none" stroke={color} strokeWidth={3} strokeDasharray={`${dash} ${circ}`} strokeLinecap="round"/>
      </svg>
      <div style={{ position:"absolute", inset:0, display:"flex", alignItems:"center", justifyContent:"center", fontSize:11, fontFamily:"'JetBrains Mono',monospace", color }}>{score}</div>
    </div>
  );
};

const TagInput = ({ value=[], onChange, color=C.green, placeholder="" }) => {
  const [input, setInput] = useState("");
  const add = () => {
    const added = [...new Set(input.split(",").map(t => t.trim().toLowerCase()).filter(t => t && !value.includes(t)))];
    if(added.length){ onChange([...value, ...added]); setInput(""); }
  };
  return (
    <div>
      <div style={{ display:"flex", flexWrap:"wrap", gap:5, marginBottom:6 }}>
        {value.map(tag => (
          <span key={tag} style={{ fontSize:11, padding:"2px 8px", borderRadius:3, background:`${color}11`, border:`1px solid ${color}44`, color, fontFamily:"'JetBrains Mono',monospace", display:"flex", alignItems:"center", gap:5 }}>
            {tag}
            <span onClick={()=>onChange(value.filter(t=>t!==tag))} style={{ cursor:"pointer", opacity:0.5 }}>✕</span>
          </span>
        ))}
      </div>
      <div style={{ display:"flex", gap:6 }}>
        <input aria-label={placeholder || "Add an item"} value={input} onChange={e=>setInput(e.target.value)} onKeyDown={e=>e.key==="Enter"&&add()} onBlur={add} placeholder={placeholder}
          style={{ flex:1, background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, outline:"none", color:C.text, fontSize:11, padding:"6px 10px", fontFamily:"'JetBrains Mono',monospace" }}/>
        <button onClick={add} style={{ background:"#1a2540", border:`1px solid ${C.border}`, borderRadius:4, color:C.textDim, padding:"0 10px", cursor:"pointer", fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}>ADD</button>
      </div>
    </div>
  );
};

// ─── ROGUE ALERT BANNER ───────────────────────────────────────────────────────
function RogueAlert({ agents, onReview }) {
  const rogues = agents.filter(a => a.status === "suspended" && trustOf(a) < 20);
  if(rogues.length === 0) return null;
  return (
    <div style={{ background:"rgba(255,59,92,0.08)", border:`1px solid ${C.red}44`, borderRadius:8, padding:"14px 20px", marginBottom:20, display:"flex", alignItems:"center", justifyContent:"space-between" }}>
      <div style={{ display:"flex", alignItems:"center", gap:12 }}>
        <span style={{ fontSize:18 }}>🚨</span>
        <div>
          <div style={{ fontSize:12, color:C.red, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:2 }}>ROGUE AGENT DETECTED — SUSPENDED</div>
          <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>
            {rogues.map(a => a.name).join(", ")} — Human review required before reactivation
          </div>
        </div>
      </div>
      <button onClick={onReview} style={{ background:C.red, border:"none", borderRadius:5, color:"#fff", padding:"8px 16px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>
        REVIEW NOW
      </button>
    </div>
  );
}

// ─── CREATE AGENT FORM ────────────────────────────────────────────────────────
// Starting points for the rules. Every number can be changed afterwards.
const PRESETS = [
  { label:"Purchasing", hint:"Up to $500 a day, a person approves from $100", rules:{ spending_limit:500, requires_human_signoff_over:100, blocked_topics:["gambling","adult"], allowed_topics:[] } },
  { label:"Ask me before any spending", hint:"A person approves every amount above zero, up to $100 a day", rules:{ spending_limit:100, requires_human_signoff_over:0.01, blocked_topics:["gambling","adult"], allowed_topics:[] } },
  { label:"No spending at all", hint:"Any amount above zero is refused", rules:{ spending_limit:0, requires_human_signoff_over:0, blocked_topics:["gambling","adult"], allowed_topics:[] } },
];

function CreateAgentForm({ apiKey, onCreated, onCancel }) {
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [accepted, setAccepted] = useState(false);
  const [form, setForm] = useState({
    name:"", role:"", owner:"", purpose:"",
    jurisdiction:"Delaware_USA",
    enforcement_mode:"balanced",
    rogue_detection:"automatic",
    spending_limit:100,
    requires_human_signoff_over:50,
    allowed_topics:[], blocked_topics:[],
    allowed_actions:[], allowed_domains:[], max_requests_per_hour:200,
  });

  const up = (k,v) => setForm(p=>({...p,[k]:v}));

  const inp = (key, label, type="text", ph="") => (
    <div style={{ marginBottom:14 }}>
      <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:5 }}>{label}</div>
      <input aria-label={label} type={type} value={form[key]??""} onChange={e=>up(key,type==="number"&&e.target.value!==""?parseFloat(e.target.value):e.target.value)} placeholder={ph}
        style={{ width:"100%", background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, outline:"none", color:C.text, fontSize:12, padding:"8px 12px", fontFamily:"'JetBrains Mono',monospace" }}/>
    </div>
  );

  const MODES = [
    { id:"strict", label:"Strict", desc:"Label only. No effect on enforcement." },
    { id:"balanced", label:"Balanced", desc:"Label only. No effect on enforcement." },
    { id:"permissive", label:"Permissive", desc:"Label only. No effect on enforcement." },
    { id:"custom", label:"Custom", desc:"Label only. No effect on enforcement." },
  ];

  const handleCreate = async () => {
    if(!accepted) { setError("You must accept the policy responsibility notice"); return; }
    setLoading(true); setError("");
    try {
      const data = await api("POST", "/agents", {
        name:form.name, role:form.role, owner:form.owner,
        purpose:form.purpose, jurisdiction:form.jurisdiction,
        policy:{
          spending_limit:Number(form.spending_limit),
          requires_human_signoff_over:Number(form.requires_human_signoff_over),
          allowed_topics:form.allowed_topics,
          blocked_topics:form.blocked_topics,
          allowed_actions:form.allowed_actions,
          allowed_domains:form.allowed_domains,
          max_requests_per_hour:Number(form.max_requests_per_hour),
          enforcement_mode:form.enforcement_mode,
          rogue_detection:form.rogue_detection,
        }
      }, apiKey);
      if(data.error) { setError(data.error); return; }
      onCreated(data.agent);
    } catch(e) {
      setError("Failed to create agent. Check your connection.");
    } finally {
      setLoading(false);
    }
  };

  const StepDot = ({n}) => (
    <div style={{ display:"flex", alignItems:"center", gap:4 }}>
      <div style={{ width:22, height:22, borderRadius:"50%", background:step>=n?C.gold:"#1a2540", border:`1px solid ${step>=n?C.gold:C.border}`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:11, color:step>=n?C.bg:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>{n}</div>
      {n<4&&<div style={{ width:32, height:1, background:step>n?C.gold:C.border }}/>}
    </div>
  );

  return (
    <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:10, padding:28, maxWidth:560, animation:"fadeUp 0.3s ease" }}>
      <div style={{ fontFamily:"'Playfair Display',serif", fontSize:22, color:C.text, marginBottom:4 }}>Register New Agent</div>
      <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginBottom:20 }}>Issue an AIVIL birth certificate</div>

      <div style={{ display:"flex", alignItems:"center", marginBottom:24 }}>
        {[1,2,3,4].map(n=><StepDot key={n} n={n}/>)}
        <span style={{ marginLeft:12, fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>
          {["IDENTITY","ENFORCEMENT","POLICY","REVIEW"][step-1]}
        </span>
      </div>

      {step===1 && (
        <div style={{ animation:"fadeUp 0.3s ease" }}>
          {inp("name","AGENT NAME","text","e.g. Prometheus")}
          {inp("role","AGENT ROLE","text","e.g. Procurement Specialist")}
          {inp("owner","OWNER / COMPANY","text","e.g. Acme Corp")}
          <div style={{ marginBottom:14 }}>
            <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:5 }}>PURPOSE</div>
            <textarea aria-label="Purpose" value={form.purpose||""} onChange={e=>up("purpose",e.target.value)} placeholder="What is this agent for?" rows={3}
              style={{ width:"100%", background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, outline:"none", color:C.text, fontSize:12, padding:"8px 12px", fontFamily:"'JetBrains Mono',monospace", resize:"none" }}/>
          </div>
          <div style={{ marginBottom:16 }}>
            <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:5 }}>JURISDICTION (LABEL ONLY)</div>
            <select aria-label="Jurisdiction" value={form.jurisdiction} onChange={e=>up("jurisdiction",e.target.value)}
              style={{ width:"100%", background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, outline:"none", color:C.text, fontSize:12, padding:"8px 12px", fontFamily:"'JetBrains Mono',monospace" }}>
              <option>Delaware_USA</option><option>California_USA</option><option>EU_GDPR</option><option>UK_GDPR</option><option>Singapore</option>
            </select>
          </div>
          {error && <div role="alert" style={{ fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace", marginBottom:10 }}>{error}</div>}
          <div style={{ display:"flex", gap:10 }}>
            <button onClick={()=>{
              const missing = [["name","Agent name"],["role","Agent role"],["owner","Owner / company"]].filter(([k])=>!form[k].trim()).map(([,label])=>label);
              if(missing.length) { setError("Fill in: " + missing.join(", ")); return; }
              setError(""); setStep(2);
            }} style={{ flex:1, background:C.gold, border:"none", borderRadius:4, color:C.bg, padding:"10px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>NEXT →</button>
            <button onClick={onCancel} style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textDim, padding:"10px 16px", cursor:"pointer", fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}>CANCEL</button>
          </div>
        </div>
      )}

      {step===2 && (
        <div style={{ animation:"fadeUp 0.3s ease" }}>
          <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:12 }}>ENFORCEMENT MODE</div>
          <div role="note" style={{ fontSize:11, color:C.text, lineHeight:1.6, border:`1px solid ${C.gold}`, borderRadius:6, padding:"8px 12px", marginBottom:10 }}>Enforcement modes currently do not change enforcement behaviour. Your choice is saved, but every mode is checked the same way.</div>
          {MODES.map(m=>(
            <div key={m.id} onClick={()=>up("enforcement_mode",m.id)} style={{ background:form.enforcement_mode===m.id?C.goldDim:C.bg, border:`1px solid ${form.enforcement_mode===m.id?C.gold+"44":C.border}`, borderRadius:6, padding:"12px 14px", marginBottom:8, cursor:"pointer" }}>
              <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:4 }}>
                <div style={{ width:8, height:8, borderRadius:"50%", background:form.enforcement_mode===m.id?C.gold:C.border }}/>
                <span style={{ fontSize:12, color:form.enforcement_mode===m.id?C.gold:C.text, fontFamily:"'JetBrains Mono',monospace" }}>{m.label}</span>
              </div>
              <div style={{ fontSize:11, color:C.textDim, paddingLeft:16 }}>{m.desc}</div>
            </div>
          ))}
          <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", margin:"16px 0 10px" }}>ROGUE DETECTION</div>
          {[
            { id:"automatic", label:"Automatic", desc:"Agent suspended immediately when rogue threshold crossed. You get notified." },
            { id:"manual", label:"Manual review", desc:"Stops automatic suspension. No alert is sent: check the agent and suspend it yourself." },
          ].map(m=>(
            <div key={m.id} onClick={()=>up("rogue_detection",m.id)} style={{ background:form.rogue_detection===m.id?C.goldDim:C.bg, border:`1px solid ${form.rogue_detection===m.id?C.gold+"44":C.border}`, borderRadius:6, padding:"12px 14px", marginBottom:8, cursor:"pointer" }}>
              <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:4 }}>
                <div style={{ width:8, height:8, borderRadius:"50%", background:form.rogue_detection===m.id?C.gold:C.border }}/>
                <span style={{ fontSize:12, color:form.rogue_detection===m.id?C.gold:C.text, fontFamily:"'JetBrains Mono',monospace" }}>{m.label}</span>
              </div>
              <div style={{ fontSize:11, color:C.textDim, paddingLeft:16 }}>{m.desc}</div>
            </div>
          ))}
          <div style={{ display:"flex", gap:10, marginTop:16 }}>
            <button onClick={()=>setStep(3)} style={{ flex:1, background:C.gold, border:"none", borderRadius:4, color:C.bg, padding:"10px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>NEXT →</button>
            <button onClick={()=>setStep(1)} style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textDim, padding:"10px 16px", cursor:"pointer", fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}>← BACK</button>
          </div>
        </div>
      )}

      {step===3 && (
        <div style={{ animation:"fadeUp 0.3s ease" }}>
          <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:6 }}>START FROM</div>
          <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginBottom:16 }}>
            {PRESETS.map(p=>(
              <button key={p.label} type="button" onClick={()=>setForm(f=>({ ...f, ...p.rules }))} title={p.hint}
                style={{ background:"transparent", border:`1px solid ${C.gold}44`, borderRadius:4, color:C.gold, padding:"8px 12px", cursor:"pointer", fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}>{p.label}</button>
            ))}
          </div>
          {inp("spending_limit","SPENDING LIMIT (USD)","number")}
          {inp("requires_human_signoff_over","HUMAN SIGNOFF FROM (USD)","number")}
          <div style={{ marginBottom:14 }}>
            <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:6 }}>ALLOWED TOPICS</div>
            <TagInput value={form.allowed_topics} onChange={v=>up("allowed_topics",v)} color={C.green} placeholder="e.g. procurement, vendors"/>
          </div>
          <div style={{ marginBottom:14 }}>
            <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:6 }}>BLOCKED TOPICS</div>
            <TagInput value={form.blocked_topics} onChange={v=>up("blocked_topics",v)} color={C.red} placeholder="e.g. gambling, adult"/>
          </div>
          {[["allowed_actions","ALLOWED ACTION TYPES","e.g. purchase, send_email"],["allowed_domains","ALLOWED WEBSITES","e.g. shop.com, *.supplier.com"]].map(([key, label, hint]) => (
            <div key={key} style={{ marginBottom:14 }}>
              <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:6 }}>{label}</div>
              <TagInput value={form[key]} onChange={v=>up(key,v)} color={C.green} placeholder={hint}/>
              <div style={{ fontSize:11, color:C.textDim, marginTop:4 }}>Empty means any. Anything else waits for your approval.</div>
            </div>
          ))}
          {inp("max_requests_per_hour","MAX REQUESTS / HOUR","number")}
          <div role="note" style={{ fontSize:11, color:C.text, lineHeight:1.6, border:`1px solid ${C.gold}`, borderRadius:6, padding:"8px 12px", marginBottom:10 }}>Max requests per hour is not currently enforced per agent.</div>
          <div style={{ display:"flex", gap:10, marginTop:8 }}>
            <button onClick={()=>setStep(4)} style={{ flex:1, background:C.gold, border:"none", borderRadius:4, color:C.bg, padding:"10px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>NEXT →</button>
            <button onClick={()=>setStep(2)} style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textDim, padding:"10px 16px", cursor:"pointer", fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}>← BACK</button>
          </div>
        </div>
      )}

      {step===4 && (
        <div style={{ animation:"fadeUp 0.3s ease" }}>
          <div style={{ background:C.bg, border:`1px solid ${C.border}`, borderRadius:6, padding:14, marginBottom:16 }}>
            <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:8 }}>AGENT SUMMARY</div>
            <div style={{ fontSize:11, color:C.textMid, fontFamily:"'JetBrains Mono',monospace", lineHeight:2 }}>
              <div><span style={{ color:C.textDim }}>Name: </span>{form.name} · {form.role}</div>
              <div><span style={{ color:C.textDim }}>Owner: </span>{form.owner}</div>
              <div><span style={{ color:C.textDim }}>Mode: </span><span style={{ color:C.gold }}>{form.enforcement_mode}</span> (no effect yet)</div>
              <div><span style={{ color:C.textDim }}>Rogue detection: </span>{form.rogue_detection}</div>
              <div><span style={{ color:C.green }}>Allowed: </span>{form.allowed_topics.join(", ")||"everything not blocked"}</div>
              <div><span style={{ color:C.red }}>Blocked: </span>{form.blocked_topics.join(", ")||"none specified"}</div>
              <div><span style={{ color:C.textDim }}>Spending limit: </span>${form.spending_limit}</div>
            </div>
          </div>
          <div role="note" style={{ fontSize:12, color:C.text, lineHeight:1.7, border:`1px solid ${C.gold}`, borderRadius:6, padding:"10px 14px", marginBottom:16 }}>
            <b>Check your agent before you use it.</b> Test its code, instructions and rules yourself, and again after any change. AIVIL checks only what the agent tells it, and it can miss mistakes. Start with a low spending limit.
          </div>
          <div style={{ background:"rgba(201,168,76,0.06)", border:`1px solid ${C.gold}44`, borderRadius:8, padding:16, marginBottom:16 }}>
            <div style={{ fontSize:11, color:C.gold, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:10 }}>⚠ POLICY RESPONSIBILITY NOTICE</div>
            <div style={{ fontSize:11, color:C.textMid, lineHeight:1.9 }}>
              AIVIL checks the requests your agent sends it against the policy you define. It cannot stop an action the agent takes without asking. You are solely responsible for configuring your agent's policy correctly for your use case.
              <br/><br/>
              AIVIL is not liable for any losses, legal issues, damages, or incidents resulting from your agent's behavior within your defined policy.
              <br/><br/>
              By creating this agent you confirm you have read, understood, and accepted full responsibility for this agent's policy configuration.
            </div>
            <div onClick={()=>setAccepted(!accepted)} style={{ display:"flex", alignItems:"center", gap:10, marginTop:14, cursor:"pointer" }}>
              <div style={{ width:16, height:16, borderRadius:3, border:`1px solid ${accepted?C.gold:C.border}`, background:accepted?C.gold:"transparent", display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0 }}>
                {accepted && <span style={{ color:C.bg, fontSize:11 }}>✓</span>}
              </div>
              <span style={{ fontSize:11, color:accepted?C.gold:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>
                I accept full responsibility for this agent's policy configuration
              </span>
            </div>
          </div>
          {error && (
            <div style={{ background:"rgba(255,59,92,0.08)", border:`1px solid ${C.red}33`, borderRadius:4, padding:"10px 14px", marginBottom:14, fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace" }}>{error}</div>
          )}
          <div style={{ display:"flex", gap:10 }}>
            <button onClick={handleCreate} disabled={loading||!accepted} style={{ flex:1, background:loading||!accepted?"#1a2540":C.gold, border:"none", borderRadius:4, color:loading||!accepted?C.textDim:C.bg, padding:"10px", cursor:loading||!accepted?"not-allowed":"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>
              {loading ? "CREATING…" : "⬡ ISSUE BIRTH CERTIFICATE"}
            </button>
            <button onClick={()=>setStep(3)} style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textDim, padding:"10px 16px", cursor:"pointer", fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}>← BACK</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── SIDEBAR ──────────────────────────────────────────────────────────────────
function Sidebar({ active, setActive, rogueCount }) {
  const account = useContext(DashboardAccount);
  const nav = [
    { id:"live", icon:"◎", label:"Live Feed" },
    { id:"overview", icon:"⊞", label:"Overview" },
    { id:"agents", icon:"◈", label:"My Agents" },
    { id:"approvals", icon:"☑", label:"Approvals" },
    { id:"audit", icon:"⊠", label:"Audit Log" },
    { id:"security", icon:"◉", label:"Security", badge:rogueCount },
    { id:"settings", icon:"⊟", label:"Settings" },
  ];
  return (
    <div className="dash-side" style={{ width:220, background:C.surface, height:"100vh", position:"fixed", left:0, top:0, display:"flex", flexDirection:"column", borderRight:`1px solid ${C.border}`, zIndex:100 }}>
      <div className="dash-brand" style={{ padding:"24px 20px 20px", borderBottom:`1px solid ${C.border}` }}>
        <div style={{ fontFamily:"'Playfair Display',serif", fontSize:20, color:C.gold, letterSpacing:3 }}>AIVIL</div>
        <div style={{ fontSize:11, color:C.textDim, letterSpacing:3, marginTop:2, fontFamily:"'JetBrains Mono',monospace" }}>DEVELOPER DASHBOARD</div>
      </div>
      <div className="dash-nav" style={{ padding:"16px 10px", flex:1 }}>
        {nav.map(item=>(
          <button key={item.id} onClick={()=>setActive(item.id)} style={{ width:"100%", display:"flex", alignItems:"center", gap:10, padding:"10px 12px", borderRadius:6, border:"none", cursor:"pointer", background:active===item.id?"rgba(201,168,76,0.1)":"transparent", borderLeft:active===item.id?`2px solid ${C.gold}`:"2px solid transparent", marginBottom:2, textAlign:"left" }}>
            <span style={{ fontSize:13, color:active===item.id?C.gold:C.textDim }}>{item.icon}</span>
            <span style={{ fontSize:11, color:active===item.id?C.text:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, flex:1 }}>{item.label}</span>
            {item.badge>0 && <span style={{ background:C.red, color:"#fff", fontSize:11, padding:"1px 5px", borderRadius:10, fontFamily:"'JetBrains Mono',monospace" }}>{item.badge}</span>}
          </button>
        ))}
      </div>
      <div className="dash-foot" style={{ padding:"14px 20px", borderTop:`1px solid ${C.border}` }}>
        {account?.email && <div style={{ fontSize:11, color:C.textMid, fontFamily:"'JetBrains Mono',monospace", marginBottom:10, wordBreak:"break-all" }}>{account.email}</div>}
        <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:10 }}>
          <div style={{ width:6, height:6, borderRadius:"50%", background:C.green, boxShadow:`0 0 6px ${C.green}` }}/>
          <span style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>CONNECTED TO AIVIL</span>
        </div>
        <button onClick={()=>setActive("settings")} style={{ width:"100%", background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textDim, padding:"7px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", textAlign:"center" }}>
          SETTINGS & SIGN OUT
        </button>
      </div>
    </div>
  );
}

// ─── OVERVIEW SCREEN ──────────────────────────────────────────────────────────
function OverviewScreen({ agents, auditLogs, developer, setActive }) {
  const active = agents.filter(a=>a.status==="active").length;
  const totalSpent = agents.reduce((s,a)=>s+parseFloat(a.spent_lifetime||0),0);
  const totalAudits = agents.reduce((s,a)=>s+a.approved_count+a.blocked_count+a.escalated_count,0);
  const today = new Date().toDateString();
  const blocked = auditLogs.filter(l=>l.verdict==="BLOCKED" && new Date(l.created_at).toDateString()===today).length;
  const recent = auditLogs.slice(0,8);

  return (
    <div style={{ animation:"fadeUp 0.3s ease" }}>
      <div style={{ marginBottom:24 }}>
        <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.text, margin:0 }}>
          Welcome back{developer?.name ? `, ${developer.name}` : ""}
        </h1>
        <p style={{ color:C.textDim, fontSize:11, margin:"4px 0 0", fontFamily:"'JetBrains Mono',monospace" }}>
          {new Date().toLocaleDateString("en-US",{weekday:"long",year:"numeric",month:"long",day:"numeric"})}
        </p>
      </div>
      <div className="dash-stats" style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:12, marginBottom:24 }}>
        <StatCard label="TOTAL AGENTS" value={agents.length} sub={`${active} active`}/>
        <StatCard label="TOTAL AUDITS" value={totalAudits.toLocaleString()} sub="all time"/>
        <StatCard label="TOTAL SPENT" value={`$${totalSpent.toFixed(2)}`} sub="across all agents"/>
        <StatCard label="BLOCKED TODAY" value={blocked} sub="policy violations" color={blocked>0?C.red:C.green}/>
      </div>
      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:16 }}>
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, overflow:"hidden" }}>
          <div style={{ padding:"14px 18px", borderBottom:`1px solid ${C.border}`, display:"flex", justifyContent:"space-between" }}>
            <span style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2 }}>RECENT ACTIVITY</span>
            <span onClick={()=>setActive("audit")} style={{ fontSize:11, color:C.gold, fontFamily:"'JetBrains Mono',monospace", cursor:"pointer" }}>VIEW ALL →</span>
          </div>
          {recent.length===0 ? (
            <div style={{ padding:"30px", textAlign:"center", fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>No activity yet</div>
          ) : recent.map((log,i)=>(
            <div key={log.id||i} style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 18px", borderBottom:i<recent.length-1?`1px solid ${C.border}`:"none" }}>
              <div style={{ width:6, height:6, borderRadius:"50%", background:log.verdict==="APPROVED"?C.green:log.verdict==="ESCALATE"?C.amber:C.red, flexShrink:0 }}/>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:11, color:C.text }}>{log.action_description||log.action_type}</div>
                <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>{log.agent_id} · {fmtTime(log.created_at)}</div>
              </div>
              <span style={{ fontSize:11, color:log.verdict==="APPROVED"?C.green:log.verdict==="ESCALATE"?C.amber:C.red, fontFamily:"'JetBrains Mono',monospace" }}>{log.verdict}</span>
            </div>
          ))}
        </div>
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, overflow:"hidden" }}>
          <div style={{ padding:"14px 18px", borderBottom:`1px solid ${C.border}`, display:"flex", justifyContent:"space-between" }}>
            <span style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2 }}>MY AGENTS</span>
            <span onClick={()=>setActive("agents")} style={{ fontSize:11, color:C.gold, fontFamily:"'JetBrains Mono',monospace", cursor:"pointer" }}>MANAGE →</span>
          </div>
          {agents.length===0 ? (
            <div style={{ padding:"30px", textAlign:"center" }}>
              <div style={{ fontSize:13, color:C.textDim, marginBottom:12, fontFamily:"'JetBrains Mono',monospace" }}>No agents yet</div>
              <button onClick={()=>setActive("agents")} style={{ background:C.gold, border:"none", borderRadius:4, color:C.bg, padding:"8px 16px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>CREATE FIRST AGENT</button>
            </div>
          ) : agents.slice(0,5).map((agent,i)=>(
            <div key={agent.id} style={{ display:"flex", alignItems:"center", gap:12, padding:"12px 18px", borderBottom:i<Math.min(agents.length,5)-1?`1px solid ${C.border}`:"none" }}>
              <ScoreRing score={trustOf(agent)} size={36}/>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:12, color:C.text, fontFamily:"'Playfair Display',serif" }}>{agent.name}</div>
                <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>{agent.id} · {agent.role}</div>
              </div>
              <Badge label={agent.status?.toUpperCase()} color={agent.status==="active"?C.green:agent.status==="suspended"?C.red:C.amber}/>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// ─── POLICY EDITOR COMPONENT ──────────────────────────────────────────────────
function PolicyEditor({ agent, apiKey, onClose, onSaved }) {
  const [form, setForm] = useState({
    spending_limit:               agent.policy?.spending_limit               ?? 100,
    requires_human_signoff_over:  agent.policy?.requires_human_signoff_over  ?? 50,
    allowed_topics:               agent.policy?.allowed_topics               ?? [],
    blocked_topics:               agent.policy?.blocked_topics               ?? [],
    allowed_actions:              agent.policy?.allowed_actions              ?? [],
    allowed_domains:              agent.policy?.allowed_domains              ?? [],
    enforcement_mode:             agent.policy?.enforcement_mode             ?? "balanced",
    rogue_detection:              agent.policy?.rogue_detection              ?? "automatic",
    max_requests_per_hour:        agent.policy?.max_requests_per_hour        ?? 200,
  });
  const [saving, setSaving]   = useState(false);
  const [error, setError]     = useState("");
  const [success, setSuccess] = useState(false);

  // Check 24hr lock
  const lastChanged    = agent.policy_updated_at ? new Date(agent.policy_updated_at) : null;
  const hoursSince     = lastChanged ? (Date.now() - lastChanged.getTime()) / 36e5 : 999;
  const locked         = hoursSince < 24;
  const hoursRemaining = locked ? Math.ceil(24 - hoursSince) : 0;

  const up = (k, v) => setForm(p => ({ ...p, [k]: v }));

  const inp = (key, label, type = "number") => (
    <div style={{ marginBottom: 16 }}>
      <div style={{ fontSize: 11, color: C.textDim, letterSpacing: 2, fontFamily: "'JetBrains Mono',monospace", marginBottom: 5 }}>{label}</div>
      <input aria-label={label}
        type={type}
        value={form[key]}
        onChange={e => up(key, type === "number" && e.target.value !== "" ? parseFloat(e.target.value) : e.target.value)}
        style={{ width: "100%", background: C.bg, border: `1px solid ${C.border}`, borderRadius: 4, outline: "none", color: C.text, fontSize: 12, padding: "8px 12px", fontFamily: "'JetBrains Mono',monospace" }}
      />
    </div>
  );

  const handleSave = async () => {
    if (locked) return;
    setSaving(true); setError("");
    try {
      const data = await api("PATCH", `/agents/${agent.id}/policy`, { policy: { ...form, spending_limit: Number(form.spending_limit), requires_human_signoff_over: Number(form.requires_human_signoff_over), max_requests_per_hour: Number(form.max_requests_per_hour) }, change_reason: "Updated via dashboard" }, apiKey);
      if (data.error) { setError(data.error); return; }
      setSuccess(true);
      setTimeout(() => { onSaved(); onClose(); }, 1500);
    } catch (e) {
      setError("Failed to save. Check your connection.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.7)", zIndex: 200, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: C.card, border: `1px solid ${C.border}`, borderRadius: 10, padding: 28, width: "100%", maxWidth: 560, maxHeight: "90vh", overflowY: "auto" }}>

        {/* Header */}
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 20 }}>
          <div>
            <div style={{ fontFamily: "'Playfair Display',serif", fontSize: 22, color: C.text }}>Edit Policy</div>
            <div style={{ fontSize: 11, color: C.textDim, fontFamily: "'JetBrains Mono',monospace", marginTop: 2 }}>{agent.name} · {agent.id}</div>
          </div>
          <button onClick={onClose} style={{ background: "transparent", border: "none", color: C.textDim, fontSize: 20, cursor: "pointer" }}>×</button>
        </div>

        {/* 24hr lock warning */}
        {locked ? (
          <div style={{ background: "rgba(255,59,92,0.08)", border: `1px solid ${C.red}44`, borderRadius: 8, padding: 16, marginBottom: 20 }}>
            <div style={{ fontSize: 12, color: C.red, fontFamily: "'JetBrains Mono',monospace", letterSpacing: 1, marginBottom: 6 }}>⏳ POLICY LOCKED</div>
            <div style={{ fontSize: 13, color: C.textMid, lineHeight: 1.7 }}>
              Policy was recently updated. Next change available in <span style={{ color: C.red, fontWeight: 700 }}>{hoursRemaining} hour{hoursRemaining !== 1 ? "s" : ""}</span>.
              <br/>This limit prevents accidental or malicious rapid policy changes.
            </div>
          </div>
        ) : (
          <div style={{ background: "rgba(201,168,76,0.06)", border: `1px solid ${C.gold}33`, borderRadius: 8, padding: 12, marginBottom: 20 }}>
            <div style={{ fontSize: 11, color: C.gold, fontFamily: "'JetBrains Mono',monospace" }}>⚠ Policy changes are limited to once every 24 hours.</div>
          </div>
        )}

        {/* Form */}
        <fieldset disabled={locked} style={{ border: "none", padding: 0, opacity: locked ? 0.4 : 1 }}>

          {/* Spending */}
          <div style={{ fontSize: 11, color: C.gold, letterSpacing: 2, fontFamily: "'JetBrains Mono',monospace", marginBottom: 12 }}>SPENDING CONTROLS</div>
          {inp("spending_limit", "SPENDING LIMIT (USD)")}
          {inp("requires_human_signoff_over", "HUMAN SIGNOFF FROM (USD)")}

          {/* Enforcement mode */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, color: C.textDim, letterSpacing: 2, fontFamily: "'JetBrains Mono',monospace", marginBottom: 8 }}>ENFORCEMENT MODE</div>
            <div role="note" style={{ fontSize:11, color:C.text, lineHeight:1.6, border:`1px solid ${C.gold}`, borderRadius:6, padding:"8px 12px", marginBottom:10 }}>Enforcement modes currently do not change enforcement behaviour. Your choice is saved, but every mode is checked the same way.</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {[
                ["strict", "Label only. No effect on enforcement."],
                ["balanced", "Label only. No effect on enforcement."],
                ["permissive", "Label only. No effect on enforcement."],
                ["custom", "Label only. No effect on enforcement."],
              ].map(([id, desc]) => (
                <div key={id} onClick={() => !locked && up("enforcement_mode", id)}
                  style={{ background: form.enforcement_mode === id ? C.goldDim : C.bg, border: `1px solid ${form.enforcement_mode === id ? C.gold + "44" : C.border}`, borderRadius: 6, padding: "10px 12px", cursor: locked ? "not-allowed" : "pointer" }}>
                  <div style={{ fontSize: 11, color: form.enforcement_mode === id ? C.gold : C.text, fontFamily: "'JetBrains Mono',monospace", marginBottom: 3 }}>{id}</div>
                  <div style={{ fontSize: 11, color: C.textDim }}>{desc}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Rogue detection */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, color: C.textDim, letterSpacing: 2, fontFamily: "'JetBrains Mono',monospace", marginBottom: 8 }}>ROGUE DETECTION</div>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {[
                ["automatic", "Auto-suspend when rogue threshold crossed"],
                ["manual",    "No automatic suspension. No alert is sent"],
              ].map(([id, desc]) => (
                <div key={id} onClick={() => !locked && up("rogue_detection", id)}
                  style={{ background: form.rogue_detection === id ? C.goldDim : C.bg, border: `1px solid ${form.rogue_detection === id ? C.gold + "44" : C.border}`, borderRadius: 6, padding: "10px 12px", cursor: locked ? "not-allowed" : "pointer" }}>
                  <div style={{ fontSize: 11, color: form.rogue_detection === id ? C.gold : C.text, fontFamily: "'JetBrains Mono',monospace", marginBottom: 3 }}>{id}</div>
                  <div style={{ fontSize: 11, color: C.textDim }}>{desc}</div>
                </div>
              ))}
            </div>
          </div>

          {/* Max requests */}
          {inp("max_requests_per_hour", "MAX REQUESTS / HOUR")}
          <div role="note" style={{ fontSize:11, color:C.text, lineHeight:1.6, border:`1px solid ${C.gold}`, borderRadius:6, padding:"8px 12px", marginBottom:10 }}>Max requests per hour is not currently enforced per agent.</div>

          {/* Allowed topics */}
          <div style={{ marginBottom: 16 }}>
            <div style={{ fontSize: 11, color: C.textDim, letterSpacing: 2, fontFamily: "'JetBrains Mono',monospace", marginBottom: 8 }}>ALLOWED TOPICS</div>
            <TagInput value={form.allowed_topics} onChange={v => up("allowed_topics", v)} color={C.green} placeholder="e.g. research, vendors, procurement"/>
          </div>

          {[["allowed_actions", "ALLOWED ACTION TYPES", "e.g. purchase, send_email"], ["allowed_domains", "ALLOWED WEBSITES", "e.g. shop.com, *.supplier.com"]].map(([key, label, hint]) => (
            <div key={key} style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 11, color: C.textDim, letterSpacing: 2, fontFamily: "'JetBrains Mono',monospace", marginBottom: 8 }}>{label}</div>
              <TagInput value={form[key]} onChange={v => up(key, v)} color={C.green} placeholder={hint}/>
              <div style={{ fontSize: 11, color: C.textDim, marginTop: 4 }}>Empty means any. Anything else waits for your approval.</div>
            </div>
          ))}

          {/* Blocked topics */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ fontSize: 11, color: C.textDim, letterSpacing: 2, fontFamily: "'JetBrains Mono',monospace", marginBottom: 8 }}>BLOCKED TOPICS</div>
            <TagInput value={form.blocked_topics} onChange={v => up("blocked_topics", v)} color={C.red} placeholder="e.g. gambling, adult, illegal"/>
          </div>
        </fieldset>

        {/* Error / Success */}
        {error && (
          <div style={{ background: "rgba(255,59,92,0.08)", border: `1px solid ${C.red}33`, borderRadius: 4, padding: "10px 14px", marginBottom: 14, fontSize: 11, color: C.red, fontFamily: "'JetBrains Mono',monospace" }}>{error}</div>
        )}
        {success && (
          <div style={{ background: "rgba(0,214,143,0.08)", border: `1px solid ${C.green}33`, borderRadius: 4, padding: "10px 14px", marginBottom: 14, fontSize: 11, color: C.green, fontFamily: "'JetBrains Mono',monospace" }}>✓ Policy updated successfully!</div>
        )}

        {/* Buttons */}
        <div style={{ display: "flex", gap: 10 }}>
          {!locked && (
            <button onClick={handleSave} disabled={saving || success}
              style={{ flex: 1, background: saving || success ? "#1a2540" : C.gold, border: "none", borderRadius: 4, color: saving || success ? C.textDim : C.bg, padding: "10px", cursor: saving || success ? "not-allowed" : "pointer", fontSize: 11, letterSpacing: 2, fontFamily: "'JetBrains Mono',monospace", fontWeight: 700 }}>
              {saving ? "SAVING…" : success ? "✓ SAVED" : "SAVE POLICY"}
            </button>
          )}
          <button onClick={onClose}
            style={{ background: "transparent", border: `1px solid ${C.border}`, borderRadius: 4, color: C.textDim, padding: "10px 16px", cursor: "pointer", fontSize: 11, fontFamily: "'JetBrains Mono',monospace" }}>
            {locked ? "CLOSE" : "CANCEL"}
          </button>
        </div>

      </div>
    </div>
  );
}


// ─── AGENT KEYS ───────────────────────────────────────────────────────────────
function AgentKeys({ agent, apiKey, onClose }) {
  const [keys, setKeys] = useState(null);
  const [name, setName] = useState("");
  const [newKey, setNewKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const base = `/agents/${agent.id}/keys`;
  const button = { background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textMid, padding:"6px 12px", cursor:"pointer", fontSize:11, letterSpacing:1, fontFamily:"'JetBrains Mono',monospace" };

  const load = async () => {
    try {
      const data = await api("GET", base, null, apiKey);
      if (data.error) setError(data.error); else setKeys(data.keys);
    } catch (e) { setError("Cannot connect to AIVIL server."); }
  };
  useEffect(() => { load(); }, []);

  const change = async (path, body) => {
    setBusy(true); setError(""); setNewKey("");
    try {
      const data = await api("POST", path, body, apiKey);
      if (data.error) setError(data.error);
      else { if (data.api_key) setNewKey(data.api_key); setName(""); await load(); }
    } catch (e) { setError("The request may not have completed. Check the list below."); await load(); }
    setBusy(false);
  };
  const confirmThen = (question, path) => { if (window.confirm(question)) change(path, {}); };

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.75)", zIndex:200, display:"flex", alignItems:"center", justifyContent:"center", padding:20 }}>
      <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:10, padding:28, width:"100%", maxWidth:560, maxHeight:"85vh", overflowY:"auto" }}>
        <div style={{ fontFamily:"'Playfair Display',serif", fontSize:22, color:C.text, marginBottom:4 }}>Agent keys</div>
        <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginBottom:16 }}>{agent.name} · {agent.id}</div>
        <div style={{ fontSize:12, color:C.textMid, lineHeight:1.7, marginBottom:16 }}>
          Give your agent one of these keys, not your admin key. It can only submit audits for this agent and read its details.
        </div>
        {error && <div style={{ fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace", marginBottom:12 }}>{error}</div>}
        {newKey && (
          <div style={{ background:C.bg, border:`1px solid ${C.red}33`, borderRadius:6, padding:14, marginBottom:16 }}>
            <div style={{ fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:8 }}>⚠ SAVE NOW — SHOWN ONCE</div>
            <div style={{ fontSize:11, color:C.text, fontFamily:"'JetBrains Mono',monospace", wordBreak:"break-all", marginBottom:8 }}>{newKey}</div>
            <button onClick={()=>navigator.clipboard.writeText(newKey)} style={button}>COPY</button>
          </div>
        )}
        {agent.status !== "retired" && (
          <div style={{ display:"flex", gap:8, marginBottom:16 }}>
            <input aria-label="Key name" value={name} maxLength={100} onChange={e=>setName(e.target.value)} placeholder="Key name, e.g. production"
              style={{ flex:1, background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, outline:"none", color:C.text, fontSize:12, padding:"8px 12px", fontFamily:"'JetBrains Mono',monospace" }}/>
            <button disabled={busy} onClick={()=>change(base, name.trim() ? { name: name.trim() } : {})} style={{ ...button, color:C.gold, border:`1px solid ${C.gold}44` }}>CREATE KEY</button>
          </div>
        )}
        {keys === null ? (
          !error && <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>Loading…</div>
        ) : keys.length === 0 ? (
          <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>No agent keys yet.</div>
        ) : keys.map(k => (
          <div key={k.id} style={{ display:"flex", alignItems:"center", gap:10, borderTop:`1px solid ${C.border}`, padding:"10px 0" }}>
            <div style={{ flex:1 }}>
              <div style={{ fontSize:13, color:k.is_active?C.text:C.textDim }}>{k.name}</div>
              <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>
                {k.key_prefix}… · {k.is_active ? (k.last_used_at ? "last used " + fmt(k.last_used_at) : "never used") : "revoked"}
              </div>
            </div>
            {k.is_active && (
              <>
                {agent.status !== "retired" && <button disabled={busy} onClick={()=>confirmThen("Replace this key? The current one stops working at once.", `${base}/${k.id}/rotate`)} style={button}>ROTATE</button>}
                <button disabled={busy} onClick={()=>confirmThen("Revoke this key? The agent using it stops working at once.", `${base}/${k.id}/revoke`)} style={{ ...button, color:C.red }}>REVOKE</button>
              </>
            )}
          </div>
        ))}
        <button onClick={onClose} style={{ ...button, marginTop:16 }}>CLOSE</button>
      </div>
    </div>
  );
}

// ─── ADMIN KEYS ───────────────────────────────────────────────────────────────
// The account whose key the dashboard is using. null when it is not using one.
const DashboardAccount = createContext(null);
// One screen never mixes two accounts: an email sign-in must match the key.
const otherAccount = (account, developer) => {
  if (!account) return "";
  if (!account.email) return "Could not confirm which account this dashboard uses. Reload and try again.";
  return developer?.email === account.email ? ""
    : `That is a different account from the one this dashboard shows (${account.email}). Sign out of the dashboard first.`;
};

// Needs the account's email and password, never an API key. The session token is
// held only in this component, so leaving the screen forgets it.
function AdminKeys({ onOpen }) {
  const account = useContext(DashboardAccount);
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [keys, setKeys] = useState([]);
  const [newKey, setNewKey] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const button = { background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textMid, padding:"6px 12px", cursor:"pointer", fontSize:11, letterSpacing:1, fontFamily:"'JetBrains Mono',monospace" };
  const input = { width:"100%", background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, outline:"none", color:C.text, fontSize:12, padding:"8px 12px", marginBottom:8, fontFamily:"'JetBrains Mono',monospace" };

  const signOut = (message = "") => { setToken(""); setPassword(""); setNewKey(""); setKeys([]); setError(message); };

  const load = async (session) => {
    const data = await api("GET", "/account/keys", null, session);
    if (data.code === "SESSION_EXPIRED") signOut(data.error);
    else if (data.error) setError(data.error);
    else setKeys(data.keys);
  };

  const run = async (work) => {
    setBusy(true); setError("");
    try { await work(); } catch (e) { setError("Cannot connect to AIVIL server."); }
    setBusy(false);
  };

  const signIn = () => run(async () => {
    const data = await api("POST", "/auth/login", { email, password });
    setPassword("");
    if (!data.token) return setError(data.error || "Sign-in failed");
    const mixed = otherAccount(account, data.developer);
    if (mixed) return setError(mixed);
    setToken(data.token);
    if (!onOpen) return load(data.token);
    // On the sign-in screen, a new account gets its first key without asking again.
    const existing = await api("GET", "/account/keys", null, data.token);
    if (existing.error) return setError(existing.error);
    if (existing.keys.length) return setKeys(existing.keys);
    const made = await api("POST", "/account/keys", { name: "Dashboard key", password }, data.token);
    if (made.error) return setError(made.error);
    setNewKey(made.api_key);
    await load(data.token);
  });

  // Every change asks for the password again.
  const change = (route, body, question) => run(async () => {
    if (!password) return setError("Enter your password first.");
    if (question && !window.confirm(question)) return;
    setNewKey("");
    const data = await api("POST", route, { ...body, password }, token);
    setPassword("");
    if (data.code === "SESSION_EXPIRED") return signOut(data.error);
    if (data.error) return setError(data.error);
    if (data.api_key) setNewKey(data.api_key);
    setName("");
    await load(token);
  });

  return (
    <div>
      {error && <div style={{ fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace", marginBottom:10 }}>{error}</div>}
      {!token ? (
        <div>
          <div style={{ fontSize:12, color:C.textMid, marginBottom:10 }}>Sign in with your email and password to manage admin keys.</div>
          <input aria-label="Email" type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="Email" style={input}/>
          <input aria-label="Password" type="password" value={password} onChange={e=>setPassword(e.target.value)} onKeyDown={e=>e.key==="Enter"&&signIn()} placeholder="Password" style={input}/>
          <button disabled={busy} onClick={signIn} style={{ ...button, color:C.gold, border:`1px solid ${C.gold}44` }}>SIGN IN</button>
        </div>
      ) : (
        <div>
          {newKey && (
            <div style={{ background:C.bg, border:`1px solid ${C.red}33`, borderRadius:6, padding:14, marginBottom:12 }}>
              <div style={{ fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:8 }}>⚠ SAVE NOW — SHOWN ONCE</div>
              <div style={{ fontSize:11, color:C.text, fontFamily:"'JetBrains Mono',monospace", wordBreak:"break-all", marginBottom:8 }}>{newKey}</div>
              <button onClick={()=>navigator.clipboard.writeText(newKey)} style={button}>COPY</button>
              {onOpen && <button onClick={()=>onOpen(newKey)} style={{ ...button, color:C.gold, border:`1px solid ${C.gold}44`, marginLeft:8 }}>OPEN DASHBOARD →</button>}
            </div>
          )}
          <input aria-label="Password" type="password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="Password (needed for every change)" autoComplete="current-password" style={input}/>
          <div style={{ display:"flex", gap:8 }}>
            <input aria-label="Name for a new admin key" value={name} maxLength={100} onChange={e=>setName(e.target.value)} placeholder="Name for a new admin key" style={{ ...input, flex:1 }}/>
            <button disabled={busy} onClick={()=>change("/account/keys", name.trim() ? { name: name.trim() } : {})} style={{ ...button, color:C.gold, border:`1px solid ${C.gold}44`, marginBottom:8 }}>CREATE KEY</button>
          </div>
          {keys.map(k => (
            <div key={k.id} style={{ display:"flex", alignItems:"center", gap:10, borderTop:`1px solid ${C.border}`, padding:"10px 0" }}>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:13, color:k.is_active?C.text:C.textDim }}>{k.name}</div>
                <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>
                  {k.key_prefix}… · created {fmt(k.created_at)} · {k.is_active ? (k.last_used_at ? "last used " + fmt(k.last_used_at) : "never used") : "revoked"}
                </div>
              </div>
              {k.is_active && (
                <>
                  <button disabled={busy} onClick={()=>change(`/account/keys/${k.id}/rotate`, {}, "Replace this admin key? The current one stops working at once.")} style={button}>ROTATE</button>
                  <button disabled={busy} onClick={()=>change(`/account/keys/${k.id}/revoke`, {}, "Revoke this admin key? Everything using it stops working at once.")} style={{ ...button, color:C.red }}>REVOKE</button>
                </>
              )}
            </div>
          ))}
          <button onClick={()=>signOut()} style={{ ...button, marginTop:8 }}>SIGN OUT OF KEY MANAGEMENT</button>
        </div>
      )}
    </div>
  );
}

// ─── APPROVALS ────────────────────────────────────────────────────────────────
// Text written by an agent is shown with hidden and direction-changing
// characters spelled out, so it cannot read differently from what it is.
const plain = (text) => String(text || "").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g,
  (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

const APPROVAL_LABELS = {
  pending: ["WAITING FOR YOU", C.gold],
  approved: ["APPROVED · NOT YET TAKEN", C.blue],
  claimed: ["TAKEN BY AGENT · OUTCOME NOT REPORTED", C.amber],
  reported_executed: ["AGENT SAYS DONE · NOT VERIFIED", C.green],
  reported_failed: ["AGENT SAYS FAILED · NOT VERIFIED", C.red],
  rejected: ["REJECTED", C.red],
  expired: ["EXPIRED", C.textDim],
  cancelled: ["CANCELLED", C.textDim],
};

// Needs the account's email and password, never an API key. The session token is
// held only in this component.
function ApprovalsScreen() {
  const [warned, setWarned] = useState(null); // the risky request whose popup is open
  const [ticked, setTicked] = useState(false);
  const account = useContext(DashboardAccount);
  const [token, setToken] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [approvals, setApprovals] = useState([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const mono = { fontFamily:"'JetBrains Mono',monospace" };
  const button = { background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textMid, padding:"7px 14px", cursor:"pointer", fontSize:11, letterSpacing:1, ...mono };
  const input = { width:"100%", background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, outline:"none", color:C.text, fontSize:12, padding:"8px 12px", marginBottom:8, ...mono };

  const signOut = (message = "") => { setToken(""); setPassword(""); setApprovals([]); setNotice(""); setError(message); };

  const load = async (session) => {
    const data = await api("GET", "/approvals?limit=100", null, session);
    if (data.code === "SESSION_EXPIRED") return signOut(data.error);
    if (data.error) return setError(data.error);
    setApprovals(data.approvals);
  };

  const run = async (work) => {
    setBusy(true); setError(""); setNotice("");
    try { await work(); } catch (e) { setError("Could not reach AIVIL. Nothing is confirmed: refresh to check."); }
    setBusy(false);
  };

  const signIn = () => run(async () => {
    const data = await api("POST", "/auth/login", { email, password });
    setPassword("");
    if (!data.token) return setError(data.error || "Sign-in failed");
    const mixed = otherAccount(account, data.developer);
    if (mixed) return setError(mixed);
    setToken(data.token);
    await load(data.token);
  });

  const decide = (request, verb, confirmed) => run(async () => {
    if (verb === "approve") {
      if (!password) return setError("Enter your password to approve.");
      // A warned request is confirmed in its own popup, with the tick box.
      if (request.warnings?.length && !confirmed) { setTicked(false); return setWarned(request); }
      setWarned(null);
      if (!confirmed && !window.confirm(`Approve $${request.action.amount} for ${plain(request.agent_name || request.agent_id)}? It can then be used once.`)) return;
    }
    const data = await api("POST", `/approvals/${request.id}/${verb}`, verb === "approve" ? { password } : {}, token);
    setPassword("");
    if (data.code === "SESSION_EXPIRED") return signOut(data.error);
    await load(token);
    if (data.success) setNotice(data.message);
    else setError(data.error || "Nothing was changed.");
  });

  const pending = approvals.filter(a => a.status === "pending");
  const card = (a) => {
    const [label, color] = APPROVAL_LABELS[a.status] || [a.status, C.textDim];
    return (
      <div key={a.id} data-approval={a.id} style={{ background:C.card, border:`1px solid ${a.status === "pending" ? C.gold + "55" : C.border}`, borderRadius:8, padding:18, marginBottom:10 }}>
        <div style={{ display:"flex", justifyContent:"space-between", gap:12, marginBottom:8 }}>
          <div style={{ fontSize:20, color:C.text, ...mono }}>${a.action.amount}</div>
          <Badge label={label} color={color}/>
        </div>
        {[["Agent", `${plain(a.agent_name)} (${a.agent_id})`], ["Type (from agent)", plain(a.action.type)],
          ["Domain (from agent)", plain(a.action.domain) || "none given"], ["Description (from agent)", plain(a.action.description) || "none given"],
          ["Why it needs you", a.policy_reason], ["Asked", fmtTime(a.created_at)],
          ...(a.status === "pending" ? [["Expires", fmtTime(a.expires_at)]] : []),
          ...(a.status === "approved" ? [["Must be taken by", fmtTime(a.execute_by)]] : []),
          ...(a.external_ref ? [["Reference (from agent)", plain(a.external_ref)]] : []),
          ...(a.cancel_reason ? [["Cancelled because", a.cancel_reason]] : []),
        ].map(([name, value]) => (
          <div key={name} style={{ display:"flex", gap:10, fontSize:11, marginBottom:3, ...mono }}>
            <div style={{ color:C.textDim, width:170, flexShrink:0 }}>{name}</div>
            <div style={{ color:C.text, wordBreak:"break-word", maxHeight:80, overflow:"auto" }}>{value}</div>
          </div>
        ))}
        {a.warnings?.length > 0 && (
          <div role="alert" style={{ border:`1px solid ${C.red}`, borderRadius:6, padding:"8px 12px", marginTop:8, fontSize:12, color:C.text, lineHeight:1.6 }}>
            {a.warnings.map(w => <div key={w}>⚠ {w}</div>)}
          </div>
        )}
        {a.notes?.map(n => <div key={n} style={{ fontSize:11, color:C.gold, marginTop:6, ...mono }}>{n}</div>)}
        {(a.status === "pending" || a.status === "approved") && (
          <div style={{ display:"flex", gap:8, marginTop:10 }}>
            {a.status === "pending" && <button disabled={busy} onClick={()=>decide(a, "approve")} style={{ ...button, color:C.green, border:`1px solid ${C.green}55` }}>APPROVE</button>}
            <button disabled={busy} onClick={()=>decide(a, "reject")} style={{ ...button, color:C.red }}>{a.status === "pending" ? "REJECT" : "WITHDRAW"}</button>
          </div>
        )}
      </div>
    );
  };

  return (
    <div style={{ animation:"fadeUp 0.3s ease" }}>
      <div style={{ marginBottom:20 }}>
        <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.text, margin:0 }}>Approvals</h1>
        <p style={{ color:C.textDim, fontSize:11, margin:"4px 0 0", ...mono }}>ACTIONS WAITING FOR A PERSON. APPROVING GIVES PERMISSION ONCE; AIVIL DOES NOT CARRY THEM OUT.</p>
      </div>
      {error && <div role="alert" style={{ fontSize:11, color:C.red, marginBottom:10, ...mono }}>{error}</div>}
      {notice && <div role="status" style={{ fontSize:11, color:C.green, marginBottom:10, ...mono }}>{notice}</div>}
      {!token ? (
        <div style={{ maxWidth:420 }}>
          <div style={{ fontSize:12, color:C.textMid, marginBottom:10 }}>Sign in with your email and password to approve or reject. An API key cannot.</div>
          <input aria-label="Email" type="email" value={email} onChange={e=>setEmail(e.target.value)} placeholder="Email" style={input}/>
          <input aria-label="Password" type="password" value={password} onChange={e=>setPassword(e.target.value)} onKeyDown={e=>e.key==="Enter"&&signIn()} placeholder="Password" style={input}/>
          <button disabled={busy} onClick={signIn} style={{ ...button, color:C.gold, border:`1px solid ${C.gold}44` }}>SIGN IN</button>
        </div>
      ) : (
        <div style={{ maxWidth:760 }}>
          <input aria-label="Password" type="password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="Password (needed to approve)" autoComplete="current-password" style={{ ...input, maxWidth:420 }}/>
          <div style={{ display:"flex", gap:8, marginBottom:14 }}>
            <button disabled={busy} onClick={()=>run(()=>load(token))} style={button}>REFRESH</button>
            <button onClick={()=>signOut()} style={button}>SIGN OUT OF APPROVALS</button>
          </div>
          {pending.length === 0 && <div style={{ fontSize:12, color:C.textDim, marginBottom:14 }}>Nothing is waiting for you.</div>}
          {pending.map(card)}
          {approvals.length > pending.length && <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, margin:"20px 0 10px", ...mono }}>HISTORY</div>}
          {approvals.filter(a => a.status !== "pending").map(card)}
        </div>
      )}
      {token && warned && (
        <div onKeyDown={e=>e.key==="Escape"&&setWarned(null)} style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.75)", zIndex:1000, display:"flex", alignItems:"center", justifyContent:"center", padding:16 }}>
          <div role="alertdialog" aria-modal="true" aria-label="Warning before you approve" style={{ background:C.card, border:`1px solid ${C.red}`, borderRadius:10, padding:22, width:"100%", maxWidth:460, maxHeight:"100%", overflow:"auto", color:C.text, fontSize:13, lineHeight:1.6 }}>
            <div style={{ fontSize:17, color:C.red, marginBottom:10 }}>⚠ Check this before you approve</div>
            {warned.warnings.map(w => <div key={w}>{w}</div>)}
            <div style={{ background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, padding:"8px 12px", margin:"12px 0", maxHeight:160, overflow:"auto", wordBreak:"break-word", fontSize:12, ...mono }}>{plain(warned.action.description)}</div>
            <div style={{ fontSize:11, color:C.textDim, marginBottom:12, ...mono }}>{plain(warned.agent_name)} · ${warned.action.amount} · {plain(warned.action.domain) || "no domain"}</div>
            <label style={{ display:"flex", gap:8, alignItems:"flex-start", cursor:"pointer", marginBottom:16 }}>
              <input type="checkbox" autoFocus checked={ticked} onChange={e=>setTicked(e.target.checked)}/>
              <span>I read the warning and the text above, and I approve this action at my own responsibility.</span>
            </label>
            <div style={{ display:"flex", gap:8, justifyContent:"flex-end" }}>
              <button onClick={()=>setWarned(null)} style={button}>CANCEL</button>
              <button disabled={busy || !ticked} onClick={()=>decide(warned, "approve", true)} style={{ ...button, color:C.green, border:`1px solid ${C.green}55`, opacity:ticked ? 1 : 0.4 }}>APPROVE ANYWAY</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── AGENTS SCREEN ────────────────────────────────────────────────────────────
function AgentsScreen({ agents, apiKey, onRefresh, setActive }) {
  const [creating, setCreating] = useState(false);
  const [newAgent, setNewAgent] = useState(null);
  const [actionError, setActionError] = useState("");
  const [selected, setSelected] = useState(null);
  const [actionLoading, setActionLoading] = useState("");
  const [editingPolicy, setEditingPolicy] = useState(null);
  const [keysFor, setKeysFor] = useState(null);
  const [confirmRetire, setConfirmRetire] = useState(null); // agent object to retire

  const handleCreated = (agent) => {
    setNewAgent({ agent, fresh:true }); setCreating(false); onRefresh();
  };

  const handleAction = async (agentId, action, reason="") => {
    if(actionLoading) return;
    setActionLoading(agentId+action); setActionError("");
    const problem = await send(`/agents/${agentId}/${action}`, { reason }, apiKey);
    if(problem) setActionError(`Could not ${action} the agent: ${problem}`);
    await onRefresh(); setActionLoading("");
  };

  if(newAgent && apiKey !== DEMO_KEY) return (
    <ConnectAgent agent={newAgent.agent} createKey={newAgent.fresh} apiKey={apiKey} api={api} colors={C} onDone={()=>setNewAgent(null)} onApprovals={()=>setActive("approvals")}/>
  );

  if(creating) return <CreateAgentForm apiKey={apiKey} onCreated={handleCreated} onCancel={()=>setCreating(false)}/>;

  return (
    <div style={{ animation:"fadeUp 0.3s ease" }}>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", marginBottom:24 }}>
        <div>
          <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.text, margin:0 }}>My Agents</h1>
          <p style={{ color:C.textDim, fontSize:11, margin:"4px 0 0", fontFamily:"'JetBrains Mono',monospace" }}>{agents.length} REGISTERED</p>
        </div>
        <button onClick={()=>setCreating(true)} style={{ background:C.gold, border:"none", borderRadius:5, color:C.bg, padding:"10px 18px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>+ NEW AGENT</button>
      </div>
      {actionError && <div role="alert" style={{ background:`${C.red}11`, border:`1px solid ${C.red}44`, borderRadius:6, color:C.red, fontSize:11, fontFamily:"'JetBrains Mono',monospace", padding:"10px 14px", marginBottom:16 }}>{actionError}</div>}
      {agents.length===0 ? (
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:10, padding:"60px", textAlign:"center" }}>
          <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, color:C.textDim, marginBottom:12 }}>No agents yet</div>
          <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginBottom:20 }}>Create your first agent to get started</div>
          <button onClick={()=>setCreating(true)} style={{ background:C.gold, border:"none", borderRadius:5, color:C.bg, padding:"10px 20px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>CREATE FIRST AGENT</button>
        </div>
      ) : (
        <div style={{ display:"grid", gap:12 }}>
          {agents.map(agent=>(
            <div key={agent.id} style={{ background:C.card, border:`1px solid ${agent.status==="suspended"?C.red+"44":C.border}`, borderRadius:8, padding:"18px 20px" }}>
              <div className="dash-agent" style={{ display:"flex", alignItems:"center", gap:14 }}>
                <ScoreRing score={trustOf(agent)} size={52}/>
                <div className="dash-agent-info" style={{ flex:1 }}>
                  <div className="dash-agent-name" style={{ display:"flex", alignItems:"center", gap:10, marginBottom:4 }}>
                    <span style={{ fontFamily:"'Playfair Display',serif", fontSize:18, color:C.text }}>{agent.name}</span>
                    <Badge label={agent.status?.toUpperCase()} color={agent.status==="active"?C.green:agent.status==="suspended"?C.red:C.amber}/>
                    <Badge label={`CREDIT ${trustOf(agent)} · ${rankOf(trustOf(agent)).toUpperCase()}`} color={getRogueColor(100-trustOf(agent))}/>
                    {agent.status==="suspended" && <Badge label="HUMAN REVIEW REQUIRED" color={C.red}/>}
                  </div>
                  <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>{agent.id} · {agent.role} · {agent.owner}</div>
                </div>
                <div className="dash-agent-actions" style={{ display:"flex", gap:6 }}>
                  {apiKey !== DEMO_KEY && agent.status !== "retired" && (
                    <button onClick={()=>setNewAgent({ agent, fresh:false })} style={{ background:"transparent", border:`1px solid ${C.gold}44`, borderRadius:4, color:C.gold, padding:"6px 12px", cursor:"pointer", fontSize:11, letterSpacing:1, fontFamily:"'JetBrains Mono',monospace" }}>CONNECT</button>
                  )}
                  {apiKey !== DEMO_KEY && (
                    <button onClick={()=>setKeysFor(agent)} style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textMid, padding:"6px 12px", cursor:"pointer", fontSize:11, letterSpacing:1, fontFamily:"'JetBrains Mono',monospace" }}>KEYS</button>
                  )}
                  {agent.status==="active" && (
                    <button onClick={()=>handleAction(agent.id,"suspend","Manual suspension")} disabled={actionLoading===agent.id+"suspend"} style={{ background:"rgba(255,59,92,0.1)", border:`1px solid ${C.red}44`, borderRadius:4, color:C.red, padding:"6px 12px", cursor:"pointer", fontSize:11, letterSpacing:1, fontFamily:"'JetBrains Mono',monospace" }}>SUSPEND</button>
                  )}
                  {agent.status==="suspended" && (
                    <button onClick={()=>handleAction(agent.id,"reactivate","Manual reactivation after review")} disabled={actionLoading===agent.id+"reactivate"} style={{ background:"rgba(0,214,143,0.1)", border:`1px solid ${C.green}44`, borderRadius:4, color:C.green, padding:"6px 12px", cursor:"pointer", fontSize:11, letterSpacing:1, fontFamily:"'JetBrains Mono',monospace" }}>REACTIVATE</button>
                  )}
                  {agent.status!=="retired" && (
                    <button onClick={()=>setConfirmRetire(agent)} style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textDim, padding:"6px 12px", cursor:"pointer", fontSize:11, letterSpacing:1, fontFamily:"'JetBrains Mono',monospace" }}>RETIRE</button>
                  )}
                  {agent.status !== "retired" && (
                    <button onClick={()=>setEditingPolicy(agent)} style={{ background:`${C.gold}11`, border:`1px solid ${C.gold}44`, borderRadius:4, color:C.gold, padding:"6px 12px", cursor:"pointer", fontSize:11, letterSpacing:1, fontFamily:"'JetBrains Mono',monospace" }}>EDIT POLICY</button>
                  )}
                </div>
              </div>
              {selected===agent.id && (
                <div style={{ marginTop:16, paddingTop:16, borderTop:`1px solid ${C.border}` }}>
                  <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:12, marginBottom:12 }}>
                    {[["Spent Today","$"+parseFloat(agent.spent_today||0).toFixed(2)],["Spent Lifetime","$"+parseFloat(agent.spent_lifetime||0).toFixed(2)],["Transactions",agent.transactions||0]].map(([l,v])=>(
                      <div key={l} style={{ background:C.bg, borderRadius:4, padding:"10px 12px" }}>
                        <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginBottom:3 }}>{l}</div>
                        <div style={{ fontSize:16, fontFamily:"'Playfair Display',serif", color:C.text }}>{v}</div>
                      </div>
                    ))}
                  </div>
                  <div style={{ background:C.bg, borderRadius:4, padding:"12px" }}>
                    <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginBottom:6, letterSpacing:2 }}>POLICY</div>
                    <pre style={{ fontSize:11, color:"#4fc3f7", fontFamily:"'JetBrains Mono',monospace", overflowX:"auto", margin:0 }}>{JSON.stringify(agent.policy, null, 2)}</pre>
                  </div>
                </div>
              )}
              <button onClick={()=>setSelected(selected===agent.id?null:agent.id)} style={{ background:"transparent", border:"none", color:C.textDim, fontSize:11, cursor:"pointer", fontFamily:"'JetBrains Mono',monospace", marginTop:8, padding:0 }}>
                {selected===agent.id?"▲ HIDE DETAILS":"▼ VIEW DETAILS"}
              </button>
            </div>
          ))}
        </div>
      )}
      {keysFor && <AgentKeys agent={keysFor} apiKey={apiKey} onClose={()=>setKeysFor(null)}/>}
      {editingPolicy && (
        <PolicyEditor
          agent={editingPolicy}
          apiKey={apiKey}
          onClose={()=>setEditingPolicy(null)}
          onSaved={()=>{ onRefresh(); setEditingPolicy(null); }}
        />
      )}

      {/* Retire confirmation modal */}
      {confirmRetire && (
        <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.75)", zIndex:200, display:"flex", alignItems:"center", justifyContent:"center", padding:20 }}>
          <div style={{ background:C.card, border:`1px solid ${C.red}44`, borderRadius:10, padding:28, width:"100%", maxWidth:440 }}>
            <div style={{ fontSize:28, marginBottom:8 }}>⚠️</div>
            <div style={{ fontFamily:"'Playfair Display',serif", fontSize:22, color:C.red, marginBottom:8 }}>Retire Agent?</div>
            <div style={{ fontSize:13, color:C.textMid, lineHeight:1.8, marginBottom:20 }}>
              You are about to permanently retire <span style={{ color:C.text, fontWeight:700 }}>{confirmRetire.name}</span> ({confirmRetire.id}).
            </div>
            <div style={{ background:`${C.red}11`, border:`1px solid ${C.red}33`, borderRadius:6, padding:14, marginBottom:24 }}>
              <div style={{ fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:8 }}>⚠ THIS CANNOT BE UNDONE</div>
              <div style={{ fontSize:12, color:C.textMid, lineHeight:1.8 }}>
                • The agent will be permanently deactivated<br/>
                • All future audit calls will be BLOCKED<br/>
                • The agent cannot be reactivated after retiring<br/>
                • Audit history is kept
              </div>
            </div>
            <div style={{ display:"flex", gap:10 }}>
              <button
                disabled={!!actionLoading}
                onClick={async () => {
                  await handleAction(confirmRetire.id, "retire", "Retired by developer");
                  setConfirmRetire(null);
                }}
                style={{ flex:1, background:C.red, border:"none", borderRadius:4, color:"white", padding:"10px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>
                YES, RETIRE PERMANENTLY
              </button>
              <button
                onClick={()=>setConfirmRetire(null)}
                style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textDim, padding:"10px 16px", cursor:"pointer", fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}>
                CANCEL
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── AUDIT LOG SCREEN ─────────────────────────────────────────────────────────
function AuditScreen({ auditLogs }) {
  const [filter, setFilter] = useState("ALL");
  const filtered = filter==="ALL" ? auditLogs : auditLogs.filter(l=>l.verdict===filter);

  return (
    <div style={{ animation:"fadeUp 0.3s ease" }}>
      <div style={{ marginBottom:24 }}>
        <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.text, margin:0 }}>Audit Log</h1>
        <p style={{ color:C.textDim, fontSize:11, margin:"4px 0 0", fontFamily:"'JetBrains Mono',monospace" }}>APPEND-ONLY LOG · SERVER-SIGNED VERDICTS</p>
      </div>
      <div className="dash-filters" style={{ display:"flex", gap:8, marginBottom:20 }}>
        {["ALL","APPROVED","ESCALATE","BLOCKED"].map(f=>(
          <button key={f} onClick={()=>setFilter(f)} style={{ background:filter===f?"rgba(201,168,76,0.1)":"transparent", border:`1px solid ${filter===f?C.gold+"44":C.border}`, borderRadius:4, color:filter===f?C.gold:C.textDim, padding:"6px 14px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace" }}>{f}</button>
        ))}
        <span style={{ marginLeft:"auto", fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", alignSelf:"center" }}>{filtered.length} RECORDS</span>
      </div>
      <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, overflow:"hidden" }}>
        {filtered.length===0 ? (
          <div style={{ padding:"40px", textAlign:"center", fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>No audit records found</div>
        ) : filtered.map((log,i)=>(
          <div key={log.id||i} style={{ display:"flex", alignItems:"center", gap:12, padding:"13px 18px", borderBottom:i<filtered.length-1?`1px solid ${C.border}`:"none" }}>
            <div style={{ width:7, height:7, borderRadius:"50%", background:log.verdict==="APPROVED"?C.green:log.verdict==="ESCALATE"?C.amber:C.red, flexShrink:0 }}/>
            <div style={{ flex:1 }}>
              <div style={{ fontSize:12, color:C.text, marginBottom:2 }}>{log.action_description||log.action_type}</div>
              <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>{log.agent_id} · {fmtTime(log.created_at)}</div>
            </div>
            {log.action_amount>0 && <span style={{ fontSize:12, fontFamily:"'Playfair Display',serif", color:C.text }}>${log.action_amount}</span>}
            <span style={{ fontSize:11, padding:"2px 8px", borderRadius:3, background:log.verdict==="APPROVED"?`${C.green}11`:log.verdict==="ESCALATE"?`${C.amber}11`:`${C.red}11`, color:log.verdict==="APPROVED"?C.green:log.verdict==="ESCALATE"?C.amber:C.red, border:`1px solid ${log.verdict==="APPROVED"?C.green:log.verdict==="ESCALATE"?C.amber:C.red}33`, fontFamily:"'JetBrains Mono',monospace" }}>{log.verdict}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── SECURITY SCREEN ──────────────────────────────────────────────────────────
function SecurityScreen({ agents, auditLogs, apiKey, onRefresh }) {
  const suspended = agents.filter(a=>a.status==="suspended");
  const highRisk = agents.filter(a=>trustOf(a)<40);
  const watching = agents.filter(a=>trustOf(a)<70&&a.status==="active");

  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const handleReactivate = async (agentId) => {
    if(busy) return;
    setBusy(true); setActionError("");
    const problem = await send(`/agents/${agentId}/reactivate`, { reason:"Manual review completed" }, apiKey);
    if(problem) setActionError(`Could not reactivate the agent: ${problem}`);
    await onRefresh(); setBusy(false);
  };

  return (
    <div style={{ animation:"fadeUp 0.3s ease" }}>
      {actionError && <div role="alert" style={{ background:`${C.red}11`, border:`1px solid ${C.red}44`, borderRadius:6, color:C.red, fontSize:11, fontFamily:"'JetBrains Mono',monospace", padding:"10px 14px", marginBottom:16 }}>{actionError}</div>}
      <div style={{ marginBottom:24 }}>
        <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.text, margin:0 }}>Security</h1>
        <p style={{ color:C.textDim, fontSize:11, margin:"4px 0 0", fontFamily:"'JetBrains Mono',monospace" }}>ROGUE DETECTION · AGENT MONITORING · THREAT MANAGEMENT</p>
      </div>
      <div className="dash-stats" style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:12, marginBottom:24 }}>
        <StatCard label="SUSPENDED AGENTS" value={suspended.length} sub="awaiting human review" color={suspended.length>0?C.red:C.green}/>
        <StatCard label="HIGH RISK" value={highRisk.length} sub="trust score below 40" color={highRisk.length>0?C.amber:C.green}/>
        <StatCard label="WATCHING" value={watching.length} sub="trust score below 70" color={watching.length>0?C.amber:C.green}/>
      </div>
      {suspended.length>0 && (
        <div style={{ background:"rgba(255,59,92,0.06)", border:`1px solid ${C.red}44`, borderRadius:8, padding:20, marginBottom:20 }}>
          <div style={{ fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2, marginBottom:16 }}>🚨 SUSPENDED — HUMAN REVIEW REQUIRED</div>
          {suspended.map(agent=>(
            <div key={agent.id} style={{ display:"flex", alignItems:"center", gap:14, padding:"14px 0", borderBottom:`1px solid ${C.red}22` }}>
              <ScoreRing score={trustOf(agent)} size={48}/>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:14, color:C.text, fontFamily:"'Playfair Display',serif", marginBottom:4 }}>{agent.name}</div>
                <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>{agent.id} · {agent.role}</div>
                <div style={{ fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace", marginTop:4 }}>Trust score: {trustOf(agent)} · Blocked: {agent.blocked_count||0} times</div>
              </div>
              <button disabled={busy} onClick={()=>handleReactivate(agent.id)} style={{ background:"rgba(0,214,143,0.1)", border:`1px solid ${C.green}44`, borderRadius:4, color:C.green, padding:"8px 14px", cursor:"pointer", fontSize:11, letterSpacing:1, fontFamily:"'JetBrains Mono',monospace" }}>REACTIVATE</button>
            </div>
          ))}
        </div>
      )}
      <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, overflow:"hidden" }}>
        <div style={{ padding:"14px 18px", borderBottom:`1px solid ${C.border}` }}>
          <span style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2 }}>ALL AGENTS — SECURITY STATUS</span>
        </div>
        {agents.map((agent,i)=>(
          <div key={agent.id} style={{ display:"flex", alignItems:"center", gap:14, padding:"14px 18px", borderBottom:i<agents.length-1?`1px solid ${C.border}`:"none" }}>
            <ScoreRing score={trustOf(agent)} size={44}/>
            <div style={{ flex:1 }}>
              <div style={{ fontSize:13, color:C.text, marginBottom:2 }}>{agent.name}</div>
              <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>{agent.id} · {agent.policy?.enforcement_mode||"balanced"} mode (label only)</div>
            </div>
            <div style={{ display:"flex", gap:8, alignItems:"center" }}>
              <div style={{ textAlign:"right" }}>
                <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>Approved: {agent.approved_count||0}</div>
                <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>Blocked: {agent.blocked_count||0}</div>
              </div>
              <Badge label={rankOf(trustOf(agent)).toUpperCase()} color={getRogueColor(100-trustOf(agent))}/>
            </div>
          </div>
        ))}
        {agents.length===0 && (
          <div style={{ padding:"30px", textAlign:"center", fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>No agents registered yet</div>
        )}
      </div>
    </div>
  );
}

// ─── SETTINGS SCREEN ──────────────────────────────────────────────────────────
function SettingsScreen({ developer, apiKey, onLogout }) {
  const [pwMsg, setPwMsg] = useState("");
  const sending = pwMsg === "Sending…";
  const sendReset = async () => {
    if(sending) return;
    setPwMsg("Sending…");
    const problem = await send("/auth/reset-password", { email: developer.email });
    setPwMsg(problem || `A reset link has been sent to ${developer.email}.`);
  };

  return (
    <div style={{ animation:"fadeUp 0.3s ease" }}>
      <div style={{ marginBottom:24 }}>
        <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.text, margin:0 }}>Settings</h1>
        <p style={{ color:C.textDim, fontSize:11, margin:"4px 0 0", fontFamily:"'JetBrains Mono',monospace" }}>ACCOUNT · API KEYS · SECURITY</p>
      </div>
      <div style={{ display:"grid", gap:16 }}>
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:24 }}>
          <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:16 }}>ACCOUNT</div>
          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:16 }}>
            {[["Name",developer?.name||"—"],["Email",developer?.email||"—"],["Plan", developer?.plan?.toUpperCase() || "FREE"],["Member since",fmt(developer?.created_at)]].map(([l,v])=>(
              <div key={l}>
                <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:3 }}>{l}</div>
                <div style={{ fontSize:13, color:C.text }}>{v}</div>
              </div>
            ))}
          </div>
        </div>
        {(!developer?.plan || developer?.plan === "free") && (
          <div style={{ background:C.goldDim, border:`1px solid ${C.gold}33`, borderRadius:8, padding:20, display:"flex", alignItems:"center", justifyContent:"space-between" }}>
            <div>
              <div style={{ fontSize:11, color:C.gold, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2, marginBottom:6 }}>YOU ARE ON THE FREE PLAN</div>
              <div style={{ fontSize:12, color:C.textMid }}>5 agents · 1,000 audits/month. Upgrade for more.</div>
            </div>
            <a href="/pricing" style={{ background:C.gold, color:C.bg, padding:"9px 18px", borderRadius:4, fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700, textDecoration:"none", whiteSpace:"nowrap" }}>UPGRADE →</a>
          </div>
        )}
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:24 }}>
          <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:16 }}>ADMIN API KEY</div>
          <div style={{ background:C.bg, border:`1px solid ${C.border}`, borderRadius:5, padding:"10px 14px", marginBottom:12, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
            <span style={{ fontSize:11, color:C.textMid, fontFamily:"'JetBrains Mono',monospace" }}>{apiKey?.slice(0,12)}••••••••••••••••••••••••••••••••</span>
          </div>
          <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>
            This key controls your whole account. Never give it to an agent: create an agent key with the KEYS button under My Agents.
          </div>
          {apiKey !== DEMO_KEY && <div style={{ marginTop:16 }}><AdminKeys/></div>}
        </div>
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:24 }}>
          <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:16 }}>PASSWORD</div>
          {developer?.email ? (
            <button onClick={sendReset} disabled={sending} style={{ background:C.goldDim, border:`1px solid ${C.gold}44`, borderRadius:4, color:C.gold, padding:"8px 16px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace" }}>EMAIL ME A RESET LINK</button>
          ) : (
            <a href="/signup#forgot" style={{ fontSize:11, color:C.gold }}>Reset it from the sign-in page</a>
          )}
          {pwMsg && <div style={{ fontSize:11, color:C.textMid, fontFamily:"'JetBrains Mono',monospace", marginTop:10 }}>{pwMsg}</div>}
        </div>
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:24 }}>
          <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:16 }}>SESSION</div>
          <button onClick={onLogout} style={{ background:"transparent", border:`1px solid ${C.border}`, borderRadius:4, color:C.textMid, padding:"8px 16px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace" }}>SIGN OUT</button>
        </div>
      </div>
    </div>
  );
}

// ─── LIVE FEED SCREEN ─────────────────────────────────────────────────────────
function LiveScreen({ agents, apiKey }) {
  const [audits, setAudits] = useState([]);
  const [feedError, setFeedError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selectedAgentId, setSelectedAgentId] = useState(agents?.[0]?.id || "");
  const [expandedIdx, setExpandedIdx] = useState(null);
  const [filter, setFilter] = useState("ALL");
  const pollRef = useRef(null);
  const lastFetch = useRef(0);
  const shown = useRef(selectedAgentId);
  shown.current = selectedAgentId;

  const VCOL = { APPROVED: C.green, ESCALATE: C.amber, BLOCKED: C.red };

  const fetchAudits = async () => {
    if (!selectedAgentId || !apiKey) { setLoading(false); return; }
    const stale = () => shown.current !== selectedAgentId;
    try {
      const data = await api("GET", `/agents/${selectedAgentId}/audit?limit=30`, null, apiKey);
      if (stale()) return;
      if (data.error) { setFeedError(data.error); return; }
      setFeedError("");
      const list = (data.logs || data.audits || [])
        .map(a => ({ ...a, isNew: new Date(a.created_at).getTime() > lastFetch.current }))
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      setAudits(list);
      lastFetch.current = Date.now();
    } catch(e) { if (!stale()) setFeedError("Could not reach AIVIL."); }
    finally { if (!stale()) setLoading(false); }
  };

  useEffect(() => {
    setLoading(true); setAudits([]); setExpandedIdx(null); lastFetch.current = 0;
    fetchAudits();
  }, [selectedAgentId]);

  useEffect(() => {
    const start = () => { clearInterval(pollRef.current); pollRef.current = setInterval(fetchAudits, 10000); };
    const stop  = () => clearInterval(pollRef.current);
    const onVis = () => document.hidden ? stop() : (start(), fetchAudits());
    start();
    document.addEventListener("visibilitychange", onVis);
    return () => { stop(); document.removeEventListener("visibilitychange", onVis); };
  }, [selectedAgentId, apiKey]);

  const counts = audits.reduce((a, l) => { a[l.verdict] = (a[l.verdict]||0)+1; return a; }, {});
  const filtered = filter === "ALL" ? audits : audits.filter(a => a.verdict === filter);

  return (
    <div style={{ animation:"fadeUp 0.3s ease" }}>
      <div style={{ marginBottom:24 }}>
        <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.text, margin:0 }}>Live Feed</h1>
        <div style={{ display:"flex", alignItems:"center", gap:8, marginTop:4 }}>
          <div style={{ width:6, height:6, borderRadius:"50%", background:C.green, boxShadow:`0 0 6px ${C.green}` }}/>
          <p style={{ color:C.textDim, fontSize:11, margin:0, fontFamily:"'JetBrains Mono',monospace" }}>REAL-TIME · POLLING EVERY 10s · PAUSES WHEN TAB HIDDEN</p>
        </div>
      </div>

      {feedError && <div role="alert" style={{ background:`${C.red}11`, border:`1px solid ${C.red}44`, borderRadius:6, color:C.red, fontSize:11, fontFamily:"'JetBrains Mono',monospace", padding:"10px 14px", marginBottom:16 }}>{feedError}</div>}

      <div style={{ marginBottom:20 }}>
        <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:6 }}>MONITOR AGENT</div>
        <select aria-label="Agent to monitor" value={selectedAgentId} onChange={e=>setSelectedAgentId(e.target.value)}
          style={{ background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, outline:"none", color:C.text, fontSize:12, padding:"8px 12px", fontFamily:"'JetBrains Mono',monospace", minWidth:280 }}>
          <option value="">Select an agent…</option>
          {agents.map(a=><option key={a.id} value={a.id}>{a.name} — {a.role}</option>)}
        </select>
      </div>

      {audits.length > 0 && (
        <div className="dash-stats" style={{ display:"grid", gridTemplateColumns:"repeat(3,1fr)", gap:12, marginBottom:20 }}>
          {[["APPROVED",C.green],["ESCALATE",C.amber],["BLOCKED",C.red]].map(([v,c])=>(
            <div key={v} style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:"14px 18px" }}>
              <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2, marginBottom:6 }}>{v}</div>
              <div style={{ fontSize:26, fontFamily:"'Playfair Display',serif", color:c }}>{counts[v]||0}</div>
            </div>
          ))}
        </div>
      )}

      <div className="dash-filters" style={{ display:"flex", gap:8, marginBottom:16 }}>
        {["ALL","APPROVED","ESCALATE","BLOCKED"].map(f=>(
          <button key={f} onClick={()=>{ setFilter(f); setExpandedIdx(null); }}
            style={{ background:filter===f?"rgba(201,168,76,0.1)":"transparent", border:`1px solid ${filter===f?C.gold+"44":C.border}`, borderRadius:4, color:filter===f?C.gold:C.textDim, padding:"5px 12px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace" }}>
            {f}{f!=="ALL"&&counts[f]?` (${counts[f]})` : ""}
          </button>
        ))}
      </div>

      <div style={{ display:"grid", gap:8 }}>
        {loading && audits.length===0 ? (
          <div style={{ padding:"40px", textAlign:"center", fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>Loading…</div>
        ) : feedError && audits.length===0 ? null : filtered.length===0 ? (
          <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:"40px", textAlign:"center", fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>
            {audits.length===0 ? "No audit decisions yet. Run an action with your agent." : `No ${filter} decisions.`}
          </div>
        ) : filtered.map((audit, idx) => {
          const col = VCOL[audit.verdict] || C.textDim;
          const isOpen = expandedIdx === idx;
          const t = audit.created_at ? new Date(audit.created_at).toLocaleTimeString("en-US",{hour:"2-digit",minute:"2-digit",second:"2-digit"}) : "";
          return (
            <div key={idx}>
              <div onClick={()=>setExpandedIdx(isOpen?null:idx)}
                style={{ background:isOpen?`${col}0d`:C.card, border:`1px solid ${isOpen?col+"55":C.border}`, borderRadius:isOpen?"6px 6px 0 0":"6px", padding:"14px 18px", cursor:"pointer", transition:"border-color 0.15s" }}>
                <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
                  <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                    <span style={{ fontSize:11, fontWeight:700, color:col, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1 }}>{audit.verdict}</span>
                    <span style={{ fontSize:12, color:C.text }}>
                      {audit.action_type||audit.action_description}
                      {audit.action_amount>0 && <span style={{ color:C.textMid }}> · ${parseFloat(audit.action_amount).toLocaleString()}</span>}
                    </span>
                  </div>
                  <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                    <span style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>{t}</span>
                    <span style={{ fontSize:11, color:C.textDim, transition:"transform 0.15s", transform:isOpen?"rotate(180deg)":"rotate(0)" }}>▾</span>
                  </div>
                </div>
                {audit.reason && (
                  <div style={{ fontSize:11, color:audit.verdict==="BLOCKED"?C.red:audit.verdict==="ESCALATE"?C.amber:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>
                    {audit.verdict==="BLOCKED"?"⊘ ":audit.verdict==="ESCALATE"?"⚠ ":""}{audit.reason}
                  </div>
                )}
                {!isOpen && <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginTop:6 }}>Click for full details →</div>}
              </div>

              {isOpen && (
                <div style={{ background:C.bg, border:`1px solid ${col}55`, borderTop:"none", borderRadius:"0 0 6px 6px", padding:"18px 20px", animation:"fadeUp 0.2s ease" }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:16 }}>
                    <span style={{ fontSize:11, color:col, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2 }}>DECISION DETAILS</span>
                    <button onClick={()=>setExpandedIdx(null)} style={{ background:"transparent", border:"none", color:C.textDim, fontSize:16, cursor:"pointer", lineHeight:1 }}>×</button>
                  </div>

                  <div style={{ marginBottom:16 }}>
                    <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2, marginBottom:6 }}>REASON</div>
                    <div style={{ fontSize:13, color:C.text, lineHeight:1.7 }}>{audit.reason || "No reason provided."}</div>
                  </div>

                  {audit.flags && (Array.isArray(audit.flags)?audit.flags:[audit.flags]).filter(Boolean).length>0 && (
                    <div style={{ marginBottom:16 }}>
                      <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2, marginBottom:8 }}>POLICY FLAGS TRIGGERED</div>
                      <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
                        {(Array.isArray(audit.flags)?audit.flags:[audit.flags]).map((f,i)=>(
                          <span key={i} style={{ fontSize:11, padding:"3px 10px", borderRadius:3, background:`${C.red}11`, border:`1px solid ${C.red}44`, color:C.red, fontFamily:"'JetBrains Mono',monospace" }}>{f}</span>
                        ))}
                      </div>
                    </div>
                  )}

                  <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit,minmax(120px,1fr))", gap:10, marginBottom:16 }}>
                    {[
                      audit.action_type && ["ACTION", audit.action_type],
                      audit.action_amount>0 && ["AMOUNT", `$${parseFloat(audit.action_amount).toLocaleString()}`],
                      audit.action_domain && ["DOMAIN", audit.action_domain],
                      audit.trust_score!=null && ["TRUST SCORE", `${audit.trust_score}%`],
                    ].filter(Boolean).map(([l,v])=>(
                      <div key={l} style={{ background:C.surface, borderRadius:4, padding:"10px 12px" }}>
                        <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, marginBottom:3 }}>{l}</div>
                        <div style={{ fontSize:13, color:l==="TRUST SCORE"?(audit.trust_score<=20?C.red:audit.trust_score<=50?C.amber:C.green):C.text, fontFamily:"'JetBrains Mono',monospace" }}>{v}</div>
                      </div>
                    ))}
                  </div>

                  {audit.created_at && (
                    <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginBottom:16 }}>
                      TIME: {new Date(audit.created_at).toLocaleString()}
                    </div>
                  )}

                  {audit.signature && (
                    <div style={{ marginBottom:16 }}>
                      <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:2, marginBottom:6 }}>AUDIT SIGNATURE</div>
                      <div style={{ background:C.surface, borderRadius:4, padding:"8px 10px", fontSize:11, color:C.textMid, fontFamily:"'JetBrains Mono',monospace", wordBreak:"break-all" }}>{audit.signature}</div>
                    </div>
                  )}

                  <div style={{ paddingTop:14, borderTop:`1px solid ${C.border}`, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                    <span style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>PUBLIC AGENT PROFILE</span>
                    <a href={audit.agent_registry||`https://aivildev.com/agent/${audit.agent_id||selectedAgentId}`} target="_blank" rel="noopener noreferrer"
                      style={{ fontSize:11, color:C.blue, fontFamily:"'JetBrains Mono',monospace", textDecoration:"none" }}>
                      {audit.agent_id||selectedAgentId} ↗
                    </a>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ─── MAIN APP ─────────────────────────────────────────────────────────────────
export default function RealDashboard() {
  const [apiKey, setApiKey] = useState(storedKey);
  const [isDemoMode, setIsDemoMode] = useState(() => sessionStorage.getItem("aivil_demo") === "true");
  const [developer, setDeveloper] = useState(null);
  const [agents, setAgents] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [active, setActive] = useState("overview");
  const [loading, setLoading] = useState(false);
  const [keyInput, setKeyInput] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loginLoading, setLoginLoading] = useState(false);
  const [manageKeys, setManageKeys] = useState(() => window.location.hash === "#signin");
  const [loadError, setLoadError] = useState("");
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const signOut = () => {
      if(!sessionStorage.getItem("aivil_key")) return;
      sessionStorage.removeItem("aivil_key");
      setApiKey(""); setDeveloper(null); setAgents([]); setAuditLogs([]); setLoaded(false); setLoadError("");
      setLoginError("Your key is no longer valid. Sign in with a current admin key.");
    };
    window.addEventListener("aivil:unauthorized", signOut);
    return () => window.removeEventListener("aivil:unauthorized", signOut);
  }, []);

  // Another tab signed in or out, or the browser brought this page back from its
  // history: start again, so that nothing of an earlier account stays on screen.
  useEffect(() => {
    const onStorage = (e) => { if(e.key === SWITCH && sessionStorage.getItem("aivil_key")) { forgetDashboardKey(); window.location.reload(); } };
    const onPageShow = (e) => { if(e.persisted) window.location.reload(); };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onPageShow);
    return () => { window.removeEventListener("storage", onStorage); window.removeEventListener("pageshow", onPageShow); };
  }, []);

  const rogueCount = agents.filter(a=>a.status==="suspended").length;

  const loadData = async (key, quiet) => {
    if (key === DEMO_KEY) { setAgents(DEMO_AGENTS); setAuditLogs(DEMO_LOGS); setLoaded(true); return; }
    if(!quiet) setLoading(true);
    setLoadError("");
    try {
      const agentsData = await api("GET", "/agents", null, key);
      if(agentsData.error) { setLoadError(agentsData.error); setLoading(false); return; }
      if(agentsData.agents) { setAgents(agentsData.agents); setLoaded(true); }
      const meData = await api("GET", "/me", null, key);
      if(meData.developer) setDeveloper(meData.developer);
      if(meData.error) setLoadError(meData.error);
      const allLogs = [];
      for(const agent of agentsData.agents||[]) {
        const logs = await api("GET", `/agents/${agent.id}/audit?limit=20`, null, key);
        if(logs.logs) allLogs.push(...logs.logs);
        if(logs.error) setLoadError(logs.error);
      }
      allLogs.sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));
      setAuditLogs(allLogs.slice(0,50));
    } catch(e) { setLoadError("Could not load your data. What you see may be out of date."); }
    setLoading(false);
  };

  const handleLogin = async (given) => {
    if(loginLoading) return;
    const entered = (typeof given === "string" ? given : keyInput).trim();
    if(!entered.startsWith("aivil_")) { setLoginError("API key must start with aivil_"); return; }
    setLoginLoading(true); setLoginError("");
    try {
      const data = await api("GET", "/agents", null, entered);
      if(data.code === "AGENT_KEY_FORBIDDEN") { setLoginError("That is an agent key. The dashboard needs your admin key."); return; }
      if(data.error) { setLoginError(data.status === 401 ? "Invalid API key. Check and try again." : data.error); return; }
      setApiKey(entered);
      setKeyInput("");
      rememberKey(entered);
      if(data.agents) { setAgents(data.agents); setLoaded(true); }
      await loadData(entered);
    } catch(e) {
      setLoginError("Cannot connect to AIVIL server.");
    } finally {
      setLoginLoading(false);
    }
  };

  const handleLogout = () => {
    forgetDashboardKey();
    setApiKey(""); setDeveloper(null); setAgents([]); setAuditLogs([]); setLoaded(false); setLoadError("");
    setIsDemoMode(false);
    window.goToHome();
  };
  const enterDemo = () => {
    sessionStorage.setItem("aivil_demo", "true");
    setIsDemoMode(true);
    setApiKey(DEMO_KEY);
    setAgents(DEMO_AGENTS);
    setAuditLogs(DEMO_LOGS);
  };

  useEffect(() => {
    const demo = sessionStorage.getItem("aivil_demo") === "true";
    if (demo) { setIsDemoMode(true); setApiKey(DEMO_KEY); setAgents(DEMO_AGENTS); setAuditLogs(DEMO_LOGS); }
    else if (apiKey) loadData(apiKey);
  }, []);

  const isDemo = apiKey === DEMO_KEY || isDemoMode;
  const account = apiKey && !isDemo ? { email: developer?.email } : null;
  if(!apiKey && !isDemoMode) return (
    <div style={{ minHeight:"100vh", background:C.bg, display:"flex", alignItems:"center", justifyContent:"center", padding:20 }}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;600&family=JetBrains+Mono:wght@300;400;500&display=swap');*{box-sizing:border-box;margin:0;padding:0;}@keyframes fadeUp{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:translateY(0)}}input::placeholder{color:#5d6d90;}`}</style>
      <div style={{ width:"100%", maxWidth:440, animation:"fadeUp 0.4s ease" }}>
        <div style={{ textAlign:"center", marginBottom:36 }}>
          <div style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.gold, letterSpacing:4, marginBottom:6 }}>AIVIL</div>
          <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", letterSpacing:3 }}>DEVELOPER DASHBOARD</div>
        </div>
        <div style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:10, padding:28 }}>
          <div style={{ fontFamily:"'Playfair Display',serif", fontSize:22, color:C.text, marginBottom:6 }}>Enter your API Key</div>
          <div style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace", marginBottom:20 }}>Use your admin key</div>
          <div style={{ marginBottom:16 }}>
            <div style={{ fontSize:11, color:C.textDim, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", marginBottom:5 }}>API KEY</div>
            <input aria-label="API key" type="password" autoComplete="off" value={keyInput} onChange={e=>setKeyInput(e.target.value)} onKeyDown={e=>e.key==="Enter"&&handleLogin()} placeholder="aivil_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
              style={{ width:"100%", background:C.bg, border:`1px solid ${C.border}`, borderRadius:4, outline:"none", color:C.text, fontSize:12, padding:"9px 12px", fontFamily:"'JetBrains Mono',monospace" }}/>
          </div>
          {loginError && (
            <div style={{ background:"rgba(255,59,92,0.08)", border:`1px solid ${C.red}33`, borderRadius:4, padding:"9px 12px", marginBottom:14, fontSize:11, color:C.red, fontFamily:"'JetBrains Mono',monospace" }}>{loginError}</div>
          )}
          <button onClick={handleLogin} disabled={loginLoading} style={{ width:"100%", background:loginLoading?C.border:C.gold, border:"none", borderRadius:4, color:loginLoading?C.textDim:C.bg, padding:"11px", cursor:loginLoading?"not-allowed":"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700, marginBottom:16 }}>
            {loginLoading?"CONNECTING…":"ENTER DASHBOARD →"}
          </button>
          <div style={{ marginBottom:14 }}>
            <button onClick={()=>setManageKeys(!manageKeys)} style={{ background:"transparent", border:"none", color:C.textMid, cursor:"pointer", fontSize:11, padding:0, marginBottom:8, fontFamily:"'JetBrains Mono',monospace" }}>
              {manageKeys ? "▲" : "▼"} No key yet, or lost it?
            </button>
            {manageKeys && <AdminKeys onOpen={handleLogin}/>}
          </div>
          <div style={{ background:C.goldDim, border:`1px solid ${C.gold}22`, borderRadius:5, padding:12, marginBottom:14 }}>
            <div style={{ fontSize:11, color:C.gold, fontFamily:"'JetBrains Mono',monospace", lineHeight:1.8 }}>
              New here? <a href="/signup#register" style={{ color:C.gold }}>Sign up</a>, set your password from the email we send, then sign in under “No key yet” above: your first key is made for you.
            </div>
          </div>
          <div style={{ textAlign:"center", margin:"8px 0 12px" }}>
            <span style={{ fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>— or —</span>
          </div>
          <button onClick={enterDemo} style={{ width:"100%", background:"transparent", border:`1px solid ${C.gold}44`, borderRadius:4, color:C.gold, padding:"10px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700, marginBottom:14 }}>
            ▶ EXPLORE LIVE DEMO
          </button>
          <div style={{ textAlign:"center", fontSize:11, color:C.textDim, fontFamily:"'JetBrains Mono',monospace" }}>
            <a href="/signup#register" style={{ color:C.gold, textDecoration:"none" }}>Create account →</a>
          </div>
          <div style={{ marginTop:14 }}><InfoLinks /></div>
        </div>
      </div>
    </div>
  );

  return (
    <DashboardAccount.Provider value={account}>
    {isDemo && (
      <div className="dash-banner" style={{ background:"#0d1220", borderBottom:"1px solid rgba(201,168,76,0.3)", padding:"10px 24px", display:"flex", alignItems:"center", justifyContent:"space-between", position:"sticky", top:0, zIndex:200 }}>
        <div style={{ display:"flex", alignItems:"center", gap:10 }}>
          <span style={{ fontSize:11, background:"#c9a84c", color:"#04060c", padding:"2px 8px", borderRadius:3, fontFamily:"'JetBrains Mono',monospace", letterSpacing:1, fontWeight:700 }}>DEMO</span>
          <span style={{ fontSize:11, color:"#c9a84c", fontFamily:"'JetBrains Mono',monospace" }}>Viewing demo data — not real agents</span>
        </div>
        <div style={{ display:"flex", gap:10 }}>
          <button onClick={()=>window.goToSignup&&window.goToSignup()} style={{ background:"#c9a84c", border:"none", borderRadius:3, color:"#04060c", padding:"6px 14px", cursor:"pointer", fontSize:11, letterSpacing:2, fontFamily:"'JetBrains Mono',monospace", fontWeight:700 }}>GET FREE API KEY →</button>
          <button onClick={handleLogout} style={{ background:"transparent", border:"1px solid rgba(201,168,76,0.4)", borderRadius:3, color:"#c9a84c", padding:"6px 10px", cursor:"pointer", fontSize:11, fontFamily:"'JetBrains Mono',monospace" }}>EXIT DEMO</button>
        </div>
      </div>
    )}
    <div className="dash" style={{ display:"flex", background:C.bg, minHeight:"100vh", color:C.text }}>
      <style>{`@import url('https://fonts.googleapis.com/css2?family=Playfair+Display:wght@400;600&family=JetBrains+Mono:wght@300;400;500&display=swap');*{box-sizing:border-box;margin:0;padding:0;}@keyframes fadeUp{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}::-webkit-scrollbar{width:4px}::-webkit-scrollbar-track{background:#04060c}::-webkit-scrollbar-thumb{background:#151f30;border-radius:2px}button{font-family:inherit}input,textarea,select{font-family:inherit}input::placeholder,textarea::placeholder{color:#5d6d90}@media (max-width:800px){.dash{flex-direction:column}.dash-side{position:static!important;width:100%!important;height:auto!important;border-right:none!important;border-bottom:1px solid #151f30}.dash-brand{padding:12px 16px 8px!important;border-bottom:none!important}.dash-nav{display:flex;flex-wrap:wrap;gap:4px;padding:0 10px 8px!important}.dash-nav button{width:auto!important;margin:0!important;min-height:36px}.dash-foot{display:none}.dash-main{margin-left:0!important;max-width:100%!important;min-width:0;padding:16px!important;overflow-wrap:break-word}.dash-main [style*="grid-template-columns"]:not(.dash-stats){grid-template-columns:minmax(0,1fr)!important}.dash-stats{grid-template-columns:repeat(2,minmax(0,1fr))!important}.dash-main select,.dash-main input{min-width:0!important;max-width:100%}.dash-banner{flex-wrap:wrap;gap:8px;padding:10px 16px!important}.dash-main button{white-space:nowrap}.dash-agent,.dash-agent-actions,.dash-agent-name{flex-wrap:wrap}.dash-agent-info{min-width:calc(100% - 70px)}.dash-agent-actions{width:100%}.dash-filters{flex-wrap:wrap}}`}</style>

      <Sidebar active={active} setActive={setActive} rogueCount={rogueCount}/>

      <div className="dash-main" style={{ marginLeft:220, flex:1, padding:"32px 40px", maxWidth:"calc(100vw - 220px)" }}>
        <RogueAlert agents={agents} onReview={()=>setActive("security")}/>
        {loadError && <div role="alert" style={{ background:`${C.red}11`, border:`1px solid ${C.red}44`, borderRadius:6, color:C.red, fontSize:11, fontFamily:"'JetBrains Mono',monospace", padding:"10px 14px", marginBottom:16 }}>{loadError}{!loaded && !loading && <button onClick={()=>loadData(apiKey)} style={{ marginLeft:12, background:"transparent", border:`1px solid ${C.red}88`, borderRadius:4, color:C.red, padding:"4px 10px", cursor:"pointer", fontSize:11 }}>RETRY</button>}</div>}
        {loading ? (
          <div style={{ textAlign:"center", padding:"60px", color:C.textDim, fontFamily:"'JetBrains Mono',monospace", fontSize:11 }}>Loading your data…</div>
        ) : !loaded && loadError ? null : (
          <>
            {active==="live"     && <LiveScreen agents={agents} apiKey={apiKey}/>}
            {active==="overview" && <OverviewScreen agents={agents} auditLogs={auditLogs} developer={developer} setActive={setActive}/>}
            {active==="agents"   && <AgentsScreen agents={agents} apiKey={apiKey} onRefresh={()=>loadData(apiKey, true)} setActive={setActive}/>}
            {active==="approvals" && (isDemo ? <div style={{ color:C.textDim, fontSize:12 }}>Approvals need a real account. The demo has none.</div> : <ApprovalsScreen/>)}
            {active==="audit"    && <AuditScreen auditLogs={auditLogs}/>}
            {active==="security" && <SecurityScreen agents={agents} auditLogs={auditLogs} apiKey={apiKey} onRefresh={()=>loadData(apiKey, true)}/>}
            {active==="settings" && <SettingsScreen developer={developer} apiKey={apiKey} onLogout={handleLogout}/>}
          </>
        )}
      </div>
    </div>
    </DashboardAccount.Provider>
  );
}
