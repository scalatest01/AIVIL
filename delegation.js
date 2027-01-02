// An agent may hand part of its work to a helper agent. A helper is never allowed
// more than its parent: its rules start from the parent's and can only tighten,
// and its daily budget is taken out of the parent's.
const LISTS = ["allowed_actions", "allowed_domains", "allowed_topics"]; // empty means "anything"
const BLOCKS = ["blocked_topics", "restricted_domains"];

const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
// Is everything "item" covers also covered by "by"?
const covered = (field, item, by) => by.some((p) => same(p, item) ||
  (field === "allowed_domains" && p.startsWith("*.") && item.toLowerCase().endsWith(p.slice(1).toLowerCase())));
const least = (a, b) => (typeof a !== "number" ? b : typeof b !== "number" ? a : Math.min(a, b));

// The parent's rules, tightened by what was asked for.
const tighten = (parent, asked) => {
  const policy = { ...parent, version: "v1.0", spending_limit: asked.spending_limit };
  policy.requires_human_signoff_over = least(parent.requires_human_signoff_over ?? 50, asked.requires_human_signoff_over);
  for (const field of BLOCKS) policy[field] = [...new Set([...(parent[field] || []), ...(asked[field] || [])])];
  for (const field of LISTS) {
    const mine = asked[field] || [], theirs = parent[field] || [];
    policy[field] = !mine.length ? theirs : !theirs.length ? mine : mine.filter((x) => covered(field, x, theirs));
  }
  policy.rogue_detection = parent.rogue_detection === "manual" ? asked.rogue_detection ?? "manual" : "automatic";
  for (const field of ["max_requests_per_hour", "daily_cost_limit"]) {
    const value = least(parent[field], asked[field]);
    if (value !== undefined) policy[field] = value;
  }
  policy.can_delegate = parent.can_delegate === true && asked.can_delegate === true;
  return policy;
};

// What in "asked" would give a helper more than its parent allows, or null.
// whole: "asked" is a helper's complete rules, not additions to the parent's.
const exceeds = (parent, asked, whole = false) => {
  for (const field of LISTS) {
    const mine = asked[field], theirs = parent[field] || [];
    if (mine === undefined || !theirs.length) continue;
    // A parent's list cannot be widened, and emptying it would allow anything.
    if (!mine.length) return `${field} cannot be empty: the parent limits it`;
    const outside = mine.filter((x) => !covered(field, x, theirs));
    if (outside.length) return `${field} includes what the parent does not allow: ${outside.join(", ").slice(0, 200)}`;
  }
  for (const field of BLOCKS) {
    if (whole && (parent[field] || []).some((p) => !(asked[field] || []).some((x) => same(x, p)))) return `${field} must keep everything the parent blocks`;
  }
  if (asked.requires_human_signoff_over > (parent.requires_human_signoff_over ?? 50)) return "requires_human_signoff_over is higher than the parent's";
  if (asked.rogue_detection === "manual" && parent.rogue_detection !== "manual") return "rogue_detection cannot be weaker than the parent's";
  if (asked.can_delegate === true && parent.can_delegate !== true) return "the parent may not delegate";
  if (asked.daily_cost_limit > (parent.daily_cost_limit ?? Infinity)) return "daily_cost_limit is higher than the parent's";
  return null;
};

module.exports = (app, deps) => {
  const { supabase, must, requireApiKey, limiter, policyError, planLimit, generateAgentId, realHash, generateApiKey, newPublicKey, validStr } = deps;

  app.post("/agents/:id/delegate", limiter, requireApiKey, async (req, res) => {
    const bad = (error) => res.status(400).json({ error });
    const { name, role, purpose, policy: asked = {} } = req.body || {};
    const stray = Object.keys(req.body || {}).find((k) => !["name", "role", "purpose", "policy"].includes(k));
    if (stray !== undefined) return bad(`Unexpected field: ${stray.slice(0, 50)}`);
    if (!validStr(name, 100) || !validStr(role, 100)) return bad("name and role must be 1 to 100 characters");
    if (purpose !== undefined && !(typeof purpose === "string" && purpose.length <= 1000)) return bad("purpose must be under 1000 characters");
    const invalid = policyError(asked);
    if (invalid) return bad(invalid);
    if (asked.spending_limit === undefined) return bad("policy.spending_limit is required: the daily budget the helper takes from the parent");

    const { data: parent } = must(await supabase.from("agents").select("*").eq("id", req.params.id).eq("developer_id", req.developerId).single());
    if (!parent) return res.status(404).json({ error: "Agent not found" });
    // The owner says which agents may do this. Without it an agent key cannot.
    if (parent.policy?.can_delegate !== true) return res.status(403).json({ error: "The owner has not allowed this agent to delegate", code: "DELEGATION_NOT_ALLOWED" });
    const tooMuch = exceeds(parent.policy, asked);
    if (tooMuch) return res.status(403).json({ error: tooMuch, code: "MORE_THAN_PARENT" });

    const limit = planLimit(req.developer);
    if (limit !== Infinity) {
      const { count } = must(await supabase.from("agents").select("id", { count: "exact", head: true }).eq("developer_id", req.developerId));
      if (count >= limit) return res.status(403).json({ error: `Agent limit reached (${limit})` });
    }

    const id = await generateAgentId();
    const did = `did:aivil:${id}`;
    const policy = tighten(parent.policy, asked);
    const child = { id, did, name, role, purpose: purpose ?? null, policy, public_key: newPublicKey(),
      birth_hash: await realHash({ agentId: id, did, name, role, owner: parent.owner, bornAt: new Date().toISOString() }) };
    const { data, error } = await supabase.rpc("delegate_agent", {
      p_developer_id: req.developerId, p_parent_id: parent.id, p_parent_policy: parent.policy, p_child: child, p_limit: policy.spending_limit,
    });
    must({ error });
    if (data.result === "no_budget") return res.status(403).json({ error: `The parent has only $${data.available} left to give today`, code: "NO_BUDGET" });
    if (data.result === "too_deep") return res.status(403).json({ error: "Helpers can be at most three levels deep", code: "TOO_DEEP" });
    if (data.result !== "ok") return res.status(409).json({ error: "The parent agent changed. Try again.", code: data.result.toUpperCase() });

    must(await supabase.from("policy_history").insert({ agent_id: id, version: policy.version, policy, changed_by: req.developerId, change_reason: `Delegated by ${parent.id}` }));
    const { key, hash, prefix } = generateApiKey("agent");
    must(await supabase.from("api_keys").insert({ developer_id: req.developerId, agent_id: id, scope: "agent", name: `Helper of ${parent.id}`, key_hash: hash, key_prefix: prefix }).select("id").single());
    res.json({ success: true, agent: { id, did, name, role, parent_id: parent.id, policy }, api_key: key, parent_remaining_limit: data.remaining,
      warning: "Store this key now. It is shown only once." });
  });
};
Object.assign(module.exports, { tighten, exceeds });
