import './style.css';
import { PerspectiveCamera, Quaternion, Vector3 } from 'three';
import type { ArtEntry } from './render/art';
import { loadCatalog, starDisplayName, designation, type Catalog } from './catalog';
import { type Mat3, type Vec3, altAzToEnu, applyMat3, compassPoint, eqjToEnu, enuToAltAz, radecToVec } from './astro/sky';
import { type BodyId, type BodyState, computeBodies, moonPhaseName, riseSet } from './astro/bodies';
import { OrientationSource, requestMotionPermission, yawQuaternion, type AttitudeReading } from './sensors/orientation';
import { AttitudeSmoother } from './sensors/smoothing';
import { magneticDeclination } from './sensors/declination';
import { type Location, formatLatLon, initialLocation, requestGps, saveLocation } from './sensors/location';
import { CameraFeed } from './camera/passthrough';
import { SkyScene } from './render/scene';
import { LabelLayer } from './render/labels';
import { store } from './storage';
import { $, show, toast } from './ui/dom';
import { registerOffline } from './pwa';

const DEG = Math.PI / 180;

// ---------------------------------------------------------------- state

interface Settings {
  lines: boolean;
  labels: boolean;
  night: boolean;
  cameraFov: number;
  starScale: number;
  magLimit: number;
  /** Constellation figures (illustrations). */
  art: boolean;
  artOpacity: number;
}
const settings: Settings = {
  lines: true,
  labels: true,
  night: false,
  cameraFov: 64,
  starScale: 1,
  magLimit: 6,
  art: true,
  artOpacity: 0.32,
  ...store.get<Partial<Settings>>('sky.settings'),
};
const saveSettings = () => store.set('sky.settings', settings);

type Selection = { kind: 'star'; index: number } | { kind: 'body'; id: BodyId } | { kind: 'con'; id: string };

const state = {
  location: initialLocation() as Location,
  timeOffsetMs: 0,
  mode: 'drag' as 'drag' | 'sensor',
  ar: false,
  /** Drag-mode view direction (degrees). */
  view: { az: 180, alt: 35 },
  /** Vertical field of view (degrees) when not in AR mode. */
  zoomFov: 70,
  /** User compass alignment (radians about Up). */
  calibYaw: 0,
  declination: 0,
  selected: null as Selection | null,
  aligning: false,
  lastReading: null as AttitudeReading | null,
  lastReadingAt: 0,
  offlineReady: false,
  /**
   * "Show on screen" view: the app turns the view to the object for you instead of
   * pointing you to it. Used for objects that aren't visible right now (below the horizon,
   * in daylight, too faint), with the ground made see-through.
   */
  virtual: false,
  /** Camera fly animation (start attitude, start time, duration ms). */
  fly: null as { from: Quaternion; t0: number; dur: number } | null,
};

let catalog: Catalog;
let artEntries: ArtEntry[] = [];
let scene: SkyScene;
let labels: LabelLayer;
const orientation = new OrientationSource();
const smoother = new AttitudeSmoother();
const camera = new CameraFeed($<HTMLVideoElement>('cam'));

let eqToEnu: Mat3;
let bodies: BodyState[] = [];
let matrixFor = 0;
let bodiesFor = 0;

/** Precomputed EQJ vectors for labelled objects. */
let namedStars: { index: number; name: string; mag: number; v: Vec3 }[] = [];
let conLabels: { id: string; name: string; rank: number; v: Vec3 }[] = [];

const now = () => new Date(Date.now() + state.timeOffsetMs);

// ---------------------------------------------------------------- boot

async function boot() {
  const canvas = $<HTMLCanvasElement>('sky');
  try {
    catalog = await loadCatalog(import.meta.env.BASE_URL);
    artEntries = await fetch(`${import.meta.env.BASE_URL}data/art.json`)
      .then((r) => (r.ok ? r.json() : []))
      .catch(() => []);
  } catch (e) {
    $('start').textContent = 'Could not load star data';
    console.error(e);
    (window as unknown as { __skyReport?: (m: string) => void }).__skyReport?.(`star data: ${(e as Error)?.message ?? e}`);
    return;
  }
  scene = new SkyScene(canvas, catalog, artEntries, import.meta.env.BASE_URL);
  scene.starScale = settings.starScale;
  labels = new LabelLayer($('labels'));

  for (let i = 0; i < catalog.count; i++) {
    const m = catalog.stars[i];
    if (!m?.n) continue;
    namedStars.push({
      index: i,
      name: m.n,
      mag: catalog.data[i * 4 + 2],
      v: radecToVec(catalog.data[i * 4], catalog.data[i * 4 + 1]),
    });
  }
  conLabels = catalog.constellations.map((c) => ({
    id: c.id,
    name: c.name,
    rank: c.rank,
    v: radecToVec(c.label[0] * DEG, c.label[1] * DEG),
  }));

  updateDeclination();
  resize();
  window.addEventListener('resize', resize);
  screen.orientation?.addEventListener?.('change', resize);
  bindUi();
  applySettingsToUi();
  updateStatus();

  orientation.onReading((r) => {
    state.lastReading = r;
    state.lastReadingAt = performance.now();
  });

  const start = $<HTMLButtonElement>('start');
  (window as unknown as { __skyStarted: boolean }).__skyStarted = true;
  start.disabled = false;
  start.textContent = 'Start';
  show($('start-explore'), true);

  requestAnimationFrame(frame);
  registerOffline((ready) => {
    state.offlineReady = ready;
    updateOfflineStatus();
    if (ready) toast('Ready to use offline');
  });
}

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  scene.setSize(w, h, Math.min(window.devicePixelRatio || 1, 2.5));
}

