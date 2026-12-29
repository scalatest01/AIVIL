// H12: a push must never deploy, and the manual release must be safe to run.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");
const YAML = require("yaml");
const { assert, ROOT } = require("../helpers");

const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const workflows = () => fs.readdirSync(path.join(ROOT, ".github", "workflows"))
  .map((name) => ({ name, text: read(path.join(".github", "workflows", name)) }))
  .map((w) => ({ ...w, yaml: YAML.parse(w.text) }));
const deployStep = () => YAML.parse(read(".github/workflows/deploy.yml")).jobs.deploy.steps.find((s) => s.run);

// On Windows, "bash" alone can mean the Linux subsystem. Use the one Git ships.
const BASH = process.platform !== "win32" ? "bash"
  : path.resolve(execFileSync("git", ["--exec-path"], { encoding: "utf8" }).trim(), "../../../bin/bash.exe");

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "aivil-release-"));
const script = (file, body) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 }); };
// Runs a shell script with the stand-in commands in ./stubs found first.
const run = (cwd, source, args = [], env = {}) => {
  fs.writeFileSync(path.join(cwd, "run.sh"), source.replace(/\r\n/g, "\n"));
  return spawnSync(BASH, ["-c", 'export PATH="$(pwd)/stubs:$PATH"; exec bash run.sh "$@"', "run", ...args],
    { cwd, encoding: "utf8", env: { ...process.env, ...env }, timeout: 60000 });
};

