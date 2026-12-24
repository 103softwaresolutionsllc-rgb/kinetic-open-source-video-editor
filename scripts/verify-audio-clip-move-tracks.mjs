// ─────────────────────────────────────────────────────────────────────────────
// Cross-track clip move verification harness.
//
// Proves the decision rules behind moving a clip between tracks (the
// Dec 24, 2026 fix for "audio clips cannot be moved between tracks"):
//   1. A drop over a different free layer of the same type is a move
//      (audio → audio, free video → free video).
//   2. The main video track is excluded as both source and target —
//      its drops belong to the reorder paths, and MOVE_CLIP rewrites a
//      moved clip's type to the target layer's, so cross-type drops
//      must never resolve as moves.
//   3. Same-layer, unknown-layer, and missing-layer drops are not
//      moves.
//   4. The timeline component resolves the drop row from the dragged
//      clip's rendered rect and commits through moveClip, keeping the
//      selection on the clip's new track.
//
// Usage: node scripts/verify-audio-clip-move-tracks.mjs
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const { resolveCrossLayerMove, VIDEO_LAYER_ID, AUDIO_LAYER_ID } = await import(
  join(root, 'src/utils/clipTimeline.js')
);

let failures = 0;
function check(label, actual, expected) {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${label}` +
      (ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  );
}

const layers = [
  { id: VIDEO_LAYER_ID, type: 'video', clips: [] },
  { id: AUDIO_LAYER_ID, type: 'audio', clips: [] },
  { id: 'audio-layer-2', type: 'audio', clips: [] },
  { id: 'video-layer-2', type: 'video', clips: [] },
];

check(
  'audio track 1 → audio track 2 is a move',
  resolveCrossLayerMove(layers, AUDIO_LAYER_ID, 'audio-layer-2'),
  'audio-layer-2'
);
check(
  'audio track 2 → audio track 1 is a move',
  resolveCrossLayerMove(layers, 'audio-layer-2', AUDIO_LAYER_ID),
  AUDIO_LAYER_ID
);
check(
  'free video track → free video track is a move',
  resolveCrossLayerMove(layers, 'video-layer-2', 'video-layer-2') === null &&
    resolveCrossLayerMove(
      [
        ...layers,
        { id: 'video-layer-3', type: 'video', clips: [] },
      ],
      'video-layer-2',
      'video-layer-3'
    ),
  'video-layer-3'
);
check(
  'audio → video layer is not a move',
  resolveCrossLayerMove(layers, AUDIO_LAYER_ID, 'video-layer-2'),
  null
);
check(
  'audio → main video track is not a move',
  resolveCrossLayerMove(layers, AUDIO_LAYER_ID, VIDEO_LAYER_ID),
  null
);
check(
  'main video track → audio is not a move',
  resolveCrossLayerMove(layers, VIDEO_LAYER_ID, AUDIO_LAYER_ID),
  null
);
check(
  'same layer is not a move',
  resolveCrossLayerMove(layers, AUDIO_LAYER_ID, AUDIO_LAYER_ID),
  null
);
check(
  'no drop layer is not a move',
  resolveCrossLayerMove(layers, AUDIO_LAYER_ID, null),
  null
);
check(
  'unknown drop layer is not a move',
  resolveCrossLayerMove(layers, AUDIO_LAYER_ID, 'no-such-layer'),
  null
);

const timelineSource = readFileSync(
  join(root, 'src/components/MultiLayerTimeline.jsx'),
  'utf8'
);
check(
  'timeline resolves the drop row from the rendered layer elements',
  timelineSource.includes("querySelectorAll('.timeline-layer')") &&
    timelineSource.includes('resolveDropLayerId'),
  true
);
check(
  'timeline commits the move through moveClip',
  timelineSource.includes('resolveCrossLayerMove(') &&
    timelineSource.includes('moveClip('),
  true
);
check(
  'selection follows the clip to its new track',
  timelineSource.includes('selectClip(clipId, toLayerId)'),
  true
);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
