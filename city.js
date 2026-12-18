// Repo City — the 3D view: buildings, plates, highlights, import arcs, night mode and fly mode.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PLATE_H } from './layout.js';

export const THEMES = {
  dark: { bg: '#0B0C0E', plateLo: '#17191E', plateHi: '#2E3139', outline: '#FFFFFF', arc: '#7AA2FF', sky: '#FFFFFF', ground: '#8A8D94' },
  light: { bg: '#F7F7F8', plateLo: '#E6E7EA', plateHi: '#CDD0D6', outline: '#111214', arc: '#2F5BEA', sky: '#FFFFFF', ground: '#9A9DA4' },
  night: { bg: '#05060A', plateLo: '#0E1016', plateHi: '#1C1F28', outline: '#FFFFFF', arc: '#FFC46B', sky: '#9DB4FF', ground: '#1A1D26' },
};
const DAY_LIGHT = { hemi: 0.55 * Math.PI, sun: 0.55 * Math.PI };
const NIGHT_LIGHT = { hemi: 0.16 * Math.PI, sun: 0.06 * Math.PI };

export function webglOK() {
  try { const c = document.createElement('canvas'); return !!(c.getContext('webgl2') || c.getContext('webgl')); } catch { return false; }
}

// Lambert material with lit windows drawn on walls when uNight > 0.
function buildingMaterial(nightU) {
  const mat = new THREE.MeshLambertMaterial();
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNight = nightU;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;\nvarying vec3 vWNorm;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 rcW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          rcW = instanceMatrix * rcW;
        #endif
        rcW = modelMatrix * rcW;
        vWPos = rcW.xyz;
        vWNorm = normalize(mat3(modelMatrix) * objectNormal);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uNight;\nvarying vec3 vWPos;\nvarying vec3 vWNorm;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        if (uNight > 0.0 && abs(vWNorm.y) < 0.5) {
          bool sx = abs(vWNorm.x) > 0.5;
          float u = sx ? vWPos.z : vWPos.x;
          float other = sx ? vWPos.x : vWPos.z;
          vec2 g = vec2(u / 0.15, (vWPos.y - 0.2) / 0.22);
          vec2 id = floor(g);
          vec2 f = fract(g);
          float win = step(0.22, f.x) * step(f.x, 0.78) * step(0.3, f.y) * step(f.y, 0.75) * step(0.0, g.y);
          float h = fract(sin(dot(vec3(id, floor(other * 9.0)), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
          float lit = step(0.6, h);
          vec3 warm = mix(vec3(1.0, 0.78, 0.45), vec3(0.62, 0.78, 1.0), step(0.93, h));
          totalEmissiveRadiance += warm * win * lit * uNight * (0.75 + 0.35 * fract(h * 7.0));
        }`);
  };
  return mat;
}

export class CityView {
  constructor(container, opts = {}) {
    this.container = container;
    this.opts = opts;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: !!opts.exportable });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    const cv = this.renderer.domElement;
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', opts.label || 'Repository drawn as a 3D city');
    cv.tabIndex = 0;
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

    // three.js lights are physically based, so intensities are scaled by PI.
    this.hemi = new THREE.HemisphereLight('#ffffff', '#8A8D94', DAY_LIGHT.hemi);
    this.sun = new THREE.DirectionalLight('#ffffff', DAY_LIGHT.sun);
    this.sun.position.set(0.3, 0.45, 0.05);
    this.scene.add(this.hemi, this.sun);

    this.box = new THREE.BoxGeometry(1, 1, 1);
    this.box.translate(0.5, 0.5, 0.5); // origin at the min corner
    this.outline = new THREE.LineSegments(new THREE.EdgesGeometry(this.box), new THREE.LineBasicMaterial({ color: '#ffffff' }));
    this.outline.visible = false;
    this.arcs = new THREE.Group();
    this.rings = null;
    this.scene.add(this.outline, this.arcs);

    this.nightU = { value: 0 };
    this.night = false;
    this.uiTheme = opts.theme || 'dark';
    this.raycaster = new THREE.Raycaster();
    this.tmpColor = new THREE.Color();
    this.white = new THREE.Color('#ffffff');
    this.hovered = -1;
    this.anim = null;
    this.fly = null;
    this.keys = new Set();
    this.last = performance.now();
    this.dirty = true;
    this.lod = 0;
    this.lodMask = null;
    this.markers = new THREE.Group();
    this.scene.add(this.markers);
    this.controls.addEventListener('change', () => { this.dirty = true; });
    this.controls.addEventListener('end', () => { if (this.onSettle) setTimeout(() => this.onSettle && this.onSettle(), 400); });
    this.running = true;
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.applyTheme(this.uiTheme);
    this.resize();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  // ---------- look ----------
  get theme() { return THEMES[this.night ? 'night' : this.uiTheme]; }

  applyTheme(t) {
    this.uiTheme = t;
    const th = this.theme;
    this.scene.background = new THREE.Color(th.bg);
    this.hemi.color.set(th.sky);
    this.hemi.groundColor.set(th.ground);
    const l = this.night ? NIGHT_LIGHT : DAY_LIGHT;
    this.hemi.intensity = l.hemi;
    this.sun.intensity = l.sun;
    this.outline.material.color.set(th.outline);
    this.arcs.children.forEach((m) => { if (!m.material.userData.fixed) m.material.color.set(th.arc); });
    this.markers.children.forEach((m) => { if (m.userData.themed) m.material.color.set(th.outline); });
    this.dirty = true;
    if (this.rings) this.rings.material.color.set(th.arc);
    if (this.plates) this.paintPlates();
  }

  setNight(on) {
    this.dirty = true;
    this.night = !!on;
    this.nightU.value = this.night ? 1 : 0;
    this.applyTheme(this.uiTheme);
  }

  // ---------- content ----------
  setCity(layout, { keepCamera = false } = {}) {
    this.clearCity();
    this.layout = layout;
    const B = layout.buildings, P = layout.plates;
    this.buildings = new THREE.InstancedMesh(this.box, buildingMaterial(this.nightU), B.length);
    this.plates = new THREE.InstancedMesh(this.box, new THREE.MeshLambertMaterial(), P.length);
    this.colors = B.map(() => new THREE.Color('#888888'));
    this.visible = null;
    // Level of detail: in very large cities, tiny buildings are hidden when the camera is far away.
    this.lod = 0; this.lodMask = null; this.keep = -1;
    this.lodCuts = null;
    if (B.length > 6000) {
      const hs = B.map((b) => b.h).sort((a, b) => a - b);
      this.lodCuts = [0, hs[Math.floor(hs.length * 0.3)], hs[Math.floor(hs.length * 0.55)]];
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.25));
    } else this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.heights = null;
    this.plateVisible = null;
    this.updateBuildings();
    this.updatePlates();
    this.paintPlates();
    this.scene.add(this.plates, this.buildings);
    this.fit(true, keepCamera);
  }

  // colors: array of hex strings, one per building
  setColors(colors) {
    this.dirty = true;
    if (!this.buildings) return;
    colors.forEach((c, i) => this.colors[i].set(c));
    for (let i = 0; i < colors.length; i++) {
      this.buildings.setColorAt(i, i === this.hovered ? this.tmpColor.copy(this.colors[i]).lerp(this.white, 0.35) : this.colors[i]);
    }
    this.buildings.instanceColor.needsUpdate = true;
  }

  // visible: Uint8Array or null; heights: Float32Array or null (time-lapse)
  setVisibility(visible, heights, plateVisible) {
    this.dirty = true;
    this.visible = visible || null;
    this.heights = heights || null;
    this.plateVisible = plateVisible || null;
    this.updateBuildings();
    this.updatePlates();
  }

  updateBuildings(skipBounds) {
    const m = new THREE.Matrix4();
    this.layout.buildings.forEach((b, i) => {
      const h = this.heights ? this.heights[i] : b.h;
      if ((this.visible && !this.visible[i]) || (this.lodMask && !this.lodMask[i] && i !== this.keep) || h < 0.01) m.makeScale(0, 0, 0);
      else { m.makeScale(b.w, h, b.w); m.setPosition(b.x, b.y, b.z); }
      this.buildings.setMatrixAt(i, m);
    });
    this.buildings.instanceMatrix.needsUpdate = true;
    this.dirty = true;
    if (!skipBounds) this.buildings.computeBoundingSphere();
  }

  updatePlates() {
    const m = new THREE.Matrix4();
    this.layout.plates.forEach((p, i) => {
      if (this.plateVisible && !this.plateVisible[i]) m.makeScale(0, 0, 0);
      else { m.makeScale(p.w, PLATE_H, p.d); m.setPosition(p.x, p.y, p.z); }
      this.plates.setMatrixAt(i, m);
    });
    this.plates.instanceMatrix.needsUpdate = true;
    this.plates.computeBoundingSphere();
    this.dirty = true;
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
    this.clearArcs();
    this.clearRings();
    this.setMarkers([]);
    this.hovered = -1;
    this.outline.visible = false;
  }

  // ---------- camera ----------
  fit(instant, keepCamera) {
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
    if (keepCamera) return;
    if (instant) {
      this.camera.position.copy(this.home.pos);
      this.controls.target.copy(this.home.target);
      this.controls.update();
    } else this.flyTo(this.home.target, this.home.pos);
  }

  getPose() {
    const p = this.camera.position, t = this.controls.target;
    return [p.x, p.y, p.z, t.x, t.y, t.z].map((v) => Math.round(v * 100) / 100);
  }
  setPose(a, animate = true) {
    if (!Array.isArray(a) || a.length !== 6 || !a.every(Number.isFinite)) return;
    const pos = new THREE.Vector3(a[0], a[1], a[2]), target = new THREE.Vector3(a[3], a[4], a[5]);
    if (animate) this.flyTo(target, pos);
    else { this.camera.position.copy(pos); this.controls.target.copy(target); this.controls.update(); this.dirty = true; }
  }

  flyTo(target, pos, dur = 700) {
    this.anim = { t0: performance.now(), dur, fromT: this.controls.target.clone(), toT: target.clone(), fromP: this.camera.position.clone(), toP: pos.clone() };
  }

  focusBox(x, y, z, w, h, d) {
    if (this.fly) return;
    const target = new THREE.Vector3(x + w / 2, y + h / 2, z + d / 2);
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    const dist = Math.max(h * 2.5, Math.max(w, d) * 3, this.layout.size * 0.7, 12);
    this.flyTo(target, target.clone().addScaledVector(dir, dist));
  }

  zoom(f) {
    if (this.fly) return;
    const off = this.camera.position.clone().sub(this.controls.target).multiplyScalar(f);
    off.setLength(THREE.MathUtils.clamp(off.length(), this.controls.minDistance, this.controls.maxDistance));
    this.flyTo(this.controls.target, this.controls.target.clone().add(off), 300);
  }

  // ---------- highlights ----------
  showOutline(x, y, z, w, h, d) {
    this.dirty = true;
    const e = 0.03;
    this.outline.position.set(x - e, y - e, z - e);
    this.outline.scale.set(w + 2 * e, h + 2 * e, d + 2 * e);
    this.outline.visible = true;
  }
  hideOutline() { this.dirty = true; this.outline.visible = false; }

  setHover(i) {
    this.dirty = true;
    if (i === this.hovered || !this.buildings) return;
    if (this.hovered >= 0) this.buildings.setColorAt(this.hovered, this.colors[this.hovered]);
    this.hovered = i;
    if (i >= 0) this.buildings.setColorAt(i, this.tmpColor.copy(this.colors[i]).lerp(this.white, 0.35));
    this.buildings.instanceColor.needsUpdate = true;
  }

  // arcs: [{ from: [x,y,z], to: [x,y,z] }]
  setArcs(list) {
    this.dirty = true;
    this.clearArcs();
    const r = THREE.MathUtils.clamp(this.layout.size * 0.0022, 0.03, 0.22);
    const mats = new Map();
    const matFor = (c) => { const k = c || 'theme'; if (!mats.has(k)) { const m = new THREE.MeshBasicMaterial({ color: c || this.theme.arc, transparent: true, opacity: 0.92 }); m.userData.fixed = !!c; mats.set(k, m); } return mats.get(k); };
    for (const { from, to, color } of list) {
      const mat = matFor(color);
      const a = new THREE.Vector3(...from), b = new THREE.Vector3(...to);
      const lift = Math.max(a.y, b.y) + a.distanceTo(b) * 0.45 + 1;
      const mid = a.clone().lerp(b, 0.5).setY(lift);
      const curve = new THREE.QuadraticBezierCurve3(a, mid, b);
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, r, 6, false), mat);
      const dot = new THREE.Mesh(new THREE.SphereGeometry(r * 2.4, 12, 8), mat);
      dot.position.copy(b);
      this.arcs.add(tube, dot);
    }
  }
  // Outlines around package neighbourhoods (monorepos). rects: [{ x, y, z, w, d }]
  setRings(rects) {
    this.dirty = true;
    this.clearRings();
    if (!rects.length) return;
    const pts = [];
    for (const r of rects) {
      const y = r.y + 0.02, a = [r.x, y, r.z], b = [r.x + r.w, y, r.z], c = [r.x + r.w, y, r.z + r.d], d = [r.x, y, r.z + r.d];
      pts.push(...a, ...b, ...b, ...c, ...c, ...d, ...d, ...a);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.rings = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: this.theme.arc, transparent: true, opacity: 0.9 }));
    this.scene.add(this.rings);
  }
  clearRings() {
    if (!this.rings) return;
    this.scene.remove(this.rings);
    this.rings.geometry.dispose(); this.rings.material.dispose();
    this.rings = null;
  }
  // Pins: small markers floating above buildings. list: [{ x, y, z, color }]
  setMarkers(list) {
    for (const m of this.markers.children) { m.geometry.dispose(); m.material.dispose(); }
    this.markers.clear();
    if (!list.length || !this.layout) { this.dirty = true; return; }
    const r = THREE.MathUtils.clamp(this.layout.size * 0.006, 0.12, 0.6);
    for (const p of list) {
      const mat = new THREE.MeshBasicMaterial({ color: p.color || this.theme.outline });
      mat.userData = {};
      const pin = new THREE.Mesh(new THREE.ConeGeometry(r, r * 2.4, 4), mat);
      pin.rotation.x = Math.PI;
      pin.position.set(p.x, p.y + r * 2.2, p.z);
      pin.userData.themed = !p.color;
      this.markers.add(pin);
    }
    this.dirty = true;
  }

  // Screen position (CSS pixels) of the top centre of each visible building.
  screenPositions() {
    const out = [];
    const v = new THREE.Vector3();
    const w = this.container.clientWidth, h = this.container.clientHeight;
    this.layout.buildings.forEach((b, i) => {
      if ((this.visible && !this.visible[i]) || (this.heights && this.heights[i] < 0.01)) return;
      v.set(b.x + b.w / 2, b.y + b.h, b.z + b.w / 2).project(this.camera);
      if (v.z > 1 || v.x < -1.1 || v.x > 1.1 || v.y < -1.1 || v.y > 1.1) return;
      out.push({ i, x: (v.x + 1) / 2 * w, y: (1 - v.y) / 2 * h });
    });
    return out;
  }

  updateLod() {
    if (!this.lodCuts || this.heights || !this.buildings) return;
    const ratio = this.camera.position.distanceTo(this.controls.target) / this.layout.size;
    const level = ratio > 1.05 ? 2 : ratio > 0.65 ? 1 : 0;
    if (level === this.lod) return;
    this.lod = level;
    const cut = this.lodCuts[level];
    this.lodMask = level ? Uint8Array.from(this.layout.buildings, (b) => (b.h >= cut ? 1 : 0)) : null;
    this.updateBuildings(true);
  }

  clearArcs() {
    const mats = new Set();
    for (const m of this.arcs.children) { m.geometry.dispose(); mats.add(m.material); }
    mats.forEach((m) => m.dispose());
    this.arcs.clear();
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

  // ---------- fly mode ----------
  startFly() {
    if (this.fly || !this.layout) return;
    const S = this.layout.size;
    this.saved = { pos: this.camera.position.clone(), target: this.controls.target.clone() };
    this.controls.enabled = false;
    this.anim = null;
    const eye = Math.max(0.9, this.layout.maxH * 0.12);
    this.camera.position.set(S / 2, eye, S + Math.max(2, S * 0.08));
    this.fly = { yaw: 0, pitch: -0.08, speed: Math.max(4, S * 0.18), eye };
    this.camera.near = 0.02;
    this.camera.updateProjectionMatrix();
    this.applyLook();
  }
  stopFly() {
    if (!this.fly) return;
    this.fly = null;
    this.keys.clear();
    this.camera.near = Math.max(0.05, this.camera.far / 24000);
    this.camera.updateProjectionMatrix();
    this.controls.enabled = true;
    this.flyTo(this.saved.target, this.saved.pos, 600);
  }
  look(dx, dy) {
    if (!this.fly) return;
    this.fly.yaw -= dx * 0.0042;
    this.fly.pitch = THREE.MathUtils.clamp(this.fly.pitch - dy * 0.0042, -1.4, 1.4);
    this.applyLook();
  }
  applyLook() {
    this.dirty = true;
    this.camera.rotation.set(this.fly.pitch, this.fly.yaw, 0, 'YXZ');
  }
  stepFly(dt) {
    const k = this.keys, f = this.fly;
    let fwd = 0, side = 0, up = 0;
    if (k.has('w') || k.has('arrowup') || k.has('fwd')) fwd += 1;
    if (k.has('s') || k.has('arrowdown') || k.has('back')) fwd -= 1;
    if (k.has('d') || k.has('arrowright')) side += 1;
    if (k.has('a') || k.has('arrowleft')) side -= 1;
    if (k.has('e') || k.has(' ')) up += 1;
    if (k.has('q') || k.has('c')) up -= 1;
    if (!fwd && !side && !up) return false;
    const sp = f.speed * (k.has('shift') ? 2.5 : 1) * dt;
    const dir = new THREE.Vector3();
    this.camera.getWorldDirection(dir);
    const right = new THREE.Vector3().crossVectors(dir, this.camera.up).normalize();
    this.camera.position.addScaledVector(dir, fwd * sp).addScaledVector(right, side * sp);
    this.camera.position.y = Math.max(0.25, this.camera.position.y + up * sp);
    return true;
  }

  // ---------- frame loop ----------
  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.dirty = true;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  loop(now) {
    if (!this.running) return;
    requestAnimationFrame(this.loop);
    const dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    if (this.onFrame && this.onFrame(now, dt)) this.dirty = true;
    if (this.fly) { if (this.stepFly(dt)) this.dirty = true; }
    else {
      if (this.anim) {
        const a = this.anim;
        const k = Math.min(1, (now - a.t0) / a.dur);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        this.controls.target.lerpVectors(a.fromT, a.toT, e);
        this.camera.position.lerpVectors(a.fromP, a.toP, e);
        if (k >= 1) { this.anim = null; if (this.onSettle) this.onSettle(); }
        this.dirty = true;
      }
      if (this.controls.update()) this.dirty = true;
    }
    // Only draw when something changed: saves battery and keeps big cities smooth.
    if (!this.dirty) return;
    this.dirty = false;
    this.updateLod();
    this.renderer.render(this.scene, this.camera);
    if (this.onDraw) this.onDraw();
  }
  // Screen position (CSS pixels) of a point in the city, or null when behind the camera.
  project(x, y, z) {
    const v = new THREE.Vector3(x, y, z).project(this.camera);
    if (v.z > 1) return null;
    return { x: (v.x + 1) / 2 * this.container.clientWidth, y: (1 - v.y) / 2 * this.container.clientHeight };
  }
  requestRender() { this.dirty = true; }

  snapshot(caption, captionColor) {
    this.renderer.render(this.scene, this.camera);
    const src = this.renderer.domElement;
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    const g = c.getContext('2d');
    g.drawImage(src, 0, 0);
    const s = Math.max(1, src.width / 1400);
    g.font = `500 ${Math.round(13 * s)}px "JetBrains Mono", monospace`;
    g.fillStyle = captionColor;
    g.textBaseline = 'bottom';
    g.fillText(caption, Math.round(20 * s), c.height - Math.round(18 * s));
    return c;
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
  }
}
