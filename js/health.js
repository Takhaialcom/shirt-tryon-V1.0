// Watchdog for the camera + pose engine. Pure bookkeeping: it never touches the camera or the engine
// itself; app.js asks it what to do. Catches the silent failures that mobile browsers cause:
//  - camera frames stop arriving (track muted/frozen after the app was in the background)
//  - pose engine keeps returning "no person" after its GPU context was lost (no error is thrown)
//  - pose engine throws on every frame

export class HealthMonitor {
  constructor({ cameraStallMs = 2500, noPoseMs = 5000, engineRetryMs = 20000, errorLimit = 3 } = {}) {
    Object.assign(this, { cameraStallMs, noPoseMs, engineRetryMs, errorLimit });
    this.retries = 0; // consecutive watchdog rebuilds without seeing a person → back-off
    this.reset(performance.now());
    this.gpuFailures = 0;
  }

  reset(now) {
    this.lastFrame = now; this.lastPose = now; this.lastCameraFix = -1e9; this.lastWatchdogFix = -1e9;
    this.hiddenAt = null; this.errorsInRow = 0;
  }

  videoFrame(now) { this.lastFrame = now; }
  detection(now, hasPose, threw) {
    if (threw) this.errorsInRow++; else this.errorsInRow = 0;
    if (hasPose) { this.lastPose = now; this.retries = 0; }
  }
  engineRebuilt(now) { this.lastPose = now; this.errorsInRow = 0; }

  hidden(now) { this.hiddenAt = now; }
  /** true when we came back from the background long enough that GPU state may be gone */
  resumed(now) { const away = this.hiddenAt != null && now - this.hiddenAt > 1000; this.hiddenAt = null; return away; }

  /** @returns 'camera' | 'engine' | 'engine-cpu' | null */
  check(now, engineReady) {
    if (now - this.lastFrame > this.cameraStallMs && now - this.lastCameraFix > 5000) { this.lastCameraFix = now; return 'camera'; }
    if (!engineReady) return null;
    if (this.errorsInRow >= this.errorLimit) { this.gpuFailures++; return this.gpuFailures >= 2 ? 'engine-cpu' : 'engine'; }
    // First rebuild after noPoseMs without a person; repeated ones back off (20 s, 40 s, 60 s…)
    // so an empty room doesn't rebuild the engine constantly.
    const wait = this.retries === 0 ? 0 : this.engineRetryMs * this.retries;
    if (now - this.lastPose > this.noPoseMs && now - this.lastWatchdogFix > wait) {
      this.lastWatchdogFix = now; this.retries = Math.min(this.retries + 1, 3); return 'engine';
    }
    return null;
  }
}
