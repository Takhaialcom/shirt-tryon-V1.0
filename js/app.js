import { Renderer } from './renderer.js';
import { BodyRig } from './rig.js';
import { loadManifest, loadGarment, deformGarment } from './garment.js';
import { DemoSource } from './demo.js';
import { BodyFitter } from './fit.js';
import { openCamera, explainCameraError, environmentReport } from './camera.js';
import { HealthMonitor } from './health.js';

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);

const DEFAULTS = { size: 1.0, length: 1.0, offsetY: 0.0, shade: 0.35, minSleeveAngle: 14, occlusion: true, debug: false, model: 'lite',
  // v1.1 realism
  bodyFit: true, fitEase: 1.06, drape: 0.65, neckOcclusion: true, neckDepth: 1.0, ao: 0.4, wrinkles: 0.35 };
const store = {
  load() { try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem('tryon.settings') || '{}') }; } catch { return { ...DEFAULTS }; } },
  save(s) { try { localStorage.setItem('tryon.settings', JSON.stringify(s)); } catch { /* ignore */ } },
};

const state = {
  settings: store.load(),
  mode: null,            // 'camera' | 'demo'
  facing: 'user',
  stream: null,
  tracker: null,
  garments: [], current: null, currentIndex: -1,
  rig: new BodyRig(),
  fitter: new BodyFitter(),
  health: new HealthMonitor(),
  engineBusy: false,
  lastMask: null,
  body: null, bodyTime: -1,
  alpha: 0,
  lastInfer: 0, inferHz: 30, detections: 0,
  lastVideoTime: -1,
  fps: { frames: 0, t0: performance.now(), value: 0, infer: 0 },
  running: false,
};

const canvas = $('gl'), dbg = $('debug'), dctx = dbg.getContext('2d');
let renderer;
const video = $('video');
const demo = new DemoSource();

function status(t) { $('status').textContent = t; }
let hintTimer;
function hint(t, ms = 2500) { const h = $('hint'); h.textContent = t; h.hidden = false; clearTimeout(hintTimer); hintTimer = setTimeout(() => (h.hidden = true), ms); }

// ---------- Garments ----------
async function initCatalog() {
  state.garments = await loadManifest('garments/manifest.json');
  const nav = $('carousel'); nav.innerHTML = '';
  state.garments.forEach((g, i) => {
    const b = document.createElement('button');
    b.className = 'thumb'; b.title = g.name; b.setAttribute('aria-label', g.name);
    b.innerHTML = `<img alt="" src="${g.image}">${g.custom ? '<span class="tag">custom</span>' : ''}`;
    b.onclick = () => selectGarment(i);
    nav.appendChild(b);
  });
  const add = document.createElement('a'); add.className = 'thumb add button'; add.href = 'calibrate.html'; add.textContent = '+'; add.title = 'Add a shirt';
  nav.appendChild(add);
  const want = state.garments.findIndex(g => g.id === params.get('garment'));
  await selectGarment(want >= 0 ? want : 0);
}

async function selectGarment(i) {
  if (i === state.currentIndex) return;
  state.currentIndex = i;
  [...$('carousel').children].forEach((el, k) => el.classList.toggle('active', k === i));
  try {
    const g = await loadGarment(state.garments[i]);
    if (state.currentIndex !== i) return; // a newer selection won
    state.current = g; renderer.setGarment(g); state.fitter.reset();
  } catch (e) { console.error(e); hint('Could not load this shirt'); }
}

// ---------- Sources ----------
async function startCamera() {
  stopCamera();
  state.stream = await openCamera(video, state.facing); // iOS-safe, with constraint fallbacks
  state.mode = 'camera';
  state.lastVideoTime = -1;
  state.health.reset(performance.now());
  state.rig.reset();
}
function stopCamera() { state.stream?.getTracks().forEach(t => t.stop()); state.stream = null; }

function engineCard(text) { // centred loading card while the pose engine starts
  const c = $('engineCard');
  if (text) { c.querySelector('span').textContent = text; c.hidden = false; } else c.hidden = true;
}

async function ensureTracker({ force = false, preferCPU = false } = {}) {
  if (!force && state.tracker && state.tracker.model === state.settings.model) return;
  if (state.engineBusy) return;
  state.engineBusy = true;
  const old = state.tracker; state.tracker = null; // stop using the old engine immediately
  try { old?.close(); } catch { /* ignore */ }
  try {
    const { PoseTracker } = await import('./tracker.js'); // loaded only when the camera is used
    const t = new PoseTracker();
    const show = (m) => { status(m); engineCard(m); };
    await t.init({ model: state.settings.model, withMask: true, onStatus: show, preferCPU });
    state.tracker = t;
    state.rig.reset(); state.fitter.reset();
    state.health.engineRebuilt(performance.now());
  } finally {
    state.engineBusy = false; engineCard(null);
  }
}

