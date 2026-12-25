// H2: a restricted domain is restricted however it is written.
// H3: signing is optional, but a signature that is sent must check out.
const { webcrypto } = require("crypto");
const { boot, rows, assert } = require("../helpers");

const withAgent = (fn, extra = {}, policy = { spending_limit: 100, requires_human_signoff_over: 50, rogue_detection: "manual" }) => async () => {
  const s = await boot();
  try {
    const admin = await s.signUp();
    const id = await s.newAgent(admin, { policy, ...extra });
    const audit = async (action) => {
      const r = await s.call("POST", `/agents/${id}/audit`, { key: admin, body: { action: { type: "search", ...action } } });
      assert.equal(r.status, 200, r.text);
      return r.body.verdict;
    };
    await fn({ s, id, audit });
  } finally { s.stop(); }
};

const check = async (audit, domains, status, flag) => {
  for (const domain of domains) {
    const v = await audit({ domain });
    assert.equal(v.status, status, `${JSON.stringify(domain)}: ${v.status} ${v.reason}`);
    if (flag) assert.deepEqual(v.flags, [flag], JSON.stringify(domain));
  }
};

const rules = { spending_limit: 100, requires_human_signoff_over: 50, rogue_detection: "manual", restricted_domains: ["*.gambling", "evil.com"] };

module.exports = [
  ["a restricted domain is blocked in any case, with dots, ports, paths or URL parts", withAgent(async ({ audit }) => {
    await check(audit, [
      "casino.gambling", "CASINO.GAMBLING", "Evil.COM", "casino.gambling.", "evil.com..", "casino.gambling:443", "evil.com:8080",
      "casino.gambling/buy", "evil.com/a/b?c=1#d", "https://evil.com", "HTTPS://EVIL.COM:443/pay", "ftp://Evil.com/x",
      "//evil.com", "user:pw@evil.com", "good.com@evil.com", "evil.com\\@good.com", " evil.com ", "evil%2Ecom", "ｅｖｉｌ.com", "evil。com",
      "http:/evil.com", "https:/evil.com", "https:evil.com", "http:\\\\evil.com", "http:\\/evil.com", "ht\ttp://evil.com", "http\n://evil.com", "ftp:/evil.com", "evil.com:/path",
    ], "BLOCKED", "RESTRICTED_DOMAIN");
  }, {}, rules)],

  ["a domain that cannot be read is blocked while domain rules exist", withAgent(async ({ audit }) => {
    await check(audit, ["evil.com a.com", "evil.com,good.com", "evil.com;good.com", "gopher:/evil.com", "blob:https://evil.com", "http://http://evil.com", "evil.com://good.com", "evil..com", "   ", "."], "BLOCKED", "INVALID_DOMAIN");
  }, {}, rules)],

  ["other domains, and no domain, are still approved", withAgent(async ({ audit }) => {
    await check(audit, ["", "good.com", "https://Good.com:443/evil.com?next=evil.com", "notevil.com", "evil.com.example.org", "gambling.org", "localhost", "192.168.0.1", "[::1]:80", "::1", "2001:db8::1", "bücher.de"], "APPROVED");
  }, {}, rules)],

  ["the default rules cover upper case too, and the audit log keeps the domain as sent", withAgent(async ({ s, audit }) => {
    await check(audit, ["Poker.GAMBLING:443"], "BLOCKED", "RESTRICTED_DOMAIN");
    const [row] = await rows(s, "select action_domain from audit_log");
    assert.equal(row.action_domain, "Poker.GAMBLING:443");
  })],

  ["a signature that cannot be checked is refused, and unsigned actions still pass", withAgent(async ({ audit }) => {
    assert.equal((await audit({})).status, "APPROVED");
    const v = await audit({ agent_signature: "AAAA", signed_at: new Date().toISOString() });
    assert.deepEqual([v.status, v.signature_status], ["BLOCKED", "failed"]);
    assert.match(v.reason, /no public key/);
  })],

  ["a wrong or malformed signature is refused for an agent with a key", async () => {
    const pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    const { kty, crv, x, y } = await webcrypto.subtle.exportKey("jwk", pair.publicKey);
    await withAgent(async ({ audit }) => {
      for (const agent_signature of ["AAAA", "not base64 !!", Buffer.alloc(64, 1).toString("base64")]) {
        const v = await audit({ agent_signature, signed_at: new Date().toISOString() });
        assert.deepEqual([v.status, v.signature_status], ["BLOCKED", "failed"], agent_signature);
      }
    }, { public_key_jwk: { kty, crv, x, y } })();
  }],
];
