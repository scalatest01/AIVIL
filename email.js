// Transactional emails, sent through Resend.
// Without RESEND_API_KEY the server still runs and emails are skipped.
// The server does not await these functions, so they must never reject.

const { Resend } = require("resend");

const FROM = process.env.EMAIL_FROM || "AIVIL <noreply@payloai.com>";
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

// The API key is deliberately left out: it is shown once at sign-up,
// and a copy in an inbox would be easy to leak.
function sendWelcomeEmail(to, name) {
  return send(
    to,
    "Welcome to AIVIL",
    `<p>Hi ${escapeHtml(name || "there")},</p>
     <p>Your AIVIL account is ready. Keep the API key you were shown at sign-up somewhere safe.</p>
     <p><a href="${SITE}/docs">Read the docs</a> to register your first agent.</p>`
  );
}

function sendRogueAlert(to, agentName, agentId) {
  return send(
    to,
    "AIVIL alert: an agent was suspended",
    `<p>Your agent <strong>${escapeHtml(agentName)}</strong> (${escapeHtml(agentId)}) was suspended automatically because its rogue score passed the limit.</p>
     <p><a href="${SITE}/app">Open your dashboard</a> to review its activity.</p>`
  );
}

module.exports = { sendWelcomeEmail, sendRogueAlert };
