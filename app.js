import { buildTree, layoutCity, languageStats, demoEntries, formatBytes, CATEGORIES, KINDS, PLATE_H } from './layout.js';
import { CityView, webglOK } from './city.js';
import { store, UserError, rate, hasToken, loadRepo, loadHistory, historyDepth, loadSnapshots, snapshotCount, treeEntries, api, getToken, idb, gh } from './github.js';
import * as config from './config.js';
// Read settings defensively: a missing entry in config.js just switches that feature off.
const WORKER_URL = typeof config.WORKER_URL === 'string' ? config.WORKER_URL : '';
const SENTRY_DSN = typeof config.SENTRY_DSN === 'string' ? config.SENTRY_DSN.trim() : '';
// Inside the VS Code extension the page is told so by a meta tag (no inline scripts are allowed there).
const isVSCode = !!document.querySelector('meta[name="rc-host"][content="vscode"]');
import { findImports } from './deps.js';
import { fromFileList, fromDrop } from './local.js';
import { startHere, findPackages, namePackages, findAlerts, LEVELS, scanImports, scanLimit, scanTargets, folderDeps, checkDependencies, filesUsingVulnerable, riskScores, buildReport, reportHtml, osv, scanKey, buildGraph, SCANNABLE, unusedFiles, findCycles, readOf } from './analysis.js';

// ================================================================ helpers
const $ = (id) => document.getElementById(id);
const pbody = () => $('panel-body');
// replaceChildren for the panel, accepting nested arrays and nulls.
const fillPanel = (...kids) => pbody().replaceChildren(...kids.flat(Infinity).filter((k) => k != null && k !== false));
// Safe element builder: text always goes in via textContent, never as HTML.
function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'style') n.setAttribute('style', v);
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return n;
}
function icon(name) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('class', 'ic'); s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', '#i-' + name); s.append(u);
  return s;
}
let toastTimer;
function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}
function progress(text, onCancel) {
  const p = $('progress');
  p.hidden = !text;
  if (text) $('progress-text').textContent = text;
  const c = $('progress-cancel');
  if (onCancel !== undefined || !text) { c.hidden = !onCancel; c.onclick = onCancel || null; }
}
// Screen-reader announcements.
let announceTimer;
function announce(text) {
  const n = $('sr-status');
  clearTimeout(announceTimer);
  n.textContent = '';
  announceTimer = setTimeout(() => { n.textContent = text; }, 60);
}
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : /(s|x|ch|sh)$/.test(w) ? 'es' : 's'}`;
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');
const fmtDate = (t) => new Date(t).toLocaleDateString([], { year: 'numeric', month: 'short', day: 'numeric' });
const fmtMonth = (t) => new Date(t).toLocaleDateString([], { year: 'numeric', month: 'short' });
function ago(t) {
  const m = Math.round((Date.now() - t) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return fmtDate(t);
}
function mix(a, b, k) {
  const pa = [1, 3, 5].map((i) => parseInt(a.slice(i, i + 2), 16));
  const pb = [1, 3, 5].map((i) => parseInt(b.slice(i, i + 2), 16));
  return '#' + pa.map((v, i) => Math.round(v + (pb[i] - v) * k).toString(16).padStart(2, '0')).join('');
}
function ramp(stops, t) {
  t = Math.min(1, Math.max(0, t));
  const s = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(s));
  return mix(stops[i], stops[i + 1], s - i);
}

// ================================================================ theme
const currentTheme = () => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
const views = new Set();
function setTheme(t, persist) {
  document.documentElement.setAttribute('data-theme', t);
  if (persist) store.set('rc-theme', t);
  views.forEach((v) => v.applyTheme(t));
  if (state.data) applyColors();
}
window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
  if (!store.get('rc-theme')) setTheme(e.matches ? 'light' : 'dark', false);
});
document.querySelectorAll('.theme-toggle').forEach((b) =>
  b.addEventListener('click', () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark', true)));
function makeView(container, opts) {
  const v = new CityView(container, { ...opts, theme: currentTheme() });
  views.add(v);
  return v;
}
function dropView(v) { if (v) { v.dispose(); views.delete(v); } }

// ================================================================ state
const state = {
  view: null, demo: null, data: null, selected: null, loadId: 0, parsed: null,
  colorMode: 'lang', hidden: new Set(), night: store.get('rc-night') === '1',
  history: null, historyBusy: false, deps: null, depsId: 0, tl: null, flying: false,
  pkgs: null, alerts: null, stops: [], pkgJson: null, graph: null, scanBusy: false, health: null, healthBusy: false,
  vulnFiles: new Map(), vulnManifests: new Set(), risk: null, tab: 'details', sort: { key: 'size', dir: -1 }, listFilter: '', tour: null,
  unused: null, cycles: null, pins: new Map(), sharedPins: [], camMoved: false, user: null,
};

// ================================================================ backend (optional)
const backend = { url: (WORKER_URL || '').replace(/\/$/, ''), signIn: false, email: false, links: false };
if (backend.url) {
  api.proxy = backend.url + '/api/gh';
  osv.base = backend.url + '/api/osv';
  fetch(backend.url + '/api/config').then((r) => r.json()).then((c) => {
    Object.assign(backend, c);
    renderAccount();
    if (state.data && !state.selected && !state.tl && state.tab === 'details') renderPanel();
  }).catch(() => { /* backend unreachable: everything still works directly */ });
}
// Coming back from "Sign in with GitHub": the token arrives in the URL fragment.
function readAuthFragment() {
  const h = new URLSearchParams(location.hash.slice(1));
  if (!h.has('rc_token') && !h.has('rc_auth_error')) return false;
  if (h.get('rc_token')) { store.set('rc-token', h.get('rc_token')); store.del('rc-user'); setTimeout(() => toast('Signed in with GitHub'), 400); }
  else setTimeout(() => toast('Sign-in did not finish (' + h.get('rc_auth_error') + '). Please try again.', 5000), 400);
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}
readAuthFragment();
// Also handle it when only the #fragment changed (no page reload).
window.addEventListener('hashchange', () => {
  if (!readAuthFragment()) return;
  renderAccount();
  if (state.data) { loadPins(state.data); if (state.tab === 'details' && !state.selected) renderPanel(); }
});
function startSignIn(withPrivate) {
  const ret = location.href.split('#')[0];
  location.href = `${backend.url}/auth/login?return=${encodeURIComponent(ret)}${withPrivate ? '&private=1' : ''}`;
}
function signOut() {
  store.del('rc-token'); store.del('rc-user');
  state.user = null;
  renderAccount();
  closeAccountMenu();
  toast('Signed out');
  if (state.data && !state.selected && state.tab === 'details') renderPanel();
}
async function loadUser() {
  const token = getToken();
  if (!token) { state.user = null; return null; }
  try { const c = JSON.parse(store.get('rc-user') || 'null'); if (c) { state.user = c; return c; } } catch { /* refetch */ }
  try {
    const r = await fetch('https://api.github.com/user', { headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' } });
    if (!r.ok) return null;
    const u = await r.json();
    state.user = { login: u.login, avatar: u.avatar_url };
    store.set('rc-user', JSON.stringify(state.user));
    return state.user;
  } catch { return null; }
}
function avatarUrl(a) { try { const u = new URL(a); if (u.protocol === 'https:') u.searchParams.set('s', '48'); return u.toString(); } catch { return ''; } }
async function renderAccount() {
  const token = getToken();
  const u = token ? await loadUser() : null;
  document.querySelectorAll('.account-btn').forEach((b) => {
    if (token) {
      b.hidden = false;
      b.replaceChildren(u && u.avatar ? el('img', { src: avatarUrl(u.avatar), alt: '', class: 'avatar', width: '20', height: '20' }) : icon('github'), el('span', { class: 'label' }, u ? u.login : 'Signed in'));
      b.setAttribute('aria-label', u ? `Account: ${u.login}` : 'Account');
    } else if (backend.signIn) {
      b.hidden = false;
      b.replaceChildren(icon('github'), el('span', { class: 'label' }, 'Sign in'));
      b.setAttribute('aria-label', 'Sign in with GitHub');
    } else b.hidden = true;
  });
  $('signin-section').hidden = !backend.signIn;
}
function closeAccountMenu() { $('account-menu').hidden = true; document.querySelectorAll('.account-btn').forEach((b) => b.setAttribute('aria-expanded', 'false')); }
document.querySelectorAll('.account-btn').forEach((b) => b.addEventListener('click', (e) => {
  if (!getToken()) { openToken(); return; }
  const m = $('account-menu');
  const open = m.hidden;
  closeAccountMenu();
  if (!open) return;
  const r = b.getBoundingClientRect();
  m.style.top = r.bottom + 6 + 'px';
  m.style.right = Math.max(8, window.innerWidth - r.right) + 'px';
  $('account-who').textContent = state.user ? `Signed in as ${state.user.login}` : 'Signed in';
  m.hidden = false;
  b.setAttribute('aria-expanded', 'true');
  e.stopPropagation();
}));
document.addEventListener('mousedown', (e) => { if (!$('account-menu').hidden && !$('account-menu').contains(e.target) && !e.target.closest('.account-btn')) closeAccountMenu(); });
$('account-signout').addEventListener('click', signOut);
$('account-token').addEventListener('click', () => { closeAccountMenu(); openToken(); });

// ================================================================ remembered settings (per repo)
const prefKey = (full) => 'rc-view:' + full.toLowerCase();
function loadPrefs(full) { try { return JSON.parse(store.get(prefKey(full)) || 'null') || {}; } catch { return {}; } }
function savePrefs() {
  if (!state.data) return;
  store.set(prefKey(state.data.full), JSON.stringify({ mode: state.colorMode, hidden: [...state.hidden], tab: state.tab }));
}

// ================================================================ routing
function parseRepo(input) {
  let s = String(input || '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/^github\.com\//i, '');
  s = s.replace(/[?#].*$/, '');
  const parts = s.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0], repo = parts[1].replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return null;
  const ref = parts[2] === 'tree' && parts.length > 3 ? parts.slice(3).join('/') : null;
  const pr = (parts[2] === 'pull' || parts[2] === 'pulls') && /^\d{1,7}$/.test(parts[3] || '') ? Number(parts[3]) : null;
  return { owner, repo, ref, pr };
}
function route() {
  if (isVSCode) return;
  const p = new URLSearchParams(location.search);
  if (p.get('local')) {
    if (state.data && state.data.source === 'local') return;
    history.replaceState(null, '', location.pathname);
    showLanding();
    toast("For privacy, local folders can't be reopened from a link. Open the folder again.", 5000);
    return;
  }
  const parsed = p.get('repo') ? parseRepo(p.get('repo')) : null;
  if (parsed) {
    if (p.get('ref')) parsed.ref = p.get('ref');
    if (/^\d{1,7}$/.test(p.get('pr') || '')) parsed.pr = Number(p.get('pr'));
    showApp(parsed);
  } else showLanding();
}
const VIEW_PARAMS = ['file', 'cam', 'mode', 'view'];
function navigate(parsed) {
  const q = new URLSearchParams({ repo: `${parsed.owner}/${parsed.repo}` });
  if (parsed.ref) q.set('ref', parsed.ref);
  if (parsed.pr) q.set('pr', String(parsed.pr));
  history.pushState(null, '', '?' + q.toString().replace('%2F', '/'));
  route();
}
window.addEventListener('popstate', route);

function showLanding() {
  stopModes();
  stopWeather();
  hideHints();
  $('app').hidden = true;
  $('landing').hidden = false;
  document.title = 'Repo City — see any codebase as a city';
  dropView(state.view); state.view = null;
  state.data = null;
  if (!state.demo && webglOK()) {
    state.demo = makeView($('demo'), { autoRotate: true, noZoom: true, tight: true, label: 'Demo repository drawn as a 3D city' });
    const root = buildTree(demoEntries());
    const layout = layoutCity(root);
    state.demo.setCity(layout);
    state.demo.setColors(layout.buildings.map((b) => CATEGORIES[b.file.cat].color));
    $('demo-legend').replaceChildren(...languageStats(root).map((s) => el('span', {}, el('i', { class: 'swatch', style: `background:${s.color}` }), s.name)));
  }
}

function appShell() {
  $('landing').hidden = true;
  $('app').hidden = false;
  dropView(state.demo); state.demo = null;
  if (!webglOK()) { showError(new UserError('3D is not available', 'This browser or device has WebGL turned off, so the city cannot be drawn.')); return false; }
  if (!state.view) {
    state.view = makeView($('city'), { exportable: true });
    state.view.setNight(state.night);
    bindStage();
    bindKeyboardNav();
  }
  return true;
}
function showApp(parsed) {
  if (appShell()) load(parsed);
}

// ================================================================ loading a repo
function setLoading(text) {
  $('loading').hidden = !text;
  if (text) $('loading-text').textContent = text;
}
let resetTimer;
function showError(err) {
  setLoading(null);
  $('error').hidden = false;
  if (!navigator.onLine) err = new UserError("You're offline", 'Repo City needs an internet connection to read GitHub. It will work again once you reconnect.');
  $('error-title').textContent = err.title || 'Something went wrong';
  $('error-text').textContent = err instanceof UserError ? err.message : 'An unexpected error stopped the city from loading. Please try again.';
  const limited = /rate limit/i.test(err.title || '');
  const reset = $('error-reset');
  clearInterval(resetTimer);
  reset.hidden = !(limited && rate.reset);
  if (limited && rate.reset) {
    const tick = () => {
      const s = Math.max(0, Math.round((rate.reset - Date.now()) / 1000));
      reset.textContent = s ? `Resets in ${Math.floor(s / 60)} min ${s % 60} s` : 'You can try again now.';
      if (!s) clearInterval(resetTimer);
    };
    tick(); resetTimer = setInterval(tick, 1000);
  }
  $('error-signin').hidden = !(backend.signIn && !getToken());
  $('error-token').hidden = backend.signIn && !getToken();
  if (!(err instanceof UserError)) console.error(err);
}
$('error-retry').addEventListener('click', () => { if (state.parsed) load(state.parsed, true); });
$('error-signin').addEventListener('click', () => startSignIn(false));
window.addEventListener('offline', () => toast("You're offline. Things already loaded keep working.", 5000));
window.addEventListener('online', () => toast('Back online'));

function resetForLoad() {
  stopModes();
  $('error').hidden = true;
  fillPanel();
  $('stats').replaceChildren();
  state.view.clearCity();
  state.selected = null; state.history = null; state.deps = null; state.data = null;
  state.pkgs = null; state.alerts = null; state.stops = []; state.pkgJson = null; state.graph = null; state.health = null;
  state.vulnFiles = new Map(); state.vulnManifests = new Set(); state.risk = null;
  state.unused = null; state.cycles = null; state.pins = new Map(); state.sharedPins = []; state.camMoved = false;
  state.codeSearch = null; state.changes = null; state.owners = null; state.weather = null; state.pr = null;
  stopWeather();
  closeResults();
}

async function load(parsed, force = false) {
  const id = ++state.loadId;
  resetForLoad();
  state.parsed = parsed;
  state.localSrc = null;
  $('repo-name').textContent = `${parsed.owner}/${parsed.repo}`;
  $('repo-name').href = `https://github.com/${parsed.owner}/${parsed.repo}`;
  $('repo-ref').textContent = parsed.pr ? `PR #${parsed.pr}` : parsed.ref || '…';
  document.title = `${parsed.owner}/${parsed.repo} · Repo City`;
  setLoading(parsed.pr ? `Reading pull request #${parsed.pr}…` : `Reading ${parsed.owner}/${parsed.repo}…`);
  try {
    if (parsed.pr) { const r = await loadPullRequest(parsed, force); if (id !== state.loadId) return; await buildCity(id, r); return; }
    const r = await loadRepo(parsed.owner, parsed.repo, parsed.ref, force);
    if (id !== state.loadId) return;
    await buildCity(id, { ...r, source: 'github' });
  } catch (err) {
    if (id === state.loadId) showError(err);
  }
}

// Open a folder from the user's computer. Nothing is uploaded.
async function openLocal(result) {
  if (!result) return;
  if (result.error) { toast(result.error, 5000); return; }
  if (!result.files.size) { toast('That folder has no files to show.'); return; }
  if (!appShell()) return;
  history.pushState(null, '', '?local=' + encodeURIComponent(result.name));
  const id = ++state.loadId;
  resetForLoad();
  state.parsed = null;
  state.localSrc = result;
  setLoading(`Reading ${result.name}…`);
  const entries = [...result.files].map(([path, f]) => ({ type: 'blob', path, size: f.size }));
  const info = {
    full_name: result.name, name: result.name, owner: { login: 'local' }, html_url: '', stargazers_count: 0, language: null, license: null,
    private: true, local: true, created_at: null,
    description: `A folder on your computer. Nothing was uploaded.${result.skipped ? ` ${result.skipped.toLocaleString()} generated or ignored files were skipped (dependencies, build output, .gitignore).` : ''}`,
  };
  try {
    await buildCity(id, {
      source: 'local', info, ref: 'local', sha: 'local-' + Math.random().toString(36).slice(2), entries,
      tree: { truncated: result.truncated, files: entries.map((e) => [e.path, e.size]) }, cached: false, cachedAt: Date.now(),
      read: (p) => { const f = result.files.get(p); return f ? f.text() : Promise.reject(new Error('missing')); },
    });
  } catch (err) {
    if (id === state.loadId) showError(err);
  }
}

const isGH = () => !!(state.data && state.data.source === 'github');

