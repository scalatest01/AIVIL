import { useState, useEffect, useCallback } from "react";

// Rules every agent must obey, on top of its own. api is the dashboard's client.
const C = { card:"#0d1220", border:"#151f30", gold:"#c9a84c", text:"#dde4f0", textDim:"#7b8bae", green:"#00d68f", red:"#ff4d6a" };
const mono = { fontFamily:"'JetBrains Mono',monospace", fontSize:11 };
const input = { ...mono, width:"100%", boxSizing:"border-box", background:"#04060c", border:`1px solid ${C.border}`, borderRadius:4, color:C.text, padding:"9px 10px", marginTop:6 };
const FIELDS = [
  ["daily_spending_limit", "Most all agents together may spend per day ($)", "number"],
  ["requires_human_signoff_over", "Ask me before any agent spends this much or more ($)", "number"],
  ["blocked_topics", "Words no agent may act on (comma separated)", "text"],
  ["restricted_domains", "Websites no agent may use (comma separated, *.example.com works)", "text"],
];
const asForm = (rules) => Object.fromEntries(FIELDS.map(([f, , type]) => [f, type === "number" ? rules[f] ?? "" : rules[f].join(", ")]));

export default function CompanyRules({ api, apiKey }) {
  const [form, setForm] = useState(null);
  const [spent, setSpent] = useState(0);
  const [message, setMessage] = useState({ text:"", bad:false });

  const load = useCallback(async () => {
    try {
      const data = await api("GET", "/account/rules", null, apiKey);
      if (data.error) return setMessage({ text:data.error, bad:true });
      setForm(asForm(data.rules)); setSpent(data.spent_today);
    } catch { setMessage({ text:"Could not reach AIVIL.", bad:true }); }
  }, [api, apiKey]);
  useEffect(() => { load(); }, [load]);

  const save = async (e) => {
    e.preventDefault();
    const body = Object.fromEntries(FIELDS.map(([f, , type]) => [f, type === "number"
      ? (form[f] === "" ? null : Number(form[f]))
      : form[f].split(",").map((x) => x.trim()).filter(Boolean)]));
    try {
      const data = await api("POST", "/account/rules", body, apiKey);
      if (data.error) return setMessage({ text:data.error, bad:true });
      setForm(asForm(data.rules)); setMessage({ text:"Saved. It applies to every agent from now on.", bad:false });
    } catch { setMessage({ text:"Could not reach AIVIL. Nothing is confirmed: refresh to check.", bad:true }); }
  };

  return (
    <div style={{ maxWidth:640 }}>
      <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.text, margin:0 }}>Company rules</h1>
      <p style={{ ...mono, color:C.textDim, margin:"4px 0 20px", lineHeight:1.7 }}>
        Every agent must obey these on top of its own rules. They can only make an agent stricter. Leave a box empty for no rule.
      </p>
      {form && (
        <form onSubmit={save} style={{ background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:"18px 20px" }}>
          <div style={{ ...mono, color:C.gold, marginBottom:16 }}>SPENT TODAY BY ALL AGENTS: ${spent.toFixed(2)}</div>
          {FIELDS.map(([f, label, type]) => (
            <label key={f} style={{ ...mono, color:C.textDim, display:"block", marginBottom:14 }}>
              {label}
              <input type={type} min={type === "number" ? 0 : undefined} step={type === "number" ? "0.01" : undefined} value={form[f]}
                onChange={(e) => setForm({ ...form, [f]:e.target.value })} style={input}/>
            </label>
          ))}
          <button style={{ ...mono, background:"transparent", border:`1px solid ${C.gold}55`, borderRadius:4, color:C.gold, padding:"8px 16px", cursor:"pointer", letterSpacing:1 }}>SAVE RULES</button>
        </form>
      )}
      {message.text && <div role="alert" style={{ ...mono, color:message.bad ? C.red : C.green, marginTop:12 }}>{message.text}</div>}
    </div>
  );
}
