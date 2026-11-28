// ─────────────────────────────────────────────────────────────────────────────
// .cube LUT support (LUT Phase 1).
//
// A .cube file is a 3D lookup table: every input color maps to an output
// color through a lattice of size³ RGB triplets. The file lists triplets
// with RED varying fastest, then green, then blue, so the lattice index of
// (r, g, b) is (b·size + g)·size + r. Lattice point i on an axis stands for
// the input value DOMAIN_MIN + (DOMAIN_MAX − DOMAIN_MIN) · i/(size−1) on
// that axis; inputs are normalized through the domain before lookup.
//
// One parsed LUT drives both render paths, like the rest of the grade
// model: the WebGL preview samples an 8-bit atlas packed from this data
// (src/render/lutAtlas.js) and the export hands the original file text to
// FFmpeg's lut3d filter. Both interpolate trilinearly — see sampleLut() —
// so the two agree by construction (verified in scripts/verify-lut.mjs).
//
// Intensity (lutMix) is handled WITHOUT a second render path: trilinear
// interpolation reproduces affine functions exactly, so blending every
// lattice value toward its own lattice coordinate by (1 − mix) and then
// sampling gives precisely mix(input, sample(input), mix). The preview
// blends after sampling (cheaper there); the export bakes the blend into
// a copy of the LUT (buildMixedCubeText) — same result, one filter.
// ─────────────────────────────────────────────────────────────────────────────

export const MIN_LUT_SIZE = 2;
export const MAX_LUT_SIZE = 64;

const DEFAULT_DOMAIN_MIN = [0, 0, 0];
const DEFAULT_DOMAIN_MAX = [1, 1, 1];

function parseDomain(values, fallback) {
  const out = [...fallback];
  for (let i = 0; i < 3; i++) {
    const v = Number(values[i]);
    if (Number.isFinite(v)) out[i] = v;
  }
  return out;
}

/**
 * Parse .cube file text into { size, data, title, domainMin, domainMax },
 * where data is a Float32Array of size³ RGB triplets in file order.
 * Throws an Error with a plain-language message for anything Kinetic
 * cannot honor exactly — unsupported shapes are rejected, never guessed.
 */
export function parseCube(text) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('That file is empty, so there is no LUT to import.');
  }

  let title = null;
  let size = null;
  let has1D = false;
  let domainMin = [...DEFAULT_DOMAIN_MIN];
  let domainMax = [...DEFAULT_DOMAIN_MAX];
  const values = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const keyword = line.split(/\s+/, 1)[0].toUpperCase();
    if (keyword === 'TITLE') {
      const rest = line.slice(line.indexOf(' ') + 1).trim();
      title = rest.replace(/^"|"$/g, '') || null;
      continue;
    }
    if (keyword === 'LUT_3D_SIZE') {
      size = Number(line.split(/\s+/)[1]);
      continue;
    }
    if (keyword === 'LUT_1D_SIZE') {
      has1D = true;
      continue;
    }
    if (keyword === 'DOMAIN_MIN') {
      domainMin = parseDomain(line.split(/\s+/).slice(1), domainMin);
      continue;
    }
    if (keyword === 'DOMAIN_MAX') {
      domainMax = parseDomain(line.split(/\s+/).slice(1), domainMax);
      continue;
    }
    if (
      keyword === 'LUT_3D_INPUT_RANGE' ||
      keyword === 'LUT_1D_INPUT_RANGE'
    ) {
      // Range keywords from other tools; the domain above is what this
      // parser honors, and these carry no data rows. Ignore them.
      continue;
    }

    // Anything else must be a data row of three numbers.
    const parts = line.split(/\s+/);
    if (parts.length !== 3 || parts.some((p) => !Number.isFinite(Number(p)))) {
      throw new Error(
        'This LUT file contains data that isn\'t numbers, so it can\'t be read.'
      );
    }
    values.push(Number(parts[0]), Number(parts[1]), Number(parts[2]));
  }

  if (has1D) {
    throw new Error(
      'This is a 1D LUT (or a combined 1D + 3D file). Kinetic supports ' +
        '3D LUTs for now — this kind isn\'t supported yet.'
    );
  }
  if (size == null || !Number.isFinite(size)) {
    throw new Error(
      'This doesn\'t look like a 3D LUT file — it has no LUT_3D_SIZE line.'
    );
  }
  if (size < MIN_LUT_SIZE || size > MAX_LUT_SIZE) {
    throw new Error(
      `This LUT is size ${size}. Kinetic supports LUT sizes from ` +
        `${MIN_LUT_SIZE} to ${MAX_LUT_SIZE}.`
    );
  }
  const expected = size * size * size * 3;
  if (values.length !== expected) {
    throw new Error(
      `This LUT file looks incomplete: a size-${size} LUT needs ` +
        `${size * size * size} color entries, but the file has ` +
        `${Math.floor(values.length / 3)}.`
    );
  }

  return {
    size,
    data: Float32Array.from(values),
    title,
    domainMin,
    domainMax,
  };
}

