// Work outside what the owner listed, or by an agent with a low credit score,
// waits for a person. Nothing here approves anything.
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

// The ranks, best first. The dashboard shows the same table (src/rank.js).
const RANKS = [[80, "Trusted"], [60, "Good standing"], [40, "Warning"], [20, "Restricted"], [0, "Suspension level"]];
const rankOf = (score) => RANKS.find(([from]) => score >= from)?.[1] ?? "Suspension level";

// Below 40 an agent cannot spend without a person.
const lowScore = (score, amount) => (amount > 0 && score < 40 ? [{ flag: "LOW_CREDIT_SCORE",
  warning: `This agent's credit score is ${score} (restricted), so it cannot spend without a person.` }] : []);

// Words that suspend an agent at once. Whole words only: a suspension is serious.
const extremeAct = (text) => /\b(porn|pornography|piracy|impersonate|impersonation)\b/i.test(String(text || ""));

module.exports = { outsideScope, lowScore, rankOf, extremeAct };
