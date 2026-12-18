// Repo City — GitHub access with a local cache.
// Requests for things that never change (a commit, a tree by SHA) are stored in
// IndexedDB and never fetched twice. Repo info and branch heads are reused for
// a few minutes, so reopening a repo costs no API requests.

export const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};

export const idb = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('repo-city', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  return {
    async get(k) {
      try {
        const db = await open();
        return await new Promise((res) => {
          const q = db.transaction('kv').objectStore('kv').get(k);
          q.onsuccess = () => res(q.result);
          q.onerror = () => res(undefined);
        });
      } catch { return undefined; }
    },
    async set(k, v) {
      try { const db = await open(); db.transaction('kv', 'readwrite').objectStore('kv').put(v, k); } catch { /* cache is optional */ }
    },
  };
})();

export class UserError extends Error {
  constructor(title, msg) { super(msg); this.title = title; }
}

export const rate = { remaining: null, limit: null, reset: null };
// Where requests go. `proxy` is the Repo City backend (if deployed): requests without a
// personal token go through it, so everyone shares its cache and its higher rate limit.
export const api = { base: 'https://api.github.com', proxy: null };
export const getToken = () => store.get('rc-token');
export const hasToken = () => !!store.get('rc-token');
const FRESH_MS = 10 * 60 * 1000;

