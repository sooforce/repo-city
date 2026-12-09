import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { buildTree, layoutCity, languageStats, demoEntries, formatBytes, CATEGORIES, PLATE_H } from './layout.js';

// ---------------------------------------------------------------- helpers
const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } },
};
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
function toast(msg) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3200);
}
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const encPath = (p) => p.split('/').map(encodeURIComponent).join('/');

// ---------------------------------------------------------------- theme
const THEMES = {
  dark: { bg: '#0B0C0E', plateLo: '#17191E', plateHi: '#2E3139', outline: '#FFFFFF', sky: '#FFFFFF', ground: '#8A8D94' },
  light: { bg: '#F7F7F8', plateLo: '#E6E7EA', plateHi: '#CDD0D6', outline: '#111214', sky: '#FFFFFF', ground: '#9A9DA4' },
};
const currentTheme = () => (document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark');
const views = new Set();
function setTheme(t, persist) {
  document.documentElement.setAttribute('data-theme', t);
  if (persist) store.set('rc-theme', t);
  views.forEach((v) => v.applyTheme(t));
}
window.matchMedia('(prefers-color-scheme: light)').addEventListener('change', (e) => {
  if (!store.get('rc-theme')) setTheme(e.matches ? 'light' : 'dark', false);
});
document.querySelectorAll('.theme-toggle').forEach((b) =>
  b.addEventListener('click', () => setTheme(currentTheme() === 'dark' ? 'light' : 'dark', true)));

// ---------------------------------------------------------------- 3D city view
class CityView {
  constructor(container, opts = {}) {
    this.container = container;
    this.opts = opts;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: !!opts.exportable });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const cv = this.renderer.domElement;
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', opts.label || 'Repository drawn as a 3D city');
    container.append(cv);

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 5000);
    this.controls = new OrbitControls(this.camera, cv);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.maxPolarAngle = Math.PI * 0.46;
    this.controls.screenSpacePanning = false;
    if (opts.autoRotate) { this.controls.autoRotate = true; this.controls.autoRotateSpeed = 0.5; }
    if (opts.noZoom) { this.controls.enableZoom = false; this.controls.enablePan = false; }

    // Light set so top faces read brightest, then the right face, then the left: crisp "clean blocks".
    // three.js lights are physically based, so intensities are scaled by PI.
    this.hemi = new THREE.HemisphereLight('#ffffff', '#8A8D94', 0.55 * Math.PI);
    this.sun = new THREE.DirectionalLight('#ffffff', 0.55 * Math.PI);
    this.sun.position.set(0.3, 0.45, 0.05);
    this.scene.add(this.hemi, this.sun);

    this.box = new THREE.BoxGeometry(1, 1, 1);
    this.box.translate(0.5, 0.5, 0.5); // origin at the min corner
    this.outline = new THREE.LineSegments(new THREE.EdgesGeometry(this.box), new THREE.LineBasicMaterial({ color: '#ffffff' }));
    this.outline.visible = false;
    this.scene.add(this.outline);

    this.raycaster = new THREE.Raycaster();
    this.tmpColor = new THREE.Color();
    this.hovered = -1;
    this.anim = null;
    this.running = true;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.applyTheme(currentTheme());
    this.resize();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
    views.add(this);
  }

  applyTheme(t) {
    const th = THEMES[t];
    this.theme = th;
    this.scene.background = new THREE.Color(th.bg);
    this.hemi.color.set(th.sky);
    this.hemi.groundColor.set(th.ground);
    this.outline.material.color.set(th.outline);
    if (this.plates) this.paintPlates();
  }

  setCity(layout) {
    this.clearCity();
    this.layout = layout;
    const B = layout.buildings, P = layout.plates;
    const m = new THREE.Matrix4();

    this.buildings = new THREE.InstancedMesh(this.box, new THREE.MeshLambertMaterial(), B.length);
    this.baseColors = B.map((b) => new THREE.Color(CATEGORIES[b.file.cat].color));
    B.forEach((b, i) => {
      m.makeScale(b.w, b.h, b.w); m.setPosition(b.x, b.y, b.z);
      this.buildings.setMatrixAt(i, m);
      this.buildings.setColorAt(i, this.baseColors[i]);
    });
    this.buildings.instanceMatrix.needsUpdate = true;
    this.buildings.computeBoundingSphere();

    this.plates = new THREE.InstancedMesh(this.box, new THREE.MeshLambertMaterial(), P.length);
    P.forEach((p, i) => {
      m.makeScale(p.w, PLATE_H, p.d); m.setPosition(p.x, p.y, p.z);
      this.plates.setMatrixAt(i, m);
    });
    this.plates.instanceMatrix.needsUpdate = true;
    this.paintPlates();
    this.plates.computeBoundingSphere();

    this.scene.add(this.plates, this.buildings);
    this.fit(true);
  }

  paintPlates() {
    const lo = new THREE.Color(this.theme.plateLo), hi = new THREE.Color(this.theme.plateHi);
    this.layout.plates.forEach((p, i) => {
      this.plates.setColorAt(i, this.tmpColor.copy(lo).lerp(hi, Math.min(p.dir.depth / 5, 1)));
    });
    this.plates.instanceColor.needsUpdate = true;
  }

  clearCity() {
    for (const k of ['buildings', 'plates']) {
      if (this[k]) { this.scene.remove(this[k]); this[k].material.dispose(); this[k].dispose(); this[k] = null; }
    }
    this.hovered = -1;
    this.outline.visible = false;
  }

  fit(instant) {
    const S = this.layout.size;
    const center = new THREE.Vector3(S / 2, 0, S / 2);
    const radius = (Math.SQRT2 * S) / 2 + this.layout.maxH * 0.35;
    const dist = (radius / Math.sin(THREE.MathUtils.degToRad(this.camera.fov / 2))) * (this.opts.tight ? 0.62 : 0.78);
    const dir = new THREE.Vector3(1, 0.95, 1.15).normalize();
    this.home = { target: center, pos: center.clone().addScaledVector(dir, dist) };
    this.camera.near = Math.max(0.05, dist / 2000);
    this.camera.far = dist * 12;
    this.camera.updateProjectionMatrix();
    this.controls.maxDistance = dist * 2.5;
    this.controls.minDistance = Math.min(2, dist / 10);
    if (instant) {
      this.camera.position.copy(this.home.pos);
      this.controls.target.copy(this.home.target);
      this.controls.update();
    } else this.flyTo(this.home.target, this.home.pos);
  }

  flyTo(target, pos, dur = 700) {
    this.anim = {
      t0: performance.now(), dur,
      fromT: this.controls.target.clone(), toT: target.clone(),
      fromP: this.camera.position.clone(), toP: pos.clone(),
    };
  }

  focusBox(x, y, z, w, h, d) {
    const target = new THREE.Vector3(x + w / 2, y + h / 2, z + d / 2);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const dist = Math.max(h * 2.2, Math.max(w, d) * 3, this.layout.size * 0.45, 8);
    this.flyTo(target, target.clone().addScaledVector(dir, dist));
  }

  zoom(f) {
    const off = this.camera.position.clone().sub(this.controls.target).multiplyScalar(f);
    const len = THREE.MathUtils.clamp(off.length(), this.controls.minDistance, this.controls.maxDistance);
    off.setLength(len);
    this.flyTo(this.controls.target, this.controls.target.clone().add(off), 300);
  }

  showOutline(x, y, z, w, h, d) {
    const e = 0.03;
    this.outline.position.set(x - e, y - e, z - e);
    this.outline.scale.set(w + 2 * e, h + 2 * e, d + 2 * e);
    this.outline.visible = true;
  }
  hideOutline() { this.outline.visible = false; }

  setHover(i) {
    if (i === this.hovered || !this.buildings) return;
    if (this.hovered >= 0) this.buildings.setColorAt(this.hovered, this.baseColors[this.hovered]);
    this.hovered = i;
    if (i >= 0) this.buildings.setColorAt(i, this.tmpColor.copy(this.baseColors[i]).lerp(new THREE.Color('#ffffff'), 0.35));
    this.buildings.instanceColor.needsUpdate = true;
  }

  pick(clientX, clientY) {
    if (!this.buildings) return null;
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects([this.buildings, this.plates], false);
    if (!hits.length) return null;
    const h = hits[0];
    return h.object === this.buildings ? { kind: 'file', index: h.instanceId } : { kind: 'dir', index: h.instanceId };
  }

  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  loop(now) {
    if (!this.running) return;
    requestAnimationFrame(this.loop);
    if (this.anim) {
      const a = this.anim;
      const k = Math.min(1, (now - a.t0) / a.dur);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.controls.target.lerpVectors(a.fromT, a.toT, e);
      this.camera.position.lerpVectors(a.fromP, a.toP, e);
      if (k >= 1) this.anim = null;
    }
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  exportPNG(caption, filename) {
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    const s = Math.max(1, src.width / 1400);
    g.font = `500 ${Math.round(13 * s)}px "JetBrains Mono", monospace`;
    g.fillStyle = currentTheme() === 'dark' ? 'rgba(237,238,240,.75)' : 'rgba(17,18,20,.7)';
    g.textBaseline = 'bottom';
    g.fillText(caption, Math.round(20 * s), c.height - Math.round(18 * s));
    c.toBlob((blob) => {
      if (!blob) { toast('Could not create the image.'); return; }
      const a = el('a', { href: URL.createObjectURL(blob), download: filename });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, 'image/png');
  }

  dispose() {
    this.running = false;
    this.ro.disconnect();
    this.clearCity();
    this.controls.dispose();
    this.box.dispose();
    this.outline.geometry.dispose();
    this.outline.material.dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
    views.delete(this);
  }
}

function webglOK() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}

