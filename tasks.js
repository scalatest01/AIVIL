// What agents are doing: tasks, their results and reported cost, when each agent
// was last heard from, and one switch that stops them all. Tasks and costs are
// what the agent reports; AIVIL does not check them.
const DAY = 24 * 60 * 60 * 1000;
const isCost = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 1000000;
const isUuid = (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
// How an agent did over the tasks of the last 30 days. Not a score: plain counts.
const performance = (own) => {
  const finished = own.filter((t) => t.status === "done" || t.status === "failed");
  const done = finished.filter((t) => t.status === "done");
  const rate = (list) => Math.round((100 * list.filter((t) => t.status === "done").length) / list.length);
  const middle = Date.now() - 15 * DAY;
  const recent = finished.filter((t) => new Date(t.started_at).getTime() >= middle);
  const before = finished.filter((t) => new Date(t.started_at).getTime() < middle);
  const change = recent.length >= 3 && before.length >= 3 ? rate(recent) - rate(before) : null;
  const minutes = done.reduce((s, t) => s + (new Date(t.finished_at) - new Date(t.started_at)) / 60000, 0);
  return {
    success_rate: finished.length ? rate(finished) : null,
    avg_minutes: done.length ? Math.round((10 * minutes) / done.length) / 10 : null,
    cost_per_done: done.length ? Math.round((10000 * total(own)) / done.length) / 10000 : null,
    trend: change === null ? null : change >= 10 ? "better" : change <= -10 ? "worse" : "same",
  };
};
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

  // A refusal if the agent may not begin work now, otherwise null.
  const mayNotStart = async (agent) => {
    if (agent.status !== "active") return { error: `The agent is ${agent.status}`, code: "AGENT_NOT_ACTIVE" };
    const limit = agent.policy?.daily_cost_limit;
    if (typeof limit !== "number") return null;
    const today = new Date().toISOString().slice(0, 10) + "T00:00:00.000Z";
    const { data: spent } = must(await supabase.from("agent_tasks").select("cost_usd")
      .eq("agent_id", agent.id).gte("started_at", today).order("cost_usd", { ascending: false }).limit(1000));
    return total(spent) >= limit ? { error: `The agent reached its daily cost limit of $${limit}`, code: "COST_LIMIT" } : null;
  };

  // The tasks with these ids, as this account's. A missing one counts as failed.
  const tasksById = async (developerId, ids) => {
    const { data } = must(await supabase.from("agent_tasks").select("id, name, status").eq("developer_id", developerId).in("id", ids));
    return ids.map((id) => data.find((t) => t.id === id) || { id, name: "a removed task", status: "failed" });
  };
  const broken = (t) => t.status === "failed" || t.status === "skipped";

  // What was waiting for a task that will not finish does not start, and so on down.
  const skipDependents = async (developerId, ids) => {
    const queue = [...ids];
    while (queue.length) {
      const id = queue.shift();
      const { data: waiting } = must(await supabase.from("agent_tasks").select("id, waits_for")
        .eq("developer_id", developerId).eq("status", "waiting").limit(1000));
      const { data: cause } = must(await supabase.from("agent_tasks").select("name").eq("id", id).single());
      for (const t of waiting.filter((w) => w.waits_for.includes(id))) {
        const { data: changed } = must(await supabase.from("agent_tasks")
          .update({ status: "skipped", note: `Did not start: "${cause?.name}" did not finish`, finished_at: new Date().toISOString() })
          .eq("id", t.id).eq("status", "waiting").select("id"));
        if (changed?.length) queue.push(t.id);
      }
    }
  };

  // Work nobody finished in a day, or started in a week, no longer blocks its name.
  const expire = async (developerId) => {
    const ended = [];
    for (const [from, to, age, note] of [["running", "failed", DAY, "No result after 24 hours"], ["waiting", "skipped", 7 * DAY, "Not started within 7 days"]]) {
      const { data } = must(await supabase.from("agent_tasks").update({ status: to, note, finished_at: new Date().toISOString() })
        .eq("developer_id", developerId).eq("status", from).lt("started_at", new Date(Date.now() - age).toISOString()).select("id"));
      ended.push(...data.map((t) => t.id));
    }
    await skipDependents(developerId, ended);
  };

  app.post("/agents/:id/heartbeat", limiter, requireApiKey, async (req, res) => {
    const agent = await ownAgent(req, res);
    if (!agent) return;
    await seen(agent.id);
    // The agent learns here that it was stopped, and should stop.
    res.json({ success: true, status: agent.status, proceed: agent.status === "active" });
  });

  app.post("/agents/:id/tasks", limiter, requireApiKey, async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
    if (strayField(req, ["name", "after"]) || !name || name.length > 200) return res.status(400).json({ error: "name must be 1 to 200 characters" });
    const after = req.body.after ?? [];
    if (!Array.isArray(after) || after.length > 10 || !after.every((id) => typeof id === "string" && isUuid(id))) {
      return res.status(400).json({ error: "after must be a list of up to 10 task ids" });
    }
    const agent = await ownAgent(req, res);
    if (!agent) return;
    await seen(agent.id);
    const refusal = await mayNotStart(agent);
    if (refusal) return res.status(403).json(refusal);
    await expire(req.developerId);

    const waitsFor = [...new Set(after.map((id) => id.toLowerCase()))];
    const before = waitsFor.length ? await tasksById(req.developerId, waitsFor) : [];
    const failed = before.find(broken);
    if (failed) return res.status(409).json({ error: `"${failed.name}" did not finish, so this task must not start`, code: "DEPENDENCY_FAILED" });
    const waitingFor = before.filter((t) => t.status !== "done").map((t) => t.name);
    const status = waitingFor.length ? "waiting" : "running";

    const { data, error } = await supabase.from("agent_tasks")
      .insert({ developer_id: req.developerId, agent_id: agent.id, name, status, ...(waitsFor.length && { waits_for: waitsFor }) }).select("id").single();
    if (error?.code === "23505") {
      return res.status(409).json({ error: "This task is already running or waiting. Do not do it a second time.", code: "DUPLICATE_TASK" });
    }
    must({ error });
    res.json({ success: true, task_id: data.id, status, proceed: status === "running", ...(waitingFor.length && { waiting_for: waitingFor }) });
  });

  // A waiting task asks whether its turn has come. Only "proceed": true means go.
  app.post("/agents/:id/tasks/:taskId/start", limiter, requireApiKey, async (req, res) => {
    const agent = await ownAgent(req, res);
    if (!agent) return;
    await seen(agent.id);
    const { data: task } = isUuid(req.params.taskId) ? must(await supabase.from("agent_tasks").select("id, status, waits_for")
      .eq("id", req.params.taskId).eq("agent_id", agent.id).single()) : { data: null };
    if (!task) return res.status(404).json({ error: "No task with that id" });
    if (task.status !== "waiting") return res.status(409).json({ error: `This task is ${task.status}. Do not start it.`, code: "NOT_WAITING" });
    const refusal = await mayNotStart(agent);
    if (refusal) return res.status(403).json(refusal);

    const before = await tasksById(req.developerId, task.waits_for);
    const failed = before.find(broken);
    if (failed) {
      await skipDependents(req.developerId, [failed.id]);
      return res.json({ success: true, status: "skipped", proceed: false });
    }
    const waitingFor = before.filter((t) => t.status !== "done").map((t) => t.name);
    if (waitingFor.length) return res.json({ success: true, status: "waiting", proceed: false, waiting_for: waitingFor });
    const { data: changed } = must(await supabase.from("agent_tasks").update({ status: "running", started_at: new Date().toISOString() })
      .eq("id", task.id).eq("status", "waiting").select("id"));
    if (!changed?.length) return res.status(409).json({ error: "This task was already started or cancelled. Do not start it.", code: "NOT_WAITING" });
    res.json({ success: true, status: "running", proceed: true });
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
    if (status === "failed") {
      await skipDependents(req.developerId, [changed[0].id]);
      fireWebhook(req.developerId, "task.failed", { agent_id: agent.id, agent_name: agent.name, task_id: changed[0].id, task: changed[0].name });
    }
    res.json({ success: true, status });
  });

  app.get("/activity", requireApiKey, async (req, res) => {
    if (req.isDemo) return res.json({ success: true, demo: true, agents: [], tasks: [] });
    const { data: agents } = must(await supabase.from("agents").select("id, name, owner, status, last_seen_at, last_audit_date, parent_id, born_at")
      .eq("developer_id", req.developerId).order("born_at", { ascending: false }));
    const { data: tasks } = must(await supabase.from("agent_tasks").select("id, agent_id, name, status, cost_usd, note, started_at, finished_at, waits_for")
      .eq("developer_id", req.developerId).gte("started_at", new Date(Date.now() - 30 * DAY).toISOString())
      .order("started_at", { ascending: false }).limit(1000));
    // One query each for the whole account, however many agents it has.
    const { data: refused } = must(await supabase.from("audit_log").select("agent_id, flags")
      .eq("developer_id", req.developerId).eq("verdict", "BLOCKED").gte("created_at", new Date(Date.now() - 7 * DAY).toISOString())
      .order("created_at", { ascending: false }).limit(1000));
    const ids = agents.filter((a) => a.parent_id).map((a) => a.id);
    // Missing until migration 014 is run; loans are then simply not shown.
    const { data: loans } = ids.length ? await supabase.from("budget_loans").select("lender_id, borrower_id, amount")
      .eq("day", new Date().toISOString().slice(0, 10)).in("borrower_id", ids) : { data: [] };
    const sum = (field, id) => (loans || []).filter((l) => l[field] === id).reduce((s, l) => s + Number(l.amount), 0);
    const shown = agents.map(({ last_seen_at, last_audit_date, born_at, ...a }) => {
      const own = tasks.filter((t) => t.agent_id === a.id);
      const times = [last_seen_at, last_audit_date].filter(Boolean).map((t) => new Date(t).getTime());
      const done = own.filter((t) => t.status === "done").length;
      const failed = own.filter((t) => t.status === "failed").length;
      const how = performance(own);
      const last = times.length ? Math.max(...times) : null;
      const overBudget = refused.filter((r) => r.agent_id === a.id && r.flags?.includes("EXCEEDS_DAILY_LIMIT")).length;
      const suggestions = a.status !== "active" ? [] : [
        done + failed >= 4 && failed >= done && "At least half of its tasks fail. Check it before giving it more work.",
        how.trend === "worse" && "It is doing worse than in the 15 days before. Look at its recent failed tasks.",
        overBudget >= 3 && `Refused ${overBudget} times this week for its daily budget. Raise it${a.parent_id ? ", or let its parent share" : ""}.`,
        a.parent_id && Date.now() - (last ?? new Date(born_at).getTime()) > 7 * DAY && "Not heard from in 7 days. Stop it to give its budget back.",
      ].filter(Boolean);
      return { ...a, suggestions, borrowed_today: sum("borrower_id", a.id), lent_today: sum("lender_id", a.id),
        last_seen: last ? new Date(last).toISOString() : null,
        running: own.filter((t) => t.status === "running").length, waiting: own.filter((t) => t.status === "waiting").length,
        done, failed, cost_30d: total(own), ...how };
    });
    const list = tasks.slice(0, 50).map(({ waits_for, ...t }) => ({ ...t, after: (waits_for || []).map((id) => {
      const before = tasks.find((x) => x.id === id);
      return before ? { name: before.name, status: before.status } : { name: "an older task", status: null };
    }) }));
    res.json({ success: true, agents: shown, tasks: list });
  });

  // The owner closes a task that will never finish, or cancels a waiting one.
  app.post("/activity/tasks/:taskId/close", requireApiKey, async (req, res) => {
    let closed = false;
    for (const [from, to, note] of [["running", "failed", "Closed by the owner"], ["waiting", "skipped", "Cancelled by the owner"]]) {
      if (closed || !isUuid(req.params.taskId)) break;
      const { data } = must(await supabase.from("agent_tasks").update({ status: to, note, finished_at: new Date().toISOString() })
        .eq("id", req.params.taskId).eq("developer_id", req.developerId).eq("status", from).select("id"));
      closed = !!data?.length;
    }
    if (!closed) return res.status(404).json({ error: "No running or waiting task with that id" });
    await skipDependents(req.developerId, [req.params.taskId.toLowerCase()]);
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
