// Camera QR scanning. Uses the native BarcodeDetector when present (Chrome/Android), otherwise the
// vendored jsQR (Apache-2.0) which also works in iOS Safari. Failures are classified so the UI can
// offer the manual short-code fallback.

export function classifyCameraError(e) {
  const name = (e && e.name) || '';
  if (!window.isSecureContext) return 'insecure';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') return 'denied';
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError' || name === 'OverconstrainedError') return 'nocamera';
  if (name === 'NotReadableError' || name === 'AbortError') return 'busy';
  return 'unknown';
}

export const cameraSupported = () =>
  !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia) && window.isSecureContext;

let jsqrPromise = null;
function loadJsQR() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  if (!jsqrPromise) {
    jsqrPromise = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = '/game/assets/js/vendor/jsQR.js';
      s.onload = () => (window.jsQR ? resolve(window.jsQR) : reject(new Error('jsQR missing')));
      s.onerror = () => reject(new Error('jsQR failed to load'));
      document.head.appendChild(s);
    });
  }
  return jsqrPromise;
}

/**
 * @returns {Promise<{stop:()=>void}>}  rejects with an Error whose .kind is one of
 *          insecure | denied | nocamera | busy | unsupported | unknown
 */
export async function startScanner(video, onCode) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    const e = new Error('unsupported'); e.kind = window.isSecureContext ? 'unsupported' : 'insecure'; throw e;
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (err) {
    const e = new Error(err && err.message || 'camera error'); e.kind = classifyCameraError(err); throw e;
  }
  video.srcObject = stream;
  video.setAttribute('playsinline', '');
  video.muted = true;
  try { await video.play(); } catch { /* autoplay quirks - frames still flow */ }

  let stopped = false;
  let detector = null;
  try {
    if ('BarcodeDetector' in window) detector = new window.BarcodeDetector({ formats: ['qr_code'] });
  } catch { detector = null; }
  const jsQR = detector ? null : await loadJsQR();
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  let last = 0;

  const tick = async (t) => {
    if (stopped) return;
    if (t - last > 110 && video.readyState >= 2 && video.videoWidth) {
      last = t;
      try {
        let text = null;
        if (detector) {
          const codes = await detector.detect(video);
          if (codes && codes[0]) text = codes[0].rawValue;
        } else {
          const scale = Math.min(1, 640 / video.videoWidth);
          canvas.width = Math.round(video.videoWidth * scale);
          canvas.height = Math.round(video.videoHeight * scale);
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const res = jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
          if (res) text = res.data;
        }
        if (text && !stopped) { onCode(text); return; }
      } catch { /* a single bad frame is fine */ }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);

  return {
    stop() {
      stopped = true;
      try { stream.getTracks().forEach((tr) => tr.stop()); } catch { /* noop */ }
      video.srcObject = null;
    },
  };
}
