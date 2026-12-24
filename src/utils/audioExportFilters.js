import { isClipAudibleInProject } from './layerAudio.js';

/** Determine which clips contribute audio during export (respects layer + clip mute/solo). */
export function filterExportAudioClips(clips, layers) {
  if (!clips?.length || !layers) return [];
  return clips.filter((clip) => isClipAudibleInProject(clip, layers));
}

export function clipAudioVolumeArgs(clip) {
  const vol = clip.volume ?? 1;
  if (vol === 1) return [];
  return ['-af', `volume=${vol}`];
}

/**
 * The afade filter for an audio-track clip's fade-out, or null when
 * the clip has none. Mirrors buildFadeFilters' fade-out semantics for
 * main-track clips exactly: the fade runs only when the segment is
 * longer than the fade, and it ends at the segment's end. The segment
 * here is the clip's trimmed span, so start times are segment-local,
 * same as in buildFadeFilters.
 */
export function clipAudioFadeOutFilter(clip, segmentDuration) {
  const fadeOut = clip.fadeOut || 0;
  const dur = segmentDuration;
  if (!(fadeOut > 0) || !(dur > fadeOut)) return null;
  const fadeStart = Math.max(0, dur - fadeOut);
  return `afade=t=out:st=${fadeStart}:d=${fadeOut}`;
}

export function shouldEncodeClipAudio(clip, layers) {
  return isClipAudibleInProject(clip, layers);
}
