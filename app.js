import { buildTree, layoutCity, languageStats, demoEntries, formatBytes, CATEGORIES, KINDS, PLATE_H } from './layout.js';
import { CityView, webglOK } from './city.js';
import { store, UserError, rate, hasToken, loadRepo, loadHistory, historyDepth, loadSnapshots, snapshotCount, loadFile, treeEntries } from './github.js';
import { findImports } from './deps.js';
import { startHere, findPackages, namePackages, findAlerts, LEVELS, scanImports, scanLimit, scanTargets, folderDeps, checkDependencies, filesUsingVulnerable, riskScores, buildReport, reportHtml } from './analysis.js';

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
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c instanceof Node ? c : document.createTextNode(String(c)));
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
function progress(text) {
  const p = $('progress');
  p.hidden = !text;
  if (text) $('progress-text').textContent = text;
}
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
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
};

// ================================================================ routing
function parseRepo(input) {
  let s = String(input || '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/^github\.com\//i, '');
  s = s.replace(/[?#].*$/, '');
  const parts = s.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0], repo = parts[1].replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return null;
  const ref = parts[2] === 'tree' && parts.length > 3 ? parts.slice(3).join('/') : null;
  return { owner, repo, ref };
}
function route() {
  const p = new URLSearchParams(location.search);
  const parsed = p.get('repo') ? parseRepo(p.get('repo')) : null;
  if (parsed) {
    if (p.get('ref')) parsed.ref = p.get('ref');
    showApp(parsed);
  } else showLanding();
}
function navigate(parsed) {
  const q = new URLSearchParams({ repo: `${parsed.owner}/${parsed.repo}` });
  if (parsed.ref) q.set('ref', parsed.ref);
  history.pushState(null, '', '?' + q.toString().replace('%2F', '/'));
  route();
}
window.addEventListener('popstate', route);

function showLanding() {
  stopModes();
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

function showApp(parsed) {
  $('landing').hidden = true;
  $('app').hidden = false;
  dropView(state.demo); state.demo = null;
  if (!webglOK()) { showError(new UserError('3D is not available', 'This browser or device has WebGL turned off, so the city cannot be drawn.')); return; }
  if (!state.view) {
    state.view = makeView($('city'), { exportable: true });
    state.view.setNight(state.night);
    bindStage();
  }
  load(parsed);
}

// ================================================================ loading a repo
function setLoading(text) {
  $('loading').hidden = !text;
  if (text) $('loading-text').textContent = text;
}
function showError(err) {
  setLoading(null);
  $('error').hidden = false;
  $('error-title').textContent = err.title || 'Something went wrong';
  $('error-text').textContent = err instanceof UserError ? err.message : 'An unexpected error stopped the city from loading. Please try again.';
  if (!(err instanceof UserError)) console.error(err);
}

async function load(parsed, force = false) {
  const id = ++state.loadId;
  stopModes();
  state.parsed = parsed;
  $('error').hidden = true;
  fillPanel();
  $('stats').replaceChildren();
  $('repo-name').textContent = `${parsed.owner}/${parsed.repo}`;
  $('repo-name').href = `https://github.com/${parsed.owner}/${parsed.repo}`;
  $('repo-ref').textContent = parsed.ref || '…';
  document.title = `${parsed.owner}/${parsed.repo} · Repo City`;
  state.view.clearCity();
  state.selected = null; state.history = null; state.deps = null; state.data = null;
  state.pkgs = null; state.alerts = null; state.stops = []; state.pkgJson = null; state.graph = null; state.health = null;
  state.vulnFiles = new Map(); state.vulnManifests = new Set(); state.risk = null;
  closeResults();
  setLoading(`Reading ${parsed.owner}/${parsed.repo}…`);
  try {
    const r = await loadRepo(parsed.owner, parsed.repo, parsed.ref, force);
    if (id !== state.loadId) return;
    setLoading('Building the city…');
    await new Promise((res) => setTimeout(res, 16));
    const root = buildTree(treeEntries(r.tree));
    if (!root.count) throw new UserError('Nothing to draw', 'This repository has no files on that branch.');
    const layout = layoutCity(root);
    const files = layout.buildings.map((b) => b.file);
    const info = r.info;
    state.data = {
      info, ref: r.ref, sha: r.sha, owner: info.owner.login, repo: info.name, full: info.full_name, root, layout, files,
      indexOf: new Map(files.map((f, i) => [f, i])), byPath: new Map(files.map((f, i) => [f.path, i])),
      plateOf: new Map(layout.plates.map((p, i) => [p.dir, i])), dirByPath: new Map(layout.plates.map((p) => [p.dir.path, p.dir])),
      fileSet: new Set(files.map((f) => f.path)), dirSet: new Set(layout.plates.map((p) => p.dir.path).filter(Boolean)),
      langs: languageStats(root), cached: r.cached, cachedAt: r.cachedAt, tree: r.tree,
    };
    $('repo-name').textContent = info.full_name;
    $('repo-name').href = info.html_url;
    $('repo-ref').textContent = r.ref;
    document.title = `${info.full_name} · Repo City`;
    state.view.renderer.domElement.setAttribute('aria-label', `${info.full_name} drawn as a 3D city with ${plural(root.count, 'file')}`);
    state.view.setCity(layout);
    state.pkgs = findPackages(state.data);
    state.alerts = findAlerts(state.data);
    state.stops = startHere(state.data, null, null);
    $('opt-package').disabled = !state.pkgs.list.length;
    if (!['lang', 'kind', 'alerts'].includes(state.colorMode) && !(state.colorMode === 'package' && state.pkgs.list.length)) setColorMode('lang');
    applyColors();
    applyFilters();
    applyRings();
    renderStats();
    renderPanel();
    setLoading(null);
    enrich(state.data);
    if (r.tree.truncated) toast('Very large repo: GitHub sent only part of the file list, so some files are missing.', 5000);
  } catch (err) {
    if (id === state.loadId) showError(err);
  }
}

// ================================================================ colours + filters
const NEUTRAL = { dark: '#3A3D45', light: '#C4C7CD', night: '#2A2D36' };
const HEAT = ['#3B6FE0', '#E3B341', '#F0533A'];
const AGE = ['#2FB5A3', '#4F8CF7', '#7C5BD6'];
const neutral = () => NEUTRAL[state.night ? 'night' : currentTheme()];

const PKG_COLORS = ['#4F8CF7', '#E3B341', '#2FB5A3', '#D16BA5', '#E0703E', '#9C6ADE', '#7CC8E8', '#3FB27F', '#C9564F', '#C7B9A2'];
const RISK = ['#2FB5A3', '#E3B341', '#F0533A'];
function fileColor(f, mode = state.colorMode) {
  if (mode === 'kind') return KINDS[f.kind].color;
  if (mode === 'risk') { const r = state.risk && state.risk.map.get(f.path); return r == null ? neutral() : ramp(RISK, r); }
  if (mode === 'package') { const p = state.pkgs && state.pkgs.ofFile.get(f.path); return p ? PKG_COLORS[p.index % PKG_COLORS.length] : neutral(); }
  if (mode === 'alerts') { const l = state.alerts && state.alerts.ofFile.get(f.path); return l ? LEVELS[l].color : neutral(); }
  if (mode === 'vulns') return state.vulnFiles.has(f.path) ? '#F0533A' : state.vulnManifests.has(f.path) ? '#E3B341' : neutral();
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
}

$('color-mode').addEventListener('change', async (e) => {
  const m = e.target.value;
  const prev = state.colorMode;
  if ((m === 'activity' || m === 'age' || m === 'risk') && !state.history) {
    $('color-mode').value = prev;
    const ok = await ensureHistory();
    if (!ok) { setColorMode(prev); return; }
  }
  if (m === 'vulns') {
    $('color-mode').value = prev;
    const ok = (await ensureHealth()) && (await ensureScan());
    if (!ok) { setColorMode(prev); return; }
  }
  setColorMode(m);
  applyColors();
  renderPanel();
});

const filterBtn = $('filter-btn'), filterPop = $('filter-pop');
$('filter-list').replaceChildren(...KINDS.map((k) => el('label', { class: 'check' },
  el('input', { type: 'checkbox', checked: true, 'data-kind': k.id, onchange: (e) => {
    if (e.target.checked) state.hidden.delete(k.id); else state.hidden.add(k.id);
    applyFilters();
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
  const md = `[![View as a city](${base}badge.svg)](${base}?repo=${state.data.full})`;
  return el('div', { class: 'section' }, kicker('README badge'),
    el('img', { src: 'badge.svg', alt: 'View as a city badge', width: '150', height: '20', class: 'badge-img' }),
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
  const meta = [`★ ${info.stargazers_count.toLocaleString()}`, info.language, info.license && info.license.spdx_id !== 'NOASSERTION' ? info.license.spdx_id : null].filter(Boolean).join(' · ');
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
    divider(), startSection(),
    state.pkgs && state.pkgs.list.length ? [divider(), packagesSection()] : null,
    divider(), alertsSection(),
    divider(), colorKey(),
    divider(), historySection(),
    state.risk && state.risk.top.length ? [divider(), riskSection()] : null,
    divider(), healthSection(),
    divider(), scanSection(),
    divider(), reportSection(),
    divider(), badgeSection(),
    divider(), cacheNote());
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
      vul ? el('div', { class: 'alert alert-high' }, el('div', { class: 'alert-head' }, el('span', { class: 'level' }, 'Vulnerable'), 'Imports ' + [...new Set(vul)].join(', '))) : null,
      el('div', { class: 'grid2' },
        stat('Size', formatBytes(f.size)),
        el('div', { class: 'stat' }, el('span', { class: 'k' }, 'Language'),
          el('span', { class: 'v', style: 'display:flex;align-items:center;gap:6px' }, el('i', { class: 'swatch', style: `background:${cat.color}` }), cat.name)),
        stat('Depth', depth), stat('Rank', rank),
        pkg ? stat('Package', pkg.name, () => selectDir(d.dirByPath.get(pkg.path), true)) : null,
        state.history ? stat('Recent edits', h ? plural(h.edits, 'edit') : 'None') : null,
        state.history ? stat('Last change', h ? fmtDate(h.last) : 'Before ' + fmtDate(state.history.oldest)) : null,
        risk != null ? stat('Risk', String(Math.round(risk * 100))) : null),
      el('a', { class: 'btn wide', href: `https://github.com/${d.owner}/${d.repo}/blob/${encPath(d.ref)}/${encPath(f.path)}`, target: '_blank', rel: 'noopener' }, icon('ext'), 'Open on GitHub'),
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
      el('a', { class: 'btn wide', href: `https://github.com/${d.owner}/${d.repo}/tree/${encPath(d.ref)}/${encPath(dir.path)}`, target: '_blank', rel: 'noopener' }, icon('ext'), 'Open on GitHub'),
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
  v.showOutline(b.x, b.y, b.z, b.w, b.h, b.w);
  if (fly) v.focusBox(b.x, b.y, b.z, b.w, b.h, b.w);
  if (!state.deps || state.deps.path !== f.path) { state.deps = null; v.clearArcs(); readImports(f); }
  else drawArcs();
  renderPanel();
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
}
function clearSelection() {
  state.selected = null; state.deps = null;
  if (state.view) { state.view.hideOutline(); state.view.clearArcs(); }
  renderPanel();
}

const READABLE = new Set(['TypeScript', 'JavaScript', 'Python', 'Go', 'Rust', 'Java / Kotlin', 'C / C++', 'Other code', 'HTML', 'Styles', 'Docs']);
const canReadImports = (f) => READABLE.has(CATEGORIES[f.cat].name) && f.size > 0 && f.size < 512 * 1024;

async function readImports(f) {
  if (!canReadImports(f)) return;
  const id = ++state.depsId;
  const d = state.data;
  try {
    const text = await loadFile(d.info, d.sha, f.path);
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
  if (!d || !dp || !dp.targets.length) { state.view.clearArcs(); return; }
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
    try { const m = /^module\s+(\S+)/m.exec(await loadFile(d.info, d.sha, 'go.mod')); if (m) d.goModule = m[1]; } catch { /* optional */ }
  }
  const rootPkg = d.byPath.has('package.json') ? 'package.json' : null;
  if (rootPkg && d.files[d.byPath.get(rootPkg)].size < 512 * 1024) {
    try {
      const j = JSON.parse(await loadFile(d.info, d.sha, rootPkg));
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
  state.view.setRings(state.pkgs.list.map((p) => d.layout.plates[d.plateOf.get(d.dirByPath.get(p.path))]).filter(Boolean)
    .map((pl) => ({ x: pl.x, y: pl.y + PLATE_H, z: pl.z, w: pl.w, d: pl.d })));
}

async function ensureScan() {
  if (state.graph) return true;
  const d = state.data;
  if (!d || state.scanBusy) return false;
  if (!scanLimit(d.info)) { toast('Add a GitHub token to scan a private repo.'); return false; }
  state.scanBusy = true;
  renderPanel();
  progress('Scanning imports…');
  try {
    const g = await scanImports(d, (done, total) => progress(`Reading file ${done.toLocaleString()} of ${total.toLocaleString()}`));
    if (state.data !== d) return false;
    state.graph = g;
    if (state.health) state.vulnFiles = filesUsingVulnerable(g, state.health.vulnerable);
    return true;
  } catch (err) {
    toast(err instanceof UserError ? `${err.title}. ${err.message}` : 'Could not scan the imports.', 6000);
    if (!(err instanceof UserError)) console.error(err);
    return false;
  } finally {
    state.scanBusy = false;
    progress(null);
    if (state.data === d) { renderPanel(); if (state.colorMode === 'vulns') applyColors(); }
  }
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
  if (!state.data || !state.stops.length) return;
  if (state.tl) stopTimelapse();
  stopFly();
  state.tour = { i: 0 };
  if (state.tab !== 'details') setTab('details');
  $('tour-bar').hidden = false;
  $('stage').classList.add('touring');
  tourGo(i);
}
function tourGo(i) {
  const st = state.stops;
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
  if (!matches.length) {
    results.append(el('li', { class: 'empty', role: 'option', 'aria-disabled': 'true' }, 'No files match'));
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
  } else if (e.key === 'Enter') { e.preventDefault(); choose(Math.max(active, 0)); }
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
  const url = location.href;
  const title = state.data ? `${state.data.full} as a city` : 'Repo City';
  if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  copy(url, 'Link copied');
});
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
  closeToken();
  toast('Token saved on this device');
  if (!$('app').hidden && !$('error').hidden) route();
  else if (state.data && !state.selected) renderPanel();
});
$('token-remove').addEventListener('click', () => { store.del('rc-token'); closeToken(); toast('Token removed'); if (state.data && !state.selected) renderPanel(); });

// ================================================================ go
route();
