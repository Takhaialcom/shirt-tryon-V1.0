**Recommended:** put the pose model here. The first launch is then fast and doesn't depend on Google's CDN. Without it, the app downloads the model from Google once and caches it.

Optional: self-host the pose model here (otherwise it loads from Google's model CDN).

- `pose_landmarker_lite.task`: https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task
- `pose_landmarker_full.task`: https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task

Keep these exact file names. The app checks this folder first.
