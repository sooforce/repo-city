// Repo City backend — a Cloudflare Worker.
//
// Routes
//   GET  /api/gh/repos/...            GitHub API proxy with a shared cache (public repos only)
//   POST /api/osv/v1/querybatch       OSV vulnerability database proxy (adds browser access)
//   GET  /api/osv/v1/vulns/:id
//   GET  /auth/login, /auth/callback  "Sign in with GitHub" (OAuth). The token goes back to the
//                                     browser in the URL fragment and is never stored here.
//   GET/PUT /api/pins/:owner/:repo    Pins and notes, synced per GitHub user
//   POST /api/links, GET /api/links/:id   Saved views behind short links
//   GET  /s/:id, /r/:owner/:repo      Share pages with link previews, then redirect to the site
//   GET  /img/:id.png, /img/repo/:owner/:repo.png   Preview images
//   GET  /badge/:owner/:repo.svg      Live README badge
//   POST /api/watch, GET /api/watch/confirm, GET /api/watch/unsubscribe   Weekly watch emails
//   scheduled (hourly)                Runs due watches in small batches

import { buildTree } from '../../layout.js';
import { findAlerts, checkDependencies, osv } from '../../analysis.js';

const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const GH = 'https://api.github.com';
const UA = 'repo-city-worker';
const enc = new TextEncoder();

// ------------------------------------------------------------------ small helpers
const siteUrl = (env) => (env.SITE_URL || '').replace(/\/?$/, '/');
const siteOrigin = (env) => { try { return new URL(siteUrl(env)).origin; } catch { return ''; } };
function allowedOrigins(env) {
  return new Set([siteOrigin(env), ...String(env.DEV_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean)]);
}
function corsHeaders(req, env) {
  const origin = req.headers.get('origin');
  if (!origin || !allowedOrigins(env).has(origin)) return {};
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, PUT, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type, accept, if-none-match',
    'access-control-expose-headers': 'etag, x-ratelimit-remaining, x-ratelimit-limit, x-ratelimit-reset, x-rc-cache',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}
const json = (obj, status = 200, extra = {}) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra } });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function sha256hex(s) { const h = await crypto.subtle.digest('SHA-256', enc.encode(s)); return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
function randomId(n = 8) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const r = crypto.getRandomValues(new Uint8Array(n));
  return [...r].map((x) => abc[x % abc.length]).join('');
}
const clientIp = (req) => req.headers.get('cf-connecting-ip') || 'unknown';
async function readJson(req, max) {
  const len = Number(req.headers.get('content-length') || 0);
  if (len > max) throw new HttpError(413, 'Too large');
  const text = await req.text();
  if (text.length > max) throw new HttpError(413, 'Too large');
  try { return JSON.parse(text); } catch { throw new HttpError(400, 'Invalid JSON'); }
}
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }

// Per-IP daily counters in KV (best effort).
async function rateLimit(env, req, bucket, perDay) {
  if (!env.RC_KV) return;
  const key = `rl:${bucket}:${clientIp(req)}:${new Date().toISOString().slice(0, 10)}`;
  const n = Number((await env.RC_KV.get(key)) || 0);
  if (n >= perDay) throw new HttpError(429, 'Daily limit reached. Try again tomorrow.');
  await env.RC_KV.put(key, String(n + 1), { expirationTtl: 2 * 86400 });
}

