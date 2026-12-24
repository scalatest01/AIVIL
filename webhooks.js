// Outbound webhooks: which addresses may be called, and how deliveries are signed.
const crypto = require("crypto");
const dns = require("dns");
const https = require("https");
const net = require("net");

const PORTS = new Set(["", "443", "80", "8080", "8443"]);
const PRIVATE_NAMES = [".localhost", ".local", ".localdomain", ".internal", ".lan", ".home.arpa"];

const blockList = (type, subnets) => {
  const list = new net.BlockList();
  for (const [address, prefix] of subnets) list.addSubnet(address, prefix, type);
  return list;
};

// IPv4: everything that is not an ordinary public address.
const privateV4 = blockList("ipv4", [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]);
// IPv6: only global unicast is allowed, which leaves out loopback, link-local,
// unique-local, multicast, IPv4-mapped and NAT64 addresses. The ranges below are
// the parts of it that are reserved or that carry an IPv4 address inside them.
const globalV6 = blockList("ipv6", [["2000::", 3]]);
const reservedV6 = blockList("ipv6", [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]]);

const isPublicAddress = (address) => {
  const family = net.isIP(address);
  if (family === 4) return !privateV4.check(address, "ipv4");
  if (family !== 6 || address.includes("%")) return false;
  return globalV6.check(address, "ipv6") && !reservedV6.check(address, "ipv6");
};

// Checks what can be told from the text of a URL. What a name resolves to is
// checked at send time, because it can change after registration.
function checkWebhookUrl(url) {
  let parsed;
  try { parsed = new URL(url); } catch { return { error: "url is not valid" }; }
  if (parsed.protocol !== "https:") return { error: "Webhook URL must use HTTPS" };
  if (parsed.username || parsed.password) return { error: "Webhook URL must not contain a username or password" };
  if (!PORTS.has(parsed.port)) return { error: "Webhook URL uses a non-standard port" };
  const host = parsed.hostname.replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  const internal = net.isIP(host)
    ? !isPublicAddress(host)
    : !host.includes(".") || PRIVATE_NAMES.some((end) => host.endsWith(end));
  return internal ? { error: "Webhook URL cannot be an internal address" } : { parsed };
}

// Each developer gets their own secret. It is worked out from the server secret
// when needed and never stored; raising the version replaces it.
const deriveSecret = (serverSecret, developerId, version) =>
  "whsec_" + crypto.createHmac("sha256", serverSecret)
    .update(`aivil-webhook-v1\0${developerId}\0${version}`).digest("hex");

const signature = (secret, timestamp, deliveryId, body) =>
  "v1=" + crypto.createHmac("sha256", secret).update(`${timestamp}.${deliveryId}.${body}`).digest("hex");

// Sends one signed delivery, or rejects with the reason it was not delivered.
// The second argument exists for tests. The server never passes it.
async function deliver({ url, secret, event, data }, {
  resolve = dns.lookup, request = https.request, isPublic = isPublicAddress, timeoutMs = 5000,
} = {}) {
  // Stored URLs may be older than these rules.
  const { parsed, error } = checkWebhookUrl(url);
  if (error) throw new Error(error);

  const body = JSON.stringify({ event, data, timestamp: new Date().toISOString() });
  const id = crypto.randomUUID();
  const timestamp = String(Math.floor(Date.now() / 1000));

  // Node connects to exactly what this returns, so the address that is checked is
  // the address that is used: a second DNS answer cannot swap it (rebinding).
  // TLS still verifies the certificate against the host name.
  const lookup = (hostname, options, callback) => {
    resolve(hostname, { all: true, verbatim: true }, (err, addresses) => {
      if (err) return callback(err);
      if (!addresses.length || !addresses.every((a) => isPublic(a.address))) {
        return callback(new Error(`${hostname} resolves to a non-public address`));
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };

  await new Promise((done, fail) => {
    const req = request(parsed, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        "X-AIVIL-Event": event,
        "X-AIVIL-Delivery": id,
        "X-AIVIL-Timestamp": timestamp,
        "X-AIVIL-Signature": signature(secret, timestamp, id, body),
      },
      lookup,
      agent: false, // never reuse a connection that was not checked here
      signal: AbortSignal.timeout(timeoutMs),
    }, (res) => {
      // Redirects are not followed, and the response body is not wanted.
      if (res.statusCode >= 200 && res.statusCode < 300) done();
      else fail(new Error(`the receiver answered ${res.statusCode}`));
      res.destroy();
    });
    req.on("error", fail);
    req.end(body);
  });
}

module.exports = { isPublicAddress, checkWebhookUrl, deriveSecret, signature, deliver };
