// ─────────────────────────────────────────────────────────────────────────────
// Audio fade-out verification harness.
//
// Proves the rules behind the audio-track fade-out (the Dec 24, 2026
// fix for "audio clips have no fade-out control"):
//   1. The fade filter builder mirrors buildFadeFilters' main-track
//      fade-out semantics: no fade → no filter; a fade at least as
//      long as the segment → no filter; otherwise afade=t=out ending
//      exactly at the segment end.
//   2. The audio mix exporter actually applies the filter to the
//      per-clip segment encode (the mixdown only delays + gains, so a
//      fade that never reaches the segment encode would be silent).
//   3. The bin's audio clip card carries the Fade Out control wired
//      to the same updateClipById path as Volume.
//
// Usage: node scripts/verify-audio-fade-out.mjs
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const { clipAudioFadeOutFilter } = await import(
  join(root, 'src/utils/audioExportFilters.js')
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

// 1. Filter semantics.
check('no fadeOut field → null', clipAudioFadeOutFilter({}, 10), null);
check('fadeOut 0 → null', clipAudioFadeOutFilter({ fadeOut: 0 }, 10), null);
check(
  'fadeOut 1.5 on a 10s segment',
  clipAudioFadeOutFilter({ fadeOut: 1.5 }, 10),
  'afade=t=out:st=8.5:d=1.5'
);
check(
  'fadeOut equal to duration → null (mirrors buildFadeFilters)',
  clipAudioFadeOutFilter({ fadeOut: 10 }, 10),
  null
);
check(
  'fadeOut longer than duration → null',
  clipAudioFadeOutFilter({ fadeOut: 12 }, 10),
  null
);
check(
  'fadeOut 0.5 on a 0.6s segment',
  clipAudioFadeOutFilter({ fadeOut: 0.5 }, 0.6),
  'afade=t=out:st=0.09999999999999998:d=0.5'
);

// 2. Export wiring: the mix must pass the filter to the segment encode.
const mixSource = readFileSync(join(root, 'src/utils/exportAudioMix.js'), 'utf8');
check(
  'exportAudioMix imports clipAudioFadeOutFilter',
  mixSource.includes("clipAudioFadeOutFilter,") ||
    mixSource.includes('clipAudioFadeOutFilter }'),
  true
);
check(
  'exportAudioMix passes -af with the fade filter to the segment encode',
  mixSource.includes("...(fadeOutFilter ? ['-af', fadeOutFilter] : [])"),
  true
);

// 3. UI wiring: the audio bin card exposes the control on updateClipById.
const editorSource = readFileSync(
  join(root, 'src/components/VideoEditor.jsx'),
  'utf8'
);
const audioCardStart = editorSource.indexOf('audioClips.map((clip)');
const audioCard = editorSource.slice(audioCardStart, audioCardStart + 12000);
check('audio bin card has a Fade Out row', audioCard.includes('Fade Out'), true);
check(
  'Fade Out row writes fadeOut through updateClipById',
  audioCard.includes('fadeOut: Number(e.target.value)'),
  true
);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