// ------------------------------------------------------------------ GitHub helpers (server token)
function ghHeaders(env, accept) {
  const h = { 'user-agent': UA, accept: accept || 'application/vnd.github+json' };
  if (env.GITHUB_TOKEN) h.authorization = 'Bearer ' + env.GITHUB_TOKEN;
  return h;
}
async function cached(key, ttl, make) {
  const cache = caches.default;
  const req = new Request('https://cache.repo-city.internal/' + key);
  const hit = await cache.match(req);
  if (hit) return { res: hit, hit: true };
  const res = await make();
  if (res.ok) {
    const copy = new Response(res.clone().body, res);
    copy.headers.set('cache-control', `public, max-age=${ttl}`);
    await cache.put(req, copy);
  }
  return { res, hit: false };
}
async function ghJson(env, path, ttl = 300, accept) {
  const { res } = await cached('gh' + path + '|' + (accept || ''), ttl, () => fetch(GH + path, { headers: ghHeaders(env, accept) }));
  if (!res.ok) throw new HttpError(res.status === 404 ? 404 : 502, 'GitHub ' + res.status);
  return accept && accept.includes('sha') ? (await res.text()).trim() : res.json();
}
// Public repositories only: the shared cache must never hold private data.
async function publicRepo(env, full) {
  const r = await ghJson(env, `/repos/${full}`, 600);
  if (r.private) throw new HttpError(404, 'Not found');
  return r;
}

const IMMUTABLE = [
  /^\/repos\/[^/]+\/[^/]+\/git\/trees\/[0-9a-f]{40}$/,
  /^\/repos\/[^/]+\/[^/]+\/commits\/[0-9a-f]{40}$/,
  /^\/repos\/[^/]+\/[^/]+\/commits$/,
];
async function proxyGitHub(req, env, path, search) {
  if (req.method !== 'GET') throw new HttpError(405, 'GET only');
  const m = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(path);
  if (!m || !REPO_RE.test(`${m[1]}/${m[2]}`)) throw new HttpError(404, 'Unsupported path');
  const accept = req.headers.get('accept') || 'application/vnd.github+json';
  // A user's own token is passed straight through and never shared in the cache.
  const userAuth = req.headers.get('authorization');
  if (userAuth) {
    const r = await fetch(GH + path + search, { headers: { authorization: userAuth, accept, 'user-agent': UA } });
    return new Response(r.body, { status: r.status, headers: passHeaders(r, 'BYPASS') });
  }
  await publicRepo(env, `${m[1]}/${m[2]}`);
  const sp = new URLSearchParams(search);
  const immutable = IMMUTABLE.some((re) => re.test(path)) && (!path.endsWith('/commits') || /^[0-9a-f]{40}$/.test(sp.get('sha') || ''));
  const ttl = immutable ? 30 * 86400 : 300;
  const { res, hit } = await cached('gh' + path + search + '|' + accept, ttl, () => fetch(GH + path + search, { headers: ghHeaders(env, accept) }));
  return new Response(res.body, { status: res.status, headers: passHeaders(res, hit ? 'HIT' : 'MISS') });
}
function passHeaders(r, cacheState) {
  const h = { 'content-type': r.headers.get('content-type') || 'application/json', 'x-rc-cache': cacheState, 'cache-control': 'no-store' };
  for (const k of ['etag', 'x-ratelimit-remaining', 'x-ratelimit-limit', 'x-ratelimit-reset']) { const v = r.headers.get(k); if (v) h[k] = v; }
  return h;
}

