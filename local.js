// Repo City — read a folder from the user's computer (drag and drop or folder picker).
// Files never leave the browser.

// Folders that are generated, downloaded or tool-specific: skipped to keep the city about your code.
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', 'env', '__pycache__', '.mypy_cache', '.pytest_cache', '.ruff_cache', '.tox',
  '.next', '.nuxt', '.svelte-kit', '.turbo', '.parcel-cache', '.cache', '.gradle', '.idea', 'coverage', '.nyc_output',
  'dist', 'build', 'out', 'target', 'bin', 'obj', 'bower_components', 'vendor', 'Pods', 'DerivedData', '.terraform', '.serverless']);
const MAX_FILES = 150000;

// Very small .gitignore reader: plain names, folder names and *.ext patterns (the common cases).
function gitignoreRules(text) {
  const names = new Set(), exts = new Set(), paths = new Set();
  for (let line of text.split('\n')) {
    line = line.trim();
    if (!line || line.startsWith('#') || line.startsWith('!')) continue;
    line = line.replace(/\/$/, '');
    if (/^\*\.[\w.-]+$/.test(line)) exts.add(line.slice(1).toLowerCase());
    else if (!/[*?[\]]/.test(line)) { if (line.includes('/')) paths.add(line.replace(/^\//, '')); else names.add(line); }
  }
  return { names, exts, paths };
}
function ignored(path, rules) {
  const parts = path.split('/');
  if (parts.slice(0, -1).some((p) => SKIP_DIRS.has(p))) return true;
  if (!rules) return false;
  if (parts.some((p) => rules.names.has(p))) return true;
  const lower = path.toLowerCase();
  for (const e of rules.exts) if (lower.endsWith(e)) return true;
  for (const p of rules.paths) if (path === p || path.startsWith(p + '/')) return true;
  return false;
}

// From <input type="file" webkitdirectory>: a FileList whose names carry webkitRelativePath.
export async function fromFileList(list) {
  const arr = [...list];
  if (!arr.length) return null;
  const root = (arr[0].webkitRelativePath || arr[0].name).split('/')[0];
  const all = arr.map((f) => ({ path: (f.webkitRelativePath || f.name).split('/').slice(1).join('/'), file: f })).filter((x) => x.path);
  return finish(root, all);
}

// From a drop: DataTransferItems that can be opened as folder entries.
export async function fromDrop(items) {
  const entries = [...items].map((i) => (i.webkitGetAsEntry ? i.webkitGetAsEntry() : null)).filter(Boolean);
  if (!entries.length) return null;
  const dir = entries.find((e) => e.isDirectory);
  if (!dir) return { error: 'Drop a folder, not single files.' };
  const out = [];
  const readAll = (reader) => new Promise((resolve, reject) => {
    const acc = [];
    const next = () => reader.readEntries((batch) => { if (!batch.length) resolve(acc); else { acc.push(...batch); next(); } }, reject);
    next();
  });
  const fileOf = (entry) => new Promise((resolve, reject) => entry.file(resolve, reject));
  async function walk(entry, prefix) {
    if (out.length >= MAX_FILES) return;
    if (entry.isFile) { out.push({ path: prefix + entry.name, entry }); return; }
    if (SKIP_DIRS.has(entry.name) && prefix) return;
    const kids = await readAll(entry.createReader());
    for (const k of kids) await walk(k, entry === dir ? '' : prefix + entry.name + '/');
  }
  await walk(dir, '');
  // Resolve File objects (needed for sizes) in parallel batches.
  for (let i = 0; i < out.length; i += 200) {
    await Promise.all(out.slice(i, i + 200).map(async (x) => { try { x.file = await fileOf(x.entry); } catch { x.file = null; } delete x.entry; }));
  }
  return finish(dir.name, out.filter((x) => x.file));
}

async function finish(root, all) {
  const gi = all.find((x) => x.path === '.gitignore');
  let rules = null;
  if (gi) { try { rules = gitignoreRules(await gi.file.text()); } catch { rules = null; } }
  const kept = all.filter((x) => !ignored(x.path, rules)).slice(0, MAX_FILES);
  const files = new Map(kept.map((x) => [x.path, x.file]));
  return { name: root, files, skipped: all.length - kept.length, truncated: kept.length >= MAX_FILES };
}
