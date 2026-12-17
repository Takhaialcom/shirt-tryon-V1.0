// Silhouette body-fit: measures the person's real torso width (left/right edge per row) from the
// segmentation mask, so the shirt hugs the body instead of staying a flat quad.
// Output: per-row width scales consumed by deformGarment(). Self-contained; no other module depends on it.

const ROWS = 14;

const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

function distToSeg(p, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1];
  const t = clamp(((p[0] - a[0]) * abx + (p[1] - a[1]) * aby) / (abx * abx + aby * aby || 1), 0, 1);
  return Math.hypot(p[0] - a[0] - abx * t, p[1] - a[1] - aby * t);
}

export class BodyFitter {
  constructor() {
    this.rows = ROWS;
    this.v = new Float32Array(ROWS);       // torso v of each row
    this.sL = new Float32Array(ROWS).fill(1);
    this.sR = new Float32Array(ROWS).fill(1);
    this.edges = [];                        // debug points
    this.active = false;
  }

  reset() { this.sL.fill(1); this.sR.fill(1); this.active = false; }

  /**
   * @param g garment (uses g.live quad from the last deform and g.armpit)
   * @param body rig output (display px)
   * @param mask {data:Uint8Array,w,h} raw-camera orientation
   * @param opt {W,H,mirror,ease,drape}  drape 0 = follow body (slim fit), 1 = hang from the chest (regular fit)
   */
  update(g, body, mask, opt) {
    const L = g.live;
    if (!L || !mask || !body) { this.decay(); return this; }
    const { W, H, mirror, ease, drape = 0.6 } = opt;
    const sx = mask.w / W, sy = mask.h / H;
    const sample = (x, y) => {
      const mx = Math.round((mirror ? W - x : x) * sx), my = Math.round(y * sy);
      if (mx < 0 || my < 0 || mx >= mask.w || my >= mask.h) return 0;
      return mask.data[my * mask.w + mx];
    };
    const arms = [];
    for (const s of ['L', 'R']) {
      if (body.vis['E' + s]) arms.push([body['S' + s], body['E' + s]]);
      if (body.vis['E' + s] && body.vis['W' + s]) arms.push([body['E' + s], body['W' + s]]);
    }
    const armR = body.shoulderWidth * 0.17;
    const v0 = g.armpit + 0.04, v1 = 1.0;
    const rawL = new Float32Array(ROWS).fill(NaN), rawR = new Float32Array(ROWS).fill(NaN);
    this.edges = [];

    for (let i = 0; i < ROWS; i++) {
      const v = v0 + (v1 - v0) * (i / (ROWS - 1));
      this.v[i] = v;
      const PL = [(1 - v) * L.SLs[0] + v * L.HLs[0], (1 - v) * L.SLs[1] + v * L.HLs[1]];
      const PR = [(1 - v) * L.SRs[0] + v * L.HRs[0], (1 - v) * L.SRs[1] + v * L.HRs[1]];
      const C = [(PL[0] + PR[0]) / 2, (PL[1] + PR[1]) / 2];
      const dx = PR[0] - PL[0], dy = PR[1] - PL[1], half = Math.hypot(dx, dy) / 2;
      if (half < 4 || C[1] > H - 2) continue;
      const dir = [dx / (2 * half), dy / (2 * half)];
      if (sample(C[0], C[1]) < 128) continue; // centre isn't on the person
      const step = Math.max(1, half * 0.025);
      for (const side of [-1, 1]) {
        let found = NaN;
        for (let s = half * 0.45; s <= half * 1.6; s += step) {
          if (sample(C[0] + dir[0] * s * side, C[1] + dir[1] * s * side) < 128) { found = s; break; }
        }
        if (Number.isNaN(found)) continue; // merged with an arm or the frame edge
        const E = [C[0] + dir[0] * found * side, C[1] + dir[1] * found * side];
        if (arms.some(([a, b]) => distToSeg(E, a, b) < armR)) continue; // arm touching the side
        (side < 0 ? rawL : rawR)[i] = clamp((found * ease) / half, 0.7, 1.35);
        this.edges.push(E);
      }
    }

    const fill = (raw) => { // interpolate missing rows from valid neighbours
      const idx = []; raw.forEach((x, i) => { if (!Number.isNaN(x)) idx.push(i); });
      if (idx.length < 3) return null;
      const out = new Float32Array(ROWS);
      for (let i = 0; i < ROWS; i++) {
        let a = -1, b = -1;
        for (const k of idx) { if (k <= i) a = k; if (k >= i && b < 0) b = k; }
        out[i] = a < 0 ? raw[b] : b < 0 ? raw[a] : a === b ? raw[a] : raw[a] + (raw[b] - raw[a]) * (i - a) / (b - a);
      }
      const sm = out.slice(); // [1,2,1] spatial smoothing
      for (let i = 1; i < ROWS - 1; i++) sm[i] = (out[i - 1] + 2 * out[i] + out[i + 1]) / 4;
      // drape: fabric hangs from the widest point above instead of following the waist in
      let hang = sm[0];
      for (let i = 0; i < ROWS; i++) {
        hang = Math.max(sm[i], hang - 0.012);
        sm[i] = sm[i] + (hang - sm[i]) * drape;
      }
      return sm;
    };
    const fl = fill(rawL), fr = fill(rawR);
    // if one side is hidden (arm), mirror the other side for symmetry
    const tl = fl || fr, tr = fr || fl;
    if (!tl) { this.decay(); return this; }
    for (let i = 0; i < ROWS; i++) {
      this.sL[i] += (tl[i] - this.sL[i]) * 0.35;
      this.sR[i] += (tr[i] - this.sR[i]) * 0.35;
    }
    this.active = true;
    return this;
  }

  decay() { for (let i = 0; i < ROWS; i++) { this.sL[i] += (1 - this.sL[i]) * 0.1; this.sR[i] += (1 - this.sR[i]) * 0.1; } }

  /** width scale at torso v for side (u<0.5 → left) */
  scaleAt(v, left) {
    const s = left ? this.sL : this.sR, V = this.v;
    if (v <= V[0]) return s[0];
    if (v >= V[ROWS - 1]) return s[ROWS - 1];
    const f = (v - V[0]) / (V[ROWS - 1] - V[0]) * (ROWS - 1), i = Math.floor(f), t = f - i;
    return s[i] + (s[i + 1] - s[i]) * t;
  }
}
