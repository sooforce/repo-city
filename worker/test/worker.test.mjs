// Runs the Worker in Node with fake GitHub, OSV, Resend and Cloudflare KV/cache.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// ---------- fakes
class FakeKV {
  constructor() { this.m = new Map(); }
  async get(k, type) { const v = this.m.get(k); if (v == null) return null; if (type === 'arrayBuffer') return v instanceof Uint8Array ? v.buffer : new TextEncoder().encode(v).buffer; if (type === 'stream') return new Blob([v]).stream(); return typeof v === 'string' ? v : new TextDecoder().decode(v); }
  async put(k, v) { this.m.set(k, v); }
  async delete(k) { this.m.delete(k); }
  async list({ prefix }) { return { keys: [...this.m.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }; }
}
const cacheStore = new Map();
globalThis.caches = { default: { async match(r) { const v = cacheStore.get(r.url); return v ? v.clone() : undefined; }, async put(r, res) { cacheStore.set(r.url, res.clone()); } } };
const calls = [];
const SHA = 'a'.repeat(40);
const TREE = { tree: [
  { path: 'README.md', type: 'blob', size: 100 }, { path: 'package.json', type: 'blob', size: 200 },
  { path: 'src/index.js', type: 'blob', size: 900 }, { path: '.env', type: 'blob', size: 50 }, { path: 'certs/dev.key', type: 'blob', size: 50 },
], truncated: false };
globalThis.fetch = async (input, init = {}) => {
  const url = typeof input === 'string' ? input : input.url;
  const method = init.method || 'GET';
  const headers = new Headers(init.headers || {});
  calls.push({ url, method, auth: headers.get('authorization') });
  const J = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '4999', etag: '"x"' } });
  if (url === 'https://api.github.com/repos/acme/shop') return J({ full_name: 'acme/shop', name: 'shop', private: false, default_branch: 'main', owner: { login: 'acme' } });
  if (url === 'https://api.github.com/repos/acme/secret') return J({ full_name: 'acme/secret', name: 'secret', private: true, default_branch: 'main', owner: { login: 'acme' } });
  if (url === 'https://api.github.com/repos/acme/shop/commits/main') return new Response(SHA, { status: 200 });
  if (url.startsWith(`https://api.github.com/repos/acme/shop/git/trees/${SHA}`)) return J(TREE);
  if (url === 'https://api.github.com/user') return headers.get('authorization') === 'Bearer goodtoken' ? J({ id: 42, login: 'dev' }) : J({ message: 'Bad credentials' }, 401);
  if (url.startsWith('https://raw.githubusercontent.com/acme/shop/')) return new Response(JSON.stringify({ dependencies: { lodash: '4.17.15' } }));
  if (url === 'https://api.osv.dev/v1/querybatch') { const b = JSON.parse(init.body); return J({ results: b.queries.map((q) => (q.package.name === 'lodash' ? { vulns: [{ id: 'GHSA-1' }] } : {})) }); }
  if (url.startsWith('https://api.osv.dev/v1/vulns/')) return J({ id: 'GHSA-1', summary: 'bad' });
  if (url === 'https://github.com/login/oauth/access_token') { const b = JSON.parse(init.body); return J(b.code === 'ok' ? { access_token: 'gho_abc' } : { error: 'bad_verification_code' }); }
  if (url === 'https://api.resend.com/emails') { calls.at(-1).body = JSON.parse(init.body); return J({ id: 'e1' }); }
  return new Response('not mocked: ' + url, { status: 599 });
};
const { default: worker, runWatches } = await import('../src/index.js');
const env = { SITE_URL: 'https://site.example/repo-city/', WORKER_URL: 'https://w.example', GITHUB_TOKEN: 'srv', GITHUB_CLIENT_ID: 'cid', GITHUB_CLIENT_SECRET: 'csec', STATE_SECRET: 'state-secret', RESEND_API_KEY: 'rk', EMAIL_FROM: 'Repo City <w@x.com>', RC_KV: new FakeKV(), WATCH_BATCH: '3' };
const ctx = { waitUntil() {} };
const call = (path, init = {}) => worker.fetch(new Request('https://w.example' + path, { headers: { origin: 'https://site.example', ...(init.headers || {}) }, ...init }), env, ctx);