async function buildCity(id, r) {
  setLoading('Building the city…');
  await new Promise((res) => setTimeout(res, 16));
  let entries = r.entries || treeEntries(r.tree);
  const changes = r.pr ? null : await visitDiff(r, entries);
  if (id !== state.loadId) return;
  if (changes && changes.deleted && changes.deleted.length) entries = entries.concat(changes.deleted.slice(0, 400).map(([path, size]) => ({ type: 'blob', path, size, ghost: 'deleted' })));
  const root = buildTree(entries);
  if (!root.count) throw new UserError('Nothing to draw', r.source === 'github' ? 'This repository has no files on that branch.' : 'This folder has no files Repo City can show.');
  const layout = layoutCity(root);
  const files = layout.buildings.map((b) => b.file);
  const info = r.info;
  state.data = {
    source: r.source, read: r.read || null, info, ref: r.ref, sha: r.sha, owner: info.owner.login, repo: info.name, full: info.full_name, root, layout, files,
    indexOf: new Map(files.map((f, i) => [f, i])), byPath: new Map(files.map((f, i) => [f.path, i])),
    plateOf: new Map(layout.plates.map((p, i) => [p.dir, i])), dirByPath: new Map(layout.plates.map((p) => [p.dir.path, p.dir])),
    fileSet: new Set(files.map((f) => f.path)), dirSet: new Set(layout.plates.map((p) => p.dir.path).filter(Boolean)),
    langs: languageStats(root), cached: r.cached, cachedAt: r.cachedAt, tree: r.tree, ghosts: r.ghosts || null,
  };
  if (r.pr) state.pr = r.pr;
  state.changes = changes;
  const gh = r.source === 'github';
  $('repo-name').textContent = info.full_name;
  if (gh) $('repo-name').href = info.html_url; else $('repo-name').removeAttribute('href');
  $('repo-ref').textContent = r.pr ? `PR #${r.pr.number}` : gh ? r.ref : r.source === 'vscode' ? 'VS Code workspace' : 'local folder';
  document.title = `${info.full_name} · Repo City`;
  state.view.renderer.domElement.setAttribute('aria-label', `${info.full_name} drawn as a 3D city with ${plural(root.count, 'file')}. Use the arrow keys to move between buildings.`);
  state.view.setCity(layout);
  state.pkgs = findPackages(state.data);
  state.alerts = findAlerts(state.data);
  state.stops = startHere(state.data, null, null);
  applySourceGates();
  // Restore this repo's remembered settings (cheap colour modes only; others need extra requests).
  const prefs = loadPrefs(info.full_name);
  const cheap = (m) => ['lang', 'kind', 'alerts'].includes(m) || (m === 'package' && state.pkgs.list.length);
  const hasChanges = changes && changes.count > 0;
  setColorMode(r.pr ? 'pr' : hasChanges ? 'changes' : cheap(prefs.mode) ? prefs.mode : cheap(state.colorMode) ? state.colorMode : 'lang');
  state.hidden = new Set(Array.isArray(prefs.hidden) ? prefs.hidden.filter((k) => KINDS.some((x) => x.id === k)) : []);
  filterPop.querySelectorAll('input[data-kind]').forEach((c) => { c.checked = !state.hidden.has(c.dataset.kind); });
  if (prefs.tab === 'files' || prefs.tab === 'details') state.tab = prefs.tab;
  for (const tid of ['details', 'files']) { $('tab-' + tid).setAttribute('aria-selected', String(tid === state.tab)); $('tab-' + tid).tabIndex = tid === state.tab ? 0 : -1; }
  state.view.onSettle = () => { state.camMoved = true; syncUrl(); };
  loadPins(state.data);
  applyColors();
  applyFilters();
  applyRings();
  renderStats();
  renderPanel();
  if (hasChanges) toast(`${plural(changes.count, 'file')} changed since your last visit on ${fmtDate(changes.since)}`, 4500);
  setLoading(null);
  announce(`${info.full_name} loaded: ${plural(root.count, 'file')} in ${plural(root.folderCount, 'folder')}.`);
  enrich(state.data);
  if (gh) applyLinkedView(new URLSearchParams(location.search), state.data);
  if (r.tree && r.tree.truncated) toast(gh ? 'Very large repo: GitHub sent only part of the file list, so some files are missing.' : 'Very large folder: only the first 150,000 files are shown.', 5000);
  showHintsOnce();
}

// Features that need GitHub (history, time-lapse, weather, sharing) are hidden for local folders.
function applySourceGates() {
  const gh = isGH();
  for (const id of ['tl-btn', 'weather-btn']) { const b = $(id); if (b) b.hidden = !gh; }
  for (const v of ['activity', 'age', 'risk', 'owners']) { const o = $('color-mode').querySelector(`option[value="${v}"]`); if (o) o.disabled = !gh; }
  $('opt-package').disabled = !(state.pkgs && state.pkgs.list.length);
  const prOpt = $('color-mode').querySelector('option[value="pr"]'); if (prOpt) prOpt.hidden = prOpt.disabled = !state.pr;
  const chOpt = $('color-mode').querySelector('option[value="changes"]'); if (chOpt) chOpt.disabled = !(state.changes && state.changes.count);
  const srOpt = $('color-mode').querySelector('option[value="search"]'); if (srOpt) srOpt.hidden = srOpt.disabled = !state.codeSearch;
  $('start-btn').querySelector('.tool-label').textContent = state.pr ? 'Review tour' : 'Start here';
  $('pr-btn').hidden = !gh;
}

// ================================================================ colours + filters
const NEUTRAL = { dark: '#3A3D45', light: '#C4C7CD', night: '#2A2D36' };
const HEAT = ['#3B6FE0', '#E3B341', '#F0533A'];
const AGE = ['#2FB5A3', '#4F8CF7', '#7C5BD6'];
const neutral = () => NEUTRAL[state.night ? 'night' : currentTheme()];

const PKG_COLORS = ['#4F8CF7', '#E3B341', '#2FB5A3', '#D16BA5', '#E0703E', '#9C6ADE', '#7CC8E8', '#3FB27F', '#C9564F', '#C7B9A2'];
const RISK = ['#2FB5A3', '#E3B341', '#F0533A'];
const GHOST = { deleted: '#8E8A99', removed: '#B5706A' };
const PR_COLORS = { added: '#3FB27F', modified: '#E3B341', changed: '#E3B341', renamed: '#9C6ADE', copied: '#7CC8E8', removed: '#B5706A' };
const CHANGE_COLORS = { added: '#3FB27F', grown: '#E3B341', shrunk: '#4F8CF7' };
const SEARCH_RAMP = ['#E3B341', '#F0533A'];
function fileColor(f, mode = state.colorMode) {
  if (f.ghost) return GHOST[f.ghost] || GHOST.deleted;
  if (mode === 'pr') { const c = state.pr && state.pr.files.get(f.path); return c ? PR_COLORS[c.status] || PR_COLORS.modified : neutral(); }
  if (mode === 'changes') {
    const c = state.changes;
    if (!c || !c.count) return neutral();
    return c.added.has(f.path) ? CHANGE_COLORS.added : c.grown.has(f.path) ? CHANGE_COLORS.grown : c.shrunk.has(f.path) ? CHANGE_COLORS.shrunk : neutral();
  }
  if (mode === 'owners') { const o = state.owners && state.owners.fileOwner.get(f.path); return o ? state.owners.color.get(o.who) || OTHER_OWNER : neutral(); }
  if (mode === 'search') {
    const C = state.codeSearch, m = C && C.map && C.map.get(f.path);
    return m ? ramp(SEARCH_RAMP, Math.min(1, Math.log1p(m.count) / Math.log1p(C.maxCount || 1))) : neutral();
  }
  if (mode === 'kind') return KINDS[f.kind].color;
  if (mode === 'risk') { const r = state.risk && state.risk.map.get(f.path); return r == null ? neutral() : ramp(RISK, r); }
  if (mode === 'package') { const p = state.pkgs && state.pkgs.ofFile.get(f.path); return p ? PKG_COLORS[p.index % PKG_COLORS.length] : neutral(); }
  if (mode === 'alerts') { const l = state.alerts && state.alerts.ofFile.get(f.path); return l ? LEVELS[l].color : neutral(); }
  if (mode === 'vulns') return state.vulnFiles.has(f.path) ? '#F0533A' : state.vulnManifests.has(f.path) ? '#E3B341' : neutral();
  if (mode === 'unused') return state.unusedSet && state.unusedSet.has(f.path) ? '#D98C5F' : neutral();
  if (mode === 'cycles') return state.cycles && state.cycles.files.has(f.path) ? '#F0533A' : neutral();
  if (mode === 'activity' || mode === 'age') {
    const h = state.history && state.history.per.get(f.path);
    if (!h) return neutral();
    if (mode === 'activity') return ramp(HEAT, Math.sqrt(h.edits / state.history.maxEdits));
    const span = state.history.newest - state.history.oldest || 1;
    return ramp(AGE, (state.history.newest - h.last) / span);
  }
  return CATEGORIES[f.cat].color;
}
function applyColors() {
  if (!state.data || state.tl) return;
  state.view.setColors(state.data.files.map((f) => fileColor(f)));
}
function setColorMode(m) {
  state.colorMode = m;
  $('color-mode').value = m;
  if (state.view && state.data && !state.tl) {
    if (m === 'cycles') drawCycleArcs();
    else if (!state.deps) state.view.clearArcs();
    applyRings();
  }
}
const MODES = new Set(['lang', 'kind', 'activity', 'age', 'risk', 'package', 'alerts', 'vulns', 'unused', 'cycles', 'owners', 'changes', 'pr', 'search']);
// Switch colour mode, loading whatever data the mode needs first. Returns false if it could not.
async function switchMode(m) {
  if (!MODES.has(m) || !state.data) return false;
  const prev = state.colorMode;
  if (m === 'package' && !(state.pkgs && state.pkgs.list.length)) return false;
  if ((m === 'pr' && !state.pr) || (m === 'search' && !state.codeSearch) || (m === 'changes' && !(state.changes && state.changes.count))) { setColorMode(prev); return false; }
  if (m === 'owners' && !state.owners) {
    $('color-mode').value = prev;
    if (!isGH() || !(await ensureHistory())) { setColorMode(prev); return false; }
    state.owners = computeOwners(state.data, state.history);
  }
  if ((m === 'activity' || m === 'age' || m === 'risk') && !state.history) {
    $('color-mode').value = prev;
    if (!(await ensureHistory())) { setColorMode(prev); return false; }
  }
  if (m === 'vulns') {
    $('color-mode').value = prev;
    if (!((await ensureHealth()) && (await ensureScan()))) { setColorMode(prev); return false; }
  }
  if ((m === 'unused' || m === 'cycles') && !state.graph) {
    $('color-mode').value = prev;
    if (!(await ensureScan())) { setColorMode(prev); return false; }
  }
  setColorMode(m);
  applyColors();
  savePrefs();
  syncUrl();
  announce('Colouring buildings by ' + $('color-mode').selectedOptions[0].textContent.toLowerCase());
  return true;
}
function isHidden(f) { return state.hidden.has(KINDS[f.kind].id); }
function applyFilters() {
  if (!state.data || state.tl) return;
  const vis = state.hidden.size ? Uint8Array.from(state.data.files, (f) => (isHidden(f) ? 0 : 1)) : null;
  state.view.setVisibility(vis);
  const n = state.hidden.size;
  $('filter-count').hidden = !n;
  $('filter-count').textContent = n;
  if (state.selected && state.selected.kind === 'file' && isHidden(state.data.files[state.selected.index])) clearSelection();
  if (state.deps) drawArcs();
  else if (state.colorMode === 'cycles') drawCycleArcs();
}

$('color-mode').addEventListener('change', async (e) => {
  if (await switchMode(e.target.value)) renderPanel();
});

const filterBtn = $('filter-btn'), filterPop = $('filter-pop');
$('filter-list').replaceChildren(...KINDS.map((k) => el('label', { class: 'check' },
  el('input', { type: 'checkbox', checked: true, 'data-kind': k.id, onchange: (e) => {
    if (e.target.checked) state.hidden.delete(k.id); else state.hidden.add(k.id);
    applyFilters();
    savePrefs();
  } }),
  el('i', { class: 'swatch', style: `background:${k.color}` }), k.name)));
filterBtn.addEventListener('click', () => {
  const open = filterPop.hidden;
  filterPop.hidden = !open;
  filterBtn.setAttribute('aria-expanded', String(open));
});
document.addEventListener('mousedown', (e) => {
  if (!filterPop.hidden && !filterPop.contains(e.target) && !filterBtn.contains(e.target)) {
    filterPop.hidden = true; filterBtn.setAttribute('aria-expanded', 'false');
  }
});
$('filter-reset').addEventListener('click', () => {
  state.hidden.clear();
  filterPop.querySelectorAll('input[type=checkbox]').forEach((c) => { c.checked = true; });
  applyFilters();
});

// ================================================================ history (hotspots + age)
async function ensureHistory() {
  if (state.history) return true;
  if (state.historyBusy || !state.data) return false;
  const d = state.data;
  if (rate.remaining != null && rate.remaining < 8) {
    toast(`Only ${rate.remaining} GitHub requests left this hour. Add a token to read history.`, 5000);
    return false;
  }
  state.historyBusy = true;
  renderPanel();
  progress(`Reading recent commits…`);
  try {
    const h = await loadHistory(d.owner, d.repo, d.sha, (done, total) => progress(`Reading commit ${done} of ${total}`));
    if (state.data !== d) return false;
    state.history = h;
    state.risk = riskScores(d, h);
    state.stops = startHere(d, h, state.pkgJson);
    return true;
  } catch (err) {
    toast(err instanceof UserError ? `${err.title}. ${err.message}` : 'Could not read the history.', 6000);
    if (!(err instanceof UserError)) console.error(err);
    return false;
  } finally {
    state.historyBusy = false;
    progress(null);
    if (state.data === d) renderPanel();
  }
}

// ================================================================ panel
function stat(k, v, onClick) {
  return el('div', { class: 'stat' }, el('span', { class: 'k' }, k),
    onClick ? el('button', { type: 'button', class: 'v', onclick: onClick, title: v }, v) : el('span', { class: 'v', title: v }, v));
}
const kicker = (text, ...extra) => el('div', { class: 'kicker' }, text, ...extra);
// Short display names: just the file name, or folder/name when two entries share a name.
function shortNames(paths) {
  const count = new Map();
  for (const p of paths) { const n = p.split('/').pop(); count.set(n, (count.get(n) || 0) + 1); }
  return new Map(paths.map((p) => { const parts = p.split('/'); const n = parts.pop(); return [p, count.get(n) > 1 && parts.length ? parts.pop() + '/' + n : n]; }));
}
const dirLabel = (p) => (p ? p + '/' : '(repo root)');
const divider = () => el('div', { class: 'divider' });

function colorKey() {
  const d = state.data, m = state.colorMode;
  if (m === 'lang') {
    return el('div', { class: 'section' }, kicker('Languages by size'),
      d.langs.map((s) => el('div', { class: 'bar-row' },
        el('div', { class: 'bar-head' }, el('span', {}, el('i', { class: 'swatch', style: `background:${s.color}` }), s.name), el('span', {}, s.pct < 1 ? '<1%' : Math.round(s.pct) + '%')),
        el('div', { class: 'bar' }, el('i', { style: `width:${Math.max(s.pct, 1)}%;background:${s.color}` })))));
  }
  if (m === 'kind') {
    const counts = KINDS.map(() => 0);
    d.files.forEach((f) => counts[f.kind]++);
    return el('div', { class: 'section' }, kicker('File kinds'),
      KINDS.map((k, i) => el('div', { class: 'key-row' }, el('span', {}, el('i', { class: 'swatch', style: `background:${k.color}` }), k.name), el('span', { class: 'mono muted' }, counts[i].toLocaleString()))));
  }
  const grad = (stops) => el('div', { class: 'gradient', style: `background:linear-gradient(90deg,${stops.join(',')})` });
  const sw = (c, label, right) => el('div', { class: 'key-row' }, el('span', {}, el('i', { class: 'swatch', style: `background:${c}` }), label), right != null ? el('span', { class: 'mono muted' }, right) : null);
  if (m === 'pr' && state.pr) {
    const c = state.pr.counts;
    return el('div', { class: 'section' }, kicker('Pull request'), sw(PR_COLORS.added, 'Added', c.added || 0), sw(PR_COLORS.modified, 'Changed', c.modified || 0), sw(PR_COLORS.renamed, 'Renamed', c.renamed || 0),
      sw(GHOST.removed, 'Removed (flat ghost)', c.removed || 0), sw(neutral(), 'Not touched'));
  }
  if (m === 'changes' && state.changes && state.changes.count) {
    const c = state.changes;
    return el('div', { class: 'section' }, kicker('Since ' + fmtDate(c.since)), sw(CHANGE_COLORS.added, 'New', c.added.size), sw(CHANGE_COLORS.grown, 'Grew', c.grown.size), sw(CHANGE_COLORS.shrunk, 'Shrank', c.shrunk.size),
      sw(GHOST.deleted, 'Deleted (flat ghost)', c.deleted.length), sw(neutral(), 'Unchanged'));
  }
  if (m === 'owners' && state.owners) {
    const o = state.owners;
    return el('div', { class: 'section' }, kicker('Main contributor'),
      o.people.slice(0, 9).map((p) => sw(p.color, p.who, Math.round(p.share * 100) + '%')),
      o.people.length > 9 ? sw(OTHER_OWNER, `${o.people.length - 9} others`) : null, sw(neutral(), 'Not changed recently'),
      el('p', { class: 'hint' }, `Each file takes the colour of whoever changed the most lines in it during the last ${plural(state.history.commits, 'commit')}. Outlined folders depend on one person.`));
  }
  if (m === 'search' && state.codeSearch) {
    return el('div', { class: 'section' }, kicker('Code search'), grad(SEARCH_RAMP), el('div', { class: 'key-row' }, el('span', {}, '1 match'), el('span', {}, plural(state.codeSearch.maxCount || 1, 'match'))), sw(neutral(), 'No match'));
  }
  if (m === 'package' && state.pkgs) {
    return el('div', { class: 'section' }, kicker('Packages'),
      state.pkgs.list.slice(0, 12).map((p) => sw(PKG_COLORS[p.index % PKG_COLORS.length], p.name, p.files.toLocaleString())),
      sw(neutral(), 'Outside any package'));
  }
  if (m === 'alerts' && state.alerts) {
    const c = { high: 0, medium: 0, low: 0 };
    for (const l of state.alerts.ofFile.values()) c[l]++;
    return el('div', { class: 'section' }, kicker('Risky files'), ['high', 'medium', 'low'].map((l) => sw(LEVELS[l].color, LEVELS[l].name, c[l])), sw(neutral(), 'Nothing found'));
  }
  if (m === 'vulns') {
    return el('div', { class: 'section' }, kicker('Vulnerable imports'),
      sw('#F0533A', 'Imports a vulnerable package', state.vulnFiles.size), sw('#E3B341', 'Manifest that lists one', state.vulnManifests.size), sw(neutral(), 'No known issue'),
      el('p', { class: 'hint' }, 'Matches import names to vulnerable packages, so a few files may be missed or wrongly matched.'));
  }
  const h = state.history;
  if (!h) return null;
  if (m === 'risk') {
    return el('div', { class: 'section' }, kicker('Risk'), grad(RISK),
      el('div', { class: 'key-row' }, el('span', {}, 'Lower'), el('span', {}, 'Higher')),
      sw(neutral(), 'Not code, or not changed recently'),
      el('p', { class: 'hint' }, 'Risk = how big a code file is × how often it changed in the last ' + plural(h.commits, 'commit') + '. Big files that change a lot are where bugs tend to live.'));
  }
  if (m === 'activity') {
    return el('div', { class: 'section' }, kicker('Activity'), grad(HEAT),
      el('div', { class: 'key-row' }, el('span', {}, '1 edit'), el('span', {}, plural(h.maxEdits, 'edit'))),
      el('div', { class: 'key-row' }, el('span', {}, el('i', { class: 'swatch', style: `background:${neutral()}` }), 'Not edited recently')),
      el('p', { class: 'hint' }, `Counts edits in the last ${plural(h.commits, 'commit')} (${fmtDate(h.oldest)} – ${fmtDate(h.newest)}).`));
  }
  return el('div', { class: 'section' }, kicker('Last change'), grad(AGE),
    el('div', { class: 'key-row' }, el('span', {}, fmtDate(h.newest)), el('span', {}, fmtDate(h.oldest))),
    el('div', { class: 'key-row' }, el('span', {}, el('i', { class: 'swatch', style: `background:${neutral()}` }), `Older than ${fmtDate(h.oldest)}`)),
    el('p', { class: 'hint' }, `From the last ${plural(h.commits, 'commit')}.`));
}

