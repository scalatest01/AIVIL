// The same query()/exec() as PGlite, run on a real PostgreSQL server through
// psql. Each call is its own connection, so concurrent requests really do run
// concurrently and contend for row locks. Test use only.
const { spawn } = require("child_process");
const path = require("path");
const crypto = require("crypto");

const psql = (database, sql) => new Promise((resolve, reject) => {
  const child = spawn(path.join(process.env.PGBIN, "psql"), [
    "-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1",
    "-h", "127.0.0.1", "-p", process.env.AIVIL_TEST_PG, "-U", "postgres", "-d", database,
  ], { env: { ...process.env, PGCLIENTENCODING: "UTF8" } });
  let out = "", err = "";
  child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
  child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
  child.on("error", reject);
  child.on("close", (code) => (code === 0 ? resolve(out.trim()) : reject(new Error(err.trim()))));
  child.stdin.end(sql);
});

const literal = (v) => {
  if (v === null || v === undefined) return "NULL";
  if (Array.isArray(v)) v = `{${v.map((x) => `"${String(x).replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
  return `'${String(v).replace(/'/g, "''")}'`;
};

async function create() {
  const name = `t_${crypto.randomBytes(8).toString("hex")}`;
  await psql("postgres", `create database ${name}`);
  return {
    database: name,
    psql: (sql) => psql(name, sql),
    exec: (sql) => psql(name, sql),
    async query(sql, values = []) {
      const text = sql.replace(/\$(\d+)/g, (_, n) => literal(values[n - 1]));
      if (/^\s*with /i.test(text)) return { rows: [{ data: JSON.parse(await psql(name, text)) }] };
      if (/^\s*select /i.test(text)) {
        return { rows: JSON.parse(await psql(name, `select coalesce(json_agg(q), '[]') from (${text}) q`)) };
      }
      await psql(name, text);
      return { rows: [] };
    },
  };
}

module.exports = { create };
