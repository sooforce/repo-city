// A fake GitHub, raw file server, OSV database and Repo City backend for the tests.
const SHA = 'c'.repeat(40);
export const files = { 'README.md': 4000, 'package.json': 900, 'package-lock.json': 5000, '.env': 120, '.github/workflows/ci.yml': 800 };
for (let i = 0; i < 10; i++) files[`src/lib/util${i}.ts`] = 2000 + i * 300;
for (let i = 0; i < 6; i++) files[`src/app/view${i}.tsx`] = 3000 + i * 500;
for (let i = 0; i < 4; i++) files[`tests/t${i}.test.ts`] = 1500;
for (const p of ['ui', 'api']) { files[`packages/${p}/package.json`] = 600; for (let i = 0; i < 4; i++) files[`packages/${p}/src/m${i}.ts`] = 1200 + i * 100; }
files['src/index.ts'] = 2500;
files['src/old/legacy.ts'] = 4000;

const info = (name, extra = {}) => ({ full_name: `acme/${name}`, name, owner: { login: 'acme' }, default_branch: 'main', html_url: `https://github.com/acme/${name}`,
  description: 'A demo shop.', stargazers_count: 1234, language: 'TypeScript', license: { spdx_id: 'MIT' }, private: false, created_at: '2022-01-01T00:00:00Z', ...extra });

function content(p) {
  if (p === 'package.json') return JSON.stringify({ name: 'storefront', main: 'dist/index.js', dependencies: { lodash: '4.17.15' } });
  if (p === 'package-lock.json') return JSON.stringify({ packages: { 'node_modules/lodash': { version: '4.17.15' } } });
  if (p.endsWith('package.json')) return JSON.stringify({ name: '@acme/' + p.split('/')[1] });
  if (p === 'src/index.ts') return "import './app/view0';\nimport { u } from './lib/util0';\n";
  if (p === 'src/lib/util1.ts') return "import { a } from './util2';\nimport _ from 'lodash';\n";
  if (p === 'src/lib/util2.ts') return "import { b } from './util1';\n";
  if (p.startsWith('src/app/')) return "import React from 'react';\nimport { u } from '../lib/util1';\nimport { v } from '../lib/util3';\n";
  return 'export const x = 1;\n';
}

export const calls = { links: [], pins: [], watch: [], proxy: 0 };
const H = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-ratelimit-remaining, x-ratelimit-reset', 'x-ratelimit-remaining': '50', 'x-ratelimit-limit': '60' };
const commits = Array.from({ length: 30 }, (_, i) => (i + 1).toString(16).padStart(40, '0'));

async function github(route, path, q) {
  const J = (o, status = 200, headers = H) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(o), headers });
  let m;
  if ((m = /^\/repos\/acme\/(storefront|empty)$/.exec(path))) return J(info(m[1]));
  if (path === '/repos/acme/limited') return route.fulfill({ status: 403, body: '{}', headers: { ...H, 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 1500) } });
  if (/^\/repos\/acme\/\w+\/commits\/main$/.test(path)) return route.fulfill({ status: 200, body: SHA, contentType: 'text/plain', headers: H });
  if (path.startsWith('/repos/acme/storefront/git/trees/')) return J({ tree: Object.entries(files).map(([p, size]) => ({ path: p, type: 'blob', size })), truncated: false });
  if (path.startsWith('/repos/acme/empty/git/trees/')) return J({ tree: [], truncated: false });
  if (path === '/repos/acme/storefront/commits') {
    if (q.get('until')) return J([{ sha: SHA, commit: { committer: { date: q.get('until') } } }]);
    return J(commits.map((sha) => ({ sha })));
  }
  if ((m = /^\/repos\/acme\/storefront\/commits\/(\w+)$/.exec(path))) {
    const i = commits.indexOf(m[1]);
    const src = Object.keys(files).filter((p) => p.startsWith('src/'));
    return J({ commit: { committer: { date: `2026-11-${String(30 - (i % 28)).padStart(2, '0')}T10:00:00Z` } }, files: [src[i % src.length], src[(i * 7) % src.length], 'src/lib/util1.ts'].map((filename) => ({ filename, additions: 5, deletions: 2 })) });
  }
  return J({}, 404);
}

