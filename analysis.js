// Repo City — analysis: start-here guide, packages, risky files, import scan,
// dependency health (OSV) and the exportable report.
import { CATEGORIES, KINDS, formatBytes } from './layout.js';
import { idb, loadFile, hasToken } from './github.js';
import { findImports } from './deps.js';

const base = (p) => p.slice(p.lastIndexOf('/') + 1);
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
// How to read a file's text: the data source's own reader (local folder, VS Code) or GitHub.
export const readOf = (data) => data.read || ((p) => loadFile(data.info, data.sha, p));
const IGNORED_DIR = /(^|\/)(node_modules|vendor|third_party|bower_components|__fixtures__|fixtures|testdata)\//;

// ---------------------------------------------------------------- start here
const ENTRY_PATTERNS = [
  /^src\/main\.(ts|tsx|js|jsx|mjs)$/, /^src\/index\.(ts|tsx|js|jsx|mjs)$/, /^source\/index\.(ts|tsx|js|mjs)$/, /^lib\/index\.(ts|js|mjs)$/, /^index\.(ts|js|mjs)$/, /^main\.(ts|js|mjs)$/,
  /^src\/app\.(ts|tsx|js|jsx)$/i, /^app\.(js|ts)$/, /^server\.(js|ts)$/, /^src\/server\.(ts|js)$/,
  /^main\.go$/, /^cmd\/[^/]+\/main\.go$/, /^src\/main\.rs$/, /^src\/lib\.rs$/,
  /^(src\/)?[\w-]+\/__main__\.py$/, /^main\.py$/, /^app\.py$/, /^manage\.py$/,
  /Application\.(java|kt)$/, /^Program\.cs$/, /^(public\/)?index\.html$/,
];
const MANIFEST_ORDER = ['package.json', 'pyproject.toml', 'setup.py', 'go.mod', 'Cargo.toml', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'composer.json', 'Gemfile', 'CMakeLists.txt', 'Makefile'];