function historySection() {
  const h = state.history;
  const left = rate.remaining != null ? ` ${plural(rate.remaining, 'GitHub request')} left this hour.` : '';
  if (h) {
    const hot = [...h.per.entries()].filter(([p]) => state.data.byPath.has(p)).sort((a, b) => b[1].edits - a[1].edits).slice(0, 5);
    return el('div', { class: 'section' }, kicker('Hotspots'),
      el('p', { class: 'hint' }, `Most edited files in the last ${plural(h.commits, 'commit')}:`),
      hot.length ? el('ol', { class: 'hot-list' }, hot.map(([p, e], k, arr) => el('li', {},
        el('button', { type: 'button', class: 'link', title: p, onclick: () => selectFile(state.data.byPath.get(p), true) }, shortNames(arr.map((x) => x[0])).get(p)),
        el('span', { class: 'mono muted' }, plural(e.edits, 'edit'))))) : el('p', { class: 'hint' }, 'None of them are in the current file list.'),
      state.colorMode !== 'activity' ? el('button', { type: 'button', class: 'btn wide', onclick: () => { setColorMode('activity'); applyColors(); renderPanel(); } }, icon('flame'), 'Color by activity') : null);
  }
  return el('div', { class: 'section' }, kicker('History'),
    el('p', { class: 'hint' }, `Read the last ${historyDepth()} commits to find hotspots and color buildings by activity or age. Uses up to ${historyDepth() + 2} GitHub requests the first time.${left}`),
    el('button', { type: 'button', class: 'btn wide', disabled: state.historyBusy, onclick: async () => { if (await ensureHistory()) { setColorMode('activity'); applyColors(); renderPanel(); } } },
      icon('flame'), state.historyBusy ? 'Reading…' : 'Find hotspots'),
    !hasToken() ? el('button', { type: 'button', class: 'link small-link', onclick: openToken }, 'Add a token to read 120 commits') : null);
}

function badgeSection() {
  const base = location.origin + location.pathname.replace(/index\.html$/, '');
  const full = state.data.full;
  const live = backend.url && !state.data.info.private;
  const img = live ? `${backend.url}/badge/${full}.svg` : `${base}badge.svg`;
  const href = live ? `${backend.url}/r/${full}` : `${base}?repo=${full}`;
  const md = `[![View as a city](${img})](${href})`;
  return el('div', { class: 'section' }, kicker('README badge'),
    live ? el('p', { class: 'hint' }, 'A live badge: it shows the file count and any risky files, and updates on its own.') : null,
    el('img', { src: live ? img : 'badge.svg', alt: 'Repo City badge', height: '20', class: 'badge-img' }),
    el('code', { class: 'snippet' }, md),
    el('button', { type: 'button', class: 'btn wide', onclick: () => copy(md, 'Badge markdown copied') }, icon('copy'), 'Copy markdown'));
}

function cacheNote() {
  const d = state.data;
  return el('p', { class: 'hint cache-note' }, d.cached ? `Loaded from this browser's cache (${ago(d.cachedAt)}). ` : 'Loaded fresh from GitHub. ',
    el('button', { type: 'button', class: 'link', onclick: () => load(state.parsed, true) }, 'Refresh'));
}

function renderStats() {
  const d = state.data;
  $('stats').replaceChildren(el('span', {}, plural(d.root.count, 'file')), el('span', {}, plural(d.root.folderCount, 'folder')), el('span', {}, formatBytes(d.root.size)));
}

function renderPanel() {
  if (!state.data) return;
  $('panel').classList.toggle('list-mode', state.tab === 'files' && !state.tl);
  $('panel-tabs').hidden = !!state.tl;
  if (state.tl) return renderTimelapsePanel();
  if (state.tab === 'files') return renderList();
  const s = state.selected;
  if (s && s.kind === 'file') renderFile(state.data.files[s.index]);
  else if (s && s.kind === 'dir') renderDir(s.dir);
  else renderSummary();
}
function setTab(t) {
  if (state.tab !== t) $('panel').scrollTop = 0;
  state.tab = t;
  savePrefs();
  for (const id of ['details', 'files']) {
    const b = $('tab-' + id);
    b.setAttribute('aria-selected', String(id === t));
    b.tabIndex = id === t ? 0 : -1;
  }
  renderPanel();
}
$('tab-details').addEventListener('click', () => setTab('details'));
$('tab-files').addEventListener('click', () => setTab('files'));
$('panel-tabs').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  const t = state.tab === 'details' ? 'files' : 'details';
  setTab(t); $('tab-' + t).focus();
});

function renderSummary() {
  const d = state.data, info = d.info;
  const meta = info.local ? (d.source === 'vscode' ? 'Open in VS Code' : 'Local folder') : [`★ ${info.stargazers_count.toLocaleString()}`, info.language, info.license && info.license.spdx_id !== 'NOASSERTION' ? info.license.spdx_id : null].filter(Boolean).join(' · ');
  fillPanel(
    el('div', { class: 'section' },
      kicker('Repository'),
      el('h2', { class: 'title' }, info.full_name),
      info.description ? el('p', { class: 'desc' }, info.description) : null,
      el('div', { class: 'path' }, meta),
      el('div', { class: 'grid2' },
        stat('Files', d.root.count.toLocaleString()), stat('Folders', d.root.folderCount.toLocaleString()),
        stat('Total size', formatBytes(d.root.size)),
        d.root.largest ? stat('Largest file', d.root.largest.name, () => selectFile(d.indexOf.get(d.root.largest), true)) : null),
      el('p', { class: 'hint' }, 'Click a building to inspect a file, or a plate to inspect a folder.')),
    state.pr ? [divider(), prSection()] : null,
    state.codeSearch ? [divider(), codeSearchSection()] : null,
    state.changes && state.changes.since ? [divider(), changesSection()] : null,
    state.weather ? [divider(), weatherSection()] : null,
    state.owners ? [divider(), ownersSection()] : null,
    d.tree.truncated ? el('div', { class: 'alert alert-medium' }, el('div', { class: 'alert-head' }, el('span', { class: 'level' }, 'Partial'), 'Very large repo'),
      el('p', { class: 'hint' }, `GitHub returned only part of the file list, so this city shows ${d.root.count.toLocaleString()} files. Pick a branch or a smaller repo for the full picture.`)) : null,
    state.pins.size || state.sharedPins.length ? [divider(), pinsSection()] : null,
    divider(), startSection(),
    state.pkgs && state.pkgs.list.length ? [divider(), packagesSection()] : null,
    divider(), alertsSection(),
    divider(), colorKey(),
    isGH() ? [divider(), historySection()] : null,
    state.risk && state.risk.top.length ? [divider(), riskSection()] : null,
    divider(), healthSection(),
    divider(), scanSection(),
    state.graph ? [divider(), codeHealthSection()] : null,
    divider(), reportSection(),
    backend.email && isGH() && !d.info.private ? [divider(), watchSection()] : null,
    isGH() ? [divider(), badgeSection(), divider(), cacheNote()] : null);
}

function stopRow(s, k) {
  return el('li', {}, el('button', { type: 'button', class: 'stop', onclick: () => startTour(k) },
    el('span', { class: 'stop-n' }, String(k + 1)),
    el('span', { class: 'stop-text' }, el('strong', {}, s.title), el('span', { class: 'mono muted' }, s.path + (s.kind === 'dir' ? '/' : '')))));
}
function startSection() {
  const st = state.stops;
  if (!st.length) return el('div', { class: 'section' }, kicker('Start here'), el('p', { class: 'hint' }, 'No obvious entry points found.'));
  return el('div', { class: 'section' }, kicker('Start here'),
    el('p', { class: 'hint' }, 'New to this codebase? Read these in order.'),
    el('ol', { class: 'stops' }, st.map(stopRow)),
    el('button', { type: 'button', class: 'btn btn-primary wide', onclick: () => startTour(0) }, icon('compass'), 'Take the guided tour'));
}
function packagesSection() {
  const P = state.pkgs.list;
  return el('div', { class: 'section' }, kicker('Packages', el('span', { class: 'mono muted' }, String(P.length))),
    el('p', { class: 'hint' }, 'This is a monorepo. Each package is outlined on the map as its own neighbourhood.'),
    el('ul', { class: 'pkg-list' }, P.slice(0, 15).map((p) => el('li', {}, el('button', { type: 'button', class: 'pkg', onclick: () => selectDir(state.data.dirByPath.get(p.path), true) },
      el('i', { class: 'swatch', style: `background:${PKG_COLORS[p.index % PKG_COLORS.length]}` }),
      el('span', { class: 'pkg-name' }, p.name), el('span', { class: 'mono muted' }, `${p.files} files · ${formatBytes(p.size)}`))))),
    P.length > 15 ? el('p', { class: 'hint' }, `…and ${P.length - 15} more. See the full list in the report.`) : null,
    state.colorMode !== 'package' ? el('button', { type: 'button', class: 'btn wide', onclick: () => { setColorMode('package'); applyColors(); renderPanel(); } }, icon('palette'), 'Color by package') : null);
}
function alertsSection() {
  const A = state.alerts;
  if (!A.groups.length) return el('div', { class: 'section' }, kicker('Risky files'), el('p', { class: 'hint ok' }, icon('check'), 'No secret-looking or junk files found by name.'));
  return el('div', { class: 'section' }, kicker('Risky files', el('span', { class: 'mono muted' }, String(A.count))),
    A.groups.map((g) => el('div', { class: 'alert alert-' + g.level },
      el('div', { class: 'alert-head' }, el('span', { class: 'level' }, LEVELS[g.level].name), g.title),
      el('ul', {}, g.files.slice(0, 4).map((f) => el('li', {}, el('button', { type: 'button', class: 'link mono', onclick: () => selectFile(state.data.byPath.get(f.path), true) }, f.path)))),
      g.files.length > 4 ? el('span', { class: 'hint' }, `…and ${g.files.length - 4} more`) : null)),
    el('p', { class: 'hint' }, 'Checked by file name only. Open each file to confirm it holds real secrets. Remember that anything ever committed stays in the git history.'),
    state.colorMode !== 'alerts' ? el('button', { type: 'button', class: 'btn wide', onclick: () => { setColorMode('alerts'); applyColors(); renderPanel(); } }, icon('alert'), 'Show them on the map') : null);
}
function riskSection() {
  const d = state.data;
  return el('div', { class: 'section' }, kicker('Refactoring candidates'),
    el('p', { class: 'hint' }, 'Big code files that change often. They are the most likely places for bugs.'),
    el('ol', { class: 'hot-list' }, state.risk.top.slice(0, 5).map(([p, r], k, arr) => el('li', {},
      el('button', { type: 'button', class: 'link', title: p, onclick: () => selectFile(d.byPath.get(p), true) }, shortNames(arr.map((x) => x[0])).get(p)),
      el('span', { class: 'mono muted' }, `risk ${Math.round(r * 100)}`)))),
    state.colorMode !== 'risk' ? el('button', { type: 'button', class: 'btn wide', onclick: () => { setColorMode('risk'); applyColors(); renderPanel(); } }, icon('alert'), 'Color by risk') : null);
}
const SEV_COLOR = { CRITICAL: '#F0533A', HIGH: '#F0533A', MODERATE: '#E3B341', MEDIUM: '#E3B341', LOW: '#8E949C' };
function healthSection() {
  const H = state.health;
  if (!H) {
    return el('div', { class: 'section' }, kicker('Dependency health'),
      el('p', { class: 'hint' }, 'Read package.json, requirements.txt, go.mod, Cargo.toml and similar files, then check every package against the OSV vulnerability database.' + (state.data.info.private ? ' Uses one GitHub request per manifest.' : ' Free: uses no GitHub API requests.')),
      el('button', { type: 'button', class: 'btn wide', disabled: state.healthBusy, onclick: () => ensureHealth() }, icon('shield'), state.healthBusy ? 'Checking…' : 'Check dependencies'));
  }
  if (H.error) return el('div', { class: 'section' }, kicker('Dependency health'), el('p', { class: 'hint' }, H.error, ' ', el('a', { class: 'link', href: 'https://osv.dev', target: '_blank', rel: 'noopener' }, 'Open osv.dev')));
  if (!H.packages.length) return el('div', { class: 'section' }, kicker('Dependency health'), el('p', { class: 'hint' }, H.manifests.length ? 'No pinned package versions found in the manifests.' : 'No package manifests found.'));
  return el('div', { class: 'section' }, kicker('Dependency health'),
    el('p', { class: H.vulnerable.length ? 'hint' : 'hint ok' }, H.vulnerable.length ? null : icon('check'),
      `Checked ${plural(H.packages.length, 'package')} from ${plural(H.manifests.length, 'manifest')}. ` + (H.vulnerable.length ? `${plural(H.vulnerable.length, 'package')} with known vulnerabilities:` : 'No known vulnerabilities.')),
    H.vulnerable.length ? el('ul', { class: 'vuln-list' }, H.vulnerable.slice(0, 10).map((v) => el('li', {},
      el('div', { class: 'vuln-head' }, el('strong', {}, v.name), el('span', { class: 'mono muted' }, v.version + (v.exact ? '' : ' (range)')),
        v.worst ? el('span', { class: 'sev', style: `background:${SEV_COLOR[v.worst] || '#8E949C'}` }, v.worst.toLowerCase()) : null),
      el('div', { class: 'hint' }, (v.details[0] && v.details[0].summary) || '', ' ',
        el('a', { class: 'link', href: `https://osv.dev/vulnerability/${encodeURIComponent(v.ids[0])}`, target: '_blank', rel: 'noopener' }, v.ids.length > 1 ? `${v.ids[0]} +${v.ids.length - 1}` : v.ids[0]))))) : null,
    H.vulnerable.length > 10 ? el('p', { class: 'hint' }, `…and ${H.vulnerable.length - 10} more in the report.`) : null,
    H.vulnerable.some((v) => !v.exact) ? el('p', { class: 'hint' }, '"Range" means the lowest version the manifest allows; the installed version may already be fixed.') : null,
    H.vulnerable.length && state.colorMode !== 'vulns' ? el('button', { type: 'button', class: 'btn wide', disabled: state.scanBusy, onclick: async () => { if (await ensureScan()) { setColorMode('vulns'); applyColors(); renderPanel(); } } }, icon('shield'), 'Light up files that use them') : null);
}
function codeHealthSection() {
  const d = state.data, U = state.unused || [], C = state.cycles;
  const fileBtn = (p, label) => el('button', { type: 'button', class: 'link', title: p, onclick: () => selectFile(d.byPath.get(p), true) }, label || p.split('/').pop());
  return el('div', { class: 'section' }, kicker('Code health'),
    el('div', { class: 'sub-head' }, el('strong', {}, 'Possibly unused files'), el('span', { class: 'mono muted' }, String(U.length))),
    U.length ? [el('p', { class: 'hint' }, 'Nothing in the repo imports these. Check before deleting: frameworks and build tools sometimes load files by name.'),
      el('ul', { class: 'dep-list' }, U.slice(0, 8).map((p) => el('li', {}, fileBtn(p, p)))),
      U.length > 8 ? el('p', { class: 'hint' }, `…and ${U.length - 8} more`) : null,
      state.colorMode !== 'unused' ? el('button', { type: 'button', class: 'btn wide', onclick: async () => { if (await switchMode('unused')) renderPanel(); } }, icon('palette'), 'Show unused files on the map') : null]
      : el('p', { class: 'hint ok' }, icon('check'), 'Every scanned file is imported somewhere.'),
    el('div', { class: 'sub-head' }, el('strong', {}, 'Import cycles'), el('span', { class: 'mono muted' }, String(C ? C.groups.length : 0))),
    C && C.groups.length ? [el('p', { class: 'hint' }, 'Files that import each other in a loop. Cycles make code harder to change and can break at startup.'),
      el('ul', { class: 'cycle-list' }, C.groups.slice(0, 5).map((g) => el('li', {},
        g.chain.map((p, k) => [k ? el('span', { class: 'muted' }, ' → ') : null, fileBtn(p)]),
        g.files.length > g.chain.length - 1 ? el('span', { class: 'muted' }, ` (${g.files.length} files involved)`) : null))),
      C.groups.length > 5 ? el('p', { class: 'hint' }, `…and ${C.groups.length - 5} more`) : null,
      state.colorMode !== 'cycles' ? el('button', { type: 'button', class: 'btn wide', onclick: async () => { if (await switchMode('cycles')) renderPanel(); } }, icon('alert'), 'Show cycles on the map') : null]
      : el('p', { class: 'hint ok' }, icon('check'), 'No circular imports found.'));
}

function scanSection() {
  const G = state.graph, d = state.data;
  if (!G) {
    const lim = scanLimit(d.info);
    const n = scanTargets(d).length;
    return el('div', { class: 'section' }, kicker('Import map'),
      el('p', { class: 'hint' }, lim === 0 ? 'Add a token to scan a private repo.' : `Scan ${plural(n, 'source file')} to see folder dependencies, the most-imported files and who uses each file.` + (d.info.private ? ' Uses one GitHub request per file.' : ' Free: uses no GitHub API requests.')),
      lim === 0 ? null : el('button', { type: 'button', class: 'btn wide', disabled: state.scanBusy || !n, onclick: () => ensureScan() }, icon('share2'), state.scanBusy ? 'Scanning…' : 'Scan imports'));
  }
  const most = [...G.usedBy].sort((a, b) => b[1].length - a[1].length).slice(0, 5);
  return el('div', { class: 'section' }, kicker('Most imported files'),
    el('p', { class: 'hint' }, `From ${plural(G.files, 'scanned file')}${G.scanned < G.total ? ` (of ${G.total.toLocaleString()})` : ''}. Click a folder to see what it depends on.`),
    most.length ? el('ol', { class: 'hot-list' }, most.map(([p, l], k, arr) => el('li', {},
      el('button', { type: 'button', class: 'link', title: p, onclick: () => selectFile(d.byPath.get(p), true) }, shortNames(arr.map((x) => x[0])).get(p)),
      el('span', { class: 'mono muted' }, `used by ${l.length}`)))) : null,
    !most.length && G.usedByDir.size ? [el('p', { class: 'hint' }, 'This project imports whole folders (packages). Most imported:'),
      el('ol', { class: 'hot-list' }, [...G.usedByDir].sort((a, b) => b[1].length - a[1].length).slice(0, 5).map(([p, l]) => el('li', {},
        el('button', { type: 'button', class: 'link', onclick: () => { const t = d.dirByPath.get(p); if (t && p) selectDir(t, true); } }, dirLabel(p)),
        el('span', { class: 'mono muted' }, `used by ${l.length}`))))] : null,
    !most.length && !G.usedByDir.size ? el('p', { class: 'hint' }, 'No imports between files were found.') : null);
}
function reportSection() {
  return el('div', { class: 'section' }, kicker('Report'),
    el('p', { class: 'hint' }, 'A summary for your team: stats, start-here guide, risky files, hotspots and dependency health. It includes whatever you have loaded above.'),
    el('div', { class: 'btn-row' },
      el('button', { type: 'button', class: 'btn', onclick: () => exportReport('md') }, icon('download'), 'Markdown'),
      el('button', { type: 'button', class: 'btn', onclick: () => exportReport('pdf') }, icon('file'), 'PDF')));
}

function closeBtn() {
  return el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Back to repository overview', onclick: clearSelection }, icon('close'));
}

function depsSection(f) {
  const dp = state.deps && state.deps.path === f.path ? state.deps : null;
  const body = [];
  if (!dp) body.push(el('p', { class: 'hint' }, canReadImports(f) ? 'Reading imports…' : 'Imports are shown for code, style and doc files under 512 KB.'));
  else if (dp.error) body.push(el('p', { class: 'hint' }, dp.error));
  else {
    if (!dp.targets.length && !dp.external.length) body.push(el('p', { class: 'hint' }, 'No imports found.'));
    if (dp.targets.length) {
      body.push(el('p', { class: 'hint' }, `${plural(dp.targets.length, 'file')} in this repo, shown as arcs:`));
      body.push(el('ul', { class: 'dep-list' }, dp.targets.map((t) => el('li', {}, el('button', { type: 'button', class: 'link', title: t.path, onclick: () => {
        if (t.kind === 'file') selectFile(state.data.byPath.get(t.path), true);
        else selectDir(state.data.dirByPath.get(t.path), true);
      } }, icon(t.kind === 'file' ? 'file' : 'folder'), t.kind === 'file' ? t.path : dirLabel(t.path))))));
    }
    if (dp.external.length) {
      body.push(el('p', { class: 'hint' }, 'From outside the repo:'));
      body.push(el('div', { class: 'chips' }, dp.external.map((x) => el('span', { class: 'mini-chip' }, x))));
    }
  }
  return el('div', { class: 'section', id: 'deps-section' }, kicker('Imports'), body);
}

