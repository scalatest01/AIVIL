// Runs the whole suite against a throwaway PostgreSQL server on 127.0.0.1.
// Needs a local PostgreSQL install; set PGBIN if it is somewhere else.
const { spawnSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const PGBIN = process.env.PGBIN || "C:/Program Files/PostgreSQL/19/bin";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aivil-pg-"));
const data = path.join(dir, "data");
const port = String(55000 + Math.floor(Math.random() * 5000));

const run = (program, args, options = {}) => {
  const r = spawnSync(path.join(PGBIN, program), args, { stdio: "ignore", ...options });
  if (r.status !== 0) throw new Error(`${program} failed (${r.status ?? r.error?.message})`);
};

let failed = 1;
run("initdb", ["-D", data, "-U", "postgres", "-A", "trust", "-E", "UTF8", "--locale=C"]);
run("pg_ctl", ["-D", data, "-l", path.join(dir, "server.log"), "-w", "-o", `-p ${port} -h 127.0.0.1 -c max_connections=200`, "start"]);
try {
  const env = { ...process.env, PGBIN, AIVIL_TEST_PG: port, AIVIL_TEST_TIMEOUT: "120000" };
  failed = ["run.js", "phase1.js"].reduce((bad, file) => {
    const args = [path.join(__dirname, file), ...(file === "phase1.js" ? process.argv.slice(2) : [])];
    return bad + (spawnSync(process.execPath, args, { stdio: "inherit", env, cwd: __dirname }).status === 0 ? 0 : 1);
  }, 0);
} finally {
  run("pg_ctl", ["-D", data, "-m", "immediate", "stop"]);
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
