// ─────────────────────────────────────────────────────────────────────────────
// Node graph model (Node Graph v1): graph shape, validation, and the
// compiler that turns a graph into an FFmpeg filter_complex.
//
// The graph JSON is React Flow compatible — {nodes, edges} where each node
// is {id, type, position:{x,y}, data:{...}} and each edge is
// {id, source, target, targetHandle} — so the panel (NodeGraphPanel.jsx)
// can hand it straight to React Flow, and project files store it as-is.
//
// Node types and their data:
//   read   {clipId: string|null, label}  — a timeline clip used as footage
//   grade  {params, label}               — the gradeMath.js grade
//   lut    {lutId, lutName, mix, label}  — a .cube LUT from the session
//                                          registry (lutRegistry.js);
//                                          no LUT chosen = pass-through
//   merge  {operation: 'over', mix, label} — composite B over A
//   viewer {label}                       — the graph's output
//
// Merge inputs are told apart by the edge's targetHandle: 'a' is the
// background, 'b' the foreground drawn over it. A merge with only A
// connected is NOT an error: it passes A through (decided for v1 — a
// half-wired merge is the normal state while building a graph, and the
// preview/compiler both treat it as a pass-through). validateGraph still
// surfaces it as a warning so the state is visible, never silent.
// ─────────────────────────────────────────────────────────────────────────────

import { NEUTRAL_GRADE, buildGradeFilter } from './gradeMath.js';
import { lutExportFileName, clampLutMix } from '../utils/lut.js';

export const NODE_TYPES = ['read', 'grade', 'lut', 'merge', 'viewer'];

const TYPE_TITLES = { read: 'Read', grade: 'Grade', lut: 'LUT', merge: 'Merge', viewer: 'Viewer' };

export function nodeTypeTitle(type) {
  return TYPE_TITLES[type] ?? type;
}

// Next free "Grade2"-style label for a type, counting existing nodes.
export function nextNodeLabel(graph, type) {
  const base = TYPE_TITLES[type] ?? type;
  let n = 1;
  const used = new Set((graph?.nodes ?? []).map((node) => node.data?.label));
  while (used.has(`${base}${n}`)) n += 1;
  return `${base}${n}`;
}

function makeNode(type, label, position, data) {
  return {
    id: `${type}-${label.toLowerCase()}`,
    type,
    position,
    data: { label, ...data },
  };
}

export function createNode(graph, type, position) {
  const label = nextNodeLabel(graph, type);
  const dataByType = {
    read: { clipId: null },
    grade: { params: { ...NEUTRAL_GRADE } },
    lut: { lutId: null, lutName: null, mix: 1 },
    merge: { operation: 'over', mix: 1 },
    viewer: {},
  };
  return makeNode(type, label, position ?? { x: 40, y: 40 }, dataByType[type] ?? {});
}

function makeEdge(source, target, targetHandle) {
  return {
    id: `e-${source}-${target}${targetHandle ? `-${targetHandle}` : ''}`,
    source,
    target,
    ...(targetHandle ? { targetHandle } : {}),
  };
}

// The starter graph, laid out like the approved mock: Read1 → Grade1 →
// Merge1 (input A), Read2 → Merge1 (input B) from below, Merge1 → Viewer1.
export function createDefaultNodeGraph() {
  const read1 = makeNode('read', 'Read1', { x: 40, y: 90 }, { clipId: null });
  const grade1 = makeNode(
    'grade',
    'Grade1',
    { x: 300, y: 90 },
    { params: { ...NEUTRAL_GRADE } }
  );
  const read2 = makeNode('read', 'Read2', { x: 300, y: 300 }, { clipId: null });
  const merge1 = makeNode(
    'merge',
    'Merge1',
    { x: 560, y: 90 },
    { operation: 'over', mix: 1 }
  );
  const viewer1 = makeNode('viewer', 'Viewer1', { x: 820, y: 90 }, {});

  return {
    nodes: [read1, grade1, read2, merge1, viewer1],
    edges: [
      makeEdge(read1.id, grade1.id),
      makeEdge(grade1.id, merge1.id, 'a'),
      makeEdge(read2.id, merge1.id, 'b'),
      makeEdge(merge1.id, viewer1.id),
    ],
  };
}

export function findViewer(graph) {
  return (graph?.nodes ?? []).find((node) => node.type === 'viewer') ?? null;
}

function nodeById(graph, id) {
  return (graph?.nodes ?? []).find((node) => node.id === id) ?? null;
}

// Incoming edges of a node, keyed by input slot: 'in' for the single input
// of grade/viewer, 'a'/'b' for merge.
export function incomingEdges(graph, node) {
  const edges = (graph?.edges ?? []).filter((e) => e.target === node.id);
  if (node.type === 'merge') {
    return {
      a: edges.find((e) => (e.targetHandle ?? 'a') === 'a') ?? null,
      b: edges.find((e) => e.targetHandle === 'b') ?? null,
    };
  }
  return { in: edges[0] ?? null };
}

