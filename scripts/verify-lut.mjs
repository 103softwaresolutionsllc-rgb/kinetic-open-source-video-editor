// ─────────────────────────────────────────────────────────────────────────────
// LUT verification harness (LUT Phase 1).
//
// Proves the three implementations of the LUT math agree before any GPU
// or browser is involved:
//   1. parseCube / bakeCube round-trip and the plain-language rejections.
//   2. sampleLut (float trilinear reference) — exact at lattice points,
//      and the center of a 2³ LUT is the mean of its corners.
//   3. sampleLutAtlas (the JS mirror of the preview shader's atlas
//      addressing, over the 8-bit packed atlas) vs sampleLut — the atlas
//      quantizes to 8 bits like the GPU texture and FFmpeg's uint8
//      graph, so agreement is asserted within 2/255.
//   4. buildEffectFilters emits lut3d (interp=trilinear) after the rest
//      of the grade chain, only when a clip has a LUT set; and
//      resolveClipGrade keeps legacy projects LUT-free by default.
//
// Usage: node scripts/verify-lut.mjs
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const { parseCube, sampleLut, bakeCube, lutExportFileName } = await import(
  join(here, '..', 'src', 'utils', 'lut.js')
);
const { buildLutAtlas, sampleLutAtlas } = await import(
  join(here, '..', 'src', 'render', 'lutAtlas.js')
);
const { buildEffectFilters, resolveClipGrade } = await import(
  join(here, '..', 'src', 'utils', 'videoEffects.js')
);

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

const close = (a, b, tol) => Math.abs(a - b) <= tol;
const vecClose = (a, b, tol) =>
  a.length === b.length && a.every((v, i) => close(v, b[i], tol));

// Deterministic PRNG so the random-point check is reproducible.
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ── 1. bake → parse round-trip ───────────────────────────────────────────────

{
  const text = bakeCube((r, g, b) => [r, g, b], 4, 'Identity');
  const lut = parseCube(text);
  check('bakeCube(identity, 4) parses back to size 4', lut.size === 4);
  check(
    'round-tripped data count is 4^3 * 3',
    lut.data.length === 64 * 3,
    `got ${lut.data.length}`
  );
  check('round-tripped title survives', lut.title === 'Identity');
}

// ── 2. sampler exactness ─────────────────────────────────────────────────────

{
  // A channel-swapping LUT makes lattice mix-ups visible (identity would
  // pass even with permuted axes).
  const fn = (r, g, b) => [g, b, r];
  const lut = parseCube(bakeCube(fn, 4));
  let ok = true;
  for (const [r, g, b] of [
    [0, 0, 0],
    [1, 1, 1],
    [1 / 3, 2 / 3, 1],
    [2 / 3, 0, 1 / 3],
    [1, 1 / 3, 2 / 3],
  ]) {
    if (!vecClose(sampleLut(lut, r, g, b), fn(r, g, b), 1e-6)) ok = false;
  }
  check('sampleLut returns lattice values at lattice points (1e-6)', ok);
}

{
  // Eight distinct corners; the center of a trilinear cell is their mean.
  const corners = [
    [0.1, 0.9, 0.2],
    [0.8, 0.1, 0.4],
    [0.3, 0.3, 0.9],
    [0.6, 0.7, 0.1],
    [0.9, 0.2, 0.6],
    [0.2, 0.5, 0.8],
    [0.5, 0.8, 0.3],
    [0.4, 0.4, 0.5],
  ];
  // File order: red fastest, then green, then blue.
  const data = new Float32Array(8 * 3);
  corners.forEach((c, i) => data.set(c, i * 3));
  const lut = {
    size: 2,
    data,
    title: null,
    domainMin: [0, 0, 0],
    domainMax: [1, 1, 1],
  };
  const mean = [0, 1, 2].map(
    (ch) => corners.reduce((sum, c) => sum + c[ch], 0) / 8
  );
  // Tolerance is 1e-6, not tighter: the lattice lives in a Float32Array,
  // whose storage precision (~1e-7 relative) is the floor here.
  check(
    'sampleLut at the center of a 2^3 LUT is the mean of its corners',
    vecClose(sampleLut(lut, 0.5, 0.5, 0.5), mean, 1e-6)
  );
}

