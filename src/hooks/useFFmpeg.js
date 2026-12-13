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
          setProgress(Math.min(100, Math.max(0, Math.round(p * 100))));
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
    setProgress(0);
  }

  return { ffmpeg: ffmpegInstance, fetchFile, loaded, progress, load, terminate };
}
