// Service worker: makes the try-on work OFFLINE after the first online visit.
// - On install: saves the app (pages, scripts, styles, engine .wasm, lite model, catalog shirts).
// - Big files (engine, models, images): served from the saved copy (cache-first).
// - Pages/scripts/catalog: served from the saved copy instantly, refreshed in the background
//   when online (stale-while-revalidate), so updates arrive on the next launch.
// Bump VERSION when you deploy a new version of the code.
const VERSION = 'tryon-v1.5.0';
const CORE = [
  './', 'index.html', 'calibrate.html', 'check.html', 'css/style.css',
  'js/app.js', 'js/camera.js', 'js/calibrate.js', 'js/demo.js', 'js/fit.js', 'js/garment.js',
  'js/health.js', 'js/oneEuro.js', 'js/renderer.js', 'js/rig.js', 'js/tracker.js',
  'vendor/mediapipe/vision_bundle.mjs', 'vendor/mediapipe/wasm/vision_wasm_internal.js',
  'vendor/mediapipe/wasm/vision_wasm_internal.wasm',
  'garments/manifest.json', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png',
];
// The model: first name that downloads wins (a .bin copy gets through networks that block ".task")
const MODEL = ['models/pose_landmarker_lite.task', 'models/pose_landmarker_lite.bin'];
const BIG = /\.(wasm|task|bin|png|jpg|jpeg|webp)$/i;

const notify = async (msg) => (await self.clients.matchAll({ includeUncontrolled: true })).forEach(c => c.postMessage(msg));

async function precache() {
  const cache = await caches.open(VERSION);
  const failed = [];
  const save = async (url) => {
    try {
      const res = await fetch(url, { cache: 'reload' });
      if (!res.ok) throw new Error(res.status);
      await cache.put(url, res);
      return true;
    } catch { failed.push(url); return false; }
  };
  await Promise.all(CORE.map(save));
  // catalog shirt images listed in the manifest
  try {
    const m = await (await cache.match('garments/manifest.json'))?.json();
    await Promise.all((m?.garments || []).map(g => save(g.image)));
  } catch { /* manifest missing */ }
  // model: store under the .task name whichever copy got through
  let modelOk = false;
  for (const url of MODEL) {
    try {
      const res = await fetch(url, { cache: 'reload' });
      const buf = res.ok ? await res.arrayBuffer() : null;
      const b = buf && new Uint8Array(buf, 0, 8);
      if (b && [...b].some((v, i) => v === 0x50 && b[i + 1] === 0x4b)) { // ZIP signature, not a block page
        const r = new Response(buf, { headers: { 'content-type': 'application/octet-stream' } });
        await cache.put(MODEL[0], r.clone()); await cache.put(url, r);
        modelOk = true; break;
      }
    } catch { /* try next */ }
  }
  if (!modelOk) failed.push('model');
  return failed;
}

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const failed = await precache();
    await notify({ type: 'offline-status', ready: failed.length === 0, failed });
    self.skipWaiting();
  })());
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k.startsWith('tryon-v') && k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return; // Google/jsDelivr/telemetry: not handled here
  const key = url.pathname.endsWith('/') ? new URL('./', self.registration.scope).href : url.href.split('?')[0];

  if (BIG.test(url.pathname)) { // cache-first
    e.respondWith((async () => {
      const cache = await caches.open(VERSION);
      const hit = await cache.match(key) || (url.pathname.endsWith('.bin') ? null : await cache.match(key.replace(/\.task$/, '.bin')));
      if (hit) return hit;
      const res = await fetch(req);
      if (res.ok) cache.put(key, res.clone());
      return res;
    })());
    return;
  }
  // stale-while-revalidate (pages, scripts, styles, catalog)
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(key, { ignoreSearch: true }) || (req.mode === 'navigate' ? await cache.match(new URL('index.html', self.registration.scope).href) : null);
    const net = fetch(req).then(res => { if (res.ok) cache.put(key, res.clone()); return res; }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    return (await net) || new Response('Offline and not saved yet. Open the app once while online.', { status: 503, headers: { 'content-type': 'text/plain' } });
  })());
});