function renderFile(f) {
  const d = state.data;
  const n = f.dir.files.length;
  const rank = n === 1 ? 'Only file here' : f.rank === 1 ? 'Largest in folder' : `#${f.rank} of ${n} here`;
  const depth = f.depth === 0 ? 'Repo root' : plural(f.depth, 'folder') + ' deep';
  const cat = CATEGORIES[f.cat];
  const h = state.history && state.history.per.get(f.path);
  const alert = state.alerts && state.alerts.ofFile.get(f.path);
  const group = alert && state.alerts.groups.find((g) => g.files.includes(f));
  const vul = state.vulnFiles.get(f.path);
  const pkg = state.pkgs && state.pkgs.ofFile.get(f.path);
  const risk = state.risk && state.risk.map.get(f.path);
  const users = state.graph && state.graph.usedBy.get(f.path);
  fillPanel(
    el('div', { class: 'section' },
      kicker('Selected file', closeBtn()),
      el('div', {}, el('h2', { class: 'title' }, f.name), el('div', { class: 'path' }, f.path)),
      group ? el('div', { class: 'alert alert-' + alert }, el('div', { class: 'alert-head' }, el('span', { class: 'level' }, LEVELS[alert].name), group.title)) : null,
      fileBadges(f),
      vul ? el('div', { class: 'alert alert-high' }, el('div', { class: 'alert-head' }, el('span', { class: 'level' }, 'Vulnerable'), 'Imports ' + [...new Set(vul)].join(', '))) : null,
      el('div', { class: 'grid2' },
        stat('Size', formatBytes(f.size)),
        el('div', { class: 'stat' }, el('span', { class: 'k' }, 'Language'),
          el('span', { class: 'v', style: 'display:flex;align-items:center;gap:6px' }, el('i', { class: 'swatch', style: `background:${cat.color}` }), cat.name)),
        stat('Depth', depth), stat('Rank', rank),
        pkg ? stat('Package', pkg.name, () => selectDir(d.dirByPath.get(pkg.path), true)) : null,
        state.history ? stat('Recent edits', h ? plural(h.edits, 'edit') : 'None') : null,
        state.history ? stat('Last change', h ? fmtDate(h.last) : 'Before ' + fmtDate(state.history.oldest)) : null,
        risk != null ? stat('Risk', String(Math.round(risk * 100))) : null,
        state.owners && state.owners.fileOwner.get(f.path) ? stat('Main contributor', `${state.owners.fileOwner.get(f.path).who} · ${Math.round(state.owners.fileOwner.get(f.path).share * 100)}%`) : null),
      state.unusedSet && state.unusedSet.has(f.path) ? el('div', { class: 'alert alert-low' }, el('div', { class: 'alert-head' }, el('span', { class: 'level' }, 'Unused?'), 'Nothing in the repo imports this file')) : null,
      state.cycles && state.cycles.files.has(f.path) ? el('div', { class: 'alert alert-medium' }, el('div', { class: 'alert-head' }, el('span', { class: 'level' }, 'Cycle'), 'Part of a circular import')) : null,
      el('div', { class: 'btn-row' },
        isGH() ? el('a', { class: 'btn', href: `https://github.com/${d.owner}/${d.repo}/blob/${encPath(d.ref)}/${encPath(f.path)}`, target: '_blank', rel: 'noopener' }, icon('ext'), 'Open on GitHub')
          : d.source === 'vscode' ? el('button', { type: 'button', class: 'btn', onclick: () => vscodeOpen(f.path) }, icon('ext'), 'Open in editor')
            : el('button', { type: 'button', class: 'btn', onclick: () => copy(f.path, 'Path copied') }, icon('copy'), 'Copy path'),
        el('button', { type: 'button', class: 'btn' + (state.pins.has(f.path) ? ' btn-on' : ''), 'aria-pressed': String(state.pins.has(f.path)), onclick: () => togglePin(f.path) }, icon('pin'), state.pins.has(f.path) ? 'Pinned' : 'Pin')),
      state.pins.has(f.path) ? noteEditor(f.path) : null,
      f.dir.path ? el('button', { type: 'button', class: 'btn wide', onclick: () => selectDir(f.dir, true) }, icon('folder'), 'Show its folder') : null),
    divider(), depsSection(f),
    users ? [divider(), el('div', { class: 'section' }, kicker('Used by', el('span', { class: 'mono muted' }, String(users.length))),
      el('ul', { class: 'dep-list' }, users.slice(0, 30).map((p) => el('li', {}, el('button', { type: 'button', class: 'link', title: p, onclick: () => selectFile(d.byPath.get(p), true) }, icon('file'), p)))),
      users.length > 30 ? el('p', { class: 'hint' }, `…and ${users.length - 30} more`) : null)] : null,
    divider(), colorKey());
}

function renderDir(dir) {
  const d = state.data;
  const pkg = state.pkgs && state.pkgs.list.find((p) => p.path === dir.path);
  const langs = languageStats(dir);
  const files = [];
  (function walk(x) { files.push(...x.files); for (const c of x.dirs.values()) walk(c); })(dir);
  const kinds = KINDS.map(() => 0);
  files.forEach((f) => kinds[f.kind]++);
  const biggest = [...files].sort((a, b) => b.size - a.size).slice(0, 5);
  const fd = state.graph && folderDeps(state.graph, dir.path);
  const depList = (rows, empty) => rows.length ? el('ul', { class: 'dep-list' }, rows.map(([p, n]) => el('li', {},
    el('button', { type: 'button', class: 'link', title: dirLabel(p), onclick: () => { const t = d.dirByPath.get(p); if (t) selectDir(t, true); } }, icon('folder'), dirLabel(p), el('span', { class: 'muted' }, ` · ${n}`))))) : el('p', { class: 'hint' }, empty);
  fillPanel(
    el('div', { class: 'section' },
      kicker(pkg ? 'Package' : 'Selected folder', closeBtn()),
      el('div', {}, el('h2', { class: 'title' }, pkg ? pkg.name : dir.name + '/'), el('div', { class: 'path' }, dir.path + '/')),
      el('div', { class: 'grid2' },
        stat('Files', dir.count.toLocaleString()), stat('Subfolders', dir.dirs.size.toLocaleString()),
        stat('Size', formatBytes(dir.size)),
        dir.largest ? stat('Largest file', dir.largest.name, () => selectFile(d.indexOf.get(dir.largest), true)) : null),
      el('div', { class: 'kind-row' }, KINDS.map((k, i) => kinds[i] ? el('span', { class: 'mini-chip' }, el('i', { class: 'swatch', style: `background:${k.color}` }), `${kinds[i]} ${k.name.toLowerCase()}`) : null)),
      isGH() ? el('a', { class: 'btn wide', href: `https://github.com/${d.owner}/${d.repo}/tree/${encPath(d.ref)}/${encPath(dir.path)}`, target: '_blank', rel: 'noopener' }, icon('ext'), 'Open on GitHub') : null,
      dir.parent && dir.parent.path ? el('button', { type: 'button', class: 'btn wide', onclick: () => selectDir(dir.parent, true) }, icon('folder'), 'Up to ' + dir.parent.name + '/') : null),
    divider(),
    el('div', { class: 'section' }, kicker('Languages here'),
      langs.map((s) => el('div', { class: 'bar-row' },
        el('div', { class: 'bar-head' }, el('span', {}, el('i', { class: 'swatch', style: `background:${s.color}` }), s.name), el('span', {}, s.pct < 1 ? '<1%' : Math.round(s.pct) + '%')),
        el('div', { class: 'bar' }, el('i', { style: `width:${Math.max(s.pct, 1)}%;background:${s.color}` }))))),
    divider(),
    el('div', { class: 'section' }, kicker('Biggest files'),
      el('ol', { class: 'hot-list' }, biggest.map((f) => el('li', {},
        el('button', { type: 'button', class: 'link', title: f.path, onclick: () => selectFile(d.indexOf.get(f), true) }, f.name),
        el('span', { class: 'mono muted' }, formatBytes(f.size)))))),
    divider(),
    fd ? [
      el('div', { class: 'section' }, kicker('Depends on'), depList(fd.dependsOn, 'Imports nothing from other folders.')),
      divider(),
      el('div', { class: 'section' }, kicker('Used by'), depList(fd.usedBy, 'No other folder imports from here.')),
      fd.external.length ? [divider(), el('div', { class: 'section' }, kicker('Outside packages'), el('div', { class: 'chips' }, fd.external.map(([x, n]) => el('span', { class: 'mini-chip' }, `${x} · ${n}`))))] : null,
    ] : el('div', { class: 'section' }, kicker('Dependencies'),
      el('p', { class: 'hint' }, 'Scan the repo\'s imports to see which folders this one depends on, and which depend on it.'),
      scanLimit(d.info) ? el('button', { type: 'button', class: 'btn wide', disabled: state.scanBusy, onclick: () => ensureScan() }, icon('share2'), state.scanBusy ? 'Scanning…' : 'Scan imports') : el('p', { class: 'hint' }, 'Add a token to scan a private repo.')));
}

// ================================================================ selection + imports
function selectFile(i, fly) {
  const d = state.data, v = state.view;
  if (!d || i == null || state.tl) return;
  const f = d.files[i];
  if (isHidden(f)) { state.hidden.delete(KINDS[f.kind].id); filterPop.querySelector(`[data-kind="${KINDS[f.kind].id}"]`).checked = true; applyFilters(); }
  const b = d.layout.buildings[i];
  state.selected = { kind: 'file', index: i };
  v.keep = i;
  v.showOutline(b.x, b.y, b.z, b.w, b.h, b.w);
  if (fly) v.focusBox(b.x, b.y, b.z, b.w, b.h, b.w);
  if (!state.deps || state.deps.path !== f.path) { state.deps = null; v.clearArcs(); readImports(f); }
  else drawArcs();
  renderPanel();
  const n = f.dir.files.length;
  announce(`${f.name}, ${CATEGORIES[f.cat].name}, ${formatBytes(f.size)}, in ${f.dir.path ? f.dir.path + '/' : 'the repo root'}${n > 1 ? `, ${f.rank} of ${n} by size` : ''}.${state.pins.has(f.path) ? ' Pinned.' : ''}`);
  syncUrl();
}
function selectDir(dir, fly) {
  const d = state.data, v = state.view;
  if (!d || !dir || state.tl) return;
  if (!dir.path) { clearSelection(); return; }
  const p = d.layout.plates[d.plateOf.get(dir)];
  state.selected = { kind: 'dir', dir };
  state.deps = null; v.clearArcs();
  v.showOutline(p.x, p.y, p.z, p.w, PLATE_H, p.d);
  if (fly) v.focusBox(p.x, p.y, p.z, p.w, PLATE_H, p.d);
  renderPanel();
  announce(`Folder ${dir.path}/, ${plural(dir.count, 'file')}, ${formatBytes(dir.size)}.`);
  syncUrl();
}
function clearSelection() {
  const had = !!state.selected;
  state.selected = null; state.deps = null;
  if (state.view) { state.view.hideOutline(); state.view.clearArcs(); state.view.keep = -1; if (state.colorMode === 'cycles') drawCycleArcs(); }
  renderPanel();
  if (had) announce('Selection cleared. Showing the repository overview.');
  syncUrl();
}

const READABLE = new Set(['TypeScript', 'JavaScript', 'Python', 'Go', 'Rust', 'Java / Kotlin', 'C / C++', 'Other code', 'HTML', 'Styles', 'Docs']);
const canReadImports = (f) => READABLE.has(CATEGORIES[f.cat].name) && f.size > 0 && f.size < 512 * 1024;

async function readImports(f) {
  if (!canReadImports(f)) return;
  const id = ++state.depsId;
  const d = state.data;
  try {
    const text = await readOf(d)(f.path);
    if (id !== state.depsId || state.data !== d) return;
    const r = findImports(f.path, text, d.fileSet, d.dirSet, { goModule: d.goModule });
    state.deps = { path: f.path, ...r };
  } catch (err) {
    if (id !== state.depsId) return;
    state.deps = { path: f.path, targets: [], external: [], error: err instanceof UserError ? err.message : 'Could not read this file.' };
  }
  drawArcs();
  if (state.selected && state.selected.kind === 'file' && d.files[state.selected.index].path === f.path) {
    const sec = $('deps-section');
    if (sec) sec.replaceWith(depsSection(f));
  }
}

function drawArcs() {
  const d = state.data, dp = state.deps;
  if (!d || !dp || !dp.targets.length) { if (state.colorMode === 'cycles') drawCycleArcs(); else state.view.clearArcs(); return; }
  const src = d.layout.buildings[d.byPath.get(dp.path)];
  const top = (b) => [b.x + b.w / 2, b.y + b.h, b.z + b.w / 2];
  const arcs = [];
  for (const t of dp.targets) {
    if (t.kind === 'file') {
      const i = d.byPath.get(t.path);
      if (i == null || isHidden(d.files[i])) continue;
      arcs.push({ from: top(src), to: top(d.layout.buildings[i]) });
    } else {
      const p = d.layout.plates[d.plateOf.get(d.dirByPath.get(t.path))];
      if (p) arcs.push({ from: top(src), to: [p.x + p.w / 2, p.y + PLATE_H, p.z + p.d / 2] });
    }
  }
  state.view.setArcs(arcs);
}


// ================================================================ background enrichment
async function enrich(d) {
  if (d.byPath.has('go.mod')) {
    try { const m = /^module\s+(\S+)/m.exec(await readOf(d)('go.mod')); if (m) d.goModule = m[1]; } catch { /* optional */ }
  }
  const rootPkg = d.byPath.has('package.json') ? 'package.json' : null;
  if (rootPkg && d.files[d.byPath.get(rootPkg)].size < 512 * 1024) {
    try {
      const j = JSON.parse(await readOf(d)(rootPkg));
      if (state.data !== d) return;
      state.pkgJson = j;
      state.stops = startHere(d, state.history, j);
    } catch { /* not critical */ }
  }
  if (state.pkgs.list.length) {
    await namePackages(d, state.pkgs);
    if (state.data !== d) return;
  }
  if (!state.tour) renderPanel();
}

function applyRings() {
  const d = state.data;
  if (!d || !state.pkgs || state.tl) return;
  // Ownership mode outlines the folders that only one person knows.
  const paths = state.colorMode === 'owners' && state.owners ? state.owners.risky.map((r) => r.path) : state.pkgs.list.map((p) => p.path);
  state.view.setRings(paths.map((p) => d.layout.plates[d.plateOf.get(d.dirByPath.get(p))]).filter(Boolean)
    .map((pl) => ({ x: pl.x, y: pl.y + PLATE_H, z: pl.z, w: pl.w, d: pl.d })));
}

async function ensureScan() {
  if (state.graph) return true;
  const d = state.data;
  if (!d || state.scanBusy) return false;
  if (!scanLimit(d.info)) { toast('Add a GitHub token to scan a private repo.'); return false; }
  state.scanBusy = true;
  renderPanel();
  progress('Scanning imports…', () => scanJob && scanJob.cancel());
  try {
    const g = await scanInBackground(d, (done, total) => progress(`Reading file ${done.toLocaleString()} of ${total.toLocaleString()}`));
    if (state.data !== d) return false;
    state.graph = g;
    if (state.health) state.vulnFiles = filesUsingVulnerable(g, state.health.vulnerable);
    state.unused = unusedFiles(d, g, state.stops, state.pkgs);
    state.unusedSet = new Set(state.unused);
    state.cycles = findCycles(g);
    announce(`Import scan finished: ${plural(state.unused.length, 'possibly unused file')}, ${plural(state.cycles.groups.length, 'import cycle')}.`);
    return true;
  } catch (err) {
    if (err.name === 'AbortError') { toast('Scan stopped'); return false; }
    toast(err instanceof UserError ? `${err.title}. ${err.message}` : 'Could not scan the imports.', 6000);
    if (!(err instanceof UserError)) console.error(err);
    return false;
  } finally {
    state.scanBusy = false;
    progress(null);
    if (state.data === d) { renderPanel(); if (state.colorMode === 'vulns') applyColors(); }
  }
}

// Runs the import scan in a Web Worker so the page never freezes; the Cancel button stops it.
let scanJob = null;
async function scanInBackground(d, onProgress) {
  const key = scanKey(d);
  const hit = await idb.get(key);
  if (hit) return buildGraph(d, hit.files, hit.scanned, hit.total);
  if (d.source === 'vscode') return scanImports(d, onProgress);
  const targets = scanTargets(d);
  const total = d.files.filter((f) => SCANNABLE.has(CATEGORIES[f.cat].name)).length;
  let w;
  try { w = new Worker(new URL('./scan-worker.js', import.meta.url), { type: 'module' }); }
  catch { return scanImports(d, onProgress); }
  return new Promise((resolve, reject) => {
    const finish = () => { w.terminate(); scanJob = null; };
    scanJob = { cancel: () => { finish(); const e = new Error('Scan stopped'); e.name = 'AbortError'; reject(e); } };
    w.onmessage = (e) => {
      if (e.data.type === 'progress') onProgress(e.data.done, e.data.total);
      else if (e.data.type === 'done') {
        finish();
        idb.set(key, { files: e.data.files, scanned: targets.length, total });
        resolve(buildGraph(d, e.data.files, targets.length, total));
      }
    };
    w.onerror = () => { finish(); scanImports(d, onProgress).then(resolve, reject); };
    w.postMessage({ paths: targets.map((f) => f.path), fileSet: [...d.fileSet], dirSet: [...d.dirSet], goModule: d.goModule || null,
      repo: d.full, sha: d.sha, isPrivate: !!d.info.private, token: getToken(), apiBase: api.base,
      files: d.source === 'local' && state.localSrc ? state.localSrc.files : null });
  });
}

function drawCycleArcs() {
  const d = state.data, C = state.cycles;
  if (!d || !C || state.deps) return;
  const top = (b) => [b.x + b.w / 2, b.y + b.h, b.z + b.w / 2];
  state.view.setArcs(C.edges.slice(0, 400).map(([a, b]) => ({ from: top(d.layout.buildings[d.byPath.get(a)]), to: top(d.layout.buildings[d.byPath.get(b)]), color: '#F0533A' })));
}

async function ensureHealth() {
  if (state.health) return !state.health.error;
  const d = state.data;
  if (!d || state.healthBusy) return false;
  state.healthBusy = true;
  renderPanel();
  progress('Checking dependencies…');
  try {
    const h = await checkDependencies(d, (msg) => progress(msg));
    if (state.data !== d) return false;
    state.health = h;
    state.vulnManifests = new Set(h.vulnerable.flatMap((v) => v.manifests));
    if (state.graph) state.vulnFiles = filesUsingVulnerable(state.graph, h.vulnerable);
    if (h.error) toast(h.error, 5000);
    return !h.error;
  } catch (err) {
    toast('Could not check dependencies.', 5000);
    console.error(err);
    return false;
  } finally {
    state.healthBusy = false;
    progress(null);
    if (state.data === d) renderPanel();
  }
}

