// Work outside what the owner listed, or by an agent blocked often lately, waits
// for a person. Nothing here approves anything.
const RECENT = 20;    // decisions looked at
const TOO_MANY = 5;   // blocked among them

const outsideScope = (policy, action, amount, domainMatches) => {
  const held = [];
  const types = (policy.allowed_actions || []).map((t) => t.trim().toLowerCase());
  if (types.length && !types.includes(String(action.type || "").trim().toLowerCase())) {
    held.push({ flag: "OUTSIDE_ALLOWED_ACTIONS", warning: "This kind of action is not on this agent's allowed list." });
  }
  const sites = policy.allowed_domains || [];
  // Money with no website named cannot be checked against the list.
  if (sites.length && (action.domain || amount > 0) && !sites.some((p) => domainMatches(p, action.domain))) {
    held.push({ flag: "OUTSIDE_ALLOWED_DOMAINS", warning: "This website is not on this agent's allowed list." });
  }
  return held;
};

// recent: the verdicts of the agent's last decisions.
const poorRecord = (recent) => {
  const blocked = recent.filter((v) => v === "BLOCKED").length;
  return blocked < TOO_MANY ? [] : [{ flag: "POOR_RECENT_RECORD",
    warning: `This agent was blocked ${blocked} times in its last ${recent.length} requests, so it cannot spend without a person for now.` }];
};

module.exports = { outsideScope, poorRecord, RECENT };
