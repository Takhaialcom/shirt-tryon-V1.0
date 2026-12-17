// MediaPipe PoseLandmarker wrapper (self-hosted runtime, GPU with CPU fallback).
import { FilesetResolver, PoseLandmarker } from '../vendor/mediapipe/vision_bundle.mjs';

const REMOTE = {
  lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task',
  full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
};

async function exists(url) {
  try { const r = await fetch(url, { method: 'HEAD' }); return r.ok; } catch { return false; }
}

export class PoseTracker {
  constructor() { this.landmarker = null; this.maskBuf = null; this.lastTs = 0; }

  async init({ model = 'lite', withMask = true, onStatus = () => {} } = {}) {
    onStatus('Loading pose engine…');
    const fileset = await FilesetResolver.forVisionTasks(new URL('../vendor/mediapipe/wasm', import.meta.url).href);
    // Prefer a self-hosted model (models/pose_landmarker_<model>.task), else Google's CDN
    const local = new URL(`../models/pose_landmarker_${model}.task`, import.meta.url).href;
    const modelAssetPath = (await exists(local)) ? local : REMOTE[model];
    onStatus('Loading pose model…');
    const make = (delegate) => PoseLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath, delegate },
      runningMode: 'VIDEO', numPoses: 1,
      minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
      outputSegmentationMasks: withMask,
    });
    try { this.landmarker = await make('GPU'); this.delegate = 'GPU'; }
    catch (e) { console.warn('GPU delegate failed, using CPU', e); this.landmarker = await make('CPU'); this.delegate = 'CPU'; }
    this.withMask = withMask;
  }

  /** @returns {{landmarks, mask?:{data,w,h}}|null} */
  detect(video, wantMask) {
    if (!this.landmarker) return null;
    let ts = performance.now();
    if (ts <= this.lastTs) ts = this.lastTs + 1; // timestamps must be strictly increasing
    this.lastTs = ts;
    const res = this.landmarker.detectForVideo(video, ts);
    const out = { landmarks: res.landmarks?.[0] || null };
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

  close() { this.landmarker?.close(); this.landmarker = null; }
}