// Silent-failure recovery (Android GPU context loss, frozen camera after background, etc.)
async function heal(action, reason) {
  console.warn('[health]', action, reason);
  try {
    if (action === 'camera') { await startCamera(); return; }
    await ensureTracker({ force: true, preferCPU: action === 'engine-cpu' });
  } catch (e) { console.error('[health] failed', e); }
}

// ---------- Main loop ----------
function occludersFor(body) {
  if (!state.settings.occlusion) return [];
  // Tight capsules: anything wider than the real forearm reveals the user's own top underneath.
  const out = [], r = body.shoulderWidth * 0.105;
  for (const s of ['L', 'R']) {
    const E = body['E' + s], Wr = body['W' + s], I = body['I' + s];
    if (!body.vis['E' + s] || !body.vis['W' + s]) continue;
    out.push({ a: E, b: Wr, r });
    const d = [Wr[0] - E[0], Wr[1] - E[1]];
    let hand = [Wr[0] + d[0] * 0.18, Wr[1] + d[1] * 0.18];
    if (body.vis['I' + s]) hand = [Wr[0] + (I[0] - Wr[0]) * 0.8, Wr[1] + (I[1] - Wr[1]) * 0.8];
    out.push({ a: Wr, b: hand, r: r * 1.1 });
  }
  return out;
}

// Neck in front of the shirt's inner back collar: camera pixels inside the collar opening (U shape)
function neckOccluder() {
  const g = state.current, n = g?.live?.neck;
  if (!state.settings.neckOcclusion || !n) return [];
  const { right, down } = g.live;
  const c = [(n.L[0] + n.R[0]) / 2, (n.L[1] + n.R[1]) / 2];
  const rx = Math.hypot(n.R[0] - n.L[0], n.R[1] - n.L[1]) / 2;
  const ry = Math.max(2, ((n.C[0] - c[0]) * down[0] + (n.C[1] - c[1]) * down[1]) * state.settings.neckDepth);
  return [{ type: 'neck', c, right, down, rx, ry, top: g.live.liveSW * 1.2, useMask: false, feather: Math.max(1.5, rx * 0.04) }];
}

function drawDebug(body, W, H) {
  if (dbg.width !== W || dbg.height !== H) { dbg.width = W; dbg.height = H; }
  dctx.clearRect(0, 0, W, H);
  if (!state.settings.debug || !body) return;
  const pt = (p, c, r = 6) => { dctx.fillStyle = c; dctx.beginPath(); dctx.arc(p[0], p[1], r, 0, 7); dctx.fill(); };
  const ln = (a, b, c) => { dctx.strokeStyle = c; dctx.lineWidth = 3; dctx.beginPath(); dctx.moveTo(a[0], a[1]); dctx.lineTo(b[0], b[1]); dctx.stroke(); };
  ln(body.SL, body.SR, '#0f0'); ln(body.SL, body.EL, '#0ff'); ln(body.EL, body.WL, '#0ff'); ln(body.SR, body.ER, '#f0f'); ln(body.ER, body.WR, '#f0f');
  if (body.hipsVisible) ln(body.HL, body.HR, '#0f0');
  ['SL', 'SR', 'EL', 'ER', 'WL', 'WR', 'HL', 'HR'].forEach(k => pt(body[k], body.vis[k] ? '#fff' : '#f44'));
  if (state.settings.bodyFit) state.fitter.edges.forEach(e => pt(e, '#ffeb3b', 4));
  const L = state.current?.live;
  if (L) { dctx.strokeStyle = '#e9c46a'; dctx.setLineDash([8, 6]); dctx.lineWidth = 2; dctx.beginPath();
    [L.SLs, L.SRs, L.HRs, L.HLs, L.SLs].forEach((p, i) => (i ? dctx.lineTo(p[0], p[1]) : dctx.moveTo(p[0], p[1]))); dctx.stroke(); dctx.setLineDash([]); }
}