test('proxy serves public repo data with CORS and caches it', async () => {
  calls.length = 0;
  const r1 = await call(`/api/gh/repos/acme/shop/git/trees/${SHA}?recursive=1`);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('access-control-allow-origin'), 'https://site.example');
  assert.equal(r1.headers.get('x-rc-cache'), 'MISS');
  assert.equal((await r1.json()).tree.length, 5);
  const r2 = await call(`/api/gh/repos/acme/shop/git/trees/${SHA}?recursive=1`);
  assert.equal(r2.headers.get('x-rc-cache'), 'HIT');
  assert.ok(calls.filter((c) => c.url.includes('/git/trees/')).length === 1, 'second request came from cache');
  assert.ok(calls.some((c) => c.auth === 'Bearer srv'), 'server token used');
});
test('proxy refuses private repos and unknown paths, and ignores other origins', async () => {
  assert.equal((await call('/api/gh/repos/acme/secret/git/trees/' + SHA)).status, 404);
  assert.equal((await call('/api/gh/users/acme')).status, 404);
  const r = await worker.fetch(new Request('https://w.example/api/gh/repos/acme/shop', { headers: { origin: 'https://evil.example' } }), env, ctx);
  assert.equal(r.headers.get('access-control-allow-origin'), null);
});
test('a user token is passed through and not cached', async () => {
  calls.length = 0;
  const r = await call('/api/gh/repos/acme/secret', { headers: { authorization: 'Bearer usertoken' } });
  assert.equal(r.headers.get('x-rc-cache'), 'BYPASS');
  assert.equal(calls[0].auth, 'Bearer usertoken');
});
test('OSV proxy forwards batch queries', async () => {
  const r = await call('/api/osv/v1/querybatch', { method: 'POST', body: JSON.stringify({ queries: [{ package: { name: 'lodash', ecosystem: 'npm' }, version: '4.17.15' }] }) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).results[0].vulns[0].id, 'GHSA-1');
});
test('sign-in round trip returns the token in the URL fragment only', async () => {
  const r = await call('/auth/login?return=' + encodeURIComponent('https://site.example/repo-city/?repo=acme/shop'));
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get('location'));
  assert.equal(loc.origin, 'https://github.com');
  const state = loc.searchParams.get('state');
  const cb = await call(`/auth/callback?code=ok&state=${encodeURIComponent(state)}`);
  const back = cb.headers.get('location');
  assert.ok(back.startsWith('https://site.example/repo-city/?repo=acme/shop#rc_token=gho_abc'), back);
  const bad = await call(`/auth/callback?code=ok&state=${encodeURIComponent(state.slice(0, -3) + 'xyz')}`);
  assert.match(bad.headers.get('location'), /rc_auth_error=expired/);
  const evil = await call('/auth/login?return=' + encodeURIComponent('https://evil.example/'));
  const st = new URL(evil.headers.get('location')).searchParams.get('state');
  const cb2 = await call(`/auth/callback?code=ok&state=${encodeURIComponent(st)}`);
  assert.ok(cb2.headers.get('location').startsWith('https://site.example/repo-city/#'), 'foreign return URL replaced by the site');
});
test('pins are stored per GitHub user', async () => {
  const put = await call('/api/pins/acme/shop', { method: 'PUT', headers: { authorization: 'Bearer goodtoken', 'content-type': 'application/json' }, body: JSON.stringify({ pins: [{ path: 'src/index.js', note: 'start here' }] }) });
  assert.equal(put.status, 200);
  const get = await call('/api/pins/acme/shop', { headers: { authorization: 'Bearer goodtoken' } });
  assert.equal((await get.json()).pins[0].note, 'start here');
  assert.equal((await call('/api/pins/acme/shop', { headers: { authorization: 'Bearer nope' } })).status, 401);
  assert.equal((await call('/api/pins/acme/shop')).status, 401);
});
test('short links store a view and serve a preview page', async () => {
  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]).toString('base64');
  const r = await call('/api/links', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ repo: 'acme/shop', file: 'src/index.js', cam: [1, 2, 3, 4, 5, 6], mode: 'risk', pins: [{ path: 'src/index.js', note: 'hi' }], image: png }) });
  const { id, url } = await r.json();
  assert.match(url, /\/s\/[A-Za-z0-9]{8}$/);
  const v = await (await call('/api/links/' + id)).json();
  assert.equal(v.file, 'src/index.js'); assert.equal(v.mode, 'risk'); assert.equal(v.pins[0].note, 'hi');
  const page = await (await call('/s/' + id)).text();
  assert.match(page, /og:image" content="https:\/\/w\.example\/img\/[A-Za-z0-9]+\.png/);
  assert.match(page, /site\.example\/repo-city\/\?repo=acme\/shop&amp;view=/);
  const img = await call(`/img/${id}.png`);
  assert.equal(img.headers.get('content-type'), 'image/png');
  const repoPage = await (await call('/r/acme/shop')).text();
  assert.match(repoPage, /img\/repo\/acme\/shop\.png/);
  const bad = await call('/api/links', { method: 'POST', body: JSON.stringify({ repo: 'acme/shop', image: 'data:image/png;base64,AAAA' }) });
  assert.equal(bad.status, 400);
  const xss = await (await call('/r/acme/%3Cscript%3E')).status;
  assert.equal(xss, 404);
});
test('badge counts files and risky files', async () => {
  const svg = await (await call('/badge/acme/shop.svg')).text();
  assert.match(svg, /5 files · 2 risky/);
  const fallback = await (await call('/badge/acme/secret.svg')).text();
  assert.match(fallback, /view as a city/);
});
test('watch: confirm, baseline, then email only on changes', async () => {
  calls.length = 0;
  const r = await call('/api/watch', { method: 'POST', body: JSON.stringify({ repo: 'acme/shop', email: 'dev@example.com' }) });
  assert.equal(r.status, 200);
  const mail = calls.find((c) => c.url === 'https://api.resend.com/emails');
  const link = /https:\/\/w\.example\/api\/watch\/confirm\?t=[A-Za-z0-9]+/.exec(mail.body.text)[0];
  const conf = await worker.fetch(new Request(link), env, ctx);
  assert.match(await conf.text(), /You are watching acme\/shop/);
  calls.length = 0;
  let res = await runWatches(env);
  assert.equal(res.checked, 1);
  assert.equal(calls.filter((c) => c.url === 'https://api.resend.com/emails').length, 0, 'baseline sends no email');
  // nothing due until next week
  res = await runWatches(env);
  assert.equal(res.checked, 0);
  // a week later a new risky file appears
  TREE.tree.push({ path: 'prod/secrets.yaml', type: 'blob', size: 10 });
  const key = [...env.RC_KV.m.keys()].find((k) => k.startsWith('watch:'));
  const w = JSON.parse(env.RC_KV.m.get(key)); w.last.risky = w.last.risky.slice(0); env.RC_KV.m.set(key, JSON.stringify(w));
  for (const k of [...cacheStore.keys()]) cacheStore.delete(k);
  res = await runWatches(env, Date.now() + 8 * 86400 * 1000);
  assert.equal(res.checked, 1);
  const sent = calls.filter((c) => c.url === 'https://api.resend.com/emails');
  assert.equal(sent.length, 1);
  assert.match(sent[0].body.text, /prod\/secrets\.yaml/);
  assert.match(sent[0].body.text, /unsubscribe\?t=/);
  const badEmail = await call('/api/watch', { method: 'POST', body: JSON.stringify({ repo: 'acme/shop', email: 'nope' }) });
  assert.equal(badEmail.status, 400);
});
