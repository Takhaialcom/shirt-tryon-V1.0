// MediaPipe PoseLandmarker wrapper (self-hosted runtime, GPU with CPU fallback).
// v1.3: model bytes downloaded once with progress and cached (Cache Storage) → fast, reliable restarts;
//       no GPU/CPU double-instance race; warm-up pass so the first real frame is fast; health counters.
import { FilesetResolver, PoseLandmarker } from '../vendor/mediapipe/vision_bundle.mjs';

const REMOTE = {
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
};
const CACHE = 'tryon-models-v1';

let filesetPromise = null; // the wasm runtime is loaded once per page
const getFileset = () => (filesetPromise ??= FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/wasm', import.meta.url).href));
const modelBytes = {};     // in-memory copy per model, reused by re-inits

// Downloads with progress; aborts if no data arrives for `stallMs` (stuck Wi-Fi proxies / filters).
async function fetchWithProgress(url, onProgress, { stallMs = 20000, reload = false } = {}) {
  const ctl = new AbortController();
  let timer = setTimeout(() => ctl.abort(), stallMs);
  const kick = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), stallMs); };
  try {
    const res = await fetch(url, { signal: ctl.signal, cache: reload ? 'reload' : 'default' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const total = +res.headers.get('content-length') || 0;
    if (!res.body) return new Uint8Array(await res.arrayBuffer());
    const reader = res.body.getReader(), chunks = [];
    let got = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      kick();
      chunks.push(value); got += value.length;
      onProgress(total ? Math.min(99, Math.round((got / total) * 100)) : Math.round(got / 1e6 * 10) / 10 + ' MB');
    }
    const out = new Uint8Array(got); let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`stalled (no data for ${stallMs / 1000}s)`);
    throw e;
  } finally { clearTimeout(timer); }
}

/** A real .task model is a ZIP archive ("PK" near the start). Block pages / captive portals return HTML. */
function checkModel(bytes) {
  if (bytes.length < 1e6) {
    const head = new TextDecoder().decode(bytes.subarray(0, 200)).toLowerCase();
    if (head.includes('<html') || head.includes('<!doctype')) throw new Error('got a web page instead of the model (network filter or Wi-Fi login page?)');
    throw new Error(`file too small (${bytes.length} bytes)`);
  }
  const h = bytes.subarray(0, 8);
  for (let i = 0; i < 7; i++) if (h[i] === 0x50 && h[i + 1] === 0x4b) return;
  throw new Error('file is not a pose model');
}

/** Download sources, in order: your site (.task, then .bin copy), jsDelivr mirror of your GitHub repo, Google. */
function modelSources(model) {
  const name = `pose_landmarker_${model}`;
  const list = [
    new URL(`../models/${name}.task`, import.meta.url).href,
    new URL(`../models/${name}.bin`, import.meta.url).href, // optional copy: some networks block ".task"
  ];
  const m = location.hostname.match(/^([^.]+)\.github\.io$/i);
  if (m) { // same file from your repo, via a different CDN
    const user = m[1], seg = location.pathname.split('/').filter(Boolean)[0];
    const repo = seg && !seg.includes('.') ? seg : `${user}.github.io`;
    list.push(`https://cdn.jsdelivr.net/gh/${user}/${repo}@main/models/${name}.task`);
  }
  list.push(REMOTE[model]);
  return list;
}

export const lastModelReport = []; // shown in diagnostics

async function loadModel(model, onStatus) {
  if (modelBytes[model]) return modelBytes[model];
  let cache = null;
  try { cache = await caches.open(CACHE); } catch { /* Cache Storage unavailable (private mode) */ }
  const sources = modelSources(model);
  lastModelReport.length = 0;
  // 1. any previously saved copy
  if (cache) for (const url of sources) {
    try {
      const hit = await cache.match(url);
      if (!hit) continue;
      const bytes = new Uint8Array(await hit.arrayBuffer());
      checkModel(bytes);
      onStatus('Loading pose model…');
      return (modelBytes[model] = bytes);
    } catch { try { await cache.delete(url); } catch { /* ignore */ } }
  }
  // 2. download
  for (const url of sources) {
    const label = url.includes('googleapis') ? 'Google' : url.includes('jsdelivr') ? 'jsDelivr' : url.split('/').pop();
    for (const reload of [false, true]) { // retry once bypassing the browser cache (it may hold a block page)
      try {
        const bytes = await fetchWithProgress(url, (p) => onStatus(`Downloading pose model (${label})… ${p}${typeof p === 'number' ? '%' : ''}`), { reload });
        checkModel(bytes);
        // the service worker already keeps a saved copy of our own files: don't store it twice
        const swHandles = !!navigator.serviceWorker?.controller && new URL(url).origin === location.origin;
        if (!swHandles) { try { await cache?.put(url, new Response(bytes, { headers: { 'content-type': 'application/octet-stream' } })); } catch { /* quota */ } }
        lastModelReport.push(`${label}: OK`);
        return (modelBytes[model] = bytes);
      } catch (e) {
        lastModelReport.push(`${label}${reload ? ' (retry)' : ''}: ${e.message || e}`);
        console.warn('model source failed', url, e);
        if (/HTTP 404/.test(e.message)) break; // not there: no point retrying
      }
    }
  }
  throw new Error('Could not download the pose model.\n' + lastModelReport.join('\n'));
}

