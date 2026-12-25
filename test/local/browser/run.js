// Runs the browser tests in ./specs against build/. Needs Microsoft Edge (or set
// AIVIL_BROWSER=chrome). Pass the start of a file name to run only that one.
const fs = require("fs");
const path = require("path");
const util = require("util");

(async () => {
  let passed = 0, failed = 0;
  const only = process.argv[2];
  for (const file of fs.readdirSync(path.join(__dirname, "specs")).sort()) {
    if (only && !file.startsWith(only)) continue;
    console.log(`\n${file}`);
    for (const [name, fn] of require(`./specs/${file}`)) {
      try { await fn(); passed++; console.log(`  PASS  ${name}`); }
      catch (e) { failed++; console.log(`  FAIL  ${name}\n${util.inspect(e, { depth: 4 }).slice(0, 2000)}`); }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed || !passed ? 1 : 0);
})();
