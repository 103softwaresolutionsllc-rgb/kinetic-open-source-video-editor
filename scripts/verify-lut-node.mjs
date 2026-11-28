// ─────────────────────────────────────────────────────────────────────────────
// LUT node verification harness (LUT Phase 3a).
//
// Proves the Node Graph's LUT node honors the same contracts as the
// timeline LUT path before any browser is involved:
//   1. Model: lut nodes are created with the documented defaults, their
//      params survive the save/load round-trip, legacy graphs validate
//      exactly as before, and an unchosen LUT is a warning, not an error.
//   2. Compiler: a chosen LUT emits the same lut3d string the timeline
//      path emits (same file naming via lutExportFileName, trilinear),
//      at the node's position in the chain; an unchosen LUT emits
//      nothing and is not an error.
//   3. Mix agreement: sampling the mix-baked LUT copy (what the export
//      writes for a partial intensity) equals blending sampleLut's
//      output toward the input — the Phase 1 identity, re-proven at
//      the node seam.
//   4. Preview math: the preview's sampling seam — sampleLutAtlas, the
//      JS mirror of the atlas addressing — blended by the intensity
//      agrees with the float reference (sampleLut) within 2/255, and
//      the node preview's LUT shader carries the same atlas addressing
//      as the main grade shader, verbatim.
//
// Usage: node scripts/verify-lut-node.mjs
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const { parseCube, sampleLut, bakeCube, lutExportFileName, buildMixedCubeText } =
  await import(join(root, 'src', 'utils', 'lut.js'));
const { buildLutAtlas, sampleLutAtlas } = await import(
  join(root, 'src', 'render', 'lutAtlas.js')
);
const {
  createNode,
  createDefaultNodeGraph,
  validateGraph,
  compileGraphToFFmpeg,
} = await import(join(root, 'src', 'nodes', 'nodeGraphModel.js'));
const { LUT_FRAGMENT_SHADER } = await import(
  join(root, 'src', 'nodes', 'nodeGraphPreview.js')
);
const { FRAGMENT_SHADER } = await import(
  join(root, 'src', 'render', 'gradeShader.js')
);

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

const close = (a, b, tol) => Math.abs(a - b) <= tol;
const vecClose = (a, b, tol) =>
  a.length === b.length && a.every((v, i) => close(v, b[i], tol));

// Deterministic PRNG so the random-point checks are reproducible.
function mulberry32(seed) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Read → LUT → Viewer, the smallest graph that exercises the node.
function chainGraph(lutData) {
  const read = {
    id: 'read-read1',
    type: 'read',
    position: { x: 0, y: 0 },
    data: { label: 'Read1', clipId: 'clip-1' },
  };
  const lut = {
    id: 'lut-lut1',
    type: 'lut',
    position: { x: 220, y: 0 },
    data: { label: 'LUT1', ...lutData },
  };
  const viewer = {
    id: 'viewer-viewer1',
    type: 'viewer',
    position: { x: 440, y: 0 },
    data: { label: 'Viewer1' },
  };
  return {
    nodes: [read, lut, viewer],
    edges: [
      { id: 'e-read-lut', source: read.id, target: lut.id },
      { id: 'e-lut-viewer', source: lut.id, target: viewer.id },
    ],
  };
}
const INPUTS = { 'read-read1': 0 };

// ── 1. model ─────────────────────────────────────────────────────────────────

{
  const node = createNode({ nodes: [], edges: [] }, 'lut');
  check(
    'createNode makes a lut node with empty-LUT defaults',
    node.type === 'lut' &&
      node.data.lutId === null &&
      node.data.lutName === null &&
      node.data.mix === 1 &&
      node.data.label === 'LUT1',
    JSON.stringify(node.data)
  );
}

{
  // The project payload stores the graph as-is (and stripGraph in the
  // panel preserves node data verbatim), so a JSON round-trip is the
  // save/load seam.
  const graph = chainGraph({ lutId: 'lut-test-1', lutName: 'Test Look', mix: 0.5 });
  const roundTripped = JSON.parse(JSON.stringify(graph));
  const lutNode = roundTripped.nodes.find((n) => n.type === 'lut');
  check(
    'lut params survive the save/load round-trip',
    lutNode.data.lutId === 'lut-test-1' &&
      lutNode.data.lutName === 'Test Look' &&
      lutNode.data.mix === 0.5,
    JSON.stringify(lutNode.data)
  );
  const compiled = compileGraphToFFmpeg(roundTripped, INPUTS);
  check(
    'the round-tripped graph still compiles its LUT',
    !compiled.error &&
      typeof compiled.filterComplex === 'string' &&
      compiled.filterComplex.includes('lut3d'),
    compiled.error ?? compiled.filterComplex ?? ''
  );
}

{
  const legacy = validateGraph(createDefaultNodeGraph());
  check(
    'a legacy graph without lut nodes validates as before (no errors)',
    legacy.errors.length === 0,
    legacy.errors.join(' | ')
  );
}

{
  const { errors, warnings } = validateGraph(
    chainGraph({ lutId: null, lutName: null, mix: 1 })
  );
  check(
    'a lut node with no LUT chosen is a warning, not an error',
    errors.length === 0 &&
      warnings.some((w) => /no LUT chosen/i.test(w)),
    `errors: ${errors.join(' | ')}; warnings: ${warnings.join(' | ')}`
  );
}