// ------------------------------------------------------------------ OSV proxy
async function proxyOsv(req, path) {
  if (req.method === 'POST' && path === '/v1/querybatch') {
    const body = await req.text();
    if (body.length > 512 * 1024) throw new HttpError(413, 'Too large');
    const r = await fetch('https://api.osv.dev/v1/querybatch', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
    return new Response(r.body, { status: r.status, headers: { 'content-type': 'application/json' } });
  }
  const m = /^\/v1\/vulns\/([A-Za-z0-9._:-]{1,80})$/.exec(path);
  if (req.method === 'GET' && m) {
    const { res } = await cached('osv/' + m[1], 86400, () => fetch('https://api.osv.dev/v1/vulns/' + m[1]));
    return new Response(res.body, { status: res.status, headers: { 'content-type': 'application/json' } });
  }
  throw new HttpError(404, 'Unsupported OSV path');
}

// ------------------------------------------------------------------ sign in with GitHub
function safeReturn(env, ret) {
  try {
    const u = new URL(ret);
    if (allowedOrigins(env).has(u.origin)) { u.hash = ''; return u.toString(); }
  } catch { /* fall through */ }
  return siteUrl(env);
}
async function authLogin(req, env, url) {
  if (!env.GITHUB_CLIENT_ID || !env.STATE_SECRET) throw new HttpError(501, 'Sign-in is not configured');
  const ret = safeReturn(env, url.searchParams.get('return') || '');
  const payload = b64url(enc.encode(JSON.stringify({ r: ret, t: Date.now(), n: randomId(12), p: url.searchParams.get('private') === '1' })));
  const state = payload + '.' + (await hmac(env.STATE_SECRET, payload));
  const gh = new URL('https://github.com/login/oauth/authorize');
  gh.searchParams.set('client_id', env.GITHUB_CLIENT_ID);
  gh.searchParams.set('redirect_uri', new URL('/auth/callback', url).toString());
  gh.searchParams.set('scope', url.searchParams.get('private') === '1' ? 'repo' : '');
  gh.searchParams.set('state', state);
  return new Response(null, { status: 302, headers: { location: gh.toString(), 'cache-control': 'no-store' } });
}
async function authCallback(req, env, url) {
  const state = url.searchParams.get('state') || '';
  const [payload, sig] = state.split('.');
  let data = null;
  if (payload && sig && sig === (await hmac(env.STATE_SECRET, payload))) {
    try { data = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/'))); } catch { data = null; }
  }
  if (!data || Date.now() - data.t > 10 * 60 * 1000) return redirectBack(siteUrl(env), 'rc_auth_error=expired');
  const ret = safeReturn(env, data.r);
  const code = url.searchParams.get('code');
  if (!code) return redirectBack(ret, 'rc_auth_error=' + encodeURIComponent(url.searchParams.get('error') || 'cancelled'));
  const r = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': UA },
    body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code, redirect_uri: new URL('/auth/callback', url).toString() }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) return redirectBack(ret, 'rc_auth_error=' + encodeURIComponent(j.error || 'failed'));
  // The fragment is never sent to any server, so the token only reaches the user's browser.
  return redirectBack(ret, 'rc_token=' + encodeURIComponent(j.access_token));
}
const redirectBack = (ret, frag) => new Response(null, { status: 302, headers: { location: ret + '#' + frag, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });

// Who owns this token? Cached by a hash of the token, never the token itself.
async function userIdFor(req) {
  const auth = req.headers.get('authorization') || '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (!token) throw new HttpError(401, 'Sign in first');
  const key = 'me/' + (await sha256hex(token));
  const { res } = await cached(key, 600, () => fetch(GH + '/user', { headers: { authorization: 'Bearer ' + token, 'user-agent': UA, accept: 'application/vnd.github+json' } }));
  if (!res.ok) throw new HttpError(401, 'Token not accepted');
  const u = await res.json();
  return String(u.id);
}

// ------------------------------------------------------------------ pins + notes
function cleanPins(list) {
  if (!Array.isArray(list)) throw new HttpError(400, 'pins must be a list');
  return list.slice(0, 500).filter((p) => p && typeof p.path === 'string' && p.path.length < 1024)
    .map((p) => ({ path: p.path, note: typeof p.note === 'string' ? p.note.slice(0, 2000) : '', t: Number(p.t) || Date.now() }));
}
async function pins(req, env, full) {
  if (!REPO_RE.test(full)) throw new HttpError(400, 'Bad repo');
  const id = await userIdFor(req);
  const key = `pins:${id}:${full.toLowerCase()}`;
  if (req.method === 'GET') return json({ pins: JSON.parse((await env.RC_KV.get(key)) || '[]') });
  if (req.method === 'PUT') {
    const body = await readJson(req, 128 * 1024);
    const list = cleanPins(body.pins);
    if (list.length) await env.RC_KV.put(key, JSON.stringify(list)); else await env.RC_KV.delete(key);
    return json({ ok: true, count: list.length });
  }
  throw new HttpError(405, 'GET or PUT');
}

// ------------------------------------------------------------------ saved views, short links, previews
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47];
function decodePng(dataUrl) {
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) return null;
  const bin = atob(m[1]);
  if (bin.length > 900 * 1024) throw new HttpError(413, 'Image too large');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  if (!PNG_MAGIC.every((b, i) => bytes[i] === b)) throw new HttpError(400, 'Not a PNG');
  return bytes;
}
async function createLink(req, env) {
  await rateLimit(env, req, 'link', 60);
  const b = await readJson(req, 1400 * 1024);
  if (!REPO_RE.test(b.repo || '')) throw new HttpError(400, 'Bad repo');
  const view = {
    repo: b.repo,
    ref: typeof b.ref === 'string' ? b.ref.slice(0, 200) : null,
    file: typeof b.file === 'string' ? b.file.slice(0, 1024) : null,
    cam: Array.isArray(b.cam) && b.cam.length === 6 && b.cam.every(Number.isFinite) ? b.cam.map((x) => Math.round(x * 100) / 100) : null,
    mode: typeof b.mode === 'string' && /^[a-z]{2,12}$/.test(b.mode) ? b.mode : null,
    pins: b.pins ? cleanPins(b.pins).slice(0, 100) : [],
    created: Date.now(),
  };
  const img = decodePng(b.image);
  const id = randomId(8);
  view.image = !!img;
  await env.RC_KV.put('link:' + id, JSON.stringify(view));
  if (img) {
    await env.RC_KV.put('img:' + id, img);
    await env.RC_KV.put('repoimg:' + b.repo.toLowerCase(), img, { expirationTtl: 180 * 86400 });
  }
  const base = new URL(req.url).origin;
  return json({ id, url: `${base}/s/${id}` });
}
async function getView(env, id) {
  if (!/^[A-Za-z0-9]{6,12}$/.test(id)) return null;
  const v = await env.RC_KV.get('link:' + id);
  return v ? JSON.parse(v) : null;
}
function sharePage({ title, description, image, target, pageUrl }) {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta property="og:type" content="website"><meta property="og:site_name" content="Repo City">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(pageUrl)}"><meta property="og:image" content="${esc(image)}">
<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image"><meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}"><meta name="twitter:image" content="${esc(image)}">
<meta http-equiv="refresh" content="0;url=${esc(target)}">
<style>body{font:16px system-ui,sans-serif;background:#0B0C0E;color:#EDEEF0;display:grid;place-items:center;height:100vh;margin:0}a{color:#7AA2FF}</style>
</head><body><p>Opening <a href="${esc(target)}">${esc(title)}</a>…</p>
<script>location.replace(${JSON.stringify(target).replace(/</g, '\\u003c')})</script></body></html>`,
  { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' } });
}
async function shortLinkPage(req, env, id) {
  const v = await getView(env, id);
  if (!v) return new Response('This link has expired or does not exist.', { status: 404 });
  const origin = new URL(req.url).origin;
  const q = new URLSearchParams({ repo: v.repo, view: id });
  if (v.ref) q.set('ref', v.ref);
  return sharePage({
    title: v.file ? `${v.file.split('/').pop()} in ${v.repo} · Repo City` : `${v.repo} as a city · Repo City`,
    description: v.pins.length ? `${v.pins.length} pinned file(s) with notes. Explore ${v.repo} as an interactive 3D city.` : `Explore ${v.repo} as an interactive 3D city: folders are districts, files are buildings.`,
    image: v.image ? `${origin}/img/${id}.png` : `${siteUrl(env)}og.png`,
    target: siteUrl(env) + '?' + q.toString().replace('%2F', '/'),
    pageUrl: `${origin}/s/${id}`,
  });
}
async function repoPage(req, env, full) {
  if (!REPO_RE.test(full)) return new Response('Not found', { status: 404 });
  const origin = new URL(req.url).origin;
  const hasImg = env.RC_KV && (await env.RC_KV.get('repoimg:' + full.toLowerCase(), 'stream')) !== null;
  return sharePage({
    title: `${full} as a city · Repo City`,
    description: `Explore ${full} as an interactive 3D city: folders are districts, files are buildings.`,
    image: hasImg ? `${origin}/img/repo/${full}.png` : `${siteUrl(env)}og.png`,
    target: `${siteUrl(env)}?repo=${full}`,
    pageUrl: `${origin}/r/${full}`,
  });
}
async function image(env, key, maxAge) {
  const v = await env.RC_KV.get(key, 'arrayBuffer');
  if (!v) return new Response('Not found', { status: 404 });
  return new Response(v, { headers: { 'content-type': 'image/png', 'cache-control': `public, max-age=${maxAge}` } });
}

// ------------------------------------------------------------------ repo snapshot (badges + watches)
async function repoSnapshot(env, full, { deps = false } = {}) {
  const info = await publicRepo(env, full);
  const sha = await ghJson(env, `/repos/${full}/commits/${encodeURIComponent(info.default_branch)}`, 600, 'application/vnd.github.sha');
  const tree = await ghJson(env, `/repos/${full}/git/trees/${sha}?recursive=1`, 30 * 86400);
  const root = buildTree(tree.tree || []);
  const files = [];
  (function walk(d) { files.push(...d.files); for (const c of d.dirs.values()) walk(c); })(root);
  const data = { info: { ...info, owner: { login: info.owner.login } }, sha, files, byPath: new Map(files.map((f, i) => [f.path, i])) };
  const alerts = findAlerts(data);
  const risky = alerts.groups.filter((g) => g.level !== 'low').flatMap((g) => g.files.map((f) => f.path));
  const snap = { repo: info.full_name, sha, files: root.count, size: root.size, risky, truncated: !!tree.truncated, t: Date.now() };
  if (deps) {
    const raw = (p) => fetch(`https://raw.githubusercontent.com/${info.full_name}/${sha}/${p.split('/').map(encodeURIComponent).join('/')}`, { headers: { 'user-agent': UA } }).then((r) => (r.ok ? r.text() : Promise.reject(new Error('raw ' + r.status))));
    const h = await checkDependencies(data, null, { details: false, maxManifests: Number(env.WATCH_MAX_MANIFESTS || 6), readFile: raw });
    snap.depsError = h.error || null;
    snap.packages = h.packages.length;
    snap.vulns = h.vulnerable.map((v) => `${v.ecosystem}:${v.name}@${v.version}`);
    snap.vulnIds = Object.fromEntries(h.vulnerable.map((v) => [`${v.ecosystem}:${v.name}@${v.version}`, v.ids.slice(0, 5)]));
  }
  return snap;
}

