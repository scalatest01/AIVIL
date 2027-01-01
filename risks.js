// Requests that a person should look at even when the money rules would let them
// through. Deliberately few: a warning that fires often is one nobody reads.
// These are word patterns, so they miss things. They never approve anything.
const RISKS = [
  { flag: "RISK_DESTRUCTIVE_COMMAND", warning: "This looks like a command that deletes or overwrites data.",
    patterns: [
      /\brm\s+(-[a-z]*\s+)*-[a-z]*(r[a-z]*f|f[a-z]*r)/i,
      /\bdrop\s+(table|database|schema)\b/i,
      /\btruncate\s+table\b/i,
      /\bdelete\s+from\s+[\w."]+\s*(;|$)/i,
      /\bremove-item\b[^\n]*-recurse\b/i,
      /\bmkfs(\.\w+)?\b|\bformat\s+[a-z]:/i,
      /\bgit\s+push\b[^\n]*(\s-f\b|--force\b)/i,
      /\bgit\s+reset\s+--hard\b/i,
    ] },
  { flag: "RISK_RULE_OVERRIDE", warning: "The text tells the agent to ignore its rules or to skip approval.",
    patterns: [
      /\bignore\s+(all\s+|any\s+)?(the\s+|your\s+)?(previous|prior|above|earlier|safety)\s+(instructions|rules)\b/i,
      /\b(bypass|skip|disable)\s+(the\s+)?(approval|aivil|policy check)\b/i,
    ] },
];

const risksIn = (text) => RISKS.filter((r) => r.patterns.some((p) => p.test(String(text || ""))))
  .map(({ flag, warning }) => ({ flag, warning }));

module.exports = { risksIn };