// ---------------------------------------------------------------- sensors

async function enableMotion(): Promise<boolean> {
  // Must run inside a user gesture on iOS.
  const granted = await requestMotionPermission();
  if (!granted) {
    toast('Motion access was denied. Drag to look around instead.');
    return false;
  }
  await orientation.start();
  const t0 = performance.now();
  state.lastReadingAt = 0;
  // Wait briefly for the first reading; desktops expose the API but never fire.
  while (performance.now() - t0 < 1500) {
    if (state.lastReadingAt > 0) break;
    await new Promise((r) => setTimeout(r, 50));
  }
  if (!state.lastReadingAt) {
    orientation.stop();
    toast('No motion sensors found. Drag to look around.');
    return false;
  }
  setMode('sensor');
  if (!state.lastReading?.absolute) toast('No compass heading available. Use “Align compass” on a known star.', 5000);
  return true;
}

function setMode(mode: 'drag' | 'sensor') {
  if (mode === 'drag' && state.mode === 'sensor') {
    // Continue from where the phone was pointing.
    const f = new Vector3(0, 0, -1).applyQuaternion(scene.camera.quaternion);
    const { alt, az } = enuToAltAz([f.x, f.y, f.z]);
    state.view = { alt: Math.max(-89, Math.min(89, alt)), az };
    orientation.stop();
  }
  if (mode === 'sensor') {
    smoother.reset();
    if (state.virtual) exitVirtual(false);
    state.fly = { from: scene.camera.quaternion.clone(), t0: performance.now(), dur: 700 };
  }
  state.mode = mode;
  $('btn-motion').setAttribute('aria-pressed', String(mode === 'sensor'));
  updateStatus();
  updateCard();
}

async function setAr(on: boolean) {
  if (on) {
    try {
      await camera.start();
    } catch (e) {
      toast('Camera unavailable: ' + (e as Error).message);
      return;
    }
    state.ar = true;
    if (state.mode !== 'sensor') await enableMotion();
  } else {
    camera.stop();
    state.ar = false;
  }
  $('btn-ar').setAttribute('aria-pressed', String(state.ar));
}

function updateDeclination() {
  state.declination = magneticDeclination(state.location.lat, state.location.lon, now());
}

const qTmp = new Quaternion();
function sensorAttitude(): Quaternion | null {
  const r = state.lastReading;
  if (!r) return null;
  // Magnetic → true north, then the user's manual alignment.
  qTmp.copy(r.quaternion);
  if (r.absolute) qTmp.premultiply(yawQuaternion(-state.declination * DEG));
  qTmp.premultiply(yawQuaternion(state.calibYaw));
  return qTmp;
}

// ---------------------------------------------------------------- location

async function useGps(interactive: boolean) {
  if (interactive) toast('Getting GPS fix… (can take a minute with no signal)', 4000);
  const loc = await requestGps();
  if (!loc) {
    if (interactive) toast('Could not get a GPS fix. You can enter a location in Settings.');
    return;
  }
  setLocation(loc);
  if (interactive) toast('Location updated');
}

function setLocation(loc: Location) {
  state.location = loc;
  saveLocation(loc);
  updateDeclination();
  matrixFor = bodiesFor = 0;
  updateStatus();
  updateSettingsLocation();
}

// ---------------------------------------------------------------- frame loop

/** Helper camera used to turn an alt/az view direction into an attitude. */
const aim = new PerspectiveCamera();
aim.up.set(0, 0, 1);

let lastT = performance.now();
let lastCardUpdate = 0;

