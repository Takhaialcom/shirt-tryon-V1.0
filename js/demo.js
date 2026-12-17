// Demo source: an animated mannequin drawn on a canvas, with synthetic MediaPipe-style landmarks
// and a person mask. Lets you test garments and the renderer with no camera (and in CI).

export class DemoSource {
  constructor(w = 720, h = 960) {
    this.w = w; this.h = h;
    this.canvas = document.createElement('canvas'); this.canvas.width = w; this.canvas.height = h;
    this.ctx = this.canvas.getContext('2d');
    this.maskCanvas = document.createElement('canvas'); this.maskCanvas.width = w / 4; this.maskCanvas.height = h / 4;
    this.mctx = this.maskCanvas.getContext('2d', { willReadFrequently: true });
    this.mask = new Uint8Array((w / 4) * (h / 4));
  }

  /** Raw (un-mirrored) landmarks, like the camera would produce. t in seconds. */
  pose(t) {
    const w = this.w, h = this.h;
    const cx = w * 0.5 + Math.sin(t * 0.6) * w * 0.05;
    const sw = w * 0.30 * (1 + Math.sin(t * 0.37) * 0.04);
    const tilt = Math.sin(t * 0.8) * 0.06;
    const sy = h * 0.34;
    const P = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0.1 }));
    const set = (i, x, y, v = 0.99) => { P[i] = { x: x / w, y: y / h, z: 0, visibility: v }; };
    const rot = (dx, dy) => [cx + dx * Math.cos(tilt) - dy * Math.sin(tilt), sy + dx * Math.sin(tilt) + dy * Math.cos(tilt)];
    // Person faces the camera: their LEFT side is on image RIGHT (raw camera image).
    const lS = rot(sw / 2, 0), rS = rot(-sw / 2, 0);
    set(11, ...lS); set(12, ...rS);
    set(0, ...rot(0, -sw * 0.62));
    const lH = rot(sw * 0.33, sw * 1.42), rH = rot(-sw * 0.33, sw * 1.42);
    set(23, ...lH); set(24, ...rH);
    // arms: phase 1 = arms down, phase 2 = raise, phase 3 = cross forearm in front
    const ph = (t % 9) / 9;
    const armL = ph < 0.33 ? 0.35 : ph < 0.66 ? 0.35 + Math.sin((ph - 0.33) / 0.33 * Math.PI) * 1.0 : 0.35;
    const armR = ph < 0.33 ? 0.35 + Math.sin(ph / 0.33 * Math.PI) * 0.6 : 0.35;
    const cross = ph > 0.66 ? Math.sin((ph - 0.66) / 0.34 * Math.PI) : 0;
    const upper = sw * 0.95, fore = sw * 0.85;
    const arm = (S, side, a, c) => {
      const E = [S[0] + side * Math.sin(a) * upper, S[1] + Math.cos(a) * upper];
      const fa = a - c * 2.4 * 1; // forearm swings across the body
      const Wr = [E[0] + side * Math.sin(fa) * fore, E[1] + Math.cos(fa) * fore - c * fore * 0.4];
      return [E, Wr];
    };
    const [lE, lW] = arm(lS, 1, armL, 0), [rE, rW] = arm(rS, -1, armR, cross);
    set(13, ...lE); set(14, ...rE); set(15, ...lW); set(16, ...rW);
    const hand = (E, Wr) => { const d = [Wr[0] - E[0], Wr[1] - E[1]]; return [Wr[0] + d[0] * 0.2, Wr[1] + d[1] * 0.2]; };
    set(19, ...hand(lE, lW)); set(20, ...hand(rE, rW));
    this.joints = { lS, rS, lH, rH, lE, rE, lW, rW, head: rot(0, -sw * 0.62), sw };
    return P;
  }

  // Realistic torso silhouette: shoulders → chest → waist → hips (used by the body-fit test)
  _torso(ctx, J, hemY = null) {
    const sw = J.sw, cx = (J.lS[0] + J.rS[0]) / 2, top = (J.lS[1] + J.rS[1]) / 2 - sw * 0.06;
    const hipY = (J.lH[1] + J.rH[1]) / 2, hx = (J.lH[0] + J.rH[0]) / 2;
    const bot = hemY ?? hipY + sw * 0.15;
    ctx.beginPath();
    ctx.moveTo(J.rS[0] - sw * 0.05, J.rS[1] - sw * 0.06);
    ctx.lineTo(J.lS[0] + sw * 0.05, J.lS[1] - sw * 0.06);
    ctx.quadraticCurveTo(cx + sw * 0.52, top + sw * 0.45, cx + sw * 0.40, top + sw * 0.95);  // chest → waist
    ctx.quadraticCurveTo(hx + sw * 0.37, hipY - sw * 0.2, hx + sw * 0.46, bot);             // waist → hip
    ctx.lineTo(hx - sw * 0.46, bot);
    ctx.quadraticCurveTo(hx - sw * 0.37, hipY - sw * 0.2, cx - sw * 0.40, top + sw * 0.95);
    ctx.quadraticCurveTo(cx - sw * 0.52, top + sw * 0.45, J.rS[0] - sw * 0.05, J.rS[1] - sw * 0.06);
    ctx.closePath();
  }

  _figure(ctx, J, fill, s = 1) {
    ctx.save(); ctx.scale(s, s);
    ctx.fillStyle = fill; ctx.strokeStyle = fill; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    const sw = J.sw;
    ctx.beginPath(); ctx.arc(J.head[0], J.head[1], sw * 0.3, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = sw * 0.28; ctx.beginPath(); ctx.moveTo(J.head[0], J.head[1]); ctx.lineTo((J.lS[0] + J.rS[0]) / 2, (J.lS[1] + J.rS[1]) / 2); ctx.stroke();
    this._torso(ctx, J); ctx.fill();
    ctx.lineWidth = sw * 0.34; // legs
    for (const H of [J.lH, J.rH]) { ctx.beginPath(); ctx.moveTo(H[0], H[1]); ctx.lineTo(H[0], H[1] + sw * 3); ctx.stroke(); }
    ctx.lineWidth = sw * 0.24;
    for (const [S, E, Wr] of [[J.lS, J.lE, J.lW], [J.rS, J.rE, J.rW]]) {
      ctx.beginPath(); ctx.moveTo(S[0], S[1]); ctx.lineTo(E[0], E[1]); ctx.lineTo(Wr[0], Wr[1]); ctx.stroke();
      ctx.beginPath(); ctx.arc(Wr[0] + (Wr[0] - E[0]) * 0.12, Wr[1] + (Wr[1] - E[1]) * 0.12, sw * 0.13, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  /** Renders the frame; returns { canvas, landmarks, mask } */
  frame(t) {
    const lm = this.pose(t), ctx = this.ctx, w = this.w, h = this.h, J = this.joints;
    const g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#d9d4cc'); g.addColorStop(0.7, '#bfb8ad'); g.addColorStop(1, '#8f877c');
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(255,255,255,0.25)'; ctx.fillRect(w * 0.08, h * 0.08, w * 0.22, h * 0.3); // window light
    // body (skin) + the user's own grey top
    this._figure(ctx, J, '#c99a7c');
    ctx.save(); ctx.fillStyle = '#7d8088';
    this._torso(ctx, J, (J.lH[1] + J.rH[1]) / 2); ctx.fill();
    // a few soft folds on the user's own top (picked up by the fold-transfer shading)
    ctx.strokeStyle = 'rgba(0,0,0,0.10)'; ctx.lineWidth = J.sw * 0.07; ctx.lineCap = 'round';
    const mx = (J.lS[0] + J.rS[0]) / 2, my = (J.lS[1] + J.rS[1]) / 2;
    for (const [ax, ay, bx, by] of [[-0.25, 0.5, -0.05, 0.9], [0.22, 0.45, 0.1, 0.85], [-0.3, 1.05, 0.25, 1.15]]) {
      ctx.beginPath(); ctx.moveTo(mx + ax * J.sw, my + ay * J.sw); ctx.quadraticCurveTo(mx + (ax + bx) * 0.6 * J.sw, my + (ay + by) * 0.45 * J.sw, mx + bx * J.sw, my + by * J.sw); ctx.stroke();
    }
    ctx.restore();
    // redraw forearms on top when crossing (they are in front of the torso)
    ctx.save(); ctx.strokeStyle = '#c99a7c'; ctx.fillStyle = '#c99a7c'; ctx.lineCap = 'round'; ctx.lineWidth = J.sw * 0.24;
    ctx.beginPath(); ctx.moveTo(J.rE[0], J.rE[1]); ctx.lineTo(J.rW[0], J.rW[1]); ctx.stroke();
    ctx.beginPath(); ctx.arc(J.rW[0] + (J.rW[0] - J.rE[0]) * 0.12, J.rW[1] + (J.rW[1] - J.rE[1]) * 0.12, J.sw * 0.13, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    // mask
    const m = this.mctx; m.fillStyle = '#000'; m.fillRect(0, 0, w / 4, h / 4);
    this._figure(m, J, '#fff', 0.25);
    const d = m.getImageData(0, 0, w / 4, h / 4).data;
    for (let i = 0; i < this.mask.length; i++) this.mask[i] = d[i * 4];
    return { canvas: this.canvas, landmarks: lm, mask: { data: this.mask, w: w / 4, h: h / 4 } };
  }
}
