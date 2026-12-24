// H6: nobody gets anything usable for an address before proving they read its mail.
const { boot, rows, assert } = require("../helpers");

const EMAIL = "owner@example.test";
const PASSWORD = "owners-own-password";

const withServer = (fn) => async () => {
  const s = await boot();
  try { await fn(s); } finally { s.stop(); }
};
const register = (s, body) => s.call("POST", "/auth/register", { body });
const reset = (s, email) => s.call("POST", "/auth/reset-password", { body: { email } });
const login = (s, email, password) => s.call("POST", "/auth/login", { body: { email, password } });
const setPassword = (s, token, password) => s.call("POST", "/auth/update-password", { body: { token, password } });
const addLogin = async (s, email, password) => (await fetch(`${s.supabase.url}/auth/v1/admin/users`,
  { method: "POST", body: JSON.stringify({ email, password }) })).json();

module.exports = [
  ["sign-up gives no key and ignores the password it is sent", withServer(async (s) => {
    const r = await register(s, { email: EMAIL, password: "attackers-password", name: "Someone" });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(Object.keys(r.body).sort(), ["message", "success"]);
    assert.doesNotMatch(r.text, /aivil_/);
    assert.deepEqual(await rows(s, "select * from api_keys"), []);
    assert.equal((await login(s, EMAIL, "attackers-password")).status, 401);
    assert.ok(s.supabase.passwordOf(EMAIL).length >= 32);
    assert.deepEqual(s.supabase.mail.map((m) => [m.email, m.redirectTo]), [[EMAIL, "https://aivildev.com/reset-password"]]);
  })],

  ["a taken address gets the same answer and email, and nothing changes", withServer(async (s) => {
    const first = await register(s, { email: EMAIL, name: "First" });
    const password = s.supabase.passwordOf(EMAIL);
    const again = await register(s, { email: EMAIL, name: "Second" });
    assert.deepEqual([again.status, again.text], [first.status, first.text]);
    assert.equal(s.supabase.passwordOf(EMAIL), password);
    assert.deepEqual(await rows(s, "select name from developers"), [{ name: "First" }]);
    assert.deepEqual(s.supabase.mail.map((m) => m.email), [EMAIL, EMAIL]);
  })],

  ["the emailed link leads to a password, a login and a first key", withServer(async (s) => {
    await register(s, { email: EMAIL });
    const token = s.supabase.accessToken(s.supabase.mail[0].userId, "recovery");
    assert.equal((await setPassword(s, token, "short")).status, 400);
    assert.equal((await setPassword(s, token, PASSWORD)).status, 200);
    const session = (await login(s, EMAIL, PASSWORD)).body.token;
    const made = await s.call("POST", "/account/keys", { key: session, body: { password: PASSWORD } });
    assert.equal(made.status, 200, made.text);
    assert.equal((await s.call("GET", "/agents", { key: made.body.api_key })).status, 200);
  })],

  ["whoever registered an address first keeps nothing once its owner takes over", withServer(async (s) => {
    await register(s, { email: EMAIL, password: "attackers-password" });
    await register(s, { email: EMAIL });
    await setPassword(s, s.supabase.accessToken(s.supabase.mail[1].userId, "recovery"), PASSWORD);
    assert.equal((await login(s, EMAIL, "attackers-password")).status, 401);
    assert.deepEqual(await rows(s, "select * from api_keys"), []);
  })],

  ["a login made outside sign-up is repaired only through the emailed link", withServer(async (s) => {
    const { id } = await addLogin(s, EMAIL, "attackers-password");
    assert.equal((await register(s, { email: EMAIL })).status, 200);
    assert.deepEqual(await rows(s, "select * from developers"), []);
    assert.equal((await setPassword(s, s.supabase.accessToken(id, "password"), PASSWORD)).status, 403);
    assert.deepEqual(await rows(s, "select * from developers"), []);
    assert.equal((await setPassword(s, s.supabase.accessToken(id, "recovery"), PASSWORD)).status, 200);
    assert.deepEqual(await rows(s, "select id, email from developers"), [{ id, email: EMAIL }]);
    assert.equal((await login(s, EMAIL, "attackers-password")).status, 401);
  })],

  ["a password reset does not show whether an account exists", withServer(async (s) => {
    await register(s, { email: EMAIL });
    const known = await reset(s, EMAIL);
    const unknown = await reset(s, "nobody@example.test");
    assert.deepEqual([known.status, known.text], [unknown.status, unknown.text]);
    // A refusal to send, such as Supabase's per-address limit, happens only for real accounts.
    s.supabase.fail.add("POST recover");
    const refused = await reset(s, EMAIL);
    assert.deepEqual([refused.status, refused.text], [unknown.status, unknown.text]);
    const signup = await register(s, { email: EMAIL });
    assert.equal(signup.status, 200, signup.text);
    assert.match(s.log, /Password email failed/);
  })],
];
