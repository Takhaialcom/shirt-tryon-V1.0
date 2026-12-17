// One-Euro filter (Casiez et al. 2012): low jitter when still, low lag when moving.
class LowPass {
  constructor() { this.y = null; }
  filter(x, a) { this.y = this.y === null ? x : a * x + (1 - a) * this.y; return this.y; }
}

export class OneEuro {
  constructor({ minCutoff = 1.2, beta = 0.02, dCutoff = 1.0 } = {}) {
    Object.assign(this, { minCutoff, beta, dCutoff });
    this.x = new LowPass(); this.dx = new LowPass(); this.t = null;
  }
  static alpha(cutoff, dt) { const tau = 1 / (2 * Math.PI * cutoff); return 1 / (1 + tau / dt); }
  reset() { this.x = new LowPass(); this.dx = new LowPass(); this.t = null; }
  filter(value, tSec) {
    if (this.t === null) { this.t = tSec; this.dx.y = 0; return this.x.filter(value, 1); }
    const dt = Math.max(1e-3, tSec - this.t); this.t = tSec;
    const prev = this.x.y;
    const d = this.dx.filter((value - prev) / dt, OneEuro.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(d);
    return this.x.filter(value, OneEuro.alpha(cutoff, dt));
  }
}

/** Smooths a set of 2D points given in pixels. */
export class PointSmoother {
  constructor(count, opts) {
    this.fx = Array.from({ length: count }, () => new OneEuro(opts));
    this.fy = Array.from({ length: count }, () => new OneEuro(opts));
  }
  reset() { this.fx.forEach(f => f.reset()); this.fy.forEach(f => f.reset()); }
  filter(i, x, y, t) { return [this.fx[i].filter(x, t), this.fy[i].filter(y, t)]; }
}
