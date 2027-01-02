// Audio-clip drag snap and placement rules.
// Usage: node scripts/verify-audio-drag.mjs

import assert from 'node:assert/strict';
import {
  snapClipStartTime,
  resolveCrossLayerMove,
  AUDIO_LAYER_ID,
  VIDEO_LAYER_ID,
} from '../src/utils/clipTimeline.js';

const audioA = {
  id: 'a1',
  type: 'audio',
  timelineStart: 0,
  sourceStart: 0,
  sourceEnd: 3,
  duration: 3,
};
const audioB = {
  id: 'a2',
  type: 'audio',
  timelineStart: 5,
  sourceStart: 0,
  sourceEnd: 2,
  duration: 2,
};
const video = {
  id: 'v1',
  type: 'video',
  timelineStart: 0,
  sourceStart: 0,
  sourceEnd: 4,
  duration: 4,
};
const layers = [
  { id: VIDEO_LAYER_ID, type: 'video', clips: [video] },
  { id: AUDIO_LAYER_ID, type: 'audio', clips: [audioA, audioB] },
];

function snap(rawStart, clip = audioA, currentTime = 0) {
  return snapClipStartTime({ rawStart, draggedClip: clip, layers, currentTime });
}

assert.equal(snap(1.4), 1.4, 'a drag outside the snap window stays put');
assert.equal(snap(4.9), 5, 'start snaps to the next clip start');
assert.equal(snap(2.1), 2, 'dragged clip end snaps so it meets the next clip start');
assert.equal(snap(0.1, audioA, 8), 0, 'near-zero snaps to the timeline origin');
assert.equal(
  snapClipStartTime({
    rawStart: 7.9,
    draggedClip: audioA,
    layers,
    currentTime: 8,
  }),
  8,
  'start snaps to the playhead'
);
assert.equal(
  snapClipStartTime({
    rawStart: 4.9,
    draggedClip: audioA,
    layers,
    currentTime: 8,
  }),
  5,
  'a closer clip-edge snap wins over the playhead'
);

assert.equal(
  resolveCrossLayerMove(layers, AUDIO_LAYER_ID, VIDEO_LAYER_ID),
  null,
  'an audio drag cannot land on the main video track'
);

console.log('verify-audio-drag: all checks passed');
