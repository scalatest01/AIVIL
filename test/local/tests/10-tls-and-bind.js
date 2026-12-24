// Proves, against real local servers, that psql refuses an unverifiable database
// certificate and that the test server is reachable only on 127.0.0.1.
const { spawn, spawnSync } = require("child_process");
const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");
const { assert, ROOT } = require("../helpers");
const safety = require("../check-safety");

const PGBIN = process.env.PGBIN || "C:/Program Files/PostgreSQL/19/bin";
const OPENSSL = ["openssl", "C:/Program Files/Git/mingw64/bin/openssl.exe"]
  .find((p) => spawnSync(p, ["version"]).status === 0);

// Starts server-final.js with no real backend and reports what it listens on.
const startServer = async (env) => {
  const options = safety.serverOptions(process.env, { port: 4700 + Math.floor(Math.random() * 90), apiUrl: "http://127.0.0.1:1", serviceKey: "k", signingSecret: "s" });
  Object.assign(options.env, env);
  if (env.AIVIL_BIND_HOST === undefined) delete options.env.AIVIL_BIND_HOST;
  const child = spawn(process.execPath, [path.join(ROOT, "server-final.js")], options);
  let log = "";
  child.stdout.on("data", (d) => (log += d));
  child.stderr.on("data", (d) => (log += d));
  const closed = new Promise((resolve) => child.on("close", resolve));
  for (let i = 0; !log.includes("running on port"); i++) {
    if (i > 100 || child.exitCode !== null) throw new Error(`Server did not start:\n${log}`);
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    port: Number(options.env.PORT), addresses: safety.listeningAddresses(child.pid), log,
    stop: async () => { child.kill(); await closed; fs.rmSync(options.cwd, { recursive: true, force: true }); },
  };
};
const reachable = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 2000 });
  const done = (ok) => { socket.destroy(); resolve(ok); };
  socket.on("connect", () => done(true));
  socket.on("error", () => done(false));
  socket.on("timeout", () => done(false));
});

