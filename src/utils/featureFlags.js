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

// WebCodecs export (src/utils/webcodecsExport.js): the default MP4
// export path, built on VideoEncoder/VideoDecoder. Eligible projects
// try this path first. Anything outside its scope, or a browser that
// cannot run it, falls back to FFmpeg.wasm. Set
// localStorage 'kinetic-flag-webcodecs-export' to 'off' to keep the
// old FFmpeg-only behavior.
export const WEBCODECS_EXPORT_DEFAULT = true;

export function isWebCodecsExportEnabled() {
  return flagEnabled('webcodecs-export', WEBCODECS_EXPORT_DEFAULT);
}