{
  const graph = chainGraph({ lutId: 'lut-test-1', lutName: 'Test Look', mix: 1 });
  graph.edges = graph.edges.filter((e) => e.target !== 'lut-lut1');
  const { warnings } = validateGraph(graph);
  check(
    'an unconnected lut node warns that it is not connected',
    warnings.some((w) => /not connected/i.test(w)),
    warnings.join(' | ')
  );
}

// ── 2. compiler ──────────────────────────────────────────────────────────────

{
  const compiled = compileGraphToFFmpeg(
    chainGraph({ lutId: 'lut-test-1', lutName: 'Test Look', mix: 0.5 }),
    INPUTS
  );
  const expected = `lut3d=file='${lutExportFileName('lut-test-1', 0.5)}':interp=trilinear`;
  check(
    'a chosen LUT compiles to the timeline lut3d string (mix-baked name)',
    !compiled.error &&
      typeof compiled.filterComplex === 'string' &&
      compiled.filterComplex.includes(expected),
    compiled.error ?? compiled.filterComplex ?? ''
  );
  const fc = compiled.filterComplex ?? '';
  check(
    'the lut3d filter sits between the read input and the output label',
    fc.indexOf('[0:v]') >= 0 &&
      fc.indexOf('lut3d') > fc.indexOf('[0:v]') &&
      fc.endsWith('[out]'),
    fc
  );
}

{
  const compiled = compileGraphToFFmpeg(
    chainGraph({ lutId: 'lut-test-1', lutName: 'Test Look', mix: 1 }),
    INPUTS
  );
  check(
    'a full-intensity LUT references the plain file name',
    !compiled.error &&
      typeof compiled.filterComplex === 'string' &&
      compiled.filterComplex.includes(
        `lut3d=file='lut_lut-test-1.cube':interp=trilinear`
      ),
    compiled.error ?? compiled.filterComplex ?? ''
  );
}

{
  const compiled = compileGraphToFFmpeg(
    chainGraph({ lutId: null, lutName: null, mix: 1 }),
    INPUTS
  );
  check(
    'an unchosen LUT compiles to a pass-through (no lut3d, no error)',
    !compiled.error &&
      typeof compiled.filterComplex === 'string' &&
      !compiled.filterComplex.includes('lut3d') &&
      compiled.filterComplex.endsWith('[out]'),
    compiled.error ?? compiled.filterComplex ?? ''
  );
}

// ── 3 + 4. mix agreement and preview math ────────────────────────────────────

const bakeFn = (r, g, b) => [
  Math.pow(r, 1.4) * 0.9 + g * 0.1,
  Math.pow(g, 0.8) * 0.85 + b * 0.15,
  Math.pow(b, 1.2) * 0.95 + r * 0.05,
];
const parsed = parseCube(bakeCube(bakeFn, 8));
const MIX = 0.5;
const blend = (input, sampled, m) =>
  input.map((v, i) => v + (sampled[i] - v) * m);

{
  const mixed = parseCube(buildMixedCubeText(parsed, MIX));
  const rand = mulberry32(20261129);
  let maxErr = 0;
  for (let i = 0; i < 25; i++) {
    const p = [rand(), rand(), rand()];
    const expected = blend(p, sampleLut(parsed, p[0], p[1], p[2]), MIX);
    const got = sampleLut(mixed, p[0], p[1], p[2]);
    for (let ch = 0; ch < 3; ch++) {
      maxErr = Math.max(maxErr, Math.abs(expected[ch] - got[ch]));
    }
  }
  check(
    'sampling the mix-baked copy equals blending sampleLut (within 2/255)',
    maxErr <= 2 / 255,
    `max err ${(maxErr * 255).toFixed(3)}/255`
  );
}

{
  const atlas = buildLutAtlas(parsed);
  const rand = mulberry32(20261129);
  let maxErr = 0;
  for (let i = 0; i < 25; i++) {
    const p = [rand(), rand(), rand()];
    const ref = blend(p, sampleLut(parsed, p[0], p[1], p[2]), MIX);
    const got = blend(p, sampleLutAtlas(atlas, parsed.size, p[0], p[1], p[2]), MIX);
    for (let ch = 0; ch < 3; ch++) {
      maxErr = Math.max(maxErr, Math.abs(ref[ch] - got[ch]));
    }
  }
  check(
    'the preview atlas path agrees with sampleLut within 2/255 at 25 points',
    maxErr <= 2 / 255,
    `max err ${(maxErr * 255).toFixed(2)}/255`
  );
}

{
  // The node preview's LUT shader must address the atlas exactly like
  // the main grade shader — the same texel-center UV expressions.
  const snippets = [
    '(b0 * n + scaled.r + 0.5) / (n * n)',
    '(scaled.g + 0.5) / n',
    '(b1 * n + scaled.r + 0.5) / (n * n)',
  ];
  check(
    'the node LUT shader and the grade shader share the atlas addressing',
    snippets.every(
      (s) => LUT_FRAGMENT_SHADER.includes(s) && FRAGMENT_SHADER.includes(s)
    )
  );
}

console.log(
  failures === 0 ? '\nAll LUT node checks passed.' : `\n${failures} check(s) FAILED.`
);
process.exit(failures === 0 ? 0 : 1);
