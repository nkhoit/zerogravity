import type { QualityName } from './render/post.ts';

/**
 * Turns a WebGL renderer string into a readable name.
 * Firefox reports a stand-in for a whole family instead of the real chip, marked "or similar". The mark is kept, because
 * without it the name reads as a fact: every NVIDIA card since 2014, up to the newest RTX, is "GeForce GTX 980, or similar".
 */
export function tidyGpuName(renderer: string): string {
  const clean = renderer.replace(/\((R|TM|C)\)/gi, '');
  const m = clean.match(/ANGLE \([^,]+, ([^(),]+)/);
  const name = (m ? m[1] : clean.replace(/, or similar$/, '')).replace(/\s+(Direct3D|OpenGL|Vulkan|vs_).*$/, '').trim();
  return /, or similar$/.test(clean) ? `${name}, or similar` : name;
}

/** The browser would not say which chip it is: a Firefox family name, or its answers when it recognises or reveals nothing. */
export const isVague = (gpu: string) => /, or similar$|^(Mozilla|Generic Renderer)$/.test(gpu);

/** "Radeon HD 3200 Graphics" is what Firefox calls a current AMD processor's built-in graphics. */
export const isIntegrated = (gpu: string) => /Radeon Graphics|Radeon HD 3200 Graphics|Radeon \d+M|UHD|Iris|HD Graphics|Arc Graphics|SwiftShader|Basic Render/i.test(gpu);

/**
 * What a card has to reach in `gpuSpeed` for a preset, when its name says nothing. Scaled from frame times on an integrated
 * Radeon, which reaches 550, these marks give 60 fps or better at 1440p. On paper an RTX 2060 or a GTX 1080 passes the
 * first and a GTX 1050 the second. Adaptive resolution covers bigger screens and wrong guesses.
 */
export const ENOUGH = { high: 6000, medium: 1500 };

/** `speed` is only asked when the name does not settle it, because measuring takes a moment. */
export function guessQuality(gpu: string, mobile: boolean, speed: () => number): QualityName {
  // Safari calls every phone and tablet chip "Apple GPU"; adaptive resolution sorts out the older ones.
  if (mobile) return /Apple|Adreno.* [78]\d{2}|Immortalis|Mali-G7\d\d|Xclipse/i.test(gpu) ? 'phone' : 'low';
  if (isVague(gpu) && !isIntegrated(gpu)) {
    const s = speed();
    return s >= ENOUGH.high ? 'high' : s >= ENOUGH.medium ? 'medium' : 'low';
  }
  if (/RTX|RX (6|7|9)\d{3}|Apple M\d+ (Pro|Max|Ultra)/i.test(gpu)) return 'high';
  if (/GTX|RX \d{3}|Arc [AB]\d{3}|Apple M\d/i.test(gpu)) return 'medium';
  return 'low';
}

const SIZE = 1024, STEPS = 512;
/**
 * Shader arithmetic the GPU gets through, in billions of operations a second. Takes about a fifth of a second.
 * Works in rounds and keeps the best one: an idle card needs a few to wake up, something else may be using it, and
 * browsers sometimes stall for longer than all of this takes while they are still starting.
 */
export function gpuSpeed(gl: WebGL2RenderingContext): number {
  const shader = (type: number, source: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, source); gl.compileShader(s); return s; };
  const p = gl.createProgram()!;
  gl.attachShader(p, shader(gl.VERTEX_SHADER, '#version 300 es\nvoid main(){ gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0.0, 1.0); }'));
  // Four dependent multiply-adds a step, eight operations in all, with a result no compiler can work out in advance.
  gl.attachShader(p, shader(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float; uniform float k; out vec4 o;
    void main(){ vec4 v = vec4(gl_FragCoord.xy / ${SIZE}.0, k, 1.0 - k); for (int i = 0; i < ${STEPS}; i++) v = v.yzwx * v + vec4(k, 0.31, -0.27, 0.11); o = fract(v); }`));
  gl.linkProgram(p);
  gl.useProgram(p);
  const target = gl.createRenderbuffer();
  gl.bindRenderbuffer(gl.RENDERBUFFER, target);
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, SIZE, SIZE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, target);
  gl.viewport(0, 0, SIZE, SIZE);
  const k = gl.getUniformLocation(p, 'k'), pixel = new Uint8Array(4);
  const round = (passes: number) => {
    const t = performance.now();
    for (let i = 0; i < passes; i++) { gl.uniform1f(k, 0.2 + (i % 64) / 512); gl.drawArrays(gl.TRIANGLES, 0, 3); }
    // Reading a pixel back is what makes the browser wait for the GPU.
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
    return performance.now() - t;
  };
  round(1);
  let best = 0;
  for (let passes = 1, counted = 0, end = performance.now() + 900; counted < 5 && performance.now() < end;) {
    const ms = round(passes);
    // Firefox's clock only counts whole milliseconds, so short rounds say nothing.
    if (ms >= 12) { best = Math.max(best, (passes * SIZE * SIZE * STEPS * 8) / ms / 1e6); counted++; }
    if (ms < 20) passes *= 2;
  }
  return best;
}
