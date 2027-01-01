// Privacy, terms, known limitations and beta onboarding.
// Every statement here describes what the code does today. Change the code, change the page.
const C = { bg: "#04060c", border: "#151f30", gold: "#c9a84c", text: "#c9d4e8", dim: "#7a8aaa" };
const mono = "'JetBrains Mono',monospace";
const SUPPORT = "support@aivildev.com";

const mail = <a href={`mailto:${SUPPORT}`} style={{ color: C.gold }}>{SUPPORT}</a>;

const OPERATOR = "AIVIL is run by Utkarsh Tripathi, Berlin, Germany.";
const UPDATED = "Last updated 29 December 2026.";

const PAGES = {
  privacy: {
    title: "Privacy",
    note: UPDATED,
    sections: [
      ["Who is responsible", [
        OPERATOR,
        <>Contact for anything about your data: {mail}.</>,
      ]],
      ["What we store", [
        "Account: email address, name, company and plan. Supabase Auth checks and stores your password; our API passes it on and does not keep it.",
        "Keys: a hash and short prefix of each API key, its name and when it was last used.",
        "Agents: the name, role, owner, purpose, jurisdiction, policy and spending totals you give or that follow from your requests.",
        "Decisions: for each audited action its type, domain, amount, description, verdict and reason, and the history of approval requests.",
        "Webhooks: the address you set.",
        "Your IP address is used to limit how often requests can be made. Our hosting providers may also record it in their logs.",
        "The dashboard keeps your key in your browser tab's storage until you sign out or close the tab.",
      ]],
      ["Why we use it, and on what basis", [
        "To provide the service you signed up for, including the emails it sends (GDPR Article 6(1)(b)).",
        "To keep the service secure and prevent abuse, which is our legitimate interest (Article 6(1)(f)).",
        "To answer you when you write to us (Article 6(1)(b) and (f)).",
      ]],
      ["Do not send sensitive data", [
        "Action descriptions and agent fields are stored as you send them. Do not put personal, health, payment or other sensitive data in them.",
      ]],
      ["What is public", [
        "Anyone who has an agent's ID can see its name, role, owner, jurisdiction, status, trust score, creation date and public key. Do not put a person's name in these fields unless it may be public.",
      ]],
      ["Services that handle data", [
        "Supabase (database and sign-in), Hetzner (API server), Vercel (website), Resend (email), ImprovMX (forwards mail sent to us).",
        "Google Fonts serves the fonts, so your browser contacts Google.",
        "If you set a webhook, event data is sent to your address.",
        "Some of these companies are based in the United States, so data may be processed outside the European Union.",
      ]],
      ["Email we send", [
        "Password links, a notice when an action is waiting for your approval, alerts when an agent is suspended for repeated violations, and a summary of the previous day's activity.",
      ]],
      ["Keeping and deleting", [
        "Account, agent and decision records are kept until you ask us to delete them or we close the service.",
        "There is no self-service account deletion, and the decision log cannot be edited through the service. Email us and we delete by hand.",
      ]],
      ["Your rights", [
        "You can ask for a copy of your data, to have it corrected or deleted, to restrict or object to its use, and to receive it in a portable form.",
        <>Email {mail}. We answer within one month.</>,
        "You can also complain to a data protection authority, for example the Berlin Commissioner for Data Protection and Freedom of Information.",
      ]],
    ],
  },
  terms: {
    title: "Terms of use",
    note: UPDATED,
    sections: [
      ["Who provides the service", [
        OPERATOR,
        "By creating an account or using a key you accept these terms. You must be at least 18.",
      ]],
      ["The service", [
        "AIVIL answers whether an action your agent describes is allowed by the policy you set, and records that answer.",
        "It is a beta, free during early access, with up to 5 agents and 1,000 audits per month. There is no paid plan, service level or uptime promise.",
        "It may change, have errors or be unavailable.",
      ]],
      ["What stays your responsibility", [
        "Your code must ask before acting and must obey the answer. AIVIL cannot stop an agent that does not ask.",
        "Keep your keys secret and give agents agent keys, never your admin key.",
        "You are responsible for what your agents do and for keeping your own records and backups.",
        "AIVIL is not a compliance certification or legal advice.",
      ]],
      ["Acceptable use", [
        "Do not use AIVIL for unlawful purposes, try to access other people's data, disrupt the service or get around its limits.",
        "Do not send personal, health, payment or other sensitive data in actions or agent fields.",
      ]],
      ["Liability", [
        "We are fully liable for intent and gross negligence, for injury to life, body or health, and wherever the law requires it.",
        "For slight negligence we are liable only for breach of an essential duty of this contract, and only for the damage that is typical and foreseeable.",
        "Otherwise our liability is excluded.",
      ]],
      ["Ending and changes", [
        "You can stop using AIVIL at any time and ask us to delete your account.",
        "We may suspend an account that breaks these terms. We may end the beta, with reasonable notice where we can.",
        "If we change these terms we will update this page and, for important changes, email account holders.",
      ]],
      ["Law", [
        "German law applies. If you are a consumer, the protections of the law where you live still apply.",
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
        "enforcement_mode and max_requests_per_hour are stored but not enforced per agent.",
        "An action type or website outside an agent's allowed lists waits for a person. Both are what the agent says they are.",
        "The credit score starts at 70. A block costs 5, a rejected request 3; an approved payment earns 1 (three a day) and a person's approval 1. Below 40 an agent cannot spend without a person; a block below 20 suspends it.",
        "The score belongs to one agent, not to its owner: a new agent starts at 70.",
        "Agent signatures are optional. Any holder of a key can send a request, and signatures are not checked for replay.",
      ]],
      ["Records", [
        "The decision log is append-only, not tamper-proof: the database administrator could change it, and entries are not hash-chained.",
        "Refusals for suspended or retired agents, failed signatures, rejected input, wrong keys, rate limits and demo checks are not logged.",
      ]],
      ["SDKs", [
        "Use npm aivil 3.0.0 or later and PyPI aivil-python 2.0.0 or later. Older versions can report an approval without any check when a fallback setting is changed.",
        "Human approval needs npm aivil 3.0.0 or later, PyPI aivil-python 2.1.0 or later, the REST API or MCP.",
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
    <div className="info-links" style={{ display: "flex", gap: 16, flexWrap: "wrap", fontFamily: mono, fontSize: 11 }}>
      {INFO_LINKS.map(([href, label]) => <a key={href} href={href} style={{ color, textDecoration: "none" }}>{label}</a>)}
    </div>
  );
}

export default function InfoPage({ page }) {
  const { title, note, sections } = PAGES[page];
  return (
    <div style={{ background: C.bg, minHeight: "100vh", color: C.text, fontFamily: "system-ui,sans-serif" }}>
      <main style={{ maxWidth: 720, margin: "0 auto", padding: "40px 20px 60px", lineHeight: 1.7 }}>
        <a href="/" style={{ color: C.gold, letterSpacing: 3, textDecoration: "none" }}>AIVIL</a>
        <h1 style={{ fontSize: 28, margin: "28px 0 16px" }}>{title}</h1>
        {note && <p style={{ color: C.dim, fontSize: 13 }}>{note}</p>}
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
