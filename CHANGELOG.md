# Changelog

## v1.5: Works offline (installable app)
- **Models included** in `models/`: `pose_landmarker_lite` and `pose_landmarker_full`, each as `.task` plus a `.bin` copy (for networks that block `.task`).
- **New `sw.js` service worker.** After **one online visit**, the whole app is saved on the phone: pages, scripts, the 15 MB engine, the lite model and the catalog shirts. It then opens and runs with **no internet**.
  - Big files (engine, models, images) load instantly from the saved copy.
  - Pages, scripts and the catalog also load from the saved copy, and refresh in the background when online.
  - The "Full" model is saved the first time it's used.
  - If `.task` is blocked during the first visit, the `.bin` copy is saved instead.
  - The app shows "✓ Ready to use offline" when everything is saved.
- **Installable:** `manifest.webmanifest` + icons. Add it to the home screen ("Add to Home Screen" on iOS, "Install app" on Android) to open full-screen like an app.
- **When you deploy a new version:** change `VERSION` in `sw.js` (e.g. `tryon-v1.5.1`), so phones replace their saved copy.

## v1.4: Model download on filtered Wi-Fi
- The model loader (`tracker.js`) no longer relies on a `HEAD` request (some Wi-Fi proxies mishandle it). It downloads directly, with a 20 s no-data timeout.
- Each downloaded model is checked for its ZIP signature. A filter's "blocked" page or a Wi-Fi login page is detected instead of being treated as the model, and the retry skips the browser's stored copy.
- Sources tried in order: `models/*.task` → `models/*.bin` (optional copy; filters often block `.task`) → jsDelivr (same file from your GitHub repo, on another CDN) → Google.
- If every source fails, an error card shows the reason for each one, with **Retry** and **Network test** buttons.
- New `check.html` **network test** page: tests each file (site, engine `.wasm`, model from each source) with size, time and verdict, plus a copyable report and advice.

## v1.3: Reliable detection on Android (first launch, reopen, background)
- **Model download fixed (`tracker.js`):** the pose model is downloaded first, with % progress, then cached in the browser (Cache Storage). Later launches start in about 1–2 s, even on a slow connection. Before, the download ran inside the GPU start-up timer, so a slow first download looked like a GPU failure and a second, slow CPU engine was started.
- **No double engine:** if the GPU start-up times out, that instance is closed instead of running alongside the CPU one.
- **Warm-up pass** after start-up, so the first real frame isn't slow.
- **New `js/health.js` watchdog:**
  - Camera frames stop arriving → the camera reopens.
  - No person detected for 5 s → the pose engine is rebuilt (this catches Android's silent GPU-context loss, which throws no error). Repeated rebuilds back off to 20/40/60 s, so an empty room doesn't rebuild constantly.
  - The engine throws errors repeatedly → it's rebuilt; after the 2nd time, on CPU.
  - Returning from the background → the engine is rebuilt (about 1–3 s; the model is already in memory) and tracking state is reset.
- **Loading card** with progress while the engine starts. "Step into view" now only shows once the engine is ready.
- **⚙ → Restart detection** button for manual recovery.
- Slightly more permissive detection thresholds (0.4) for an easier first lock. Mask read-back reduced to every 3rd frame (it stalls the GPU).

## v1.2: iOS support
- New `js/camera.js`: iOS-safe camera start (inline/muted video properties, simpler camera settings tried in turn, waits for the video to be ready, error messages per cause with iOS instructions, in-app browser detection).
- The camera opens and shows live **before** the pose engine loads. An engine failure no longer closes the camera.
- `tracker.js`: GPU start-up timeout (12 s) → CPU. Repeated GPU detection errors → switch to CPU on the fly.
- The video element stays rendered behind the canvas (iOS stops updating hidden videos).
- The camera reopens after iOS suspends it in the background.
- Start screen: a "Technical details" box with a copy button for remote debugging.

## v1.1: Realism update
All additive. The v1 pipeline (rig → 2D skinning → WebGL passes) is unchanged, and every new feature can be switched off in ⚙ → Realism.

### New
- **Fit to body shape** (`js/fit.js`, new module). Uses the camera's person mask to find the real left and right torso edges on 14 rows from the armpit to the hips. The shirt width follows your body instead of staying a flat rectangle.
  - Rows where an arm touches the side are ignored and filled in from neighbouring rows. If one side is hidden, the other side is mirrored.
  - **Fit looseness** (ease) sets how far the fabric stands off the body.
  - **Drape** (0 = slim fit that follows the waist, 1 = regular fit that hangs from the chest).
- **Neck in front of collar.** A U-shaped occluder shows the real neck over the shirt's inner back collar, while the front collar stays in front. It is set per garment by 3 new optional anchors: `neckL`, `neckR` (top corners of the collar opening) and `neck` (top edge of the front collar). **Neckline depth** fine-tunes it.
- **3D look**
  - *Cylindrical wrap* (manifest `wrap`): compresses prints towards the sides like fabric going round a body. Use `0` for 3D-shaped (ghost mannequin) photos and about `0.3` for flat-lay photos.
  - *Body shading*: built-in shading on the torso sides and armpits.
  - *Fabric folds from camera*: real wrinkles from the camera image, shown on the shirt so they move with your body. Arms are excluded so they don't leave halos.
- **Calibration tool:** pink neck points with a live U preview, plus a **Photo type** setting (3D shape / flat-lay) that sets `wrap` for you.
- **Demo mannequin:** realistic chest, waist and hip silhouette, with soft folds on its own top for testing the new features.

### Manifest fields (all optional; old garments keep working)
```json
"anchors": { "...": "...", "neckL": [x,y], "neckR": [x,y], "neck": [x,y] },
"wrap": 0.0,
"photoType": "ghost"
```

### Tuning tips
- A shirt that looks too tight → raise **Drape** or **Fit looseness**.
- A print from your own top showing through → lower **Fabric folds**.
- Some skin or your own collar visible under the front collar → lower **Neckline depth**, or move the pink `neck` point up in the calibration tool.
