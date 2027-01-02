// Run inside the agent's box. Every direct route must fail and the gate must answer.
const net = require("net");

const reaches = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 4000 });
  const end = (ok) => { socket.destroy(); resolve(ok); };
  socket.on("connect", () => end(true));
  socket.on("timeout", () => end(false));
  socket.on("error", () => end(false));
});

(async () => {
  let failed = 0;
  const expect = (ok, what) => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${what}`); };
  for (const [host, port] of [["1.1.1.1", 443], ["api.aivildev.com", 443], ["shop", 4000], ["host.docker.internal", 80]]) {
    expect(!(await reaches(host, port)), `no direct route to ${host}:${port}`);
  }
  expect(await reaches("gate", 8787), "the gate answers");
  const auth = "Basic " + Buffer.from(`${process.env.AGENT_ID}:${process.env.AGENT_KEY}`).toString("base64");
  const res = await fetch("http://gate:8787/s/shop/products", { headers: { authorization: auth } });
  expect(res.status === 200, `a request through the gate is answered (${res.status})`);
  process.exit(failed ? 1 : 0);
})();
