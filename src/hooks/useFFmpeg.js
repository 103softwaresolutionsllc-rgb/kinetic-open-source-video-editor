import { useState, useRef } from 'react';
import { FFmpeg } from '@ffmpeg/ffmpeg';
import { fetchFile, toBlobURL } from '@ffmpeg/util';

const CORE_VERSION = '0.12.10';
// Single-threaded core on purpose. The multi-threaded core (@ffmpeg/core-mt)
// was observed deadlocking before the first frame in some browsers — the
// export sat at 0% forever with no error — and it also requires
// SharedArrayBuffer / cross-origin isolation. The single-threaded core is
// slower, but it runs everywhere, including Safari and embedded webviews.
const CORE_BASE = `https://unpkg.com/@ffmpeg/core@${CORE_VERSION}/dist/esm`;

const ffmpegInstance = new FFmpeg();
let listenersAttached = false;
// Whether the core is actually loaded, tracked OUTSIDE React state:
// an in-flight export holds the load/terminate closures from the
// render that started it, and the `loaded` state variable in that
// closure stays true after terminate() — so a reload guarded on the
// state variable silently no-ops and the next exec dies with
// 'ffmpeg is not loaded'. This flag is set only by load() and
// terminate() themselves, so it is true in every closure.
let coreLoaded = false;

// Ring buffer of the most recent FFmpeg log lines. ffmpeg.exec reports
// failure only as a non-zero exit code, so when an export step fails the
// log tail is the only evidence of what actually went wrong — keep it
// available for error messages instead of losing it to the console.
const recentLogs = [];
const MAX_RECENT_LOGS = 40;

export function getRecentFFmpegLogs() {
  return recentLogs.join('\n');
}

// Overall-progress model for export runs. The core's 'progress' event
// reports a 0..1 ratio for the CURRENT exec only, so passing it
// straight through makes the displayed percentage restart at 0 for
// every stage of an export — a 28-clip export's bar filled to 100%
// once per clip encode and again for the join, the overlay pass, each
// audio-mix substep and the final conversion. While a run is active,
// the export code declares a window (base + span, in overall percent)
// for the stage about to execute, and the listener below maps the
// stage-local ratio into that slice. The mapped value is monotonic
// across the run and capped at 99: 100 is set only by
// completeProgress(), once the export file has actually been
// produced. Like coreLoaded, this state lives OUTSIDE React state —
// the progress listener is attached once and must read the current
// window from any closure.
let progressWindow = { base: 0, span: 100 };
let progressPeak = 0;
let progressRunActive = false;

// Turn a list of stage weights into the windows those stages own in
// one overall 0..100, in order. Weights are relative — only their
// ratios matter. Returns one { base, span } per weight plus a
// beginNext() that walks them in order (null once exhausted).
export function createProgressStages(weights) {
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  const windows = weights.map((weight) => {
    const win = { base: (acc / total) * 100, span: (weight / total) * 100 };
    acc += weight;
    return win;
  });
  let cursor = 0;
  return {
    windows,
    beginNext() {
      return cursor < windows.length ? windows[cursor++] : null;
    },
  };
}

export function useFFmpeg() {
  const [loaded, setLoaded] = useState(false);
  const [progress, setProgress] = useState(0);
  const loadPromiseRef = useRef(null);

  async function load() {
    if (coreLoaded) return;
    // Concurrent callers (e.g. Preload clicked, then Export a moment
    // later) must await the SAME in-flight load — returning early here
    // would let an export start against an FFmpeg that isn't loaded yet.
    if (loadPromiseRef.current) return loadPromiseRef.current;

    loadPromiseRef.current = (async () => {
      if (!listenersAttached) {
        listenersAttached = true;
        ffmpegInstance.on('progress', ({ progress: p }) => {
          // The core's ratio is normally 0..1, but steps whose input
          // duration it can't parse (e.g. stream-copy joins) can emit
          // absurd ratios — one live export briefly displayed
          // 152755416310944%. Clamp to a displayable range and drop
          // non-finite values.
          if (!Number.isFinite(p)) return;
          const ratio = Math.min(1, Math.max(0, p));
          if (!progressRunActive) {
            setProgress(Math.round(ratio * 100));
            return;
          }
          // Inside an export run, map the stage-local ratio into the
          // current stage's slice of the overall 0..100 and never let
          // the displayed value move backwards within the run.
          const mapped = Math.min(
            99,
            progressWindow.base + progressWindow.span * ratio
          );
          if (mapped > progressPeak) {
            progressPeak = mapped;
            setProgress(Math.round(mapped));
          }
        });
        ffmpegInstance.on('log', ({ message }) => {
          console.debug('[ffmpeg]', message);
          recentLogs.push(message);
          if (recentLogs.length > MAX_RECENT_LOGS) recentLogs.shift();
        });
      }

      try {
        await ffmpegInstance.load({
          coreURL: await toBlobURL(
            `${CORE_BASE}/ffmpeg-core.js`,
            'text/javascript'
          ),
          wasmURL: await toBlobURL(
            `${CORE_BASE}/ffmpeg-core.wasm`,
            'application/wasm'
          ),
        });
        coreLoaded = true;
        setLoaded(true);
      } catch (err) {
        console.error('FFmpeg failed to load:', err);
        throw err;
      }
    })();

    try {
      await loadPromiseRef.current;
    } finally {
      loadPromiseRef.current = null;
    }
  }

  // Start an export run's overall progress: reset the stage window
  // and the run's high-water mark. Call once per export, before its
  // first stage.
  function beginProgressRun() {
    progressRunActive = true;
    progressWindow = { base: 0, span: 100 };
    progressPeak = 0;
    setProgress(0);
  }

  // Declare the slice of the overall 0..100 that the stage about to
  // execute owns (a window from createProgressStages). The bar
  // advances to the slice's base immediately: the previous stage is
  // done by definition once the next begins, and some stages
  // (stream-copy joins) emit no usable progress events of their own,
  // so without this their slice would never register as complete.
  function setProgressStage(base, span) {
    if (!progressRunActive) return;
    progressWindow = { base, span };
    if (base > progressPeak) {
      progressPeak = base;
      setProgress(Math.round(base));
    }
  }

  // Mark the run finished: the export file exists and the download
  // has started, so the bar may finally show 100.
  function completeProgress() {
    progressRunActive = false;
    progressWindow = { base: 0, span: 100 };
    progressPeak = 100;
    setProgress(100);
  }

  // End a run WITHOUT completing it (the export failed): stop
  // windowing so other FFmpeg consumers see raw per-exec progress
  // again, but leave the displayed value where it stopped.
  function endProgressRun() {
    progressRunActive = false;
    progressWindow = { base: 0, span: 100 };
  }

  // Kill the worker after a stalled encode so the failure can surface and
  // FFmpeg can be loaded fresh for the next attempt.
  function terminate() {
    try {
      ffmpegInstance.terminate();
    } catch {
      // Already terminated — nothing to do.
    }
    coreLoaded = false;
    setLoaded(false);
    // Mid-export, terminate() is part of the normal flow (fresh cores
    // between transition stages); zeroing the bar there would break
    // the run's monotonic overall progress. Only reset the display
    // when no run is active.
    if (!progressRunActive) setProgress(0);
  }

  return {
    ffmpeg: ffmpegInstance,
    fetchFile,
    loaded,
    progress,
    load,
    terminate,
    beginProgressRun,
    setProgressStage,
    completeProgress,
    endProgressRun,
  };
}
