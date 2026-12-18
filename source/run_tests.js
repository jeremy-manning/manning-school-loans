#!/usr/bin/env node
// Runs the page-side suite. No dependencies, no npm install: `node run_tests.js`.
// (The database rules have their own suite: supabase/tests/run_db_tests.sh.)
const {execFileSync} = require('child_process');
let failed = 0;
for (const f of ['test_logic.js', 'test_build.js']) {
  console.log('\n== ' + f);
  try { execFileSync(process.execPath, [__dirname + '/' + f], {stdio:'inherit'}); } catch (e) { failed++; }
}
console.log(failed ? `\n${failed} test file(s) FAILED` : '\nAll test files passed.');
process.exit(failed ? 1 : 0);