function frame(now) {
  if (!state.running) return;
  requestAnimationFrame(frame);
  const t = params.has('t') ? +params.get('t') : now / 1000; // ?t= freezes demo time (QA)
  let W, H, mirror, landmarks = null, mask = null, fresh = false;

  if (state.mode === 'demo') {
    const f = demo.frame(t);
    W = demo.w; H = demo.h; mirror = true;
    renderer.resize(W, H); renderer.uploadFrame(f.canvas);
    landmarks = f.landmarks; mask = f.mask; fresh = true;
  } else {
    if (video.readyState < 2) {
      const action = state.health.check(now, false);
      if (action === 'camera') heal('camera', 'video not ready');
      return;
    }
    W = video.videoWidth; H = video.videoHeight; mirror = state.facing === 'user';
    renderer.resize(W, H);
    if (video.currentTime !== state.lastVideoTime) {
      state.lastVideoTime = video.currentTime;
      state.health.videoFrame(now);
      renderer.uploadFrame(video);
      if (state.tracker && now - state.lastInfer >= 1000 / state.inferHz) {
        state.lastInfer = now;
        const wantMask = (state.settings.occlusion || state.settings.bodyFit) && (state.detections++ % 3 === 0); // mask read-back stalls the GPU: every 3rd frame is enough
        const r = state.tracker.detect(video, wantMask);
        state.fps.infer++;
        state.health.detection(now, !!r?.landmarks, r === null);
        if (r) { landmarks = r.landmarks; mask = r.mask; fresh = true; }
      }
    }
  }

  if (mask) { renderer.uploadMask(mask.data, mask.w, mask.h); state.lastMask = mask; }
  if (fresh) {
    const b = state.rig.update(landmarks, W, H, mirror, t);
    if (b) { state.body = b; state.bodyTime = t; }
    else if (t - state.bodyTime > 0.35) state.body = null;
  }

  const body = state.body;
  let ok = false;
  if (body && state.current) {
    if (state.settings.bodyFit && mask) state.fitter.update(state.current, body, state.lastMask, { W, H, mirror, ease: state.settings.fitEase, drape: state.settings.drape });
    else if (!state.settings.bodyFit) state.fitter.reset();
    ok = deformGarment(state.current, body, state.settings, state.settings.bodyFit ? state.fitter : null);
  }
  state.alpha += ((ok ? 1 : 0) - state.alpha) * 0.25;

  renderer.draw({
    mirror, garmentVisible: !!state.current, alpha: state.alpha, shade: state.settings.shade,
    occluders: body && ok ? [...neckOccluder(), ...occludersFor(body)] : [], useMask: true,
    ao: state.settings.ao, wrinkles: state.settings.wrinkles,
  });
  drawDebug(body, W, H);

  // status
  const f = state.fps; f.frames++;
  if (now - f.t0 > 1000) {
    const dt = (now - f.t0) / 1000;
    f.value = Math.round(f.frames / dt); const inf = Math.round(f.infer / dt);
    f.frames = 0; f.infer = 0; f.t0 = now;
    status(state.mode === 'demo' ? `Demo · ${f.value} fps` : `${f.value} fps · pose ${inf} Hz · ${state.tracker?.delegate ?? ''}`);
    if (state.mode === 'camera' && state.tracker) { // no "step into view" while the engine is still loading
      if (!body) hint('Step into view: face the camera, shoulders visible', 1200);
      else if (!body.hipsVisible) hint('Tip: step back a little so your hips are visible', 1200);
    }
    if (state.mode === 'camera' && !state.engineBusy) {
      const action = state.health.check(now, !!state.tracker);
      if (action) heal(action, 'watchdog');
    }
  }
}

function run() { if (!state.running) { state.running = true; requestAnimationFrame(frame); } }

// ---------- UI ----------
function bindSettings() {
  const s = state.settings;
  for (const k of ['size', 'length', 'offsetY', 'shade', 'minSleeveAngle', 'fitEase', 'drape', 'neckDepth', 'ao', 'wrinkles']) {
    const el = $('s_' + k), out = $('o_' + k);
    el.value = s[k]; out.textContent = (+s[k]).toFixed(k === 'minSleeveAngle' ? 0 : 2);
    el.oninput = () => { s[k] = +el.value; out.textContent = (+el.value).toFixed(k === 'minSleeveAngle' ? 0 : 2); store.save(s); };
  }
  for (const k of ['occlusion', 'debug', 'bodyFit', 'neckOcclusion']) { const el = $('s_' + k); el.checked = s[k]; el.onchange = () => { s[k] = el.checked; store.save(s); }; }
  $('btnEngine').onclick = () => { $('settings').hidden = true; heal('engine', 'manual'); };
  const m = $('s_model'); m.value = s.model;
  m.onchange = async () => {
    s.model = m.value; store.save(s);
    if (state.mode === 'camera') { try { await ensureTracker(); hint('Pose model: ' + s.model); } catch (e) { hint('Model failed to load'); } }
  };
}