export async function mockAll(page, { backend = false } = {}) {
  if (backend) await page.route('**/config.js', (r) => r.fulfill({ contentType: 'text/javascript', body: "export const WORKER_URL = 'http://localhost:4173/__worker';" }));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  // Analytics beacon: answered locally so tests never send stats to Cloudflare.
  await page.route(/cloudflareinsights\.com/, (r) => r.fulfill({ status: 204, contentType: 'text/javascript', body: '' }));
  await page.route('https://api.github.com/**', (route) => {
    const u = new URL(route.request().url());
    if (u.pathname === '/user') return route.fulfill({ contentType: 'application/json', body: JSON.stringify({ login: 'devuser', avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4' }), headers: H });
    return github(route, u.pathname, u.searchParams);
  });
  await page.route('https://avatars.githubusercontent.com/**', (r) => r.fulfill({ status: 404, body: '' }));
  await page.route('https://raw.githubusercontent.com/**', (route) => {
    const p = decodeURIComponent(new URL(route.request().url()).pathname.split('/').slice(4).join('/'));
    return route.fulfill({ body: content(p), headers: H });
  });
  await page.route('https://api.osv.dev/**', async (route) => {
    const u = new URL(route.request().url());
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { ...H, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'POST' } });
    if (u.pathname === '/v1/querybatch') {
      const b = JSON.parse(route.request().postData());
      return route.fulfill({ contentType: 'application/json', headers: H, body: JSON.stringify({ results: b.queries.map((q) => (q.package.name === 'lodash' ? { vulns: [{ id: 'GHSA-35jh-r3h4-6jhm' }] } : {})) }) });
    }
    return route.fulfill({ contentType: 'application/json', headers: H, body: JSON.stringify({ id: 'GHSA-35jh-r3h4-6jhm', summary: 'Prototype pollution in lodash', database_specific: { severity: 'HIGH' } }) });
  });
  await page.route('**/__worker/**', async (route) => {
    const u = new URL(route.request().url());
    const p = u.pathname.replace('/__worker', '');
    const J = (o, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(o), headers: H });
    if (p === '/api/config') return J({ signIn: true, email: true, links: true });
    if (p.startsWith('/api/gh/')) { calls.proxy++; return github(route, p.slice('/api/gh'.length), u.searchParams); }
    if (p === '/api/links') { calls.links.push(JSON.parse(route.request().postData())); return J({ id: 'abc12345', url: 'http://localhost:4173/__worker/s/abc12345' }); }
    if (p === '/api/links/shared01') return J({ repo: 'acme/storefront', file: 'src/lib/util3.ts', mode: 'kind', cam: null, pins: [{ path: 'src/index.ts', note: 'Start reading here' }] });
    if (p.startsWith('/api/pins/')) { if (route.request().method() === 'PUT') { calls.pins.push(JSON.parse(route.request().postData())); return J({ ok: true }); } return J({ pins: [] }); }
    if (p === '/api/watch') { calls.watch.push(JSON.parse(route.request().postData())); return J({ ok: true }); }
    if (p.startsWith('/badge/')) return route.fulfill({ contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>' });
    return J({ error: 'not found' }, 404);
  });
}

// Fail the test on any page error or CSP violation.
export function watchErrors(page) {
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
  return errors;
}
export async function loaded(page) {
  await page.waitForFunction(() => document.getElementById('loading').hidden && document.getElementById('panel-body').textContent.trim().length > 0, null, { timeout: 30_000 });
}
export async function idle(page) {
  await page.waitForFunction(() => document.getElementById('progress').hidden, null, { timeout: 45_000 });
}
