import os, re, shutil

# ----------------------------------------------------------------------------
# Assembles ../dist_static/index.html from this folder: skeleton.html (styles
# and markup) with supabase-js and the two app modules inlined. The page
# carries no data and no settings; supabase-config.js is copied beside it.
# ----------------------------------------------------------------------------
HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)

skeleton = open('skeleton.html').read()

# supabase-js is INLINED from a vendored copy, not pulled from a CDN. This
# page shares its web address, and so its sign-in session, with the family's
# other pages; an unpinned CDN tag would let a third party change the code
# running against that session.
#
# supabase.umd.local.js is @supabase/supabase-js 2.115.0 (the same file the
# bills and home trackers vendor). Refresh it deliberately:
#   curl -o supabase.umd.local.js \
#     https://cdn.jsdelivr.net/npm/@supabase/supabase-js@<version>/dist/umd/supabase.js
supabase_src = open('supabase.umd.local.js').read()
assert '</script' not in supabase_src.lower(), 'supabase.umd.local.js contains a literal </script sequence'
assert 'createClient' in supabase_src, 'supabase.umd.local.js does not look like the supabase-js UMD bundle'

SCRIPT_OPEN = '<script id="appscript">'
APP_PLACEHOLDER = '/*@@APP@@*/'
assert skeleton.count(SCRIPT_OPEN) == 1 and skeleton.count(APP_PLACEHOLDER) == 1
skeleton = skeleton.replace(
    SCRIPT_OPEN,
    '<script id="supabaselib">' + supabase_src + '</script>\n<script src="supabase-config.js"></script>\n' + SCRIPT_OPEN, 1)

modules = ['loan_logic.js', 'app.js']
parts = []
for name in modules:
    src = open(name).read()
    assert '</script' not in src.lower(), name + ' contains a literal </script sequence'
    parts.append('/* ===== ' + name + ' ===== */\n' + src)
final_html = skeleton.replace(APP_PLACEHOLDER, '\n' + '\n'.join(parts) + '\n', 1)

# ---------------------------------------------------------------------------
# Sanity checks.
# ---------------------------------------------------------------------------
# supabase-js (inlined) + supabase-config.js + appscript = 3
n_scripts = len(re.findall(r'<script[ >]', final_html, re.IGNORECASE))
assert n_scripts == 3, 'expected exactly 3 <script> tags, found %d' % n_scripts

# No third-party code or styles may be fetched at runtime.
external = re.findall(r'<(?:script|link)[^>]*\s(?:src|href)="(?:https?:)?//[^"]*"', final_html, re.IGNORECASE)
assert not external, 'page loads something from outside itself: ' + repr(external)

cfg = open('supabase-config.js').read()
key = re.search(r"SUPABASE_ANON_KEY\s*=\s*'([^']+)'", cfg).group(1)
assert key not in final_html, 'the publishable key was inlined into index.html'
assert not re.search(r'service_role|sb_secret|re_[A-Za-z0-9]{8,}_', cfg + ''.join(parts)), 'a secret key is in the page source'

# Leak guard: the only email addresses allowed in our own code are the demo
# ones at example.com. (supabase-js itself is excluded from this check.)
own = skeleton.split('<script id="supabaselib">')[0] + ''.join(parts)
emails = set(re.findall(r'[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}', own))
bad = sorted(e for e in emails if not e.endswith('@example.com'))
assert not bad, 'SECURITY: a real-looking email address is in the page: ' + repr(bad)

OUT = os.path.normpath(os.path.join(HERE, '..', 'dist_static'))
os.makedirs(OUT, exist_ok=True)
open(os.path.join(OUT, 'index.html'), 'w').write(final_html)
shutil.copyfile('supabase-config.js', os.path.join(OUT, 'supabase-config.js'))
print('built', os.path.join(OUT, 'index.html') + ':', len(final_html.encode('utf-8')), 'bytes')