// ---------------------------------------------------------------- GitHub
class UserError extends Error {
  constructor(title, msg) { super(msg); this.title = title; }
}
async function gh(path) {
  const headers = { Accept: 'application/vnd.github+json' };
  const token = store.get('rc-token');
  if (token) headers.Authorization = 'Bearer ' + token;
  let res;
  try { res = await fetch('https://api.github.com' + path, { headers }); }
  catch { throw new UserError('Could not reach GitHub', 'Check your connection and try again.'); }
  if (res.ok) return res.json();
  const remaining = res.headers.get('x-ratelimit-remaining');
  if ((res.status === 403 || res.status === 429) && remaining === '0') {
    const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000;
    const when = reset ? ` It resets at ${new Date(reset).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.` : '';
    throw new UserError('GitHub rate limit reached', `Without a token GitHub allows 60 requests an hour.${when} Add a token to keep exploring.`);
  }
  if (res.status === 401) throw new UserError('Token not accepted', 'GitHub rejected the saved token. Replace or remove it.');
  if (res.status === 404) throw new UserError('Repository not found', token
    ? 'Check the name and branch. If it is private, make sure your token can read it.'
    : 'Check the name. If the repository is private, add a GitHub token.');
  throw new UserError('GitHub returned an error', `Status ${res.status}. Please try again in a moment.`);
}