export class PoseTracker {
  constructor() { this.landmarker = null; this.maskBuf = null; this.lastTs = 0; this.errors = 0; this.stats = { frames: 0, poses: 0 }; }

  async init({ model = 'lite', withMask = true, onStatus = () => {}, preferCPU = false } = {}) {
    onStatus('Loading pose engine…');
    const fileset = await getFileset();
    const bytes = await loadModel(model, onStatus);
    const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer: bytes, delegate },
      runningMode: 'VIDEO', numPoses: 1,
      // slightly permissive: easier first lock; the rig's visibility hysteresis removes the noise
      minPoseDetectionConfidence: 0.4, minPosePresenceConfidence: 0.4, minTrackingConfidence: 0.4,
      outputSegmentationMasks: withMask,
    });
    this._make = make; this.withMask = withMask; this.model = model;

    onStatus('Starting pose engine…');
    if (!preferCPU) {
      // The model is already in memory, so this time only covers GPU setup.
      // On timeout we don't leave the GPU instance running alongside a CPU one.
      let timedOut = false;
      const gpu = make('GPU');
      const timer = new Promise((_, rej) => setTimeout(() => { timedOut = true; rej(new Error('GPU init timeout')); }, 20000));
      try { this.landmarker = await Promise.race([gpu, timer]); this.delegate = 'GPU'; }
      catch (e) {
        console.warn('GPU delegate failed, using CPU', e);
        if (timedOut) gpu.then(l => l.close()).catch(() => {});
      }
    }
    if (!this.landmarker) { onStatus('Starting pose engine (CPU)…'); this.landmarker = await make('CPU'); this.delegate = 'CPU'; }
    this.warmUp();
  }

  /** One detection on a blank frame so shaders/kernels are compiled before the user sees anything. */
  warmUp() {
    try {
      const c = document.createElement('canvas'); c.width = 256; c.height = 256;
      const g = c.getContext('2d'); g.fillStyle = '#808080'; g.fillRect(0, 0, 256, 256);
      this.detect(c, false);
    } catch (e) { console.warn('warm-up failed', e); }
    this.stats = { frames: 0, poses: 0 };
  }

  /** @returns {{landmarks, mask?:{data,w,h}}|null} */
  detect(video, wantMask) {
    if (!this.landmarker) return null;
    let ts = performance.now();
    if (ts <= this.lastTs) ts = this.lastTs + 1; // timestamps must be strictly increasing
    this.lastTs = ts;
    let res;
    try { res = this.landmarker.detectForVideo(video, ts); this.errors = 0; }
    catch (e) {
      console.warn('detect failed', e);
      this.errors++;
      return null; // app-level watchdog decides when to rebuild the engine
    }
    this.stats.frames++;
    const out = { landmarks: res.landmarks?.[0] || null };
    if (out.landmarks) this.stats.poses++;
    const m = res.segmentationMasks?.[0];
    if (m) {
      if (wantMask && out.landmarks) {
        const f = m.getAsFloat32Array(), n = f.length;
        if (!this.maskBuf || this.maskBuf.length !== n) this.maskBuf = new Uint8Array(n);
        for (let i = 0; i < n; i++) this.maskBuf[i] = f[i] * 255;
        out.mask = { data: this.maskBuf, w: m.width, h: m.height };
      }
      res.segmentationMasks.forEach(mm => mm.close()); // avoid GPU memory leaks
    }
    return out;
  }

  close() { try { this.landmarker?.close(); } catch { /* already gone */ } this.landmarker = null; }
}
