// A small local stand-in for the parts of Supabase that server-final.js uses,
// backed by an in-memory Postgres (PGlite) loaded with schema.sql.
// It is not Supabase: passing here does not prove the real service behaves the same.

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { PGlite } = require("@electric-sql/pglite");

const ident = (name) => {
  if (!/^[a-z_]+$/.test(name)) throw new Error(`Unsupported name: ${name}`);
  return `"${name}"`;
};

async function start(serviceKey) {
  // AIVIL_TEST_PG is set by real-postgres.js; otherwise use the in-memory PGlite.
  const db = process.env.AIVIL_TEST_PG ? await require("./psql-db").create() : new PGlite();
  await db.exec(fs.readFileSync(path.join(__dirname, "..", "..", "schema.sql"), "utf8"));

  const { rows } = await db.query(
    "select table_name, column_name from information_schema.columns where data_type = 'jsonb'"
  );
  const jsonColumns = new Set(rows.map((r) => `${r.table_name}.${r.column_name}`));
  const users = new Map(); // email -> { id, email, password }
  const expired = new Set(); // ids of users whose session has run out
  const mail = []; // password emails that would have been sent
  // Shaped like Supabase's access token: "amr" says how the session was opened.
  // The signature is not real; the stand-in checks nothing but the user id.
  const accessToken = (id, method = "password", ageSeconds = 0) => `stand-in.${Buffer.from(JSON.stringify({
    sub: id, amr: [{ method, timestamp: Math.floor(Date.now() / 1000) - ageSeconds }],
  })).toString("base64url")}.unsigned`;

  // Turns PostgREST filters (col=eq.value) into a WHERE clause.
  function where(params, values) {
    const parts = [];
    for (const [column, filter] of params) {
      if (["select", "order", "limit", "columns"].includes(column)) continue;
      const [, op, value] = filter.match(/^(eq|gte|lt|is|in)\.(.*)$/s) || [];
      if (!op) throw new Error(`Unsupported filter: ${column}=${filter}`);
      if (op === "in") {
        const list = value.replace(/^\(|\)$/g, "").split(",").map((v) => v.replace(/^"|"$/g, ""));
        parts.push(`${ident(column)} in (${list.map((v) => `$${values.push(v)}`).join(", ")})`);
      } else if (op === "is" && value === "null") parts.push(`${ident(column)} is null`);
      else {
        // PGlite wants real booleans, not the text from the URL.
        values.push(value === "true" ? true : value === "false" ? false : value);
        parts.push(`${ident(column)} ${{ eq: "=", gte: ">=", lt: "<", is: "is" }[op]} $${values.length}`);
      }
    }
    return parts.length ? ` where ${parts.join(" and ")}` : "";
  }

  function columnList(table, select) {
    if (!select || select === "*") return "*";
    return select.split(",").map((c) => {
      if (c === "*") return "*";
      if (table === "api_keys" && c === "developers(*)") {
        return "(select row_to_json(d) from developers d where d.id = api_keys.developer_id) as developers";
      }
      return ident(c);
    }).join(", ");
  }

  // row_to_json gives numbers and timestamps the same shape PostgREST does.
  const run = async (sql, values) =>
    (await db.query(`with w as (${sql}) select coalesce(json_agg(w), '[]') as data from w`, values)).rows[0].data;

  async function rest(req, url, body) {
    const table = url.pathname.split("/").pop();
    const params = [...url.searchParams];
    const select = url.searchParams.get("select");
    const values = [];
    const bind = (column, v) => {
      values.push(jsonColumns.has(`${table}.${column}`) && v !== null ? JSON.stringify(v) : v);
      return `$${values.length}`;
    };

    if (url.pathname.startsWith("/rest/v1/rpc/")) {
      const names = Object.keys(body);
      const args = names.map((n) => body[n] !== null && typeof body[n] === "object" ? JSON.stringify(body[n]) : body[n]);
      const sql = `select public.${ident(table)}(${names.map((n, i) => `${ident(n)} => $${i + 1}`)}) as r`;
      return { status: 200, data: (await run(sql, args))[0].r };
    }

    if (req.method === "HEAD") {
      const clause = where(params, values);
      const found = await run(`select count(*)::int as n from ${ident(table)}${clause}`, values);
      return { status: 200, headers: { "content-range": `*/${found[0].n}` } };
    }

    if (req.method === "GET") {
      if (select === "count") return { status: 200, data: await run(`select count(*)::int as count from ${ident(table)}`, values) };
      let sql = `select ${columnList(table, select)} from ${ident(table)}${where(params, values)}`;
      const order = url.searchParams.get("order");
      if (order) {
        const [column, direction] = order.split(".");
        sql += ` order by ${ident(column)} ${direction === "desc" ? "desc" : "asc"}`;
      }
      if (url.searchParams.has("limit")) sql += ` limit ${Number(url.searchParams.get("limit"))}`;
      return { status: 200, data: await run(sql, values) };
    }

    let sql;
    if (req.method === "POST") {
      const columns = Object.keys(body).filter((c) => body[c] !== undefined);
      sql = `insert into ${ident(table)} (${columns.map(ident)}) values (${columns.map((c) => bind(c, body[c]))})`;
    } else if (req.method === "PATCH") {
      const sets = Object.keys(body).map((c) => `${ident(c)} = ${bind(c, body[c])}`);
      sql = `update ${ident(table)} set ${sets}${where(params, values)}`;
    } else if (req.method === "DELETE") {
      sql = `delete from ${ident(table)}${where(params, values)}`;
    } else throw new Error(`Unsupported method: ${req.method}`);

    const data = await run(`${sql} returning ${columnList(table, select)}`, values);
    return { status: req.method === "POST" ? 201 : 200, data };
  }

  const links = new Map(); // unopened emailed links: token hash to user

  function auth(req, url, body) {
    if (req.method === "POST" && url.pathname === "/auth/v1/admin/users") {
      if (users.has(body.email)) return { status: 422, data: { msg: "User already registered" } };
      const user = { id: crypto.randomUUID(), email: body.email };
      users.set(body.email, { ...user, password: body.password });
      return { status: 200, data: user };
    }
    // Like Supabase, the answer is the same whether or not the account exists.
    if (req.method === "POST" && url.pathname === "/auth/v1/recover") {
      const user = users.get(body.email);
      if (user) mail.push({ email: user.email, userId: user.id, redirectTo: url.searchParams.get("redirect_to") });
      return { status: 200, data: {} };
    }
    if (req.method === "POST" && url.pathname === "/auth/v1/token") {
      const user = users.get(body.email);
      if (!user || user.password !== body.password) {
        return { status: 400, data: { error: "invalid_grant", error_description: "Invalid login credentials" } };
      }
      return { status: 200, data: {
        access_token: accessToken(user.id), refresh_token: "unused", token_type: "bearer",
        expires_in: 3600, user: { id: user.id, email: user.email },
      } };
    }
    // The harness asks for a recovery link with the service key, then opens it. The
    // link works once, and the session it opens came from email, not a password.
    if (req.method === "POST" && url.pathname === "/auth/v1/admin/generate_link") {
      if (req.headers.authorization !== `Bearer ${serviceKey}`) return { status: 401, data: { msg: "not the service role" } };
      const user = users.get(body.email);
      if (!user) return { status: 404, data: { msg: "User not found" } };
      const hash = crypto.randomBytes(24).toString("hex");
      links.set(hash, user);
      return { status: 200, data: { id: user.id, email: user.email, action_link: "unused", hashed_token: hash, verification_type: body.type } };
    }
    if (req.method === "POST" && url.pathname === "/auth/v1/verify") {
      const user = links.get(body.token_hash);
      if (!user) return { status: 403, data: { msg: "Email link is invalid or has expired" } };
      links.delete(body.token_hash);
      return { status: 200, data: {
        access_token: accessToken(user.id, "otp"), refresh_token: "unused", token_type: "bearer",
        expires_in: 3600, user: { id: user.id, email: user.email },
      } };
    }
    // What the harness asks before it writes anything.
    if (req.method === "GET" && url.pathname === "/auth/v1/settings") return { status: 200, data: {} };
    if (req.method === "GET" && url.pathname === "/auth/v1/admin/users") {
      return req.headers.authorization === `Bearer ${serviceKey}`
        ? { status: 200, data: { users: [] } } : { status: 401, data: { msg: "not the service role" } };
    }
    const byToken = () => {
      const payload = (req.headers.authorization || "").match(/^Bearer stand-in\.([\w-]+)\.unsigned$/)?.[1];
      const id = payload && JSON.parse(Buffer.from(payload, "base64url")).sub;
      return [...users.values()].find((u) => u.id === id && !expired.has(u.id));
    };
    if (req.method === "POST" && url.pathname === "/auth/v1/logout") return { status: 204 };
    if (req.method === "GET" && url.pathname === "/auth/v1/user") {
      const user = byToken();
      return user ? { status: 200, data: { id: user.id, email: user.email } } : { status: 403, data: { msg: "invalid token" } };
    }
    if (req.method === "PUT" && url.pathname.startsWith("/auth/v1/admin/users/")) {
      const user = [...users.values()].find((u) => url.pathname.endsWith(u.id));
      if (!user) return { status: 404, data: { msg: "User not found" } };
      user.password = body.password;
      return { status: 200, data: { id: user.id, email: user.email } };
    }
    return { status: 404, data: { msg: `Not in the stand-in: ${req.method} ${url.pathname}` } };
  }

  const errors = [];
  // Tests add "METHOD table" here to make that database call fail.
  const fail = new Set();
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", async () => {
      let out;
      try {
        const url = new URL(req.url, "http://localhost");
        const body = raw ? JSON.parse(raw) : {};
        if (url.pathname.startsWith("/auth/")) {
          out = fail.has(`${req.method} ${url.pathname.split("/").pop()}`)
            ? { status: 500, data: { msg: "auth unavailable" } } : auth(req, url, body);
        }
        // Like row level security with no policies: only the service key gets in.
        else if (req.headers.authorization !== `Bearer ${serviceKey}`) {
          out = { status: 401, data: { code: "42501", message: "permission denied: not the service role" } };
          errors.push(out.data.message);
        } else if (fail.has(`${req.method} ${url.pathname.split("/").pop()}`)) {
          out = { status: 500, data: { code: "XX000", message: "INTERNAL-DB-DETAIL relation secrets at 10.0.0.5" } };
        } else {
          out = await rest(req, url, body);
          // .single() asks for exactly one object.
          if (out.data && (req.headers.accept || "").includes("vnd.pgrst.object")) {
            out = out.data.length === 1
              ? { ...out, data: out.data[0] }
              : { status: 406, data: { code: "PGRST116", message: "Expected exactly one row" } };
          }
        }
      } catch (e) {
        errors.push(`${req.method} ${req.url}: ${e.message}`);
        out = { status: 400, data: { code: e.code, message: e.message } };
      }
      res.writeHead(out.status, { "content-type": "application/json", ...out.headers });
      res.end(out.data === undefined ? "" : JSON.stringify(out.data));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  // What the owner of the mailbox does with the emailed link, without the server.
  const setPassword = (email, password) => { users.get(email).password = password; };
  const passwordOf = (email) => users.get(email)?.password;

  return { url: `http://127.0.0.1:${server.address().port}`, db, errors, fail, expired, accessToken, mail, setPassword, passwordOf, close: () => server.close() };
}

module.exports = { start };
