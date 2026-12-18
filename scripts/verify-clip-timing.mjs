// ─────────────────────────────────────────────────────────────────────────────
// Precise clip timing verification harness.
//
// Proves the pure rules behind the inspector's numeric Start / Duration
// fields (src/utils/clipTimingInput.js) in node:
//   1. Parsing: plain seconds and m:ss(.s) are accepted; empty,
//      negative, non-numeric, and out-of-range colon forms are not.
//   2. Formatting round-trips through the parser and matches the
//      inspector's m:ss.s badge format.
//   3. Start commits on a free layer honour the typed value exactly
//      (clamped at 0) — the REPOSITION_CLIP path a drag takes there.
//   4. Start commits on the main video layer resolve to the reorder
//      whose packed start is closest to the target — the
//      REORDER_CLIPS path a drag takes there — landing exactly when
//      the target is an achievable packed start.
//   5. Duration commits mirror the timeline resize handle: clamped
//      to the source media, with a 0.1s floor.
//   6. Audio-layer clips (the inspector follow-up): selection resolves
//      them through the same findClipById the editor uses, and their
//      typed Start / Duration commits take the free-layer paths —
//      exact reposition, sourceEnd clamp — with neighbours present.
//   7. Start-commit trim invariance (the Episode 2 regression): a
//      typed Start must change ONLY timeline position — sourceStart,
//      sourceEnd and duration are invariant, on free layers and the
//      main track, for clips trimmed to In = 0 and In > 0. (The live
//      failure's 1.0s/1.3s In jumps came from the bin's always-live In
//      slider, not from this path — these checks pin that this path
//      has no route to those values, which the bin fix relies on.)
//
// Usage: node scripts/verify-clip-timing.mjs
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const {
  parseTimeInput,
  formatTimeInput,
  resolveStartCommit,
  resolveDurationCommit,
} = await import(join(root, 'src', 'utils', 'clipTimingInput.js'));
const {
  VIDEO_LAYER_ID,
  AUDIO_LAYER_ID,
  findClipById,
  clipTrimmedDuration,
  recalcSequentialTimelineStarts,
} = await import(join(root, 'src', 'utils', 'clipTimeline.js'));

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}
const near = (a, b) => Math.abs(a - b) < 1e-9;

// ── 1. parsing ───────────────────────────────────────────────────────────────

check('parse: plain seconds', parseTimeInput('31.5') === 31.5);
check('parse: whole seconds', parseTimeInput('31') === 31);
check('parse: leading-dot seconds', parseTimeInput('.5') === 0.5);
check('parse: colon form', near(parseTimeInput('1:05.5'), 65.5));
check('parse: colon form, whole seconds', parseTimeInput('0:31') === 31);
check('parse: surrounding whitespace', parseTimeInput('  12.5 ') === 12.5);
check('parse: empty is invalid', parseTimeInput('') === null);
check('parse: blank is invalid', parseTimeInput('   ') === null);
check('parse: negative is invalid', parseTimeInput('-5') === null);
check('parse: text is invalid', parseTimeInput('abc') === null);
check('parse: colon seconds >= 60 is invalid', parseTimeInput('1:75') === null);
check('parse: two colons is invalid', parseTimeInput('1:2:3') === null);
check('parse: non-string is invalid', parseTimeInput(31.5) === null);

// ── 2. formatting ────────────────────────────────────────────────────────────

check('format: 65.5 -> "1:05.5"', formatTimeInput(65.5) === '1:05.5');
check('format: 31 -> "0:31.0"', formatTimeInput(31) === '0:31.0');
check('format: 0 -> "0:00.0"', formatTimeInput(0) === '0:00.0');
check(
  'format/parse round-trip',
  near(parseTimeInput(formatTimeInput(95.5)), 95.5) &&
    near(parseTimeInput(formatTimeInput(7.5)), 7.5)
);

// ── 3. start commits on a free layer ─────────────────────────────────────────

const free = resolveStartCommit({
  layerId: AUDIO_LAYER_ID,
  clips: [],
  clipId: 'theme',
  targetStart: 0,
});
check(
  'free layer: exact zero honoured (the Episode 2 intro-theme case)',
  free.kind === 'reposition' && free.timelineStart === 0
);
const freeExact = resolveStartCommit({
  layerId: AUDIO_LAYER_ID,
  clips: [],
  clipId: 'theme',
  targetStart: 95.9,
});
check(
  'free layer: exact fractional start honoured, no snapping',
  freeExact.kind === 'reposition' && near(freeExact.timelineStart, 95.9)
);
const freeClamp = resolveStartCommit({
  layerId: 'layer-added-video',
  clips: [],
  clipId: 'x',
  targetStart: -3,
});
check(
  'free layer: negative clamps to 0, matching REPOSITION_CLIP',
  freeClamp.kind === 'reposition' && freeClamp.timelineStart === 0
);

