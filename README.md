# Web Shirt Try-On (real time, 2.5D)

A real-time virtual shirt try-on that runs in the mobile browser. It needs no app install and no Unity. Plain JavaScript, MediaPipe Pose and WebGL2. Everything runs on the device.

**Why 2D and not 3D?** See [`docs/ADR-001-2D-vs-3D.md`](docs/ADR-001-2D-vs-3D.md). **What's new in v1.1** (body fit, neck occlusion, 3D look): see [`CHANGELOG.md`](CHANGELOG.md).

## Run locally
```bash
python3 -m http.server 8080      # any static server works
# open http://localhost:8080      (camera needs localhost or HTTPS)
```

| URL | What it does |
|---|---|
| `/?demo` | Animated mannequin, no camera. Good for testing new shirts on desktop. |
| `/?demo&debug` | Same, plus the tracking skeleton and the garment torso quad |
| `/?demo&t=7.5` | Freezes demo time on one pose (QA screenshots) |
| `/?garment=sunset-graphic` | Opens with a specific shirt |

## Deploy to GitHub Pages
Push the folder to a repo, then go to **Settings → Pages → Deploy from branch (root)**. The MediaPipe runtime is bundled in `vendor/`, so no CDN is needed. For fully offline hosting, also put the pose model in `models/` (see `models/README.md`).

## iPhone / iPad (iOS)
Supported: **iOS 16.4+** in Safari, or in Chrome/Edge on iOS (all iOS browsers use Safari's engine). The pose engine needs WebAssembly SIMD, which arrived in iOS 16.4.
- Open the **https://** GitHub Pages link in **Safari**. In-app browsers (Instagram, Facebook, TikTok, some chat apps) block the camera, so use "Open in Safari".
- If the camera was denied once, iOS remembers it. In Safari tap **aA → Website Settings → Camera → Allow**, or go to **iPhone Settings → Safari → Camera → Ask**, then reload.
- If it still fails, open **Technical details** on the start screen, tap **Copy details**, and send the text to the developer.

Built-in iOS handling (`js/camera.js`): camera opened directly from the tap; `playsinline`/`muted` set as properties; simpler camera settings tried if one is rejected; the video kept rendered behind the canvas (iOS stops updating hidden videos); the camera reopened after the app returns from the background. Also: the live camera shows even while the pose engine loads, a GPU engine that hangs or crashes falls back to CPU, and errors are explained per cause.

## Offline use
After the **first visit online**, the service worker (`sw.js`) saves the whole app on the phone: engine, pose model, pages and shirts. From then on it works with **no internet**. You'll see "✓ Ready to use offline" when saving is done. For an app-like icon, use **Add to Home Screen** (iPhone: Share → Add to Home Screen; Android: ⋮ → Install app).

**When you upload a new version**, change `VERSION` at the top of `sw.js` (for example `tryon-v1.5.1`). Otherwise phones keep the old saved copy.

## Reliability (mobile)
- The first launch downloads the pose model (~6 MB) once; later launches use the cached copy. **Self-host it in `models/`** for the fastest first launch (see `models/README.md`).
- Some Wi-Fi networks block `.task` files: also upload a copy renamed `.bin`. Open **`check.html`** on any network to see which files get through.
- `js/health.js` watches for silent failures (frozen camera, a pose engine that stopped detecting after the app was in the background) and recovers automatically. You can also use ⚙ → **Restart detection**.

## Adding shirts
**On a phone or desktop, no code:** open `calibrate.html`, load the product photo, and drag the 6 points:
- 🟢 **Shoulder seams**: where the sleeve joins the body at the top
- 🔵 **Sleeve openings**: the centre of each sleeve hem
- 🟡 **Hips**: the side seams just above the hem

- 🩷 **Neck** (optional, enables neck occlusion): the 2 top corners of the collar opening, and the top edge of the front collar

Then set the **armpit** line and the **photo type** (3D shape / flat-lay).
- **Save & try** stores the shirt on this device only (localStorage).
- **Download** gives you `name.png` + `name.json`. Put the PNG in `garments/` and add the JSON object to `garments/manifest.json`.

**Product photo guidelines** (these matter more than any code):
- Front view, sleeves angled down about 30–45°
- **Ghost mannequin / 3D-shaped photos give the most realistic result.** Choose "3D shape" in the tool so it isn't wrapped twice. Flat-lay photos work too; choose "flat-lay" so the app adds the body wrap.
- PNG with a transparent background (best), or a clean white background (the tool removes it)
- 800–1200 px on the long side, even lighting, no strong shadows
- No folded sleeves, hangers or hands in the shot

## How it works
```
camera → PoseLandmarker (GPU, ≤30 Hz, + person mask) → One-Euro smoothing → body rig
       → garment mesh, deformed by 2D linear-blend skinning → WebGL2:
           1. camera background
           2. garment (torso = bilinear warp shoulders→hips, sleeves = rotate/scale about the shoulder seam),
              shaded by the blurred camera brightness so it picks up room lighting
           3. forearm/hand occluders (capsule ∩ segmentation mask) so arms can pass in front of the shirt
```
- **Mirror-correct:** prints and text stay readable in the selfie view. L/R are screen sides.
- **Hips off-screen:** the torso length is estimated from body proportions.
- **Battery:** inference is capped at 30 Hz, the camera runs at 720p/30 fps, and the loop pauses when the tab is hidden.

| File | Responsibility |
|---|---|
| `js/tracker.js` | MediaPipe wrapper: GPU→CPU fallback, local→CDN model, mask extraction |
| `js/oneEuro.js` | One-Euro filter |
| `js/rig.js` | Landmarks → smoothed, mirror-aware body frame + visibility hysteresis |
| `js/fit.js` | Silhouette body-fit: real torso width per row from the person mask (ease + drape) |
| `js/garment.js` | Manifest, mesh building (transparent cells culled), skin weights, per-frame deform |
| `js/renderer.js` | WebGL2 passes (background, garment, occluders) |
| `js/demo.js` | Synthetic mannequin, landmarks and mask for camera-free testing |
| `js/app.js` | Loop, UI, settings (saved per device) |
| `calibrate.html` / `js/calibrate.js` | Anchor tool |

## Fit settings (⚙)
Size · Length · Vertical position · Lighting match · Min sleeve angle (stops sleeves sinking into the torso when arms are down) · Arm occlusion · Skeleton · Lite/Full model.
**Realism:** Fit to body shape · Fit looseness · Drape (slim ↔ regular) · Neck in front of collar · Neckline depth · Body shading · Fabric folds from camera.
With **Show tracking skeleton** on, the yellow dots are the body edges that the fit detected.

## Known limitations (v1)
- Works best facing the camera. Past about 40° of turn, the 2D warp shows (by design; see the ADR).
- Bulky clothing worn underneath can stick out around the shirt. Ask users to wear a fitted top.
- Short sleeves only. Long sleeves need a two-bone sleeve (planned).

## Roadmap
1. **v1.1**: long sleeves (shoulder→elbow→wrist skinning), inference in a Web Worker, an auto-fit "size" suggestion from shoulder width
2. **v1.2**: torso-turn handling (compress the far side using shoulder z)
3. **v2**: optional 3D GLB renderer for hero SKUs, using the same rig output
4. **v3**: "HD photo": send a snapshot to a server-side diffusion try-on for a photoreal still

## Credits
MediaPipe Tasks Vision (Apache-2.0, `vendor/mediapipe/LICENSE`). The sample shirts are original, generated by `tools/make_sample_shirts.py`.
