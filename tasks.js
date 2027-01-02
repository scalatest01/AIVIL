// What agents are doing: tasks, their results and reported cost, when each agent
// was last heard from, and one switch that stops them all. Tasks and costs are
// what the agent reports; AIVIL does not check them.
const DAY = 24 * 60 * 60 * 1000;
const isCost = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000000;
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const total = (tasks) => Math.round(tasks.reduce((s, t) => s + Number(t.cost_usd), 0) * 10000) / 10000;

module.exports = (app, { supabase, must, requireApiKey, limiter, fireWebhook, sign }) => {
  const ownAgent = async (req, res) => {
    const { data: agent } = must(await supabase.from("agents").select("id, name, status, policy")
      .eq("id", req.params.id).eq("developer_id", req.developerId).single());
    if (!agent) res.status(404).json({ error: "Agent not found" });
    return agent;
  };
  const seen = async (id) => must(await supabase.from("agents").update({ last_seen_at: new Date().toISOString() }).eq("id", id));
  const strayField = (req, allowed) => Object.keys(req.body || {}).find((k) => !allowed.includes(k));

  app.post("/agents/:id/heartbeat", limiter, requireApiKey, async (req, res) => {
    const agent = await ownAgent(req, res);
    if (!agent) return;
    await seen(agent.id);
    // The agent learns here that it was stopped, and should stop.
    res.json({ success: true, status: agent.status, proceed: agent.status === "active" });
  });

  app.post("/agents/:id/tasks", limiter, requireApiKey, async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (strayField(req, ["name"]) || !name || name.length > 200) return res.status(400).json({ error: "name must be 1 to 200 characters" });
    const agent = await ownAgent(req, res);
    if (!agent) return;
    await seen(agent.id);
    if (agent.status !== "active") return res.status(403).json({ error: `The agent is ${agent.status}`, code: "AGENT_NOT_ACTIVE" });

    const limit = agent.policy?.daily_cost_limit;
    if (typeof limit === "number") {
      const today = new Date().toISOString().slice(0, 10) + "T00:00:00.000Z";
      const { data: spent } = must(await supabase.from("agent_tasks").select("cost_usd")
        .eq("agent_id", agent.id).gte("started_at", today).order("cost_usd", { ascending: false }).limit(1000));
      if (total(spent) >= limit) {
        return res.status(403).json({ error: `The agent reached its daily cost limit of $${limit}`, code: "COST_LIMIT" });
      }
    }
    // A task nobody finished in a day no longer blocks its name.
    must(await supabase.from("agent_tasks").update({ status: "failed", note: "No result after 24 hours", finished_at: new Date().toISOString() })
      .eq("developer_id", req.developerId).eq("status", "running").lt("started_at", new Date(Date.now() - DAY).toISOString()));

    const { data, error } = await supabase.from("agent_tasks")
      .insert({ developer_id: req.developerId, agent_id: agent.id, name }).select("id").single();
    if (error?.code === "23505") {
      return res.status(409).json({ error: "This task is already running. Do not do it a second time.", code: "DUPLICATE_TASK" });
    }
    must({ error });
    res.json({ success: true, task_id: data.id });
  });

  // Finishing is allowed for a suspended agent: the record should be complete.
  app.post("/agents/:id/tasks/:taskId", limiter, requireApiKey, async (req, res) => {
    const { status, cost_usd = 0, note } = req.body || {};
    if (strayField(req, ["status", "cost_usd", "note"]) || !["done", "failed"].includes(status)) {
      return res.status(400).json({ error: "status must be done or failed" });
    }
    if (!isCost(cost_usd)) return res.status(400).json({ error: "cost_usd must be a number from 0 to 1000000" });
    if (note !== undefined && (typeof note !== "string" || note.length > 1000)) return res.status(400).json({ error: "note must be text of up to 1000 characters" });
    const agent = await ownAgent(req, res);
    if (!agent) return;
    await seen(agent.id);
    if (!isUuid(req.params.taskId)) return res.status(404).json({ error: "No running task with that id" });
    const { data: changed } = must(await supabase.from("agent_tasks")
      .update({ status, cost_usd, note: note ?? null, finished_at: new Date().toISOString() })
      .eq("id", req.params.taskId).eq("agent_id", agent.id).eq("status", "running").select("id, name"));
    if (!changed?.length) return res.status(404).json({ error: "No running task with that id" });
    if (status === "failed") fireWebhook(req.developerId, "task.failed", { agent_id: agent.id, agent_name: agent.name, task_id: changed[0].id, task: changed[0].name });
    res.json({ success: true, status });
  });

  app.get("/activity", requireApiKey, async (req, res) => {
    if (req.isDemo) return res.json({ success: true, demo: true, agents: [], tasks: [] });
    const { data: agents } = must(await supabase.from("agents").select("id, name, owner, status, last_seen_at, parent_id")
      .eq("developer_id", req.developerId).order("born_at", { ascending: false }));
    const { data: tasks } = must(await supabase.from("agent_tasks").select("id, agent_id, name, status, cost_usd, note, started_at, finished_at")
      .eq("developer_id", req.developerId).gte("started_at", new Date(Date.now() - 30 * DAY).toISOString())
      .order("started_at", { ascending: false }).limit(1000));
    const shown = await Promise.all(agents.map(async ({ last_seen_at, ...a }) => {
      const own = tasks.filter((t) => t.agent_id === a.id);
      const { data: log } = must(await supabase.from("audit_log").select("created_at").eq("agent_id", a.id)
        .order("created_at", { ascending: false }).limit(1));
      const times = [last_seen_at, log?.[0]?.created_at].filter(Boolean).map((t) => new Date(t).getTime());
      const done = own.filter((t) => t.status === "done").length;
      const failed = own.filter((t) => t.status === "failed").length;
      return { ...a, last_seen: times.length ? new Date(Math.max(...times)).toISOString() : null,
        running: own.filter((t) => t.status === "running").length, done, failed,
        success_rate: done + failed ? Math.round((100 * done) / (done + failed)) : null, cost_30d: total(own) };
    }));
    res.json({ success: true, agents: shown, tasks: tasks.slice(0, 50) });
  });

  // The owner closes a task that will never finish.
  app.post("/activity/tasks/:taskId/close", requireApiKey, async (req, res) => {
    const { data: changed } = isUuid(req.params.taskId) ? must(await supabase.from("agent_tasks")
      .update({ status: "failed", note: "Closed by the owner", finished_at: new Date().toISOString() })
      .eq("id", req.params.taskId).eq("developer_id", req.developerId).eq("status", "running").select("id")) : { data: [] };
    if (!changed?.length) return res.status(404).json({ error: "No running task with that id" });
    res.json({ success: true });
  });

  app.post("/agents/suspend-all", requireApiKey, async (req, res) => {
    const { data: stopped } = must(await supabase.from("agents").update({ status: "suspended" })
      .eq("developer_id", req.developerId).eq("status", "active").select("id"));
    for (const { id } of stopped) {
      must(await supabase.from("audit_log").insert({
        agent_id: id, developer_id: req.developerId, action_type: "SUSPEND", action_description: "All agents stopped",
        verdict: "BLOCKED", reason: "All agents stopped by the owner", flags: ["MANUALLY_SUSPENDED"],
        signature: sign(`suspend:${id}:${Date.now()}`),
      }));
    }
    res.json({ success: true, suspended: stopped.length });
  });
};