// ── 4. start commits on the main video layer ─────────────────────────────────

const seq = [
  { id: 'a', timelineStart: 0, sourceStart: 0, sourceEnd: 5 },
  { id: 'b', timelineStart: 5, sourceStart: 0, sourceEnd: 5 },
  { id: 'c', timelineStart: 10, sourceStart: 0, sourceEnd: 5 },
];
const moveA = resolveStartCommit({
  layerId: VIDEO_LAYER_ID,
  clips: seq,
  clipId: 'a',
  targetStart: 5,
});
check(
  'main layer: typing the next packed start reorders one later, exactly',
  moveA.kind === 'reorder' &&
    moveA.fromIndex === 0 &&
    moveA.toIndex === 1 &&
    moveA.resultingStart === 5,
  JSON.stringify(moveA)
);
const moveC = resolveStartCommit({
  layerId: VIDEO_LAYER_ID,
  clips: seq,
  clipId: 'c',
  targetStart: 5,
});
check(
  'main layer: typing an earlier packed start reorders one earlier',
  moveC.kind === 'reorder' && moveC.fromIndex === 2 && moveC.toIndex === 1,
  JSON.stringify(moveC)
);
const stayB = resolveStartCommit({
  layerId: VIDEO_LAYER_ID,
  clips: seq,
  clipId: 'b',
  targetStart: 3,
});
check(
  'main layer: an unachievable start nearest its own place is a no-op',
  stayB.kind === 'reorder' && stayB.fromIndex === 1 && stayB.toIndex === 1,
  JSON.stringify(stayB)
);
const endC = resolveStartCommit({
  layerId: VIDEO_LAYER_ID,
  clips: seq,
  clipId: 'a',
  targetStart: 100,
});
check(
  'main layer: a target past the end moves the clip last',
  endC.kind === 'reorder' && endC.toIndex === 2 && endC.resultingStart === 10,
  JSON.stringify(endC)
);
check(
  'main layer: unknown clip resolves to null',
  resolveStartCommit({
    layerId: VIDEO_LAYER_ID,
    clips: seq,
    clipId: 'nope',
    targetStart: 5,
  }) === null
);

// ── 5. duration commits ──────────────────────────────────────────────────────

const clip = { sourceStart: 2, sourceEnd: 8, duration: 20 };
const grown = resolveDurationCommit(clip, 10);
check(
  'duration: extending moves sourceEnd, start untouched',
  grown && near(grown.sourceEnd, 12) && near(grown.duration, 10)
);
const clamped = resolveDurationCommit(clip, 60);
check(
  'duration: clamped to the source media length',
  clamped && near(clamped.sourceEnd, 20) && near(clamped.duration, 18)
);
const floored = resolveDurationCommit(clip, 0.05);
check(
  'duration: 0.1s floor, matching the resize handle',
  floored && near(floored.duration, 0.1)
);
check('duration: zero is invalid', resolveDurationCommit(clip, 0) === null);
check('duration: NaN is invalid', resolveDurationCommit(clip, NaN) === null);
check(
  'duration: a clip with no source span resolves to null',
  resolveDurationCommit({ sourceStart: 0, sourceEnd: 0 }, 5) === null
);

// ── 6. audio-layer clips in the inspector ────────────────────────────────────

const themeClip = {
  id: 'theme',
  type: 'audio',
  timelineStart: 1.0,
  sourceStart: 0,
  sourceEnd: 28.5,
  duration: 28.5,
};
const creditsClip = {
  id: 'credits-theme',
  type: 'audio',
  timelineStart: 95.9,
  sourceStart: 0,
  sourceEnd: 30.7,
  duration: 30.7,
};
const projectLayers = [
  {
    id: VIDEO_LAYER_ID,
    type: 'video',
    clips: [{ id: 'v1', type: 'video', timelineStart: 0, sourceStart: 0, sourceEnd: 5, duration: 5 }],
  },
  { id: AUDIO_LAYER_ID, type: 'audio', clips: [themeClip, creditsClip] },
];
const foundAudio = findClipById(projectLayers, 'theme');
check(
  'audio selection: findClipById resolves an audio clip and its layer',
  foundAudio?.clip.id === 'theme' && foundAudio?.layerId === AUDIO_LAYER_ID
);
const foundVideo = findClipById(projectLayers, 'v1');
check(
  'audio selection: a video clip still resolves to the video layer',
  foundVideo?.clip.id === 'v1' && foundVideo?.layerId === VIDEO_LAYER_ID
);
check(
  'audio selection: no selection resolves to null',
  findClipById(projectLayers, null) === null
);

