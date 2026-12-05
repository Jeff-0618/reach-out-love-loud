// Keeps the screen awake (no dimming, no screen saver, no sleep) while a page that is meant to stay on - the big screen, the host
// console - is open.  Uses the standard Screen Wake Lock API; where it is missing (older browsers) it quietly does nothing.
// The browser releases a wake lock whenever the tab is hidden, so it is asked for again as soon as the tab is visible.
export function keepAwake() {
  if (typeof navigator === 'undefined' || !navigator.wakeLock || typeof document === 'undefined') return { active: () => false };
  let lock = null;
  const acquire = async () => {
    if (lock || document.hidden) return;
    try {
      lock = await navigator.wakeLock.request('screen');
      lock.addEventListener('release', () => { lock = null; });
    } catch { lock = null; /* denied (battery saver, no user gesture yet): try again at the next visibility change / click */ }
  };
  document.addEventListener('visibilitychange', acquire);
  addEventListener('pointerdown', acquire, { passive: true });
  acquire();
  return { active: () => !!lock };
}