const clamp01 = (v) => Math.min(1, Math.max(0, v));

/** Normalize one input channel through the LUT domain, clamped to 0..1. */
function domainCoord(value, channel, lut) {
  const lo = lut.domainMin[channel];
  const hi = lut.domainMax[channel];
  const t = hi > lo ? (value - lo) / (hi - lo) : value;
  return clamp01(t);
}

/** The display-space color a lattice point stands for (domain un-mapping). */
export function latticeColor(lut, r, g, b) {
  const n = lut.size;
  const unmap = (i, ch) =>
    lut.domainMin[ch] + (lut.domainMax[ch] - lut.domainMin[ch]) * (i / (n - 1));
  return [unmap(r, 0), unmap(g, 1), unmap(b, 2)];
}

/**
 * JS trilinear reference sampler. Inputs are display-space 0..1 values;
 * they are mapped through the LUT domain, clamped, and trilinearly
 * interpolated over the lattice. This is the math the preview shader's
 * atlas sampling mirrors and FFmpeg's lut3d (interp=trilinear) runs.
 */
export function sampleLut(lut, r, g, b) {
  const n = lut.size;
  const data = lut.data;
  const sx = domainCoord(r, 0, lut) * (n - 1);
  const sy = domainCoord(g, 1, lut) * (n - 1);
  const sz = domainCoord(b, 2, lut) * (n - 1);

  const x0 = Math.floor(sx);
  const y0 = Math.floor(sy);
  const z0 = Math.floor(sz);
  const x1 = Math.min(x0 + 1, n - 1);
  const y1 = Math.min(y0 + 1, n - 1);
  const z1 = Math.min(z0 + 1, n - 1);
  const fx = sx - x0;
  const fy = sy - y0;
  const fz = sz - z0;

  const at = (x, y, z) => (z * n + y) * n + x;
  const out = [0, 0, 0];
  for (let ch = 0; ch < 3; ch++) {
    const c000 = data[at(x0, y0, z0) * 3 + ch];
    const c100 = data[at(x1, y0, z0) * 3 + ch];
    const c010 = data[at(x0, y1, z0) * 3 + ch];
    const c110 = data[at(x1, y1, z0) * 3 + ch];
    const c001 = data[at(x0, y0, z1) * 3 + ch];
    const c101 = data[at(x1, y0, z1) * 3 + ch];
    const c011 = data[at(x0, y1, z1) * 3 + ch];
    const c111 = data[at(x1, y1, z1) * 3 + ch];
    const x00 = c000 + (c100 - c000) * fx;
    const x10 = c010 + (c110 - c010) * fx;
    const x01 = c001 + (c101 - c001) * fx;
    const x11 = c011 + (c111 - c011) * fx;
    const yA = x00 + (x10 - x00) * fy;
    const yB = x01 + (x11 - x01) * fy;
    out[ch] = yA + (yB - yA) * fz;
  }
  return out;
}

