// Garment = product PNG + 6 anchors. Builds a grid mesh once and deforms it every frame
// with 2D linear-blend skinning: torso = bilinear quad warp, sleeves = similarity transforms.

const GRID_X = 36, GRID_Y = 32;

// Cylindrical wrap: compresses the torso texture towards its sides like fabric wrapping a body.
// w=0 → identity (use for ghost-mannequin / 3D-shaped photos), ~0.3–0.5 for flat-lay photos.
function wrapU(u, w) {
  if (w <= 0.001) return u;
  const c = u - 0.5, a = Math.PI * w, n = 2 * Math.sin(a / 2);
  if (Math.abs(c) <= 0.5) return 0.5 + Math.sin(c * a) / n;
  const slope = a * Math.cos(a / 2) / n, edge = Math.sign(c) * 0.5;
  return 0.5 + edge + (c - edge) * slope;
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const mul = (a, s) => [a[0] * s, a[1] * s];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const len = a => Math.hypot(a[0], a[1]);
const norm = a => { const l = len(a) || 1; return [a[0] / l, a[1] / l]; };
const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const smoothstep = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

function bilerp(A, B, C, D, u, v) { // A=top-left, B=top-right, C=bottom-right, D=bottom-left
  const top = add(mul(A, 1 - u), mul(B, u)), bot = add(mul(D, 1 - u), mul(C, u));
  return add(mul(top, 1 - v), mul(bot, v));
}

function invBilerp(A, B, C, D, p) {
  let u = (p[0] - A[0]) / (B[0] - A[0]), v = (p[1] - A[1]) / (D[1] - A[1]);
  for (let i = 0; i < 12; i++) {
    const f = sub(bilerp(A, B, C, D, u, v), p);
    const fu = add(mul(sub(B, A), 1 - v), mul(sub(C, D), v));
    const fv = sub(add(mul(D, 1 - u), mul(C, u)), add(mul(A, 1 - u), mul(B, u)));
    const det = fu[0] * fv[1] - fu[1] * fv[0];
    if (Math.abs(det) < 1e-9) break;
    u -= (f[0] * fv[1] - f[1] * fv[0]) / det;
    v -= (fu[0] * f[1] - fu[1] * f[0]) / det;
  }
  return [u, v];
}

export async function loadManifest(url) {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new Error(`manifest ${res.status}`);
  const m = await res.json();
  let custom = [];
  try { custom = JSON.parse(localStorage.getItem('tryon.customGarments') || '[]'); } catch { /* storage unavailable */ }
  return [...m.garments, ...custom.map(g => ({ ...g, custom: true }))];
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('image failed: ' + String(src).slice(0, 80)));
    img.src = src;
  });
}