function frame(t: number) {
  requestAnimationFrame(frame);
  const dt = Math.min((t - lastT) / 1000, 0.1);
  lastT = t;
  const date = now();
  const ms = date.getTime();

  if (Math.abs(ms - matrixFor) > 250) {
    eqToEnu = eqjToEnu(date, state.location);
    scene.setEqToEnu(eqToEnu);
    matrixFor = ms;
  }
  if (Math.abs(ms - bodiesFor) > 5000) {
    bodies = computeBodies(date, state.location);
    scene.setBodies(bodies);
    bodiesFor = ms;
  }

  const cssW = window.innerWidth;
  const cssH = window.innerHeight;
  const cam = scene.camera;

  // Where the camera should point: the phone's attitude (live), or a chosen view direction.
  let target: Quaternion | null = null;
  if (state.mode === 'sensor') {
    const s = sensorAttitude();
    if (s) smoother.update(s, dt);
    if (!state.virtual) target = smoother.current;
  }
  if (!target) {
    const d = altAzToEnu(state.view.alt, state.view.az);
    aim.lookAt(d[0], d[1], d[2]);
    target = aim.quaternion;
  }
  if (state.fly) {
    const k = Math.min((performance.now() - state.fly.t0) / state.fly.dur, 1);
    const e = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; // ease in-out
    cam.quaternion.slerpQuaternions(state.fly.from, target, e);
    if (k >= 1) state.fly = null;
  } else cam.quaternion.copy(target);

  const showCamera = state.ar && !state.virtual;
  scene.setFov(showCamera ? camera.screenVerticalFov(settings.cameraFov, cssW, cssH) : state.zoomFov);
  const sun = bodies.find((b) => b.id === 'Sun');
  const sunAlt = sun ? enuToAltAz(applyMat3(eqToEnu, sun.dir)).alt : -90;
  scene.setOptions({ lines: settings.lines, ar: showCamera, seeThroughGround: state.virtual }, sunAlt, settings.magLimit);
  const selCon = state.selected?.kind === 'con' ? state.selected.id : null;
  scene.setHighlight(selCon);
  scene.art.update(dt, settings.art ? settings.artOpacity : 0, selCon, 0.6);
  cam.updateMatrixWorld();
  scene.render();

  drawLabels(cssW, cssH);
  drawSelection(cssW, cssH);

  if (t - lastCardUpdate > 1000) {
    lastCardUpdate = t;
    updateCard(false);
    if (!$('timebar').hidden) updateTimeLabel();
  }
}

// ---------------------------------------------------------------- labels

const wTmp = new Vector3();
const CARDINALS: [string, number, boolean][] = [
  ['N', 0, true], ['NE', 45, false], ['E', 90, true], ['SE', 135, false],
  ['S', 180, true], ['SW', 225, false], ['W', 270, true], ['NW', 315, false],
];

function drawLabels(w: number, h: number) {
  labels.begin();
  const vfov = scene.camera.fov;

  for (const [txt, az, major] of CARDINALS) {
    const v = altAzToEnu(0, az);
    const p = scene.project(wTmp.set(v[0], v[1], v[2]).multiplyScalar(1000), w, h);
    if (p.onScreen)
      labels.add({ text: txt, x: p.x, y: p.y, priority: major ? 1000 : 900, cls: major ? 'cardinal' : 'cardinal minor', ox: -5, oy: -12 });
  }

  for (const b of bodies) {
    const p = scene.project(scene.eqToWorld(b.dir, wTmp), w, h);
    if (p.onScreen) labels.add({ text: b.id, x: p.x, y: p.y, priority: 950, cls: 'body', ox: 12, oy: 0 });
  }

  if (settings.lines) {
    for (const c of conLabels) {
      const p = scene.project(scene.eqToWorld(c.v, wTmp), w, h);
      if (!p.onScreen) continue;
      const width = c.name.length * 7.4 + 6;
      labels.add({ text: c.name, x: p.x, y: p.y, priority: c.rank === 1 ? 320 : 300, cls: 'con', ox: -width / 2 });
    }
  }

  if (settings.labels) {
    const limit = Math.min(4.5, Math.max(2.1, 2.1 + 2.0 * Math.log2(70 / vfov)));
    for (const s of namedStars) {
      if (s.mag > limit) continue;
      const p = scene.project(scene.eqToWorld(s.v, wTmp), w, h);
      if (p.onScreen) labels.add({ text: s.name, x: p.x, y: p.y, priority: 600 - s.mag * 40, cls: 'star', ox: 8 });
    }
  }

  const sel = state.selected;
  if (sel) {
    const p = scene.project(selectionWorld(sel, wTmp), w, h);
    if (p.onScreen) labels.add({ text: selectionName(sel), x: p.x, y: p.y, priority: 5000, cls: 'sel', ox: 20, oy: -14 });
  }
  labels.end(w, h);
}

// ---------------------------------------------------------------- selection

function selectionEq(sel: Selection): Vec3 {
  if (sel.kind === 'star') return radecToVec(catalog.data[sel.index * 4], catalog.data[sel.index * 4 + 1]);
  if (sel.kind === 'body') return bodies.find((b) => b.id === sel.id)!.dir;
  return conLabels.find((c) => c.id === sel.id)!.v;
}

function selectionWorld(sel: Selection, out: Vector3) {
  return scene.eqToWorld(selectionEq(sel), out);
}

function selectionName(sel: Selection): string {
  if (sel.kind === 'star') return starDisplayName(catalog, sel.index) ?? `HIP ${catalog.stars[sel.index]?.hip ?? ''}`.trim();
  if (sel.kind === 'body') return sel.id;
  return catalog.constellationById.get(sel.id)!.name;
}