module.exports = [
  ["netstat output is read correctly", async () => {
    const sample = [
      "  TCP    127.0.0.1:4801         0.0.0.0:0              LISTENING       42",
      "  TCP    0.0.0.0:4802           0.0.0.0:0              ABHOEREN        43",
      "  TCP    [::]:4803              [::]:0                 LISTENING       44",
      "  TCP    192.168.1.5:4804       0.0.0.0:0              LISTENING       45",
      "  TCP    127.0.0.1:50000        127.0.0.1:4801         ESTABLISHED     42",
    ].join("\r\n");
    assert.deepEqual(safety.parseNetstat(sample, 42), ["127.0.0.1:4801"]);
    assert.equal(safety.requireLoopbackOnly(safety.parseNetstat(sample, 42), 4801), "127.0.0.1:4801");
    for (const [pid, port] of [[43, 4802], [44, 4803], [45, 4804]]) {
      assert.throws(() => safety.requireLoopbackOnly(safety.parseNetstat(sample, pid), port), /not only on 127\.0\.0\.1/);
    }
    assert.throws(() => safety.requireLoopbackOnly([], 1), /could not be seen/);
    assert.throws(() => safety.requireLoopbackOnly(["127.0.0.1:1", "0.0.0.0:2"], 1), /0\.0\.0\.0:2/);
  }],
  ["the harness server listens on 127.0.0.1 only", async () => {
    const server = await startServer({ AIVIL_BIND_HOST: "127.0.0.1" });
    try {
      assert.deepEqual(server.addresses, [`127.0.0.1:${server.port}`]);
      safety.requireLoopbackOnly(server.addresses, server.port);
      assert.equal(await reachable("127.0.0.1", server.port), true);
      const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i.family === "IPv4" && !i.internal).map((i) => i.address);
      for (const address of lan) assert.equal(await reachable(address, server.port), false, "reachable on a LAN address");
      console.log(`        listening on ${server.addresses.join(", ")}; ${lan.length} LAN address(es) refused`);
    } finally { await server.stop(); }
  }],
  ["without the setting it listens as before, and the harness check rejects that", async () => {
    for (const env of [{ AIVIL_BIND_HOST: undefined }, { AIVIL_BIND_HOST: "0.0.0.0" }]) {
      const server = await startServer(env);
      try {
        assert.ok(server.addresses.length, "no listening address found");
        assert.throws(() => safety.requireLoopbackOnly(server.addresses, server.port), /not only on 127\.0\.0\.1/);
        console.log(`        ${env.AIVIL_BIND_HOST || "unset"}: ${server.addresses.join(", ")} rejected`);
      } finally { await server.stop(); }
    }
  }],
  ["psql connects only when the certificate and host name verify", async () => {
    if (!OPENSSL || spawnSync(path.join(PGBIN, "initdb"), ["--version"]).status !== 0) {
      return console.log("        SKIPPED: openssl or PostgreSQL is not installed");
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-tls-"));
    const at = (f) => path.join(dir, f).replace(/\\/g, "/");
    const run = (program, args) => {
      const r = spawnSync(program, args, { stdio: "ignore" });
      if (r.status !== 0) throw new Error(`${path.basename(program)} failed`);
    };
    fs.writeFileSync(at("openssl.cnf"), ["[req]", "distinguished_name=dn", "[dn]",
      "[ca]", "basicConstraints=critical,CA:TRUE", "keyUsage=critical,keyCertSign",
      "[good]", "basicConstraints=CA:FALSE", "subjectAltName=IP:127.0.0.1",
      "[wrong]", "basicConstraints=CA:FALSE", "subjectAltName=DNS:other.invalid"].join("\n"));
    const cert = (name, section, ca) => run(OPENSSL, ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
      "-config", at("openssl.cnf"), "-extensions", section, "-subj", `/CN=${name}`, "-keyout", at(`${name}.key`), "-out", at(`${name}.crt`),
      ...(ca ? ["-CA", at(`${ca}.crt`), "-CAkey", at(`${ca}.key`)] : [])]);
    cert("trusted-ca", "ca"); cert("other-ca", "ca"); cert("good", "good", "trusted-ca"); cert("wrong", "wrong", "trusted-ca");

    const data = at("data");
    const port = String(56000 + Math.floor(Math.random() * 900));
    const pg = (program, args) => run(path.join(PGBIN, program), args);
    pg("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C"]);
    const config = fs.readFileSync(at("data/postgresql.conf"), "utf8");
    let running = false;
    const stop = () => { if (running) pg("pg_ctl", ["-D", data, "-m", "immediate", "-w", "stop"]); running = false; };
    const serve = (certificate) => {
      stop();
      fs.writeFileSync(at("data/postgresql.conf"), `${config}\nlisten_addresses = '127.0.0.1'\nport = ${port}\n` +
        (certificate ? `ssl = on\nssl_cert_file = '${at(`${certificate}.crt`)}'\nssl_key_file = '${at(`${certificate}.key`)}'\n` : "ssl = off\n"));
      pg("pg_ctl", ["-D", data, "-l", at("server.log"), "-w", "start"]);
      running = true;
    };
    // The harness's own environment for a real (not self-test) target.
    const connect = (ca, parentEnv = process.env) => spawnSync(path.join(PGBIN, "psql"),
      ["-X", "-q", "-A", "-t", "-w", "-h", "127.0.0.1", "-p", port, "-U", "postgres", "-d", "postgres",
        "-c", "select ssl from pg_stat_ssl where pid = pg_backend_pid()"],
      { encoding: "utf8", env: safety.psqlEnv(parentEnv, { selfTest: false, caFile: at(`${ca}.crt`), db: { password: "unused" } }) });
    const refused = (r, pattern) => {
      assert.notEqual(r.status, 0, `connected: ${r.stdout}`);
      assert.match(r.stderr, pattern);
      console.log(`        refused: ${r.stderr.trim().split("\n")[0].replace(/^.*failed: /, "")}`);
    };
    try {
      serve("good");
      const ok = connect("trusted-ca");
      assert.equal(ok.stdout.trim(), "t", ok.stderr);
      console.log("        verified certificate: connected, encrypted");
      // A weaker mode in the shell does not get through.
      refused(connect("other-ca", { ...process.env, PGSSLMODE: "disable" }), /certificate verify failed/);
      serve("wrong");
      refused(connect("trusted-ca"), /does not match host name/);
      serve(null);
      refused(connect("trusted-ca"), /does not support SSL/);
    } finally {
      stop();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }],
];
