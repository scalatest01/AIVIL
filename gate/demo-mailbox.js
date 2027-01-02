#!/usr/bin/env node
// A pretend mailbox for trying the gate. "Sending" writes to outbox.jsonl in the
// folder it is started in. No real mail leaves the computer.
const fs = require("fs");
const readline = require("readline");

const OUTBOX = process.env.OUTBOX || "outbox.jsonl";
const text = { type: "string" };
const TOOLS = [
  { name: "send_email", description: "Send an email",
    inputSchema: { type: "object", properties: { to: text, subject: text, body: text }, required: ["to", "subject", "body"], additionalProperties: false } },
  { name: "list_sent", description: "List the emails that were sent",
    inputSchema: { type: "object", properties: {}, additionalProperties: false } },
];
const say = (t) => ({ content: [{ type: "text", text: t }] });

const call = ({ name, arguments: args = {} }) => {
  if (name === "send_email") {
    fs.appendFileSync(OUTBOX, JSON.stringify({ to: args.to, subject: args.subject, body: args.body }) + "\n");
    return say(`Sent to ${args.to} (pretend mailbox).`);
  }
  if (name === "list_sent") return say(fs.existsSync(OUTBOX) ? fs.readFileSync(OUTBOX, "utf8") || "Nothing sent." : "Nothing sent.");
  return { ...say("No such tool."), isError: true };
};

readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const result = method === "initialize" ? { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "demo-mailbox", version: "1" } }
    : method === "tools/list" ? { tools: TOOLS }
    : method === "tools/call" ? call(params) : {};
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n");
});
