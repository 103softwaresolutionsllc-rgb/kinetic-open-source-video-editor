// ─────────────────────────────────────────────────────────────────────────────
// Node Graph v1 verification harness.
//
// Checks that the three grade implementations' shared formula behaves as
// documented (via the JS reference implementation) and that the graph
// compiler produces a valid FFmpeg filter_complex for the default graph —
// and the right plain-language error for a graph whose Viewer chain
// contains an unassigned Read.
//
// Usage: node scripts/verify-node-graph.mjs
// ─────────────────────────────────────────────────────────────────────────────

import {
  NEUTRAL_GRADE,
  applyGradeToChannel,
  buildGradeFilter,
} from '../src/nodes/gradeMath.js';
import {
  createDefaultNodeGraph,
  compileGraphToFFmpeg,
} from '../src/nodes/nodeGraphModel.js';

let failures = 0;

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`PASS ${name}`);
  } else {
    failures += 1;
    console.log(`FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function approx(a, b, eps = 1e-9) {
  return Math.abs(a - b) <= eps;
}

const grade = (patch) => ({ ...NEUTRAL_GRADE, ...patch });

// ── Grade formula ──────────────────────────────────────────────────────────
check(
  'identity params emit no FFmpeg filter',
  buildGradeFilter(NEUTRAL_GRADE) === null
);
check(
  'identity params leave a channel unchanged',
  applyGradeToChannel(0.5, NEUTRAL_GRADE) === 0.5
);
check(
  'gamma 2 maps 0.25 to 0.5',
  approx(applyGradeToChannel(0.25, grade({ gamma: 2 })), 0.5),
  `got ${applyGradeToChannel(0.25, grade({ gamma: 2 }))}`
);
check(
  'blackpoint .2 / whitepoint .8 maps 0.5 to 0.5',
  approx(
    applyGradeToChannel(0.5, grade({ blackpoint: 0.2, whitepoint: 0.8 })),
    0.5
  ),
  `got ${applyGradeToChannel(0.5, grade({ blackpoint: 0.2, whitepoint: 0.8 }))}`
);
check(
  'gain 2 maps 0.25 to 0.5 (lift 0)',
  approx(applyGradeToChannel(0.25, grade({ gain: 2 })), 0.5),
  `got ${applyGradeToChannel(0.25, grade({ gain: 2 }))}`
);
check(
  'lift .1 maps 0 to .1',
  approx(applyGradeToChannel(0, grade({ lift: 0.1 })), 0.1),
  `got ${applyGradeToChannel(0, grade({ lift: 0.1 }))}`
);

const nonNeutralFilter = buildGradeFilter(grade({ gain: 1.2, gamma: 0.9 }));
check(
  'non-neutral grade emits one lutrgb filter',
  typeof nonNeutralFilter === 'string' &&
    nonNeutralFilter.startsWith('lutrgb=') &&
    nonNeutralFilter.includes("r='") &&
    nonNeutralFilter.includes("g='") &&
    nonNeutralFilter.includes("b='"),
  `got ${nonNeutralFilter}`
);

// ── Graph compiler ─────────────────────────────────────────────────────────
const defaultGraph = createDefaultNodeGraph();
const readIds = defaultGraph.nodes
  .filter((n) => n.type === 'read')
  .map((n) => n.id);

// Assign both reads (fake input indexes, as the panel would after the
// user picks clips) and give Grade1 a non-neutral grade so the chain
// includes the lutrgb filter as well as the merge.
const assignedGraph = {
  nodes: defaultGraph.nodes.map((n) => {
    if (n.type === 'read') return { ...n, data: { ...n.data, clipId: `clip-${n.id}` } };
    if (n.type === 'grade') return { ...n, data: { ...n.data, params: grade({ gain: 1.2 }) } };
    return n;
  }),
  edges: defaultGraph.edges,
};
const inputIndexByNodeId = Object.fromEntries(readIds.map((id, i) => [id, i]));

const compiled = compileGraphToFFmpeg(assignedGraph, inputIndexByNodeId);
check(
  'default graph compiles without error',
  !compiled.error,
  compiled.error ?? ''
);
check(
  'compiled filter_complex contains overlay (the merge)',
  typeof compiled.filterComplex === 'string' &&
    compiled.filterComplex.includes('overlay'),
  compiled.filterComplex ?? ''
);
check(
  'compiled filter_complex contains the grade filter',
  typeof compiled.filterComplex === 'string' &&
    compiled.filterComplex.includes('lutrgb'),
  compiled.filterComplex ?? ''
);
check(
  'compiled output label is [out] and the chain ends by mapping to it',
  compiled.outputLabel === '[out]' &&
    typeof compiled.filterComplex === 'string' &&
    compiled.filterComplex.endsWith('[out]'),
  compiled.filterComplex ?? ''
);
check(
  'both reads are reported as used inputs',
  Array.isArray(compiled.inputsUsed) &&
    readIds.every((id) => compiled.inputsUsed.includes(id)),
  JSON.stringify(compiled.inputsUsed ?? null)
);

// The untouched default graph has unassigned reads in the Viewer's chain.
const unassigned = compileGraphToFFmpeg(defaultGraph, inputIndexByNodeId);
check(
  'unassigned read in the viewer chain is an error',
  typeof unassigned.error === 'string',
  JSON.stringify(unassigned)
);
check(
  'the unassigned-read error tells the user to choose a clip',
  typeof unassigned.error === 'string' &&
    /choose a clip/i.test(unassigned.error),
  unassigned.error ?? ''
);

console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
