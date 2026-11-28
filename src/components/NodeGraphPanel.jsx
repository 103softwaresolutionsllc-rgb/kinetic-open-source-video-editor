import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ReactFlow,
  Background,
  Controls,
  Handle,
  Position,
  addEdge,
  useNodesState,
  useEdgesState,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';

import { useFFmpeg } from '../hooks/useFFmpeg.js';
import {
  NEUTRAL_GRADE,
  normalizeGradeParams,
  isNeutralGrade,
} from '../nodes/gradeMath.js';
import {
  createNode,
  validateGraph,
  compileGraphToFFmpeg,
} from '../nodes/nodeGraphModel.js';
import { NodeGraphPreviewRenderer } from '../nodes/nodeGraphPreview.js';
import {
  getLut,
  hasLut,
  listLuts,
  registerLut,
} from '../services/lutRegistry.js';
import {
  lutExportFileName,
  buildMixedCubeText,
  clampLutMix,
} from '../utils/lut.js';

// ─────────────────────────────────────────────────────────────────────────────
// Node Graph panel (Node Graph v1): a Natron-style compositing workspace —
// Read → Grade → LUT → Merge → Viewer — beside the timeline editor. The graph
// state lives in the parent (VideoEditor) so it saves with the project;
// this panel keeps React Flow's internal state and syncs it OUT on change
// (and back IN only when the parent replaces the graph, e.g. a project
// load — the lastSyncedRef comparison is what keeps that from looping).
//
// Export composite lives here (not in VideoEditor) so the wiring there
// stays thin: it compiles the graph with compileGraphToFFmpeg and renders
// through the shared useFFmpeg singleton, mirroring the main export's
// write-files → exec → readFile → download pattern.
// ─────────────────────────────────────────────────────────────────────────────

// mediaSources lookup for the node cards (thumbnails / clip names), kept
// out of node data so saved graphs stay exactly the model shape.
const MediaSourcesContext = React.createContext([]);

function fmt(s) {
  if (s == null || isNaN(s)) return '0:00.0';
  const m = Math.floor(s / 60);
  const sec = (s % 60).toFixed(1).padStart(4, '0');
  return `${m}:${sec}`;
}

const cardStyle = {
  background: 'var(--surface-2, #252B3B)',
  border: '1px solid var(--border, #2D3748)',
  borderRadius: 8,
  color: 'var(--text-primary, #E2E8F0)',
  padding: '8px 10px',
  width: 168,
  fontSize: '0.8rem',
  boxShadow: '0 2px 8px rgba(0,0,0,0.35)',
};

function selectedOutline(selected) {
  return selected
    ? { outline: '2px solid var(--accent-2, #00FFD1)', outlineOffset: 1 }
    : {};
}