export function startHere(data, history, pkgJson) {
  const stops = [];
  const seen = new Set();
  const has = (p) => data.byPath.has(p);
  const addFile = (path, title, why) => { if (path && has(path) && !seen.has(path)) { seen.add(path); stops.push({ kind: 'file', path, title, why }); } };
  const addDir = (path, title, why) => { if (path && data.dirByPath.has(path) && !seen.has(path + '/')) { seen.add(path + '/'); stops.push({ kind: 'dir', path, title, why }); } };
  const rootFiles = data.files.filter((f) => f.depth === 0);
  const find = (re) => data.files.find((f) => re.test(f.path));

  const readme = rootFiles.find((f) => /^readme(\.\w+)?$/i.test(f.name));
  if (readme) addFile(readme.path, 'Read the README', 'What the project does and how to run it.');
  const manifest = MANIFEST_ORDER.map((n) => rootFiles.find((f) => f.name === n)).find(Boolean) || rootFiles.find((f) => /\.(csproj|sln)$/.test(f.name));
  if (manifest) addFile(manifest.path, 'Project manifest', 'Dependencies, scripts and how the project is built.');

  let entries = 0;
  if (pkgJson) {
    const cands = [];
    const pushMain = (v) => { if (typeof v === 'string') cands.push(v.replace(/^\.\//, '')); };
    // "exports" can be a string, { ".": ... } or nested conditions like { import, require, default }.
    const walkExports = (x, depth = 0) => {
      if (depth > 4 || x == null) return;
      if (typeof x === 'string') { pushMain(x); return; }
      if (Array.isArray(x)) { x.forEach((y) => walkExports(y, depth + 1)); return; }
      if (typeof x === 'object') {
        if ('.' in x) { walkExports(x['.'], depth + 1); return; }
        for (const k of ['source', 'import', 'default', 'require', 'node', 'module']) if (k in x) { walkExports(x[k], depth + 1); return; }
      }
    };
    pushMain(pkgJson.source); walkExports(pkgJson.exports); pushMain(pkgJson.module); pushMain(pkgJson.main);
    if (typeof pkgJson.bin === 'string') pushMain(pkgJson.bin); else if (pkgJson.bin) Object.values(pkgJson.bin).forEach(pushMain);
    for (const c of cands) {
      if (entries >= 2) break;
      // prefer source over built output: dist/index.js -> src/index.ts (or source/, lib/)
      const stem = c.replace(/\.(d\.ts|m?js|cjs)$/, '');
      const rest = stem.replace(/^(dist|distribution|build|out|lib|esm|cjs|umd)\//, '');
      const tries = [c];
      for (const dir of ['src', 'source', 'lib', '']) for (const ext of ['.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx']) tries.push((dir ? dir + '/' : '') + rest + ext);
      const hit = tries.find((p) => has(p) && !seen.has(p));
      if (hit) { addFile(hit, 'Entry point', 'Where the program starts (from package.json).'); entries++; }
    }
  }
  for (const re of ENTRY_PATTERNS) {
    if (entries >= 2) break;
    const f = find(re);
    if (f && !seen.has(f.path)) { addFile(f.path, 'Entry point', 'Where the program starts. Read this to see how everything is wired together.'); entries++; }
  }

  // biggest code area
  const codeCount = new Map();
  for (const f of data.files) {
    if (KINDS[f.kind].id !== 'code' || f.depth === 0) continue;
    const parts = f.path.split('/');
    const key = parts.length > 2 && ['src', 'lib', 'app', 'packages', 'pkg', 'internal'].includes(parts[0]) ? parts.slice(0, 2).join('/') : parts[0];
    codeCount.set(key, (codeCount.get(key) || 0) + 1);
  }
  const areas = [...codeCount].sort((a, b) => b[1] - a[1]);
  if (areas[0]) addDir(areas[0][0], 'Largest code area', `${areas[0][1]} code files live here. Most of the work happens in this folder.`);

  if (history) {
    const isCode = (p) => KINDS[data.files[data.byPath.get(p)].kind].id === 'code';
    const hot = [...history.per.entries()].filter(([p]) => has(p) && isCode(p) && !seen.has(p) && !/(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|[^/]+\.lock|CHANGELOG[^/]*)$/i.test(p)).sort((a, b) => b[1].edits - a[1].edits)[0];
    if (hot) addFile(hot[0], 'Busiest file', `Edited ${hot[1].edits} times in the last ${history.commits} commits. This is where active work happens.`);
  }
  const ci = find(/^\.github\/workflows\/[^/]*(test|ci|build|check|main|lint)[^/]*\.ya?ml$/i) || find(/^\.github\/workflows\/[^/]+\.ya?ml$/);
  if (ci) addFile(ci.path, 'How it is tested', 'The CI workflow that builds and tests every change.');
  else { const mk = rootFiles.find((f) => f.name === 'Makefile'); if (mk) addFile(mk.path, 'Build commands', 'Common commands for building and testing.'); }

  // Where the tests live: the first folder named like tests/ (or the folder holding *_test files).
  const testDirs = new Map();
  for (const f of data.files) {
    if (KINDS[f.kind].id !== 'tests') continue;
    const parts = f.path.split('/');
    const at = parts.findIndex((p, k) => k < parts.length - 1 && /^(__tests__|tests?|specs?|e2e|integration)$/i.test(p));
    const key = at >= 0 ? parts.slice(0, at + 1).join('/') : dirOf(f.path);
    const e = testDirs.get(key) || { n: 0, first: f.path };
    e.n++; testDirs.set(key, e);
  }
  const t = [...testDirs].sort((a, b) => b[1].n - a[1].n)[0];
  if (t && t[0]) addDir(t[0], 'Where the tests are', `${t[1].n} test files. Tests show how the code is meant to be used.`);
  else if (t) addFile(t[1].first, 'Where the tests are', `Tests sit next to the code they check (${t[1].n} test files at the top level). They show how the code is meant to be used.`);

  const contributing = rootFiles.find((f) => /^contributing(\.\w+)?$/i.test(f.name)) || find(/^(\.github|docs)\/contributing(\.\w+)?$/i);
  if (contributing) addFile(contributing.path, 'How to contribute', 'Conventions and the process for making changes.');
  return stops.slice(0, 9);
}

// ---------------------------------------------------------------- packages (monorepos)
const MANIFEST_RE = /(^|\/)(package\.json|go\.mod|Cargo\.toml|pyproject\.toml|setup\.py|pom\.xml|build\.gradle(\.kts)?|composer\.json|[^/]+\.csproj)$/;
export function findPackages(data) {
  const roots = new Map();
  for (const f of data.files) {
    if (!MANIFEST_RE.test(f.path) || IGNORED_DIR.test(f.path) || /(^|\/)(examples?|templates?|e2e|test|tests|__tests__)\//.test(f.path)) continue;
    const d = dirOf(f.path);
    if (!d) continue;
    if (!roots.has(d)) roots.set(d, { path: d, name: base(d), manifest: f.path, files: 0, size: 0, langs: new Map() });
  }
  if (roots.size < 2) return { list: [], ofFile: new Map() };
  const sorted = [...roots.keys()].sort((a, b) => b.length - a.length);
  const ofFile = new Map();
  for (const f of data.files) {
    const r = sorted.find((p) => f.path.startsWith(p + '/'));
    if (!r) continue;
    const pkg = roots.get(r);
    ofFile.set(f.path, pkg);
    pkg.files++; pkg.size += f.size;
    pkg.langs.set(f.cat, (pkg.langs.get(f.cat) || 0) + f.size);
  }
  const list = [...roots.values()].sort((a, b) => b.size - a.size);
  list.forEach((p, i) => {
    p.index = i;
    const top = [...p.langs].sort((a, b) => b[1] - a[1])[0];
    p.language = top ? CATEGORIES[top[0]].name : '—';
  });
  return { list, ofFile };
}
// Read real package names from manifests (public repos: free).
export async function namePackages(data, pkgs) {
  await Promise.all(pkgs.list.slice(0, 40).map(async (p) => {
    try {
      const text = await readOf(data)(p.manifest);
      let m;
      if (p.manifest.endsWith('package.json')) { const j = JSON.parse(text); if (j.name) p.name = j.name; }
      else if ((m = /^module\s+(\S+)/m.exec(text))) p.name = m[1];
      else if ((m = /^\s*name\s*=\s*["']([^"']+)["']/m.exec(text))) p.name = m[1];
      else if ((m = /<artifactId>([^<]+)<\/artifactId>/.exec(text))) p.name = m[1];
    } catch { /* keep the folder name */ }
  }));
}

// ---------------------------------------------------------------- risky files
const ALERT_RULES = [
  { level: 'high', title: 'Environment file with possible secrets', re: /(^|\/)\.env(\.[\w-]+)?$/, not: /\.(example|sample|template|dist|defaults?|test)$/i },
  { level: 'high', title: 'Private key or certificate', re: /\.(pem|key|p12|pfx|jks|keystore|ppk|p8)$|(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i, not: /(public|\.pub)|\.(test|example)\./i },
  { level: 'high', title: 'Credentials or secrets file', re: /(^|\/)(credentials|secrets?|service[-_]?account[^/]*|client_secret[^/]*)\.(json|ya?ml|toml|xml|ini|txt|env)$|(^|\/)\.git-credentials$|\.htpasswd$|\.kdbx$/i, not: /example|sample|template/i },
  { level: 'medium', title: 'Package registry config (can hold tokens)', re: /(^|\/)(\.npmrc|\.pypirc|\.netrc|\.dockercfg|\.yarnrc\.yml)$|(^|\/)\.docker\/config\.json$/ },
  { level: 'medium', title: 'Terraform state (can hold secrets)', re: /\.tfstate(\.backup)?$/ },
  { level: 'medium', title: 'Database dump or file', re: /\.(sql\.gz|dump|bak|sqlite3?|db)$/i },
  { level: 'low', title: 'Dependency or cache folder committed', re: /(^|\/)(node_modules|__pycache__|\.pytest_cache|\.venv|venv)\// },
  { level: 'low', title: 'OS or editor junk files', re: /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$|\.(swp|swo)$/ },
  { level: 'low', title: 'Compiled files committed', re: /\.(pyc|class|o|obj|exe|dll)$/i },
];
export const LEVELS = { high: { name: 'High', color: '#F0533A' }, medium: { name: 'Medium', color: '#E3B341' }, low: { name: 'Low', color: '#8E949C' } };

export function findAlerts(data) {
  const groups = [];
  const ofFile = new Map();
  for (const r of ALERT_RULES) {
    const files = data.files.filter((f) => r.re.test(f.path) && !(r.not && r.not.test(f.path)));
    if (!files.length) continue;
    groups.push({ ...r, files });
    for (const f of files) if (!ofFile.has(f.path)) ofFile.set(f.path, r.level);
  }
  const big = data.files.filter((f) => f.size > 10 * 1024 * 1024);
  if (big.length) { groups.push({ level: 'low', title: 'Very large files (over 10 MB)', files: big }); for (const f of big) if (!ofFile.has(f.path)) ofFile.set(f.path, 'low'); }
  const order = { high: 0, medium: 1, low: 2 };
  groups.sort((a, b) => order[a.level] - order[b.level]);
  return { groups, ofFile, count: ofFile.size };
}

// ---------------------------------------------------------------- import scan (whole repo)
export const SCANNABLE = new Set(['TypeScript', 'JavaScript', 'Python', 'Go', 'Rust', 'Java / Kotlin', 'C / C++', 'Other code', 'Styles']);
export const scanLimit = (info) => (info.local ? 6000 : info.private ? (hasToken() ? 300 : 0) : 2500);
export function scanTargets(data) {
  return data.files.filter((f) => !f.ghost && SCANNABLE.has(CATEGORIES[f.cat].name) && f.size > 0 && f.size < 512 * 1024 && !IGNORED_DIR.test(f.path))
    .sort((a, b) => a.depth - b.depth || b.size - a.size).slice(0, scanLimit(data.info));
}

export const scanKey = (data) => `scan3:${data.full}:${data.sha}`;
export async function scanImports(data, onProgress) {
  const key = scanKey(data);
  const cached = await idb.get(key);
  if (cached) return buildGraph(data, cached.files, cached.scanned, cached.total);
  const targets = scanTargets(data);
  const total = data.files.filter((f) => SCANNABLE.has(CATEGORIES[f.cat].name)).length;
  const out = {};
  let next = 0, done = 0;
  const worker = async () => {
    while (next < targets.length) {
      const f = targets[next++];
      try {
        const text = await readOf(data)(f.path);
        const r = findImports(f.path, text, data.fileSet, data.dirSet, { goModule: data.goModule });
        out[f.path] = [r.targets.map((t) => (t.kind === 'dir' ? t.path + '/' : t.typeOnly ? '~' + t.path : t.path)), r.external];
      } catch { /* skip unreadable files */ }
      done++;
      if (onProgress && (done % 10 === 0 || done === targets.length)) onProgress(done, targets.length);
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  idb.set(key, { files: out, scanned: targets.length, total });
  return buildGraph(data, out, targets.length, total);
}

export function buildGraph(data, files, scanned, total) {
  const imports = new Map(), usedBy = new Map(), usedByDir = new Map(), external = new Map();
  for (const [path, [targets, ext]] of Object.entries(files)) {
    imports.set(path, targets.map((t) => (t.endsWith('/') ? { path: t.slice(0, -1), kind: 'dir' } : t.startsWith('~') ? { path: t.slice(1), kind: 'file', typeOnly: true } : { path: t, kind: 'file' })));
    external.set(path, ext);
    for (const t of targets) {
      if (t.endsWith('/')) { const k = t.slice(0, -1); if (!usedByDir.has(k)) usedByDir.set(k, []); usedByDir.get(k).push(path); continue; }
      const p = t.startsWith('~') ? t.slice(1) : t;
      if (!usedBy.has(p)) usedBy.set(p, []);
      usedBy.get(p).push(path);
    }
  }
  return { imports, usedBy, usedByDir, external, scanned, total, files: Object.keys(files).length };
}

// Folder-level dependencies for a district.
export function folderDeps(graph, dirPath) {
  const inside = (p) => p === dirPath || p.startsWith(dirPath + '/');
  const group = (p) => dirOf(p);
  const dependsOn = new Map(), usedBy = new Map();
  for (const [src, targets] of graph.imports) {
    const sIn = inside(src);
    for (const t of targets) {
      const tIn = inside(t.path);
      if (sIn && !tIn && !(t.kind === 'dir' && t.path === '' && dirPath)) { const g = t.kind === 'dir' ? t.path : group(t.path); dependsOn.set(g, (dependsOn.get(g) || 0) + 1); }
      if (sIn && t.kind === 'dir' && t.path === '' && dirPath) dependsOn.set('', (dependsOn.get('') || 0) + 1);
      if (!sIn && tIn) { const g = group(src); usedBy.set(g, (usedBy.get(g) || 0) + 1); }
    }
  }
  const ext = new Map();
  for (const [src, list] of graph.external) if (inside(src)) for (const x of list) ext.set(x, (ext.get(x) || 0) + 1);
  const top = (m) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 8);
  return { dependsOn: top(dependsOn), usedBy: top(usedBy), external: top(ext) };
}

// ---------------------------------------------------------------- dependency health
const ECO_FILES = [
  [/(^|\/)package\.json$/, 'npm'], [/(^|\/)requirements[^/]*\.txt$/, 'PyPI'], [/(^|\/)pyproject\.toml$/, 'PyPI'],
  [/(^|\/)go\.mod$/, 'Go'], [/(^|\/)Cargo\.toml$/, 'crates.io'], [/(^|\/)composer\.json$/, 'Packagist'], [/(^|\/)Gemfile\.lock$/, 'RubyGems'],
];
const cleanVersion = (v) => { const m = /\d+(\.\d+){0,3}([-.+][\w.]+)?/.exec(String(v || '')); return m ? m[0] : null; };

export function parseManifest(path, eco, text, lock) {
  const deps = [];
  const add = (name, ver, dev, exact) => { const v = cleanVersion(ver); if (name && v) deps.push({ name, version: v, ecosystem: eco, dev: !!dev, exact: !!exact, manifest: path }); };
  try {
    if (eco === 'npm') {
      const j = JSON.parse(text);
      const lockVer = (n) => lock && ((lock.packages && lock.packages['node_modules/' + n] && lock.packages['node_modules/' + n].version) || (lock.dependencies && lock.dependencies[n] && lock.dependencies[n].version));
      const pinned = (v) => /^=?\s*v?\d+\.\d+\.\d+/.test(String(v).trim());
      for (const [n, v] of Object.entries(j.dependencies || {})) { const lv = lockVer(n); add(n, lv || v, false, !!lv || pinned(v)); }
      for (const [n, v] of Object.entries(j.devDependencies || {})) { const lv = lockVer(n); add(n, lv || v, true, !!lv || pinned(v)); }
    } else if (eco === 'PyPI' && path.endsWith('.txt')) {
      for (const line of text.split('\n')) {
        const m = /^\s*([A-Za-z0-9_.-]+)(\[[^\]]*\])?\s*(==|>=|~=|===)\s*([\w.]+)/.exec(line);
        if (m) add(m[1], m[4], false, m[3] === '==' || m[3] === '===');
      }
    } else if (eco === 'PyPI') {
      const arr = /\bdependencies\s*=\s*\[([\s\S]*?)\]/.exec(text);
      if (arr) for (const s of arr[1].match(/["']([^"']+)["']/g) || []) {
        const m = /^["']\s*([A-Za-z0-9_.-]+)(\[[^\]]*\])?\s*(==|>=|~=)?\s*([\w.]+)?/.exec(s);
        if (m && m[4]) add(m[1], m[4], false, m[3] === '==');
      }
      const poetry = /\[tool\.poetry\.dependencies\]([\s\S]*?)(\n\[|$)/.exec(text);
      if (poetry) for (const m of poetry[1].matchAll(/^\s*([A-Za-z0-9_.-]+)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/gm)) if (m[1] !== 'python') add(m[1], m[2] || m[3]);
    } else if (eco === 'Go') {
      const body = (/require\s*\(([\s\S]*?)\)/.exec(text) || [, ''])[1] + '\n' + [...text.matchAll(/^require\s+(\S+\s+\S+)/gm)].map((m) => m[1]).join('\n');
      for (const m of body.matchAll(/^\s*([\w.\-/~]+)\s+v([\w.\-+]+)/gm)) add(m[1], m[2], /\/\/ indirect/.test(m[0]), true);
    } else if (eco === 'crates.io') {
      for (const sec of text.matchAll(/\[(dev-)?dependencies\]([\s\S]*?)(?=\n\[|$)/g)) {
        for (const m of sec[2].matchAll(/^\s*([A-Za-z0-9_-]+)\s*=\s*(?:"([^"]+)"|\{[^}]*version\s*=\s*"([^"]+)")/gm)) add(m[1], m[2] || m[3], !!sec[1]);
      }
    } else if (eco === 'Packagist') {
      const j = JSON.parse(text);
      for (const [n, v] of Object.entries({ ...(j.require || {}) })) if (n.includes('/')) add(n, v);
      for (const [n, v] of Object.entries({ ...(j['require-dev'] || {}) })) if (n.includes('/')) add(n, v, true);
    } else if (eco === 'RubyGems') {
      const specs = /GEM[\s\S]*?specs:\n([\s\S]*?)\n\n/.exec(text);
      if (specs) for (const m of specs[1].matchAll(/^ {4}([\w.-]+) \(([^)]+)\)$/gm)) add(m[1], m[2], false, true);
    }
  } catch { /* unreadable manifest */ }
  return deps;
}

// The OSV database, optionally through the Repo City backend (which adds browser access and caching).
export const osv = { base: 'https://api.osv.dev' };
const osvBases = () => [...new Set([osv.base, 'https://api.osv.dev'])];
async function osvPost(path, body) {
  let lastErr;
  for (const base of osvBases()) {
    for (const type of ['application/json', 'text/plain']) {
      try {
        const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': type }, body: JSON.stringify(body) });
        if (res.ok) return res.json();
        lastErr = new Error('OSV ' + res.status);
      } catch (e) { lastErr = e; }
    }
  }
  throw lastErr;
}
async function osvGet(path) {
  for (const base of osvBases()) {
    try { const r = await fetch(base + path); if (r.ok) return r.json(); } catch { /* try the next */ }
  }
  return null;
}

export async function checkDependencies(data, onProgress, { details: withDetails = true, maxManifests = 40, readFile = null } = {}) {
  const read = readFile || readOf(data);
  const manifests = [];
  for (const f of data.files) {
    if (IGNORED_DIR.test(f.path)) continue;
    const e = ECO_FILES.find(([re]) => re.test(f.path));
    if (e) manifests.push({ path: f.path, eco: e[1] });
  }
  const list = manifests.slice(0, maxManifests);
  const deps = [];
  let i = 0;
  for (const m of list) {
    onProgress && onProgress(`Reading ${m.path}`);
    try {
      const text = await read(m.path);
      let lock = null;
      if (m.eco === 'npm') {
        const lp = (dirOf(m.path) ? dirOf(m.path) + '/' : '') + 'package-lock.json';
        if (data.byPath.has(lp) && data.files[data.byPath.get(lp)].size < 8 * 1024 * 1024) { try { lock = JSON.parse(await read(lp)); } catch { lock = null; } }
      }
      deps.push(...parseManifest(m.path, m.eco, text, lock));
    } catch { /* skip */ }
    i++;
  }
  // de-duplicate by ecosystem + name + version
  const uniq = new Map();
  for (const d of deps) {
    const k = `${d.ecosystem}|${d.name}|${d.version}`;
    if (!uniq.has(k)) uniq.set(k, { ...d, manifests: [d.manifest] });
    else uniq.get(k).manifests.push(d.manifest);
  }
  const packages = [...uniq.values()];
  if (!packages.length) return { manifests: list.map((m) => m.path), packages: [], vulnerable: [], error: null };
  onProgress && onProgress(`Checking ${packages.length} packages against the OSV database`);
  let results;
  try {
    const out = [];
    for (let s = 0; s < packages.length; s += 900) {
      const chunk = packages.slice(s, s + 900);
      const r = await osvPost('/v1/querybatch', { queries: chunk.map((p) => ({ package: { name: p.name, ecosystem: p.ecosystem }, version: p.version })) });
      out.push(...(r.results || []));
    }
    results = out;
  } catch {
    return { manifests: list.map((m) => m.path), packages, vulnerable: [], error: 'Could not reach the OSV vulnerability database from this browser.' };
  }
  const vulnerable = [];
  packages.forEach((p, k) => { const v = results[k] && results[k].vulns; if (v && v.length) vulnerable.push({ ...p, ids: v.map((x) => x.id) }); });
  // details for the first few vulnerabilities (summary + severity)
  const ids = withDetails ? [...new Set(vulnerable.flatMap((v) => v.ids))].slice(0, 40) : [];
  const details = new Map();
  await Promise.all(ids.map(async (id) => {
    const j = await osvGet('/v1/vulns/' + encodeURIComponent(id));
    if (j) details.set(id, { summary: j.summary || (j.details || '').slice(0, 140), severity: (j.database_specific && j.database_specific.severity) || null, aliases: j.aliases || [] });
  }));
  const rank = { CRITICAL: 0, HIGH: 1, MODERATE: 2, MEDIUM: 2, LOW: 3 };
  for (const v of vulnerable) {
    v.details = v.ids.map((id) => ({ id, ...(details.get(id) || {}) }));
    v.worst = v.details.map((d) => d.severity).filter(Boolean).sort((a, b) => (rank[a] ?? 9) - (rank[b] ?? 9))[0] || null;
  }
  vulnerable.sort((a, b) => (rank[a.worst] ?? 9) - (rank[b.worst] ?? 9) || b.ids.length - a.ids.length);
  return { manifests: list.map((m) => m.path), packages, vulnerable, error: null };
}

// Map an import name (as written in code) to a package name in a manifest.
const PY_ALIAS = { yaml: 'pyyaml', cv2: 'opencv-python', pil: 'pillow', sklearn: 'scikit-learn', bs4: 'beautifulsoup4', dateutil: 'python-dateutil', jwt: 'pyjwt', dotenv: 'python-dotenv', jose: 'python-jose', magic: 'python-magic', docx: 'python-docx', serial: 'pyserial', usb: 'pyusb', crypto: 'pycryptodome' };
const norm = (s) => s.toLowerCase().replace(/_/g, '-');
export function filesUsingVulnerable(graph, vulnerable) {
  const out = new Map();
  if (!graph || !vulnerable.length) return out;
  const names = vulnerable.map((v) => ({ v, n: norm(v.name), eco: v.ecosystem }));
  for (const [path, ext] of graph.external) {
    for (const x of ext) {
      const nx = norm(x);
      const hit = names.find(({ n, eco }) => n === nx || (eco === 'PyPI' && (PY_ALIAS[nx] === n)) || (eco === 'Go' && (x === n || x.startsWith(n + '/'))));
      if (hit) { if (!out.has(path)) out.set(path, []); out.get(path).push(hit.v.name); }
    }
  }
  return out;
}

// ---------------------------------------------------------------- risk
export function riskScores(data, history) {
  const out = new Map();
  if (!history || !history.maxEdits) return { map: out, top: [] };
  const maxLog = Math.log1p(data.files.reduce((m, f) => Math.max(m, f.size), 0)) || 1;
  for (const f of data.files) {
    const h = history.per.get(f.path);
    if (!h || KINDS[f.kind].id !== 'code') continue;
    out.set(f.path, (h.edits / history.maxEdits) * (Math.log1p(f.size) / maxLog));
  }
  const maxR = Math.max(0, ...out.values()) || 1;
  for (const [k, v] of out) out.set(k, v / maxR);
  const top = [...out].sort((a, b) => b[1] - a[1]).slice(0, 8);
  return { map: out, top };
}

// ---------------------------------------------------------------- report
export function buildReport(ctx) {
  const { data, history, risk, alerts, deps, graph, pkgs, stops, langs } = ctx;
  const i = data.info;
  const L = [];
  const date = new Date().toISOString().slice(0, 10);
  L.push(`# ${i.full_name} — code report`, '');
  L.push(i.local ? `Generated by [Repo City](${ctx.siteUrl}) on ${date}, from a local folder.` : `Generated by [Repo City](${ctx.siteUrl}?repo=${i.full_name}) on ${date}, from branch \`${data.ref}\` at commit \`${data.sha.slice(0, 7)}\`.`, '');
  if (i.description) L.push(`> ${i.description}`, '');
  L.push('## Overview', '', '| | |', '| --- | --- |',
    `| Files | ${data.root.count.toLocaleString()} |`, `| Folders | ${data.root.folderCount.toLocaleString()} |`, `| Total size | ${formatBytes(data.root.size)} |`,
    ...(i.local ? [] : [`| Stars | ${i.stargazers_count.toLocaleString()} |`, `| Main language | ${i.language || '—'} |`, `| License | ${(i.license && i.license.spdx_id) || '—'} |`]), '');
  L.push('### Languages by size', '', ...langs.map((s) => `- ${s.name}: ${s.pct < 1 ? '<1' : Math.round(s.pct)}%`), '');
  if (pkgs && pkgs.list.length) {
    L.push('## Packages', '', '| Package | Folder | Files | Size | Language |', '| --- | --- | --- | --- | --- |',
      ...pkgs.list.map((p) => `| ${p.name} | \`${p.path}\` | ${p.files} | ${formatBytes(p.size)} | ${p.language} |`), '');
  }
  if (stops.length) {
    L.push('## Start here', '', 'A suggested reading order for someone new to the codebase:', '',
      ...stops.map((s, k) => `${k + 1}. **${s.title}** — \`${s.path}${s.kind === 'dir' ? '/' : ''}\`. ${s.why}`), '');
  }
  L.push('## Risky files', '');
  if (!alerts.groups.length) L.push('No risky files found by name.', '');
  else for (const g of alerts.groups) L.push(`- **${LEVELS[g.level].name}: ${g.title}** (${g.files.length})`, ...g.files.slice(0, 10).map((f) => `  - \`${f.path}\``), ...(g.files.length > 10 ? [`  - …and ${g.files.length - 10} more`] : []));
  L.push('', '_Checked by file name only. Open each file to confirm whether it holds real secrets._', '');
  L.push('## Hotspots and refactoring candidates', '');
  if (!history) L.push('_Not included: commit history was not loaded. Use "Find hotspots" in Repo City first._', '');
  else {
    L.push(`Based on the last ${history.commits} commits (${new Date(history.oldest).toISOString().slice(0, 10)} to ${new Date(history.newest).toISOString().slice(0, 10)}).`, '');
    const hot = [...history.per.entries()].filter(([p]) => data.byPath.has(p)).sort((a, b) => b[1].edits - a[1].edits).slice(0, 10);
    L.push('### Most edited files', '', '| File | Edits |', '| --- | --- |', ...hot.map(([p, e]) => `| \`${p}\` | ${e.edits} |`), '');
    if (risk.top.length) {
      L.push('### Refactoring candidates (big and often changed)', '', '| File | Size | Edits | Risk |', '| --- | --- | --- | --- |',
        ...risk.top.map(([p, r]) => `| \`${p}\` | ${formatBytes(data.files[data.byPath.get(p)].size)} | ${history.per.get(p).edits} | ${Math.round(r * 100)} |`), '');
    }
  }
  L.push('## Dependency health', '');
  if (!deps) L.push('_Not included: dependencies were not checked._', '');
  else if (deps.error) L.push(`_${deps.error}_`, '');
  else {
    L.push(`Checked ${deps.packages.length} packages from ${deps.manifests.length} manifest file(s) against the [OSV](https://osv.dev) database.`, '');
    if (!deps.vulnerable.length) L.push('No known vulnerabilities found.', '');
    else {
      L.push('| Package | Version | Ecosystem | Severity | Advisories |', '| --- | --- | --- | --- | --- |',
        ...deps.vulnerable.map((v) => `| ${v.name} | ${v.version}${v.exact ? '' : ' (from range)'} | ${v.ecosystem} | ${v.worst || '—'} | ${v.ids.slice(0, 4).map((id) => `[${id}](https://osv.dev/vulnerability/${id})`).join(', ')}${v.ids.length > 4 ? ` +${v.ids.length - 4}` : ''} |`), '');
      L.push('_Versions marked "from range" are the lowest version allowed by the manifest, so the installed version may already be fixed._', '');
    }
  }
  if (graph) {
    const most = [...graph.usedBy].sort((a, b) => b[1].length - a[1].length).slice(0, 10);
    L.push('## Most imported files', '', `From scanning ${graph.files.toLocaleString()} source files.`, '', '| File | Imported by |', '| --- | --- |', ...most.map(([p, l]) => `| \`${p}\` | ${l.length} files |`), '');
  }
  if (ctx.unused) {
    L.push('## Possibly unused files', '');
    if (!ctx.unused.length) L.push('Every scanned file is imported somewhere.', '');
    else L.push(`Nothing in the repo imports these ${ctx.unused.length} file(s). Frameworks sometimes load files by name, so check before deleting.`, '', ...ctx.unused.slice(0, 40).map((p) => `- \`${p}\``), ...(ctx.unused.length > 40 ? [`- …and ${ctx.unused.length - 40} more`] : []), '');
  }
  if (ctx.cycles) {
    L.push('## Import cycles', '');
    if (!ctx.cycles.groups.length) L.push('No circular imports found.', '');
    else L.push(`${ctx.cycles.groups.length} group(s) of files import each other in a loop:`, '', ...ctx.cycles.groups.slice(0, 15).map((g) => `- ${g.chain.map((p) => '`' + p + '`').join(' → ')}${g.files.length > g.chain.length - 1 ? ` (${g.files.length} files involved)` : ''}`), '');
  }
  const largest = [...data.files].sort((a, b) => b.size - a.size).slice(0, 10);
  L.push('## Largest files', '', '| File | Size |', '| --- | --- |', ...largest.map((f) => `| \`${f.path}\` | ${formatBytes(f.size)} |`), '');
  return L.join('\n');
}

// Minimal Markdown → HTML for the PDF version of the report (input is our own report text).
export function reportHtml(md, title) {
  const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const inline = (s) => s.split(/(`[^`]+`)/).map((part) => (/^`[^`]+`$/.test(part)
    ? `<code>${esc(part.slice(1, -1))}</code>`
    : esc(part).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|\s)_([^_]+)_(?=$|\s|[.,:])/g, '$1<em>$2</em>')
      .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2">$1</a>'))).join('');
  const lines = md.split('\n');
  const out = [];
  let list = null;
  for (let k = 0; k < lines.length; k++) {
    const l = lines[k];
    if (/^\|/.test(l)) {
      const rows = [];
      while (k < lines.length && /^\|/.test(lines[k])) rows.push(lines[k++]);
      k--;
      const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      const body = rows.filter((r, n) => n !== 1);
      out.push('<table>' + body.map((r, n) => '<tr>' + cells(r).map((c) => (n === 0 ? `<th>${inline(c)}</th>` : `<td>${inline(c)}</td>`)).join('') + '</tr>').join('') + '</table>');
      continue;
    }
    const li = /^(\s*)(-|\d+\.)\s+(.*)$/.exec(l);
    if (li) {
      const tag = li[2] === '-' ? 'ul' : 'ol';
      if (!list) { list = tag; out.push(`<${tag}>`); }
      out.push(`<li${li[1] ? ' class="sub"' : ''}>${inline(li[3])}</li>`);
      continue;
    }
    if (list) { out.push(`</${list}>`); list = null; }
    if (/^# /.test(l)) out.push(`<h1>${inline(l.slice(2))}</h1>`);
    else if (/^## /.test(l)) out.push(`<h2>${inline(l.slice(3))}</h2>`);
    else if (/^### /.test(l)) out.push(`<h3>${inline(l.slice(4))}</h3>`);
    else if (/^> /.test(l)) out.push(`<blockquote>${inline(l.slice(2))}</blockquote>`);
    else if (l.trim()) out.push(`<p>${inline(l)}</p>`);
  }
  if (list) out.push(`</${list}>`);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font:11pt/1.5 Inter,system-ui,sans-serif;color:#111214;margin:0;padding:0}
    h1{font-size:22pt;margin:0 0 6pt}h2{font-size:15pt;margin:20pt 0 6pt;padding-top:8pt;border-top:1px solid #E3E4E8}h3{font-size:12pt;margin:12pt 0 4pt}
    table{border-collapse:collapse;width:100%;margin:6pt 0 10pt;font-size:10pt}th,td{text-align:left;padding:4pt 6pt;border-bottom:1px solid #E3E4E8;vertical-align:top}th{color:#5B606A;font-weight:600}
    code{font:9.5pt ui-monospace,Menlo,monospace;background:#F1F2F4;padding:1px 4px;border-radius:3px;word-break:break-all}
    blockquote{margin:0 0 10pt;color:#5B606A}a{color:#2F5BEA}li.sub{list-style:circle;margin-left:16pt}em{color:#5B606A}
    @page{margin:18mm}
  </style></head><body>${out.join('\n')}</body></html>`;
}

// ---------------------------------------------------------------- dead code + circular imports
// Files that nothing imports. Only for languages where files import files, and skipping
// entry points, tests, configs and folders that frameworks load by convention.
const FILE_IMPORT_LANGS = new Set(['TypeScript', 'JavaScript', 'Python', 'Styles']);
const CONVENTION_DIR = /(^|\/)(pages|app|routes|api|scripts|bin|cmd|examples?|demos?|docs?|benchmarks?|bench|stories|migrations|e2e|cypress|playwright|\.storybook|\.github|\.vscode|public|static|templates|fixtures|__mocks__|types|typings|@types|plugins|commands|hooks|tasks)\//i;
const CONVENTION_NAME = /(^|\/)((index|main|cli|server|app|setup|conftest|manage|wsgi|asgi|__init__|__main__|global|globals|polyfills?|env|vite-env|next-env|middleware|instrumentation|layout|page|route|loading|error|not-found)\.[a-z]+|[^/]*\.(config|conf|setup|stories|story|d|spec|test|bench|worker)\.[a-z]+|setup\.py|noxfile\.py|fabfile\.py|tasks\.py)$/i;
export function unusedFiles(data, graph, stops, pkgs) {
  if (!graph) return [];
  const entry = new Set(stops.filter((s) => s.kind === 'file').map((s) => s.path));
  const out = [];
  for (const f of data.files) {
    if (KINDS[f.kind].id !== 'code' || !FILE_IMPORT_LANGS.has(CATEGORIES[f.cat].name)) continue;
    if (!graph.imports.has(f.path)) continue;            // not scanned
    if (graph.usedBy.has(f.path)) continue;              // something imports it
    if (entry.has(f.path) || IGNORED_DIR.test(f.path) || CONVENTION_DIR.test(f.path) || CONVENTION_NAME.test(f.path)) continue;
    if (f.depth === 0 && CATEGORIES[f.cat].name === 'Python') continue; // top-level scripts
    if (ENTRY_PATTERNS.some((re) => re.test(f.path))) continue;
    // In a monorepo, each package has its own entry files (loaded by package name, not by path).
    const pkg = pkgs && pkgs.ofFile && pkgs.ofFile.get(f.path);
    if (pkg) { const rel = f.path.slice(pkg.path.length + 1); if (ENTRY_PATTERNS.some((re) => re.test(rel)) || CONVENTION_DIR.test(rel)) continue; }
    out.push(f.path);
  }
  return out.sort();
}

// Groups of files that import each other in a loop (Tarjan's strongly connected components),
// each with one example chain for display.
export function findCycles(graph) {
  if (!graph) return { groups: [], files: new Set(), edges: [] };
  const adj = new Map();
  // Type-only imports are erased at build time, so they can't cause a runtime cycle.
  for (const [src, targets] of graph.imports) adj.set(src, targets.filter((t) => t.kind === 'file' && !t.typeOnly && graph.imports.has(t.path)).map((t) => t.path));
  let index = 0;
  const idx = new Map(), low = new Map(), onStack = new Set(), stack = [], groups = [];
  const strong = (v0) => {
    // iterative Tarjan to avoid deep recursion on big repos
    const work = [[v0, 0]];
    idx.set(v0, index); low.set(v0, index); index++; stack.push(v0); onStack.add(v0);
    while (work.length) {
      const top = work[work.length - 1];
      const [v, i] = top;
      const next = adj.get(v) || [];
      if (i < next.length) {
        top[1]++;
        const w = next[i];
        if (!idx.has(w)) { idx.set(w, index); low.set(w, index); index++; stack.push(w); onStack.add(w); work.push([w, 0]); }
        else if (onStack.has(w)) low.set(v, Math.min(low.get(v), idx.get(w)));
      } else {
        work.pop();
        if (work.length) { const u = work[work.length - 1][0]; low.set(u, Math.min(low.get(u), low.get(v))); }
        if (low.get(v) === idx.get(v)) {
          const comp = [];
          let w;
          do { w = stack.pop(); onStack.delete(w); comp.push(w); } while (w !== v);
          if (comp.length > 1 || (adj.get(v) || []).includes(v)) groups.push(comp);
        }
      }
    }
  };
  for (const v of adj.keys()) if (!idx.has(v)) strong(v);
  const files = new Set(groups.flat());
  const edges = [];
  for (const g of groups) {
    const inG = new Set(g);
    for (const s of g) for (const t of adj.get(s) || []) if (inG.has(t)) edges.push([s, t]);
  }
  const chain = (g) => {
    const inG = new Set(g);
    const start = [...g].sort()[0];
    const prev = new Map([[start, null]]);
    const q = [start];
    while (q.length) {
      const v = q.shift();
      for (const w of adj.get(v) || []) {
        if (!inG.has(w)) continue;
        if (w === start) { const path = [w]; for (let x = v; x; x = prev.get(x)) path.unshift(x); return path; }
        if (!prev.has(w)) { prev.set(w, v); q.push(w); }
      }
    }
    return [start, start];
  };
  return {
    groups: groups.sort((a, b) => b.length - a.length).map((g) => ({ files: g, chain: chain(g) })),
    files, edges,
  };
}
