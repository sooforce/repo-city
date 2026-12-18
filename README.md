# Repo City

[![View as a city](https://sooforce.github.io/repo-city/badge.svg)](https://sooforce.github.io/repo-city/?repo=sooforce/repo-city)

See any GitHub repository as a 3D city. Folders become raised districts and files become buildings: **height = file size, color = language**.

**Live site:** https://sooforce.github.io/repo-city/

Everything runs in the browser with [three.js](https://threejs.org). There is no server or build step, and no sign-up.

## Features

- **3D city** you can orbit, pan and zoom. Hover a building to see the file; click it for details and a link to GitHub. Click a plate to inspect a folder.
- **Import arcs.** Click a file to read it and draw arcs to every file it imports. Works for JS/TS, Python, Go, Rust, CSS/SCSS, C/C++, Java/Kotlin, HTML and Markdown links.
- **Colour modes:** language, file kind (code, tests, docs, config, assets), activity (hotspots), last change, risk, package, risky files, vulnerable imports, unused files, import cycles, ownership, changes since your last visit, pull request and code search.
- **Hotspots.** Reads recent commits to find the most-edited files (25 commits without a token, 120 with one).
- **Filters** to hide tests, docs, config or assets.
- **Time-lapse.** Play the repo's history and watch the city grow (8 snapshots, or 16 with a token).
- **Night mode** with lit windows.
- **Fly mode.** Fly through the streets: WASD to move, drag to look, E/Q for up/down, Shift for speed. Phones get on-screen buttons.
- **Search** with `⌘K` / `Ctrl K` or `/`.
- **Share link** (`?repo=owner/name`, optional `&ref=branch`), **PNG export**, and a **README badge** you can copy for any repo.
- **Caching.** Commits and trees are stored in your browser, so revisiting a repo or its history uses no API requests.

### Understanding and health checks

- **Start here guide.** Finds the README, manifest, entry points, largest code area, busiest file, CI and tests, then gives a guided fly-through tour in reading order.
- **District summaries.** Click a folder to see its languages, file kinds, biggest files, which folders it depends on, which depend on it, and the outside packages it uses.
- **Monorepo awareness.** Detects packages (`package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml` and more), outlines each one on the map and adds a "Package" colour mode.
- **List view.** A sortable, filterable table of every file (size, edits, used by, risk) in the Files tab.
- **Risk map.** Size × change frequency highlights the best refactoring candidates.
- **Risky-file alerts.** Flags committed `.env` files, private keys, credential files, Terraform state, database dumps and junk files.
- **Dependency health.** Reads npm, PyPI, Go, crates.io, Packagist and RubyGems manifests and checks every package against the [OSV](https://osv.dev) vulnerability database. Files that import a vulnerable package light up.
- **Import map.** Scans the whole repo's imports (free for public repos) for "used by" lists and the most-imported files.
- **Report.** One click exports a Markdown or PDF summary for a team or a code review.
- **Browser extension.** Adds a "View as city" button to GitHub repo pages. See [`extension/`](extension/).

### Code health, navigation and sharing

- **Possibly unused files.** Code files that nothing imports, after an import scan (with a "Unused files" colour mode).
- **Import cycles.** Groups of files that import each other in a loop, drawn as red arcs.
- **Deep links.** The address bar always matches the view (`?repo=…&file=…&mode=…&cam=…`), so any URL can be shared or bookmarked.
- **Pins and notes.** Pin buildings and write notes. They're saved in your browser, or synced to your GitHub account with the backend.
- **Remembered settings.** Colour mode, filters and the open tab are remembered per repo.
- **Keyboard and screen readers.** Arrow keys move between buildings, Enter zooms in, P pins and Home shows everything. Every selection is announced.
- **Big repos.** The import scan runs in a background worker and can be cancelled. The city only redraws when something changes, and very large cities hide tiny buildings when zoomed out.
- **Clear errors.** Retry buttons, a live countdown when GitHub's limit is reached, an offline notice and a warning for partial file lists.

### Reviewing and day-to-day work

- **Local folders.** Click "Open a folder on your computer" or drag a folder onto the page. Files are read in your browser and never uploaded; `node_modules`, build output and `.gitignore`d paths are skipped.
- **Pull request mode.** Paste a PR link (`github.com/owner/repo/pull/123`) or use the toolbar's Pull request button. Changed buildings light up by status, deleted files stay as flat red ghosts, and a review tour walks through the changes in a sensible order.
- **What changed since your last visit.** Each repo's file list is remembered in your browser. Next time, new files, files that grew or shrank and deleted files (as ghosts) are highlighted.
- **Ownership map.** Colours each file by whoever changed the most of it recently and outlines bus-factor folders, where one person made at least 80% of the changes.
- **Search inside code.** Press Shift+Enter in the search box (or pick "Search inside files"). Matching files light up by number of matches; wrap the query in `/slashes/` for a regular expression.
- **Repo weather.** Live CI status for the default branch, plus open issues drawn as sun, clouds, rain or storms over the districts they mention. Refreshes every 3 minutes.
- **Showcase gallery.** Ready-made cities of famous repos on the landing page (`gallery/`).
- **First-visit hints.** Three short tips, shown once.
- **VS Code extension.** Your open workspace as a live city beside your code. See [`vscode-extension/`](vscode-extension/).
- **Error monitoring (optional).** Paste a Sentry DSN into `config.js` to turn it on. No personal data is sent and tokens are stripped from URLs.

### Optional backend

The [`worker/`](worker/) folder is a Cloudflare Worker that adds a shared cache, "Sign in with GitHub", short links with per-repo link previews, synced pins, live badges and weekly watch emails. The site works fully without it. See [worker/README.md](worker/README.md) to set it up (about 15 minutes, free plan).
- Light and dark themes that follow your system, plus a phone layout.

## Tests

Every push and pull request runs the backend tests and the browser tests (`.github/workflows/ci.yml`). The site only deploys when they pass. To run them yourself:

```bash
node --test worker/test/worker.test.mjs
cd tests && npm install && npx playwright install chromium && npx playwright test
```

## Security

- three.js is served from this repo and pinned by an integrity hash, so there is no third-party script CDN.
- A strict Content Security Policy only allows the site's own scripts plus GitHub, OSV, Google Fonts and the backend. After editing an inline `<script>` in `index.html`, run `python3 tools/update-csp.py`.

## Run it locally

ES modules need a web server:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## Files

| File | What it does |
| --- | --- |
| `index.html` | Page structure, icons and social preview tags |
| `style.css` | Light and dark design tokens, layout and phone rules |
| `app.js` | Interface: routing, panel, search, colour modes, filters, time-lapse, fly, sharing |
| `city.js` | The 3D view: buildings, plates, arcs, night-window shader and fly camera |
| `layout.js` | Turns a file list into districts and buildings (squarified treemap) |
| `github.js` | GitHub API access with an IndexedDB cache |
| `deps.js` | Finds imports in source files and matches them to repo files |
| `analysis.js` | Start-here guide, packages, risky files, import scan, dependency health, risk and the report |
| `extension/` | Browser extension that adds a "View as city" button to GitHub |
| `config.js` | The backend's address (empty = no backend) |
| `scan-worker.js` | Background import scanner |
| `vendor/three/` | three.js r170, served from this repo and pinned by integrity hash |
| `worker/` | Optional Cloudflare Worker backend, with its own tests |
| `tests/` | Browser tests (Playwright) that run on every push |
| `tools/update-csp.py` | Recomputes the Content Security Policy and integrity hashes |
| `badge.svg`, `og.png` | README badge and social preview image |

## Limits

- GitHub allows 60 API requests per hour without a token. Opening a repo uses about 3; hotspots and time-lapse use more the first time. A token (saved only in your browser) raises the limit to 5,000.
- Height uses file size because the GitHub tree API doesn't report line counts.
- For repositories with more than 100,000 files, GitHub returns only part of the list.
- Import detection is pattern-based, so unusual import styles may be missed.
- Risky-file alerts check names only, and dependency versions taken from ranges are the lowest allowed version, so some findings need a human check.