function select(sel: Selection | null) {
  state.selected = sel;
  updateCard(true);
}

/** ENU direction of the current selection. */
function selectionEnu(sel: Selection): Vec3 {
  return applyMat3(eqToEnu, selectionEq(sel));
}

function sunAltitude(): number {
  const sun = bodies.find((b) => b.id === 'Sun');
  return sun ? enuToAltAz(applyMat3(eqToEnu, sun.dir)).alt : -90;
}

/** Whether the selection can be seen in the real sky right now, and if not, why. */
function visibility(sel: Selection): { visible: boolean; reason: string } {
  const { alt } = enuToAltAz(selectionEnu(sel));
  if (alt < 0) return { visible: false, reason: 'below the horizon' };
  const sunAlt = sunAltitude();
  if (sel.kind === 'body') {
    if (sel.id === 'Sun' || sel.id === 'Moon') return { visible: true, reason: '' };
    if (sunAlt > -6 && !(sel.id === 'Venus' && sunAlt < 5)) return { visible: false, reason: 'the sky is too bright' };
    return { visible: true, reason: '' };
  }
  if (sunAlt > -6) return { visible: false, reason: 'the sky is too bright' };
  if (sel.kind === 'star') {
    const mag = catalog.data[sel.index * 4 + 2];
    // Twilight and light pollution: faint stars need a properly dark sky.
    const limit = sunAlt > -12 ? 2.5 : sunAlt > -18 ? 4 : 6;
    if (mag > limit) return { visible: false, reason: 'too faint to see in this light' };
  }
  return { visible: true, reason: '' };
}

/** True when the view is already centred on the selection. */
function isCentered(sel: Selection): boolean {
  const f = new Vector3(0, 0, -1).applyQuaternion(scene.camera.quaternion);
  const v = selectionEnu(sel);
  return f.x * v[0] + f.y * v[1] + f.z * v[2] > Math.cos(3 * DEG);
}

/**
 * Turns the view to the object for you (rather than pointing you to it) and lets you see
 * through the ground. Used for objects you can't see right now.
 */
function showOnScreen(sel: Selection) {
  const { alt, az } = enuToAltAz(selectionEnu(sel));
  state.fly = { from: scene.camera.quaternion.clone(), t0: performance.now(), dur: 900 };
  state.view = { alt: Math.max(-89, Math.min(89, alt)), az };
  if (sel.kind === 'con') state.zoomFov = 80;
  else if (sel.kind === 'body' && sel.id === 'Moon') state.zoomFov = 20;
  else state.zoomFov = Math.min(state.zoomFov, 60);
  // In drag mode a visible object just needs the view turned to it. Otherwise detach from
  // the sensors (and the camera feed) and make the ground see-through.
  if (state.mode === 'drag' && visibility(sel).visible) {
    if (state.virtual) exitVirtual(false);
    updateCard();
    return;
  }
  state.virtual = true;
  if (state.ar) show($('cam'), false);
  updateVirtualBanner();
  updateCard();
}

function exitVirtual(animate = true) {
  if (!state.virtual) return;
  state.virtual = false;
  if (animate) state.fly = { from: scene.camera.quaternion.clone(), t0: performance.now(), dur: 700 };
  if (state.ar && camera.active) show($('cam'), true);
  show($('virtual-banner'), false);
  updateCard();
}

function updateVirtualBanner() {
  const sel = state.selected;
  const banner = $('virtual-banner');
  show(banner, state.virtual);
  if (!state.virtual) return;
  const vis = sel ? visibility(sel) : { visible: true, reason: '' };
  $('virtual-text').textContent = sel
    ? vis.visible
      ? `Showing ${selectionName(sel)} on screen.`
      : `${selectionName(sel)} isn't visible right now (${vis.reason}), so it's shown on screen.`
    : 'Exploring on screen.';
  $('virtual-exit').textContent = state.mode === 'sensor' ? 'Back to live sky' : 'Done';
}

/**
 * After choosing an object: if you could see it in the real sky and the phone is tracking,
 * point you to it with the arrow; otherwise show it on screen.
 */
function guideOrShow(sel: Selection) {
  if (state.mode === 'sensor' && visibility(sel).visible) {
    if (state.virtual) exitVirtual();
    toast('Follow the arrow to find it in the sky');
    return;
  }
  showOnScreen(sel);
}

function drawSelection(w: number, h: number) {
  const marker = $('marker');
  const arrow = $('arrow');
  const sel = state.selected;
  if (!sel) {
    show(marker, false);
    show(arrow, false);
    return;
  }
  const p = scene.project(selectionWorld(sel, wTmp), w, h);
  if (p.onScreen) {
    show(marker, true);
    show(arrow, false);
    marker.style.transform = `translate(${p.x}px, ${p.y}px)`;
  } else {
    show(marker, false);
    show(arrow, true);
    // Arrow at the screen edge pointing the way to turn.
    const ang = Math.atan2(p.dy, p.dx);
    const cx = w / 2;
    const cy = h / 2;
    const ix = cx - 40;
    const iy = cy - 110;
    const s = Math.min(ix / Math.abs(Math.cos(ang) || 1e-6), iy / Math.abs(Math.sin(ang) || 1e-6));
    arrow.style.transform = `translate(${cx + Math.cos(ang) * s}px, ${cy + Math.sin(ang) * s}px) rotate(${ang}rad)`;
  }
}