$('btnSettings').onclick = () => ($('settings').hidden = !$('settings').hidden);
$('btnClose').onclick = () => ($('settings').hidden = true);
$('btnReset').onclick = () => { state.settings = { ...DEFAULTS }; store.save(state.settings); bindSettings(); };

$('btnFlip').onclick = async () => {
  state.facing = state.facing === 'user' ? 'environment' : 'user';
  try { await startCamera(); } catch (e) { hint('Could not switch camera'); state.facing = 'user'; }
};

$('btnSnap').onclick = () => {
  canvas.toBlob(async (blob) => {
    if (!blob) return;
    const file = new File([blob], 'try-on.png', { type: 'image/png' });
    try { if (navigator.canShare?.({ files: [file] })) { await navigator.share({ files: [file], title: 'My try-on' }); return; } } catch { /* fall through to download */ }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'try-on.png'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, 'image/png');
};

function showStartError(msg, e) {
  const err = $('startError'); err.textContent = msg; err.hidden = false;
  const d = $('diag'); d.hidden = false;
  d.querySelector('pre').textContent = JSON.stringify({ error: e ? `${e.name}: ${e.message}` : null, ...environmentReport() }, null, 1);
}

$('btnStart').onclick = async () => {
  $('startError').hidden = true; $('diag').hidden = true;
  // 1. Camera (called straight from the tap: required by iOS)
  try {
    status('Starting camera…');
    await startCamera();
  } catch (e) {
    console.error(e); stopCamera();
    showStartError(explainCameraError(e), e);
    return;
  }
  $('start').hidden = true; $('btnFlip').hidden = false; $('btnSnap').hidden = false;
  run(); // show the live camera right away, even while the pose engine loads
  // 2. Pose engine
  const env = environmentReport();
  if (!env.wasmSimd) { hint('This device is too old for the pose engine (needs iOS 16.4+ / a recent browser).', 8000); status('Camera only'); return; }
  state.health.reset(performance.now());
  await startEngine();
};

// Starts the pose engine; on failure shows why (per download source) with a Retry button
async function startEngine() {
  $('engineError').hidden = true;
  try { await ensureTracker(); }
  catch (e) {
    console.error(e); status('Camera only');
    const box = $('engineError');
    box.querySelector('pre').textContent = String(e.message || e);
    box.hidden = false;
  }
};
$('btnEngineRetry').onclick = () => startEngine();
$('btnCopyDiag').onclick = () => {
  const t = $('diag').querySelector('pre').textContent;
  navigator.clipboard?.writeText(t).then(() => hint('Copied'), () => hint('Select the text and copy it'));
};

$('btnDemo').onclick = () => { state.mode = 'demo'; $('start').hidden = true; $('btnSnap').hidden = false; state.rig.reset(); run(); };

// Battery: pause when the tab is hidden
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { state.running = false; state.health.hidden(performance.now()); if (state.mode === 'camera') video.pause(); }
  else if (state.mode) {
    if (state.mode === 'camera') {
      // iOS ends the camera track when the app goes to the background: reopen it
      const live = state.stream?.getVideoTracks().some(t => t.readyState === 'live');
      if (!live) startCamera().catch(e => hint(explainCameraError(e), 6000));
      else video.play().catch(() => {});
      const now = performance.now();
      const wasAway = state.health.resumed(now);
      state.health.reset(now);
      state.rig.reset(); state.fitter.reset(); state.body = null;
      // Android/iOS may drop the engine's GPU context in the background without any error: rebuild it
      // (fast: wasm + model are already in memory).
      if (wasAway && state.tracker) heal('engine', 'resumed from background');
    }
    run();
  }
});

// ---------- Offline (service worker) ----------
function registerOffline() {
  if (!('serviceWorker' in navigator) || params.has('nosw')) return;
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type !== 'offline-status') return;
    if (e.data.ready) hint('✓ Ready to use offline', 4000);
    else hint('Saved for offline, except: ' + e.data.failed.join(', '), 6000);
  });
  navigator.serviceWorker.register('sw.js').catch(err => console.warn('service worker failed', err));
}
window.addEventListener('offline', () => hint('Offline: running from the saved copy', 3000));

// ---------- Boot ----------
(async function boot() {
  try { renderer = new Renderer(canvas); }
  catch (e) { $('startError').textContent = e.message; $('startError').hidden = false; $('btnStart').disabled = true; $('btnDemo').disabled = true; return; }
  bindSettings();
  try { await initCatalog(); } catch (e) { console.error(e); hint('Could not load the catalog'); }
  if (params.has('demo')) $('btnDemo').click();
  if (params.has('debug')) { state.settings.debug = true; $('s_debug').checked = true; }
  window.__tryon = state; // handy for debugging in the console
  registerOffline();
})();
