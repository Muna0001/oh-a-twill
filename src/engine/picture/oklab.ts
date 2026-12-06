/**
 * OKLab (Björn Ottosson, 2020): a perceptual colour space where straight-line
 * distance tracks how different two colours look. Used by the v2 picture
 * pipeline for clustering, merging and every colour distance.
 * Inputs and outputs in sRGB are 0..255 per channel.
 */

/** A local alias: looking up the global `Math` in a hot loop is slow in some sandboxes (Jest's VM). */
const M = Math;

/** sRGB channel (0..255) to linear light (0..1). */
export function srgbToLinear(v: number): number {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : M.pow((c + 0.055) / 1.055, 2.4);
}

/** Linear light (0..1) to an sRGB channel (0..255), clamped. */
export function linearToSrgb(v: number): number {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v;
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * M.pow(c, 1 / 2.4) - 0.055;
  return s * 255;
}

/** Linear RGB (0..1) to OKLab, written to `out` at `o`. */
export function linearToOklab(r: number, g: number, b: number, out: Float32Array | number[], o = 0): void {
  const l = M.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = M.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = M.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  out[o] = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  out[o + 1] = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  out[o + 2] = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
}

/** OKLab to linear RGB (unclamped), written to `out` at `o`. */
export function oklabToLinear(L: number, a: number, b: number, out: Float32Array | number[], o = 0): void {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  out[o] = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  out[o + 1] = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  out[o + 2] = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
}

/** An sRGB triple (0..255) in OKLab. */
export function rgbToOklab(rgb: readonly number[]): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  linearToOklab(srgbToLinear(rgb[0]), srgbToLinear(rgb[1]), srgbToLinear(rgb[2]), out);
  return out;
}

/** An OKLab triple as sRGB (0..255, clamped, not rounded). */
export function oklabToRgb(lab: readonly number[]): [number, number, number] {
  const lin = [0, 0, 0];
  oklabToLinear(lab[0], lab[1], lab[2], lin);
  return [linearToSrgb(lin[0]), linearToSrgb(lin[1]), linearToSrgb(lin[2])];
}

/** ΔE_OK: Euclidean distance in OKLab. Black to white is 1. */
export function deltaE(p: readonly number[], q: readonly number[]): number {
  const a = p[0] - q[0];
  const b = p[1] - q[1];
  const c = p[2] - q[2];
  return M.sqrt(a * a + b * b + c * c);
}