const audioClips = [themeClip, creditsClip];
const audioToZero = resolveStartCommit({
  layerId: AUDIO_LAYER_ID,
  clips: audioClips,
  clipId: 'theme',
  targetStart: 0,
});
check(
  'audio start: typed 0 lands exactly, neighbours present (intro-theme case)',
  audioToZero.kind === 'reposition' && audioToZero.timelineStart === 0
);
const audioExact = resolveStartCommit({
  layerId: AUDIO_LAYER_ID,
  clips: audioClips,
  clipId: 'theme',
  targetStart: 42.5,
});
check(
  'audio start: fractional target honoured exactly, never a reorder',
  audioExact.kind === 'reposition' && near(audioExact.timelineStart, 42.5)
);
const audioClamp = resolveStartCommit({
  layerId: AUDIO_LAYER_ID,
  clips: audioClips,
  clipId: 'credits-theme',
  targetStart: -2,
});
check(
  'audio start: negative clamps to 0 on the audio layer too',
  audioClamp.kind === 'reposition' && audioClamp.timelineStart === 0
);

const audioTrim = resolveDurationCommit(themeClip, 20);
check(
  'audio duration: trimming moves sourceEnd, start untouched',
  audioTrim && near(audioTrim.sourceEnd, 20) && near(audioTrim.duration, 20)
);
const audioClampEnd = resolveDurationCommit(themeClip, 45);
check(
  'audio duration: clamped to the source media length',
  audioClampEnd &&
    near(audioClampEnd.sourceEnd, 28.5) &&
    near(audioClampEnd.duration, 28.5)
);
const audioFloor = resolveDurationCommit(themeClip, 0.05);
check(
  'audio duration: 0.1s floor, matching the resize handle',
  audioFloor && near(audioFloor.duration, 0.1)
);

// ── 7. start commits never touch trim ────────────────────────────────────────

// Apply a resolved Start commit the way the timeline reducer does:
// REPOSITION_CLIP writes only timelineStart (TimelineContext), and a
// main-track REORDER_CLIPS is followed by the sequential packer, which
// also writes only timelineStart.
function applyStartCommit(clips, layerId, commit, clipId) {
  if (!commit) return clips;
  if (commit.kind === 'reposition') {
    return clips.map((c) =>
      c.id === clipId
        ? { ...c, timelineStart: Math.max(0, commit.timelineStart) }
        : c
    );
  }
  if (commit.toIndex === commit.fromIndex) return clips;
  const sorted = [...clips].sort(
    (a, b) => (a.timelineStart ?? 0) - (b.timelineStart ?? 0)
  );
  const [moved] = sorted.splice(commit.fromIndex, 1);
  sorted.splice(commit.toIndex, 0, moved);
  return recalcSequentialTimelineStarts(sorted);
}
const trimOf = (c) => [c.sourceStart ?? 0, c.sourceEnd ?? 0, c.duration ?? 0];
const sameTrim = (a, b) =>
  trimOf(a).every((v, i) => near(v, trimOf(b)[i])) &&
  near(clipTrimmedDuration(a), clipTrimmedDuration(b));

// The Episode 2 vo04 shape: a 2.2s voice line, In = 0, on the audio
// layer. Setting its Start must leave it a 2.2s line.
const vo04 = {
  id: 'vo04',
  type: 'audio',
  timelineStart: 54.6,
  sourceStart: 0,
  sourceEnd: 2.2,
  duration: 2.2,
};
const vo04Commit = resolveStartCommit({
  layerId: AUDIO_LAYER_ID,
  clips: [vo04],
  clipId: 'vo04',
  targetStart: 60,
});
const [vo04After] = applyStartCommit([vo04], AUDIO_LAYER_ID, vo04Commit, 'vo04');
check(
  'start invariance: free-layer clip with In = 0 keeps its trim (vo04 shape)',
  vo04After.timelineStart === 60 && sameTrim(vo04After, vo04),
  JSON.stringify(vo04After)
);