/** Finds the object nearest to a tap. */
function pick(x: number, y: number): Selection | null {
  const w = window.innerWidth;
  const h = window.innerHeight;
  let best: Selection | null = null;
  let bestScore = 34;

  for (const b of bodies) {
    const p = scene.project(scene.eqToWorld(b.dir, wTmp), w, h);
    if (!p.onScreen) continue;
    const d = Math.hypot(p.x - x, p.y - y) - 8;
    if (d < bestScore) {
      bestScore = d;
      best = { kind: 'body', id: b.id };
    }
  }
  const limit = Math.min(settings.magLimit, 5.5);
  for (let i = 0; i < catalog.count; i++) {
    const mag = catalog.data[i * 4 + 2];
    if (mag > limit) break; // sorted by magnitude
    const v = radecToVec(catalog.data[i * 4], catalog.data[i * 4 + 1]);
    const p = scene.project(scene.eqToWorld(v, wTmp), w, h);
    if (!p.onScreen) continue;
    // Prefer brighter stars when several are close.
    const d = Math.hypot(p.x - x, p.y - y) - (4.5 - mag) * 2.5;
    if (d < bestScore) {
      bestScore = d;
      best = { kind: 'star', index: i };
    }
  }
  if (!best && settings.lines) {
    for (const c of conLabels) {
      const p = scene.project(scene.eqToWorld(c.v, wTmp), w, h);
      if (p.onScreen && Math.hypot(p.x - x, p.y - y) < 40) return { kind: 'con', id: c.id };
    }
  }
  return best;
}

// ---------------------------------------------------------------- info card

const fmtTime = (d: Date | null) =>
  d ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + (sameDay(d, now()) ? '' : ' (tomorrow)') : '—';
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();

let cardKey = '';
let cardRiseSet = '';

function updateCard(force = true) {
  const sel = state.selected;
  const card = $('card');
  if (!sel) {
    show(card, false);
    cardKey = '';
    return;
  }
  show(card, true);
  const key = JSON.stringify(sel);
  const date = now();
  const enu = applyMat3(eqToEnu, selectionEq(sel));
  const { alt, az } = enuToAltAz(enu);

  const facts: [string, string][] = [];
  let sub = '';
  if (sel.kind === 'star') {
    const i = sel.index;
    const m = catalog.stars[i];
    const des = designation(catalog, i);
    const con = m?.c ? catalog.constellationById.get(m.c)?.name : undefined;
    sub = ['Star', m?.n && des ? des : null, con].filter(Boolean).join(' · ');
    facts.push(['Magnitude', catalog.data[i * 4 + 2].toFixed(2)]);
    if (m?.hip) facts.push(['Catalog', `HIP ${m.hip}`]);
  } else if (sel.kind === 'body') {
    const b = bodies.find((x) => x.id === sel.id)!;
    sub = sel.id === 'Sun' ? 'Star · our Sun' : sel.id === 'Moon' ? `Moon · ${moonPhaseName(date)}` : 'Planet';
    facts.push(['Magnitude', b.mag.toFixed(1)]);
    if (sel.id === 'Moon') {
      facts.push(['Illuminated', `${Math.round(b.phase * 100)}%`]);
      facts.push(['Distance', `${Math.round(b.dist * 149_597_870.7).toLocaleString()} km`]);
    } else {
      facts.push(['Distance', `${b.dist.toFixed(b.dist < 2 ? 3 : 2)} AU`]);
      if (sel.id !== 'Sun') facts.push(['Illuminated', `${Math.round(b.phase * 100)}%`]);
    }
  } else {
    const c = catalog.constellationById.get(sel.id)!;
    sub = `Constellation · ${c.gen}`;
  }
  const vis = visibility(sel);
  facts.unshift(['Visible now', vis.visible ? 'Yes' : `No, ${vis.reason}`]);
  facts.push(['Altitude', `${alt.toFixed(1)}°${alt < 0 ? ' (below horizon)' : ''}`]);
  facts.push(['Azimuth', `${az.toFixed(1)}° ${compassPoint(az)}`]);

  // Rise/set searches are comparatively slow: refresh on selection change or every ~minute.
  if (key !== cardKey || force || Math.random() < 0.02) {
    if (sel.kind !== 'con') {
      const target =
        sel.kind === 'body'
          ? { body: sel.id }
          : { raHours: catalog.data[sel.index * 4] / DEG / 15, decDeg: catalog.data[sel.index * 4 + 1] / DEG };
      // The star target is J2000; fine at the minute level.
      const rs = riseSet(date, state.location, target, alt);
      cardRiseSet = rs.always === 'up' ? 'Never sets' : rs.always === 'down' ? 'Never rises' : `↑ ${fmtTime(rs.rise)}   ↓ ${fmtTime(rs.set)}`;
    } else cardRiseSet = '';
  }
  if (cardRiseSet) facts.push(['Rise / set', cardRiseSet]);

  $('card-title').textContent = selectionName(sel);
  $('card-sub').textContent = sub;
  const dl = $('card-facts');
  dl.replaceChildren(
    ...facts.flatMap(([k, v]) => {
      const dt = document.createElement('dt');
      dt.textContent = k;
      const dd = document.createElement('dd');
      dd.textContent = v;
      return [dt, dd];
    }),
  );
  show($('card-align'), state.mode === 'sensor' && !state.virtual && sel.kind !== 'con');
  show($('card-show'), !(state.virtual && isCentered(sel)));
  cardKey = key;
}

