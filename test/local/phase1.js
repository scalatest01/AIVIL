// Runs the regression tests in ./tests. Each file exports [name, async fn] pairs.
const fs = require("fs");
const path = require("path");
const util = require("util");

(async () => {
  let passed = 0, failed = 0;
  const only = process.argv[2];
  for (const file of fs.readdirSync(path.join(__dirname, "tests")).sort()) {
    if (only && !file.startsWith(only)) continue;
    console.log(`\n${file}`);
    for (const [name, fn] of require(`./tests/${file}`)) {
      try { await fn(); passed++; console.log(`  PASS  ${name}`); }
      catch (e) { failed++; console.log(`  FAIL  ${name}\n${util.inspect(e, { depth: 8, maxStringLength: Infinity })}`); }
    }
  }
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
})();
