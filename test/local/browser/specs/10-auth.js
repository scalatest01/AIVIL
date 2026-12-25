// Sign-up, the emailed link, password setup, sign-in, password reset and the way
// from nothing to a first admin key, clicked through in the built app.
const { withApp, assert, SITE } = require("../harness");

const EMAIL = "new.dev@example.test";
const PASSWORD = "first-local-password-1";
const NEW_PASSWORD = "second-local-password-2";

const see = (h, text) => h.page.getByText(text).first().waitFor();
const button = (h, name) => h.page.getByRole("button", { name });
const sent = (h, path) => h.requests.filter((r) => r.path === path && r.method === "POST");

// Nothing secret may be left in the address, storage, cookies or the page itself.
async function assertNotKept(h, secrets, where) {
  const state = await h.browserState();
  for (const [place, value] of Object.entries(state)) {
    for (const [label, secret] of Object.entries(secrets)) {
      assert.ok(!value.includes(secret), `${label} found in ${place} ${where}`);
    }
  }
}

async function openSignUp(h) {
  await h.goto("/signup");
  await h.page.getByText("Create one").click();
  await see(h, "CREATE ACCOUNT →");
}

async function fillLogin(h, email, password) {
  await h.page.getByPlaceholder("you@company.com").fill(email);
  await h.page.getByPlaceholder("••••••••").fill(password);
}

async function setPasswordOnPage(h, password, confirm = password) {
  await h.page.getByPlaceholder("Min 8 characters").fill(password);
  await h.page.getByPlaceholder("Repeat password").fill(confirm);
  await button(h, "UPDATE PASSWORD →").click();
}

async function adminSignIn(h, email, password) {
  await h.page.getByPlaceholder("Email").fill(email);
  await h.page.getByPlaceholder("Password", { exact: true }).fill(password);
  await button(h, "SIGN IN").click();
}