// ---------------------------------------------------------------- compass alignment

function startAlign() {
  if (!state.selected) return;
  exitVirtual(false);
  state.aligning = true;
  $('align-name').textContent = selectionName(state.selected);
  show($('align-banner'), true);
  show($('crosshair'), true);
  show($('card'), false);
}

function finishAlign(lock: boolean) {
  if (lock && state.selected) {
    const f = new Vector3(0, 0, -1).applyQuaternion(scene.camera.quaternion);
    const azF = Math.atan2(f.x, f.y);
    const v = applyMat3(eqToEnu, selectionEq(state.selected));
    const azV = Math.atan2(v[0], v[1]);
    // A positive yaw turns the view counter-clockwise (decreasing azimuth).
    state.calibYaw = Math.atan2(Math.sin(state.calibYaw + azF - azV), Math.cos(state.calibYaw + azF - azV));
    toast(`Compass aligned (${((state.calibYaw / DEG) | 0) >= 0 ? '+' : ''}${(state.calibYaw / DEG).toFixed(1)}°)`);
  }
  state.aligning = false;
  show($('align-banner'), false);
  show($('crosshair'), false);
  updateCard();
  updateCompassInfo();
}

// ---------------------------------------------------------------- status / settings UI

function updateStatus() {
  const loc = state.location;
  const parts: string[] = [];
  const approx = loc.source === 'estimate';
  parts.push(approx ? '<span class="warn">Location approximate</span>' : formatLatLon(loc.lat, loc.lon));
  if (state.mode === 'sensor') {
    const r = state.lastReading;
    parts.push(
      !r?.absolute
        ? '<span class="warn">No compass</span>'
        : r.calibrating
          ? '<span class="warn">Compass locking… hold phone flatter</span>'
          : 'Compass ✓',
    );
  }
  $('status').innerHTML = parts.join(' · ');
}

function updateSettingsLocation() {
  const loc = state.location;
  const src = { gps: 'from GPS', manual: 'set manually', saved: 'last known', estimate: 'estimated from time zone' }[loc.source];
  $('loc-current').textContent = `${formatLatLon(loc.lat, loc.lon)} (${src}${loc.accuracy ? `, ±${Math.round(loc.accuracy)} m` : ''})`;
  $<HTMLInputElement>('loc-lat').value = loc.lat.toFixed(2);
  $<HTMLInputElement>('loc-lon').value = loc.lon.toFixed(2);
}

function updateCompassInfo() {
  const d = state.declination;
  const src = state.lastReading?.source ?? 'not active';
  $('compass-info').textContent =
    `Magnetic declination ${Math.abs(d).toFixed(1)}° ${d >= 0 ? 'E' : 'W'} (corrected automatically). ` +
    `Manual alignment ${(state.calibYaw / DEG).toFixed(1)}°. Sensor: ${src}.`;
}

function updateOfflineStatus() {
  const ok = state.offlineReady || !!navigator.serviceWorker?.controller;
  $('offline-status').textContent = ok
    ? '✓ Ready to use offline: app and star data are stored on this device.'
    : 'Preparing offline copy… (stay online for a moment after the first load)';
}

function applySettingsToUi() {
  document.documentElement.classList.toggle('night', settings.night);
  $('btn-night').setAttribute('aria-pressed', String(settings.night));
  $('btn-lines').setAttribute('aria-pressed', String(settings.lines));
  $('btn-art').setAttribute('aria-pressed', String(settings.art));
  $<HTMLInputElement>('art-opacity').value = String(settings.artOpacity);
  $('art-opacity-val').textContent = `${Math.round(settings.artOpacity * 100)}%`;
  $<HTMLInputElement>('fov').value = String(settings.cameraFov);
  $('fov-val').textContent = `${settings.cameraFov.toFixed(1)}°`;
  $<HTMLInputElement>('bright').value = String(settings.starScale);
  $('bright-val').textContent = `${Math.round(settings.starScale * 100)}%`;
  $<HTMLInputElement>('mag').value = String(settings.magLimit);
  $('mag-val').textContent = settings.magLimit.toFixed(1);
  $<HTMLInputElement>('opt-labels').checked = settings.labels;
  scene.starScale = settings.starScale;
}