// True when following inputs backwards from `startId` revisits a node —
// i.e. the graph has a cycle reachable from the viewer. (The graph is
// evaluated backwards from the viewer everywhere, so that is the only
// cycle that matters.)
function chainHasCycle(graph, startId) {
  const visiting = new Set();
  const done = new Set();
  const visit = (id) => {
    if (done.has(id)) return false;
    if (visiting.has(id)) return true;
    const node = nodeById(graph, id);
    if (!node) return false;
    visiting.add(id);
    const inc = incomingEdges(graph, node);
    const sources = [inc.in, inc.a, inc.b].filter(Boolean).map((e) => e.source);
    for (const src of sources) {
      if (visit(src)) return true;
    }
    visiting.delete(id);
    done.add(id);
    return false;
  };
  return visit(startId);
}

/**
 * Validate a graph. Returns {errors, warnings} — arrays of plain-language
 * strings. Errors block export; warnings describe states that still render
 * (the half-wired merge pass-through, a LUT node with no LUT chosen).
 * The registry is session state, so a LUT node pointing at a LUT this
 * session hasn't loaded is NOT judged here — the panel labels it and the
 * export preflight stops on it; this module stays pure.
 */
export function validateGraph(graph) {
  const errors = [];
  const warnings = [];
  const nodes = graph?.nodes ?? [];

  const viewer = findViewer(graph);
  if (!viewer) {
    errors.push('The graph has no Viewer node — add one so there is an output to render.');
    return { errors, warnings };
  }
  if (!incomingEdges(graph, viewer).in) {
    errors.push('The Viewer is not connected to anything. Connect a node to the Viewer.');
  }
  if (chainHasCycle(graph, viewer.id)) {
    errors.push('The nodes are connected in a loop. Break the loop so the graph flows into the Viewer.');
  }

  for (const node of nodes) {
    if (node.type === 'merge') {
      const inc = incomingEdges(graph, node);
      if (inc.a && !inc.b) {
        warnings.push(
          `${node.data?.label ?? 'A Merge node'} has only its background input connected, so it passes the background through unchanged.`
        );
      } else if (!inc.a && inc.b) {
        errors.push(
          `${node.data?.label ?? 'A Merge node'} has a foreground connected but no background. Connect its background (left) input.`
        );
      } else if (!inc.a && !inc.b) {
        warnings.push(
          `${node.data?.label ?? 'A Merge node'} is not connected to anything yet.`
        );
      }
    }
    if (node.type === 'grade' && !incomingEdges(graph, node).in) {
      warnings.push(
        `${node.data?.label ?? 'A Grade node'} is not connected to anything yet.`
      );
    }
    if (node.type === 'lut') {
      if (!incomingEdges(graph, node).in) {
        warnings.push(
          `${node.data?.label ?? 'A LUT node'} is not connected to anything yet.`
        );
      }
      if (!node.data?.lutId) {
        warnings.push(
          `${node.data?.label ?? 'A LUT node'} has no LUT chosen, so it passes the picture through unchanged.`
        );
      }
    }
  }

  return { errors, warnings };
}

/**
 * Compile the graph to an FFmpeg filter_complex string.
 *
 * `inputIndexByNodeId` maps read node ids → FFmpeg input indexes (the
 * caller decides the -i order). Walks backwards from the viewer:
 *   read  → the input's own `[i:v]` label
 *   grade → appends the grade filter chain to its input's label (nothing
 *           when the grade is neutral)
 *   lut   → appends a lut3d filter reading the file lutExportFileName
 *           names (nothing when no LUT is chosen — pass-through)
 *   merge → scale2ref the foreground to the background's size, give it an
 *           alpha of `mix` via colorchannelmixer, then overlay at 0:0.
 *           Only-A merges pass A through untouched.
 *   viewer → whatever reaches it is renamed to [out].
 *
 * Returns {filterComplex, outputLabel: '[out]', inputsUsed: [readNodeIds]}
 * or {error} with a plain-language message for structural problems:
 * unassigned read in the viewer's chain, cycle, or no path to the viewer.
 * Reads that are NOT in the viewer's chain are ignored entirely — they
 * need neither a clip nor an input index.
 */