export function parseRepo(input) {
  let s = String(input || '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/^github\.com\//i, '');
  s = s.replace(/[?#].*$/, '');
  const parts = s.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[0], repo = parts[1].replace(/\.git$/i, '');
  if (!/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return null;
  const ref = parts[2] === 'tree' && parts.length > 3 ? parts.slice(3).join('/') : null;
  return { owner, repo, ref };
}

// ---------------------------------------------------------------- state + routing
const state = { view: null, demo: null, data: null, selected: null, loadId: 0 };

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
  $('app').hidden = true;
  $('landing').hidden = false;
  document.title = 'Repo City — see any codebase as a city';
  if (state.view) { state.view.dispose(); state.view = null; }
  state.data = null;
  if (!state.demo && webglOK()) {
    state.demo = new CityView($('demo'), { autoRotate: true, noZoom: true, tight: true, label: 'Demo repository drawn as a 3D city' });
    const root = buildTree(demoEntries());
    state.demo.setCity(layoutCity(root));
    const legend = $('demo-legend');
    legend.replaceChildren(...languageStats(root).map((s) => el('span', {}, el('i', { class: 'swatch', style: `background:${s.color}` }), s.name)));
  }
}

function showApp(parsed) {
  $('landing').hidden = true;
  $('app').hidden = false;
  if (state.demo) { state.demo.dispose(); state.demo = null; }
  if (!webglOK()) { showError(new UserError('3D is not available', 'This browser or device has WebGL turned off, so the city cannot be drawn.')); return; }
  if (!state.view) {
    state.view = new CityView($('city'), { exportable: true });
    bindStage();
  }
  load(parsed);
}

// ---------------------------------------------------------------- loading a repo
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

async function load(parsed) {
  const id = ++state.loadId;
  $('error').hidden = true;
  $('panel').replaceChildren();
  $('stats').replaceChildren();
  $('repo-name').textContent = `${parsed.owner}/${parsed.repo}`;
  $('repo-name').href = `https://github.com/${parsed.owner}/${parsed.repo}`;
  $('repo-ref').textContent = parsed.ref || '…';
  document.title = `${parsed.owner}/${parsed.repo} · Repo City`;
  state.view.clearCity();
  state.selected = null;
  closeResults();
  setLoading(`Reading ${parsed.owner}/${parsed.repo}…`);
  try {
    const info = await gh(`/repos/${parsed.owner}/${parsed.repo}`);
    if (id !== state.loadId) return;
    const ref = parsed.ref || info.default_branch;
    setLoading('Fetching the file list…');
    const tree = await gh(`/repos/${info.owner.login}/${info.name}/git/trees/${encPath(ref)}?recursive=1`);
    if (id !== state.loadId) return;
    setLoading('Building the city…');
    await new Promise((r) => setTimeout(r, 16));
    const root = buildTree(tree.tree || []);
    if (!root.count) throw new UserError('Nothing to draw', 'This repository has no files on that branch.');
    const layout = layoutCity(root);
    const files = layout.buildings.map((b) => b.file);
    const indexOf = new Map(files.map((f, i) => [f, i]));
    const plateOf = new Map(layout.plates.map((p, i) => [p.dir, i]));
    state.data = { info, ref, owner: info.owner.login, repo: info.name, full: info.full_name, root, layout, files, indexOf, plateOf, langs: languageStats(root) };
    $('repo-name').textContent = info.full_name;
    $('repo-name').href = info.html_url;
    $('repo-ref').textContent = ref;
    document.title = `${info.full_name} · Repo City`;
    state.view.renderer.domElement.setAttribute('aria-label', `${info.full_name} drawn as a 3D city with ${plural(root.count, 'file')}`);
    state.view.setCity(layout);
    renderStats();
    renderSummary();
    setLoading(null);
    if (tree.truncated) toast('Very large repo: GitHub sent only part of the file list, so some files are missing.');
  } catch (err) {
    if (id === state.loadId) showError(err);
  }
}

// ---------------------------------------------------------------- panel
function stat(k, v, onClick) {
  return el('div', { class: 'stat' }, el('span', { class: 'k' }, k),
    onClick ? el('button', { type: 'button', class: 'v', onclick: onClick, title: v }, v) : el('span', { class: 'v', title: v }, v));
}
function langBars(list) {
  return el('div', { class: 'section' }, el('div', { class: 'kicker' }, 'Languages by size'),
    list.map((s) => el('div', { class: 'bar-row' },
      el('div', { class: 'bar-head' }, el('span', {}, el('i', { class: 'swatch', style: `background:${s.color}` }), s.name), el('span', {}, s.pct < 1 ? '<1%' : Math.round(s.pct) + '%')),
      el('div', { class: 'bar' }, el('i', { style: `width:${Math.max(s.pct, 1)}%;background:${s.color}` })))));
}
const howTo = () => el('div', { class: 'section' }, el('div', { class: 'kicker' }, 'How to read it'),
  el('p', { class: 'hint' }, 'Height = file size. Color = language. Each raised plate is a folder; deeper folders sit higher.'));

function renderStats() {
  const d = state.data;
  $('stats').replaceChildren(el('span', {}, plural(d.root.count, 'file')), el('span', {}, plural(d.root.folderCount, 'folder')), el('span', {}, formatBytes(d.root.size)));
}

function renderSummary() {
  const d = state.data, info = d.info;
  const meta = [`★ ${info.stargazers_count.toLocaleString()}`, info.language, info.license && info.license.spdx_id !== 'NOASSERTION' ? info.license.spdx_id : null].filter(Boolean).join(' · ');
  $('panel').replaceChildren(
    el('div', { class: 'section' },
      el('div', { class: 'kicker' }, 'Repository'),
      el('h2', { class: 'title' }, info.full_name),
      info.description ? el('p', { class: 'desc' }, info.description) : null,
      el('div', { class: 'path' }, meta),
      el('div', { class: 'grid2' },
        stat('Files', d.root.count.toLocaleString()), stat('Folders', d.root.folderCount.toLocaleString()),
        stat('Total size', formatBytes(d.root.size)),
        d.root.largest ? stat('Largest file', d.root.largest.name, () => selectFile(d.indexOf.get(d.root.largest), true)) : null),
      el('p', { class: 'hint' }, 'Click a building to inspect a file, or a plate to inspect a folder.')),
    el('div', { class: 'divider' }),
    langBars(d.langs),
    el('div', { class: 'divider' }),
    howTo());
}

function closeBtn() {
  return el('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Back to repository overview', onclick: clearSelection }, icon('close'));
}

function renderFile(f) {
  const d = state.data;
  const n = f.dir.files.length;
  const rank = n === 1 ? 'Only file here' : f.rank === 1 ? 'Largest in folder' : `#${f.rank} of ${n} here`;
  const depth = f.depth === 0 ? 'Repo root' : plural(f.depth, 'folder') + ' deep';
  const cat = CATEGORIES[f.cat];
  $('panel').replaceChildren(
    el('div', { class: 'section' },
      el('div', { class: 'kicker' }, 'Selected file', closeBtn()),
      el('div', {}, el('h2', { class: 'title' }, f.name), el('div', { class: 'path' }, f.path)),
      el('div', { class: 'grid2' },
        stat('Size', formatBytes(f.size)),
        el('div', { class: 'stat' }, el('span', { class: 'k' }, 'Language'),
          el('span', { class: 'v', style: 'display:flex;align-items:center;gap:6px' }, el('i', { class: 'swatch', style: `background:${cat.color}` }), cat.name)),
        stat('Depth', depth), stat('Rank', rank)),
      el('a', { class: 'btn wide', href: `https://github.com/${d.owner}/${d.repo}/blob/${encPath(d.ref)}/${encPath(f.path)}`, target: '_blank', rel: 'noopener' }, icon('ext'), 'Open on GitHub'),
      f.dir.path ? el('button', { type: 'button', class: 'btn wide', onclick: () => selectDir(f.dir, true) }, icon('folder'), 'Show its folder') : null),
    el('div', { class: 'divider' }),
    langBars(d.langs));
}

function renderDir(dir) {
  const d = state.data;
  const subs = dir.dirs.size;
  $('panel').replaceChildren(
    el('div', { class: 'section' },
      el('div', { class: 'kicker' }, 'Selected folder', closeBtn()),
      el('div', {}, el('h2', { class: 'title' }, dir.name + '/'), el('div', { class: 'path' }, dir.path + '/')),
      el('div', { class: 'grid2' },
        stat('Files', dir.count.toLocaleString()), stat('Subfolders', subs.toLocaleString()),
        stat('Size', formatBytes(dir.size)),
        dir.largest ? stat('Largest file', dir.largest.name, () => selectFile(d.indexOf.get(dir.largest), true)) : null),
      el('a', { class: 'btn wide', href: `https://github.com/${d.owner}/${d.repo}/tree/${encPath(d.ref)}/${encPath(dir.path)}`, target: '_blank', rel: 'noopener' }, icon('ext'), 'Open on GitHub'),
      dir.parent && dir.parent.path ? el('button', { type: 'button', class: 'btn wide', onclick: () => selectDir(dir.parent, true) }, icon('folder'), 'Up to ' + dir.parent.name + '/') : null),
    el('div', { class: 'divider' }),
    howTo());
}

// ---------------------------------------------------------------- selection
function selectFile(i, fly) {
  const d = state.data, v = state.view;
  if (!d || i == null) return;
  const b = d.layout.buildings[i];
  state.selected = { kind: 'file', index: i };
  v.showOutline(b.x, b.y, b.z, b.w, b.h, b.w);
  if (fly) v.focusBox(b.x, b.y, b.z, b.w, b.h, b.w);
  renderFile(b.file);
}
function selectDir(dir, fly) {
  const d = state.data, v = state.view;
  if (!d) return;
  if (!dir.path) { clearSelection(); return; }
  const p = d.layout.plates[d.plateOf.get(dir)];
  state.selected = { kind: 'dir', dir };
  v.showOutline(p.x, p.y, p.z, p.w, PLATE_H, p.d);
  if (fly) v.focusBox(p.x, p.y, p.z, p.w, PLATE_H, p.d);
  renderDir(dir);
}
function clearSelection() {
  state.selected = null;
  if (state.view) state.view.hideOutline();
  if (state.data) renderSummary();
}

// ---------------------------------------------------------------- stage interaction
function bindStage() {
  const v = state.view, cv = v.renderer.domElement, tip = $('tip'), stage = $('stage');
  let down = null, pending = null, raf = 0;

  const hover = () => {
    raf = 0;
    if (!pending || !state.data) return;
    const { x, y } = pending;
    const hit = v.pick(x, y);
    if (!hit) { v.setHover(-1); tip.hidden = true; cv.style.cursor = ''; return; }
    const r = stage.getBoundingClientRect();
    if (hit.kind === 'file') {
      const f = state.data.files[hit.index];
      v.setHover(hit.index);
      $('tip-title').textContent = f.path;
      $('tip-sub').textContent = `${CATEGORIES[f.cat].name} · ${formatBytes(f.size)}`;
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
    if (e.pointerType !== 'mouse' || e.buttons) { tip.hidden = true; return; }
    pending = { x: e.clientX, y: e.clientY };
    if (!raf) raf = requestAnimationFrame(hover);
  });
  cv.addEventListener('pointerleave', () => { tip.hidden = true; v.setHover(-1); pending = null; });
  cv.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY }; v.anim = null; });
  cv.addEventListener('pointerup', (e) => {
    if (!down || !state.data) return;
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
  $('zoom-reset').addEventListener('click', () => { if (state.data) v.fit(false); });
}

// ---------------------------------------------------------------- search
const search = $('search'), results = $('results');
let matches = [], active = -1;

function runSearch() {
  const q = search.value.trim().toLowerCase();
  if (!q || !state.data) { closeResults(); return; }
  const scored = [];
  for (let i = 0; i < state.data.files.length; i++) {
    const f = state.data.files[i];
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
      }, el('span', { class: 'r-name' }, el('i', { class: 'swatch', style: `background:${CATEGORIES[f.cat].color}` }), f.name), el('span', { class: 'r-path' }, f.path)));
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
  if ($('app').hidden) return;
  const typing = /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) { e.preventDefault(); search.focus(); search.select(); }
  else if (e.key === '/' && !typing) { e.preventDefault(); search.focus(); }
  else if (e.key === 'Escape' && !typing && $('token-modal').hidden) clearSelection();
});

