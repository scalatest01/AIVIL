// The web gate: a connected service or a website is reached only after AIVIL approves.
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const net = require("net");
const { spawn, execFile } = require("child_process");
const { boot, assert, ROOT } = require("../helpers");

const PASSWORD = "local-test-password";
const GATE = path.join(ROOT, "gate");
const POLICY = {
  spending_limit: 500, requires_human_signoff_over: 100,
  allowed_actions: ["shop.read", "shop.write", "echo.read", "visit_site"], restricted_domains: ["banned.test"], blocked_topics: ["casino"],
};
const ORDER = { item: "box", quantity: 2, total: 10 };
const BIG = { item: "printer", quantity: 1, total: 120 };

// Starts a program and waits for the port it says it is on.
const program = (file, args, env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [file, ...args], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "inherit"] });
  child.stdout.once("data", (d) => resolve({ child, port: Number(/(\d+)\s*$/.exec(String(d))[1]) }));
  child.once("exit", (code) => reject(new Error(`${path.basename(file)} stopped (${code})`)));
});

const scenario = (fn, { policy = POLICY, allowLocal = true, websites = true } = {}) => async () => {
  const s = await boot();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-web-gate-"));
  const running = [];
  // Says hello, and can stay open or repeat the key it was sent.
  const site = http.createServer((req, res) => res.end(req.url === "/echo" ? `you sent ${req.headers.authorization}` : "hello from the site"));
  try {
    await new Promise((r) => site.listen(0, "127.0.0.1", r));
    const admin = await s.signUp("dev@example.test", PASSWORD);
    const [{ id: developer }] = (await s.supabase.db.query("select id from developers where email = 'dev@example.test'")).rows;
    const owner = s.supabase.accessToken(developer);
    const newAgent = async () => {
      const id = await s.newAgent(admin, { policy });
      const key = (await s.call("POST", `/agents/${id}/keys`, { key: admin, body: { name: "gate" } })).body.api_key;
      return { id, key, auth: `Basic ${Buffer.from(`${id}:${key}`).toString("base64")}` };
    };
    const orders = path.join(dir, "orders.jsonl");
    const shop = await program(path.join(GATE, "demo-shop.js"), [], { SHOP_KEY: "shop-secret", ORDERS: orders, PORT: "0" });
    running.push(shop.child);
    const config = path.join(dir, "web-gate.json");
    fs.writeFileSync(config, JSON.stringify({ port: 0, allowLocal, websites, recheckMs: 200, services: { shop: {
      url: `http://127.0.0.1:${shop.port}`, headers: { authorization: "Bearer ${SHOP_KEY}" }, amountFrom: "total" },
      echo: { url: `http://localhost:${site.address().port}`, headers: { authorization: "Bearer ${SHOP_KEY}" } } } }));
    const start = async (url = s.url) => {
      const g = await program(path.join(GATE, "web-gate.js"), [config], { SHOP_KEY: "shop-secret", AIVIL_URL: url });
      running.push(g.child);
      return g.port;
    };
    const agent = await newAgent();
    let port = await start();
    const call = async (method, route, { body, as = agent, text } = {}) => {
      const res = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { authorization: as?.auth || "" },
        body: text ?? (body && JSON.stringify(body)) });
      const answer = await res.text();
      return { status: res.status, body: answer.startsWith("{") ? JSON.parse(answer) : answer };
    };
    const placed = () => fs.existsSync(orders) ? fs.readFileSync(orders, "utf8").trim().split("\n").map((line) => { const { at, ...order } = JSON.parse(line); return order; }) : [];
    const approve = (id) => s.call("POST", `/approvals/${id}/approve`, { key: owner, body: { password: PASSWORD } });
    // The status line an HTTPS client would get from the proxy.
    const connect = (target, as = agent) => new Promise((resolve, reject) => {
      const socket = net.connect(port, "127.0.0.1", () => socket.write(
        `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${as ? `Proxy-Authorization: ${as.auth}\r\n` : ""}\r\n`));
      socket.once("data", (d) => {
        const status = Number(String(d).split(" ")[1]);
        if (status !== 200) { socket.destroy(); return resolve({ status }); }
        let got = "";
        socket.on("data", (more) => (got += more));
        socket.on("end", () => resolve({ status, got }));
        socket.write("GET / HTTP/1.1\r\nHost: site\r\nConnection: close\r\n\r\n");
      });
      socket.on("error", reject);
    });
    const restart = async (url) => { port = await start(url); };
    await fn({ s, dir, admin, agent, newAgent, call, placed, approve, connect, restart, site: site.address().port, shop: shop.port, gate: () => port });
  } finally {
    for (const child of running) child.kill();
    site.closeAllConnections();
    site.close();
    s.stop();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
};

