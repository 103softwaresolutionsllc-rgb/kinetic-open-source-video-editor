// ─────────────────────────────────────────────────────────────────────────────
// Bin delete Undo verification harness.
//
// Proves the wiring behind deletion Undo (the Dec 24, 2026 fix for
// "Delete purges bin media with no Undo"):
//   1. removeClipById no longer revokes the clip's object URL at
//      deletion time — that revoke was the point of no return. The
//      clip is held whole (File + URL) in the pending-removal slot.
//   2. Finalizing a deletion — window expiry or a superseding
//      deletion — is the only path that revokes, and it judges
//      "still in use" against the latest layers (duplicates share a
//      URL) via layersRef.
//   3. Undo restores through the app's own state paths: ADD_CLIP,
//      then REORDER_CLIPS on the packed main track or REPOSITION_CLIP
//      on free layers, and re-selects the clip.
//   4. The status row offers the Undo button exactly while a removal
//      is pending.
//
// The reducer paths Undo commits through (ADD_CLIP / REORDER_CLIPS /
// REPOSITION_CLIP) are the same ones imports and drags already prove
// in verify-clip-timing.mjs; this harness pins the delete-side wiring
// in the editor source.
//
// Usage: node scripts/verify-bin-delete-undo.mjs
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const source = readFileSync(join(root, 'src/components/VideoEditor.jsx'), 'utf8');

let failures = 0;
function check(label, ok) {
  if (!ok) failures += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`);
}

const removeStart = source.indexOf('const removeClipById');
const removeEnd = source.indexOf('function previewClip', removeStart);
const removeBody = source.slice(removeStart, removeEnd);

check(
  'removeClipById holds the clip in the pending-removal slot',
  removeBody.includes('pendingRemovalRef.current = pending') &&
    removeBody.includes('setPendingRemoval(pending)')
);
check(
  'removeClipById does NOT revoke the clip URL at deletion time',
  !removeBody.includes('revokeClipMedia')
);
check(
  'removeClipById starts the Undo window timer',
  removeBody.includes('pendingRemovalTimerRef.current = setTimeout(') &&
    removeBody.includes('10000')
);
check(
  'a new deletion finalizes the previously held one',
  removeBody.includes('finalizePendingRemoval();')
);
check(
  'finalize revokes against the latest layers (shared-URL guard)',
  source.includes(
    'revokeClipMedia(pending.clip, collectMediaUrls(layersRef.current))'
  )
);

const undoStart = source.indexOf('const undoPendingRemoval');
const undoBody = source.slice(undoStart, undoStart + 2600);
check(
  'Undo re-adds the held clip through ADD_CLIP',
  undoBody.includes('addClip(layerId, clip)')
);
check(
  'Undo restores main-track position via reorderClips',
  undoBody.includes('reorderClips(layerId, fromIndex, toIndex)')
);
check(
  'Undo restores free-layer position via repositionClip',
  undoBody.includes('repositionClip(layerId, clip.id, clip.timelineStart ?? 0)')
);
check(
  'Undo re-selects the restored clip',
  undoBody.includes('selectClip(clip.id, layerId)')
);
check(
  'Undo says so when the target track is locked',
  undoBody.includes('its track is locked')
);
check(
  'status row renders the Undo button only while a removal is pending',
  source.includes('{pendingRemoval && (') &&
    source.includes('onClick={undoPendingRemoval}') &&
    source.includes('Undo delete')
);
check(
  'the Undo timer is cleared on unmount',
  source.includes('clearTimeout(pendingRemovalTimerRef.current)')
);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