// ---------------------------------------------------------------- share + export
$('share-btn').addEventListener('click', async () => {
  const url = location.href;
  const title = state.data ? `${state.data.full} as a city` : 'Repo City';
  if (navigator.share && window.matchMedia('(pointer: coarse)').matches) {
    try { await navigator.share({ title, url }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  try { await navigator.clipboard.writeText(url); toast('Link copied'); }
  catch { toast(url); }
});
$('export-btn').addEventListener('click', () => {
  if (!state.data) return;
  state.view.exportPNG(`${state.data.full} · Repo City`, `${state.data.owner}-${state.data.repo}-city.png`);
});

// ---------------------------------------------------------------- landing form
$('repo-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const parsed = parseRepo($('repo-input').value);
  const err = $('form-error');
  if (!parsed) { err.textContent = 'Enter a repository like owner/name or paste its GitHub link.'; err.hidden = false; $('repo-input').focus(); return; }
  err.hidden = true;
  navigate(parsed);
});
document.querySelectorAll('.chip[data-repo]').forEach((b) => b.addEventListener('click', () => navigate(parseRepo(b.dataset.repo))));

// ---------------------------------------------------------------- token dialog
const modal = $('token-modal');
let lastFocus = null;
function openToken() {
  lastFocus = document.activeElement;
  const has = !!store.get('rc-token');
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
});
$('token-remove').addEventListener('click', () => { store.del('rc-token'); closeToken(); toast('Token removed'); });

// ---------------------------------------------------------------- go
route();