// ---------------------------------------------------------------- time travel

function timeParts() {
  const day = Math.round(state.timeOffsetMs / 864e5);
  const minutes = Math.round((state.timeOffsetMs - day * 864e5) / 6e4);
  return { day, minutes };
}

function setTimeOffset(ms: number) {
  state.timeOffsetMs = ms;
  matrixFor = bodiesFor = 0;
  $('btn-time').setAttribute('aria-pressed', String(!$('timebar').hidden || ms !== 0));
  updateTimeLabel();
  updateCard();
}

function updateTimeLabel() {
  const d = now();
  const live = state.timeOffsetMs === 0;
  $('time-label').textContent =
    d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }) +
    ' ' +
    d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) +
    (live ? ' · live' : '');
  $<HTMLInputElement>('time-slider').value = String(timeParts().minutes);
}

// ---------------------------------------------------------------- search

interface SearchItem {
  name: string;
  hint: string;
  sel: Selection;
  key: string;
}
let searchIndex: SearchItem[] | null = null;
const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function buildSearchIndex(): SearchItem[] {
  const items: SearchItem[] = [];
  for (const id of ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars', 'Jupiter', 'Saturn'] as BodyId[])
    items.push({ name: id, hint: id === 'Sun' ? 'Star' : id === 'Moon' ? 'Moon' : 'Planet', sel: { kind: 'body', id }, key: norm(id) });
  for (const c of catalog.constellations)
    items.push({ name: c.name, hint: 'Constellation', sel: { kind: 'con', id: c.id }, key: norm(c.name) });
  for (const s of namedStars) {
    const des = designation(catalog, s.index);
    items.push({ name: s.name, hint: des ?? 'Star', sel: { kind: 'star', index: s.index }, key: norm(s.name + ' ' + (des ?? '')) });
  }
  return items;
}

function runSearch(q: string) {
  searchIndex ??= buildSearchIndex();
  const n = norm(q.trim());
  const list = $('search-results');
  const res = (n ? searchIndex.filter((i) => i.key.includes(n)) : searchIndex.slice(0, 7 + 0))
    .sort((a, b) => Number(!a.key.startsWith(n)) - Number(!b.key.startsWith(n)))
    .slice(0, 40);
  list.replaceChildren(
    ...res.map((item) => {
      const li = document.createElement('li');
      const { alt } = enuToAltAz(applyMat3(eqToEnu, selectionEq(item.sel)));
      const name = document.createElement('span');
      name.textContent = item.name;
      const hint = document.createElement('span');
      hint.className = 'muted';
      hint.textContent = `${item.hint} · ${alt >= 0 ? `${alt.toFixed(0)}° up` : 'below horizon'}`;
      li.append(name, hint);
      li.addEventListener('click', () => {
        show($('search'), false);
        select(item.sel);
        guideOrShow(item.sel);
      });
      return li;
    }),
  );
}

// ---------------------------------------------------------------- input

function slider(id: string, apply: (v: number) => void) {
  $(id).addEventListener('input', (e) => {
    apply(Number((e.target as HTMLInputElement).value));
    saveSettings();
    applySettingsToUi();
  });
}

function bindUi() {
  // Onboarding
  $('start').addEventListener('click', async () => {
    show($('onboarding'), false);
    void requestWakeLock();
    const gps = useGps(false);
    await enableMotion();
    await gps;
  });
  $('start-explore').addEventListener('click', () => {
    show($('onboarding'), false);
    void useGps(false);
  });

  // Toolbar
  $('btn-motion').addEventListener('click', async () => {
    if (state.mode === 'sensor') {
      if (state.ar) await setAr(false);
      setMode('drag');
    } else await enableMotion();
  });
  $('btn-ar').addEventListener('click', () => setAr(!state.ar));
  $('btn-lines').addEventListener('click', () => {
    settings.lines = !settings.lines;
    saveSettings();
    applySettingsToUi();
  });
  $('btn-night').addEventListener('click', () => {
    settings.night = !settings.night;
    saveSettings();
    applySettingsToUi();
  });
  $('btn-time').addEventListener('click', () => {
    const tb = $('timebar');
    show(tb, tb.hidden === true);
    if (!tb.hidden) show($('card'), false);
    else updateCard();
    setTimeOffset(state.timeOffsetMs);
  });
  $('time-slider').addEventListener('input', (e) => {
    const { day } = timeParts();
    setTimeOffset(day * 864e5 + Number((e.target as HTMLInputElement).value) * 6e4);
  });
  $('time-minus-day').addEventListener('click', () => setTimeOffset(state.timeOffsetMs - 864e5));
  $('time-plus-day').addEventListener('click', () => setTimeOffset(state.timeOffsetMs + 864e5));
  $('time-now').addEventListener('click', () => setTimeOffset(0));

  // Card
  $('card-close').addEventListener('click', () => select(null));
  $('card-align').addEventListener('click', startAlign);
  $('card-show').addEventListener('click', () => state.selected && showOnScreen(state.selected));
  $('arrow').addEventListener('click', () => state.selected && showOnScreen(state.selected));
  $('virtual-exit').addEventListener('click', () => exitVirtual());
  $('btn-art').addEventListener('click', () => {
    settings.art = !settings.art;
    saveSettings();
    applySettingsToUi();
  });
  slider('art-opacity', (v) => (settings.artOpacity = v));
  $('align-lock').addEventListener('click', () => finishAlign(true));
  $('align-cancel').addEventListener('click', () => finishAlign(false));

  // Search
  $('btn-search').addEventListener('click', () => {
    show($('search'), true);
    const input = $<HTMLInputElement>('search-input');
    input.value = '';
    runSearch('');
    input.focus();
  });
  $('search-input').addEventListener('input', (e) => runSearch((e.target as HTMLInputElement).value));
  $('search-close').addEventListener('click', () => show($('search'), false));

  // Settings
  const openSettings = () => {
    updateSettingsLocation();
    updateCompassInfo();
    updateOfflineStatus();
    show($('settings'), true);
  };
  $('btn-settings').addEventListener('click', openSettings);
  $('status').addEventListener('click', openSettings);
  $('settings-close').addEventListener('click', () => show($('settings'), false));
  $('loc-gps').addEventListener('click', () => useGps(true));
  $('loc-save').addEventListener('click', () => {
    const lat = parseFloat($<HTMLInputElement>('loc-lat').value);
    const lon = parseFloat($<HTMLInputElement>('loc-lon').value);
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180)) return toast('Latitude −90…90, longitude −180…180');
    setLocation({ lat, lon, source: 'manual' });
    toast('Location set');
  });
  $('calib-reset').addEventListener('click', () => {
    state.calibYaw = 0;
    updateCompassInfo();
    toast('Compass alignment reset');
  });
  slider('fov', (v) => (settings.cameraFov = v));
  slider('bright', (v) => (settings.starScale = v));
  slider('mag', (v) => (settings.magLimit = v));
  $('opt-labels').addEventListener('change', (e) => {
    settings.labels = (e.target as HTMLInputElement).checked;
    saveSettings();
  });

  bindPointer($<HTMLCanvasElement>('sky'));

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void requestWakeLock();
  });
}