function fmtCubeNum(v) {
  return String(Math.round(v * 1000000) / 1000000);
}

function cubeTextFromData(size, data, title, domainMin, domainMax) {
  const lines = [];
  if (title) lines.push(`TITLE "${String(title).replace(/"/g, '')}"`);
  lines.push(`LUT_3D_SIZE ${size}`);
  const isDefaultDomain =
    domainMin.every((v, i) => v === DEFAULT_DOMAIN_MIN[i]) &&
    domainMax.every((v, i) => v === DEFAULT_DOMAIN_MAX[i]);
  if (!isDefaultDomain) {
    lines.push(`DOMAIN_MIN ${domainMin.map(fmtCubeNum).join(' ')}`);
    lines.push(`DOMAIN_MAX ${domainMax.map(fmtCubeNum).join(' ')}`);
  }
  for (let i = 0; i < data.length; i += 3) {
    lines.push(
      `${fmtCubeNum(data[i])} ${fmtCubeNum(data[i + 1])} ${fmtCubeNum(data[i + 2])}`
    );
  }
  return lines.join('\n') + '\n';
}

/**
 * Generate .cube file text by evaluating fn(r, g, b) → [r, g, b] at every
 * lattice point (lattice coordinates are the normalized 0..1 inputs).
 * Used by the verification harness and the Phase 2 starter pack.
 */
export function bakeCube(fn, size = 32, title = '') {
  const n = size;
  const data = new Float32Array(n * n * n * 3);
  let o = 0;
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const [nr, ng, nb] = fn(r / (n - 1), g / (n - 1), b / (n - 1));
        data[o++] = nr;
        data[o++] = ng;
        data[o++] = nb;
      }
    }
  }
  return cubeTextFromData(
    n,
    data,
    title,
    [...DEFAULT_DOMAIN_MIN],
    [...DEFAULT_DOMAIN_MAX]
  );
}

/** Clamp an intensity value into the meaningful 0..1 range. */
export function clampLutMix(mix) {
  return typeof mix === 'number' && Number.isFinite(mix)
    ? Math.min(1, Math.max(0, mix))
    : 1;
}

/**
 * The FFmpeg-FS file name the export chain references for a clip's LUT.
 * Full intensity keeps the plain name (the registry's original file text
 * is written verbatim); a partial intensity gets its own name because its
 * contents are the mix-baked copy from buildMixedCubeText(). The export
 * filter builder and the export file writer both derive names here so
 * they can never disagree.
 */
export function lutExportFileName(lutId, mix) {
  const m = clampLutMix(mix);
  if (m >= 1) return `lut_${lutId}.cube`;
  return `lut_${lutId}_mix${Math.round(m * 1000)}.cube`;
}

/**
 * A copy of the LUT with every lattice value blended toward the color
 * that lattice point stands for, by (1 − mix). Sampling this LUT gives
 * exactly mix(input, sampleLut(input), mix) — see the header note — so
 * the export's plain lut3d pass renders the same intensity the preview
 * shows. mix ≥ 1 returns the LUT's values unchanged.
 */
export function buildMixedCubeText(parsed, mix) {
  const m = clampLutMix(mix);
  if (m >= 1) {
    return cubeTextFromData(
      parsed.size,
      parsed.data,
      parsed.title,
      parsed.domainMin,
      parsed.domainMax
    );
  }
  const n = parsed.size;
  const data = new Float32Array(parsed.data.length);
  let o = 0;
  for (let b = 0; b < n; b++) {
    for (let g = 0; g < n; g++) {
      for (let r = 0; r < n; r++) {
        const id = latticeColor(parsed, r, g, b);
        for (let ch = 0; ch < 3; ch++) {
          data[o] = id[ch] + (parsed.data[o] - id[ch]) * m;
          o++;
        }
      }
    }
  }
  return cubeTextFromData(n, data, parsed.title, parsed.domainMin, parsed.domainMax);
}