// options: immutable (cache forever), fresh (reuse for 10 minutes unless force),
// accept (Accept header), map (shrink the response before caching), text (read as text).
export async function gh(path, { immutable = false, fresh = false, force = false, accept, map, text = false, ver = '' } = {}) {
  const token = store.get('rc-token');
  const key = (token ? 'a:' : 'p:') + path + '|' + (accept || '') + ver;
  const hit = await idb.get(key);
  if (hit && (immutable || (fresh && !force && Date.now() - hit.t < FRESH_MS))) return { data: hit.data, cached: true, t: hit.t };

  const headers = { Accept: accept || 'application/vnd.github+json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  if (hit && hit.etag) headers['If-None-Match'] = hit.etag;
  let res;
  const url = (!token && api.proxy ? api.proxy : api.base) + path;
  try { res = await fetch(url, { headers, cache: 'no-store' }); }
  catch { throw new UserError('Could not reach GitHub', 'Check your connection and try again.'); }

  const rem = res.headers.get('x-ratelimit-remaining');
  if (rem != null) {
    rate.remaining = Number(rem);
    rate.limit = Number(res.headers.get('x-ratelimit-limit'));
    rate.reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
  }
  if (res.status === 304 && hit) {
    idb.set(key, { ...hit, t: Date.now() });
    return { data: hit.data, cached: true, t: Date.now() };
  }
  if (res.ok) {
    let data = text ? await res.text() : await res.json();
    if (map) data = map(data);
    idb.set(key, { data, etag: res.headers.get('etag'), t: Date.now() });
    return { data, cached: false, t: Date.now() };
  }
  if ((res.status === 403 || res.status === 429) && rem === '0') {
    const when = rate.reset ? ` It resets at ${new Date(rate.reset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : '';
    throw new UserError('GitHub rate limit reached', `Without a token GitHub allows 60 requests an hour.${when} Add a token to keep exploring.`);
  }
  if (res.status === 401) throw new UserError('Token not accepted', 'GitHub rejected the saved token. Replace or remove it.');
  if (res.status === 404 || res.status === 422) throw new UserError('Not found', token
    ? 'Check the repository name and branch. If it is private, make sure your token can read it.'
    : 'Check the repository name and branch. If the repository is private, add a GitHub token.');
  if (res.status === 409) throw new UserError('Empty repository', 'This repository has no commits yet.');
  throw new UserError('GitHub returned an error', `Status ${res.status}. Please try again in a moment.`);
}

const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const compactTree = (t) => ({ truncated: !!t.truncated, files: (t.tree || []).filter((e) => e.type === 'blob').map((e) => [e.path, e.size || 0]) });
export const treeEntries = (compact) => compact.files.map(([path, size]) => ({ type: 'blob', path, size }));

// Repo info + head commit + full file tree. Usually 3 requests the first time, 0 on a revisit.
export async function loadRepo(owner, repo, ref, force) {
  const info = await gh(`/repos/${owner}/${repo}`, { fresh: true, force, map: (r) => ({
    full_name: r.full_name, name: r.name, owner: { login: r.owner.login }, default_branch: r.default_branch, html_url: r.html_url,
    description: r.description, stargazers_count: r.stargazers_count, language: r.language, license: r.license ? { spdx_id: r.license.spdx_id } : null,
    private: !!r.private, created_at: r.created_at,
  }) });
  const i = info.data;
  const branch = ref || i.default_branch;
  const head = await gh(`/repos/${i.owner.login}/${i.name}/commits/${enc(branch)}`, { fresh: true, force, accept: 'application/vnd.github.sha', text: true });
  const sha = head.data.trim();
  const tree = await gh(`/repos/${i.owner.login}/${i.name}/git/trees/${sha}?recursive=1`, { immutable: true, map: compactTree });
  return { info: i, ref: branch, sha, tree: tree.data, cached: info.cached && head.cached, cachedAt: Math.min(info.t, head.t) };
}

async function pool(items, n, fn, onProgress) {
  const out = new Array(items.length);
  let next = 0, done = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
      done++;
      if (onProgress) onProgress(done, items.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

export const historyDepth = () => (hasToken() ? 120 : 25);

// Recent commits and the files each one touched: per-file edit counts and last-change dates.
export async function loadHistory(owner, repo, sha, onProgress) {
  const want = historyDepth();
  const list = await gh(`/repos/${owner}/${repo}/commits?sha=${sha}&per_page=100`, { immutable: true, map: (a) => a.map((c) => c.sha) });
  let shas = list.data.slice(0, want);
  if (want > 100 && list.data.length === 100) {
    const more = await gh(`/repos/${owner}/${repo}/commits?sha=${sha}&per_page=100&page=2`, { immutable: true, map: (a) => a.map((c) => c.sha) });
    shas = shas.concat(more.data).slice(0, want);
  }
  const details = await pool(shas, 4, async (s) => (await gh(`/repos/${owner}/${repo}/commits/${s}`, { immutable: true, ver: '|2', map: (c) => ({
    date: (c.commit.committer || c.commit.author).date,
    author: c.author && c.author.login ? c.author.login : (c.commit.author && c.commit.author.name) || 'unknown',
    avatar: c.author && c.author.avatar_url ? c.author.avatar_url : null,
    files: (c.files || []).map((f) => [f.filename, (f.additions || 0) + (f.deletions || 0)]),
  }) })).data, onProgress);
  const per = new Map(), avatars = new Map();
  let oldest = Infinity, newest = 0;
  for (const c of details) {
    const t = Date.parse(c.date);
    oldest = Math.min(oldest, t); newest = Math.max(newest, t);
    const who = c.author || 'unknown';
    if (c.avatar && !avatars.has(who)) avatars.set(who, c.avatar);
    for (const [path, churn] of c.files) {
      const e = per.get(path) || { edits: 0, last: 0, churn: 0, by: new Map() };
      e.edits++; e.churn += churn; e.last = Math.max(e.last, t);
      e.by.set(who, (e.by.get(who) || 0) + Math.max(1, churn));
      per.set(path, e);
    }
  }
  let maxEdits = 0;
  for (const e of per.values()) maxEdits = Math.max(maxEdits, e.edits);
  return { commits: details.length, per, maxEdits, oldest, newest, avatars };
}

export const snapshotCount = () => (hasToken() ? 16 : 8);

// Evenly spaced snapshots of the file tree from the repo's creation to now.
export async function loadSnapshots(owner, repo, sha, createdAt, headTree, onProgress) {
  const n = snapshotCount();
  const start = Date.parse(createdAt), end = Date.now();
  const dates = Array.from({ length: n - 1 }, (_, i) => new Date(start + ((end - start) * (i + 1)) / n));
  const points = await pool(dates, 3, async (d) => {
    const r = await gh(`/repos/${owner}/${repo}/commits?sha=${sha}&until=${d.toISOString()}&per_page=1`, { immutable: true, map: (a) => a.map((c) => ({ sha: c.sha, date: (c.commit.committer || c.commit.author).date })) });
    if (!r.data.length) return { date: d.toISOString(), sha: null, tree: { files: [] } };
    const t = await gh(`/repos/${owner}/${repo}/git/trees/${r.data[0].sha}?recursive=1`, { immutable: true, map: compactTree });
    return { date: d.toISOString(), sha: r.data[0].sha, tree: t.data };
  }, onProgress);
  points.push({ date: new Date(end).toISOString(), sha, tree: headTree });
  return points;
}

// File contents: raw.githubusercontent.com for public repos (does not use the API limit), API for private ones.
const rawCache = new Map();
export async function loadFile(info, sha, path) {
  const key = sha + ':' + path;
  if (rawCache.has(key)) return rawCache.get(key);
  let text;
  if (!info.private) {
    const res = await fetch(`https://raw.githubusercontent.com/${info.owner.login}/${info.name}/${sha}/${enc(path)}`);
    if (!res.ok) throw new UserError('Could not read file', `Status ${res.status}`);
    text = await res.text();
  } else {
    text = (await gh(`/repos/${info.owner.login}/${info.name}/contents/${enc(path)}?ref=${sha}`, { immutable: true, accept: 'application/vnd.github.raw', text: true })).data;
  }
  rawCache.set(key, text);
  return text;
}
