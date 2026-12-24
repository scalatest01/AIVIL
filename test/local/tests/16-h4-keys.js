// H4: a private key must never be stored, shown or logged.
const crypto = require("crypto");
const { boot, rows, assert } = require("../helpers");

const { subtle } = crypto.webcrypto;

const withServer = (fn) => async () => {
  const s = await boot();
  try {
    const key = await s.signUp();
    await fn(s, key);
  } finally { s.stop(); }
};

const keyPair = async () => {
  const pair = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  return { pair, pub: await subtle.exportKey("jwk", pair.publicKey), priv: await subtle.exportKey("jwk", pair.privateKey) };
};
const onlyPublic = ({ kty, crv, x, y }) => ({ kty, crv, x, y });
const create = (s, key, extra) => s.call("POST", "/agents", { key, body: { name: "Buyer", role: "r", owner: "o", ...extra } });
const count = async (s) => (await rows(s, "select count(*)::int as n from agents"))[0].n;

// Every way an agent row is read back.
async function readAll(s, key, id) {
  const made = await s.call("POST", `/agents/${id}/keys`, { key, body: { name: "a" } });
  assert.equal(made.status, 200, made.text);
  const agentKey = made.body.api_key || made.body.key;
  const reads = [];
  for (const [route, who] of [[`/verify/${id}`], ["/agents", key], [`/agents/${id}`, key], ["/agents/name/Buyer", key],
    [`/agents/${id}`, agentKey], ["/agents/name/Buyer", agentKey]]) {
    const r = await s.call("GET", route, { key: who });
    assert.equal(r.status, 200, `${route}: ${r.text}`);
    reads.push({ route, text: r.text, agent: r.body.agents?.[0] || r.body.agent || r.body });
  }
  return reads;
}

module.exports = [
  ["private keys and other key shapes are refused and nothing is stored", withServer(async (s, key) => {
    const { pub, priv } = await keyPair();
    const bad = [
      priv,
      { ...pub, d: null },
      { ...pub, backup: { d: priv.d } },
      { ...pub, k: "c2VjcmV0" },
      { kty: "oct", k: "c2VjcmV0" },
      { ...pub, crv: "P-384" },
      { ...pub, kty: "RSA" },
      { ...pub, x: pub.x + "AA" },
      { ...pub, y: pub.x }, // not on the curve
      { ...pub, x: { d: priv.d } },
      { kty: "EC", crv: "P-256" },
      {},
    ];
    for (const public_key_jwk of bad) {
      const r = await create(s, key, { public_key_jwk });
      assert.equal(r.status, 400, `${JSON.stringify(public_key_jwk)}: ${r.text}`);
      assert.ok(!r.text.includes(priv.d));
    }
    const scalar = Buffer.from(priv.d, "base64url").toString("hex");
    for (const public_key_hex of [scalar, "not a key", JSON.stringify(priv)]) {
      for (const public_key_jwk of [pub, undefined]) {
        const r = await create(s, key, { public_key_jwk, public_key_hex });
        assert.equal(r.status, 400, r.text);
        assert.ok(!r.text.includes(public_key_hex));
      }
    }
    assert.equal(await count(s), 0);
    assert.ok(!s.log.includes(priv.d));
  })],

  ["an exported public key is accepted, trimmed, and its signatures verify", withServer(async (s, key) => {
    const { pair, pub } = await keyPair();
    const point = Buffer.from(await subtle.exportKey("raw", pair.publicKey)).toString("hex");
    const r = await create(s, key, { public_key_jwk: { ...pub, alg: "ES256", use: "sig", kid: "1" }, public_key_hex: point });
    assert.equal(r.status, 200, r.text);
    const { id } = r.body.agent;
    assert.deepEqual(r.body.agent.did_document.verificationMethod[0].publicKeyJwk, onlyPublic(pub));
    for (const { route, agent } of await readAll(s, key, id)) {
      assert.deepEqual(JSON.parse(agent.public_key), onlyPublic(pub), route);
      if (route !== `/verify/${id}`) assert.deepEqual(agent.public_key_jwk, onlyPublic(pub), route);
    }
    const signed_at = new Date().toISOString();
    const action = { type: "read", domain: "vendor.com", description: "d", signed_at };
    const data = "sha256:" + crypto.createHash("sha256").update(JSON.stringify({ agentId: id, action, timestamp: signed_at })).digest("hex");
    const signature = await subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(data));
    const audit = await s.call("POST", `/agents/${id}/audit`, { key, body: { action: { ...action, agent_signature: Buffer.from(signature).toString("base64") } } });
    assert.equal(audit.body.verdict?.signature_status, "verified", audit.text);
  })],

  ["the key made by the server is still shown", withServer(async (s, key) => {
    const id = await s.newAgent(key);
    for (const { route, agent } of await readAll(s, key, id)) assert.match(agent.public_key, /^-----BEGIN PUBLIC KEY-----/, route);
  })],

  ["a private key already in the database is not shown by any read", withServer(async (s, key) => {
    const id = await s.newAgent(key);
    const { pub, priv } = await keyPair();
    for (const [text, jwk] of [
      [JSON.stringify(priv), priv],
      [JSON.stringify({ ...pub, backup: { d: priv.d } }), { ...pub, backup: { d: priv.d } }],
      [`-----BEGIN PRIVATE KEY-----\n${priv.d}\n-----END PRIVATE KEY-----\n`, null],
      [priv.d, priv.d],
    ]) {
      await s.supabase.db.query("update agents set public_key = $1, public_key_jwk = $2::jsonb where id = $3", [text, JSON.stringify(jwk), id]);
      await s.supabase.db.query("delete from api_keys where agent_id = $1", [id]);
      for (const read of await readAll(s, key, id)) {
        assert.ok(!read.text.includes(priv.d), `${read.route} shows the private key`);
        assert.equal(read.agent.public_key, "", read.route);
      }
    }
  })],

  ["a body that is not JSON is not copied into the log", withServer(async (s, key) => {
    const secret = "SECRETd0123456789";
    for (const route of ["/agents", "/auth/login"]) {
      const r = await s.call("POST", route, { key, raw: `{"d": ${secret}}` });
      assert.equal(r.status, 400, r.text);
      assert.equal(r.body.error, "Invalid JSON");
    }
    await new Promise((r) => setTimeout(r, 200));
    assert.match(s.log, /POST \/agents failed: Invalid JSON/);
    assert.ok(!s.log.includes("SECRET"), s.log);
  })],
];
