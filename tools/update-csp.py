#!/usr/bin/env python3
"""Recompute the integrity hashes for the vendored three.js files and the CSP hashes
for index.html's inline scripts. Run after editing an inline <script> or upgrading three.js:
    python3 tools/update-csp.py
"""
import base64, hashlib, pathlib, re

root = pathlib.Path(__file__).resolve().parent.parent
html_path = root / 'index.html'
h = html_path.read_text()

def sri(rel):
    return 'sha384-' + base64.b64encode(hashlib.sha384((root / rel).read_bytes()).digest()).decode()

core, orbit = 'vendor/three/three.module.min.js', 'vendor/three/addons/controls/OrbitControls.js'
import_map = f'''<script type="importmap">
{{ "imports": {{
  "three": "./{core}",
  "three/addons/": "./vendor/three/addons/"
}},
  "integrity": {{
  "./{core}": "{sri(core)}",
  "./{orbit}": "{sri(orbit)}"
}} }}
</script>'''
h = re.sub(r'<script type="importmap">.*?</script>', lambda m: import_map, h, flags=re.S)

inline = re.findall(r'<script(?: type="importmap")?>(.*?)</script>', h, re.S)
hashes = ' '.join("'sha256-" + base64.b64encode(hashlib.sha256(s.encode()).digest()).decode() + "'" for s in inline)
csp = ("default-src 'self'; "
       f"script-src 'self' https://static.cloudflareinsights.com {hashes}; "
       "style-src 'self' 'unsafe-inline'; "
       "font-src 'self'; "
       "img-src 'self' data: blob: https://avatars.githubusercontent.com https://*.workers.dev; "
       "connect-src 'self' https://api.github.com https://raw.githubusercontent.com https://api.osv.dev https://*.workers.dev https://cloudflareinsights.com https://*.ingest.sentry.io https://*.ingest.us.sentry.io https://*.ingest.de.sentry.io; "
       "worker-src 'self'; frame-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'")
h = re.sub(r'<meta http-equiv="Content-Security-Policy" content="[^"]*">',
           f'<meta http-equiv="Content-Security-Policy" content="{csp}">', h)
html_path.write_text(h)
print(f'Updated index.html: {len(inline)} inline scripts hashed, three.js integrity pinned.')
