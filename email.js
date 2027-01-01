// Transactional emails, sent through Resend.
// Without RESEND_API_KEY the server still runs and emails are skipped.
// The server does not await these functions, so they must never reject.

const { Resend } = require("resend");

const FROM = process.env.EMAIL_FROM || "AIVIL <noreply@aivildev.com>";
const SITE = process.env.REGISTRY_URL || "https://aivildev.com";

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;

const escapeHtml = (value) =>
  String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));

async function send(to, subject, html) {
  if (!resend) {
    console.warn(`Email skipped (RESEND_API_KEY not set): ${subject}`);
    return false;
  }
  try {
    const { error } = await resend.emails.send({ from: FROM, to, subject, html });
    if (error) throw new Error(error.message);
    return true;
  } catch (e) {
    console.error("Email failed:", e.message);
    return false;
  }
}

function sendRogueAlert(to, agentName, agentId) {
  return send(
    to,
    "AIVIL alert: an agent was suspended",
    `<p>Your agent <strong>${escapeHtml(agentName)}</strong> (${escapeHtml(agentId)}) was suspended automatically because too many of its requests were blocked.</p>
     <p><a href="${SITE}/app">Open your dashboard</a> to review its activity.</p>`
  );
}

// One notice per account in ten minutes: an agent that keeps asking must not fill
// the owner's inbox or use up the mail quota. Kept in memory, so a restart forgets.
// Nothing the agent wrote goes into the message, only the owner's name for it.
const APPROVAL_GAP_MS = 10 * 60 * 1000;
const lastApprovalNotice = new Map();

function sendApprovalNotice(accountId, to, agentName, amount) {
  const now = Date.now();
  if (now - (lastApprovalNotice.get(accountId) || 0) < APPROVAL_GAP_MS) return Promise.resolve(false);
  lastApprovalNotice.set(accountId, now);
  return send(
    to,
    "AIVIL: an action is waiting for your approval",
    `<p>Your agent <strong>${escapeHtml(agentName)}</strong> asked to do something that needs your approval (amount: $${escapeHtml(amount)}).</p>
     <p><a href="${SITE}/app">Open your dashboard</a> and choose Approvals. The request expires if nobody decides.</p>
     <p>You get at most one of these emails every ten minutes, so check Approvals for others.</p>`
  );
}

module.exports = { sendRogueAlert, sendApprovalNotice };
