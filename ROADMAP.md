# AIVIL Roadmap

## ✅ v1.0.0 — Foundation (Shipped)
- [x] Agent registry — IDs, optional developer-supplied public keys, DID documents, registration hashes
- [x] Policy engine — spending limits, domain restrictions, topic filtering
- [x] Audit trail — HMAC-signed verdicts, append-only log
- [x] REST API — full CRUD for agents, audits, policies
- [x] npm SDK — timeout, retry and a fallback that never approves (3.0.0, not yet published)
- [x] Dashboard — live feed, agent management, security screen
- [x] MCP server — Claude integration without the SDK
- [x] Rogue detection — trust scores, auto-suspend

## 🚧 v1.1.0 — Integrations (Next)
- [ ] LangGraph integration guide + template
- [ ] CrewAI integration guide + template
- [ ] AutoGen integration guide + template
- [ ] Python SDK: publish 2.0.0, then add the approval methods
- [ ] Webhooks UI in dashboard

## 📋 v1.2.0 — Enterprise
- [ ] Self-hosting option (Docker)
- [ ] SOC2 audit readiness documentation
- [ ] GDPR compliance documentation
- [ ] Team accounts (multiple developers per org)
- [ ] Custom jurisdiction support

## 🔮 v2.0.0 — Decentralized
- [ ] Optional on-chain anchoring for audit records
- [ ] IPFS storage for birth certificates
- [ ] Cross-registry agent verification
- [ ] Public agent reputation scores

## Ideas We're Considering
- Agent-to-agent trust verification
- Automated policy suggestions based on agent behavior
- Real-time spending alerts via SMS/Slack
- Audit log export (CSV, JSON, PDF)

---

Have an idea? Open an issue: https://github.com/scalatest01/AIVIL/issues