export async function loadGarment(entry) {
  const img = await loadImage(entry.image);
  const iw = img.naturalWidth, ih = img.naturalHeight;
  const A = Object.fromEntries(Object.entries(entry.anchors).map(([k, v]) => [k, [v[0] * iw, v[1] * ih]]));
  const armpit = entry.armpit ?? 0.33;
  const wrap = entry.wrap ?? 0;

  // Coverage map to cull fully transparent cells
  const cv = document.createElement('canvas');
  cv.width = GRID_X * 4; cv.height = GRID_Y * 4;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(img, 0, 0, cv.width, cv.height);
  const alpha = cx.getImageData(0, 0, cv.width, cv.height).data;
  const cellUsed = (gx, gy) => {
    for (let y = gy * 4 - 1; y < gy * 4 + 5; y++) for (let x = gx * 4 - 1; x < gx * 4 + 5; x++) {
      if (x < 0 || y < 0 || x >= cv.width || y >= cv.height) continue;
      if (alpha[(y * cv.width + x) * 4 + 3] > 4) return true;
    }
    return false;
  };

  const nV = (GRID_X + 1) * (GRID_Y + 1);
  const uv = new Float32Array(nV * 2), tuv = new Float32Array(nV * 2), wL = new Float32Array(nV), wR = new Float32Array(nV);
  const rest = new Float32Array(nV * 2);
  const shade = new Float32Array(nV * 2); // (ambient occlusion, wrinkle-transfer mask)
  const restSW = len(sub(A.shoulderR, A.shoulderL));
  const sideOut = (S, Hh, outSign) => { // outward unit normal of side line S->H
    const d = norm(sub(Hh, S)); return outSign < 0 ? [-d[1], d[0]] : [d[1], -d[0]];
  };
  const nLeft = sideOut(A.shoulderL, A.hipL, -1), nRight = sideOut(A.shoulderR, A.hipR, 1);
  // make sure normals point away from the torso centre
  const tc = mid(mid(A.shoulderL, A.shoulderR), mid(A.hipL, A.hipR));
  if (dot(nLeft, sub(A.shoulderL, tc)) < 0) { nLeft[0] *= -1; nLeft[1] *= -1; }
  if (dot(nRight, sub(A.shoulderR, tc)) < 0) { nRight[0] *= -1; nRight[1] *= -1; }

  const sleeveW = (p, S, Cuff, n, v) => {
    const bone = sub(Cuff, S), bl = len(bone);
    const t = dot(sub(p, S), bone) / (bl * bl);
    const d = dot(sub(p, S), n) / restSW - Math.max(0, v - armpit) * 0.5;
    return smoothstep(0.02, 0.3, t) * smoothstep(-0.03, 0.05, d);
  };

  const pitL = bilerp(A.shoulderL, A.shoulderR, A.hipR, A.hipL, 0, armpit);
  const pitR = bilerp(A.shoulderL, A.shoulderR, A.hipR, A.hipL, 1, armpit);
  for (let j = 0; j <= GRID_Y; j++) for (let i = 0; i <= GRID_X; i++) {
    const k = j * (GRID_X + 1) + i;
    const u = i / GRID_X, v = j / GRID_Y, p = [u * iw, v * ih];
    uv[2 * k] = u; uv[2 * k + 1] = v;
    rest[2 * k] = p[0]; rest[2 * k + 1] = p[1];
    const [tu, tv] = invBilerp(A.shoulderL, A.shoulderR, A.hipR, A.hipL, p);
    tuv[2 * k] = tu; tuv[2 * k + 1] = tv;
    wL[k] = sleeveW(p, A.shoulderL, A.sleeveL, nLeft, tv);
    wR[k] = sleeveW(p, A.shoulderR, A.sleeveR, nRight, tv);
    const s = wL[k] + wR[k]; if (s > 1) { wL[k] /= s; wR[k] /= s; }
    tuv[2 * k] = wrapU(tu, wrap);
    // body-shaped shading: darker torso sides (rim) and armpits
    const wt = 1 - wL[k] - wR[k];
    const rim = smoothstep(0.3, 0.52, Math.abs(tu - 0.5)) * wt;
    const pitD = Math.min(len(sub(p, pitL)), len(sub(p, pitR))) / restSW;
    const pit = 1 - smoothstep(0.0, 0.14, pitD);
    shade[2 * k] = 1 - 0.5 * rim - 0.4 * pit;
    shade[2 * k + 1] = Math.max(0, 1 - 0.9 * rim - 0.5 * pit);
  }

  // Triangles of used cells; torso first, sleeves last (sleeves overlap torso when arms are down)
  const tris = [];
  for (let j = 0; j < GRID_Y; j++) for (let i = 0; i < GRID_X; i++) {
    if (!cellUsed(i, j)) continue;
    const a = j * (GRID_X + 1) + i, b = a + 1, c = a + GRID_X + 1, d = c + 1;
    const w = Math.max(wL[a] + wR[a], wL[b] + wR[b], wL[c] + wR[c], wL[d] + wR[d]);
    tris.push({ w, idx: [a, c, b, b, c, d] });
  }
  tris.sort((x, y) => x.w - y.w);
  const indices = new Uint16Array(tris.length * 6);
  tris.forEach((t, n) => indices.set(t.idx, n * 6));

  // Optional neck anchors (collar opening corners + front collar centre) for neck occlusion
  let neck = null;
  if (A.neckL && A.neckR && A.neck) {
    const q = (p) => { const [a, b] = invBilerp(A.shoulderL, A.shoulderR, A.hipR, A.hipL, p); return [wrapU(a, wrap), b]; };
    neck = { L: q(A.neckL), R: q(A.neckR), C: q(A.neck) };
  }

  return {
    entry, img, iw, ih, anchors: A, restSW, uv, tuv, wL, wR, rest, indices, shade, armpit, neck,
    vertexCount: nV, positions: new Float32Array(nV * 2),
    restHipW: len(sub(A.hipR, A.hipL)),
    restTorsoLen: len(sub(mid(A.hipL, A.hipR), mid(A.shoulderL, A.shoulderR))),
  };
}

const DEG = Math.PI / 180;

/**
 * Deform the garment onto the body. Writes display-pixel positions into g.positions.
 * settings: { size, length, offsetY }
 * Returns false if the pose can't host the garment (e.g. user turned their back).
 */
