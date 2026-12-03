// Tiny easing helpers shared by the big-screen code.
export const smoothstep = (t) => { t = t < 0 ? 0 : t > 1 ? 1 : t; return t * t * (3 - 2 * t); };
export const easeOutCubic = (t) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 3);
export const easeInOutSine = (t) => -(Math.cos(Math.PI * Math.min(1, Math.max(0, t))) - 1) / 2;
