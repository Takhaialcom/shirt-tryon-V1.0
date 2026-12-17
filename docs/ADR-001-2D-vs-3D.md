# ADR-001 — 2D or 3D garments for real-time web shirt try-on

**Status:** Accepted · **Date:** 2026-12-17
**Reviewed from the angles of:** CV/tracking, real-time graphics, web/mobile performance, 3D content pipeline, product/e-commerce

---

## 1. Decision

**Ship v1 with 2D garments: one product photo per shirt, warped in real time onto the body with a skinned 2D mesh driven by the pose. Use segmentation for arm occlusion and pick up lighting from the camera image ("2.5D").**

Keep the renderer behind a small interface (`rig → renderer`) so a 3D GLB path can be added later for specific products. Don't build that path now.

## 2. Context

- The target is a **mobile web browser** (GitHub Pages, no app install, no Unity WebGL), running in real time on mid-range phones.
- The input is a **front camera at arm's length or on a stand**, so the user mostly faces the camera. This is a mirror use case.
- Garments are **soft, loose and deform** with the body. This is different from shoes, which are rigid. That is why 3D was right for the shoe try-on and is the wrong default here.
- The tracking we can run in the browser in real time is **MediaPipe Pose: 33 2D landmarks plus noisy z values**. It gives **no body shape or body mesh**.

## 3. Options compared

| Criterion | **A. 2D warped (chosen)** | B. 3D rigged GLB | C. Generative AI try-on (diffusion) |
|---|---|---|---|
| Cost to add one product | 1 product photo + 6 clicks in the calibration tool (**minutes**) | Model, texture and rig in CLO3D or Marvelous Designer (**hours to days per SKU**) | One photo (minutes) |
| Realism facing the camera | **High.** The real product photo shows the real print, fabric and colour. | Only as good as the 3D artist. Prints often look "CG". | Very high |
| Fit to the user's body | Follows the shoulders, hips and arms with good stretch | Rigid mesh on noisy 3D joints with **no body shape**, so it floats or clips through the body | Very high |
| Turning sideways | Breaks down past about 35–40° | Handles it | n/a |
| Real time on mid-range phones | **Yes:** one draw call and a mesh of about 1–2k vertices | Borderline: skinned mesh plus PBR, and cloth simulation isn't feasible on the web | **No.** Takes seconds per image on a server GPU |
| Engineering risk | Low | High: retargeting, z-jitter, depth occlusion | Medium (server, cost per call) |
| Catalog scale (100s–1000s of SKUs) | **Scales** | Doesn't scale without a 3D studio | Scales, at a cost per call |

### Why not 3D (yet)
1. **No body model in the browser.** A 3D shirt needs the body's 3D shape and orientation. MediaPipe's z values are relative and jittery. Torso rotation from them shakes, and depth occlusion against a body that isn't modeled looks worse than a well-warped 2D image.
2. **The cost is in assets, not code.** Each 3D SKU needs a garment artist. A store with 300 shirts cannot pay for that. A 2D catalog can be created by the same photographer who already shoots the product images.
3. **Cloth needs simulation to look right.** Without it, 3D shirts look like armor. Real-time cloth simulation on mobile web isn't production-ready.
4. **Users face the camera.** The one case 3D handles better (side and back views) is the least used in a selfie try-on.

### Where 3D or AI would be worth it later
- **v2, 3D for hero SKUs:** stiff items such as jackets and coats, or brands that already have CLO3D files. Plug a three.js `SkinnedMesh` renderer into the same `rig` output.
- **v3, "HD photo" mode:** after a snapshot, send it to a server-side diffusion VTON model for a photoreal still. This complements the real-time preview; it doesn't replace it.

## 4. Architecture (v1)

```
camera.js ──► tracker.js (MediaPipe PoseLandmarker, GPU, 30 Hz cap, + person mask)
                 │ 33 landmarks + mask
                 ▼
            oneEuro.js (per-landmark One-Euro smoothing, visibility hysteresis)
                 ▼
            rig.js  ── body frame: shoulders (expanded to seam), hips (estimated if off-screen),
                 │      elbows/wrists, mirror-aware L/R mapping
                 ▼
          garment.js ── manifest → texture + grid mesh (transparent cells culled)
                 │      per-vertex: torso bilinear coords (u,v) + sleeve skin weights
                 ▼
          renderer.js (WebGL2)
              pass 1  camera background
              pass 2  garment mesh: 2D linear-blend skinning
                      (torso = bilinear quad warp, sleeves = similarity transforms
                       pivoting at the shoulder seams), shaded by blurred camera luminance
              pass 3  forearm/hand occluders: capsule SDF ∩ person mask → camera pixels on top
```

**Key technique: 2D linear-blend skinning.** Each vertex of the garment mesh stores:
- its bilinear coordinates inside the rest-pose torso quad (shoulder L/R, hip L/R), and
- a sleeve weight `w`, which grows outside the torso's side seam and above the armpit line.

At runtime: `pos = (1−w)·TorsoBilinear(live quad) + w·SleeveSimilarity(shoulder→elbow)`. Both transforms send the shoulder seam to the same point, so the garment stays continuous where torso and sleeve meet.

## 5. Risks and mitigations

| Risk | Mitigation |
|---|---|
| Hips off-screen when the user is close | Estimate hips from the shoulder line and the garment's own proportions |
| Arms at the sides cause sleeve and torso overlap | Clamp the sleeve angle relative to the torso and draw sleeves after the torso |
| Forearms crossing in front of the shirt | Occlusion pass (capsule ∩ segmentation mask) |
| Shirt looks "pasted on" | Shading from the camera's blurred luminance (adjustable strength) |
| Jitter | One-Euro filter plus a fade-in/fade-out of visibility |
| Battery and heat | Inference capped at 30 Hz, 720p camera, loop paused when the tab is hidden |
| The user's own bulky clothing shows around the shirt | Known limitation of every 2D approach; tell users to wear a fitted top |
| Long sleeves need an elbow bend | v1.1: a two-bone sleeve (shoulder→elbow→wrist), using the same skinning code |

## 6. Learnings from the reference repo (`Virtual-Shirt-Try-On`, Python)

Reused: the idea of using MediaPipe Pose shoulders (landmarks 11/12) for scale and placement.
Fixed: the shirt was an axis-aligned sticker with no rotation, it ignored arms and hips, the PNG was reloaded every frame, debug landmarks were always drawn, and it was desktop Python only. The branded sample shirts are not shipped.
