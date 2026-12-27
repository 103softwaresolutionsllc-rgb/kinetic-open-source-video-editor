// Feature flags for in-progress work that must not change default
// behavior until it is deliberately switched on.
//
// A flag is a named exported constant (the default) plus an optional
// per-browser override in localStorage under `kinetic-flag-<name>`,
// so a developer or a curious user can try the flagged path on their
// own machine without any build or deploy change:
//
//   localStorage.setItem('kinetic-flag-webcodecs-export', 'on')
//   localStorage.setItem('kinetic-flag-webcodecs-export', 'off')
//   localStorage.removeItem('kinetic-flag-webcodecs-export')  // default
//
// Overrides are read fresh on every call — toggling one takes effect
// on the next export, no reload bookkeeping.

function readOverride(name) {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(`kinetic-flag-${name}`);
    if (raw === 'on' || raw === 'true' || raw === '1') return true;
    if (raw === 'off' || raw === 'false' || raw === '0') return false;
    return null;
  } catch {
    // localStorage can throw in locked-down browsing contexts; a flag
    // read must never break the feature it gates.
    return null;
  }
}

export function flagEnabled(name, defaultValue) {
  const override = readOverride(name);
  return override !== null ? override : defaultValue;
}

// WebCodecs export prototype (src/utils/webcodecsExport.js): an
// alternative MP4 export path built on VideoEncoder/VideoDecoder.
// OFF by default — with the flag off, export is exactly the existing
// FFmpeg.wasm pipeline. See the module header there for the fallback
// rules when the flag is on but the path cannot run.
export const WEBCODECS_EXPORT_DEFAULT = false;

export function isWebCodecsExportEnabled() {
  return flagEnabled('webcodecs-export', WEBCODECS_EXPORT_DEFAULT);
}
