export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Frame-rate independent smoothing factor for a given rate (1/s). */
export const damp = (rate: number, dt: number) => 1 - Math.exp(-rate * dt);
export const mod = (x: number, n: number) => ((x % n) + n) % n;
/** Signed shortest difference a - b on a loop of length n. */
export const loopDelta = (a: number, b: number, n: number) => {
  const d = mod(a - b, n);
  return d > n / 2 ? d - n : d;
};
export const DEG = Math.PI / 180;

export function makeRng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
