// Repo City — background import scanner. Reads source files and finds their imports
// off the main thread, so the page stays responsive. The page can stop it at any time.
import { findImports } from './deps.js';

const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

self.onmessage = async (e) => {
  // `local` is a Map of path -> File when the folder came from the user's computer (never uploaded).
  const { paths, fileSet, dirSet, goModule, repo, sha, isPrivate, token, apiBase, files: local } = e.data;
  const files = new Set(fileSet), dirs = new Set(dirSet);
  const out = {};
  let next = 0, done = 0;
  const read = async (p) => {
    if (local) { const f = local.get(p); if (!f) throw new Error('missing'); return f.text(); }
    if (!isPrivate) {
      const r = await fetch(`https://raw.githubusercontent.com/${repo}/${sha}/${enc(p)}`);
      if (!r.ok) throw new Error('raw ' + r.status);
      return r.text();
    }
    const r = await fetch(`${apiBase}/repos/${repo}/contents/${enc(p)}?ref=${sha}`, { headers: { Accept: 'application/vnd.github.raw', Authorization: 'Bearer ' + token } });
    if (!r.ok) throw new Error('api ' + r.status);
    return r.text();
  };
  const worker = async () => {
    while (next < paths.length) {
      const p = paths[next++];
      try {
        const r = findImports(p, await read(p), files, dirs, { goModule });
        out[p] = [r.targets.map((t) => (t.kind === 'dir' ? t.path + '/' : t.typeOnly ? '~' + t.path : t.path)), r.external];
      } catch { /* skip unreadable files */ }
      done++;
      if (done % 10 === 0 || done === paths.length) self.postMessage({ type: 'progress', done, total: paths.length });
    }
  };
  await Promise.all(Array.from({ length: isPrivate ? 4 : 8 }, worker));
  self.postMessage({ type: 'done', files: out });
};
