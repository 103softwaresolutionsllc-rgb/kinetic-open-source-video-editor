import { VIDEO_LAYER_ID, clipTrimmedDuration } from './clipTimeline.js';

/**
 * Parsing and commit resolution for the inspector's numeric timing
 * fields (Start / Duration). Pure and framework-free so the rules can
 * be verified headlessly (scripts/verify-clip-timing.mjs).
 *
 * Display format matches the inspector's own time badges: m:ss.s
 * (one decimal). Input accepts that format or plain seconds, because
 * both are what users actually type: "31.5" and "0:31.5" are the
 * same position.
 */

export function formatTimeInput(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return '';
  const clamped = Math.max(0, seconds);
  const mins = Math.floor(clamped / 60);
  const secs = (clamped % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

const PLAIN_SECONDS = /^(?:\d+(?:\.\d+)?|\.\d+)$/;
const COLON_TIME = /^(\d+):(\d{1,2}(?:\.\d+)?)$/;

/** Parse a typed time into seconds, or null when it isn't a valid,
 *  non-negative time. Colon form requires the seconds part < 60 —
 *  "1:75" is a typo, not 2:15, and silently converting it would move
 *  a clip somewhere the user never asked for. */
export function parseTimeInput(text) {
  if (typeof text !== 'string') return null;
  const trimmed = text.trim();
  if (!trimmed) return null;

  if (PLAIN_SECONDS.test(trimmed)) {
    const value = Number(trimmed);
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  const colon = COLON_TIME.exec(trimmed);
  if (colon) {
    const minutes = Number(colon[1]);
    const seconds = Number(colon[2]);
    if (seconds >= 60) return null;
    const value = minutes * 60 + seconds;
    return Number.isFinite(value) && value >= 0 ? value : null;
  }

  return null;
}

/**
 * Decide what state action a typed Start value commits, following the
 * same paths a timeline drag takes:
 *
 * - Free layers (audio tracks, added video tracks): clips are freely
 *   positioned and drags commit REPOSITION_CLIP, whose only rule is
 *   clamp-at-0 — overlaps are allowed there (overlapping audio mixes;
 *   the reducer has never pushed neighbours aside). A typed value is
 *   honoured exactly: no snap, no collision handling, because the
 *   point of typing is precision the drag can't reach.
 *
 * - The main video layer is a packed sequence: starts are derived
 *   from array order (packClipsForLayer) and drags there commit
 *   REORDER_CLIPS. A typed start therefore resolves to the insertion
 *   index whose resulting packed start is closest to the target —
 *   when the target is an achievable packed start, the clip lands on
 *   it exactly. Ties prefer the clip's current index (no move).
 */
export function resolveStartCommit({ layerId, clips, clipId, targetStart }) {
  if (!Number.isFinite(targetStart)) return null;
  const target = Math.max(0, targetStart);

  if (layerId !== VIDEO_LAYER_ID) {
    return { kind: 'reposition', timelineStart: target };
  }

  const sorted = [...clips].sort(
    (a, b) => (a.timelineStart ?? 0) - (b.timelineStart ?? 0)
  );
  const fromIndex = sorted.findIndex((c) => c.id === clipId);
  if (fromIndex === -1) return null;

  const others = sorted.filter((c) => c.id !== clipId);
  let bestIndex = fromIndex;
  let bestDistance = Infinity;
  let bestStart = sorted[fromIndex].timelineStart ?? 0;
  let prefix = 0;
  for (let k = 0; k <= others.length; k++) {
    const distance = Math.abs(prefix - target);
    if (distance < bestDistance) {
      bestDistance = distance;
      bestIndex = k;
      bestStart = prefix;
    }
    if (k < others.length) prefix += clipTrimmedDuration(others[k]);
  }

  return { kind: 'reorder', fromIndex, toIndex: bestIndex, resultingStart: bestStart };
}

/**
 * Decide the sourceEnd a typed Duration commits. Mirrors the right
 * resize handle in TimelineClip: the visible length is
 * sourceEnd - sourceStart, the end may not pass the source media's
 * own duration, and a clip keeps at least 0.1s on the timeline.
 * Returns null when the duration can't be honoured at all.
 */
export function resolveDurationCommit(clip, targetDuration) {
  if (!clip || !Number.isFinite(targetDuration) || targetDuration <= 0) {
    return null;
  }
  const sourceStart = clip.sourceStart ?? clip.start ?? 0;
  const currentEnd = clip.sourceEnd ?? clip.end ?? clip.duration ?? 0;
  const maxEnd = clip.duration ?? currentEnd;
  if (!(maxEnd > sourceStart)) return null;

  const minEnd = sourceStart + 0.1;
  if (maxEnd < minEnd) return null;

  const nextEnd = Math.min(Math.max(sourceStart + targetDuration, minEnd), maxEnd);
  return { sourceEnd: nextEnd, duration: nextEnd - sourceStart };
}
