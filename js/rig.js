// Converts MediaPipe pose landmarks into a smoothed, mirror-aware "body frame" in display pixels.
// "L"/"R" always mean SCREEN left/right, so garment image-left maps to screen-left
// (garment prints and text stay readable in the selfie mirror).
import { PointSmoother } from './oneEuro.js';

// MediaPipe Pose indices (person's anatomical side)
const P = { lShoulder: 11, rShoulder: 12, lElbow: 13, rElbow: 14, lWrist: 15, rWrist: 16,
  lIndex: 19, rIndex: 20, lHip: 23, rHip: 24 };

const JOINTS = ['SL', 'SR', 'EL', 'ER', 'WL', 'WR', 'IL', 'IR', 'HL', 'HR'];

function sideMap(mirror) {
  // Mirrored selfie view: the person's LEFT side appears on screen LEFT.
  const a = mirror
    ? [P.lShoulder, P.rShoulder, P.lElbow, P.rElbow, P.lWrist, P.rWrist, P.lIndex, P.rIndex, P.lHip, P.rHip]
    : [P.rShoulder, P.lShoulder, P.rElbow, P.lElbow, P.rWrist, P.lWrist, P.rIndex, P.lIndex, P.rHip, P.lHip];
  return Object.fromEntries(JOINTS.map((k, i) => [k, a[i]]));
}

class Hysteresis {
  constructor(on = 0.6, off = 0.4) { this.on = on; this.off = off; this.state = false; }
  update(v) { this.state = this.state ? v > this.off : v > this.on; return this.state; }
}

export class BodyRig {
  constructor() {
    this.smooth = new PointSmoother(JOINTS.length, { minCutoff: 1.0, beta: 0.015 });
    this.vis = Object.fromEntries(JOINTS.map(k => [k, new Hysteresis()]));
    this.lastSeen = -1;
  }

  reset() { this.smooth.reset(); this.lastSeen = -1; }

  /**
   * @param {Array<{x,y,visibility}>|null} lm normalized landmarks (33) or null
   * @returns body object or null
   */
  update(lm, W, H, mirror, tSec) {
    if (!lm) return null;
    const map = sideMap(mirror);
    const out = { W, H, vis: {} };
    JOINTS.forEach((k, i) => {
      const p = lm[map[k]];
      const x = (mirror ? 1 - p.x : p.x) * W, y = p.y * H;
      const v = p.visibility ?? 1;
      out[k] = this.smooth.filter(i, x, y, tSec);
      out.vis[k] = this.vis[k].update(v);
    });
    if (!out.vis.SL || !out.vis.SR) return null;
    this.lastSeen = tSec;
    out.shoulderWidth = Math.hypot(out.SR[0] - out.SL[0], out.SR[1] - out.SL[1]);
    if (out.shoulderWidth < 8) return null;
    out.hipsVisible = out.vis.HL && out.vis.HR && out.HL[1] < H * 1.05 && out.HR[1] < H * 1.05;
    return out;
  }
}