function ReadNodeCard({ data, selected }) {
  const mediaSources = useContext(MediaSourcesContext);
  const clip = data.clipId
    ? mediaSources.find((s) => s.id === data.clipId)
    : null;
  return (
    <div style={{ ...cardStyle, ...selectedOutline(selected) }}>
      <div style={{ fontWeight: 600, marginBottom: 4 }}>{data.label}</div>
      {clip ? (
        <>
          {clip.thumbnail ? (
            <img
              src={clip.thumbnail}
              alt=""
              style={{ width: '100%', height: 56, objectFit: 'cover', borderRadius: 4 }}
            />
          ) : null}
          <div
            style={{
              marginTop: 4, whiteSpace: 'nowrap', overflow: 'hidden',
              textOverflow: 'ellipsis', color: 'var(--text-secondary, #94a3b8)',
            }}
            title={clip.name}
          >
            {clip.name}
          </div>
        </>
      ) : (
        <div style={{ color: 'var(--text-secondary, #94a3b8)' }}>
          {data.clipId ? 'That clip is no longer in the project' : 'No clip chosen'}
        </div>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function GradeNodeCard({ data, selected }) {
  const params = normalizeGradeParams(data.params);
  const summary = isNeutralGrade(params)
    ? 'No adjustments yet'
    : Object.keys(NEUTRAL_GRADE)
        .filter((key) => params[key] !== NEUTRAL_GRADE[key])
        .map((key) => `${key[0].toUpperCase() + key.slice(1)} ${params[key]}`)
        .join(' · ');
  return (
    <div style={{ ...cardStyle, ...selectedOutline(selected) }}>
      <Handle type="target" position={Position.Left} />
      <div style={{ fontWeight: 600, marginBottom: 4 }}>{data.label}</div>
      <div style={{ color: 'var(--text-secondary, #94a3b8)' }}>{summary}</div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function LutNodeCard({ data, selected }) {
  const lutId = data.lutId ?? null;
  const loaded = lutId ? hasLut(lutId) : false;
  const mix = clampLutMix(data.mix);
  return (
    <div style={{ ...cardStyle, ...selectedOutline(selected) }}>
      <Handle type="target" position={Position.Left} />
      <div style={{ fontWeight: 600, marginBottom: 4 }}>{data.label}</div>
      {lutId ? (
        <>
          <div
            style={{
              whiteSpace: 'nowrap', overflow: 'hidden',
              textOverflow: 'ellipsis', color: 'var(--text-secondary, #94a3b8)',
            }}
            title={data.lutName || ''}
          >
            {data.lutName || 'Untitled LUT'}
          </div>
          {mix < 1 && (
            <div style={{ color: 'var(--text-secondary, #94a3b8)' }}>
              Intensity {Math.round(mix * 100)}%
            </div>
          )}
          {!loaded && (
            <div style={{ color: '#fbbf24', fontSize: '0.72rem', marginTop: 2 }}>
              Isn't loaded in this session
            </div>
          )}
        </>
      ) : (
        <div style={{ color: 'var(--text-secondary, #94a3b8)' }}>
          No LUT chosen
        </div>
      )}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function MergeNodeCard({ data, selected }) {
  return (
    <div style={{ ...cardStyle, ...selectedOutline(selected) }}>
      <Handle type="target" position={Position.Left} id="a" style={{ top: '30%' }} />
      <Handle type="target" position={Position.Left} id="b" style={{ top: '72%' }} />
      <div style={{ fontWeight: 600, marginBottom: 4 }}>{data.label}</div>
      <div style={{ color: 'var(--text-secondary, #94a3b8)' }}>
        Merge · Over
        {Number(data.mix ?? 1) !== 1 ? ` · Mix ${Math.round((data.mix ?? 1) * 100)}%` : ''}
      </div>
      <div style={{ color: 'var(--text-secondary, #94a3b8)', fontSize: '0.7rem', marginTop: 2 }}>
        Top wire: background · Bottom wire: foreground
      </div>
      <Handle type="source" position={Position.Right} />
    </div>
  );
}

function ViewerNodeCard({ data, selected }) {
  return (
    <div style={{ ...cardStyle, ...selectedOutline(selected) }}>
      <Handle type="target" position={Position.Left} />
      <div style={{ fontWeight: 600 }}>{data.label}</div>
      <div style={{ color: 'var(--text-secondary, #94a3b8)' }}>Output</div>
    </div>
  );
}

const NODE_COMPONENTS = {
  read: ReadNodeCard,
  grade: GradeNodeCard,
  lut: LutNodeCard,
  merge: MergeNodeCard,
  viewer: ViewerNodeCard,
};

const GRADE_SLIDERS = [
  { key: 'blackpoint', label: 'Blackpoint', min: 0, max: 1, step: 0.01 },
  { key: 'whitepoint', label: 'Whitepoint', min: 0, max: 1, step: 0.01 },
  { key: 'lift', label: 'Lift', min: -1, max: 1, step: 0.01 },
  { key: 'gain', label: 'Gain', min: 0, max: 4, step: 0.05 },
  { key: 'multiply', label: 'Multiply', min: 0, max: 4, step: 0.05 },
  { key: 'offset', label: 'Offset', min: -1, max: 1, step: 0.01 },
  { key: 'gamma', label: 'Gamma', min: 0.1, max: 4, step: 0.05 },
];

// Strip React Flow's runtime fields back to the saved model shape.
function stripGraph(nodes, edges) {
  return {
    nodes: nodes.map((n) => ({
      id: n.id,
      type: n.type,
      position: { x: n.position.x, y: n.position.y },
      data: n.data,
    })),
    edges: edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.targetHandle ? { targetHandle: e.targetHandle } : {}),
    })),
  };
}

// The composite's length: the longest assigned video clip. Images ride
// along at that length; with no videos at all the composite is 10s.
// (Same rule the preview renderer uses.)
function compositeDuration(graph, mediaSources) {
  const byId = new Map(mediaSources.map((s) => [s.id, s]));
  let maxVideo = 0;
  let hasSource = false;
  for (const node of graph.nodes) {
    if (node.type !== 'read' || !node.data?.clipId) continue;
    const clip = byId.get(node.data.clipId);
    if (!clip) continue;
    hasSource = true;
    if (clip.type === 'video') {
      maxVideo = Math.max(maxVideo, Number(clip.duration) || 0);
    }
  }
  if (maxVideo > 0) return maxVideo;
  return hasSource ? 10 : 0;
}

export default function NodeGraphPanel({ graph, onGraphChange, mediaSources }) {
  const [nodes, setNodes, onNodesChange] = useNodesState(graph.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(graph.edges);
  const [selectedId, setSelectedId] = useState(null);
  const [status, setStatus] = useState('');
  const [exporting, setExporting] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [gradeFallback, setGradeFallback] = useState(false);
  const [lutFallback, setLutFallback] = useState(false);
  const [lutImportError, setLutImportError] = useState(null);

  const { ffmpeg, fetchFile, progress, load } = useFFmpeg();

  const lutFileRef = useRef(null);
  const canvasRef = useRef(null);
  const canvasWrapRef = useRef(null);
  const flowInstanceRef = useRef(null);
  const rendererRef = useRef(null);
  const lastSyncedRef = useRef(JSON.stringify(stripGraph(graph.nodes, graph.edges)));
  // The export reads the graph through a ref so it always compiles the
  // latest wiring, not the render-scope snapshot.
  const graphRef = useRef(graph);
  graphRef.current = graph;

  const clipsById = useMemo(
    () => new Map(mediaSources.map((s) => [s.id, s])),
    [mediaSources]
  );
  const duration = useMemo(
    () => compositeDuration(graph, mediaSources),
    [graph, mediaSources]
  );
  const validation = useMemo(() => validateGraph(graph), [graph]);
  const selectedNode = nodes.find((n) => n.id === selectedId) ?? null;

  // ── Graph sync ──────────────────────────────────────────────────────────
  useEffect(() => {
    const stripped = stripGraph(nodes, edges);
    const serialized = JSON.stringify(stripped);
    if (serialized !== lastSyncedRef.current) {
      lastSyncedRef.current = serialized;
      onGraphChange(stripped);
    }
  }, [nodes, edges, onGraphChange]);

  useEffect(() => {
    const serialized = JSON.stringify(stripGraph(graph.nodes, graph.edges));
    if (serialized !== lastSyncedRef.current) {
      lastSyncedRef.current = serialized;
      setNodes(graph.nodes);
      setEdges(graph.edges);
    }
  }, [graph, setNodes, setEdges]);

  // Refit when the canvas box changes size materially (phone rotation,
  // the editor re-stacking into its narrow layout). The mount-time fit
  // alone left the right-hand nodes off-screen on narrow screens:
  // fitView's default zoom floor (0.5) is too high to fit a four-node
  // chain into a phone-width canvas, so the fit options lower it.
  useEffect(() => {
    const wrap = canvasWrapRef.current;
    if (!wrap || typeof ResizeObserver === 'undefined') return undefined;
    let lastWidth = wrap.clientWidth;
    const observer = new ResizeObserver(() => {
      const width = wrap.clientWidth;
      if (Math.abs(width - lastWidth) > 40) {
        lastWidth = width;
        flowInstanceRef.current?.fitView({ padding: 0.12, minZoom: 0.15 });
      }
    });
    observer.observe(wrap);
    return () => observer.disconnect();
  }, []);

  // ── Preview renderer ────────────────────────────────────────────────────
  useEffect(() => {
    if (!canvasRef.current) return undefined;
    const renderer = new NodeGraphPreviewRenderer(canvasRef.current);
    rendererRef.current = renderer;
    renderer.onFallbackChange = (value) => setGradeFallback(value);
    renderer.onLutFallbackChange = (value) => setLutFallback(value);
    renderer.onTimeUpdate = (t) => {
      setTime(t);
      setPlaying(renderer.playing);
    };
    renderer.setGraph(graphRef.current, clipsById);
    return () => {
      renderer.dispose();
      rendererRef.current = null;
    };
    // Created once for the panel's lifetime; graph/clip updates flow
    // through the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    rendererRef.current?.setGraph(graph, clipsById);
  }, [graph, clipsById]);

  // ── Node editing ────────────────────────────────────────────────────────
  const updateNodeData = useCallback(
    (id, patch) => {
      setNodes((nds) =>
        nds.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n))
      );
    },
    [setNodes]
  );

  const addNodeOfType = useCallback(
    (type) => {
      const current = stripGraph(nodes, edges);
      const count = nodes.length;
      const node = createNode(current, type, {
        x: 60 + (count % 4) * 60,
        y: 60 + (count % 3) * 70,
      });
      setNodes((nds) => [...nds, node]);
      setSelectedId(node.id);
    },
    [nodes, edges, setNodes]
  );

  // A parse error belongs to the node it was imported for; switching
  // the selection clears it (the Properties inspector does the same
  // per clip).
  useEffect(() => {
    setLutImportError(null);
  }, [selectedId]);

  // Importing (or re-importing) a .cube file registers it for the
  // session and points the selected LUT node at the new registration —
  // LUT data is session-held, so a reopened project picks its LUT up
  // again by importing the file once more. Parse failures surface the
  // parser's plain-language message in the node's settings.
  const handleLutImportFile = useCallback(
    async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file || !selectedNode || selectedNode.type !== 'lut') return;
      try {
        const text = await file.text();
        const { id, name } = registerLut(file.name, text);
        updateNodeData(selectedNode.id, { lutId: id, lutName: name });
        setLutImportError(null);
      } catch (err) {
        setLutImportError(err.message);
      }
    },
    [selectedNode, updateNodeData]
  );

  const deleteSelected = useCallback(() => {
    if (!selectedNode) return;
    if (selectedNode.type === 'viewer') {
      setStatus('The Viewer is the output of the graph, so it can\'t be deleted.');
      return;
    }
    setNodes((nds) => nds.filter((n) => n.id !== selectedNode.id));
    setEdges((eds) =>
      eds.filter((e) => e.source !== selectedNode.id && e.target !== selectedNode.id)
    );
    setSelectedId(null);
  }, [selectedNode, setNodes, setEdges]);

  const handleBeforeDelete = useCallback(async ({ nodes: delNodes, edges: delEdges }) => {
    const kept = delNodes.filter((n) => n.type !== 'viewer');
    if (kept.length !== delNodes.length) {
      setStatus('The Viewer is the output of the graph, so it can\'t be deleted.');
    }
    return { nodes: kept, edges: delEdges };
  }, []);

  const handleConnect = useCallback(
    (connection) => {
      setEdges((eds) => {
        // One wire per input: a new connection replaces whatever was
        // plugged into that input before.
        const remaining = eds.filter(
          (e) =>
            !(
              e.target === connection.target &&
              (e.targetHandle ?? null) === (connection.targetHandle ?? null)
            )
        );
        return addEdge(
          {
            ...connection,
            id: `e-${connection.source}-${connection.target}-${connection.targetHandle ?? 'in'}-${Date.now()}`,
          },
          remaining
        );
      });
    },
    [setEdges]
  );

  // ── Transport ───────────────────────────────────────────────────────────
  const togglePlay = useCallback(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    if (renderer.playing) renderer.pause();
    else renderer.play();
    setPlaying(renderer.playing);
  }, []);

  const handleScrub = useCallback((value) => {
    const t = Number(value);
    setTime(t);
    rendererRef.current?.setTime(t);
  }, []);

  // ── Export composite ────────────────────────────────────────────────────
  const triggerDownload = useCallback((data, filename, mime) => {
    const blob = new Blob([data.buffer], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }, []);

  const handleExportComposite = useCallback(async () => {
    const current = graphRef.current;
    const problems = validateGraph(current);
    if (problems.errors.length > 0) {
      setStatus(problems.errors[0]);
      return;
    }

    // LUT preflight, mirroring the timeline export: a LUT node whose
    // LUT isn't loaded in this session (e.g. a reopened project — LUT
    // data is session-held) must stop the export here, never render
    // silently without its LUT.
    for (const node of current.nodes) {
      if (node.type !== 'lut' || !node.data?.lutId) continue;
      if (!hasLut(node.data.lutId)) {
        setStatus(
          `Export stopped: the LUT "${node.data.lutName || 'Untitled LUT'}" on ` +
            `${node.data.label ?? 'a LUT node'} isn't loaded in this ` +
            'session. Re-import it from the node\'s settings, then ' +
            'export again.'
        );
        return;
      }
    }

    // Assign an FFmpeg input index to every Read that has a clip, in
    // graph order. The compiler only references the ones in the Viewer's
    // chain; the rest are simply never mapped.
    const byId = new Map(mediaSources.map((s) => [s.id, s]));
    const inputIndexByNodeId = {};
    const assignedReads = [];
    for (const node of current.nodes) {
      if (node.type !== 'read' || !node.data?.clipId) continue;
      const clip = byId.get(node.data.clipId);
      if (!clip) continue;
      inputIndexByNodeId[node.id] = assignedReads.length;
      assignedReads.push({ node, clip });
    }

    const compiled = compileGraphToFFmpeg(current, inputIndexByNodeId);
    if (compiled.error) {
      setStatus(compiled.error);
      return;
    }

    setExporting(true);
    setStatus('Loading the export engine…');
    try {
      await load();

      // Write the LUT files the compiled chain references (the compiler
      // names them via lutExportFileName, so the two can't disagree). At
      // full intensity the registry's original file goes in verbatim; a
      // partial intensity writes the mix-baked copy — sampling that LUT
      // renders exactly the blend the preview shows. Same rule as the
      // timeline export (see lut.js).
      const lutFiles = new Map();
      for (const node of current.nodes) {
        if (node.type !== 'lut' || !node.data?.lutId) continue;
        const mix = clampLutMix(node.data.mix);
        const fileName = lutExportFileName(node.data.lutId, mix);
        if (lutFiles.has(fileName)) continue;
        const entry = getLut(node.data.lutId);
        lutFiles.set(
          fileName,
          mix >= 1 ? entry.cubeText : buildMixedCubeText(entry.parsed, mix)
        );
      }
      for (const [fileName, text] of lutFiles) {
        await ffmpeg.writeFile(fileName, text);
      }

      const args = [];
      const dur = compositeDuration(current, mediaSources);
      for (const { node, clip } of assignedReads) {
        const ext =
          clip.file?.name?.split('.').pop()?.toLowerCase() ||
          (clip.type === 'image' ? 'png' : 'mp4');
        const name = `node_in_${node.id}.${ext}`;
        await ffmpeg.writeFile(name, await fetchFile(clip.file));
        if (clip.type === 'image') {
          // A still image becomes a video track by looping it for the
          // composite's full length.
          args.push('-loop', '1', '-t', `${Math.max(dur, 1)}`);
        }
        args.push('-i', name);
      }

      setStatus('Rendering the composite…');
      await ffmpeg.exec([
        ...args,
        '-filter_complex', compiled.filterComplex,
        '-map', compiled.outputLabel,
        '-c:v', 'libx264',
        '-preset', 'veryfast',
        '-pix_fmt', 'yuv420p',
        '-shortest',
        '-an',
        'node-composite.mp4',
      ]);

      const data = await ffmpeg.readFile('node-composite.mp4');
      triggerDownload(data, 'node-composite.mp4', 'video/mp4');
      setStatus('Composite downloaded.');
    } catch (err) {
      console.error('Node graph composite export failed:', err);
      setStatus('The composite export didn\'t finish. Check the wiring and try again.');
    } finally {
      setExporting(false);
    }
  }, [ffmpeg, fetchFile, load, mediaSources, triggerDownload]);

  // ── Properties forms ────────────────────────────────────────────────────
  function renderProperties() {
    if (!selectedNode) {
      return (
        <p className="ng-muted">
          Click a node to see its settings here. Drag from a node's right
          edge to its neighbour's left edge to connect them.
        </p>
      );
    }
    const { type, data } = selectedNode;

    if (type === 'read') {
      return (
        <div>
          <h4>{data.label} — footage</h4>
          {mediaSources.length === 0 ? (
            <p className="ng-muted">
              Add a clip to the timeline first — it will show up here.
            </p>
          ) : (
            <select
              className="ng-select"
              value={data.clipId ?? ''}
              onChange={(e) =>
                updateNodeData(selectedNode.id, { clipId: e.target.value || null })
              }
            >
              <option value="">Choose a clip…</option>
              {mediaSources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          )}
        </div>
      );
    }

    if (type === 'grade') {
      const params = normalizeGradeParams(data.params);
      return (
        <div>
          <h4>{data.label} — color grade</h4>
          {GRADE_SLIDERS.map(({ key, label, min, max, step }) => (
            <div className="ng-slider-row" key={key}>
              <label>
                {label} <span className="ng-value">{params[key]}</span>
              </label>
              <input
                type="range"
                min={min}
                max={max}
                step={step}
                value={params[key]}
                onChange={(e) =>
                  updateNodeData(selectedNode.id, {
                    params: { ...params, [key]: Number(e.target.value) },
                  })
                }
              />
            </div>
          ))}
          <button
            type="button"
            className="ng-small-btn"
            onClick={() =>
              updateNodeData(selectedNode.id, { params: { ...NEUTRAL_GRADE } })
            }
          >
            Reset grade
          </button>
        </div>
      );
    }

    if (type === 'lut') {
      const lutId = data.lutId ?? null;
      const loaded = lutId ? hasLut(lutId) : false;
      const mix = clampLutMix(data.mix);
      const registry = listLuts();
      return (
        <div>
          <h4>{data.label} — color look</h4>
          {lutId && !loaded && (
            <p className="node-graph-note" style={{ margin: '0 0 8px' }}>
              “{data.lutName || 'Untitled LUT'}” isn't loaded in this
              session. Import it again to use it — and to export the
              composite.
            </p>
          )}
          {registry.length === 0 && !lutId && (
            <p className="ng-muted" style={{ marginBottom: 8 }}>
              No LUTs loaded yet — import one below, or open the Resources
              shelf.
            </p>
          )}
          <select
            className="ng-select"
            value={lutId ?? ''}
            onChange={(e) => {
              const nextId = e.target.value || null;
              const entry = nextId ? getLut(nextId) : null;
              updateNodeData(selectedNode.id, {
                lutId: nextId,
                lutName: entry ? entry.name : null,
              });
            }}
          >
            <option value="">Choose a LUT…</option>
            {registry.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
          {lutId && (
            <div className="ng-slider-row" style={{ marginTop: 8 }}>
              <label>
                Intensity <span className="ng-value">{mix.toFixed(2)}</span>
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={mix}
                onChange={(e) =>
                  updateNodeData(selectedNode.id, {
                    mix: Number(e.target.value),
                  })
                }
              />
            </div>
          )}
          <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
            <button
              type="button"
              className="ng-small-btn"
              onClick={() => lutFileRef.current?.click()}
            >
              Import LUT (.cube)
            </button>
            {lutId && (
              <button
                type="button"
                className="ng-small-btn"
                onClick={() =>
                  updateNodeData(selectedNode.id, { lutId: null, lutName: null })
                }
              >
                Clear
              </button>
            )}
          </div>
          {lutImportError && (
            <p className="node-graph-problem">{lutImportError}</p>
          )}
          <input
            ref={lutFileRef}
            type="file"
            accept=".cube"
            style={{ display: 'none' }}
            onChange={handleLutImportFile}
          />
        </div>
      );
    }

    if (type === 'merge') {
      const mix = Number(data.mix ?? 1);
      return (
        <div>
          <h4>{data.label} — combine two pictures</h4>
          <p className="ng-muted">
            Operation: Over — the foreground picture is laid over the
            background.
          </p>
          <div className="ng-slider-row">
            <label>
              Foreground strength <span className="ng-value">{mix.toFixed(2)}</span>
            </label>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={mix}
              onChange={(e) =>
                updateNodeData(selectedNode.id, { mix: Number(e.target.value) })
              }
            />
          </div>
        </div>
      );
    }

    return (
      <div>
        <h4>{data.label} — output</h4>
        <p className="ng-muted">
          This is what Export composite renders. Whatever is wired into the
          Viewer is what you get.
        </p>
      </div>
    );
  }

  return (
    <section className="node-graph-panel" aria-label="Node graph">
      <div className="node-graph-header">
        <h3>Node Graph</h3>
        <div className="node-graph-actions">
          <button type="button" onClick={() => addNodeOfType('read')}>
            Add Read
          </button>
          <button type="button" onClick={() => addNodeOfType('grade')}>
            Add Grade
          </button>
          <button type="button" onClick={() => addNodeOfType('lut')}>
            Add LUT
          </button>
          <button type="button" onClick={() => addNodeOfType('merge')}>
            Add Merge
          </button>
          <button type="button" onClick={deleteSelected} disabled={!selectedNode}>
            Delete selected
          </button>
        </div>
        <div className="node-graph-export">
          <button
            type="button"
            className="node-graph-export-btn"
            onClick={handleExportComposite}
            disabled={exporting}
          >
            {exporting ? 'Exporting…' : 'Export composite'}
          </button>
          <span className="ng-muted">Composite export is video-only for now — no sound.</span>
        </div>
      </div>

      {(status || exporting) && (
        <p className="node-graph-status" role="status">
          {exporting && progress > 0 && progress < 100
            ? `Rendering the composite… ${progress}%`
            : status}
        </p>
      )}
      {validation.errors.length > 0 && (
        <p className="node-graph-problem">{validation.errors[0]}</p>
      )}
      {validation.errors.length === 0 && validation.warnings.length > 0 && (
        <p className="node-graph-note">{validation.warnings[0]}</p>
      )}

      <div className="node-graph-body">
        <div className="node-graph-canvas" ref={canvasWrapRef}>
          <MediaSourcesContext.Provider value={mediaSources}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={handleConnect}
              onBeforeDelete={handleBeforeDelete}
              onSelectionChange={({ nodes: sel }) =>
                setSelectedId(sel[0]?.id ?? null)
              }
              onPaneClick={() => setSelectedId(null)}
              nodeTypes={NODE_COMPONENTS}
              deleteKeyCode={['Backspace', 'Delete']}
              colorMode="dark"
              fitView
              fitViewOptions={{ padding: 0.12, minZoom: 0.15 }}
              minZoom={0.15}
              onInit={(instance) => {
                flowInstanceRef.current = instance;
              }}
              proOptions={{ hideAttribution: false }}
            >
              <Background color="#2D3748" gap={20} />
              <Controls showInteractive={false} />
            </ReactFlow>
          </MediaSourcesContext.Provider>
        </div>

        <div className="node-graph-side">
          <div className="node-graph-viewer">
            <canvas ref={canvasRef} width={640} height={360} />
          </div>
          {gradeFallback && (
            <p className="node-graph-note">
              Preview note: this browser can't show the color grade in the
              preview, so you're seeing the footage ungraded. The exported
              composite still applies the grade.
            </p>
          )}
          {lutFallback && (
            <p className="node-graph-note">
              Preview note: this browser can't show the LUT in the
              preview, so you're seeing the picture without it. The
              exported composite still applies the LUT.
            </p>
          )}
          <div className="node-graph-transport">
            <button type="button" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'}>
              {playing ? '⏸' : '▶'}
            </button>
            <span className="ng-time">
              {fmt(time)} / {fmt(duration)}
            </span>
            <input
              type="range"
              min={0}
              max={Math.max(duration, 0)}
              step={0.05}
              value={Math.min(time, duration)}
              onChange={(e) => handleScrub(e.target.value)}
              aria-label="Scrub the composite preview"
            />
          </div>
          <div className="node-graph-properties">{renderProperties()}</div>
        </div>
      </div>
    </section>
  );
}