// ================================================================ list view
const COLS = [
  { key: 'name', label: 'File', get: (f) => f.path.toLowerCase(), show: () => true },
  { key: 'size', label: 'Size', get: (f) => f.size, show: () => true, fmt: (f) => formatBytes(f.size) },
  { key: 'edits', label: 'Edits', get: (f) => (state.history.per.get(f.path) || { edits: 0 }).edits, show: () => !!state.history, fmt: (f) => String((state.history.per.get(f.path) || { edits: 0 }).edits || '–') },
  { key: 'used', label: 'Used by', get: (f) => (state.graph.usedBy.get(f.path) || []).length, show: () => !!state.graph, fmt: (f) => String((state.graph.usedBy.get(f.path) || []).length || '–') },
  { key: 'risk', label: 'Risk', get: (f) => state.risk.map.get(f.path) ?? -1, show: () => !!(state.risk && state.risk.map.size), fmt: (f) => { const r = state.risk.map.get(f.path); return r == null ? '–' : String(Math.round(r * 100)); } },
];
const LIST_MAX = 300;
function renderList() {
  const d = state.data;
  const cols = COLS.filter((c) => c.show());
  if (!cols.find((c) => c.key === state.sort.key)) state.sort = { key: 'size', dir: -1 };
  const col = cols.find((c) => c.key === state.sort.key);
  const q = state.listFilter.trim().toLowerCase();
  const rows = d.files.filter((f) => !isHidden(f) && (!q || f.path.toLowerCase().includes(q)));
  rows.sort((a, b) => { const x = col.get(a), y = col.get(b); return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir || a.path.localeCompare(b.path); });
  const selPath = state.selected && state.selected.kind === 'file' ? d.files[state.selected.index].path : null;
  const filter = el('input', { type: 'search', class: 'text-input list-filter', placeholder: 'Filter by path', value: state.listFilter, 'aria-label': 'Filter files by path' });
  filter.addEventListener('input', () => {
    state.listFilter = filter.value;
    const pos = filter.selectionStart;
    renderList();
    const nf = pbody().querySelector('.list-filter');
    nf.focus(); nf.setSelectionRange(pos, pos);
  });
  const th = (c) => el('th', { scope: 'col', 'aria-sort': c.key === state.sort.key ? (state.sort.dir > 0 ? 'ascending' : 'descending') : 'none', class: c.key === 'name' ? '' : 'num' },
    el('button', { type: 'button', class: 'th-btn', onclick: () => { state.sort = { key: c.key, dir: c.key === state.sort.key ? -state.sort.dir : (c.key === 'name' ? 1 : -1) }; renderList(); } },
      c.label, c.key === state.sort.key ? (state.sort.dir > 0 ? ' ↑' : ' ↓') : ''));
  const body = rows.slice(0, LIST_MAX).map((f) => {
    const i = d.byPath.get(f.path);
    return el('tr', { class: f.path === selPath ? 'sel' : null },
      el('td', {}, el('button', { type: 'button', class: 'row-btn', title: f.path, onclick: () => selectFile(i, true) },
        el('i', { class: 'swatch', style: `background:${fileColor(f)}` }),
        el('span', { class: 'row-text' }, el('span', { class: 'row-name' }, f.name), el('span', { class: 'row-path' }, f.dir.path ? f.dir.path + '/' : '/')))),
      cols.slice(1).map((c) => el('td', { class: 'num mono' }, c.fmt(f))));
  });
  fillPanel(el('div', { class: 'section list-section' },
    el('div', { class: 'list-top' }, filter),
    el('p', { class: 'hint' }, rows.length > LIST_MAX ? `Showing ${LIST_MAX} of ${rows.length.toLocaleString()} files. Filter or sort to find others.` : plural(rows.length, 'file') + (state.hidden.size ? ' (some kinds are hidden by the filter)' : '')),
    el('div', { class: 'table-wrap' }, el('table', { class: 'file-table' },
      el('caption', { class: 'sr-only' }, 'Files in the repository. Column headers sort the table.'),
      el('thead', {}, el('tr', {}, cols.map(th))), el('tbody', {}, body))),
    !state.history || !state.graph ? el('p', { class: 'hint' }, 'More columns appear after you find hotspots (edits, risk) or scan imports (used by) in the Details tab.') : null));
}

// ================================================================ guided tour
function startTour(i = 0) {
  if (!state.data || !tourStops().length) return;
  if (state.tl) stopTimelapse();
  stopFly();
  state.tour = { i: 0 };
  if (state.tab !== 'details') setTab('details');
  $('tour-bar').hidden = false;
  $('stage').classList.add('touring');
  tourGo(i);
}
const tourStops = () => (state.pr ? state.pr.stops : state.stops);
function tourGo(i) {
  const st = tourStops();
  if (!state.tour) return;
  if (i >= st.length) { endTour(); toast('Tour finished. Happy exploring!'); return; }
  i = Math.max(0, i);
  state.tour.i = i;
  const s = st[i], d = state.data;
  if (s.kind === 'file') selectFile(d.byPath.get(s.path), true);
  else selectDir(d.dirByPath.get(s.path), true);
  $('tour-step').textContent = `Step ${i + 1} of ${st.length}`;
  $('tour-title').textContent = s.title;
  $('tour-path').textContent = s.path + (s.kind === 'dir' ? '/' : '');
  $('tour-why').textContent = s.why;
  $('tour-prev').disabled = i === 0;
  $('tour-next-label').textContent = i === st.length - 1 ? 'Finish' : 'Next';
}
function endTour() {
  if (!state.tour) return;
  state.tour = null;
  $('tour-bar').hidden = true;
  $('stage').classList.remove('touring');
}
$('tour-prev').addEventListener('click', () => state.tour && tourGo(state.tour.i - 1));
$('tour-next').addEventListener('click', () => state.tour && tourGo(state.tour.i + 1));
$('tour-close').addEventListener('click', endTour);
$('start-btn').addEventListener('click', () => (state.tour ? endTour() : startTour(0)));

// ================================================================ report
async function exportReport(kind) {
  const d = state.data;
  if (!d) return;
  if (!state.health && !d.info.private) await ensureHealth();
  if (state.data !== d) return;
  const md = buildReport({
    data: d, history: state.history, risk: state.risk || { top: [] }, alerts: state.alerts, deps: state.health, graph: state.graph,
    pkgs: state.pkgs, stops: state.stops, langs: d.langs, siteUrl: location.origin + location.pathname.replace(/index\.html$/, ''),
    unused: state.unused, cycles: state.cycles,
  });
  const name = `${d.owner}-${d.repo}-report`;
  if (kind === 'md') {
    const a = el('a', { href: URL.createObjectURL(new Blob([md], { type: 'text/markdown' })), download: name + '.md' });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast('Report downloaded');
    return;
  }
  const frame = el('iframe', { title: 'Report', style: 'position:fixed;width:0;height:0;border:0;right:0;bottom:0' });
  frame.srcdoc = reportHtml(md, `${d.full} — code report`);
  frame.onload = () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch { toast('Could not open the print dialog. Use the Markdown report instead.'); }
    setTimeout(() => frame.remove(), 60000);
  };
  document.body.append(frame);
  toast('Choose "Save as PDF" in the print dialog', 5000);
}

// ================================================================ time-lapse
async function startTimelapse() {
  const d = state.data;
  if (!d || state.tl) return;
  if (rate.remaining != null && rate.remaining < snapshotCount() * 2) {
    toast(`Time-lapse needs up to ${snapshotCount() * 2} GitHub requests and only ${rate.remaining} are left this hour. Add a token or try later.`, 6000);
    return;
  }
  stopFly();
  endTour();
  $('tl-btn').disabled = true;
  progress('Loading history snapshots…');
  let points;
  try {
    points = await loadSnapshots(d.owner, d.repo, d.sha, d.info.created_at, d.tree, (done, total) => progress(`Loading snapshot ${done} of ${total}`));
  } catch (err) {
    toast(err instanceof UserError ? `${err.title}. ${err.message}` : 'Could not load the time-lapse.', 6000);
    if (!(err instanceof UserError)) console.error(err);
    return;
  } finally {
    progress(null);
    $('tl-btn').disabled = false;
  }
  if (state.data !== d) return;
  // One layout that holds every file that ever existed in the snapshots, so nothing jumps around.
  const maxSize = new Map();
  for (const p of points) for (const [path, size] of p.tree.files) maxSize.set(path, Math.max(size, maxSize.get(path) || 0));
  const root = buildTree([...maxSize].map(([path, size]) => ({ type: 'blob', path, size })));
  const layout = layoutCity(root);
  const plateIdx = new Map(layout.plates.map((p, i) => [p.dir, i]));
  const frames = points.map((p) => {
    const sizes = new Map(p.tree.files);
    const heights = new Float32Array(layout.buildings.length);
    const plates = new Uint8Array(layout.plates.length);
    plates[0] = 1;
    let count = 0;
    layout.buildings.forEach((b, i) => {
      if (!sizes.has(b.file.path)) return;
      heights[i] = layout.heightFor(sizes.get(b.file.path));
      count++;
      for (let dir = b.file.dir; dir; dir = dir.parent) plates[plateIdx.get(dir)] = 1;
    });
    return { date: Date.parse(p.date), heights, plates, count };
  });
  state.selected = null; state.deps = null;
  closeResults();
  const v = state.view;
  v.hideOutline(); v.clearArcs(); v.setHover(-1);
  v.setCity(layout);
  v.setColors(layout.buildings.map((b) => CATEGORIES[b.file.cat].color));
  state.tl = { layout, frames, t: 0, playing: true, shown: -1, plateFrame: -1 };
  $('stage').classList.add('tl-active');
  $('tl-bar').hidden = false;
  $('tl-btn').setAttribute('aria-pressed', 'true');
  $('tip').hidden = true;
  setPlayIcon();
  renderTimelapseFrame();
  v.onFrame = (now, dt) => {
    const tl = state.tl;
    if (!tl || !tl.playing) return;
    tl.t = Math.min(tl.frames.length - 1, tl.t + dt * 0.8);
    if (tl.t >= tl.frames.length - 1) { tl.playing = false; setPlayIcon(); }
    renderTimelapseFrame();
  };
  renderPanel();
}

function renderTimelapseFrame() {
  const tl = state.tl, v = state.view;
  const last = tl.frames.length - 1;
  const i = Math.min(last, Math.floor(tl.t)), k = tl.t - i;
  const a = tl.frames[i], b = tl.frames[Math.min(last, i + 1)];
  const heights = new Float32Array(a.heights.length);
  for (let j = 0; j < heights.length; j++) heights[j] = a.heights[j] + (b.heights[j] - a.heights[j]) * k;
  v.heights = heights;
  v.visible = null;
  v.updateBuildings(true);
  const near = Math.round(tl.t);
  if (near !== tl.plateFrame) {
    tl.plateFrame = near;
    v.plateVisible = tl.frames[near].plates;
    v.updatePlates();
  }
  const date = a.date + (b.date - a.date) * k;
  $('tl-date').textContent = fmtMonth(date);
  $('tl-count').textContent = plural(tl.frames[near].count, 'file');
  $('tl-range').value = String(Math.round((tl.t / Math.max(1, last)) * 1000));
  if (near !== tl.shown) { tl.shown = near; const c = $('tl-panel-count'); if (c) c.textContent = tl.frames[near].count.toLocaleString(); }
}

function renderTimelapsePanel() {
  const tl = state.tl;
  fillPanel(el('div', { class: 'section' },
    kicker('Time-lapse'),
    el('h2', { class: 'title' }, state.data.full),
    el('p', { class: 'desc' }, `${plural(tl.frames.length, 'snapshot')} from ${fmtMonth(tl.frames[0].date)} to today. Buildings grow as files get bigger and appear when they are added.`),
    el('div', { class: 'grid2' }, stat('Files then', '—'), stat('Files today', tl.frames[tl.frames.length - 1].count.toLocaleString())),
    el('button', { type: 'button', class: 'btn wide', onclick: stopTimelapse }, icon('close'), 'Exit time-lapse')));
  const firstStat = pbody().querySelector('.stat .v');
  if (firstStat) { firstStat.id = 'tl-panel-count'; firstStat.textContent = tl.frames[Math.round(tl.t)].count.toLocaleString(); }
}

function setPlayIcon() {
  const playing = state.tl && state.tl.playing;
  $('tl-play').replaceChildren(icon(playing ? 'pause' : 'play'));
  $('tl-play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
}
function stopTimelapse() {
  if (!state.tl) return;
  const v = state.view;
  v.onFrame = null;
  state.tl = null;
  $('stage').classList.remove('tl-active');
  $('tl-bar').hidden = true;
  $('tl-btn').setAttribute('aria-pressed', 'false');
  v.setCity(state.data.layout);
  applyColors();
  applyFilters();
  applyRings();
  drawMarkers();
  renderPanel();
}
$('tl-btn').addEventListener('click', () => (state.tl ? stopTimelapse() : startTimelapse()));
$('tl-close').addEventListener('click', stopTimelapse);
$('tl-play').addEventListener('click', () => {
  const tl = state.tl;
  if (!tl) return;
  if (!tl.playing && tl.t >= tl.frames.length - 1) tl.t = 0;
  tl.playing = !tl.playing;
  setPlayIcon();
});
$('tl-range').addEventListener('input', (e) => {
  const tl = state.tl;
  if (!tl) return;
  tl.playing = false;
  setPlayIcon();
  tl.t = (Number(e.target.value) / 1000) * (tl.frames.length - 1);
  renderTimelapseFrame();
});

// ================================================================ night + fly
function setNight(on) {
  state.night = on;
  store.set('rc-night', on ? '1' : '0');
  $('night-btn').setAttribute('aria-pressed', String(on));
  if (state.view) state.view.setNight(on);
  applyColors();
  if (state.data && !state.tl && (state.colorMode === 'activity' || state.colorMode === 'age')) renderPanel();
}
$('night-btn').addEventListener('click', () => setNight(!state.night));
$('night-btn').setAttribute('aria-pressed', String(state.night));

function startFly() {
  if (!state.data || state.flying) return;
  endTour();
  state.flying = true;
  state.view.startFly();
  $('fly-hud').hidden = false;
  $('fly-btn').setAttribute('aria-pressed', 'true');
  $('tip').hidden = true;
  state.view.renderer.domElement.focus();
}
function stopFly() {
  if (!state.flying) return;
  state.flying = false;
  state.view.stopFly();
  $('fly-hud').hidden = true;
  $('fly-btn').setAttribute('aria-pressed', 'false');
}
$('fly-btn').addEventListener('click', () => (state.flying ? stopFly() : startFly()));
$('fly-exit').addEventListener('click', stopFly);
for (const [id, key] of [['fly-fwd', 'fwd'], ['fly-back', 'back']]) {
  const b = $(id);
  b.addEventListener('pointerdown', (e) => { e.preventDefault(); state.view && state.view.keys.add(key); });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) b.addEventListener(ev, () => state.view && state.view.keys.delete(key));
}
const FLY_KEYS = new Set(['w', 'a', 's', 'd', 'q', 'e', 'c', ' ', 'shift', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright']);
document.addEventListener('keydown', (e) => {
  if (!state.flying) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName)) return;
  const k = e.key.toLowerCase();
  if (k === 'escape') { stopFly(); return; }
  if (FLY_KEYS.has(k)) { e.preventDefault(); state.view.keys.add(k); }
});
document.addEventListener('keyup', (e) => { if (state.view) state.view.keys.delete(e.key.toLowerCase()); });
window.addEventListener('blur', () => { if (state.view) state.view.keys.clear(); });

function stopModes() {
  stopFly();
  endTour();
  if (state.tl) {
    state.view.onFrame = null;
    state.tl = null;
    $('stage').classList.remove('tl-active');
    $('tl-bar').hidden = true;
    $('tl-btn').setAttribute('aria-pressed', 'false');
  }
  progress(null);
}

// ================================================================ stage interaction
function bindStage() {
  const v = state.view, cv = v.renderer.domElement, tip = $('tip'), stage = $('stage');
  let down = null, pending = null, raf = 0, lastPt = null;

  const hover = () => {
    raf = 0;
    if (!pending || !state.data || state.tl || state.flying) return;
    const { x, y } = pending;
    const hit = v.pick(x, y);
    if (!hit) { v.setHover(-1); tip.hidden = true; cv.style.cursor = ''; return; }
    const r = stage.getBoundingClientRect();
    if (hit.kind === 'file') {
      const f = state.data.files[hit.index];
      v.setHover(hit.index);
      $('tip-title').textContent = f.path;
      const h = state.history && state.history.per.get(f.path);
      const pk = state.pkgs && state.pkgs.ofFile.get(f.path);
      $('tip-sub').textContent = `${CATEGORIES[f.cat].name} · ${formatBytes(f.size)}` + (state.history ? ` · ${h ? plural(h.edits, 'recent edit') : 'no recent edits'}` : '') + (pk ? ` · ${pk.name}` : '');
    } else {
      v.setHover(-1);
      const dir = state.data.layout.plates[hit.index].dir;
      $('tip-title').textContent = dir.path ? dir.path + '/' : state.data.full;
      $('tip-sub').textContent = `${plural(dir.count, 'file')} · ${formatBytes(dir.size)}`;
    }
    cv.style.cursor = 'pointer';
    tip.hidden = false;
    const tw = tip.offsetWidth, th = tip.offsetHeight;
    let left = x - r.left + 14, top = y - r.top + 14;
    if (left + tw > r.width - 8) left = x - r.left - tw - 14;
    if (top + th > r.height - 8) top = y - r.top - th - 14;
    tip.style.left = Math.max(8, left) + 'px';
    tip.style.top = Math.max(8, top) + 'px';
  };

  cv.addEventListener('pointermove', (e) => {
    if (state.flying) {
      if (e.buttons && lastPt) v.look(e.clientX - lastPt.x, e.clientY - lastPt.y);
      lastPt = { x: e.clientX, y: e.clientY };
      return;
    }
    if (e.pointerType !== 'mouse' || e.buttons) { tip.hidden = true; return; }
    pending = { x: e.clientX, y: e.clientY };
    if (!raf) raf = requestAnimationFrame(hover);
  });
  cv.addEventListener('pointerleave', () => { tip.hidden = true; v.setHover(-1); pending = null; });
  cv.addEventListener('pointerdown', (e) => {
    down = { x: e.clientX, y: e.clientY };
    lastPt = { x: e.clientX, y: e.clientY };
    v.anim = null;
    if (state.flying) cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointerup', (e) => {
    if (!down || !state.data || state.tl) { down = null; return; }
    const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
    down = null;
    if (moved > 6) return;
    const hit = v.pick(e.clientX, e.clientY);
    if (!hit) clearSelection();
    else if (hit.kind === 'file') selectFile(hit.index, false);
    else selectDir(state.data.layout.plates[hit.index].dir, false);
  });

  $('zoom-in').addEventListener('click', () => v.zoom(0.7));
  $('zoom-out').addEventListener('click', () => v.zoom(1.4));
  $('zoom-reset').addEventListener('click', () => { if (state.flying) stopFly(); else if (state.data) v.fit(false); });
}

// ================================================================ search
const search = $('search'), results = $('results');
let matches = [], active = -1;

