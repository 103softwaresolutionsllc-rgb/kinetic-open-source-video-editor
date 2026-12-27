# WebCodecs export prototype — benchmark report

**Date:** 2026-12-26 · **Branch:** `feat/webcodecs-export-prototype` · **Status:** prototype for a merge decision — nothing here is merged or live.

## What was built

An alternative MP4 export path (`src/utils/webcodecsExport.js`) behind the
`webcodecs-export` feature flag (`src/utils/featureFlags.js`), **off by
default**. With the flag off, export is exactly the existing FFmpeg.wasm
pipeline. With it on, an eligible project exports through WebCodecs:
mp4box demux → `VideoDecoder` → canvas compositing (letterbox, clip fades,
crossfade/dip transitions) → `VideoEncoder` → mp4-muxer, with clip audio
decoded via Web Audio, mixed offline (trims, volume, fades, transition
crossfades), and encoded with `AudioEncoder`.

**Fallback is explicit, never silent.** The path refuses — with a named
reason that is logged and shown in the export UI before the standard
export takes over — when: the format isn't MP4, the project uses text
overlays, brand-kit settings, separate audio tracks, cropped or
graded/effected clips, or wipe transitions; a clip's video codec isn't
H.264/VP9; or the browser lacks the needed WebCodecs encoders (e.g.
Firefox Android). The decision logic is covered by
`scripts/verify-webcodecs-export.mjs`; all pre-existing verify scripts
still pass and the production build is clean.

## Method

- **Clips:** real ByteBot Episode 3 production clips
  (`shot01.mp4`–`shot06.mp4`; H.264 + AAC, 854×480 @ 24 fps, 5.056 s each).
  The same clips, in the same order, for both paths.
- **Settings (identical for both paths):** MP4, 1280×720, 30 fps, 5 Mbps.
- **FFmpeg path:** the app's current pipeline, reproduced stage-for-stage
  in the harness — per-clip segment encodes (libx264 veryfast, scale/pad,
  AAC), boundary bodies, **one fresh core per transition** with files
  ferried through JS memory (the PRs #32–#36 architecture), concat join,
  and the format-conversion encode the app runs for any non-1920×1080
  export — using the repo's own `exportTransitions.js` functions and the
  same single-threaded core version (0.12.10) the app loads.
- **Environment:** chrome-headless-shell 148.0.7778.97 (Chromium,
  Linux x86_64) in a throttled CI-class VM (1.5 shared vCPUs), driven by
  puppeteer-core; both paths ran back-to-back in the same page
  environment. **One run per case (n = 1).** Absolute times are inflated
  by the weak CPU and are not desktop predictions; the *ratio* between
  paths, measured back-to-back, is the signal.
- Every output was verified with ffprobe and a full decode pass
  (`ffmpeg -f null`), and a mid-crossfade frame of the WebCodecs
  transition output was visually inspected (a true blend of the two
  shots, not a cut or a black frame).

## Encoder support in the test browser (`isConfigSupported`, verbatim)

| Codec | Supported |
|---|---|
| Video `avc1.640028` (H.264 High) | ✅ yes |
| Video `avc1.4d0028` (H.264 Main) | ✅ yes |
| Video `avc1.42001f` (H.264 Baseline) | ✅ yes |
| Video `vp09.00.10.08` (VP9) | ✅ yes |
| Audio `mp4a.40.2` (AAC-LC) | ❌ **no** |
| Audio `opus` | ✅ yes |

H.264 *decode* of the clips was also supported. Because AAC **encode**
is unavailable in this Chromium build, the WebCodecs path encoded audio
as **Opus in MP4** (its designed second choice). Opus-in-MP4 plays in
browsers and most modern players, but it is not as universally accepted
as AAC (notably by some Apple tooling). AAC encode availability is
platform-dependent and must be re-probed on real target machines; the
prototype probes at export time and falls back if neither AAC nor Opus
is available.

## Results

| Case | Timeline | FFmpeg.wasm (current) | WebCodecs (prototype) | Speedup |
|---|---|---:|---:|---:|
| Single clip (shot01) | 5.06 s | **93.5 s** (3,017,129 B) | **7.0 s** (3,149,266 B) | **13.4×** |
| Join (3 clips, hard cuts) | 15.17 s | **248.8 s** (8,625,072 B) | **19.9 s** (9,177,200 B) | **12.5×** |
| Transition-heavy (6 clips, 5 × 1 s crossfades) | 25.34 s | **744.0 s** (15,613,633 B) | **38.8 s** (15,425,238 B) | **19.2×** |

All six outputs: 1280×720 H.264 video; FFmpeg outputs carry AAC audio,
WebCodecs outputs carry Opus audio (see above); durations match the
expected timeline math (transition case: 6 × 5.056 − 5 × 1.0 = 25.34 s;
WebCodecs output measured 25.36 s, FFmpeg 25.42 s). All outputs passed
the full decode check with no errors.

Notes on the runs:

- The FFmpeg transition case **completed without running out of
  memory** — the fresh-core-per-transition architecture does its job —
  but took 12 minutes 24 seconds for a 25-second timeline in this
  environment. (The full-suite harness run's 1,100 s driver budget
  expired during this case; it was re-run standalone with a one-hour
  budget and completed. The single/join numbers come from the first
  run's step log, with output sizes/durations confirmed by ffprobe.)
- Nothing failed or fell back in the WebCodecs runs: all three cases
  exported end-to-end through the prototype path.
- Two real bugs were found and fixed during bring-up, both in the
  prototype: mp4box 2.x `createFile()` defaults to discarding media
  data while parsing, so sample extraction silently starved until
  `createFile(true)`; and `AudioData` construction requires an explicit
  `numberOfChannels`.

## Recommendation: **ADOPT** — as an opt-in path, not a replacement

Adopt the WebCodecs path behind its flag (default still off) and start
using it for eligible projects: it was **12–19× faster on every case**,
including the transition-heavy case that is the current pipeline's worst
case, and its outputs verified as correct, playable files. The FFmpeg
path stays as the default and the fallback for everything the prototype
doesn't cover.

Before flipping the default, three checks on real hardware (none of
which this VM can answer):

1. **Desktop Chrome + Safari timings and encoder support** — hardware
   encoders change both the speed and which configs are offered.
2. **AAC encode availability per platform** — if a target platform
   offers only Opus, decide whether Opus-in-MP4 is acceptable for the
   audience or whether those exports should fall back to FFmpeg/AAC.
3. **Longer timelines** — the prototype holds decoded audio and output
   in memory; a 10+ minute project should be soak-tested before the
   flag becomes the default.

Coverage to add before the path can cover more projects: text overlays,
brand kit, separate audio tracks, wipe transitions, and graded clips —
each is currently an explicit, named fallback, so nothing is silently
lost in the meantime.
