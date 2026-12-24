/**
 * Duration probe for an imported media file.
 *
 * Resolves with the media's duration in seconds, or NULL when the
 * probe could not read the file at all — the metadata error event,
 * the timeout, or a non-finite duration (some browsers report
 * Infinity for files whose headers carry no duration).
 *
 * Null is deliberately distinct from 0. The probe used to resolve 0
 * on every failure, and the importer took that at face value: a file
 * whose metadata merely failed to load in the middle of a batch —
 * when the browser's media stack is busiest — was added as a
 * zero-length clip, indistinguishable from a real empty file, and
 * only re-uploading it on its own (a quiet media stack) read it
 * correctly. Callers must treat null as a failed read.
 */
export function isUsableDuration(duration) {
  return Number.isFinite(duration) && duration > 0;
}

export function probeMediaDuration(url, isVideo, timeoutMs = 10000) {
  return new Promise((resolve) => {
    const probe = document.createElement(isVideo ? 'video' : 'audio');
    probe.preload = 'metadata';
    probe.src = url;

    // The timeout matters as much as the events: if neither event
    // ever fires, an un-timed probe never settles and a sequential
    // import loop stalls on this file, silently eating the rest of
    // the batch (the PR #28 failure). A timed-out probe is a failed
    // read — null, not 0.
    const timeout = setTimeout(() => finish(null), timeoutMs);
    const finish = (value) => {
      clearTimeout(timeout);
      resolve(value);
      probe.remove();
    };

    probe.onloadedmetadata = () =>
      finish(isUsableDuration(probe.duration) ? probe.duration : null);
    probe.onerror = () => finish(null);
  });
}