function runSearch() {
  const q = search.value.trim().toLowerCase();
  if (!q || !state.data || state.tl) { closeResults(); return; }
  const scored = [];
  for (let i = 0; i < state.data.files.length; i++) {
    const f = state.data.files[i];
    if (isHidden(f)) continue;
    const name = f.name.toLowerCase();
    let s = -1;
    if (name === q) s = 0;
    else if (name.startsWith(q)) s = 1;
    else if (name.includes(q)) s = 2;
    else if (f.path.toLowerCase().includes(q)) s = 3;
    if (s >= 0) scored.push([s, f.path.length, i]);
  }
  scored.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  matches = scored.slice(0, 8).map((x) => x[2]);
  active = matches.length ? 0 : -1;
  drawResults(scored.length);
}
function drawResults(total) {
  results.replaceChildren();
  const q = search.value.trim();
  if (!matches.length) {
    results.append(el('li', { class: 'empty', role: 'option', 'aria-disabled': 'true' }, 'No file names match'));
  } else {
    matches.forEach((i, k) => {
      const f = state.data.files[i];
      results.append(el('li', {
        role: 'option', id: 'opt-' + k, 'aria-selected': String(k === active),
        onmousedown: (e) => { e.preventDefault(); choose(k); },
      }, el('span', { class: 'r-name' }, el('i', { class: 'swatch', style: `background:${fileColor(f)}` }), f.name), el('span', { class: 'r-path' }, f.path)));
    });
    if (total > matches.length) results.append(el('li', { class: 'empty', role: 'option', 'aria-disabled': 'true' }, `${(total - matches.length).toLocaleString()} more — keep typing`));
  }
  if (q) results.append(el('li', { class: 'code-row', role: 'option', id: 'opt-code', onmousedown: (e) => { e.preventDefault(); runCodeSearch(q); } },
    el('span', { class: 'r-name' }, icon('search'), `Search inside files for “${q}”`), el('span', { class: 'r-path' }, 'Shift+Enter · wrap in /slashes/ for a regular expression')));
  results.hidden = false;
  search.setAttribute('aria-expanded', 'true');
  search.setAttribute('aria-activedescendant', active >= 0 ? 'opt-' + active : '');
}
function closeResults() {
  results.hidden = true; matches = []; active = -1;
  search.setAttribute('aria-expanded', 'false');
}
function choose(k) {
  const i = matches[k];
  if (i == null) return;
  if (state.flying) stopFly();
  selectFile(i, true);
  closeResults();
  search.blur();
}
search.addEventListener('input', runSearch);
search.addEventListener('focus', () => { if (search.value) runSearch(); });
search.addEventListener('blur', () => setTimeout(closeResults, 100));
search.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    if (!matches.length) return;
    e.preventDefault();
    active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
    drawResults(matches.length);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (e.shiftKey || !matches.length) runCodeSearch(search.value.trim()); else choose(Math.max(active, 0));
  }
  else if (e.key === 'Escape') { search.value = ''; closeResults(); search.blur(); }
});
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
$('search-kbd').textContent = isMac ? '⌘K' : 'Ctrl K';
document.addEventListener('keydown', (e) => {
  if ($('app').hidden || state.flying) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName);
  if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); search.focus(); search.select(); }
  else if (e.key === '/' && !typing) { e.preventDefault(); search.focus(); }
  else if (e.key === 'Escape' && !typing && $('token-modal').hidden) { if (state.tour) endTour(); else if (state.tl) stopTimelapse(); else clearSelection(); }
  else if (state.tour && !typing && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { e.preventDefault(); tourGo(state.tour.i + (e.key === 'ArrowRight' ? 1 : -1)); }
});

// ================================================================ share + export + copy
async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done); }
  catch { toast(text, 8000); }
}
$('share-btn').addEventListener('click', async () => {
  const d = state.data;
  syncUrl(true);
  let url = location.href;
  // With the backend, public repos get a short link with a picture of this exact view.
  if (d && backend.url && backend.links && !d.info.private) {
    const btn = $('share-btn');
    btn.disabled = true;
    try {
      const sel = state.selected && state.selected.kind === 'file' ? d.files[state.selected.index].path : null;
      const body = { repo: d.full, ref: state.parsed && state.parsed.ref, file: sel, cam: state.view.getPose(), mode: state.colorMode,
        pins: [...state.pins].map(([path, p]) => ({ path, note: p.note })), image: previewPng() };
      const r = await fetch(backend.url + '/api/links', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (r.ok) url = (await r.json()).url;
    } catch { /* fall back to the long link */ }
    btn.disabled = false;
  }
  const title = d ? `${d.full} as a city` : 'Repo City';
  if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  copy(url, 'Link copied');
});
// A 1200×630 picture of the current view, for link previews.
function previewPng() {
  const src = state.view.snapshot('', 'transparent');
  const make = (W, H) => {
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const g = c.getContext('2d');
    const s = Math.max(W / src.width, H / src.height);
    g.drawImage(src, (W - src.width * s) / 2, (H - src.height * s) / 2, src.width * s, src.height * s);
    return c.toDataURL('image/png');
  };
  let png = make(1200, 630);
  if (png.length > 1150000) png = make(900, 473);
  return png.length > 1150000 ? null : png;
}
$('export-btn').addEventListener('click', () => {
  if (!state.data) return;
  const dark = state.night || currentTheme() === 'dark';
  const c = state.view.snapshot(`${state.data.full} · Repo City`, dark ? 'rgba(237,238,240,.75)' : 'rgba(17,18,20,.7)');
  c.toBlob((blob) => {
    if (!blob) { toast('Could not create the image.'); return; }
    const a = el('a', { href: URL.createObjectURL(blob), download: `${state.data.owner}-${state.data.repo}-city.png` });
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, 'image/png');
});

// ================================================================ landing form
$('repo-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const parsed = parseRepo($('repo-input').value);
  const err = $('form-error');
  if (!parsed) { err.textContent = 'Enter a repository like owner/name or paste its GitHub link.'; err.hidden = false; $('repo-input').focus(); return; }
  err.hidden = true;
  navigate(parsed);
});
document.querySelectorAll('.chip[data-repo]').forEach((b) => b.addEventListener('click', () => navigate(parseRepo(b.dataset.repo))));

// ================================================================ token dialog
const modal = $('token-modal');
let lastFocus = null;
function openToken() {
  lastFocus = document.activeElement;
  const has = hasToken();
  $('token-input').value = '';
  $('token-status').textContent = has ? 'A token is saved in this browser.' : 'No token saved.';
  $('token-remove').hidden = !has;
  modal.hidden = false;
  $('token-input').focus();
}
function closeToken() { modal.hidden = true; if (lastFocus) lastFocus.focus(); }
document.querySelectorAll('[data-open-token]').forEach((b) => b.addEventListener('click', openToken));
$('token-close').addEventListener('click', closeToken);
modal.addEventListener('mousedown', (e) => { if (e.target === modal) closeToken(); });
modal.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeToken(); });
$('token-save').addEventListener('click', () => {
  const v = $('token-input').value.trim();
  if (!v) { $('token-status').textContent = 'Paste a token first.'; return; }
  store.set('rc-token', v);
  store.del('rc-user');
  closeToken();
  toast('Token saved on this device');
  renderAccount();
  if (!$('app').hidden && !$('error').hidden) route();
  else if (state.data && !state.selected) renderPanel();
});
$('token-remove').addEventListener('click', () => { store.del('rc-token'); store.del('rc-user'); closeToken(); toast('Token removed'); renderAccount(); if (state.data && !state.selected) renderPanel(); });
$('signin-btn').addEventListener('click', () => startSignIn($('signin-private').checked));

// ================================================================ deep links
let syncTimer = null;
// Keep the address bar in step with what's on screen, so any URL can be shared or bookmarked.
function syncUrl(now) {
  clearTimeout(syncTimer);
  const run = () => {
    const d = state.data;
    if (!d || $('app').hidden || !isGH()) return;
    const q = new URLSearchParams();
    q.set('repo', d.full);
    if (state.parsed && state.parsed.ref) q.set('ref', state.parsed.ref);
    if (state.pr) q.set('pr', String(state.pr.number));
    const sel = state.selected && state.selected.kind === 'file' ? d.files[state.selected.index].path : null;
    if (sel) q.set('file', sel);
    if (state.colorMode !== 'lang') q.set('mode', state.colorMode);
    if (state.camMoved && !state.flying && !state.tl) q.set('cam', state.view.getPose().join(','));
    const next = '?' + q.toString().replace(/%2F/g, '/').replace(/%2C/g, ',');
    if (next !== location.search) history.replaceState(null, '', next);
  };
  if (now) run(); else syncTimer = setTimeout(run, 350);
}
// Apply ?file=, ?cam=, ?mode= and ?view= (a saved view from a short link).
async function applyLinkedView(p, d) {
  let v = null;
  if (p.get('view') && backend.url) {
    try { const r = await fetch(`${backend.url}/api/links/${encodeURIComponent(p.get('view'))}`); if (r.ok) v = await r.json(); } catch { /* ignore */ }
  }
  if (state.data !== d) return;
  const mode = (v && v.mode) || p.get('mode');
  const file = (v && v.file) || p.get('file');
  const camStr = p.get('cam');
  const cam = (v && v.cam) || (camStr ? camStr.split(',').map(Number) : null);
  if (v && v.pins && v.pins.length) { state.sharedPins = v.pins.filter((x) => d.byPath.has(x.path)); drawMarkers(); }
  if (mode && mode !== state.colorMode) await switchMode(mode);
  if (state.data !== d) return;
  if (file && d.byPath.has(file)) selectFile(d.byPath.get(file), !cam);
  if (cam && cam.length === 6 && cam.every(Number.isFinite)) { state.view.setPose(cam, true); state.camMoved = true; }
  if (v) { renderPanel(); toast(state.sharedPins.length ? `Opened a shared view with ${plural(state.sharedPins.length, 'pin')}` : 'Opened a shared view'); }
  syncUrl();
}

// ================================================================ pins + notes
const pinKey = (full) => 'rc-pins:' + full.toLowerCase();
const canSyncPins = () => !!(backend.url && getToken() && isGH());
function loadPins(d) {
  try { state.pins = new Map((JSON.parse(store.get(pinKey(d.full)) || '[]')).map((p) => [p.path, { note: p.note || '', t: p.t || 0 }])); }
  catch { state.pins = new Map(); }
  drawMarkers();
  if (canSyncPins()) {
    fetch(`${backend.url}/api/pins/${d.full}`, { headers: { Authorization: 'Bearer ' + getToken() } }).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (!j || state.data !== d) return;
      let changed = false;
      for (const p of j.pins || []) {
        const mine = state.pins.get(p.path);
        if (!mine || (p.t || 0) > (mine.t || 0)) { state.pins.set(p.path, { note: p.note || '', t: p.t || 0 }); changed = true; }
      }
      if (changed) { savePins(false); drawMarkers(); if (state.tab === 'details') renderPanel(); }
      if (state.pins.size > (j.pins || []).length) pushPins();
    }).catch(() => {});
  }
}
let pinTimer = null;
function pushPins() {
  const d = state.data;
  if (!d || !canSyncPins()) return;
  clearTimeout(pinTimer);
  pinTimer = setTimeout(() => {
    fetch(`${backend.url}/api/pins/${d.full}`, { method: 'PUT', headers: { Authorization: 'Bearer ' + getToken(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ pins: [...state.pins].map(([path, p]) => ({ path, note: p.note, t: p.t })) }) }).catch(() => {});
  }, 800);
}
function savePins(push = true) {
  const d = state.data;
  if (!d) return;
  store.set(pinKey(d.full), JSON.stringify([...state.pins].map(([path, p]) => ({ path, note: p.note, t: p.t }))));
  if (push) pushPins();
}
function togglePin(path) {
  if (state.pins.has(path)) state.pins.delete(path);
  else state.pins.set(path, { note: '', t: Date.now() });
  savePins();
  drawMarkers();
  renderPanel();
  announce(state.pins.has(path) ? 'Pinned. You can add a note.' : 'Unpinned.');
  if (state.pins.has(path)) setTimeout(() => { const t = pbody().querySelector('.note-input'); if (t) t.focus(); }, 30);
}
function noteEditor(path) {
  const t = el('textarea', { class: 'text-input note-input', rows: '3', placeholder: 'Add a note (only you see it, unless you share a link)', 'aria-label': 'Note for this file', maxlength: '2000' });
  t.value = state.pins.get(path).note || '';
  let timer;
  const save = () => { clearTimeout(timer); pendingNote = null; const p = state.pins.get(path); if (!p || p.note === t.value) return; p.note = t.value; p.t = Date.now(); savePins(); };
  t.addEventListener('input', () => {
    clearTimeout(timer);
    pendingNote = save;
    timer = setTimeout(save, 400);
  });
  t.addEventListener('blur', () => { if (pendingNote === save) save(); });
  return t;
}
// A note typed just before closing or reloading the page is still saved.
let pendingNote = null;
window.addEventListener('pagehide', () => { if (pendingNote) pendingNote(); });
const PIN_COLOR = '#F5C542', SHARED_PIN_COLOR = '#C084FC';
function drawMarkers() {
  const d = state.data;
  if (!d || !state.view || state.tl) return;
  const at = (path, color) => { const i = d.byPath.get(path); if (i == null) return null; const b = d.layout.buildings[i]; return { x: b.x + b.w / 2, y: b.y + b.h, z: b.z + b.w / 2, color }; };
  state.view.setMarkers([...[...state.pins.keys()].map((p) => at(p, PIN_COLOR)), ...state.sharedPins.filter((p) => !state.pins.has(p.path)).map((p) => at(p.path, SHARED_PIN_COLOR))].filter(Boolean));
}
function pinsSection() {
  const d = state.data;
  const row = (p, note, shared) => el('li', {}, el('button', { type: 'button', class: 'pin-row', onclick: () => selectFile(d.byPath.get(p), true) },
    el('i', { class: 'swatch', style: `background:${shared ? SHARED_PIN_COLOR : PIN_COLOR}` }),
    el('span', { class: 'pin-text' }, el('span', { class: 'mono' }, p), note ? el('span', { class: 'pin-note' }, note) : null)));
  const mine = [...state.pins].filter(([p]) => d.byPath.has(p));
  const shared = state.sharedPins.filter((p) => !state.pins.has(p.path));
  return el('div', { class: 'section' },
    kicker('Pins', el('span', { class: 'mono muted' }, String(mine.length + shared.length))),
    mine.length ? el('ul', { class: 'pin-list' }, mine.map(([p, x]) => row(p, x.note, false))) : null,
    shared.length ? [el('p', { class: 'hint' }, 'Pins from the link you opened:'), el('ul', { class: 'pin-list' }, shared.map((x) => row(x.path, x.note, true))),
      el('button', { type: 'button', class: 'btn wide', onclick: () => { for (const x of shared) state.pins.set(x.path, { note: x.note || '', t: Date.now() }); savePins(); drawMarkers(); renderPanel(); toast('Added to your pins'); } }, icon('pin'), 'Keep these pins')] : null,
    el('p', { class: 'hint' }, canSyncPins() ? 'Synced to your GitHub account.' : backend.signIn ? 'Saved in this browser. Sign in to sync them across devices.' : 'Saved in this browser.'));
}

