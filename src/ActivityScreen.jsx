import { useState, useEffect, useCallback } from "react";

// What the agents are doing: running tasks, failures, cost and one switch that
// stops them all. api(method, path, body, key) is the dashboard's own client.
const C = { card:"#0d1220", border:"#151f30", gold:"#c9a84c", text:"#dde4f0", textDim:"#7b8bae", green:"#00d68f", red:"#ff4d6a" };
const mono = { fontFamily:"'JetBrains Mono',monospace", fontSize:11 };
const box = { background:C.card, border:`1px solid ${C.border}`, borderRadius:8, padding:"16px 18px" };
const button = (color) => ({ ...mono, background:"transparent", border:`1px solid ${color}55`, borderRadius:4, color, padding:"7px 12px", cursor:"pointer", letterSpacing:1 });
const ago = (time) => {
  if (!time) return "never";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(time).getTime()) / 60000));
  return minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.round(minutes / 60)} h ago` : `${Math.round(minutes / 1440)} days ago`;
};

export default function ActivityScreen({ api, apiKey, agents, onRefresh }) {
  const [view, setView] = useState(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [limits, setLimits] = useState({});
  const [count, setCount] = useState(50);

  const load = useCallback(async () => {
    try {
      const data = await api("GET", "/activity", null, apiKey);
      if (data.error) setError(data.error); else setView(data);
    } catch { setError("Could not reach AIVIL."); }
  }, [api, apiKey]);
  useEffect(() => { load(); const timer = setInterval(load, 15000); return () => clearInterval(timer); }, [load]);

  const change = async (method, path, body) => {
    setError("");
    try {
      const data = await api(method, path, body, apiKey);
      if (data.error) setError(data.error);
    } catch { setError("Could not reach AIVIL. Nothing is confirmed: refresh to check."); }
    await load(); await onRefresh();
  };

  if (!view) return <div style={{ ...mono, color:error ? C.red : C.textDim }}>{error || "Loading activity…"}</div>;
  const recent = (a) => a.last_seen && Date.now() - new Date(a.last_seen).getTime() < 15 * 60000;
  const name = (id) => view.agents.find((a) => a.id === id)?.name || id;
  const stats = [
    ["ACTIVE IN LAST 15 MIN", view.agents.filter(recent).length],
    ["TASKS RUNNING", view.agents.reduce((n, a) => n + a.running, 0)],
    ["FAILED, 30 DAYS", view.agents.reduce((n, a) => n + a.failed, 0)],
    ["REPORTED MODEL COST, 30 DAYS", `$${view.agents.reduce((n, a) => n + a.cost_30d, 0).toFixed(2)}`],
  ];

  return (
    <div>
      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:12, flexWrap:"wrap", marginBottom:20 }}>
        <div>
          <h1 style={{ fontFamily:"'Playfair Display',serif", fontSize:30, color:C.text, margin:0 }}>Activity</h1>
          <p style={{ ...mono, color:C.textDim, margin:"4px 0 0" }}>Tasks and costs are what your agents report. AIVIL does not check them.</p>
        </div>
        {confirming ? (
          <div style={{ display:"flex", gap:8 }}>
            <button style={button(C.red)} onClick={() => { setConfirming(false); change("POST", "/agents/suspend-all", {}); }}>YES, STOP ALL</button>
            <button style={button(C.textDim)} onClick={() => setConfirming(false)}>CANCEL</button>
          </div>
        ) : <button style={button(C.red)} onClick={() => setConfirming(true)}>STOP ALL AGENTS</button>}
      </div>
      {error && <div role="alert" style={{ ...mono, color:C.red, border:`1px solid ${C.red}44`, borderRadius:6, padding:"10px 14px", marginBottom:16 }}>{error}</div>}
      <div className="dash-stats" style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:12, marginBottom:20 }}>
        {stats.map(([label, value]) => (
          <div key={label} style={box}>
            <div style={{ ...mono, color:C.textDim, marginBottom:8 }}>{label}</div>
            <div style={{ fontFamily:"'Playfair Display',serif", fontSize:24, color:C.text }}>{value}</div>
          </div>
        ))}
      </div>
      {/* Agents that need attention first, and not all of them at once. */}
      {[...view.agents].sort((x, y) => y.suggestions.length - x.suggestions.length).slice(0, count).map((a) => {
        const policy = agents.find((x) => x.id === a.id)?.policy;
        const limit = policy?.daily_cost_limit;
        return (
          <div key={a.id} style={{ ...box, marginBottom:10 }}>
            <div style={{ color:C.text, fontSize:14, marginBottom:4 }}>{a.name} <span style={{ ...mono, color:a.status === "active" ? C.green : C.red }}>{a.status.toUpperCase()}</span></div>
            <div style={{ ...mono, color:C.textDim, lineHeight:1.8 }}>
              {a.parent_id && `Helper of ${name(a.parent_id)} · Daily budget $${policy?.spending_limit} · `}Owner: {a.owner} · Last heard from: {ago(a.last_seen)} · Running: {a.running} · Waiting: {a.waiting} · Done: {a.done} · Failed: {a.failed}
              {a.success_rate !== null && ` · Success: ${a.success_rate}%`} · Cost: ${a.cost_30d.toFixed(2)}
              <br/>Last 30 days: {a.avg_minutes === null ? "no finished tasks yet" : `${a.avg_minutes} min per task · $${a.cost_per_done.toFixed(2)} per finished task`}
              {a.trend && ` · ${a.trend === "same" ? "About the same as" : a.trend === "better" ? "Better than" : "Worse than"} the 15 days before`}
              {a.borrowed_today > 0 && <><br/>Borrowed ${a.borrowed_today.toFixed(2)} today from the agent it works for</>}
              {a.lent_today > 0 && <><br/>Lent ${a.lent_today.toFixed(2)} today to its helpers</>}
            </div>
            {a.suggestions.map((s) => <div key={s} style={{ ...mono, color:C.gold, marginTop:6 }}>Suggestion: {s}</div>)}
            <form style={{ display:"flex", gap:8, marginTop:8, alignItems:"center", flexWrap:"wrap" }} onSubmit={(e) => {
              e.preventDefault();
              const value = Number(limits[a.id]);
              if (limits[a.id] && value >= 0) change("PATCH", `/agents/${a.id}/policy`, { policy:{ daily_cost_limit:value }, change_reason:"Daily cost limit" });
            }}>
              <span style={{ ...mono, color:C.textDim }}>Daily model cost limit: {typeof limit === "number" ? `$${limit}` : "none"}</span>
              <input aria-label={`Daily cost limit for ${a.name}`} type="number" min="0" step="0.01" value={limits[a.id] ?? ""} onChange={(e) => setLimits({ ...limits, [a.id]:e.target.value })}
                style={{ ...mono, width:90, background:"#04060c", border:`1px solid ${C.border}`, borderRadius:4, color:C.text, padding:"6px 8px" }}/>
              <button style={button(C.gold)}>SET</button>
              <button type="button" style={button(C.textDim)} onClick={() => change("PATCH", `/agents/${a.id}/policy`, { policy:{ can_delegate:!policy?.can_delegate }, change_reason:"Delegation setting" })}>
                {policy?.can_delegate ? "STOP IT DELEGATING" : "LET IT DELEGATE"}
              </button>
              {(policy?.can_delegate || policy?.share_budget) && (
                <button type="button" style={button(C.textDim)} onClick={() => change("PATCH", `/agents/${a.id}/policy`, { policy:{ share_budget:!policy?.share_budget }, change_reason:"Budget sharing setting" })}>
                  {policy?.share_budget ? "STOP SHARING BUDGET" : "SHARE BUDGET WITH HELPERS"}
                </button>
              )}
            </form>
          </div>
        );
      })}
      {view.agents.length > count && <button style={button(C.gold)} onClick={() => setCount(count + 50)}>SHOW MORE AGENTS ({view.agents.length - count})</button>}
      <div style={{ ...box, marginTop:10 }}>
        <div style={{ ...mono, color:C.textDim, letterSpacing:2, marginBottom:10 }}>RECENT TASKS</div>
        {!view.tasks.length && <div style={{ ...mono, color:C.textDim }}>No tasks reported yet. See Docs, API Reference, to have your agent report them.</div>}
        {view.tasks.map((t) => (
          <div key={t.id} style={{ display:"flex", justifyContent:"space-between", gap:12, padding:"8px 0", borderTop:`1px solid ${C.border}` }}>
            <div style={{ minWidth:0, wordBreak:"break-word" }}>
              <div style={{ color:C.text, fontSize:12 }}>{t.name}</div>
              <div style={{ ...mono, color:C.textDim }}>{name(t.agent_id)} · {ago(t.started_at)}{t.note ? ` · ${t.note}` : ""}</div>
              {t.after.length > 0 && <div style={{ ...mono, color:C.textDim }}>Waits for: {t.after.map((x) => `${x.name}${x.status === "done" ? " (done)" : ""}`).join(", ")}</div>}
            </div>
            <div style={{ display:"flex", gap:8, alignItems:"center" }}>
              <span style={{ ...mono, color:t.status === "failed" ? C.red : t.status === "done" ? C.green : C.gold }}>
                {t.status === "running" && Date.now() - new Date(t.started_at).getTime() > 3600000 ? "STUCK?"
                  : t.status === "waiting" && t.after.every((x) => x.status === "done") ? "READY" : t.status.toUpperCase()}
              </span>
              {(t.status === "running" || t.status === "waiting") && <button style={button(C.textDim)} onClick={() => change("POST", `/activity/tasks/${t.id}/close`, {})}>{t.status === "waiting" ? "CANCEL" : "CLOSE"}</button>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