export function deformGarment(g, body, settings, fitter = null) {
  const sw = body.shoulderWidth;
  const right = norm(sub(body.SR, body.SL));
  if (right[0] < 0.25) return false; // turned away / sideways too far
  const cJ = mid(body.SL, body.SR);
  const hipsC = body.hipsVisible ? mid(body.HL, body.HR) : null;
  let down = hipsC ? norm(sub(hipsC, cJ)) : [-right[1], right[0]];
  if (dot(down, [-right[1], right[0]]) < 0.5) down = [-right[1], right[0]]; // reject implausible lean

  const scaleS = settings.size * 1.12;          // joint centres → garment shoulder seams
  const shift = add(mul(down, settings.offsetY * sw), mul(down, -0.07 * sw)); // seam sits above the joint
  const SLs = add(add(cJ, mul(sub(body.SL, cJ), scaleS)), shift);
  const SRs = add(add(cJ, mul(sub(body.SR, cJ), scaleS)), shift);
  const liveSW = sw * scaleS;
  const k = liveSW / g.restSW;

  // Torso length: real hips when visible, otherwise body proportion estimate
  const torsoLen = (hipsC ? len(sub(hipsC, cJ)) : 1.45 * sw) * settings.length;
  const hipDir = body.hipsVisible ? norm(sub(body.HR, body.HL)) : right;
  const hipW = Math.max(g.restHipW * k, body.hipsVisible ? len(sub(body.HR, body.HL)) * 1.5 * settings.size : 0);
  const hipC = add(add(cJ, mul(down, torsoLen)), shift);
  const HLs = sub(hipC, mul(hipDir, hipW / 2)), HRs = add(hipC, mul(hipDir, hipW / 2));

  // Sleeves: similarity transform pivoting at the shoulder seam, aimed at the elbow
  const sleeve = (side) => {
    const isL = side === 'L';
    const Or = isL ? g.anchors.shoulderL : g.anchors.shoulderR;
    const Ar = isL ? g.anchors.sleeveL : g.anchors.sleeveR;
    const restDir = norm(sub(Ar, Or));
    const outSign = isL ? -1 : 1;
    let dir;
    if (body.vis[isL ? 'EL' : 'ER']) dir = norm(sub(body[isL ? 'EL' : 'ER'], body[isL ? 'SL' : 'SR']));
    else { // keep the garment's rest angle relative to the torso
      const rl = [dot(restDir, [1, 0]), dot(restDir, [0, 1])];
      dir = add(mul(right, rl[0]), mul(down, rl[1]));
    }
    // clamp the arm angle relative to the torso to limit sleeve/torso overlap
    let phi = Math.atan2(dot(dir, right) * outSign, dot(dir, down));
    phi = Math.min(170 * DEG, Math.max(settings.minSleeveAngle * DEG, phi));
    dir = add(mul(down, Math.cos(phi)), mul(right, outSign * Math.sin(phi)));
    const th = Math.atan2(dir[1], dir[0]) - Math.atan2(restDir[1], restDir[0]);
    const c = Math.cos(th) * k, s = Math.sin(th) * k;
    const O = isL ? SLs : SRs;
    return (x, y) => { const dx = x - Or[0], dy = y - Or[1]; return [O[0] + c * dx - s * dy, O[1] + s * dx + c * dy]; };
  };
  const sL = sleeve('L'), sR = sleeve('R');

  const P = g.positions, T = g.tuv, R = g.rest;
  const fit = fitter && fitter.active ? fitter : null;
  const fitT0 = g.armpit - 0.06, fitT1 = g.armpit + 0.1;
  for (let i = 0; i < g.vertexCount; i++) {
    const u = T[2 * i], v = T[2 * i + 1];
    // inline bilinear
    let tx = (1 - v) * ((1 - u) * SLs[0] + u * SRs[0]) + v * ((1 - u) * HLs[0] + u * HRs[0]);
    let ty = (1 - v) * ((1 - u) * SLs[1] + u * SRs[1]) + v * ((1 - u) * HLs[1] + u * HRs[1]);
    if (fit && v > fitT0) { // silhouette fit: scale the row's width around the torso centre line
      const lx = (1 - v) * SLs[0] + v * HLs[0], ly = (1 - v) * SLs[1] + v * HLs[1];
      const rx = (1 - v) * SRs[0] + v * HRs[0], ry = (1 - v) * SRs[1] + v * HRs[1];
      const cx = (lx + rx) / 2, cy = (ly + ry) / 2, dl = Math.hypot(rx - lx, ry - ly) || 1;
      const dx = (rx - lx) / dl, dy = (ry - ly) / dl;
      const o = (tx - cx) * dx + (ty - cy) * dy;
      const t = smoothstep(fitT0, fitT1, v);
      const kf = 1 + (fit.scaleAt(v, u < 0.5) - 1) * t;
      tx += dx * o * (kf - 1); ty += dy * o * (kf - 1);
    }
    const wl = g.wL[i], wr = g.wR[i], wt = 1 - wl - wr;
    let x = wt * tx, y = wt * ty;
    if (wl > 0) { const q = sL(R[2 * i], R[2 * i + 1]); x += wl * q[0]; y += wl * q[1]; }
    if (wr > 0) { const q = sR(R[2 * i], R[2 * i + 1]); x += wr * q[0]; y += wr * q[1]; }
    P[2 * i] = x; P[2 * i + 1] = y;
  }
  g.live = { SLs, SRs, HLs, HRs, down, right, liveSW };
  if (g.neck) {
    const bl = ([u, v]) => bilerp(SLs, SRs, HRs, HLs, u, v);
    g.live.neck = { L: bl(g.neck.L), R: bl(g.neck.R), C: bl(g.neck.C) };
  }
  return true;
}