// A server copy at the old commit, with a newer commit on main. npm and pm2 only
// note what they were asked; curl says the database is unreachable for any
// commit listed in ./broken.
function server({ broken = [] } = {}) {
  const dir = temp();
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.test", "-c", "core.autocrlf=false", ...args], { cwd: path.join(dir, cwd), encoding: "utf8" }).trim();
  const commit = (text) => { fs.writeFileSync(path.join(dir, "work", "version"), text); git("work", "add", "-A"); git("work", "commit", "-qm", text); return git("work", "rev-parse", "HEAD"); };
  git(".", "init", "-q", "--bare", "-b", "main", "origin.git");
  git(".", "clone", "-q", "origin.git", "work");
  git("work", "checkout", "-qb", "main");
  const old = commit("old");
  git("work", "push", "-q", "origin", "main");
  git(".", "clone", "-q", "origin.git", "app");
  const next = commit("new");
  git("work", "push", "-q", "origin", "main");
  git("work", "checkout", "-qb", "side");
  const side = commit("not released");
  git("work", "push", "-q", "origin", "side");

  script(path.join(dir, "stubs", "npm"), 'echo "npm $*" >> ../log');
  script(path.join(dir, "stubs", "pm2"), 'echo "pm2 $*" >> ../log');
  script(path.join(dir, "stubs", "curl"), 'if grep -q "$(git rev-parse HEAD)" ../broken; then echo \'{"db":"error"}\'; else echo \'{"db":"connected","status":"ok"}\'; fi');
  const commits = { old, next, side };
  fs.writeFileSync(path.join(dir, "broken"), broken.map((b) => commits[b]).join("\n") + "\nnone\n");
  return {
    ...commits, dir,
    deploy: (sha) => run(dir, read("scripts/deploy-server.sh"), [sha], { APP_DIR: "app", HEALTH_TRIES: "2", HEALTH_WAIT: "0" }),
    at: () => git("app", "rev-parse", "HEAD"),
    log: () => (fs.existsSync(path.join(dir, "log")) ? fs.readFileSync(path.join(dir, "log"), "utf8") : ""),
    remove: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}
const withServer = async (options, fn) => { const s = server(options); try { await fn(s); } finally { s.remove(); } };

module.exports = [
  ["no workflow can be started by a push", async () => {
    for (const w of workflows()) {
      // The health check may run on a schedule because it can change nothing.
      if (w.name === "health.yml") {
        assert.deepEqual(Object.keys(w.yaml.on).sort(), ["schedule", "workflow_dispatch"]);
        assert.deepEqual(w.yaml.permissions, {});
        assert.ok(!/secrets\.|uses:|ssh|-X |--data|environment:/.test(w.text), "the health check must stay read-only");
        continue;
      }
      assert.deepEqual(Object.keys(w.yaml.on), ["workflow_dispatch"], `${w.name} has other triggers`);
      assert.ok(!/SERVER_(HOST|USER|SSH_KEY)/.test(w.text), `${w.name} reads the old server's secrets`);
      for (const [, used] of w.text.matchAll(/uses:\s*(\S+)/g)) assert.match(used, /@[0-9a-f]{40}$/, "action not pinned to a commit");
    }
    const { jobs } = YAML.parse(read(".github/workflows/deploy.yml"));
    assert.equal(jobs.deploy.needs, "test");
    assert.equal(jobs.deploy.environment, "production");
    assert.match(jobs.test.if, /refs\/heads\/main.*inputs\.confirm == 'deploy'/);
  }],

  ["Vercel does not build main by itself, and still previews other branches", async () => {
    const vercel = JSON.parse(read("vercel.json"));
    assert.deepEqual(vercel.git.deploymentEnabled, { main: false });
    assert.deepEqual(vercel.rewrites, [{ source: "/(app|signup|docs|pricing|reset-password|beta|limitations|privacy|terms)", destination: "/index.html" },
    { source: "/(app|signup|docs|pricing|reset-password|beta|limitations|privacy|terms)/", destination: "/index.html" },
    { source: "/agent/(.*)", destination: "/index.html" }]);
  }],

  ["the workflow stops without its secrets and checks the server's identity", async () => {
    const dir = temp();
    try {
      script(path.join(dir, "stubs", "ssh"), 'echo "$*" > ssh-args; cat > ssh-input');
      const secrets = { PROD_HOST: "host.example.test", PROD_USER: "deployer", PROD_SSH_KEY: "not-a-real-key", PROD_KNOWN_HOSTS: "host.example.test ssh-ed25519 AAAA" };
      fs.mkdirSync(path.join(dir, "scripts"));
      fs.writeFileSync(path.join(dir, "scripts", "deploy-server.sh"), "echo released\n");
      const env = { HOME: ".", GITHUB_SHA: "a".repeat(40) };

      const missing = run(dir, deployStep().run, [], { ...env, ...secrets, PROD_KNOWN_HOSTS: "" });
      assert.equal(missing.status, 1, missing.stderr);
      assert.match(missing.stdout, /PROD_KNOWN_HOSTS is not set/);
      assert.ok(!fs.existsSync(path.join(dir, "ssh-args")), "ssh ran without the server's identity");

      const ok = run(dir, deployStep().run, [], { ...env, ...secrets });
      assert.equal(ok.status, 0, ok.stderr);
      const args = fs.readFileSync(path.join(dir, "ssh-args"), "utf8");
      assert.match(args, /StrictHostKeyChecking=yes .*deployer@host\.example\.test bash -s -- a{40}/);
      assert.equal(fs.readFileSync(path.join(dir, "ssh-input"), "utf8"), "echo released\n");
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  }],

  ["release: a good commit of main is installed, restarted and kept", async () => withServer({}, (s) => {
    const r = s.deploy(s.next);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(s.at(), s.next);
    assert.match(s.log(), /npm ci --omit=dev[\s\S]*pm2 restart aivil-api/);
  })],

  ["release: a commit that cannot reach the database is rolled back", async () => withServer({ broken: ["next"] }, (s) => {
    const r = s.deploy(s.next);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /Rolled back/);
    assert.equal(s.at(), s.old);
    assert.equal(s.log().match(/pm2 restart/g).length, 2);
  })],

  ["release: a failed rollback is said out loud", async () => withServer({ broken: ["next", "old"] }, (s) => {
    const r = s.deploy(s.next);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /ROLLBACK FAILED/);
  })],

  ["release: a short id, another branch or local edits change nothing", async () => withServer({}, (s) => {
    execFileSync("git", ["fetch", "-q", "origin", "side"], { cwd: path.join(s.dir, "app") });
    for (const sha of ["", "main", s.next.slice(0, 7), s.side, "0".repeat(40)]) assert.equal(s.deploy(sha).status, 2, `accepted ${sha}`);
    fs.writeFileSync(path.join(s.dir, "app", "version"), "edited on the server");
    assert.equal(s.deploy(s.next).status, 2);
    assert.equal(s.at(), s.old);
    assert.equal(s.log(), "", "something was installed or restarted");
  })],
];
