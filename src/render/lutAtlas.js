// LUT atlas packing for the WebGL1 grade preview (LUT Phase 1).
//
// WebGL1 has no 3D textures, so the 3D LUT is packed into a 2D atlas:
// the blue (z) slices are laid side by side horizontally — slice z
// occupies x ∈ [z·size, (z+1)·size), red runs along x inside a slice and
// green along y — giving an atlas of size² × size texels. The shader
// (src/render/gradeShader.js) samples the two slices bracketing the
// input's blue coordinate with the texture's hardware bilinear filtering
// (which interpolates red and green inside each slice) and mixes them by
// the blue fraction: manual trilinear, the same math as sampleLut() in
// src/utils/lut.js and FFmpeg's lut3d interp=trilinear.
//
// Precision: the atlas is 8-bit, like the video texture it grades and
// like FFmpeg's uint8 graph — the parsed float data is quantized to
// 0..255 here. That bounds the preview's LUT error to about 1 LSB,
// inside the tolerance scripts/verify-lut.mjs asserts against the float
// reference sampler.

function toByte(v) {
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}

/**
 * Pack a parsed LUT (from parseCube) into atlas pixels:
 * { width, height, size, data: Uint8Array (RGBA), domainMin, domainMax }.
 */
export function buildLutAtlas(parsed) {
  const n = parsed.size;
  const width = n * n;
  const height = n;
  const data = new Uint8Array(width * height * 4);
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const src = ((b * n + g) * n + r) * 3;
        const dst = (g * width + b * n + r) * 4;
        data[dst] = toByte(parsed.data[src]);
        data[dst + 1] = toByte(parsed.data[src + 1]);
        data[dst + 2] = toByte(parsed.data[src + 2]);
        data[dst + 3] = 255;
      }
    }
  }
  return {
    width,
    height,
    size: n,
    data,
    domainMin: parsed.domainMin,
    domainMax: parsed.domainMax,
  };
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

function domainCoord(value, channel, atlas) {
  const lo = atlas.domainMin?.[channel] ?? 0;
  const hi = atlas.domainMax?.[channel] ?? 1;
  const t = hi > lo ? (value - lo) / (hi - lo) : value;
  return clamp01(t);
}

// Bilinear sample of one atlas slice at continuous lattice coordinates
// (fx, fy in texel-index space). This mirrors what the GPU's LINEAR
// filtering computes for the shader's texel-center UVs: neighbors are
// floor/ceil texels with fractional weights, clamped at the slice edge.
function sampleSlice(atlas, slice, fx, fy) {
  const n = atlas.size;
  const width = atlas.width;
  const data = atlas.data;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(x0 + 1, n - 1);
  const y1 = Math.min(y0 + 1, n - 1);
  const wx = fx - x0;
  const wy = fy - y0;
  const texel = (x, y) => (y * width + slice * n + x) * 4;
  const out = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c00 = data[texel(x0, y0) + ch] / 255;
    const c10 = data[texel(x1, y0) + ch] / 255;
    const c01 = data[texel(x0, y1) + ch] / 255;
    const c11 = data[texel(x1, y1) + ch] / 255;
    const top = c00 + (c10 - c00) * wx;
    const bottom = c01 + (c11 - c01) * wx;
    out[ch] = top + (bottom - top) * wy;
  }
  return out;
}

/**
 * JS mirror of the shader's atlas sampling (same addressing, same
 * domain mapping), so scripts/verify-lut.mjs can prove the packed atlas
 * and the addressing reproduce sampleLut() before any GPU is involved.
 * Inputs are display-space 0..1; output is [r, g, b] in 0..1.
 */
export function sampleLutAtlas(atlas, size, r, g, b) {
  const n = size;
  const sx = domainCoord(r, 0, atlas) * (n - 1);
  const sy = domainCoord(g, 1, atlas) * (n - 1);
  const sz = domainCoord(b, 2, atlas) * (n - 1);
  const z0 = Math.floor(sz);
  const z1 = Math.min(z0 + 1, n - 1);
  const fz = sz - z0;
  const s0 = sampleSlice(atlas, z0, sx, sy);
  const s1 = sampleSlice(atlas, z1, sx, sy);
  return [
    s0[0] + (s1[0] - s0[0]) * fz,
    s0[1] + (s1[1] - s0[1]) * fz,
    s0[2] + (s1[2] - s0[2]) * fz,
  ];
}
