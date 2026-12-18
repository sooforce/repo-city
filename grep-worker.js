// Repo City — search inside code, off the main thread.
// Files are fetched once (from GitHub or the local folder) and kept in memory for later searches.
const cache = new Map();
let job = 0;
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');

async function read(src, p) {
  const key = src.sha + ':' + p;
  if (cache.has(key)) return cache.get(key);
  let text;
  if (src.kind === 'local') text = await src.files.get(p).text();
  else if (!src.isPrivate) {
    const r = await fetch(`https://raw.githubusercontent.com/${src.repo}/${src.sha}/${enc(p)}`);
    if (!r.ok) throw new Error('raw ' + r.status);
    text = await r.text();
  } else {
    const r = await fetch(`${src.apiBase}/repos/${src.repo}/contents/${enc(p)}?ref=${src.sha}`, { headers: { Accept: 'application/vnd.github.raw', Authorization: 'Bearer ' + src.token } });
    if (!r.ok) throw new Error('api ' + r.status);
    text = await r.text();
  }
  if (text.length < 2_000_000) cache.set(key, text);
  return text;
}

self.onmessage = async (e) => {
  const m = e.data;
  if (m.type === 'cancel') { job++; return; }
  if (m.type !== 'search') return;
  const my = ++job;
  let re;
  try {
    re = m.regex ? new RegExp(m.query, m.caseSensitive ? 'g' : 'gi')
      : new RegExp(m.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), m.caseSensitive ? 'g' : 'gi');
  } catch (err) { self.postMessage({ type: 'error', message: 'That regular expression is not valid.' }); return; }
  const results = [];
  let next = 0, done = 0, total = 0;
  const paths = m.paths;
  const worker = async () => {
    while (next < paths.length && my === job) {
      const p = paths[next++];
      try {
        const text = await read(m.source, p);
        re.lastIndex = 0;
        let count = 0, first = -1, mt;
        while ((mt = re.exec(text)) && count < 1000) { if (first < 0) first = mt.index; count++; if (mt[0] === '') re.lastIndex++; }
        if (count) {
          const lineNo = text.slice(0, first).split('\n').length;
          const start = text.lastIndexOf('\n', first) + 1, end = text.indexOf('\n', first);
          results.push({ path: p, count, line: lineNo, text: text.slice(start, end < 0 ? undefined : end).trim().slice(0, 160) });
          total += count;
        }
      } catch { /* unreadable file */ }
      done++;
      if (done % 25 === 0 || done === paths.length) self.postMessage({ type: 'progress', done, of: paths.length, found: results.length });
    }
  };
  await Promise.all(Array.from({ length: m.source.kind === 'local' ? 6 : 8 }, worker));
  if (my !== job) return;
  results.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  self.postMessage({ type: 'done', results, total, searched: done });
};