// A clip already trimmed to In = 1.3 (one of the two values the live
// failure produced): a Start commit must preserve that trim exactly,
// not reset or extend it.
const preTrimmed = {
  id: 'vo05',
  type: 'audio',
  timelineStart: 61.6,
  sourceStart: 1.3,
  sourceEnd: 4.3,
  duration: 5.0,
};
const preCommit = resolveStartCommit({
  layerId: AUDIO_LAYER_ID,
  clips: [preTrimmed],
  clipId: 'vo05',
  targetStart: 30,
});
const [preAfter] = applyStartCommit(
  [preTrimmed],
  AUDIO_LAYER_ID,
  preCommit,
  'vo05'
);
check(
  'start invariance: free-layer clip with In = 1.3 keeps its trim exactly',
  preAfter.timelineStart === 30 &&
    preAfter.sourceStart === 1.3 &&
    sameTrim(preAfter, preTrimmed),
  JSON.stringify(preAfter)
);

// A video clip on an added (free) video layer takes the same
// reposition path — trim invariant there too.
const addedVideo = {
  id: 'av1',
  type: 'video',
  timelineStart: 3,
  sourceStart: 0.5,
  sourceEnd: 6.5,
  duration: 9,
};
const addedCommit = resolveStartCommit({
  layerId: 'layer-added-video',
  clips: [addedVideo],
  clipId: 'av1',
  targetStart: 12.5,
});
const [addedAfter] = applyStartCommit(
  [addedVideo],
  'layer-added-video',
  addedCommit,
  'av1'
);
check(
  'start invariance: added video layer clip keeps its trim',
  addedAfter.timelineStart === 12.5 && sameTrim(addedAfter, addedVideo)
);

// Main track: a reorder + repack moves positions only — every clip's
// trim (including a mid-sequence clip trimmed to In = 1.0) survives.
const mainSeq = [
  { id: 'm1', type: 'video', timelineStart: 0, sourceStart: 0, sourceEnd: 5, duration: 5 },
  { id: 'm2', type: 'video', timelineStart: 5, sourceStart: 1.0, sourceEnd: 6.0, duration: 9 },
  { id: 'm3', type: 'video', timelineStart: 10, sourceStart: 0, sourceEnd: 4, duration: 4 },
];
const mainCommit = resolveStartCommit({
  layerId: VIDEO_LAYER_ID,
  clips: mainSeq,
  clipId: 'm1',
  targetStart: 9,
});
const mainAfter = applyStartCommit(mainSeq, VIDEO_LAYER_ID, mainCommit, 'm1');
check(
  'start invariance: main-track reorder + repack preserves every trim',
  mainAfter.every((c) => sameTrim(c, mainSeq.find((o) => o.id === c.id))) &&
    mainAfter.find((c) => c.id === 'm2').sourceStart === 1.0,
  JSON.stringify(mainAfter.map(trimOf))
);
check(
  'start invariance: repacked starts are sequential positions only',
  mainAfter.map((c) => c.id).join(',') === 'm2,m3,m1' &&
    near(mainAfter[0].timelineStart, 0) &&
    near(mainAfter[1].timelineStart, 5) &&
    near(mainAfter[2].timelineStart, 9),
  JSON.stringify(mainAfter.map((c) => [c.id, c.timelineStart]))
);

// The observed failure produced In = 1.0 on a 2.2s clip and In = 1.3
// on a 3.0s clip. Sweep representative Start targets over both shapes:
// no Start commit, at any target, may write either value (or any
// trim change at all).
const observedShapes = [
  { id: 's22', type: 'audio', timelineStart: 10, sourceStart: 0, sourceEnd: 2.2, duration: 2.2 },
  { id: 's30', type: 'audio', timelineStart: 20, sourceStart: 0, sourceEnd: 3.0, duration: 3.0 },
];
const sweepOk = observedShapes.every((shape) =>
  [0, 5, shape.timelineStart, 42.5, 500].every((target) => {
    const commit = resolveStartCommit({
      layerId: AUDIO_LAYER_ID,
      clips: observedShapes,
      clipId: shape.id,
      targetStart: target,
    });
    const [after] = applyStartCommit(
      observedShapes,
      AUDIO_LAYER_ID,
      commit,
      shape.id
    ).filter((c) => c.id === shape.id);
    return after.sourceStart === 0 && sameTrim(after, shape);
  })
);
check(
  'start invariance: no Start target produces the observed 1.0s/1.3s trims',
  sweepOk
);

console.log(
  failures === 0
    ? '\nAll clip timing checks passed.'
    : `\n${failures} check(s) FAILED.`
);
process.exit(failures === 0 ? 0 : 1);
