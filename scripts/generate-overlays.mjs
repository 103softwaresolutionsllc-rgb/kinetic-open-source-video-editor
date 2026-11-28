// ─────────────────────────────────────────────────────────────────────────────
// Starter overlay pack generator (Resources Phase 2).
//
// Renders the four bundled overlay loops in public/assets/overlays/ with
// the system FFmpeg. The .webm files are this script's committed output —
// regenerate, never hand-edit:
//
//   node scripts/generate-overlays.mjs        (requires ffmpeg on PATH)
//
// ── Format decision (from investigating Kinetic's compositing model) ──────
// Kinetic's timeline does NOT composite layers: the preview shows one clip
// at a time, and the timeline export encodes every video-layer clip as a
// sequential segment and concatenates them. There is no clip opacity
// property. The ONE true compositing surface is the Node Graph's Merge
// node, and it honors a foreground alpha channel in BOTH of its paths:
//   • preview — the canvas draws the foreground source-over at the merge's
//     mix, so the source's own alpha shows through;
//   • export  — the compiler runs the foreground through format=rgba and
//     colorchannelmixer aa=<mix> (which MULTIPLIES the source alpha) into
//     FFmpeg's overlay filter, which composites by that alpha.
// So the overlays ship as VP9 WebM with a real alpha channel (yuva420p):
// the effect lives in the alpha plane over simple RGB content, and a Merge
// lays it over footage exactly as authored. On the timeline an overlay is
// an ordinary clip (it grades, trims, and plays like any other); its alpha
// matters when it is merged over another clip in the Node Graph.
//
// Verification note: FFmpeg itself cannot decode WebM VP9 alpha back (its
// probe reports the color stream as yuv420p; the alpha rides in WebM
// BlockAdditional elements, which is what browsers read). The pack's
// verify script (scripts/verify-resources.mjs) therefore asserts alpha at
// the container level — the AlphaMode track element plus per-frame
// BlockAdditional data — rather than via ffprobe's pix_fmt.
//
// ── Recipes (all procedural, all original) ──────────────────────────────────
// Film Grain      White content; the grain lives in the alpha plane —
//                 half-resolution quantized noise (4 levels, max ~130/255)
//                 upscaled, changing at 12 fps. Content is flat white and
//                 the alpha noise is quantized and spatially soft because
//                 raw full-frame noise is nearly incompressible (a naive
//                 version of this file measured 49 MB; this recipe ~1 MB).
// Dust & Scratches White content; alpha = sparse random specks (fresh each
//                 frame) plus up to two thin vertical scratch lines whose
//                 columns jump every 6 frames, intensity flickering along
//                 their length. Lightly blurred so edges aren't digital.
// Light Leak      Two warm Gaussian blobs (orange, red-pink) drifting on
//                 sine/cosine paths with the loop's exact period, so the
//                 loop is seamless; alpha follows the brighter blob.
//                 Computed at half resolution and upscaled — the blobs are
//                 soft gradients, so nothing is lost.
// Vignette Pulse  Black content; alpha = a radial falloff (clear center,
//                 dark edges) whose strength breathes with a sine over the
//                 loop's exact period — also seamless.
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const outDir = join(root, 'public', 'assets', 'overlays');

const W = 960;
const H = 540;
const FPS = 24;

function encode(name, inputs, filterComplex, extra = []) {
  const args = [];
  for (const input of inputs) args.push('-f', 'lavfi', '-i', input);
  args.push(
    '-filter_complex', filterComplex,
    '-c:v', 'libvpx-vp9',
    '-pix_fmt', 'yuva420p',
    '-deadline', 'good',
    '-cpu-used', '4',
    '-an',
    ...extra,
    '-y', join(outDir, name)
  );
  console.log(`rendering ${name}…`);
  execFileSync('ffmpeg', args, { stdio: ['ignore', 'ignore', 'inherit'] });
  console.log(`wrote public/assets/overlays/${name}`);
}

const solid = (color, d) => `color=c=${color}:s=${W}x${H}:r=${FPS}:d=${d}`;
const graySource = (geqLum, d, w = W, h = H) =>
  `nullsrc=s=${w}x${h}:r=${FPS}:d=${d},format=yuv420p,geq=lum='${geqLum}':cb=128:cr=128`;
const MERGE = '[0:v]format=yuva420p[main];[main][1:v]alphamerge,format=yuva420p';

mkdirSync(outDir, { recursive: true });

// ── Film Grain (4 s) ─────────────────────────────────────────────────────────
// Alpha noise generated at half resolution and 12 fps (grain doesn't need
// 24 distinct rolls a second), quantized to 4 levels, then upscaled and
// duplicated to the 24 fps timeline rate.
const grainAlpha =
  `nullsrc=s=480x270:r=12:d=4,format=yuv420p,` +
  `geq=lum='floor(random(2)*4)/3*130':cb=128:cr=128,` +
  `scale=${W}:${H}:flags=bilinear,fps=${FPS}`;
encode('film-grain.webm', [solid('white', 4), grainAlpha], MERGE, [
  '-b:v', '900k', '-crf', '42',
]);

// ── Dust & Scratches (5 s) ───────────────────────────────────────────────────
const scratchCol = (seed) =>
  `floor((0.5+0.5*sin(floor(N/6)*${seed}))*900)+30`;
const dustAlpha =
  `max(if(gt(random(3),0.99965),170,0),` +
  `min(200,(eq(X,${scratchCol('12.9898')})+eq(X,${scratchCol('78.233+40')}))` +
  `*(90+50*sin(Y*0.11+floor(N/6)))))`;
encode(
  'dust-scratches.webm',
  [solid('white', 5), graySource(dustAlpha, 5) + ',gblur=sigma=0.5'],
  MERGE,
  ['-b:v', '0', '-crf', '32']
);

// ── Light Leak (6 s, seamless) ───────────────────────────────────────────────
const blob = (cx, cy, sigma) =>
  `exp(-((X-(${cx}))*(X-(${cx}))+(Y-(${cy}))*(Y-(${cy})))/(2*${sigma}*${sigma}))`;
const T6 = `2*PI*T/6`;
const b1 = blob(`100+45*sin(${T6})`, `75+30*cos(${T6})`, 95);
const b2 = blob(`390+35*cos(${T6})`, `210+25*sin(${T6})`, 75);
const leakContent =
  `nullsrc=s=480x270:r=${FPS}:d=6,format=rgb24,` +
  `geq=r='255*${b1}+255*${b2}':g='150*${b1}+80*${b2}':b='60*${b1}+90*${b2}',` +
  `scale=${W}:${H}:flags=bilinear,format=yuv420p`;
const leakAlpha =
  graySource(`230*max(${b1},${b2})`, 6, 480, 270) +
  `,scale=${W}:${H}:flags=bilinear`;
encode(
  'light-leak.webm',
  [leakContent, leakAlpha],
  `${MERGE},gblur=sigma=6,format=yuva420p`,
  ['-b:v', '0', '-crf', '32']
);

// ── Vignette Pulse (5 s, seamless) ───────────────────────────────────────────
const vignetteAlpha =
  `235*pow(clip((sqrt(((X-480)/600)*((X-480)/600)+((Y-270)/600)*((Y-270)/600))-0.42)/0.55,0,1),1.6)` +
  `*(0.78+0.22*sin(2*PI*T/5))`;
encode(
  'vignette-pulse.webm',
  [solid('black', 5), graySource(vignetteAlpha, 5)],
  MERGE,
  ['-b:v', '0', '-crf', '32']
);