// ── 3. atlas mirror vs float reference ───────────────────────────────────────

{
  const fn = (r, g, b) => [
    Math.pow(r, 1.4) * 0.9 + g * 0.1,
    Math.pow(g, 0.8) * 0.85 + b * 0.15,
    Math.pow(b, 1.2) * 0.95 + r * 0.05,
  ];
  const lut = parseCube(bakeCube(fn, 8));
  const atlas = buildLutAtlas(lut);
  check(
    'atlas dimensions are size^2 x size',
    atlas.width === 64 && atlas.height === 8,
    `got ${atlas.width}x${atlas.height}`
  );
  const rand = mulberry32(20261128);
  let maxErr = 0;
  for (let i = 0; i < 25; i++) {
    const p = [rand(), rand(), rand()];
    const ref = sampleLut(lut, p[0], p[1], p[2]);
    const got = sampleLutAtlas(atlas, lut.size, p[0], p[1], p[2]);
    for (let ch = 0; ch < 3; ch++) {
      maxErr = Math.max(maxErr, Math.abs(ref[ch] - got[ch]));
    }
  }
  check(
    'sampleLutAtlas agrees with sampleLut within 2/255 at 25 random points',
    maxErr <= 2 / 255,
    `max err ${(maxErr * 255).toFixed(2)}/255`
  );
}

// ── 4. parser rejections ─────────────────────────────────────────────────────

{
  let threw1D = false;
  try {
    parseCube('LUT_1D_SIZE 4\n0 0 0\n0.33 0.33 0.33\n0.66 0.66 0.66\n1 1 1\n');
  } catch {
    threw1D = true;
  }
  check('parseCube rejects a 1D-only file', threw1D);

  let threwTruncated = false;
  try {
    parseCube('LUT_3D_SIZE 4\n' + '0.1 0.2 0.3\n'.repeat(10));
  } catch {
    threwTruncated = true;
  }
  check('parseCube rejects a truncated file', threwTruncated);
}

// ── 5. export chain + grade resolution ───────────────────────────────────────

{
  const withLut = buildEffectFilters({
    grade: { preset: 'vivid', lutId: 'lut-test-1', lutMix: 1 },
  });
  const lutIdx = withLut.findIndex((f) => f.startsWith('lut3d='));
  const eqIdx = withLut.findIndex((f) => f.startsWith('eq='));
  check(
    'clip with a LUT emits lut3d with the registry file name + trilinear',
    lutIdx >= 0 &&
      withLut[lutIdx].includes(`file='${lutExportFileName('lut-test-1', 1)}'`) &&
      withLut[lutIdx].includes('interp=trilinear'),
    withLut.join(',')
  );
  check(
    'lut3d is positioned after the eq chain',
    lutIdx > eqIdx && eqIdx >= 0,
    withLut.join(',')
  );

  const partial = buildEffectFilters({
    grade: { preset: 'none', lutId: 'lut-test-1', lutMix: 0.5 },
  });
  check(
    'partial intensity references the mix-baked file name',
    partial.some((f) => f.includes(`file='lut_lut-test-1_mix500.cube'`)),
    partial.join(',')
  );

  const without = buildEffectFilters({ effectPreset: 'vivid' });
  check(
    'clip without a LUT emits no lut3d',
    !without.some((f) => f.includes('lut3d')),
    without.join(',')
  );

  const legacy = resolveClipGrade({ effectPreset: 'cool', brightness: 0.2 });
  check(
    'legacy clip resolves with lutId null and lutMix 1',
    legacy.lutId === null && legacy.lutName === null && legacy.lutMix === 1
  );
}

console.log(
  failures === 0 ? '\nAll LUT checks passed.' : `\n${failures} check(s) FAILED.`
);
process.exit(failures === 0 ? 0 : 1);
