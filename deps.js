// Repo City — find what a file imports and match it to files in the repo.
// Plain pattern matching, so it is fast and works for many languages,
// but it can miss unusual import styles.

const JS_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.vue', '.svelte', '.json', '.d.ts'];
const STYLE_EXT = ['.scss', '.sass', '.less', '.css', '.styl'];

const extOf = (p) => { const m = /\.([a-z0-9]+)$/i.exec(p); return m ? m[1].toLowerCase() : ''; };
const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

export function joinPath(base, rel) {
  const out = base ? base.split('/') : [];
  for (const part of rel.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') { if (out.length) out.pop(); else return null; }
    else out.push(part);
  }
  return out.join('/');
}

function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1');
}
function all(re, text, group = 1) {
  const out = [];
  let m;
  re.lastIndex = 0;
  while ((m = re.exec(text))) out.push(m[group]);
  return out;
}

// Returns { targets: [{ path, kind: 'file' | 'dir' }], external: [names] }
export function findImports(path, text, files, dirs, opts = {}) {
  const ext = extOf(path);
  const here = dirOf(path);
  const targets = new Map();
  const external = new Set();
  let typeOnly = false; // set while resolving an `import type` (erased at build time)
  const addFile = (p) => {
    if (p && p !== path && files.has(p)) { if (!typeOnly || targets.get(p) !== 'file') targets.set(p, typeOnly ? (targets.get(p) || 'type') : 'file'); return true; }
    return false;
  };
  const tryFiles = (base, exts, indexNames = []) => {
    if (base == null) return false;
    if (addFile(base)) return true;
    for (const e of exts) if (addFile(base + e)) return true;
    for (const n of indexNames) for (const e of exts) if (addFile(base + '/' + n + e)) return true;
    return false;
  };
  const suffixFile = (tail) => {
    for (const f of files) if (f === tail || f.endsWith('/' + tail)) { if (addFile(f)) return true; }
    return false;
  };

  if (/^(m?[jt]sx?|c[jt]s|m[jt]s|vue|svelte|astro)$/.test(ext)) {
    const t = stripComments(text);
    const typeSpecs = new Set([
      ...all(/\bimport\s+type\s+[\w*{}\s,$]+?\s+from\s+['"]([^'"\n]+)['"]/g, t),
      ...all(/\bexport\s+type\s+[\w*{}\s,$]*?\s+from\s+['"]([^'"\n]+)['"]/g, t),
    ]);
    const valueSpecs = new Set([
      ...all(/\bimport\s+(?![Tt]ype\s)(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"\n]+)['"]/g, t),
      ...all(/\bexport\s+(?!type\s)[\w*{}\s,$]*?\s+from\s+['"]([^'"\n]+)['"]/g, t),
      ...all(/\brequire\(\s*['"]([^'"\n]+)['"]\s*\)/g, t),
      ...all(/\bimport\(\s*['"]([^'"\n]+)['"]\s*\)/g, t),
    ]);
    const specs = [...valueSpecs, ...[...typeSpecs].filter((x) => !valueSpecs.has(x))];
    for (const raw of specs) {
      typeOnly = !valueSpecs.has(raw);
      const spec = raw.split('?')[0];
      const noJs = spec.replace(/\.(m|c)?js$/, '');
      if (spec.startsWith('.')) {
        const base = joinPath(here, spec);
        if (!tryFiles(base, JS_EXT, ['index']) && noJs !== spec) tryFiles(joinPath(here, noJs), JS_EXT, ['index']);
      } else if (spec.startsWith('/')) {
        tryFiles(joinPath('', spec), JS_EXT, ['index']);
      } else if (/^[@~#]\//.test(spec)) {
        const rest = spec.slice(2);
        if (!tryFiles(joinPath('src', rest), JS_EXT, ['index'])) tryFiles(joinPath('', rest), JS_EXT, ['index']);
      } else {
        if (tryFiles(joinPath('', spec), JS_EXT, ['index']) || tryFiles(joinPath('src', spec), JS_EXT, ['index'])) continue;
        if (/^node:/.test(spec)) { external.add(spec); continue; }
        const parts = spec.split('/');
        external.add(spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]);
      }
    }
  } else if (ext === 'py' || ext === 'pyi') {
    const lines = text.split('\n');
    const pyTry = (mod, base) => {
      const p = joinPath(base, mod.replace(/\./g, '/'));
      return tryFiles(p, ['.py', '.pyi'], ['__init__']);
    };
    for (const line of lines) {
      let m = /^\s*from\s+(\.*)([\w.]*)\s+import\s+(.+)$/.exec(line);
      if (m) {
        const dots = m[1].length, mod = m[2];
        if (dots) {
          let base = here;
          for (let i = 1; i < dots; i++) base = dirOf(base);
          if (mod) pyTry(mod, base);
          else for (const name of m[3].replace(/[()]/g, '').split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean)) pyTry(name, base);
        } else if (!pyTry(mod, '') && !pyTry(mod, 'src')) external.add(mod.split('.')[0]);
        continue;
      }
      m = /^\s*import\s+([\w.,\s]+)$/.exec(line);
      if (m) for (const mod of m[1].split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean)) {
        if (!pyTry(mod, '') && !pyTry(mod, 'src')) external.add(mod.split('.')[0]);
      }
    }
  } else if (ext === 'go') {
    const t = stripComments(text);
    const specs = [...all(/^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/gm, t)];
    const block = /\bimport\s*\(([\s\S]*?)\)/g;
    let b;
    while ((b = block.exec(t))) specs.push(...all(/"([^"]+)"/g, b[1]));
    const mod = opts.goModule;
    for (const spec of specs) {
      if (mod && (spec === mod || spec.startsWith(mod + '/'))) {
        const rel = spec.slice(mod.length + 1);
        if (!rel) targets.set('', 'dir');
        else if (dirs.has(rel)) targets.set(rel, 'dir');
        continue;
      }
      let found = null;
      for (const d of dirs) if (d && (spec === d || spec.endsWith('/' + d)) && (!found || d.length > found.length)) found = d;
      if (found) targets.set(found, 'dir');
      else external.add(spec);
    }
  } else if (ext === 'rs') {
    const t = stripComments(text);
    const stem = path.slice(path.lastIndexOf('/') + 1).replace(/\.rs$/, '');
    const modBase = ['mod', 'lib', 'main'].includes(stem) ? here : joinPath(here, stem);
    for (const name of all(/^\s*(?:pub(?:\([^)]*\))?\s+)?mod\s+(\w+)\s*;/gm, t)) tryFiles(joinPath(modBase, name), ['.rs'], ['mod']);
    const crateRoot = path.includes('src/') ? path.slice(0, path.indexOf('src/') + 3) : 'src';
    for (const spec of all(/^\s*(?:pub\s+)?use\s+([\w:]+)/gm, t)) {
      const parts = spec.split('::');
      if (parts[0] === 'crate') {
        for (let n = parts.length - 1; n >= 2; n--) if (tryFiles(joinPath(crateRoot, parts.slice(1, n).join('/')), ['.rs'], ['mod'])) break;
      } else if (parts[0] === 'super' || parts[0] === 'self') {
        const base = parts[0] === 'super' ? dirOf(modBase) : modBase;
        if (parts[1]) tryFiles(joinPath(base, parts[1]), ['.rs'], ['mod']);
      } else if (!['std', 'core', 'alloc'].includes(parts[0])) external.add(parts[0]);
    }
  } else if (STYLE_EXT.includes('.' + ext)) {
    const t = stripComments(text);
    for (const spec of all(/@(?:import|use|forward)\s+(?:url\()?['"]([^'"]+)['"]/g, t)) {
      if (/^(https?:)?\/\//.test(spec)) continue;
      if (spec.startsWith('~') || (!spec.startsWith('.') && !spec.startsWith('/') && spec.includes('/') && !files.has(joinPath(here, spec)))) { external.add(spec.replace(/^~/, '').split('/')[0]); continue; }
      const base = joinPath(here, spec);
      if (base == null) continue;
      const partial = joinPath(dirOf(base), '_' + base.slice(base.lastIndexOf('/') + 1));
      if (!tryFiles(base, STYLE_EXT, ['index', '_index'])) tryFiles(partial, STYLE_EXT);
    }
  } else if (/^(c|h|cc|cpp|cxx|hpp|hh|hxx|m|mm)$/.test(ext)) {
    for (const spec of all(/^\s*#\s*(?:include|import)\s+"([^"]+)"/gm, text)) {
      if (!addFile(joinPath(here, spec))) suffixFile(spec);
    }
    for (const spec of all(/^\s*#\s*(?:include|import)\s+<([^>]+)>/gm, text)) {
      if (!suffixFile(spec)) external.add(spec);
    }
  } else if (ext === 'java' || ext === 'kt' || ext === 'scala') {
    for (const spec of all(/^\s*import\s+(?:static\s+)?([\w.]+)(?:\.\*)?\s*;?\s*$/gm, text)) {
      const tail = spec.replace(/\./g, '/');
      if (!(suffixFile(tail + '.java') || suffixFile(tail + '.kt') || suffixFile(tail + '.scala'))) external.add(spec.split('.').slice(0, 2).join('.'));
    }
  } else if (/^(html?|md|mdx)$/.test(ext)) {
    const specs = [...all(/\b(?:src|href)\s*=\s*["']([^"'#?]+)["']/g, text), ...all(/\]\(([^)\s#?]+)/g, text)];
    for (const spec of specs) {
      if (/^[a-z]+:|^\/\//i.test(spec)) continue;
      addFile(spec.startsWith('/') ? joinPath('', spec) : joinPath(here, spec));
    }
  }
  return {
    targets: [...targets].map(([p, kind]) => (kind === 'type' ? { path: p, kind: 'file', typeOnly: true } : { path: p, kind })).slice(0, 80),
    external: [...external].filter(Boolean).slice(0, 40),
  };
}