module.exports = [
  ["a small order goes through, with the shop key the agent never has", scenario(async ({ call, placed, shop }) => {
    assert.equal((await call("GET", "/s/shop/products")).body.box, 5);
    assert.equal((await call("POST", "/s/shop/orders", { body: ORDER })).status, 201);
    assert.deepEqual(placed(), [ORDER]);
    assert.equal((await fetch(`http://127.0.0.1:${shop}/products`)).status, 401);
  })],

  ["a large order waits, and is placed once after approval", scenario(async ({ call, placed, approve, newAgent }) => {
    const held = await call("POST", "/s/shop/orders", { body: BIG });
    assert.equal(held.status, 202, JSON.stringify(held.body));
    const check = `/aivil/check/${held.body.approval_id}`;
    assert.equal((await call("POST", check)).status, 202);
    assert.equal((await approve(held.body.approval_id)).status, 200);
    assert.deepEqual(placed(), [], "approving alone orders nothing");
    assert.equal((await call("POST", check, { as: await newAgent() })).status, 404, "another agent used it");
    assert.equal((await call("POST", check)).status, 201);
    assert.equal((await call("POST", check)).status, 404);
    assert.deepEqual(placed(), [BIG]);
  })],

  ["no sign-in, a wrong key, a suspended agent and a hidden amount get nothing", scenario(async ({ s, admin, agent, call, placed }) => {
    assert.equal((await call("POST", "/s/shop/orders", { body: ORDER, as: null })).status, 401);
    const wrong = { auth: `Basic ${Buffer.from(`${agent.id}:aivil_wrong`).toString("base64")}` };
    assert.equal((await call("POST", "/s/shop/orders", { body: ORDER, as: wrong })).status, 502);
    assert.equal((await call("POST", "/s/shop/orders", { body: { item: "box", quantity: 2 } })).status, 400);
    assert.equal((await call("POST", "/s/shop/orders", { text: "item=box" })).status, 400);
    assert.equal((await call("GET", "/s/other/x")).status, 404);
    await s.call("POST", `/agents/${agent.id}/suspend`, { key: admin, body: {} });
    assert.equal((await call("POST", "/s/shop/orders", { body: ORDER })).status, 403);
    assert.deepEqual(placed(), []);
  })],

  ["other websites are opened or refused by their name", scenario(async ({ connect, site, shop, gate, agent }) => {
    const open = await connect(`127.0.0.1:${site}`);
    assert.equal(open.status, 200);
    assert.match(open.got, /hello from the site/);
    assert.equal((await connect("banned.test:443")).status, 403);
    assert.equal((await connect(`127.0.0.1:${shop}`)).status, 403, "the shop was reached around its rules");
    assert.equal((await connect(`127.0.0.1:${site}`, null)).status, 407);
    // Plain http through the proxy is checked the same way.
    const plain = await new Promise((resolve, reject) => http.get({ port: gate(), host: "127.0.0.1", path: "http://banned.test/",
      headers: { "proxy-authorization": agent.auth } }, (r) => { r.resume(); resolve(r.statusCode); }).on("error", reject));
    assert.equal(plain, 403);
  })],

  ["addresses on the local network are closed by default", scenario(async ({ connect, site }) => {
    for (const target of [`127.0.0.1:${site}`, "localhost:443", "192.168.1.1:443", "169.254.169.254:80", "2130706433:443", "[::1]:443", "example.com:22"]) {
      assert.equal((await connect(target)).status, 403, target);
    }
  }, { allowLocal: false })],

  // Ways an agent might try to get around the gate.
  ["no website is open unless the owner's config opens them", scenario(async ({ connect, site, call, gate, agent }) => {
    assert.equal((await connect(`127.0.0.1:${site}`)).status, 403);
    const plain = await new Promise((resolve, reject) => http.get({ port: gate(), host: "127.0.0.1", path: "http://example.com/",
      headers: { "proxy-authorization": agent.auth } }, (r) => { r.resume(); resolve(r.statusCode); }).on("error", reject));
    assert.equal(plain, 403);
    assert.equal((await call("GET", "/s/shop/products")).status, 200, "services still work");
  }, { websites: false })],

  ["an admin key cannot sign in, a blocked word cannot hide, a key is never handed back", scenario(async ({ admin, agent, call, placed }) => {
    const owners = { auth: `Basic ${Buffer.from(`${agent.id}:${admin}`).toString("base64")}` };
    assert.equal((await call("POST", "/s/shop/orders", { body: ORDER, as: owners })).status, 401);
    const hidden = await call("GET", "/s/shop/products?q=%63%61sino");
    assert.equal(hidden.status, 403, JSON.stringify(hidden.body));
    const echoed = await call("GET", "/s/echo/echo");
    assert.equal(echoed.status, 502, JSON.stringify(echoed.body));
    assert.ok(!JSON.stringify(echoed.body).includes("shop-secret"));
    assert.deepEqual(placed(), []);
  })],

  ["stopping an agent cuts the connections it already has open", scenario(async ({ s, admin, agent, site, gate }) => {
    const socket = net.connect(gate(), "127.0.0.1");
    const closed = new Promise((resolve) => socket.on("close", () => resolve(true)));
    socket.on("error", () => {});
    await new Promise((resolve) => {
      socket.once("data", resolve);
      socket.write(`CONNECT 127.0.0.1:${site} HTTP/1.1\r\nProxy-Authorization: ${agent.auth}\r\n\r\n`);
    });
    const later = () => new Promise((r) => setTimeout(() => r(false), 1000));
    assert.equal(await Promise.race([closed, later()]), false, "cut while the agent was running");
    await s.call("POST", `/agents/${agent.id}/suspend`, { key: admin, body: {} });
    const done = await Promise.race([closed, new Promise((r) => setTimeout(() => r(false), 5000))]);
    socket.destroy();
    assert.equal(done, true, "the tunnel stayed open after the agent was stopped");
  })],

  ["the comparison finds an order that went around the gate", scenario(async ({ s, dir, admin, agent, call, approve, shop }) => {
    const orders = path.join(dir, "orders.jsonl");
    const compare = (key = admin) => new Promise((resolve) => execFile(process.execPath, [path.join(GATE, "compare.js"), orders, "shop"],
      { env: { ...process.env, AIVIL_ADMIN_KEY: key, AIVIL_URL: s.url } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, out: stdout + stderr })));
    await call("POST", "/s/shop/orders", { body: ORDER });
    const held = await call("POST", "/s/shop/orders", { body: BIG });
    await approve(held.body.approval_id);
    await call("POST", `/aivil/check/${held.body.approval_id}`);
    let result = await compare();
    assert.equal(result.code, 0, result.out);
    assert.match(result.out, /2 orders checked.*2 have an approval, 0 do not/);

    // The bypass: someone with the shop's key orders without the gate. It looks
    // exactly like the approved order, but one approval covers one order.
    await fetch(`http://127.0.0.1:${shop}/orders`, { method: "POST", headers: { authorization: "Bearer shop-secret" }, body: JSON.stringify(ORDER) });
    result = await compare();
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /NOT APPROVED: .*"item":"box"/);
    assert.match(result.out, /3 orders checked.*2 have an approval, 1 do not/);
    assert.equal((await compare(agent.key)).code, 2, "an agent key read the proof record");
  })],

  ["when AIVIL cannot be reached nothing goes through", scenario(async ({ call, connect, placed, restart, site }) => {
    await restart("http://127.0.0.1:1");
    assert.equal((await call("POST", "/s/shop/orders", { body: ORDER })).status, 502);
    assert.equal((await connect(`127.0.0.1:${site}`)).status, 502);
    assert.deepEqual(placed(), []);
  })],
];
