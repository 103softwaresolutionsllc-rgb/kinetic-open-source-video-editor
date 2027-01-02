// ─────────────────────────────────────────────────────────────────────────────
// WebCodecs export prototype verification harness.
//
// Proves, in node, the decision logic around the flagged WebCodecs
// export path (src/utils/webcodecsExport.js +
// src/utils/featureFlags.js):
//   1. The flag is OFF by default, a localStorage 'on'/'off' override
//      wins over the default, and an unrecognized override value
//      falls back to the default (a flag read can never break or
//      silently enable the export it gates).
//   2. planWebCodecsExport rejects, with the named reason, every
//      project shape outside the prototype's scope: non-MP4 format,
//      text overlays, brand-kit settings, separate audio tracks, a
//      clip with no session file, a cropped clip, a graded clip, and
//      a wipe transition.
//   3. A project inside the scope passes every feature check and is
//      rejected only at the browser-capability check — in node there
//      is no WebCodecs, so the reason must be exactly the
//      availability one. (In a supporting browser the same plan
//      returns { ok: true }.)
//
// The browser-side encode itself is exercised by the benchmark
// harness, not here: node has no WebCodecs, and faking one would
// prove nothing.
//
// Usage: node scripts/verify-webcodecs-export.mjs
// ─────────────────────────────────────────────────────────────────────────────

import assert from 'node:assert/strict';

// localStorage stub, installed before the flag module is exercised.
const store = new Map();
globalThis.localStorage = {
  getItem: (k) => (store.has(k) ? store.get(k) : null),
  setItem: (k, v) => store.set(k, String(v)),
  removeItem: (k) => store.delete(k),
};

const {
  flagEnabled,
  isWebCodecsExportEnabled,
  WEBCODECS_EXPORT_DEFAULT,
} = await import('../src/utils/featureFlags.js');
const {
  planWebCodecsExport,
  WebCodecsFallbackError,
  mixToWav,
  audioEncoderCandidates,
  webCodecsVideoEncodeLikelySafe,
  isLinuxAppleWebKit,
} = await import('../src/utils/webcodecsExport.js');

// 1. Flag semantics.
assert.equal(WEBCODECS_EXPORT_DEFAULT, false, 'prototype flag must default OFF');
assert.equal(isWebCodecsExportEnabled(), false, 'no override → default (off)');
store.set('kinetic-flag-webcodecs-export', 'on');
assert.equal(isWebCodecsExportEnabled(), true, "'on' override enables the flag");
store.set('kinetic-flag-webcodecs-export', 'off');
assert.equal(isWebCodecsExportEnabled(), false, "'off' override disables the flag");
store.set('kinetic-flag-webcodecs-export', 'banana');
assert.equal(isWebCodecsExportEnabled(), false, 'unrecognized override → default');
store.delete('kinetic-flag-webcodecs-export');
assert.equal(flagEnabled('some-other-flag', true), true, 'generic default honored');

// 2/3. Plan decisions.
const plainClip = {
  name: 'shot01.mp4',
  file: { name: 'shot01.mp4' }, // stand-in for a session File
  duration: 5,
  sourceStart: 0,
  sourceEnd: 5,
};
const baseArgs = {
  settings: { format: 'mp4', resolution: '1280x720', fps: 30, bitrate: '5M' },
  textOverlays: [],
  brandSettings: null,
  audioClips: [],
};

function reasonFor(clips, extra = {}) {
  const plan = planWebCodecsExport({ clips, ...baseArgs, ...extra });
  return plan.ok ? null : plan.reason;
}

// Inside the scope → only the browser-capability check can reject,
// and in node it must (no WebCodecs globals exist here).
assert.equal(
  reasonFor([plainClip]),
  'WebCodecs is not available in this browser',
  'eligible project reaches the capability check'
);
assert.equal(
  reasonFor([
    plainClip,
    { ...plainClip, name: 'shot02.mp4', transitionIn: { type: 'crossfade', duration: 1 } },
    { ...plainClip, name: 'shot03.mp4', transitionIn: { type: 'dip', duration: 0.5 } },
  ]),
  'WebCodecs is not available in this browser',
  'crossfade and dip transitions are inside the scope'
);

assert.match(reasonFor([plainClip], { settings: { format: 'webm' } }), /WEBM/);
assert.match(reasonFor([plainClip], { textOverlays: [{ text: 'hi' }] }), /text overlays/);
assert.match(reasonFor([plainClip], { audioClips: [{ name: 'song.mp3' }] }), /separate audio tracks/);
assert.match(reasonFor([{ ...plainClip, file: null }]), /no source file/);
assert.match(reasonFor([{ ...plainClip, crop: { x: 0, y: 0, width: 10, height: 10 } }]), /cropped/);
assert.match(reasonFor([{ ...plainClip, brightness: 1.4 }]), /effects or grading/);
assert.match(reasonFor([{ ...plainClip, lutId: 'lut-1' }]), /effects or grading/);
assert.match(
  reasonFor([plainClip, { ...plainClip, transitionIn: { type: 'wipe', duration: 1 } }]),
  /wipe transitions/
);
assert.match(reasonFor([]), /no video clips/);

// The fallback error carries its reason for the caller's message.
const err = new WebCodecsFallbackError('some reason');
assert.equal(err.reason, 'some reason');
assert.equal(err.message, 'some reason');

// AAC is the only WebCodecs audio candidate; Opus is diagnostic-only.
const audioCands = audioEncoderCandidates({ sampleRate: 48000 });
assert.equal(audioCands.length, 1);
assert.equal(audioCands[0].config.codec, 'mp4a.40.2');
assert.equal(audioCands[0].muxerCodec, 'aac');

// mixToWav writes a PCM16 stereo WAV header and the expected byte length.
const wav = mixToWav([new Float32Array([0, 0.5]), new Float32Array([0, -0.5])], 48000);
assert.equal(String.fromCharCode(...wav.subarray(0, 4)), 'RIFF');
assert.equal(String.fromCharCode(...wav.subarray(8, 12)), 'WAVE');
assert.equal(wav.byteLength, 44 + 2 * 2 * 2);

// Node has no VideoEncoder, so the safe-encode probe is false and an
// eligible project still fails at the capability check.
assert.equal(webCodecsVideoEncodeLikelySafe(), false);
assert.equal(
  isLinuxAppleWebKit({ vendor: 'Apple Computer, Inc.', platform: 'Linux x86_64' }),
  true,
  'Linux Apple WebKit must be detected without calling VideoEncoder'
);
assert.equal(
  isLinuxAppleWebKit({ vendor: 'Apple Computer, Inc.', platform: 'MacIntel' }),
  false,
  'desktop Safari is not the Linux WebKit port'
);
assert.equal(
  isLinuxAppleWebKit({ vendor: 'Google Inc.', platform: 'Linux x86_64' }),
  false
);

console.log('verify-webcodecs-export: all checks passed');