export function compileGraphToFFmpeg(graph, inputIndexByNodeId = {}) {
  const viewer = findViewer(graph);
  if (!viewer) {
    return { error: 'The graph has no Viewer node — add one so there is an output to render.' };
  }
  if (chainHasCycle(graph, viewer.id)) {
    return { error: 'The nodes are connected in a loop. Break the loop so the graph flows into the Viewer.' };
  }

  const filters = [];
  const inputsUsed = [];
  const labelByNodeId = new Map();
  let labelCounter = 0;
  const nextLabel = (node) => `ng${labelCounter++}_${node.type}`;

  // Recursive evaluation; returns the FFmpeg label carrying node's output,
  // or {error}.
  const evaluate = (node) => {
    if (!node) {
      // A wire pointing at a node that no longer exists (possible in a
      // hand-edited or older project file).
      return { error: 'One of the wires points to a node that no longer exists. Remove that wire and connect the nodes again.' };
    }
    if (labelByNodeId.has(node.id)) return labelByNodeId.get(node.id);
    let label;

    if (node.type === 'read') {
      if (!node.data?.clipId) {
        return {
          error: `${node.data?.label ?? 'A Read node'} has no clip chosen yet. Choose a clip for it, then export again.`,
        };
      }
      const index = inputIndexByNodeId[node.id];
      if (index == null) {
        return {
          error: `${node.data?.label ?? 'A Read node'} is missing from the export inputs. Try exporting again.`,
        };
      }
      inputsUsed.push(node.id);
      label = `[${index}:v]`;
    } else if (node.type === 'grade') {
      const inc = incomingEdges(graph, node).in;
      if (!inc) return { error: `${node.data?.label ?? 'A Grade node'} has nothing connected to its input.` };
      const inputLabel = evaluate(nodeById(graph, inc.source));
      if (typeof inputLabel !== 'string') return inputLabel;
      const filter = buildGradeFilter(node.data?.params);
      if (!filter) {
        label = inputLabel; // Neutral grade: no filter, label passes through.
      } else {
        label = `[${nextLabel(node)}]`;
        filters.push(`${inputLabel}${filter}${label}`);
      }
    } else if (node.type === 'lut') {
      const inc = incomingEdges(graph, node).in;
      if (!inc) return { error: `${node.data?.label ?? 'A LUT node'} has nothing connected to its input.` };
      const inputLabel = evaluate(nodeById(graph, inc.source));
      if (typeof inputLabel !== 'string') return inputLabel;
      if (!node.data?.lutId) {
        label = inputLabel; // No LUT chosen: pass-through, like the preview.
      } else {
        // The same filter string the timeline path emits
        // (buildEffectFilters in videoEffects.js): lut3d reading the
        // file lutExportFileName names, so the panel's export — which
        // writes that file (the registry's original at full intensity,
        // the mix-baked copy below it) — can't disagree with the chain.
        // Whether the LUT is loaded in this session is the export
        // caller's preflight, not the compiler's (see validateGraph).
        const fileName = lutExportFileName(
          node.data.lutId,
          clampLutMix(node.data?.mix)
        );
        label = `[${nextLabel(node)}]`;
        filters.push(`${inputLabel}lut3d=file='${fileName}':interp=trilinear${label}`);
      }
    } else if (node.type === 'merge') {
      const inc = incomingEdges(graph, node);
      if (!inc.a && !inc.b) {
        return { error: `${node.data?.label ?? 'A Merge node'} has nothing connected to it.` };
      }
      if (!inc.a) {
        return { error: `${node.data?.label ?? 'A Merge node'} has a foreground connected but no background. Connect its background (left) input.` };
      }
      const aLabel = evaluate(nodeById(graph, inc.a.source));
      if (typeof aLabel !== 'string') return aLabel;
      if (!inc.b) {
        label = aLabel; // Background only: pass-through (see header note).
      } else {
        const bLabel = evaluate(nodeById(graph, inc.b.source));
        if (typeof bLabel !== 'string') return bLabel;
        const mix = Math.min(1, Math.max(0, Number(node.data?.mix ?? 1) || 0));
        const fgLabel = `[${nextLabel(node)}fg]`;
        const fgMixLabel = `[${nextLabel(node)}fgm]`;
        const bgLabel = `[${nextLabel(node)}bg]`;
        const outLabel = `[${nextLabel(node)}]`;
        // scale2ref sizes the foreground to the background (in its
        // expressions iw/ih are the reference's dimensions). It emits two
        // streams — the scaled foreground and the background passed
        // through — and a filter_complex must consume both, so both are
        // labeled and the overlay uses the passed-through background.
        // format=rgba guarantees an alpha channel for colorchannelmixer
        // to scale by the mix.
        filters.push(`${bLabel}${aLabel}scale2ref=iw:ih${fgLabel}${bgLabel}`);
        filters.push(`${fgLabel}format=rgba,colorchannelmixer=aa=${mix.toFixed(4)}${fgMixLabel}`);
        filters.push(`${bgLabel}${fgMixLabel}overlay=0:0${outLabel}`);
        label = outLabel;
      }
    } else if (node.type === 'viewer') {
      const inc = incomingEdges(graph, node).in;
      if (!inc) return { error: 'The Viewer is not connected to anything. Connect a node to the Viewer.' };
      const inputLabel = evaluate(nodeById(graph, inc.source));
      if (typeof inputLabel !== 'string') return inputLabel;
      label = '[out]';
      // A bare rename needs a real filter — `null` just relabels.
      filters.push(`${inputLabel}null${label}`);
    } else {
      return { error: `Unknown node type: ${node.type}` };
    }

    labelByNodeId.set(node.id, label);
    return label;
  };

  const result = evaluate(viewer);
  if (typeof result !== 'string') return result;
  return { filterComplex: filters.join(';'), outputLabel: '[out]', inputsUsed };
}
