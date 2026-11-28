// ─────────────────────────────────────────────────────────────────────────────
// Node-graph Grade math (Node Graph v1).
//
// This is a NEW, independent grade — the Natron-style levels/lift/gain/gamma
// grade used by the node graph. It is deliberately separate from the existing
// per-clip brightness/contrast/saturation system (videoEffects.js /
// gradeShader.js), which is untouched.
//
// ONE formula, three implementations that must agree:
//   1. applyGradeToChannel() below — the JS reference implementation.
//   2. The WebGL preview shader in nodeGraphPreview.js.
//   3. buildGradeFilter() below — the FFmpeg lutrgb filter used at export.
//
// For a channel value x in [0,1] with params
// {blackpoint, whitepoint, lift, gain, multiply, offset, gamma}:
//   x1  = clamp((x - blackpoint) / max(whitepoint - blackpoint, 1e-4), 0, 1)
//   x2  = x1 * (gain - lift) + lift
//   x3  = x2 * multiply + offset
//   out = gamma === 1 ? clamp(x3, 0, 1) : pow(clamp(x3, 0, 1), 1 / gamma)
//
// Step order matters and mirrors Natron's Grade node: input levels first,
// then lift/gain (lift moves the black point of the result, gain the white),
// then a plain multiply/offset, and gamma last.
// ─────────────────────────────────────────────────────────────────────────────

export const NEUTRAL_GRADE = Object.freeze({
  blackpoint: 0,
  whitepoint: 1,
  lift: 0,
  gain: 1,
  multiply: 1,
  offset: 0,
  gamma: 1,
});

const GRADE_KEYS = Object.keys(NEUTRAL_GRADE);

// Fill any missing params from the neutral defaults so callers can pass
// partial objects (e.g. a node saved before a param existed).
export function normalizeGradeParams(params) {
  const out = { ...NEUTRAL_GRADE };
  if (params) {
    for (const key of GRADE_KEYS) {
      const v = Number(params[key]);
      if (Number.isFinite(v)) out[key] = v;
    }
  }
  return out;
}

function clamp01(v) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** JS reference implementation of the grade formula for one channel. */
export function applyGradeToChannel(x, params) {
  const p = normalizeGradeParams(params);
  const range = Math.max(p.whitepoint - p.blackpoint, 1e-4);
  const x1 = clamp01((x - p.blackpoint) / range);
  const x2 = x1 * (p.gain - p.lift) + p.lift;
  const x3 = x2 * p.multiply + p.offset;
  const clamped = clamp01(x3);
  return p.gamma === 1 ? clamped : Math.pow(clamped, 1 / p.gamma);
}

export function isNeutralGrade(params) {
  const p = normalizeGradeParams(params);
  return GRADE_KEYS.every((key) => p[key] === NEUTRAL_GRADE[key]);
}

// Format a number for an FFmpeg expression: up to 6 significant decimals,
// always carrying a decimal point so FFmpeg never reads it as an integer
// expression with different semantics.
function fmtNum(n) {
  let s = Number(n.toPrecision(6)).toString();
  if (!/[.eE]/.test(s)) s += '.0';
  return s;
}

/**
 * Build the FFmpeg filter implementing the grade, or null when the grade is
 * neutral (repo convention: a neutral grade emits no filter, so untouched
 * footage passes through the export unchanged).
 *
 * One lutrgb filter whose r/g/b expressions run the same formula on
 * FFmpeg's 0–255 `val` scale: x = val/255 going in, result ×255 coming out.
 * lut expressions provide clip(x, min, max) and pow(x, y).
 */
export function buildGradeFilter(params) {
  if (isNeutralGrade(params)) return null;
  const p = normalizeGradeParams(params);

  const range = Math.max(p.whitepoint - p.blackpoint, 1e-4);
  const bp255 = p.blackpoint * 255;
  const range255 = range * 255;
  const slope = p.gain - p.lift;

  // x1 (levels) and x2 (lift/gain), still on the 0–255 scale. Every
  // interpolated number is parenthesised: params like lift/offset can be
  // negative, and a bare `+-`/`--` sequence is not safe in FFmpeg's
  // expression parser.
  let expr =
    `(clip((val-(${fmtNum(bp255)}))/(${fmtNum(range255)}),0,1)*255)` +
    `*(${fmtNum(slope)})+(${fmtNum(p.lift * 255)})`;
  // x3 (multiply/offset).
  expr = `(${expr})*(${fmtNum(p.multiply)})+(${fmtNum(p.offset * 255)})`;
  // Clamp to the 0–255 range, then gamma.
  expr = `clip(${expr},0,255)`;
  if (p.gamma !== 1) {
    expr = `pow(${expr}/255,${fmtNum(1 / p.gamma)})*255`;
  }

  return `lutrgb=r='${expr}':g='${expr}':b='${expr}'`;
}
