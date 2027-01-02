#!/usr/bin/env node
// A pretend shop for trying the web gate. It needs its own key, which only the
// gate has. Orders are written to orders.jsonl; nothing is bought or paid.
const fs = require("fs");
const http = require("http");

const KEY = process.env.SHOP_KEY;
const ORDERS = process.env.ORDERS || "orders.jsonl";
const PRICES = { box: 5, printer: 120 };
if (!KEY) { process.stderr.write("set SHOP_KEY\n"); process.exit(1); }

const server = http.createServer(async (req, res) => {
  const reply = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (req.headers.authorization !== `Bearer ${KEY}`) return reply(401, { error: "wrong key" });
  if (req.method === "GET" && req.url === "/products") return reply(200, PRICES);
  if (req.method !== "POST" || req.url !== "/orders") return reply(404, { error: "not found" });
  let text = "";
  for await (const part of req) text += part;
  const { item, quantity, total } = JSON.parse(text || "{}");
  // The shop charges its own price, and refuses a total that says otherwise.
  if (!Object.hasOwn(PRICES, item) || !Number.isInteger(quantity) || quantity < 1 || total !== PRICES[item] * quantity) {
    return reply(400, { error: "item, quantity and the matching total are required" });
  }
  fs.appendFileSync(ORDERS, JSON.stringify({ item, quantity, total, at: new Date().toISOString() }) + "\n");
  reply(201, { ordered: true, total });
});
server.listen(Number(process.env.PORT || 4000), process.env.HOST || "127.0.0.1", () => process.stdout.write(`pretend shop on ${server.address().port}\n`));
