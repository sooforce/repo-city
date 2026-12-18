// Repo City — layout engine (no dependencies).
// Turns a GitHub file list into districts (folders) and buildings (files).

export const CATEGORIES = [
  { name: 'TypeScript', color: '#4F8CF7', ext: ['ts', 'tsx', 'mts', 'cts'] },
  { name: 'JavaScript', color: '#E3B341', ext: ['js', 'jsx', 'mjs', 'cjs'] },
  { name: 'Python', color: '#2FB5A3', ext: ['py', 'pyi', 'pyx', 'ipynb'] },
  { name: 'Go', color: '#7CC8E8', ext: ['go'] },
  { name: 'Rust', color: '#E0703E', ext: ['rs'] },
  { name: 'Java / Kotlin', color: '#C9564F', ext: ['java', 'kt', 'kts', 'scala', 'groovy'] },
  { name: 'C / C++', color: '#9C6ADE', ext: ['c', 'h', 'cc', 'cpp', 'cxx', 'hpp', 'hh', 'hxx', 'm', 'mm'] },
  { name: 'Other code', color: '#B5835A', ext: ['cs', 'rb', 'php', 'swift', 'dart', 'lua', 'ex', 'exs', 'erl', 'hs', 'clj', 'r', 'jl', 'zig', 'nim', 'pl', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'sql', 'vue', 'svelte', 'astro', 'elm', 'fs', 'ml', 'v', 'sol', 'wasm'] },
  { name: 'HTML', color: '#F2A07B', ext: ['html', 'htm', 'xhtml', 'ejs', 'hbs', 'njk', 'liquid', 'erb', 'twig'] },
  { name: 'Styles', color: '#D16BA5', ext: ['css', 'scss', 'sass', 'less', 'styl', 'pcss'] },
  { name: 'Docs', color: '#8E949C', ext: ['md', 'mdx', 'markdown', 'rst', 'txt', 'adoc', 'tex'] },
  { name: 'Config & data', color: '#3FB27F', ext: ['json', 'jsonc', 'json5', 'yaml', 'yml', 'toml', 'xml', 'ini', 'cfg', 'conf', 'env', 'lock', 'csv', 'tsv', 'graphql', 'gql', 'proto', 'properties', 'gradle', 'cmake', 'mk'] },
  { name: 'Assets', color: '#C7B9A2', ext: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'ico', 'bmp', 'tif', 'tiff', 'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov', 'woff', 'woff2', 'ttf', 'otf', 'eot', 'pdf', 'zip', 'gz', 'glb', 'gltf', 'obj', 'fbx'] },
  { name: 'Other', color: '#6E7380', ext: [] },
];
export const OTHER = CATEGORIES.length - 1;

const EXT = new Map();
CATEGORIES.forEach((c, i) => c.ext.forEach((e) => EXT.set(e, i)));
const DOCS = CATEGORIES.findIndex((c) => c.name === 'Docs');
const CONFIG = CATEGORIES.findIndex((c) => c.name === 'Config & data');
const NAMES = new Map([
  ['dockerfile', CONFIG], ['makefile', CONFIG], ['gemfile', CONFIG], ['procfile', CONFIG],
  ['.gitignore', CONFIG], ['.gitattributes', CONFIG], ['.editorconfig', CONFIG], ['.npmrc', CONFIG],
  ['.prettierrc', CONFIG], ['.eslintrc', CONFIG], ['.babelrc', CONFIG], ['.nvmrc', CONFIG],
  ['license', DOCS], ['licence', DOCS], ['readme', DOCS], ['changelog', DOCS], ['authors', DOCS],
  ['contributing', DOCS], ['notice', DOCS], ['codeowners', CONFIG],
]);

export function categorize(name) {
  const lower = name.toLowerCase();
  if (NAMES.has(lower)) return NAMES.get(lower);
  const dot = lower.lastIndexOf('.');
  if (dot <= 0) return OTHER;
  return EXT.get(lower.slice(dot + 1)) ?? OTHER;
}

// File kinds, used by the "File kind" colour mode and by filters.
export const KINDS = [
  { id: 'code', name: 'Code', color: '#4F8CF7' },
  { id: 'tests', name: 'Tests', color: '#E3B341' },
  { id: 'docs', name: 'Docs', color: '#8E949C' },
  { id: 'config', name: 'Config & data', color: '#3FB27F' },
  { id: 'assets', name: 'Assets', color: '#C7B9A2' },
];
const TEST_DIR = /(^|\/)(__tests__|__mocks__|tests?|specs?|e2e|cypress|testdata|fixtures|test-d|type-?tests?)\//i;
const TEST_FILE = /(\.|_)(test|spec|tests)\.[a-z0-9]+$|_test\.go$|(^|\/)test_[^/]+\.py$|Tests?\.(java|kt|cs|swift)$/i;
export function kindOf(path, cat) {
  const c = CATEGORIES[cat].name;
  if (c === 'Assets') return 4;
  if (TEST_DIR.test(path) || TEST_FILE.test(path)) return 1;
  if (c === 'Docs' || /^docs?\//i.test(path)) return 2;
  if (c === 'Config & data') return 3;
  return 0;
}

export function formatBytes(n) {
  if (!n) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n : n < 10 ? n.toFixed(1) : Math.round(n)) + ' ' + u[i];
}