module.exports = [
  withApp("journey: nothing, sign-up, emailed link, password, first admin key, dashboard", async (h) => {
    await h.goto("/app");
    await h.page.getByRole("link", { name: "Sign up", exact: true }).click();
    // Works whether the link opens the sign-in form or the sign-up form.
    await h.page.getByPlaceholder("you@company.com").waitFor();
    if (await h.page.getByText("Create one").count()) await h.page.getByText("Create one").click();
    await h.page.getByPlaceholder("Himanshu").fill("New Developer");
    await h.page.getByPlaceholder("you@company.com").fill(EMAIL);
    await h.page.getByPlaceholder("you@company.com").press("Enter");
    await see(h, "Check your email");
    await h.shot("01-check-email");
    assert.equal(h.server.supabase.mail.length, 1);
    assert.equal(h.server.supabase.mail[0].redirectTo, `${SITE}/reset-password`);

    const link = await h.emailedLink(EMAIL);
    const token = link.match(/access_token=([^&]+)/)[1];
    await h.goto(link);
    await see(h, "Set New Password");
    assert.equal(h.page.url(), `${SITE}/reset-password`, "the token must leave the address bar");
    await h.shot("02-set-password");
    await assertNotKept(h, { token }, "on the password form");
    await h.page.getByPlaceholder("Min 8 characters").fill(PASSWORD);
    await h.page.getByPlaceholder("Repeat password").fill(PASSWORD);
    await h.page.getByPlaceholder("Repeat password").press("Enter");
    await see(h, "Password updated");
    await h.shot("03-password-updated");
    assert.equal(h.server.supabase.passwordOf(EMAIL), PASSWORD);

    await h.page.getByRole("link", { name: "GO TO DASHBOARD →" }).click();
    await h.page.getByRole("button", { name: /No key yet/ }).click();
    await adminSignIn(h, EMAIL, PASSWORD);
    await button(h, "CREATE KEY").waitFor();
    await h.shot("04-key-management");
    // The password box is emptied after sign-in; an empty one is explained.
    await button(h, "CREATE KEY").click();
    await see(h, "Enter your password first.");
    await h.page.getByPlaceholder(/needed for every change/).fill("not-the-password");
    await button(h, "CREATE KEY").click();
    await see(h, "Wrong password");
    await h.shot("05-wrong-password-for-key");
    await h.page.getByPlaceholder(/needed for every change/).fill(PASSWORD);
    await button(h, "CREATE KEY").click();
    await see(h, "SHOWN ONCE");
    const key = await h.page.getByText(/^aivil_[A-Za-z0-9_-]{20,}$/).innerText();
    await h.shot("06-first-key");
    const shown = await h.browserState();
    for (const place of ["url", "local", "session", "cookies", "inputs"]) {
      assert.ok(!shown[place].includes(key), `new key in ${place}`);
      assert.ok(!shown[place].includes(PASSWORD), `password in ${place}`);
    }

    await h.page.getByPlaceholder(/^aivil_x/).fill(key);
    await h.page.getByPlaceholder(/^aivil_x/).press("Enter");
    await see(h, "My Agents");
    await see(h, "Welcome back");
    await h.shot("07-dashboard");
    const state = await h.browserState();
    assert.ok(!state.url.includes(key) && !state.local.includes(key) && !state.cookies.includes(key));
    assert.ok(!state.html.includes(key), "full key still in the page");
    await h.page.reload();
    await see(h, "My Agents");
  }),

  withApp("sign-up: missing input, existing email, double Enter and server rate limit", async (h) => {
    await h.server.signUp(EMAIL, PASSWORD);
    await openSignUp(h);
    await button(h, "CREATE ACCOUNT →").click();
    await see(h, "Name and email are required");
    await h.shot("10-signup-missing");
    assert.equal(sent(h, "/auth/register").length, 0);

    // An existing address gets the same answer as a new one.
    await h.page.getByPlaceholder("Himanshu").fill("Someone");
    await h.page.getByPlaceholder("you@company.com").fill(EMAIL);
    await button(h, "CREATE ACCOUNT →").click();
    await see(h, "Check your email");
    await h.shot("11-signup-existing");
    assert.equal(h.server.supabase.passwordOf(EMAIL), PASSWORD);

    let limited;
    for (let i = 0; i < 5 && !limited; i++) {
      await openSignUp(h);
      await h.page.getByPlaceholder("Himanshu").fill("Someone");
      await h.page.getByPlaceholder("you@company.com").fill(`more${i}@example.test`);
      await button(h, "CREATE ACCOUNT →").click();
      await h.page.getByText(/Check your email|Too many registrations/).waitFor();
      limited = await h.page.getByText(/Too many registrations/).count();
    }
    assert.ok(limited, "the rate limit message was never shown");
    await h.shot("12-signup-rate-limit");
  }),

  withApp("sign-up: pressing Enter twice while waiting sends one request", async (h) => {
    let calls = 0;
    h.override("POST", /\/auth\/register$/, async (route) => {
      calls++;
      await new Promise((r) => setTimeout(r, 800));
      await route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": SITE }, body: '{"success":true}' });
    });
    await openSignUp(h);
    await h.page.getByPlaceholder("Himanshu").fill("Someone");
    await h.page.getByPlaceholder("you@company.com").fill(EMAIL);
    await h.page.getByPlaceholder("you@company.com").press("Enter");
    await see(h, "CREATING ACCOUNT…");
    await h.page.getByPlaceholder("you@company.com").press("Enter");
    await see(h, "Check your email");
    assert.equal(calls, 1, "a repeated Enter sent the sign-up again (the limit is 5 an hour)");
  }),

  withApp("sign-up: an address that is not an email is refused in the page", async (h) => {
    await openSignUp(h);
    await h.page.getByPlaceholder("Himanshu").fill("Someone");
    await h.page.getByPlaceholder("you@company.com").fill("not-an-email");
    await button(h, "CREATE ACCOUNT →").click();
    await h.page.getByText(/Check your email|valid email/i).first().waitFor();
    await h.shot("13-signup-bad-email");
    assert.equal(await h.page.getByText("We sent a link to").count(), 0, "claims a link was sent to 'not-an-email'");
  }),

  withApp("the links that say create account or sign up open the sign-up form", async (h) => {
    await h.goto("/app");
    await h.page.getByRole("link", { name: "Create account →" }).click();
    await h.page.getByPlaceholder("you@company.com").waitFor();
    await h.shot("14-create-account-link");
    assert.equal(await button(h, "CREATE ACCOUNT →").count(), 1, "'Create account' opened the sign-in form");
  }),

  withApp("sign-in: missing input, wrong password, unknown address, success, sign out", async (h) => {
    await h.server.signUp(EMAIL, PASSWORD);
    await h.goto("/signup");
    await button(h, "SIGN IN →").click();
    await see(h, "Email and password required");
    await fillLogin(h, EMAIL, "wrong-password-9");
    await h.page.getByPlaceholder("••••••••").press("Enter");
    await see(h, "Invalid email or password");
    await h.shot("20-login-wrong");
    await fillLogin(h, "nobody@example.test", PASSWORD);
    await button(h, "SIGN IN →").click();
    await see(h, "Invalid email or password");
    await fillLogin(h, EMAIL, PASSWORD);
    const [response] = await Promise.all([h.page.waitForResponse(/\/auth\/login$/), button(h, "SIGN IN →").click()]);
    const { token } = await response.json();
    await see(h, "SIGNED IN AS");
    await h.shot("21-login-success");
    await assertNotKept(h, { password: PASSWORD, token }, "after sign-in");
    await button(h, "SIGN OUT").click();
    await see(h, "Welcome back");
    assert.equal(await h.page.getByPlaceholder("••••••••").inputValue(), "");
    await h.page.reload();
    await see(h, "Sign in to your developer account");
  }),

  withApp("sign-in: the rate limit is explained", async (h) => {
    await h.goto("/signup");
    await fillLogin(h, EMAIL, "wrong-password-9");
    for (let i = 0; i < 11; i++) {
      await Promise.all([h.page.waitForResponse(/\/auth\/login$/), button(h, "SIGN IN →").click()]);
    }
    await see(h, "Too many auth attempts. Try again later.");
    await h.shot("22-login-rate-limit");
  }),

  withApp("forgot password: missing input, same answer for any address, then reset and sign in", async (h) => {
    await h.server.signUp(EMAIL, PASSWORD);
    const before = h.server.supabase.mail.length;
    await h.goto("/signup");
    await h.page.getByText("Forgot password?").click();
    await button(h, "SEND RESET LINK →").click();
    await see(h, "Email required");
    await h.page.getByPlaceholder("you@company.com").fill("nobody@example.test");
    await h.page.getByPlaceholder("you@company.com").press("Enter");
    await see(h, "If it has an account");
    assert.equal(h.server.supabase.mail.length, before);
    await h.page.getByText("← Back to sign in").click();
    await h.page.getByText("Forgot password?").click();
    await h.page.getByPlaceholder("you@company.com").fill(EMAIL);
    await button(h, "SEND RESET LINK →").click();
    await see(h, "If it has an account");
    await h.shot("30-reset-sent");
    assert.equal(h.server.supabase.mail.length, before + 1);

    await h.goto(await h.emailedLink(EMAIL));
    await setPasswordOnPage(h, NEW_PASSWORD);
    await see(h, "Password updated");
    await assertNotKept(h, { password: NEW_PASSWORD }, "after the reset");
    await h.goto("/signup");
    await fillLogin(h, EMAIL, PASSWORD);
    await button(h, "SIGN IN →").click();
    await see(h, "Invalid email or password");
    await fillLogin(h, EMAIL, NEW_PASSWORD);
    await button(h, "SIGN IN →").click();
    await see(h, "SIGNED IN AS");
  }),

  withApp("password form: empty, short, mismatched", async (h) => {
    await h.server.signUp(EMAIL, PASSWORD);
    await h.goto(await h.emailedLink(EMAIL));
    await button(h, "UPDATE PASSWORD →").click();
    await see(h, "Password required");
    await setPasswordOnPage(h, "short");
    await see(h, "Password must be at least 8 characters");
    await setPasswordOnPage(h, NEW_PASSWORD, `${NEW_PASSWORD}x`);
    await see(h, "Passwords do not match");
    await h.shot("31-password-mismatch");
    assert.equal(sent(h, "/auth/update-password").length, 0);
  }),

  withApp("password form: a password that is too long says so", async (h) => {
    await h.server.signUp(EMAIL, PASSWORD);
    await h.goto(await h.emailedLink(EMAIL));
    await setPasswordOnPage(h, "a".repeat(129));
    await h.page.getByText(/Invalid input|128|too long/i).first().waitFor();
    await h.shot("32-password-too-long");
    assert.equal(await h.page.getByText("Invalid input").count(), 0, "'Invalid input' does not say what to change");
  }),

  withApp("emailed link: an ordinary sign-in token and an expired one are refused", async (h) => {
    await h.server.signUp(EMAIL, PASSWORD);
    const [{ id }] = await h.rows(`select id from developers where email = '${EMAIL}'`);
    for (const [name, token, message] of [
      ["ordinary-token", h.server.supabase.accessToken(id), "Use the link in a password reset email"],
      ["old-token", h.server.supabase.accessToken(id, "otp", 7200), "Use the link in a password reset email"],
      ["ended-token", "stand-in.e30.unsigned", "This reset link is invalid or has expired"],
    ]) {
      await h.goto("/");
      await h.goto(`/reset-password#access_token=${token}&type=recovery`);
      await setPasswordOnPage(h, NEW_PASSWORD);
      await h.page.getByText(message).waitFor();
      await h.shot(`33-${name}`);
    }
    assert.equal(h.server.supabase.passwordOf(EMAIL), PASSWORD);
  }),

  withApp("emailed link: a refused link offers a way to get a new one", async (h) => {
    await h.goto("/reset-password#access_token=stand-in.e30.unsigned&type=recovery");
    await setPasswordOnPage(h, NEW_PASSWORD);
    await see(h, "This reset link is invalid or has expired");
    await h.shot("34-refused-no-way-on");
    assert.ok(await h.page.getByRole("link", { name: /new reset link/i }).count(), "no link to request another email");
  }),

  withApp("emailed link: 'Request a new reset link' opens the reset form", async (h) => {
    // What Supabase appends when a link has expired or was already used.
    await h.goto("/reset-password#error=access_denied&error_code=otp_expired");
    await see(h, "invalid or has expired");
    await h.shot("35-expired-link");
    await h.page.getByRole("link", { name: /Request a new reset link/ }).click();
    await h.page.getByPlaceholder("you@company.com").waitFor();
    await h.shot("36-after-request-new-link");
    assert.equal(await button(h, "SEND RESET LINK →").count(), 1, "lands on the sign-in form instead");
  }),

  withApp("emailed link: reload and Back after use do not bring the token back", async (h) => {
    await h.server.signUp(EMAIL, PASSWORD);
    await h.goto("/");
    const link = await h.emailedLink(EMAIL);
    await h.goto(link);
    await see(h, "Set New Password");
    await h.page.reload();
    await see(h, "invalid or has expired");
    await h.shot("37-reloaded");
    await h.page.goBack();
    await h.page.waitForFunction(() => document.querySelector("#root")?.innerText.length > 20);
    assert.ok(!h.page.url().includes("access_token"), h.page.url());
  }),

  withApp("key screen: missing input, wrong password, bad key, pasted spaces", async (h) => {
    const key = await h.server.signUp(EMAIL, PASSWORD);
    await h.goto("/app");
    await h.page.getByRole("button", { name: /No key yet/ }).click();
    await button(h, "SIGN IN").click();
    await see(h, "Email and password required");
    await adminSignIn(h, EMAIL, "wrong-password-9");
    await see(h, "Invalid email or password");
    await h.shot("40-admin-signin-wrong");

    await h.page.getByPlaceholder(/^aivil_x/).fill("hello");
    await button(h, "ENTER DASHBOARD →").click();
    await see(h, "API key must start with aivil_");
    await h.page.getByPlaceholder(/^aivil_x/).fill("aivil_nope");
    await button(h, "ENTER DASHBOARD →").click();
    await see(h, "Invalid API key. Check and try again.");
    await h.page.getByPlaceholder(/^aivil_x/).fill(`  ${key}  `);
    await button(h, "ENTER DASHBOARD →").click();
    await h.page.getByText(/My Agents|API key must start/).first().waitFor();
    await h.shot("41-pasted-key-with-spaces");
    assert.equal(await h.page.getByText("API key must start with aivil_").count(), 0, "a key pasted with a leading space is refused");
  }),

  withApp("after the demo, signing in and opening the dashboard shows the real one", async (h) => {
    await h.server.signUp(EMAIL, PASSWORD);
    await h.goto("/app");
    await button(h, "▶ EXPLORE LIVE DEMO").click();
    await button(h, "GET FREE API KEY →").click();
    await h.page.getByPlaceholder("you@company.com").waitFor();
    const toSignIn = h.page.getByText("Sign in", { exact: true });
    if (await toSignIn.count()) await toSignIn.click();
    await fillLogin(h, EMAIL, PASSWORD);
    await button(h, "SIGN IN →").click();
    await h.page.getByRole("link", { name: "OPEN DASHBOARD →" }).click();
    await h.page.getByText(/Viewing demo data|Enter your API Key/).first().waitFor();
    await h.shot("42-dashboard-after-demo");
    assert.equal(await h.page.getByText("Viewing demo data").count(), 0, "a signed-in user is shown the demo, with no key screen");
  }),
];
