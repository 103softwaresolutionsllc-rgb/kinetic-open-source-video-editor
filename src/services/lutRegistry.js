// Session registry for imported LUTs (LUT Phase 1).
//
// LUT data is session-held, exactly like clip media: the project file
// stores only the clip's lutId, lutName, and lutMix (see resolveClipGrade
// in src/utils/videoEffects.js), never the LUT's contents. Reopening a
// project in a new session therefore leaves its clips pointing at ids
// this registry doesn't have — the UI says so by name and export stops,
// rather than silently rendering without the LUT.

import { parseCube } from '../utils/lut.js';

const luts = new Map();
let counter = 0;

function displayName(name, parsed) {
  const fromFile = String(name ?? '').replace(/\.cube$/i, '').trim();
  return fromFile || parsed.title || 'Untitled LUT';
}

/**
 * Parse and store a LUT for this session. Returns { id, name, parsed }.
 * Throws the parser's plain-language Error for files Kinetic can't read.
 */
export function registerLut(name, cubeText) {
  const parsed = parseCube(cubeText);
  counter += 1;
  const id = `lut-${counter}-${Date.now()}`;
  const entry = { id, name: displayName(name, parsed), parsed, cubeText };
  luts.set(id, entry);
  return { id, name: entry.name, parsed };
}

/** The registry entry { id, name, parsed, cubeText }, or null. */
export function getLut(id) {
  return id ? (luts.get(id) ?? null) : null;
}

export function hasLut(id) {
  return Boolean(id && luts.has(id));
}

export function listLuts() {
  return [...luts.values()].map(({ id, name, parsed }) => ({ id, name, parsed }));
}

export function removeLut(id) {
  luts.delete(id);
}

/** The original .cube file text for a registered LUT, or null. */
export function getCubeText(id) {
  return luts.get(id)?.cubeText ?? null;
}
