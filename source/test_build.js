// Checks the built page:  node test_build.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const html = fs.readFileSync(path.join(__dirname, '..', 'dist_static', 'index.html'), 'utf8');
let failed = 0;
const ok = (name, cond) => { if (!cond) { failed++; console.log('FAIL ' + name); } };

ok('no script or stylesheet fetched from another site', !/<(script|link)[^>]*\s(src|href)="(https?:)?\/\//i.test(html));
ok('supabase-js is inlined', html.includes('<script id="supabaselib">') && html.includes('createClient'));
ok('settings come from supabase-config.js', html.includes('<script src="supabase-config.js"></script>'));
const cfg = fs.readFileSync(path.join(__dirname, '..', 'dist_static', 'supabase-config.js'), 'utf8');
ok('config points at the loans schema', /SUPABASE_SCHEMA\s*=\s*'loans'/.test(cfg));
ok('config holds a publishable key, not a secret one', /sb_publishable_/.test(cfg) && !/service_role|sb_secret/.test(cfg));

const app = html.split('<script id="appscript">')[1].split('</script>')[0];
try { new vm.Script(app); } catch (e) { ok('app script parses: ' + e.message, false); }
ok('money fields are not number boxes', !/type="number"/.test(app));
ok('sign-in cannot create accounts', /shouldCreateUser:\s*false/.test(app));
ok('the semester cards use the filtered list', /visibleTerms\(b, state\.txns\)/.test(app));
ok('parents cannot delete from the page', !/data-act="delete"/.test(app));
for (const src of ['loan_logic.js', 'app.js'])
  ok(src + ' is what was built', html.includes(fs.readFileSync(path.join(__dirname, src), 'utf8')));

console.log(failed ? `${failed} failed` : 'build checks passed');
process.exit(failed ? 1 : 0);