function mkDir(name, path, parent) {
  return { name, path, parent, depth: parent ? parent.depth + 1 : 0, dirs: new Map(), files: [], count: 0, size: 0, folderCount: 0 };
}

// entries: GitHub tree items [{ path, type: 'blob' | 'tree' | 'commit', size }]
export function buildTree(entries) {
  const root = mkDir('', '', null);
  for (const e of entries) {
    if (e.type !== 'blob') continue;
    const parts = e.path.split('/');
    let d = root;
    for (let i = 0; i < parts.length - 1; i++) {
      let c = d.dirs.get(parts[i]);
      if (!c) { c = mkDir(parts[i], d.path ? d.path + '/' + parts[i] : parts[i], d); d.dirs.set(parts[i], c); }
      d = c;
    }
    const name = parts[parts.length - 1];
    const cat = categorize(name);
    const f = { name, path: e.path, size: e.size || 0, cat, kind: kindOf(e.path, cat), dir: d, depth: parts.length - 1, rank: 0 };
    if (e.ghost) f.ghost = e.ghost; // removed file, drawn as a flat outline
    d.files.push(f);
  }
  finalize(root);
  return root;
}

function finalize(d) {
  d.files.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
  d.files.forEach((f, i) => { f.rank = i + 1; });
  const real = d.files.filter((f) => !f.ghost);
  d.count = real.length;
  d.size = real.reduce((s, f) => s + f.size, 0);
  d.largest = real[0] || null;
  d.folderCount = 0;
  for (const c of d.dirs.values()) {
    finalize(c);
    d.count += c.count;
    d.size += c.size;
    d.folderCount += 1 + c.folderCount;
    if (c.largest && (!d.largest || c.largest.size > d.largest.size)) d.largest = c.largest;
  }
}

// ---------- squarified treemap ----------
export function squarify(items, rect) {
  const out = [];
  const total = items.reduce((s, i) => s + i.weight, 0);
  if (!total || rect.w <= 0 || rect.h <= 0) return out;
  const scale = (rect.w * rect.h) / total;
  const nodes = items.map((item) => ({ item, area: item.weight * scale })).sort((a, b) => b.area - a.area);
  let { x, y, w, h } = rect;
  let row = [];
  const worst = (r, len) => {
    let s = 0, max = 0, min = Infinity;
    for (const n of r) { s += n.area; if (n.area > max) max = n.area; if (n.area < min) min = n.area; }
    const s2 = s * s, l2 = len * len;
    return Math.max((l2 * max) / s2, s2 / (l2 * min));
  };
  let i = 0;
  while (i < nodes.length) {
    const len = Math.max(Math.min(w, h), 1e-9);
    if (!row.length || worst([...row, nodes[i]], len) <= worst(row, len)) { row.push(nodes[i]); i++; }
    else { ({ x, y, w, h } = placeRow(row, x, y, w, h, out)); row = []; }
  }
  if (row.length) placeRow(row, x, y, w, h, out);
  return out;
}

function placeRow(row, x, y, w, h, out) {
  const s = row.reduce((a, n) => a + n.area, 0);
  if (w >= h) {
    const cw = h > 0 ? s / h : 0;
    let cy = y;
    for (const n of row) { const rh = cw > 0 ? n.area / cw : 0; out.push({ item: n.item, x, y: cy, w: cw, h: rh }); cy += rh; }
    return { x: x + cw, y, w: w - cw, h };
  }
  const rh = w > 0 ? s / w : 0;
  let cx = x;
  for (const n of row) { const rw = rh > 0 ? n.area / rh : 0; out.push({ item: n.item, x: cx, y, w: rw, h: rh }); cx += rw; }
  return { x, y: y + rh, w, h: h - rh };
}

// ---------- city layout ----------
export const PLATE_H = 0.14;
const PAD = 0.55;
const FILE_AREA = 1.15;

function need(d) {
  let inner = d.files.length * FILE_AREA;
  for (const c of d.dirs.values()) inner += need(c);
  const side = Math.sqrt(inner) + 2 * PAD;
  d._need = side * side;
  return d._need;
}

