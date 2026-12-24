import { clipTrimmedDuration } from './clipTimeline.js';
import {
  filterExportAudioClips,
  clipAudioFadeOutFilter,
} from './audioExportFilters.js';

/**
 * Mix audio-track clips into an exported video file.
 * Returns the output filename (may differ from videoPath).
 *
 * reportSubstep, when provided, is called with the index of each
 * internal encode step before it runs: 0..n-1 for the per-clip
 * segment encodes and n for the final mixdown, where n is the number
 * of active clips. It exists purely for overall-progress reporting —
 * each exec restarts the core's progress ratio, so the caller maps
 * these substeps into slices of the mix stage's own window.
 */
export async function mixAudioTrackIntoVideo(
  ffmpeg,
  fetchFile,
  videoPath,
  audioClips,
  layers,
  reportSubstep = null
) {
  const activeClips = filterExportAudioClips(audioClips, layers);

  if (!activeClips.length) {
    return videoPath;
  }

  const sorted = [...activeClips].sort(
    (a, b) => (a.timelineStart ?? 0) - (b.timelineStart ?? 0)
  );

  for (let i = 0; i < sorted.length; i++) {
    const clip = sorted[i];
    const inName = `mixaud_in${i}`;
    const outName = `mixaud_seg${i}.aac`;

    reportSubstep?.(i);
    await ffmpeg.writeFile(inName, await fetchFile(clip.file));

    const ss = clip.sourceStart ?? 0;
    const dur = clipTrimmedDuration(clip);

    // The clip's fade-out is baked into its segment here: the mixdown
    // below only delays and gains each segment, so a fade applied
    // there would need segment-local timing the mix graph doesn't
    // track. Volume stays in the mixdown, where it already lives.
    const fadeOutFilter = clipAudioFadeOutFilter(clip, dur);

    const segExit = await ffmpeg.exec([
      '-ss',
      String(ss),
      '-i',
      inName,
      '-t',
      String(dur),
      ...(fadeOutFilter ? ['-af', fadeOutFilter] : []),
      '-ar',
      '44100',
      '-ac',
      '2',
      '-c:a',
      'aac',
      outName,
    ]);
    if (segExit !== 0) {
      throw new Error(
        `Mixing audio track failed while preparing clip ${i + 1} (FFmpeg exit code ${segExit}).`
      );
    }
  }

  const delayFilters = sorted
    .map((clip, i) => {
      const ms = Math.round((clip.timelineStart ?? 0) * 1000);
      const vol = clip.volume ?? 1;
      return `[${i + 1}:a]adelay=${ms}|${ms},volume=${vol}[ad${i}]`;
    })
    .join(';');

  const delayedInputs = sorted.map((_, i) => `[ad${i}]`).join('');
  const audioOnlyMix = `${delayFilters};${delayedInputs}amix=inputs=${sorted.length}:duration=longest:normalize=0[outa]`;

  const inputArgs = ['-i', videoPath];
  for (let i = 0; i < sorted.length; i++) {
    inputArgs.push('-i', `mixaud_seg${i}.aac`);
  }

  const withVideoAudio = `${delayFilters};[0:a]${delayedInputs}amix=inputs=${sorted.length + 1}:duration=longest:normalize=0[outa]`;

  // ffmpeg.exec resolves with a non-zero exit code on failure rather
  // than rejecting, so the fallback must be keyed on the exit code —
  // and if the fallback fails too, say so instead of returning the
  // name of a file that was never written.
  const mixArgs = (filter) => [
    ...inputArgs,
    '-filter_complex',
    filter,
    '-map',
    '0:v:0',
    '-map',
    '[outa]',
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    'final_mux.mp4',
  ];

  reportSubstep?.(sorted.length);
  let mixExit = await ffmpeg.exec(mixArgs(withVideoAudio)).catch(() => -1);
  if (mixExit !== 0) {
    mixExit = await ffmpeg.exec(mixArgs(audioOnlyMix)).catch(() => -1);
  }
  if (mixExit !== 0) {
    throw new Error(
      `Mixing audio track failed (FFmpeg exit code ${mixExit}).`
    );
  }

  return 'final_mux.mp4';
}
