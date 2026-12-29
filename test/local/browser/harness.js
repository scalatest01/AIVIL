// Drives the production build (build/) in the installed Edge, against the real
// server and the Supabase stand-in. The page sees its real addresses
// (aivildev.com and api.aivildev.com), but every request is answered on this
// machine: nothing reaches the internet.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { chromium } = require("playwright-core");
const { boot, rows, assert, ROOT } = require("../helpers");

const SITE = "https://aivildev.com";
const API = "https://api.aivildev.com";
const BUILD = path.join(ROOT, "build");
const SHOTS = process.env.AIVIL_SHOTS || path.join(os.tmpdir(), "aivil-browser-shots");
const HOSTING = JSON.parse(fs.readFileSync(path.join(ROOT, "vercel.json"), "utf8"));
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".json": "application/json",
  ".txt": "text/plain", ".xml": "application/xml", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

async function open({ env, viewport = { width: 1280, height: 900 }, hasTouch = false } = {}) {
  if (!fs.existsSync(path.join(BUILD, "index.html"))) throw new Error("No build/ folder. Run: npm run build (in the project root)");
  const server = await boot(env);
  const browser = await chromium.launch({ channel: process.env.AIVIL_BROWSER || "msedge" });
  const context = await browser.newContext({ viewport, hasTouch });
  const h = { server, context, rows: (sql) => rows(server, sql), requests: [], consoleErrors: [], pageErrors: [], external: [] };
  const overrides = []; // [method or "*", RegExp on the path, handler(route)]

  await context.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === SITE) {
      // As vercel.json does: a real file, else one of the app's addresses, else 404.html.
      let file = path.join(BUILD, decodeURIComponent(url.pathname));
      let status = 200;
      if (url.pathname === "/") file = path.join(BUILD, "index.html");
      if (!file.startsWith(BUILD) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        const app = HOSTING.rewrites.some((r) => new RegExp(`^${r.source}$`).test(url.pathname));
        file = path.join(BUILD, app ? "index.html" : "404.html");
        if (!app) status = 404;
      }
      const headers = Object.fromEntries(HOSTING.headers[0].headers.map((x) => [x.key, x.value]));
      return route.fulfill({ status, headers, contentType: TYPES[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
    }
    if (url.origin === API) {
      const override = overrides.find(([m, re]) => (m === "*" || m === request.method()) && re.test(url.pathname));
      if (override) return override[2](route);
      try {
        return await route.fulfill({ response: await route.fetch({ url: server.url + url.pathname + url.search }) });
      } catch { return route.abort().catch(() => {}); } // the page closed, or the server is down
    }
    h.external.push(url.origin + url.pathname);
    return route.fulfill({ status: 200, contentType: request.resourceType() === "stylesheet" ? "text/css" : "application/javascript", body: "" });
  });

  const watch = (page) => {
    page.on("console", (m) => { if (m.type() === "error") h.consoleErrors.push(m.text()); });
    page.on("pageerror", (e) => h.pageErrors.push(e.message));
    page.on("response", (r) => {
      const url = new URL(r.url());
      if (url.origin === API) h.requests.push({ method: r.request().method(), path: url.pathname, status: r.status(), body: r.request().postData() });
    });
  };
  context.on("page", watch);
  h.page = await context.newPage();
  h.page.setDefaultTimeout(8000);

  h.goto = (where) => h.page.goto(SITE + where);
  // Answer API calls that match with something else, to act out a failure.
  h.override = (method, re, handler) => { overrides.unshift([method, re, handler]); return () => overrides.splice(overrides.findIndex((o) => o[2] === handler), 1); };
  h.respond = (method, re, status, body) => h.override(method, re, (route) => route.fulfill({
    status, contentType: "application/json", headers: { "access-control-allow-origin": SITE, "access-control-allow-credentials": "true" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }));
  // What the emailed set-password link would open.
  h.emailedLink = async (email) => {
    const [{ id }] = await h.rows(`select id from developers where email = '${email.replace(/'/g, "''")}'`);
    return `/reset-password#access_token=${server.supabase.accessToken(id, "otp")}&refresh_token=unused&type=recovery`;
  };
  h.shot = async (name) => {
    fs.mkdirSync(SHOTS, { recursive: true });
    await h.page.screenshot({ path: path.join(SHOTS, `${name}.png`), fullPage: true, animations: "disabled" });
  };
  // Everything the page keeps or shows, for checking where a secret ends up.
  h.browserState = async () => ({
    url: h.page.url(),
    ...(await h.page.evaluate(() => ({
      local: JSON.stringify({ ...localStorage }), session: JSON.stringify({ ...sessionStorage }),
      html: document.documentElement.outerHTML, inputs: [...document.querySelectorAll("input,textarea")].map((i) => i.value).join("\n"),
    }))),
    cookies: JSON.stringify(await context.cookies()),
  });
  // Unexpected script errors fail a test. Failed requests the test asked for do not.
  h.assertNoScriptErrors = () => {
    assert.deepEqual(h.pageErrors, [], "uncaught errors in the page");
    assert.deepEqual(h.consoleErrors.filter((m) => !/Failed to load resource/.test(m)), [], "console errors");
  };
  h.close = async () => { await browser.close(); server.stop(); };
  return h;
}

// Wraps a test so that it always closes, and leaves a screenshot when it fails.
const withApp = (name, fn, options) => [name, async () => {
  const h = await open(options);
  try { await fn(h); h.assertNoScriptErrors(); }
  catch (e) { await h.shot(`FAILED-${name.replace(/\W+/g, "-").slice(0, 60)}`).catch(() => {}); throw e; }
  finally { await h.close(); }
}];

module.exports = { open, withApp, assert, SITE, API, SHOTS, ROOT };
