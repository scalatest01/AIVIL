// Privacy, terms, known limitations and beta onboarding.
// Every statement here describes what the code does today. Change the code, change the page.
const C = { bg: "#04060c", border: "#151f30", gold: "#c9a84c", text: "#c9d4e8", dim: "#7a8aaa" };
const mono = "'JetBrains Mono',monospace";
const SUPPORT = "support@aivildev.com";

const mail = <a href={`mailto:${SUPPORT}`} style={{ color: C.gold }}>{SUPPORT}</a>;

const PAGES = {
  privacy: {
    title: "Privacy",
    draft: "This page describes what AIVIL stores and which services handle it. It is not yet a complete privacy policy: it has not been reviewed by a lawyer.",
    sections: [
      ["What we store", [
        "Account: email address, name, company and plan. Passwords are handled by Supabase Auth.",
        "Keys: a hash and short prefix of each API key, its name and when it was last used.",
        "Agents: the name, role, owner, purpose, jurisdiction, policy and spending totals you give or that follow from your requests.",
        "Decisions: for each audited action its type, domain, amount, description, verdict and reason, and the history of approval requests.",
        "Webhooks: the address you set.",
      ]],
      ["Do not send sensitive data", [
        "Action descriptions and agent fields are stored as you send them. Do not put personal, health, payment or other sensitive data in them.",
      ]],
      ["What is public", [
        "Anyone who has an agent's ID can see its name, role, owner, jurisdiction, status, trust score, creation date and public key.",
      ]],
      ["Services that handle data", [
        "Supabase (database and sign-in), Hetzner (API server), Vercel (website), Resend (email), ImprovMX (forwards mail sent to us).",
        "Google Analytics runs on the home, pricing, docs and public agent pages, not on the dashboard, sign-up or password pages. It is sent the page address without its query or fragment.",
        "Google Fonts serves the fonts, so your browser contacts Google.",
        "If you set a webhook, event data is sent to your address.",
      ]],
      ["Email we send", [
        "Password links, alerts when an agent is suspended for repeated violations, and a summary of the previous day's activity.",
      ]],
      ["Keeping and deleting", [
        "Records are kept until deleted by us. There is no self-service account deletion, and the decision log cannot be edited through the service.",
        <>To ask about your data or ask for it to be deleted, email {mail}.</>,
      ]],
    ],
  },
  terms: {
    title: "Terms of use",
    draft: "Terms of use are not yet written. What follows is a plain description of the service, not a contract.",
    sections: [
      ["The service", [
        "AIVIL answers whether an action your agent describes is allowed by the policy you set, and records that answer.",
        "It is free during early access. There is no paid plan, service level or uptime promise.",
      ]],
      ["What stays your responsibility", [
        "Your code must ask before acting and must obey the answer. AIVIL cannot stop an agent that does not ask.",
        "Keep your keys secret and give agents agent keys, never your admin key.",
        "AIVIL is not a compliance certification or legal advice.",
      ]],
      ["Contact", [<>Email {mail}.</>]],
    ],
  },
  limitations: {
    title: "Known limitations",
    sections: [
      ["Enforcement", [
        "AIVIL checks only what it is asked about, using what the agent sends. It does not perform, intercept or confirm actions.",
        "Topic rules match words in the description, not meaning.",
        "enforcement_mode, max_requests_per_hour and allowed_actions are stored but not enforced per agent.",
        "Agent signatures are optional. Any holder of a key can send a request, and signatures are not checked for replay.",
      ]],
      ["Records", [
        "The decision log is append-only, not tamper-proof: the database administrator could change it, and entries are not hash-chained.",
        "Refusals for suspended or retired agents, failed signatures, rejected input, wrong keys, rate limits and demo checks are not logged.",
      ]],
      ["SDKs", [
        "The npm package aivil 2.3.2 and the PyPI package aivil-python 1.0.0 are older than the server. With a non-default fallback setting they can report an approval when AIVIL cannot be reached. Leave the fallback at its default.",
        "Neither published package can request, claim or report a human approval. Use the REST API or MCP.",
      ]],
      ["Service", [
        "One API server, no uptime promise and no status page.",
        "No self-service account deletion or data export.",
        "No payments, teams or paid plans.",
      ]],
    ],
  },
  beta: {
    title: "Getting started in the beta",
    sections: [
      ["1. Create your account", [
        <><a href="/signup#register" style={{ color: C.gold }}>Sign up</a>, then open the emailed link to set a password. Check your spam folder.</>,
        <>Sign in to the <a href="/app" style={{ color: C.gold }}>dashboard</a> and create an admin key under Settings. It is shown once.</>,
      ]],
      ["2. Register an agent", [
        "Set a daily spending limit and the amount from which a person must approve. Start small.",
        "Create an agent key for it. That is the only key the agent gets.",
      ]],
      ["3. Ask before acting", [
        <>Use the REST API or MCP server, described in the <a href="/docs" style={{ color: C.gold }}>docs</a>.</>,
        "Act only when the status is exactly APPROVED.",
      ]],
      ["4. Try the three answers with harmless actions", [
        "A small amount should be APPROVED, an amount at your sign-off threshold ESCALATE, and one over the daily limit BLOCKED.",
        "Approve the escalated one in the dashboard, then have the agent claim it and report the result.",
      ]],
      ["Ground rules for the beta", [
        "No real payments or consequential actions, and no personal or sensitive data.",
        <>Read the <a href="/limitations" style={{ color: C.gold }}>known limitations</a> first.</>,
        <>Report problems to {mail} with the agent ID, the time and what you expected. Never send a key.</>,
      ]],
    ],
  },
};

export const INFO_LINKS = [["/beta", "Get started"], ["/limitations", "Limitations"], ["/privacy", "Privacy"], ["/terms", "Terms"]];

export function InfoLinks({ color = C.dim }) {
  return (
    <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontFamily: mono, fontSize: 11 }}>
      {INFO_LINKS.map(([href, label]) => <a key={href} href={href} style={{ color, textDecoration: "none" }}>{label}</a>)}
    </div>
  );
}

export default function InfoPage({ page }) {
  const { title, draft, sections } = PAGES[page];
  return (
    <div style={{ background: C.bg, minHeight: "100vh", color: C.text, fontFamily: "system-ui,sans-serif" }}>
      <main style={{ maxWidth: 720, margin: "0 auto", padding: "40px 20px 60px", lineHeight: 1.7 }}>
        <a href="/" style={{ color: C.gold, letterSpacing: 3, textDecoration: "none" }}>AIVIL</a>
        <h1 style={{ fontSize: 28, margin: "28px 0 16px" }}>{title}</h1>
        {draft && <p role="note" style={{ border: `1px solid ${C.gold}`, borderRadius: 6, padding: "12px 16px" }}><b>Draft.</b> {draft}</p>}
        {sections.map(([heading, items]) => (
          <section key={heading}>
            <h2 style={{ fontSize: 16, color: C.gold, margin: "28px 0 8px" }}>{heading}</h2>
            <ul style={{ paddingLeft: 20, color: C.dim }}>{items.map((item, i) => <li key={i}>{item}</li>)}</ul>
          </section>
        ))}
        <div style={{ borderTop: `1px solid ${C.border}`, marginTop: 40, paddingTop: 16 }}><InfoLinks /></div>
      </main>
    </div>
  );
}
