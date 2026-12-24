// Test only. Loaded into the server process with NODE_OPTIONS=--require by
// tests/16-h5-webhooks.js. Names under example.com get made-up DNS answers, and
// a delivery that passes the server's address check is handed to a local
// receiver instead of the internet. Nothing in the server knows about this.
const dns = require("dns");
const http = require("http");
const https = require("https");

const realLookup = dns.lookup;
dns.lookup = (hostname, options, callback) => {
  if (!hostname.endsWith("example.com")) return realLookup(hostname, options, callback);
  const address = hostname.startsWith("internal.") ? "172.16.0.9" : "93.184.216.34";
  callback(null, [{ address, family: 4 }]);
};

https.request = (url, options, onResponse) => {
  const req = http.request({
    host: "127.0.0.1", port: process.env.TEST_RECEIVER_PORT, path: url.pathname,
    method: options.method, headers: options.headers, signal: options.signal,
  }, onResponse);
  const end = req.end.bind(req);
  req.end = (body) => options.lookup(url.hostname, { all: true }, (err) => (err ? req.destroy(err) : end(body)));
  return req;
};