function bindPointer(el: HTMLElement) {
  const pointers = new Map<number, { x: number; y: number }>();
  let down: { x: number; y: number; t: number; moved: boolean } | null = null;
  let pinchDist = 0;

  el.addEventListener('pointerdown', (e) => {
    el.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 1) down = { x: e.clientX, y: e.clientY, t: performance.now(), moved: false };
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      if (down) down.moved = true;
    }
  });

  el.addEventListener('pointermove', (e) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    pointers.set(e.pointerId, cur);
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinchDist > 0) zoomBy(pinchDist / d);
      pinchDist = d;
      return;
    }
    if (down && Math.hypot(cur.x - down.x, cur.y - down.y) > 8) down.moved = true;
    if ((state.mode === 'drag' || state.virtual) && down?.moved) {
      state.fly = null;
      const k = scene.camera.fov / window.innerHeight;
      state.view.az = (state.view.az - (cur.x - prev.x) * k + 360) % 360;
      state.view.alt = Math.max(-89, Math.min(89, state.view.alt + (cur.y - prev.y) * k));
    }
  });

  const up = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchDist = 0;
    if (pointers.size === 0 && down) {
      if (!down.moved && performance.now() - down.t < 600 && !state.aligning) select(pick(e.clientX, e.clientY));
      down = null;
    }
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);

  el.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      zoomBy(Math.exp(e.deltaY * 0.0015));
    },
    { passive: false },
  );
}

function zoomBy(factor: number) {
  if (state.ar && !state.virtual) return; // AR view must match the real camera
  state.zoomFov = Math.max(8, Math.min(110, state.zoomFov * factor));
}

let wakeLock: { release(): Promise<void> } | null = null;
async function requestWakeLock() {
  try {
    const wl = (navigator as unknown as { wakeLock?: { request(t: string): Promise<{ release(): Promise<void> }> } }).wakeLock;
    if (wl && !wakeLock) {
      wakeLock = await wl.request('screen');
      (wakeLock as unknown as EventTarget).addEventListener?.('release', () => (wakeLock = null));
    }
  } catch {
    /* not critical */
  }
}

// Keep the status chip fresh (compass state can change after start).
setInterval(() => scene && updateStatus(), 2000);

boot().catch((e) => {
  console.error(e);
  (window as unknown as { __skyReport?: (m: string) => void }).__skyReport?.(String((e as Error)?.stack || e));
});