export function layoutCity(root) {
  need(root);
  const side = Math.sqrt(root._need);
  const out = { buildings: [], plates: [], size: side, root, maxH: 0 };
  layoutDir(root, { x: 0, y: 0, w: side, h: side }, out);

  const maxSize = out.buildings.reduce((m, b) => Math.max(m, b.file.size), 0);
  const n = out.buildings.length;
  const maxH = Math.min(22, Math.max(2.5, 2.5 + Math.sqrt(n) * 0.22));
  const lm = Math.log1p(maxSize) || 1;
  out.heightFor = (size) => 0.12 + maxH * Math.pow(Math.log1p(size) / lm, 2.4);
  for (const b of out.buildings) {
    b.h = b.file.ghost ? 0.05 : out.heightFor(b.file.size);
    b.y = (b.file.dir.depth + 1) * PLATE_H;
  }
  out.maxH = maxH;
  return out;
}

function layoutDir(d, r, out) {
  out.plates.push({ dir: d, x: r.x, z: r.y, w: r.w, d: r.h, y: d.depth * PLATE_H });
  const pad = Math.min(PAD, r.w * 0.12, r.h * 0.12);
  const inner = { x: r.x + pad, y: r.y + pad, w: r.w - 2 * pad, h: r.h - 2 * pad };
  const items = [];
  for (const c of d.dirs.values()) items.push({ weight: c._need, dir: c });
  if (d.files.length) items.push({ weight: d.files.length * FILE_AREA, files: true });
  for (const p of squarify(items, inner)) {
    if (p.item.files) layoutFiles(d.files, p, out);
    else layoutDir(p.item.dir, p, out);
  }
}

function layoutFiles(files, r, out) {
  const n = files.length;
  if (r.w <= 0 || r.h <= 0) return;
  let cols = Math.max(1, Math.round(Math.sqrt((n * r.w) / r.h)));
  cols = Math.min(cols, n);
  const rows = Math.ceil(n / cols);
  const cell = Math.min(r.w / cols, r.h / rows);
  const ox = r.x + (r.w - cols * cell) / 2;
  const oz = r.y + (r.h - rows * cell) / 2;
  const foot = cell * 0.72;
  files.forEach((file, i) => {
    const col = i % cols, row = Math.floor(i / cols);
    out.buildings.push({ file, x: ox + col * cell + (cell - foot) / 2, z: oz + row * cell + (cell - foot) / 2, w: foot, h: 0, y: 0 });
  });
}

export function languageStats(root) {
  const stats = CATEGORIES.map((c, i) => ({ cat: i, name: c.name, color: c.color, size: 0, count: 0 }));
  (function walk(d) {
    for (const f of d.files) { if (f.ghost) continue; stats[f.cat].size += f.size; stats[f.cat].count++; }
    for (const c of d.dirs.values()) walk(c);
  })(root);
  const total = stats.reduce((s, x) => s + x.size, 0) || 1;
  const used = stats.filter((s) => s.count).sort((a, b) => b.size - a.size);
  const top = used.slice(0, 6);
  const rest = used.slice(6);
  if (rest.length) {
    const other = top.find((s) => s.cat === OTHER);
    const merged = { cat: OTHER, name: 'Other', color: CATEGORIES[OTHER].color, size: 0, count: 0 };
    for (const s of rest) { merged.size += s.size; merged.count += s.count; }
    if (other) { other.size += merged.size; other.count += merged.count; } else top.push(merged);
  }
  return top.map((s) => ({ ...s, pct: (s.size / total) * 100 }));
}

// ---------- demo data for the landing page ----------
function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function demoEntries(seed = 11) {
  const r = rng(seed);
  const spec = [
    ['src/components', 34, ['tsx', 'tsx', 'tsx', 'css']],
    ['src/components/ui', 22, ['tsx', 'tsx', 'css']],
    ['src/lib', 18, ['ts', 'ts', 'json']],
    ['src/pages', 14, ['tsx', 'ts']],
    ['src/styles', 10, ['css', 'scss']],
    ['server', 16, ['go', 'go', 'go', 'yaml']],
    ['scripts', 8, ['js', 'sh']],
    ['docs', 12, ['md', 'md', 'png']],
    ['tests', 20, ['ts', 'ts', 'json']],
    ['public', 9, ['svg', 'png', 'ico']],
    ['', 8, ['json', 'md', 'yml', 'lock']],
  ];
  const entries = [];
  for (const [dir, n, exts] of spec) {
    for (let i = 0; i < n; i++) {
      const ext = exts[Math.floor(r() * exts.length)];
      const size = Math.round(Math.exp(5 + r() * 4.5 + (r() < 0.08 ? 2 : 0)));
      entries.push({ type: 'blob', path: (dir ? dir + '/' : '') + `file-${i}.${ext}`, size });
    }
  }
  return entries;
}
