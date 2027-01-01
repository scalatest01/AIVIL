// Test only: keeps the daily summary's emails on this computer and prints them.
const real = global.fetch;
global.fetch = async (url, options) => {
  if (!String(url).startsWith("https://api.resend.com/")) return real(url, options);
  process.stdout.write("EMAIL " + options.body + "\n");
  return new Response(JSON.stringify({ id: "test" }), { status: 200, headers: { "Content-Type": "application/json" } });
};