// ================================================================ watch (email)
function watchSection() {
  const d = state.data;
  const input = el('input', { type: 'email', class: 'text-input', placeholder: 'you@example.com', 'aria-label': 'Email address', autocomplete: 'email' });
  const status = el('p', { class: 'hint', role: 'status' }, 'Get an email when new risky files or vulnerable dependencies show up. Checked weekly; unsubscribe any time.');
  const btn = el('button', { type: 'button', class: 'btn', onclick: async () => {
    if (!input.value.trim()) { input.focus(); return; }
    btn.disabled = true;
    try {
      const r = await fetch(backend.url + '/api/watch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repo: d.full, email: input.value.trim() }) });
      const j = await r.json().catch(() => ({}));
      status.textContent = r.ok ? 'Check your inbox and click the link to confirm.' : (j.error || 'Could not start watching. Try again later.');
      if (r.ok) input.value = '';
    } catch { status.textContent = 'Could not reach the server. Try again later.'; }
    btn.disabled = false;
  } }, icon('mail'), 'Watch');
  return el('div', { class: 'section' }, kicker('Watch this repo'), status, el('div', { class: 'watch-row' }, input, btn));
}

// ================================================================ keyboard navigation between buildings
function moveSelection(dx, dy) {
  const d = state.data, v = state.view;
  if (!d || state.tl || state.flying) return;
  const pts = v.screenPositions();
  if (!pts.length) return;
  const w = v.container.clientWidth, h = v.container.clientHeight;
  const cur = state.selected && state.selected.kind === 'file' ? pts.find((p) => p.i === state.selected.index) : null;
  if (!cur) {
    const best = pts.reduce((a, p) => (Math.hypot(p.x - w / 2, p.y - h / 2) < Math.hypot(a.x - w / 2, a.y - h / 2) ? p : a));
    selectFile(best.i, false); return;
  }
  let best = null, bestScore = Infinity;
  for (const p of pts) {
    if (p.i === cur.i) continue;
    const vx = p.x - cur.x, vy = p.y - cur.y, dist = Math.hypot(vx, vy);
    if (dist < 2) continue;
    const along = (vx * dx + vy * dy) / dist;
    if (along < 0.5) continue;               // within ~60° of the arrow direction
    const score = dist * (2 - along);
    if (score < bestScore) { bestScore = score; best = p; }
  }
  if (best) selectFile(best.i, false);
  else announce('No building further that way.');
}
function bindKeyboardNav() {
  const cv = state.view.renderer.domElement;
  cv.addEventListener('keydown', (e) => {
    if (state.flying || state.tour || state.tl) return;
    const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    if (dirs[e.key]) { e.preventDefault(); moveSelection(...dirs[e.key]); }
    else if (e.key === 'Enter' && state.selected && state.selected.kind === 'file') {
      e.preventDefault(); const b = state.data.layout.buildings[state.selected.index]; state.view.focusBox(b.x, b.y, b.z, b.w, b.h, b.w);
    } else if (e.key === 'Home') { e.preventDefault(); state.view.fit(false); }
    else if ((e.key === 'p' || e.key === 'P') && state.selected && state.selected.kind === 'file') { e.preventDefault(); togglePin(state.data.files[state.selected.index].path); }
  });
  cv.addEventListener('focus', () => { if (!state.selected) announce('City focused. Use the arrow keys to move between buildings, Enter to zoom in, P to pin, Home to see everything, Escape to clear.'); });
}

// ================================================================ pull request mode
async function loadPullRequest(parsed, force) {
  const { owner, repo, pr: num } = parsed;
  const base = `/repos/${owner}/${repo}/pulls/${num}`;
  let p;
  try {
    p = (await gh(base, { fresh: true, force, map: (x) => ({
      number: x.number, title: x.title, url: x.html_url, author: x.user && x.user.login, state: x.state, merged: !!x.merged_at, draft: !!x.draft,
      base: x.base.ref, head: x.head.ref, headSha: x.head.sha, changed: x.changed_files, additions: x.additions, deletions: x.deletions,
    }) })).data;
  } catch (err) {
    if (err instanceof UserError && /not found/i.test(err.title + err.message)) throw new UserError('Pull request not found', `${owner}/${repo} has no pull request #${num}, or it is private.`);
    throw err;
  }
  const files = [];
  const pages = Math.min(3, Math.ceil((p.changed || 1) / 100));
  for (let page = 1; page <= pages; page++) {
    const r = await gh(`${base}/files?per_page=100&page=${page}`, { fresh: true, force, map: (a) => a.map((f) => [f.filename, f.status, f.additions, f.deletions, f.previous_filename || null]) });
    files.push(...r.data);
    if (r.data.length < 100) break;
  }
  const r = await loadRepo(owner, repo, p.headSha, force);
  const entries = treeEntries(r.tree);
  const have = new Set(entries.map((e) => e.path));
  const map = new Map();
  const counts = { added: 0, modified: 0, renamed: 0, removed: 0 };
  for (const [path, status, add, del, prev] of files) {
    const st = status === 'changed' ? 'modified' : status;
    map.set(path, { status: st, add, del, prev });
    counts[st === 'copied' ? 'added' : st] = (counts[st === 'copied' ? 'added' : st] || 0) + 1;
    if (st === 'removed' && !have.has(path)) entries.push({ type: 'blob', path, size: Math.max(200, del * 40), ghost: 'removed' });
  }
  const pr = { ...p, files: map, counts, truncated: p.changed > files.length, stops: [] };
  pr.stops = reviewStops(pr);
  return { ...r, ref: p.headSha.slice(0, 7), source: 'github', entries, pr };
}

// A sensible review order: the biggest source changes first, then tests, then config and docs, then removals.
function reviewStops(pr) {
  const rows = [...pr.files].map(([path, c]) => ({ path, ...c }));
  const group = (x) => {
    if (x.status === 'removed') return 4;
    if (/(^|\/)(tests?|__tests__|spec|e2e)\/|\.(test|spec)\.[a-z]+$|_test\.(go|py)$/i.test(x.path)) return 2;
    if (/\.(md|mdx|rst|txt|ya?ml|toml|json|lock|ini|cfg)$|(^|\/)\.[^/]+$/i.test(x.path)) return 3;
    return 1;
  };
  const why = (x) => `${x.status === 'removed' ? 'Removed' : x.status === 'added' ? 'New file' : x.status === 'renamed' ? `Renamed from ${x.prev}` : 'Changed'} · +${x.add} −${x.del} lines`;
  const titles = { 1: 'Main change', 2: 'Tests', 3: 'Config and docs', 4: 'Removed file' };
  return rows.sort((a, b) => group(a) - group(b) || (b.add + b.del) - (a.add + a.del)).slice(0, 15)
    .map((x) => ({ kind: 'file', path: x.path, title: titles[group(x)], why: why(x) }));
}

function prSection() {
  const P = state.pr, d = state.data;
  const c = P.counts;
  const top = [...P.files].sort((a, b) => (b[1].add + b[1].del) - (a[1].add + a[1].del)).slice(0, 8);
  const names = shortNames(top.map(([p]) => p));
  return el('div', { class: 'section' },
    kicker('Pull request #' + P.number, el('a', { class: 'link', href: P.url, target: '_blank', rel: 'noopener' }, 'Open on GitHub')),
    el('h3', { class: 'subtitle' }, P.title),
    el('div', { class: 'path' }, `${P.author || 'unknown'} · ${P.base} ← ${P.head}${P.merged ? ' · merged' : P.state === 'closed' ? ' · closed' : P.draft ? ' · draft' : ''}`),
    el('div', { class: 'grid2' }, stat('Files changed', String(P.changed)), stat('Lines', `+${P.additions} −${P.deletions}`),
      stat('Added', String(c.added || 0)), stat('Removed', String(c.removed || 0))),
    el('button', { type: 'button', class: 'btn btn-primary wide', onclick: () => startTour(0) }, icon('compass'), `Review tour · ${plural(P.stops.length, 'stop')}`),
    el('ul', { class: 'dep-list' }, top.map(([p, x]) => el('li', {}, el('button', { type: 'button', class: 'link', title: p, onclick: () => { const i = d.byPath.get(p); if (i != null) selectFile(i, true); } },
      el('i', { class: 'swatch', style: `background:${PR_COLORS[x.status] || PR_COLORS.modified}` }), names.get(p), el('span', { class: 'muted' }, ` · +${x.add} −${x.del}`))))),
    P.truncated ? el('p', { class: 'hint' }, `Showing the first ${P.files.size} of ${P.changed} changed files.`) : null,
    el('p', { class: 'hint' }, 'Lit buildings were touched by this pull request; flat red outlines are files it deletes.'));
}

$('pr-btn').addEventListener('click', () => {
  const pop = $('pr-pop'), open = pop.hidden;
  pop.hidden = !open;
  $('pr-btn').setAttribute('aria-expanded', String(open));
  if (open) $('pr-input').focus();
});
document.addEventListener('mousedown', (e) => {
  const pop = $('pr-pop');
  if (!pop.hidden && !pop.contains(e.target) && !$('pr-btn').contains(e.target)) { pop.hidden = true; $('pr-btn').setAttribute('aria-expanded', 'false'); }
});
$('pr-pop').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = $('pr-input').value.trim().replace(/^#/, '');
  const d = state.data;
  const parsed = /^\d{1,7}$/.test(v) && d ? { owner: d.owner, repo: d.repo, pr: Number(v) } : parseRepo(v);
  if (!parsed || !parsed.pr) { toast('Paste a pull request link (github.com/owner/repo/pull/123) or a number.'); return; }
  $('pr-pop').hidden = true;
  $('pr-input').value = '';
  navigate(parsed);
});

// Status line for a file: PR change, change since last visit, removed ghost, code-search match.
function fileBadges(f) {
  const out = [];
  const box = (level, tag, text) => el('div', { class: 'alert alert-' + level }, el('div', { class: 'alert-head' }, el('span', { class: 'level' }, tag), text));
  if (f.ghost === 'removed') out.push(box('high', 'Removed', 'This pull request deletes this file'));
  if (f.ghost === 'deleted') out.push(box('medium', 'Deleted', `Deleted since your last visit on ${fmtDate(state.changes.since)}`));
  const pc = !f.ghost && state.pr && state.pr.files.get(f.path);
  if (pc) out.push(box(pc.status === 'added' ? 'low' : 'medium', pc.status === 'added' ? 'Added' : pc.status === 'renamed' ? 'Renamed' : 'Changed', `+${pc.add} −${pc.del} lines in this pull request${pc.prev ? ` · was ${pc.prev}` : ''}`));
  const c = !f.ghost && state.changes && state.changes.count ? state.changes : null;
  if (c && c.added.has(f.path)) out.push(box('low', 'New', `Added since your last visit on ${fmtDate(c.since)}`));
  if (c && c.grown.has(f.path)) { const [a, b] = c.grown.get(f.path); out.push(box('medium', 'Grew', `${formatBytes(a)} → ${formatBytes(b)} since ${fmtDate(c.since)}`)); }
  if (c && c.shrunk.has(f.path)) { const [a, b] = c.shrunk.get(f.path); out.push(box('low', 'Shrank', `${formatBytes(a)} → ${formatBytes(b)} since ${fmtDate(c.since)}`)); }
  const m = state.codeSearch && state.codeSearch.map && state.codeSearch.map.get(f.path);
  if (m) out.push(el('div', { class: 'alert alert-low' }, el('div', { class: 'alert-head' }, el('span', { class: 'level' }, 'Match'), `“${state.codeSearch.query}” · ${plural(m.count, 'time')}, first on line ${m.line}`), el('code', { class: 'match-line' }, m.text)));
  return out;
}

// ================================================================ what changed since your last visit
const visitKey = (r) => 'visit:' + (r.source === 'github' ? `gh:${r.info.full_name.toLowerCase()}@${r.ref}` : `${r.source}:${r.info.full_name}`);
function hashEntries(entries) {
  let h = 2166136261;
  for (const e of entries) {
    const s = e.path + ':' + (e.size || 0) + ';';
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  }
  return (h >>> 0).toString(36) + ':' + entries.length;
}
function diffFiles(oldFiles, since, entries) {
  const old = new Map(oldFiles);
  const now = new Set();
  const added = new Set(), grown = new Map(), shrunk = new Map(), deleted = [];
  for (const e of entries) {
    now.add(e.path);
    const s = e.size || 0;
    if (!old.has(e.path)) { added.add(e.path); continue; }
    const o = old.get(e.path), delta = s - o;
    if (Math.abs(delta) < Math.max(64, o * 0.05)) continue;
    (delta > 0 ? grown : shrunk).set(e.path, [o, s]);
  }
  for (const [p, s] of old) if (!now.has(p)) deleted.push([p, s]);
  deleted.sort((a, b) => b[1] - a[1]);
  return { since, added, grown, shrunk, deleted, count: added.size + grown.size + shrunk.size + deleted.length };
}
// Keeps one snapshot of the file list per repo in this browser. A change stays highlighted for 6 hours after it is first seen.
async function visitDiff(r, entries) {
  if (entries.length > 80000) return null;
  const key = visitKey(r);
  const ver = r.source === 'github' ? r.sha : hashEntries(entries);
  const now = Date.now();
  const files = entries.map((e) => [e.path, e.size || 0]);
  let rec = null;
  try { rec = await idb.get(key); } catch { return null; }
  const save = (v) => { try { Promise.resolve(idb.set(key, v)).catch(() => {}); } catch { /* storage is optional */ } };
  if (!rec || !Array.isArray(rec.files)) { save({ ver, at: now, files }); return null; }
  if (rec.ver !== ver) {
    const ch = diffFiles(rec.files, rec.at, entries);
    save({ ver, at: now, files, prev: { files: rec.files, at: rec.at }, changedAt: now });
    return ch;
  }
  if (rec.prev && now - rec.changedAt < 6 * 3600e3) return diffFiles(rec.prev.files, rec.prev.at, entries);
  save({ ...rec, at: now });
  return { since: rec.at, count: 0 };
}
function changesSection() {
  const c = state.changes, d = state.data;
  if (!c.count) return el('div', { class: 'section' }, kicker('Since your last visit'), el('p', { class: 'hint' }, `Nothing changed since ${fmtDate(c.since)}.`));
  const rows = [...[...c.added].map((p) => [p, 'added']), ...[...c.grown.keys()].map((p) => [p, 'grown'])].slice(0, 8);
  const names = shortNames(rows.map(([p]) => p));
  return el('div', { class: 'section' },
    kicker('Since your last visit', el('span', { class: 'mono muted' }, fmtDate(c.since))),
    el('div', { class: 'grid2' }, stat('New', String(c.added.size)), stat('Grew', String(c.grown.size)), stat('Shrank', String(c.shrunk.size)), stat('Deleted', String(c.deleted.length))),
    state.colorMode !== 'changes' ? el('button', { type: 'button', class: 'btn wide', onclick: async () => { if (await switchMode('changes')) renderPanel(); } }, icon('palette'), 'Highlight the changes') : null,
    rows.length ? el('ul', { class: 'dep-list' }, rows.map(([p, k]) => el('li', {}, el('button', { type: 'button', class: 'link', title: p, onclick: () => { const i = d.byPath.get(p); if (i != null) selectFile(i, true); } },
      el('i', { class: 'swatch', style: `background:${CHANGE_COLORS[k]}` }), names.get(p))))) : null);
}

// ================================================================ ownership
const OTHER_OWNER = '#8B8F98';
function computeOwners(d, h) {
  const fileOwner = new Map(), total = new Map(), dirs = new Map();
  for (const f of d.files) {
    const e = h.per.get(f.path);
    if (!e || !e.by || f.ghost) continue;
    let best = null, bw = 0, sum = 0;
    for (const [who, w] of e.by) { sum += w; total.set(who, (total.get(who) || 0) + w); if (w > bw) { bw = w; best = who; } }
    fileOwner.set(f.path, { who: best, share: bw / sum });
    // Roll the weights up into every parent folder.
    const parts = f.path.split('/');
    for (let k = 1; k < parts.length; k++) {
      const dp = parts.slice(0, k).join('/');
      let x = dirs.get(dp);
      if (!x) dirs.set(dp, (x = { by: new Map(), edited: 0 }));
      x.edited++;
      for (const [who, w] of e.by) x.by.set(who, (x.by.get(who) || 0) + w);
    }
  }
  const people = [...total].sort((a, b) => b[1] - a[1]);
  const all = people.reduce((s, [, w]) => s + w, 0) || 1;
  const color = new Map(people.slice(0, 9).map(([who], i) => [who, PKG_COLORS[i]]));
  const risky = [];
  for (const [path, x] of dirs) {
    const dir = d.dirByPath.get(path);
    if (!dir || x.edited < 4 || dir.count < 4) continue;
    const arr = [...x.by].sort((a, b) => b[1] - a[1]);
    const sum = arr.reduce((s, [, w]) => s + w, 0);
    const share = arr[0][1] / sum;
    if (share >= 0.8) risky.push({ path, who: arr[0][0], share, edited: x.edited, size: dir.size, files: dir.count });
  }
  risky.sort((a, b) => a.path.length - b.path.length);
  const kept = [];
  for (const r of risky) if (!kept.some((k) => r.path.startsWith(k.path + '/') && k.who === r.who)) kept.push(r);
  kept.sort((a, b) => b.size - a.size);
  return { fileOwner, color, risky: kept, people: people.map(([who, w]) => ({ who, share: w / all, color: color.get(who) || OTHER_OWNER })) };
}
function ownersSection() {
  const o = state.owners, d = state.data;
  const avatar = (who) => {
    const a = state.history.avatars && state.history.avatars.get(who);
    return a ? el('img', { class: 'avatar-sm', src: avatarUrl(a), alt: '', width: 18, height: 18 }) : el('i', { class: 'swatch' });
  };
  return el('div', { class: 'section' },
    kicker('Ownership'),
    el('ul', { class: 'owner-list' }, o.people.slice(0, 5).map((p) => el('li', {}, avatar(p.who), el('span', { class: 'grow' }, p.who),
      el('i', { class: 'swatch', style: `background:${p.color}` }), el('span', { class: 'mono muted' }, Math.round(p.share * 100) + '%')))),
    el('div', { class: 'kicker sub' }, 'Bus-factor risk', el('span', { class: 'mono muted' }, String(o.risky.length))),
    o.risky.length ? el('ul', { class: 'dep-list' }, o.risky.slice(0, 8).map((r) => el('li', {},
      el('button', { type: 'button', class: 'link', title: r.path, onclick: () => selectDir(d.dirByPath.get(r.path), true) }, icon('folder'), dirLabel(r.path),
        el('span', { class: 'muted' }, ` · ${Math.round(r.share * 100)}% ${r.who}`)))))
      : el('p', { class: 'hint' }, 'No folder depends on a single person. Nice.'),
    el('p', { class: 'hint' }, 'A folder is flagged when one person made at least 80% of its recent changes. If they leave, nobody else knows it well.'),
    state.colorMode !== 'owners' ? el('button', { type: 'button', class: 'btn wide', onclick: async () => { if (await switchMode('owners')) renderPanel(); } }, icon('users'), 'Colour by owner') : null);
}

