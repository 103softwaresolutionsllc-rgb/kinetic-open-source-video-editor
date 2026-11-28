// ─────────────────────────────────────────────────────────────────────────────
// Starter LUT pack generator (Resources Phase 2).
//
// Bakes Kinetic's own preset grades to .cube files in public/assets/luts/
// so the Resources shelf can offer them as ordinary LUTs. The .cube files
// are this script's committed output — regenerate, never hand-edit:
//
//   node scripts/generate-starter-luts.mjs
//
// Sources of truth:
//   • Cinematic / Warm / Cool / Vivid come from the SAME preset definitions
//     the editor's grade model uses (PRESET_LAYERS in
//     src/utils/videoEffects.js), evaluated through the FFmpeg reference
//     model (applyGradeFfmpegModel) — so a starter LUT renders the look
//     the preset of the same name renders, as closely as a LUT can.
//   • Cinematic's preset includes a VIGNETTE, which is spatial (it depends
//     on where a pixel sits in the frame), so no LUT can hold it. The bake
//     evaluates the model at vignetteR = 0 — the frame center, where the
//     vignette factor is exactly 1 — i.e. only Cinematic's COLOR transform
//     (its eq stage) is baked. The vignette itself is not in the LUT.
//   • Teal & Orange is a split-tone function written for this pack (see
//     tealOrange() below) — original work, no third-party LUT involved.
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const outDir = join(root, 'public', 'assets', 'luts');

const { bakeCube } = await import(join(root, 'src', 'utils', 'lut.js'));
const { buildGradeUniforms, applyGradeFfmpegModel } = await import(
  join(root, 'src', 'utils', 'videoEffects.js')
);

const SIZE = 32;

// A preset's color transform as a pure (r, g, b) → (r, g, b) function in
// 0..1 space, via the shared FFmpeg reference model at the frame center
// (vignetteR = 0 — see the header note about Cinematic's vignette).
function presetFn(presetId) {
  const uniforms = buildGradeUniforms({ effectPreset: presetId });
  return (r, g, b) =>
    applyGradeFfmpegModel([r * 255, g * 255, b * 255], uniforms, 0).map(
      (v) => v / 255
    );
}

// ── Teal & Orange (written for this pack) ────────────────────────────────────
//
// A split tone: shadows are pushed toward teal, highlights toward warm
// orange, midtones mostly left alone. Weights are smooth in HSL lightness
// (quadratic, peaking at the extremes) so there are no hard bands.
//
// Skin protection: the classic failure of this look is faces going
// orange. Skin hues sit around 15°–50°, so for pixels in that hue range
// with meaningful saturation the highlight push is scaled down (by up to
// 75% at the center of the range, feathered at the edges). It is a simple
// function, not a face detector — saturated orange objects are protected
// along with skin, which is the safe direction for this look.
function tealOrange(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  const delta = max - min;
  const saturation =
    delta === 0
      ? 0
      : lightness > 0.5
        ? delta / (2 - max - min)
        : delta / (max + min);

  let hue = 0;
  if (delta !== 0) {
    if (max === r) hue = 60 * (((g - b) / delta) % 6);
    else if (max === g) hue = 60 * ((b - r) / delta + 2);
    else hue = 60 * ((r - g) / delta + 4);
    if (hue < 0) hue += 360;
  }

  let protect = 0;
  if (saturation > 0.08 && hue >= 10 && hue <= 55) {
    protect = Math.sin(((hue - 10) / 45) * Math.PI); // 0 → 1 → 0 across the range
  }

  const STRENGTH = 0.16;
  const shadowPush = STRENGTH * (1 - lightness) * (1 - lightness);
  const highlightPush =
    STRENGTH * lightness * lightness * (1 - 0.75 * protect);

  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  return [
    // Teal direction: red down, green up, blue up most.
    // Orange direction: red up, green up a little, blue down.
    clamp01(r - 0.85 * shadowPush + 0.95 * highlightPush),
    clamp01(g + 0.45 * shadowPush + 0.35 * highlightPush),
    clamp01(b + 0.6 * shadowPush - 0.75 * highlightPush),
  ];
}

const PACK = [
  { file: 'cinematic.cube', title: 'Kinetic Cinematic', fn: presetFn('cinematic') },
  { file: 'warm.cube', title: 'Kinetic Warm', fn: presetFn('warm') },
  { file: 'cool.cube', title: 'Kinetic Cool', fn: presetFn('cool') },
  { file: 'vivid.cube', title: 'Kinetic Vivid', fn: presetFn('vivid') },
  { file: 'teal-orange.cube', title: 'Kinetic Teal and Orange', fn: tealOrange },
];

mkdirSync(outDir, { recursive: true });
for (const { file, title, fn } of PACK) {
  writeFileSync(join(outDir, file), bakeCube(fn, SIZE, title));
  console.log(`wrote public/assets/luts/${file} (size ${SIZE})`);
}
