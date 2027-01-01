// Everything the Zap steps do. No dependencies, so it can be tested without Zapier.
// Nothing here ever turns a failure into an approval: an error stops the Zap.
const API = "https://api.aivildev.com";

const addKey = (request, z, bundle) => {
  // The key goes to AIVIL and nowhere else.
  if (request.url.startsWith(`${API}/`)) request.headers.Authorization = `Bearer ${bundle.authData.apiKey}`;
  return request;
};

const call = async (z, bundle, method, path, body) => {
  const response = await z.request({ method, url: `${API}/agents/${encodeURIComponent(bundle.authData.agentId)}${path}`, body, skipThrowForStatus: true });
  const data = response.data || {};
  if (response.status >= 400) throw new z.errors.Error(data.error || `AIVIL answered ${response.status}`, data.code || "AivilError", response.status);
  return data;
};

const actionFields = [
  { key: "type", label: "Type", required: true, default: "purchase", helpText: "What kind of action, for example purchase or email." },
  { key: "amount", label: "Amount (USD)", type: "number", required: true, default: "0", helpText: "Use 0 if it costs nothing." },
  { key: "domain", label: "Domain", helpText: "Who it goes to, for example supplier.com." },
  { key: "description", label: "Description", helpText: "What the agent is about to do. AIVIL checks its topics." },
];
const actionFrom = ({ type, amount, domain, description }) => ({ type, amount: Number(amount), domain: domain || "", description: description || "" });
const approvalField = { key: "approval_id", label: "Approval ID", required: true, helpText: "From the Check Action step." };

const authentication = {
  type: "custom",
  fields: [
    { key: "apiKey", label: "Agent key", type: "password", required: true, helpText: "An agent key (aivil_agt_…) from the Connect screen. Never your admin key." },
    { key: "agentId", label: "Agent ID", type: "string", required: true, helpText: "For example AGT-XXXXXXXX." },
  ],
  test: async (z, bundle) => {
    if (!String(bundle.authData.apiKey).startsWith("aivil_agt_")) throw new z.errors.Error("Use an agent key (aivil_agt_…), not an admin key.", "AuthenticationError", 401);
    const data = await call(z, bundle, "GET", "");
    return { id: data.agent.id, name: data.agent.name };
  },
  connectionLabel: "{{name}}",
};

const checkAction = {
  key: "check_action",
  noun: "Action",
  display: { label: "Check Action", description: "Asks AIVIL before your Zap acts. Continue only if Allowed is true." },
  operation: {
    inputFields: actionFields,
    perform: async (z, bundle) => {
      const { verdict } = await call(z, bundle, "POST", "/audit", { action: actionFrom(bundle.inputData) });
      if (!verdict?.status) throw new z.errors.Error("AIVIL gave no verdict. Do not act.", "NoVerdict", 502);
      return { id: verdict.audit_id || verdict.timestamp, allowed: verdict.status === "APPROVED", status: verdict.status, reason: verdict.reason || "", approval_id: verdict.approval_id || "" };
    },
    sample: { id: "1", allowed: false, status: "ESCALATE", reason: "$60 requires human approval (threshold: $50).", approval_id: "00000000-0000-0000-0000-000000000000" },
  },
};

const getApproval = {
  key: "get_approval",
  noun: "Approval",
  display: { label: "Find Approval", description: "Looks up whether you have approved a waiting action." },
  operation: {
    inputFields: [approvalField],
    perform: async (z, bundle) => {
      const { approval } = await call(z, bundle, "GET", `/approvals/${encodeURIComponent(bundle.inputData.approval_id)}`);
      return [{ ...approval, id: approval.approval_id, approved: approval.status === "approved" }];
    },
    sample: { id: "00000000-0000-0000-0000-000000000000", status: "approved", approved: true },
  },
};

const claimApproval = {
  key: "claim_approval",
  noun: "Approval",
  display: { label: "Claim Approval", description: "Takes an approval, once, just before acting. The Zap stops if it cannot." },
  operation: {
    inputFields: [approvalField, ...actionFields],
    perform: async (z, bundle) => {
      const data = await call(z, bundle, "POST", `/approvals/${encodeURIComponent(bundle.inputData.approval_id)}/claim`, { action: actionFrom(bundle.inputData) });
      if (data.claimed !== true) throw new z.errors.Error("The approval was not claimed. Do not act.", "NotClaimed", 409);
      return { id: data.approval_id, claimed: true, claimed_at: data.claimed_at };
    },
    sample: { id: "00000000-0000-0000-0000-000000000000", claimed: true, claimed_at: "2027-01-01T12:00:00Z" },
  },
};

const reportResult = {
  key: "report_result",
  noun: "Result",
  display: { label: "Report Result", description: "Records whether the approved action was done." },
  operation: {
    inputFields: [
      approvalField,
      { key: "outcome", label: "Outcome", required: true, choices: ["executed", "failed"] },
      { key: "reference", label: "Reference", helpText: "For example an order number." },
    ],
    perform: async (z, bundle) => {
      const { approval_id, outcome, reference } = bundle.inputData;
      const data = await call(z, bundle, "POST", `/approvals/${encodeURIComponent(approval_id)}/result`, { outcome, ...(reference && { reference }) });
      return { id: approval_id, status: data.status };
    },
    sample: { id: "00000000-0000-0000-0000-000000000000", status: "reported_executed" },
  },
};

module.exports = {
  authentication,
  beforeRequest: [addKey],
  creates: { [checkAction.key]: checkAction, [claimApproval.key]: claimApproval, [reportResult.key]: reportResult },
  searches: { [getApproval.key]: getApproval },
};
