// Company rules: one set that every agent of an account must obey, and a daily
// total they share. They only ever tighten an agent's own rules.
const LISTS = ["blocked_topics", "restricted_domains"];
const NUMBERS = ["requires_human_signoff_over", "daily_spending_limit"];
const NONE = { blocked_topics: [], restricted_domains: [], requires_human_signoff_over: null, daily_spending_limit: null };
const num = (v) => (v === null || v === undefined ? null : Number(v));

module.exports = ({ supabase, must }) => {
  const read = async (developerId) => {
    const { data } = must(await supabase.from("account_rules").select("*").eq("developer_id", developerId).limit(1));
    const row = data?.[0] || NONE;
    return { blocked_topics: row.blocked_topics, restricted_domains: row.restricted_domains,
      requires_human_signoff_over: num(row.requires_human_signoff_over), daily_spending_limit: num(row.daily_spending_limit) };
  };
  const spentToday = async (developerId) => {
    const { data } = must(await supabase.from("account_spend").select("spent").eq("developer_id", developerId)
      .eq("day", new Date().toISOString().slice(0, 10)).limit(1));
    return Number(data?.[0]?.spent || 0);
  };
  // The agent's policy with the company's blocks added, for judging an action.
  const addBlocks = (policy, rules) => ({ ...policy,
    ...Object.fromEntries(LISTS.map((f) => [f, [...(policy[f] || []), ...rules[f]]])) });
  // A message if this amount does not fit into what the company has left today.
  const overTotal = async (developerId, rules, amount) => {
    const cap = rules.daily_spending_limit;
    if (cap === null || !(amount > 0)) return null;
    const spent = await spentToday(developerId);
    return spent + amount > cap + 1e-9 ? `This $${amount} action would take all agents together over the company's daily limit of $${cap}.` : null;
  };

  const routes = (app, { requireApiKey, policyError }) => {
    app.get("/account/rules", requireApiKey, async (req, res) => {
      if (req.isDemo) return res.json({ success: true, demo: true, rules: NONE, spent_today: 0 });
      res.json({ success: true, rules: await read(req.developerId), spent_today: await spentToday(req.developerId) });
    });

    // Replaces the whole set. Left out or null means no rule.
    app.post("/account/rules", requireApiKey, async (req, res) => {
      const bad = (error) => res.status(400).json({ error });
      if (req.isDemo) return bad("The demo has no company rules");
      const body = req.body || {};
      const stray = Object.keys(body).find((k) => !LISTS.includes(k) && !NUMBERS.includes(k));
      if (stray !== undefined) return bad(`Unexpected field: ${stray.slice(0, 50)}`);
      const row = { developer_id: req.developerId, updated_at: new Date().toISOString() };
      for (const f of LISTS) {
        row[f] = body[f] ?? [];
        const invalid = policyError({ [f]: row[f] });
        if (invalid) return bad(invalid);
      }
      for (const f of NUMBERS) {
        row[f] = body[f] ?? null;
        if (row[f] !== null && !(typeof row[f] === "number" && row[f] >= 0 && row[f] <= 1000000000)) return bad(`${f} must be a number from 0 to 1000000000`);
      }
      const { data: changed } = must(await supabase.from("account_rules").update(row).eq("developer_id", req.developerId).select("developer_id"));
      if (!changed?.length) must(await supabase.from("account_rules").insert(row));
      res.json({ success: true, rules: await read(req.developerId) });
    });
  };

  return { read, addBlocks, overTotal, routes };
};
