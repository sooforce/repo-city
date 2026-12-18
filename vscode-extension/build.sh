#!/usr/bin/env bash
# Copies the site into media/ and packages the extension as a .vsix.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf media && mkdir -p media
for f in index.html style.css app.js analysis.js city.js deps.js github.js layout.js local.js config.js grep-worker.js scan-worker.js LICENSE; do cp "../$f" media/; done
cp -r ../vendor media/vendor
rm -rf media/vendor/sentry   # no error monitoring inside the editor
cp ../LICENSE LICENSE
npx --yes @vscode/vsce@3 package --no-dependencies --allow-missing-repository