function badgeSvg(label, value, color) {
  const w = (s) => Math.round(s.length * 6.3 + 12);
  const lw = w(label) + 18, vw = w(value), W = lw + vw;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="20" role="img" aria-label="${esc(label)}: ${esc(value)}"><title>${esc(label)}: ${esc(value)}</title>
<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#fff" stop-opacity=".12"/><stop offset="1" stop-opacity=".12"/></linearGradient>
<clipPath id="r"><rect width="${W}" height="20" rx="3" fill="#fff"/></clipPath>
<g clip-path="url(#r)"><rect width="${lw}" height="20" fill="#24292F"/><rect x="${lw}" width="${vw}" height="20" fill="${color}"/><rect width="${W}" height="20" fill="url(#s)"/></g>
<g fill="none" stroke="#9DB4FF" stroke-width="1.2" stroke-linejoin="round" transform="translate(5 3.5) scale(.55)"><path d="M12 2 21 7v10l-9 5-9-5V7z"/><path d="M12 12 21 7M12 12v10M12 12 3 7"/></g>
<g fill="#fff" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
<text x="21" y="15" fill="#010101" fill-opacity=".3">${esc(label)}</text><text x="21" y="14">${esc(label)}</text>
<text x="${lw + 6}" y="15" fill="#010101" fill-opacity=".3">${esc(value)}</text><text x="${lw + 6}" y="14">${esc(value)}</text></g></svg>`;
}
async function badge(env, full) {
  const svg = (label, value, color, maxAge) => new Response(badgeSvg(label, value, color), { headers: { 'content-type': 'image/svg+xml; charset=utf-8', 'cache-control': `public, max-age=${maxAge}` } });
  if (!REPO_RE.test(full)) return svg('Repo City', 'view as a city', '#2F5BEA', 3600);
  try {
    const { res } = await cached('badge/' + full.toLowerCase(), 6 * 3600, async () => json(await repoSnapshot(env, full)));
    const s = await res.json();
    const watch = env.RC_KV ? JSON.parse((await env.RC_KV.get('watchstate:' + full.toLowerCase())) || 'null') : null;
    const parts = [`${s.files.toLocaleString('en-US')} files`];
    let color = '#2F5BEA';
    if (s.risky.length) { parts.push(`${s.risky.length} risky`); color = '#C2672C'; }
    if (watch && watch.vulns) { parts.push(`${watch.vulns} vulnerable`); color = '#C2372C'; }
    return svg('Repo City', parts.join(' · '), color, 6 * 3600);
  } catch {
    return svg('Repo City', 'view as a city', '#2F5BEA', 3600);
  }
}

// ------------------------------------------------------------------ watches
const EMAIL_RE = /^[^\s@<>()"',;:]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}$/;
async function sendEmail(env, to, subject, text, html) {
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) throw new HttpError(501, 'Email is not configured');
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({ from: env.EMAIL_FROM, to: [to], subject, text, html }),
  });
  if (!r.ok) throw new HttpError(502, 'Could not send email');
}
const emailHtml = (paras) => `<div style="font:15px/1.55 system-ui,sans-serif;color:#111;max-width:560px">${paras.join('')}<p style="color:#666;font-size:12px;margin-top:24px">Sent by Repo City.</p></div>`;

async function watchCreate(req, env) {
  await rateLimit(env, req, 'watch', 10);
  const b = await readJson(req, 4096);
  const email = String(b.email || '').trim();
  const full = String(b.repo || '');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address');
  if (!REPO_RE.test(full)) throw new HttpError(400, 'Bad repo');
  const info = await publicRepo(env, full);
  const token = randomId(24);
  await env.RC_KV.put('watch:' + token, JSON.stringify({ repo: info.full_name, email, status: 'pending', created: Date.now() }), { expirationTtl: 2 * 86400 });
  const origin = new URL(req.url).origin;
  const confirm = `${origin}/api/watch/confirm?t=${token}`;
  await sendEmail(env, email, `Confirm: watch ${info.full_name} with Repo City`,
    `Click to start weekly checks of ${info.full_name}: ${confirm}\n\nIf you didn't ask for this, ignore this email.`,
    emailHtml([`<p>Click below to start weekly checks of <b>${esc(info.full_name)}</b>. You'll get an email only when something important changes: new risky files or new vulnerable dependencies.</p>`,
      `<p><a href="${esc(confirm)}" style="display:inline-block;padding:10px 16px;background:#2F5BEA;color:#fff;border-radius:8px;text-decoration:none">Start watching</a></p>`,
      '<p style="color:#666">If you didn\'t ask for this, ignore this email and nothing will happen.</p>']));
  return json({ ok: true });
}
function infoPage(title, body, env) {
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:16px/1.6 system-ui,sans-serif;background:#0B0C0E;color:#EDEEF0;display:grid;place-items:center;min-height:100vh;margin:0;padding:24px}main{max-width:460px}a{color:#7AA2FF}</style>
<main><h1 style="font-size:22px">${esc(title)}</h1><p>${body}</p><p><a href="${esc(siteUrl(env))}">Open Repo City</a></p></main>`, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
async function watchConfirm(env, token) {
  if (!/^[A-Za-z0-9]{24}$/.test(token || '')) return infoPage('Link not valid', 'This confirmation link is not valid.', env);
  const w = JSON.parse((await env.RC_KV.get('watch:' + token)) || 'null');
  if (!w) return infoPage('Link expired', 'This confirmation link has expired. Ask for a new one from Repo City.', env);
  w.status = 'active';
  w.nextCheck = Date.now();
  await env.RC_KV.put('watch:' + token, JSON.stringify(w));
  return infoPage('You are watching ' + w.repo, `Repo City will check <b>${esc(w.repo)}</b> every week and email <b>${esc(w.email)}</b> when risky files or vulnerable dependencies appear.`, env);
}
async function watchUnsubscribe(env, token) {
  if (/^[A-Za-z0-9]{24}$/.test(token || '')) await env.RC_KV.delete('watch:' + token);
  return infoPage('Unsubscribed', 'You will not get any more emails about this repository.', env);
}

export async function runWatches(env, now = Date.now()) {
  if (!env.RC_KV) return { checked: 0 };
  const batch = Number(env.WATCH_BATCH || 3);
  const due = [];
  let cursor;
  do {
    const page = await env.RC_KV.list({ prefix: 'watch:', cursor, limit: 1000 });
    for (const k of page.keys) {
      if (due.length >= batch * 4) break;
      const w = JSON.parse((await env.RC_KV.get(k.name)) || 'null');
      if (w && w.status === 'active' && (w.nextCheck || 0) <= now) due.push([k.name, w]);
    }
    cursor = page.list_complete ? null : page.cursor;
  } while (cursor && due.length < batch * 4);
  due.sort((a, b) => (a[1].nextCheck || 0) - (b[1].nextCheck || 0));
  let checked = 0;
  const origin = env.WORKER_URL ? env.WORKER_URL.replace(/\/$/, '') : '';
  for (const [key, w] of due.slice(0, batch)) {
    try {
      const snap = await repoSnapshot(env, w.repo, { deps: true });
      const last = w.last;
      const changes = [];
      if (last) {
        const newRisky = snap.risky.filter((p) => !last.risky.includes(p));
        const newVulns = (snap.vulns || []).filter((v) => !(last.vulns || []).includes(v));
        const fixedVulns = (last.vulns || []).filter((v) => !(snap.vulns || []).includes(v));
        if (newRisky.length) changes.push({ title: `New risky files (${newRisky.length})`, items: newRisky.slice(0, 20) });
        if (newVulns.length) changes.push({ title: `New vulnerable dependencies (${newVulns.length})`, items: newVulns.slice(0, 20).map((v) => `${v.split(':').slice(1).join(':')} — ${(snap.vulnIds[v] || []).join(', ')}`) });
        if (fixedVulns.length) changes.push({ title: `Fixed since last week (${fixedVulns.length})`, items: fixedVulns.slice(0, 20).map((v) => v.split(':').slice(1).join(':')) });
      }
      if (changes.length) {
        const token = key.slice('watch:'.length);
        const unsub = `${origin}/api/watch/unsubscribe?t=${token}`;
        const view = `${siteUrl(env)}?repo=${snap.repo}`;
        await sendEmail(env, w.email, `Repo City: changes in ${snap.repo}`,
          changes.map((c) => `${c.title}\n${c.items.map((i) => ' - ' + i).join('\n')}`).join('\n\n') + `\n\nOpen the city: ${view}\nStop these emails: ${unsub}`,
          emailHtml([`<p>Weekly check of <b>${esc(snap.repo)}</b> found changes:</p>`,
            ...changes.map((c) => `<h3 style="font-size:15px;margin:16px 0 6px">${esc(c.title)}</h3><ul>${c.items.map((i) => `<li><code>${esc(i)}</code></li>`).join('')}</ul>`),
            `<p><a href="${esc(view)}">Open the city</a> · <a href="${esc(unsub)}">Stop these emails</a></p>`]));
      }
      w.last = { sha: snap.sha, risky: snap.risky, vulns: snap.vulns || [], files: snap.files, t: snap.t };
      w.nextCheck = now + 7 * 86400 * 1000;
      w.failures = 0;
      await env.RC_KV.put(key, JSON.stringify(w));
      await env.RC_KV.put('watchstate:' + snap.repo.toLowerCase(), JSON.stringify({ vulns: (snap.vulns || []).length, risky: snap.risky.length, t: snap.t }), { expirationTtl: 30 * 86400 });
      checked++;
    } catch (e) {
      w.failures = (w.failures || 0) + 1;
      w.nextCheck = now + Math.min(7, w.failures) * 86400 * 1000;
      if (w.failures >= 6) w.status = 'stopped';
      await env.RC_KV.put(key, JSON.stringify(w));
    }
  }
  return { checked, due: due.length };
}

// ------------------------------------------------------------------ router
async function route(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname;
  const cors = corsHeaders(req, env);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  const withCors = (res) => { for (const [k, v] of Object.entries(cors)) res.headers.set(k, v); return res; };

  if (p === '/' || p === '') return Response.redirect(siteUrl(env), 302);
  if (p.startsWith('/api/gh/')) return withCors(await proxyGitHub(req, env, p.slice('/api/gh'.length), url.search));
  if (p.startsWith('/api/osv/')) return withCors(await proxyOsv(req, p.slice('/api/osv'.length)));
  if (p === '/auth/login') return authLogin(req, env, url);
  if (p === '/auth/callback') return authCallback(req, env, url);
  if (p === '/api/config') return withCors(json({ signIn: !!(env.GITHUB_CLIENT_ID && env.STATE_SECRET), email: !!(env.RESEND_API_KEY && env.EMAIL_FROM), links: !!env.RC_KV }));
  let m;
  if ((m = /^\/api\/pins\/([^/]+\/[^/]+)$/.exec(p))) return withCors(await pins(req, env, decodeURIComponent(m[1])));
  if (p === '/api/links' && req.method === 'POST') return withCors(await createLink(req, env));
  if ((m = /^\/api\/links\/([A-Za-z0-9]+)$/.exec(p))) { const v = await getView(env, m[1]); return withCors(v ? json(v) : json({ error: 'Not found' }, 404)); }
  if ((m = /^\/s\/([A-Za-z0-9]+)$/.exec(p))) return shortLinkPage(req, env, m[1]);
  if ((m = /^\/r\/([^/]+\/[^/]+)$/.exec(p))) return repoPage(req, env, decodeURIComponent(m[1]));
  if ((m = /^\/img\/([A-Za-z0-9]+)\.png$/.exec(p))) return image(env, 'img:' + m[1], 31536000);
  if ((m = /^\/img\/repo\/([^/]+\/[^/]+)\.png$/.exec(p))) return image(env, 'repoimg:' + decodeURIComponent(m[1]).toLowerCase(), 3600);
  if ((m = /^\/badge\/([^/]+\/[^/]+)\.svg$/.exec(p))) return badge(env, decodeURIComponent(m[1]));
  if (p === '/api/watch' && req.method === 'POST') return withCors(await watchCreate(req, env));
  if (p === '/api/watch/confirm') return watchConfirm(env, url.searchParams.get('t'));
  if (p === '/api/watch/unsubscribe') return watchUnsubscribe(env, url.searchParams.get('t'));
  return withCors(json({ error: 'Not found' }, 404));
}

export default {
  async fetch(req, env, ctx) {
    try {
      return await route(req, env, ctx);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      const res = json({ error: e instanceof HttpError ? e.message : 'Something went wrong' }, status);
      for (const [k, v] of Object.entries(corsHeaders(req, env))) res.headers.set(k, v);
      return res;
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runWatches(env));
  },
};
export { badgeSvg, repoSnapshot, osv };