// ================================================================ repo weather
// Live CI status and open issues, drawn as sun, clouds, rain and storms over each district.
const WEATHER_SVG = {
  sun: '<svg viewBox="0 0 48 48"><circle cx="24" cy="24" r="9" class="w-sun"/><g class="w-rays"><path d="M24 6v6M24 36v6M6 24h6M36 24h6M11.3 11.3l4.2 4.2M32.5 32.5l4.2 4.2M11.3 36.7l4.2-4.2M32.5 15.5l4.2-4.2"/></g></svg>',
  cloud: '<svg viewBox="0 0 48 48"><circle cx="17" cy="17" r="7" class="w-sun"/><path class="w-cloud" d="M15 36a7 7 0 0 1-1-13.9A10 10 0 0 1 33 20a7 7 0 0 1 1 14z"/></svg>',
  rain: '<svg viewBox="0 0 48 48"><path class="w-cloud" d="M13 29a7 7 0 0 1-1-13.9A10 10 0 0 1 31 13a7 7 0 0 1 1 14z"/><g class="w-drops"><path d="M16 33l-2 6M24 33l-2 6M32 33l-2 6"/></g></svg>',
  storm: '<svg viewBox="0 0 48 48"><path class="w-cloud dark" d="M13 27a7 7 0 0 1-1-13.9A10 10 0 0 1 31 11a7 7 0 0 1 1 14z"/><path class="w-bolt" d="M25 25l-6 10h5l-3 9 9-12h-5l3-7z"/><g class="w-drops"><path d="M14 31l-2 6M36 31l-2 6"/></g></svg>',
};
const GENERIC = new Set(['src', 'lib', 'app', 'apps', 'test', 'tests', 'spec', 'internal', 'pkg', 'packages', 'utils', 'util', 'scripts', 'tools', 'build', 'dist', 'examples', 'example', 'misc', 'common', 'shared', '.github', 'source', 'main', 'code', 'files', 'data', 'types', 'bin']);
let weatherTimer = null;
function weatherDistricts(d) {
  let list;
  if (state.pkgs && state.pkgs.list.length >= 2) list = state.pkgs.list.map((p) => ({ path: p.path, names: [p.name.replace(/^@[^/]+\//, ''), p.path.split('/').pop()] }));
  else list = [...d.root.dirs.values()].map((x) => ({ path: x.path, names: [x.name] }));
  list = list.map((x) => ({ ...x, dir: d.dirByPath.get(x.path) })).filter((x) => x.dir && !x.dir.path.startsWith('.')).sort((a, b) => b.dir.size - a.dir.size).slice(0, 14);
  for (const x of list) x.res = [...new Set(x.names.map((n) => n.toLowerCase()).filter((n) => n.length >= 3 && !GENERIC.has(n)))].map((n) => new RegExp(`(^|[^a-z0-9_-])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9_-]|$)`, 'i'));
  return list;
}
async function fetchWeather(d, force) {
  const [ci, issues] = await Promise.all([
    gh(`/repos/${d.owner}/${d.repo}/commits/${encodeURIComponent(d.info.default_branch || d.ref)}/check-runs?per_page=100`, { fresh: true, force, map: (x) => (x.check_runs || []).map((c) => [c.name, c.status, c.conclusion]) }).then((r) => r.data).catch(() => null),
    gh(`/repos/${d.owner}/${d.repo}/issues?state=open&per_page=100&sort=updated`, { fresh: true, force, map: (a) => a.filter((i) => !i.pull_request).map((i) => ({
      n: i.number, title: i.title, url: i.html_url, labels: (i.labels || []).map((l) => (typeof l === 'string' ? l : l.name)), body: (i.body || '').slice(0, 4000),
    })) }).then((r) => r.data),
  ]);
  const runs = ci || [];
  const failed = runs.filter(([, s, c]) => s === 'completed' && ['failure', 'timed_out', 'startup_failure'].includes(c));
  const running = runs.filter(([, s]) => s !== 'completed');
  const ciState = !ci ? 'unknown' : !runs.length ? 'none' : failed.length ? 'failing' : running.length ? 'running' : 'passing';
  const districts = weatherDistricts(d).map((x) => ({ ...x, issues: [], bugs: 0 }));
  let unmatched = 0;
  for (const is of issues) {
    const text = `${is.title}\n${is.labels.join(' ')}\n${is.body}`;
    const hit = new Set();
    for (const x of districts) if (x.res.some((re) => re.test(text))) hit.add(x);
    for (const m of is.body.matchAll(/[\w@.-]+(?:\/[\w@.-]+)+\.[a-z0-9]{1,6}/gi)) {
      const p = m[0].replace(/^\.?\//, '');
      if (d.fileSet.has(p)) for (const x of districts) if (p.startsWith(x.path + '/')) hit.add(x);
    }
    const bug = is.labels.some((l) => /bug|crash|regression|broken/i.test(l));
    for (const x of hit) { x.issues.push(is); if (bug) x.bugs++; }
    if (!hit.size) unmatched++;
  }
  for (const x of districts) {
    const score = x.issues.length + x.bugs;
    x.sky = score === 0 ? 'sun' : score <= 2 ? 'cloud' : score <= 5 ? 'rain' : 'storm';
  }
  return { ci: ciState, failed: failed.map(([n]) => n), running: running.length, total: runs.length, issues: issues.length, full: issues.length === 100, unmatched, districts, at: Date.now() };
}
async function toggleWeather() {
  if (state.weather) { stopWeather(); renderPanel(); return; }
  const d = state.data;
  if (!d || !isGH()) return;
  if (rate.remaining != null && rate.remaining < 4) { toast('Out of GitHub requests for now. Add a token for live weather.'); return; }
  $('weather-btn').setAttribute('aria-pressed', 'true');
  progress('Checking the weather…');
  try {
    const w = await fetchWeather(d, false);
    if (state.data !== d) return;
    state.weather = w;
    drawWeather();
    renderPanel();
    announce(`Weather on: CI ${w.ci}, ${plural(w.issues, 'open issue')}.`);
    clearInterval(weatherTimer);
    weatherTimer = setInterval(async () => {
      if (document.visibilityState !== 'visible' || state.data !== d || !state.weather) return;
      try { state.weather = await fetchWeather(d, true); drawWeather(); if (!state.selected) renderPanel(); } catch { /* keep the last forecast */ }
    }, 3 * 60 * 1000);
  } catch (err) {
    $('weather-btn').setAttribute('aria-pressed', 'false');
    toast(err instanceof UserError ? `${err.title}. ${err.message}` : 'Could not read the weather.');
  } finally { progress(null); }
}
function stopWeather() {
  clearInterval(weatherTimer); weatherTimer = null;
  state.weather = null;
  $('weather-layer').replaceChildren();
  $('weather-banner').hidden = true;
  $('weather-btn').setAttribute('aria-pressed', 'false');
  $('stage').classList.remove('ci-failing');
  if (state.view) state.view.onDraw = null;
}
function drawWeather() {
  const w = state.weather, d = state.data;
  if (!w || !d) return;
  const layer = $('weather-layer');
  layer.replaceChildren();
  const ciText = { passing: 'CI passing', failing: `CI failing${w.failed.length ? ': ' + w.failed.slice(0, 2).join(', ') : ''}`, running: 'CI running', none: 'No CI checks', unknown: 'CI status unavailable' }[w.ci];
  const b = $('weather-banner');
  b.className = 'weather-banner ci-' + w.ci;
  b.replaceChildren(el('span', { class: 'dot' }), el('strong', {}, ciText), el('span', { class: 'muted' }, ` · ${w.full ? '100+' : w.issues} open issues · updated ${new Date(w.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`));
  b.hidden = false;
  $('stage').classList.toggle('ci-failing', w.ci === 'failing');
  const items = w.districts.map((x) => {
    const pl = d.layout.plates[d.plateOf.get(x.dir)];
    const node = el('button', { type: 'button', class: 'wx wx-' + x.sky, tabindex: '-1', title: `${dirLabel(x.path)}: ${plural(x.issues.length, 'open issue')}`, onclick: () => selectDir(x.dir, true) });
    node.innerHTML = WEATHER_SVG[x.sky]; // fixed markup, no user data
    if (x.issues.length) node.append(el('span', { class: 'wx-n' }, String(x.issues.length)));
    layer.append(node);
    return { node, pl };
  });
  const place = () => {
    for (const { node, pl } of items) {
      const p = pl && state.view.project(pl.x + pl.w / 2, pl.y + Math.min(d.layout.maxH * 0.8, 12) + 2, pl.z + pl.d / 2);
      node.hidden = !p;
      if (p) node.style.transform = `translate(${p.x - 22}px, ${p.y - 22}px)`;
    }
  };
  state.view.onDraw = place;
  place();
}
function weatherSection() {
  const w = state.weather;
  const rows = [...w.districts].sort((a, b) => b.issues.length - a.issues.length);
  const label = { sun: 'Sunny', cloud: 'Cloudy', rain: 'Rain', storm: 'Storm' };
  return el('div', { class: 'section' },
    kicker('Repo weather', el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Turn weather off', onclick: () => { stopWeather(); renderPanel(); } }, icon('close'))),
    el('p', { class: 'hint' }, `${w.ci === 'failing' ? 'The build is failing, so the sky is dark. ' : ''}Each district's weather comes from the open issues that mention it: more issues and bug reports mean worse weather. Refreshes every 3 minutes.`),
    el('ul', { class: 'dep-list' }, rows.map((x) => el('li', {},
      el('button', { type: 'button', class: 'link', title: x.path, onclick: () => selectDir(x.dir, true) }, el('span', { class: 'wx-mini wx-' + x.sky, 'aria-hidden': 'true' }), dirLabel(x.path),
        el('span', { class: 'muted' }, ` · ${label[x.sky]}${x.issues.length ? ` · ${plural(x.issues.length, 'issue')}` : ''}`)),
      x.issues.length ? el('ul', { class: 'issue-list' }, x.issues.slice(0, 3).map((is) => el('li', {}, el('a', { href: is.url, target: '_blank', rel: 'noopener' }, `#${is.n} ${is.title}`)))) : null))),
    w.unmatched ? el('p', { class: 'hint' }, `${plural(w.unmatched, 'issue')} could not be tied to a district.`) : null);
}
$('weather-btn').addEventListener('click', toggleWeather);

// ================================================================ first-visit hints (shown once)
const HINTS = [
  { sel: '#city', title: 'Every building is a file', text: 'Plates are folders, height is file size. Drag to orbit, scroll to zoom, click to inspect.' },
  { sel: '#color-mode', title: 'Change what colour means', text: 'Language, hotspots, ownership, risk, changes since your last visit and more.' },
  { sel: '#search', title: 'Find anything', text: 'Type to find files. Press Shift+Enter to search inside the code itself.' },
];
let hintIdx = -1;
function showHintsOnce() {
  if (store.get('rc-hints') || isVSCode || hintIdx >= 0) return;
  setTimeout(() => { if (state.data && !$('app').hidden) showHint(0); }, 900);
}
function showHint(i) {
  const coach = $('coach');
  if (i >= HINTS.length) { hideHints(); return; }
  hintIdx = i;
  const h = HINTS[i], t = document.querySelector(h.sel);
  if (!t) { hideHints(); return; }
  $('coach-step').textContent = `${i + 1} of ${HINTS.length}`;
  $('coach-title').textContent = h.title;
  $('coach-text').textContent = h.text;
  $('coach-next').textContent = i === HINTS.length - 1 ? 'Got it' : 'Next';
  coach.hidden = false;
  const r = t.getBoundingClientRect(), cw = coach.offsetWidth, ch = coach.offsetHeight;
  let x, y;
  if (h.sel === '#city') { x = r.left + r.width / 2 - cw / 2; y = r.top + r.height / 2 - ch / 2; coach.dataset.arrow = 'none'; }
  else { x = Math.min(Math.max(8, r.left), innerWidth - cw - 8); y = r.bottom + 10; coach.dataset.arrow = 'up'; if (y + ch > innerHeight - 8) { y = r.top - ch - 10; coach.dataset.arrow = 'down'; } }
  coach.style.left = Math.max(8, x) + 'px';
  coach.style.top = Math.max(8, y) + 'px';
  $('coach-next').focus({ preventScroll: true });
}
function hideHints() {
  if (hintIdx >= 0) store.set('rc-hints', '1');
  hintIdx = -1;
  $('coach').hidden = true;
}
$('coach-next').addEventListener('click', () => showHint(hintIdx + 1));
$('coach-skip').addEventListener('click', hideHints);
$('coach').addEventListener('keydown', (e) => { if (e.key === 'Escape') hideHints(); });

// ================================================================ error monitoring (optional; off unless a DSN is set in config.js)
function initSentry() {
  if (!SENTRY_DSN || isVSCode) return;
  const scrub = (u) => { try { const x = new URL(u); x.hash = ''; for (const k of [...x.searchParams.keys()]) if (/token|key|code|secret/i.test(k)) x.searchParams.set(k, '[removed]'); return x.toString(); } catch { return u; } };
  import('./vendor/sentry/sentry.min.js').then((S) => {
    S.init({
      dsn: SENTRY_DSN, sendDefaultPii: false, tracesSampleRate: 0, release: 'repo-city',
      beforeSend(ev) {
        if (ev.request && ev.request.url) ev.request.url = scrub(ev.request.url);
        if (ev.request) { delete ev.request.headers; delete ev.request.cookies; }
        return ev;
      },
      beforeBreadcrumb(b) { if (b.data && b.data.url) b.data.url = scrub(b.data.url); return b; },
    });
    S.setTag('source', 'web');
  }).catch(() => { /* monitoring is optional */ });
}

// ================================================================ VS Code extension host
let vscodeApi = null, vsSeq = 0, vsVersion = 0;
const vsPending = new Map();
function vscodeRead(path) {
  return new Promise((res, rej) => {
    const id = ++vsSeq;
    vsPending.set(id, { res, rej });
    vscodeApi.postMessage({ type: 'read', id, path });
    setTimeout(() => { if (vsPending.has(id)) { vsPending.delete(id); rej(new Error('timeout')); } }, 20000);
  });
}
function vscodeOpen(path) { if (vscodeApi) vscodeApi.postMessage({ type: 'open', path }); }
async function openWorkspaceTree(m) {
  if (!appShell()) return;
  const prev = state.data && state.data.source === 'vscode' ? {
    pose: state.view.getPose(), mode: state.colorMode,
    sel: state.selected && state.selected.kind === 'file' ? state.data.files[state.selected.index].path : null,
  } : null;
  const id = ++state.loadId;
  resetForLoad();
  state.localSrc = null;
  if (!prev) setLoading(`Reading ${m.name}…`);
  const entries = m.files.map(([path, size]) => ({ type: 'blob', path, size }));
  const info = { full_name: m.name, name: m.name, owner: { login: 'vscode' }, html_url: '', stargazers_count: 0, language: null, license: null, private: true, local: true,
    description: 'Your VS Code workspace. The city updates as you save, create and delete files.' };
  try {
    await buildCity(id, { source: 'vscode', info, ref: 'workspace', sha: 'vscode-' + (++vsVersion), entries, tree: { truncated: !!m.truncated, files: m.files }, cached: false, cachedAt: Date.now(), read: vscodeRead });
    if (id !== state.loadId || !prev) return;
    state.view.setPose(prev.pose, false);
    if (['lang', 'kind', 'alerts', 'changes', 'package'].includes(prev.mode) && (await switchMode(prev.mode))) renderPanel();
    if (prev.sel && state.data.byPath.has(prev.sel)) selectFile(state.data.byPath.get(prev.sel), false);
  } catch (err) { if (id === state.loadId) showError(err); }
}
function startVSCode() {
  document.documentElement.classList.add('in-vscode');
  // Follow the editor's colour theme.
  const syncTheme = () => setTheme(document.body.classList.contains('vscode-light') || document.body.classList.contains('vscode-high-contrast-light') ? 'light' : 'dark', false);
  syncTheme();
  new MutationObserver(syncTheme).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  vscodeApi = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
  if (!vscodeApi || !appShell()) return;
  setLoading('Reading your workspace…');
  window.addEventListener('message', (e) => {
    const m = e.data || {};
    if (m.type === 'tree' && Array.isArray(m.files)) openWorkspaceTree(m);
    else if (m.type === 'file' && vsPending.has(m.id)) { const p = vsPending.get(m.id); vsPending.delete(m.id); if (typeof m.text === 'string') p.res(m.text); else p.rej(new Error(m.error || 'unreadable')); }
    else if (m.type === 'focus' && state.data && state.data.byPath.has(m.path)) { const i = state.data.byPath.get(m.path); if (!state.selected || state.selected.index !== i) selectFile(i, true); }
  });
  vscodeApi.postMessage({ type: 'ready' });
}

// ================================================================ showcase gallery (pre-rendered cities)
async function loadGallery() {
  try {
    const res = await fetch('gallery/gallery.json', { cache: 'no-cache' });
    if (!res.ok) return;
    const g = await res.json();
    if (!Array.isArray(g.items) || !g.items.length) return;
    $('gallery-grid').replaceChildren(...g.items.map((it) => el('a', { class: 'gallery-card', href: '?repo=' + it.repo, onclick: (e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); navigate(parseRepo(it.repo)); } },
      el('img', { src: 'gallery/' + it.image, alt: `3D city of ${it.repo}`, loading: 'lazy', width: 640, height: 400 }),
      el('div', { class: 'gallery-meta' }, el('strong', {}, it.repo), el('span', { class: 'muted' }, it.blurb),
        el('span', { class: 'mono muted small' }, `${Number(it.files).toLocaleString()} files · ${it.language}`)))));
    $('gallery').hidden = false;
  } catch { /* gallery is optional */ }
}

// ================================================================ search inside code
let grepWorker = null;
function codeSearchTargets(d) {
  const max = d.info.local ? 25000 : d.info.private ? 400 : 3000;
  return d.files.filter((f) => !f.ghost && KINDS[f.kind].id !== 'assets' && f.size > 0 && f.size < 1_000_000)
    .sort((a, b) => a.depth - b.depth || a.path.localeCompare(b.path)).slice(0, max);
}
async function grepMainThread(d, paths, re, onProgress) {
  const results = [];
  let done = 0;
  for (const p of paths) {
    try {
      const text = await readOf(d)(p);
      re.lastIndex = 0;
      let count = 0, first = -1, m;
      while ((m = re.exec(text)) && count < 1000) { if (first < 0) first = m.index; count++; if (m[0] === '') re.lastIndex++; }
      if (count) {
        const start = text.lastIndexOf('\n', first) + 1, end = text.indexOf('\n', first);
        results.push({ path: p, count, line: text.slice(0, first).split('\n').length, text: text.slice(start, end < 0 ? undefined : end).trim().slice(0, 160) });
      }
    } catch { /* skip */ }
    if (++done % 25 === 0) onProgress(done, paths.length, results.length);
  }
  results.sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
  return { results, total: results.reduce((s, r) => s + r.count, 0), searched: done };
}
async function runCodeSearch(q) {
  const d = state.data;
  if (!d || !q || state.tl) return;
  closeResults();
  search.blur();
  const regex = /^\/.+\/$/.test(q);
  const query = regex ? q.slice(1, -1) : q;
  if (d.info.private && !d.info.local && !getToken()) { toast('Add a token to search inside a private repo.'); return; }
  const targets = codeSearchTargets(d);
  const prevMode = state.codeSearch ? state.codeSearch.prevMode : state.colorMode;
  state.codeSearch = { query: q, busy: true, results: [], total: 0, searched: 0, of: targets.length, prevMode, map: new Map() };
  if (state.tab !== 'details') setTab('details');
  if (state.selected) clearSelection(); else renderPanel();
  const onProgress = (done, of, found) => progress(`Searching ${done.toLocaleString()} of ${of.toLocaleString()} files · ${found} with matches`, cancelCodeSearch);
  progress('Searching inside files…', cancelCodeSearch);
  const finish = (res) => {
    if (state.data !== d || !state.codeSearch || state.codeSearch.query !== q) return;
    Object.assign(state.codeSearch, res, { busy: false, map: new Map(res.results.map((r) => [r.path, r])), maxCount: res.results.reduce((m, r) => Math.max(m, r.count), 1) });
    applySourceGates();
    progress(null);
    setColorMode('search');
    applyColors();
    renderPanel();
    announce(`Found “${q}” in ${plural(res.results.length, 'file')}.`);
  };
  try {
    if (d.source === 'vscode') {
      const re = new RegExp(regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
      finish(await grepMainThread(d, targets.map((f) => f.path), re, onProgress));
      return;
    }
    if (!grepWorker) grepWorker = new Worker(new URL('./grep-worker.js', import.meta.url), { type: 'module' });
    grepWorker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') onProgress(m.done, m.of, m.found);
      else if (m.type === 'error') { progress(null); toast(m.message); state.codeSearch = null; renderPanel(); }
      else if (m.type === 'done') finish(m);
    };
    grepWorker.postMessage({ type: 'search', query, regex, caseSensitive: false, paths: targets.map((f) => f.path),
      source: { kind: d.source, repo: d.full, sha: d.sha, isPrivate: !!d.info.private, token: getToken(), apiBase: api.base, files: d.source === 'local' && state.localSrc ? state.localSrc.files : null } });
  } catch (err) {
    progress(null);
    toast('Could not search inside the files.');
    console.error(err);
  }
}
function cancelCodeSearch() {
  if (grepWorker) grepWorker.postMessage({ type: 'cancel' });
  progress(null);
  if (state.codeSearch && state.codeSearch.busy) { state.codeSearch = null; renderPanel(); toast('Search stopped'); }
}
function clearCodeSearch() {
  const prev = state.codeSearch ? state.codeSearch.prevMode : 'lang';
  state.codeSearch = null;
  applySourceGates();
  setColorMode(prev && prev !== 'search' ? prev : 'lang');
  applyColors();
  renderPanel();
}
function codeSearchSection() {
  const C = state.codeSearch, d = state.data;
  if (!C) return null;
  if (C.busy) return el('div', { class: 'section' }, kicker('Code search'), el('p', { class: 'hint' }, `Looking for “${C.query}” in ${plural(C.of, 'file')}…`));
  const names = shortNames(C.results.slice(0, 40).map((r) => r.path));
  return el('div', { class: 'section' },
    kicker('Code search', el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Clear code search', onclick: clearCodeSearch }, icon('close'))),
    el('p', { class: 'hint' }, C.results.length ? `“${C.query}”: ${plural(C.total, 'match')} in ${plural(C.results.length, 'file')} (searched ${C.searched.toLocaleString()} files). Matching buildings are lit up.` : `No matches for “${C.query}” in ${C.searched.toLocaleString()} files.`),
    C.results.length ? el('ul', { class: 'match-list' }, C.results.slice(0, 40).map((r) => el('li', {},
      el('button', { type: 'button', class: 'match', title: r.path, onclick: () => selectFile(d.byPath.get(r.path), true) },
        el('span', { class: 'match-head' }, el('strong', {}, names.get(r.path)), el('span', { class: 'mono muted' }, `${r.count}× · line ${r.line}`)),
        el('code', { class: 'match-line' }, r.text))))) : null,
    C.results.length > 40 ? el('p', { class: 'hint' }, `…and ${C.results.length - 40} more files`) : null);
}

// ================================================================ local folders (drag and drop or picker)
$('local-input').addEventListener('change', async (e) => {
  const r = await fromFileList(e.target.files);
  e.target.value = '';
  openLocal(r);
});
document.querySelectorAll('[data-open-local]').forEach((b) => b.addEventListener('click', () => $('local-input').click()));
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer && e.dataTransfer.types || [])].includes('Files');
window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth++; $('drop-zone').hidden = false; });
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) $('drop-zone').hidden = true; });
window.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('drop-zone').hidden = true;
  toast('Reading the folder…');
  openLocal(await fromDrop(e.dataTransfer.items));
});

// ================================================================ go
renderAccount();
initSentry();
if (isVSCode) startVSCode(); else { route(); loadGallery(); }
