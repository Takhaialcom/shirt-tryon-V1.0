// Camera access that works on iOS Safari / iOS Chrome as well as Android & desktop.
// Self-contained: no dependency on other modules.

const UA = navigator.userAgent || '';
export const isIOS = /iPad|iPhone|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const IN_APP = /FBAN|FBAV|Instagram|Line\/|Snapchat|TikTok|musical_ly|Twitter|LinkedInApp|GSA\//i.test(UA);

export function environmentReport() {
  const gl2 = (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })();
  let simd = false;
  try { // wasm SIMD probe (required by the bundled MediaPipe; iOS 16.4+)
    simd = WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch { /* no wasm */ }
  return {
    userAgent: UA, iOS: isIOS, inAppBrowser: IN_APP, secureContext: window.isSecureContext,
    mediaDevices: !!navigator.mediaDevices?.getUserMedia, webgl2: gl2, wasmSimd: simd,
  };
}

/** Human, iOS-aware explanation of a camera error. */
export function explainCameraError(e) {
  const env = environmentReport();
  if (!env.secureContext) return 'The camera needs HTTPS. Open the https:// address (GitHub Pages is HTTPS).';
  if (!env.mediaDevices) {
    return env.inAppBrowser || isIOS
      ? 'This in-app browser cannot use the camera. Tap ••• / Share → "Open in Safari", then try again.'
      : 'This browser does not support camera access. Try Safari or Chrome.';
  }
  switch (e?.name) {
    case 'NotAllowedError': case 'SecurityError':
      return isIOS
        ? 'Camera permission is blocked. In Safari tap "aA" in the address bar → Website Settings → Camera → Allow (or iPhone Settings → Safari → Camera → Ask), then reload.'
        : 'Camera permission was denied. Allow the camera for this site in the browser settings, then reload.';
    case 'NotFoundError': case 'OverconstrainedError':
      return 'No suitable camera was found on this device.';
    case 'NotReadableError': case 'AbortError':
      return 'The camera is busy. Close other apps using it (FaceTime, Camera, other tabs), then try again.';
    default:
      return `Could not open the camera (${e?.name || 'Error'}: ${e?.message || e}).`;
  }
}

function prepareVideo(video) {
  // iOS requires these as PROPERTIES and attributes, before srcObject is set
  video.muted = true; video.defaultMuted = true; video.playsInline = true; video.autoplay = true;
  video.setAttribute('muted', ''); video.setAttribute('playsinline', ''); video.setAttribute('webkit-playsinline', '');
}

function waitForMetadata(video, ms = 6000) {
  if (video.readyState >= 1 && video.videoWidth) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(Object.assign(new Error('camera produced no video'), { name: 'AbortError' })), ms);
    video.addEventListener('loadedmetadata', () => { clearTimeout(t); resolve(); }, { once: true });
  });
}

/**
 * Opens the camera with progressively simpler constraints (iOS rejects some combinations).
 * Must be called from a user tap on iOS. Returns the MediaStream.
 */
export async function openCamera(video, facing = 'user') {
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('getUserMedia unavailable'), { name: 'TypeError' });
  prepareVideo(video);
  const attempts = [
    { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    { facingMode: facing, width: { ideal: 640 }, height: { ideal: 480 } },
    { facingMode: facing },
    true,
  ];
  let lastErr;
  for (const video_ of attempts) {
    let stream = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: video_ });
      video.srcObject = stream;
      await waitForMetadata(video);
      try { await video.play(); } catch (e) { if (e.name !== 'AbortError') throw e; }
      return stream;
    } catch (e) {
      stream?.getTracks().forEach(t => t.stop());
      video.srcObject = null;
      lastErr = e;
      if (e.name === 'NotAllowedError' || e.name === 'SecurityError') break; // retrying won't help
    }
  }
  throw lastErr;
}
