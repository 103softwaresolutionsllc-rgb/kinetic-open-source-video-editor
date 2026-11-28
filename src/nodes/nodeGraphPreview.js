// ─────────────────────────────────────────────────────────────────────────────
// Node graph preview evaluator (Node Graph v1).
//
// Renders the graph's Viewer output into a canvas, evaluating backwards
// from the viewer exactly like the FFmpeg compiler in nodeGraphModel.js:
//   read  → the current frame of a hidden <video> (or an <img> for images)
//   grade → a small WebGL1 pass running the gradeMath.js formula
//   lut   → a small WebGL1 pass sampling the chosen LUT's packed atlas
//           (the gradeShader.js LUT stage, standing alone); no LUT
//           chosen, or the chosen LUT not loaded in this session, passes
//           the picture through — the panel labels the not-loaded state
//           on the node card and in its settings, never silently
//   merge → 2D canvas: background, then foreground at globalAlpha = mix
//   viewer → the visible canvas
//
// WebGL fallback, following the codebase's rule that degraded paths are
// labeled, never silent: if WebGL is unavailable the grade pass draws the
// image through UNGRADED, sets `gradeFallback = true`, and fires
// `onFallbackChange` so the panel can show a visible note. The LUT pass
// has its own flag (`lutFallback` / `onLutFallbackChange`) and note. The
// export is unaffected — it always runs the real grade and LUT in FFmpeg.
//
// Preview resolution is capped at 1280 px wide (the main preview caps its
// grade pass similarly); export renders at full resolution.
// ─────────────────────────────────────────────────────────────────────────────

import { normalizeGradeParams, isNeutralGrade } from './gradeMath.js';
import { findViewer, incomingEdges } from './nodeGraphModel.js';
import { buildLutAtlas } from '../render/lutAtlas.js';
import { getLut } from '../services/lutRegistry.js';
import { clampLutMix } from '../utils/lut.js';

const MAX_PREVIEW_W = 1280;

const GRADE_VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos;
  gl_Position = vec4(aPos * 2.0 - 1.0, 0.0, 1.0);
}
`;

// The gradeMath.js formula, one channel at a time. pow(x, 1.0) is x, so
// the gamma step needs no branch for the neutral-gamma case.
const GRADE_FRAGMENT_SHADER = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform float uBlackpoint;
uniform float uWhitepoint;
uniform float uLift;
uniform float uGain;
uniform float uMultiply;
uniform float uOffset;
uniform float uGamma;

float gradeChannel(float x) {
  float range = max(uWhitepoint - uBlackpoint, 0.0001);
  float x1 = clamp((x - uBlackpoint) / range, 0.0, 1.0);
  float x2 = x1 * (uGain - uLift) + uLift;
  float x3 = clamp(x2 * uMultiply + uOffset, 0.0, 1.0);
  return pow(x3, 1.0 / uGamma);
}

void main() {
  vec4 c = texture2D(uTex, vUv);
  gl_FragColor = vec4(
    gradeChannel(c.r),
    gradeChannel(c.g),
    gradeChannel(c.b),
    c.a
  );
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Node grade shader failed to compile: ${log}`);
  }
  return shader;
}

// One reusable WebGL pass: draws a source canvas through the grade shader
// into its own canvas. Returns null from createNodeGradePass() when WebGL
// is unavailable so the caller can take the labeled fallback path.
class NodeGradePass {
  constructor() {
    this.canvas = document.createElement('canvas');
    const attrs = { alpha: false, antialias: false, depth: false, stencil: false };
    const gl =
      this.canvas.getContext('webgl', attrs) ||
      this.canvas.getContext('experimental-webgl', attrs);
    if (!gl) throw new Error('WebGL context creation failed');
    this.gl = gl;

    const program = gl.createProgram();
    gl.attachShader(program, compileShader(gl, gl.VERTEX_SHADER, GRADE_VERTEX_SHADER));
    gl.attachShader(program, compileShader(gl, gl.FRAGMENT_SHADER, GRADE_FRAGMENT_SHADER));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Node grade program failed to link: ${gl.getProgramInfoLog(program)}`);
    }
    this.program = program;
    gl.useProgram(program);

    this.uniforms = {};
    for (const name of [
      'uTex', 'uBlackpoint', 'uWhitepoint', 'uLift',
      'uGain', 'uMultiply', 'uOffset', 'uGamma',
    ]) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
    this.aPos = gl.getAttribLocation(program, 'aPos');

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    this.buffer = buffer;

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.texture = texture;
    gl.uniform1i(this.uniforms.uTex, 0);
  }

  draw(sourceCanvas, params) {
    const gl = this.gl;
    if (this.canvas.width !== sourceCanvas.width || this.canvas.height !== sourceCanvas.height) {
      this.canvas.width = sourceCanvas.width;
      this.canvas.height = sourceCanvas.height;
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);

    const p = normalizeGradeParams(params);
    gl.uniform1f(this.uniforms.uBlackpoint, p.blackpoint);
    gl.uniform1f(this.uniforms.uWhitepoint, p.whitepoint);
    gl.uniform1f(this.uniforms.uLift, p.lift);
    gl.uniform1f(this.uniforms.uGain, p.gain);
    gl.uniform1f(this.uniforms.uMultiply, p.multiply);
    gl.uniform1f(this.uniforms.uOffset, p.offset);
    gl.uniform1f(this.uniforms.uGamma, p.gamma);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(this.aPos);
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }

  dispose() {
    const gl = this.gl;
    gl.deleteTexture(this.texture);
    gl.deleteBuffer(this.buffer);
    gl.deleteProgram(this.program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

function createNodeGradePass() {
  try {
    return new NodeGradePass();
  } catch (err) {
    console.warn(
      '[kinetic] WebGL unavailable for the node graph grade preview; ' +
        'the preview will show footage ungraded (the export still applies ' +
        'the grade).',
      err
    );
    return null;
  }
}

// The LUT stage of the main grade shader (src/render/gradeShader.js),
// standing alone for the LUT node: manual trilinear sampling of the
// packed atlas — hardware bilinear filtering interpolates red/green
// inside each blue slice (the UVs are texel-center aligned) and the two
// slices bracketing the blue coordinate are mixed by its fraction. The
// addressing is a verbatim copy of gradeShader.js's applyLut; keep the
// two in sync. scripts/verify-lut-node.mjs checks that they agree
// textually, and that the JS mirror (sampleLutAtlas in lutAtlas.js)
// agrees numerically with the float reference sampler (sampleLut).
export const LUT_FRAGMENT_SHADER = `
precision highp float;
varying vec2 vUv;
uniform sampler2D uTex;
uniform sampler2D uLutAtlas;
uniform float uLutSize;
uniform float uLutMix;
uniform vec3 uLutDomainMin;
uniform vec3 uLutDomainMax;

vec3 applyLut(vec3 c) {
  vec3 range = max(uLutDomainMax - uLutDomainMin, vec3(0.000001));
  vec3 t = clamp((c - uLutDomainMin) / range, 0.0, 1.0);
  float n = uLutSize;
  vec3 scaled = t * (n - 1.0);
  float b0 = floor(scaled.b);
  float b1 = min(b0 + 1.0, n - 1.0);
  float fb = scaled.b - b0;
  vec2 uv0 = vec2(
    (b0 * n + scaled.r + 0.5) / (n * n),
    (scaled.g + 0.5) / n
  );
  vec2 uv1 = vec2(
    (b1 * n + scaled.r + 0.5) / (n * n),
    (scaled.g + 0.5) / n
  );
  vec3 s0 = texture2D(uLutAtlas, uv0).rgb;
  vec3 s1 = texture2D(uLutAtlas, uv1).rgb;
  return mix(s0, s1, fb);
}

void main() {
  vec4 c = texture2D(uTex, vUv);
  // The export graph materializes uint8 RGB before lut3d, so the blend
  // starts from the clamped color — exactly as the main grade shader's
  // LUT stage does.
  vec3 base = clamp(c.rgb, 0.0, 1.0);
  gl_FragColor = vec4(mix(base, applyLut(base), uLutMix), c.a);
}
`;

// One reusable WebGL pass for a LUT node: draws a source canvas through
// the LUT shader into its own canvas. The atlas texture lives on unit 1
// (the source owns unit 0) and is uploaded lazily by ensureAtlas() when
// the node's LUT changes — the pattern GlGradeRenderer.setLutAtlas uses
// for the main preview. Returns null from createNodeLutPass() when WebGL
// is unavailable so the caller can take the labeled fallback path.
class NodeLutPass {
  constructor() {
    this.canvas = document.createElement('canvas');
    const attrs = { alpha: false, antialias: false, depth: false, stencil: false };
    const gl =
      this.canvas.getContext('webgl', attrs) ||
      this.canvas.getContext('experimental-webgl', attrs);
    if (!gl) throw new Error('WebGL context creation failed');
    this.gl = gl;

    const program = gl.createProgram();
    gl.attachShader(program, compileShader(gl, gl.VERTEX_SHADER, GRADE_VERTEX_SHADER));
    gl.attachShader(program, compileShader(gl, gl.FRAGMENT_SHADER, LUT_FRAGMENT_SHADER));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Node LUT program failed to link: ${gl.getProgramInfoLog(program)}`);
    }
    this.program = program;
    gl.useProgram(program);

    this.uniforms = {};
    for (const name of [
      'uTex', 'uLutAtlas', 'uLutSize', 'uLutMix', 'uLutDomainMin', 'uLutDomainMax',
    ]) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
    this.aPos = gl.getAttribLocation(program, 'aPos');

    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]),
      gl.STATIC_DRAW
    );
    this.buffer = buffer;

    const texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.texture = texture;
    gl.uniform1i(this.uniforms.uTex, 0);

    this.lutTexture = gl.createTexture();
    this.atlas = null;
    this.atlasId = null;
    gl.uniform1i(this.uniforms.uLutAtlas, 1);
  }

  /**
   * Upload the packed atlas for LUT `id` (from buildLutAtlas in
   * lutAtlas.js), unless that atlas is already resident. The source
   * upload path relies on UNPACK_FLIP_Y_WEBGL being set; the atlas is
   * stored unflipped (its row order already matches the shader's UV
   * math), so flip is turned off for this upload and restored after.
   */
  ensureAtlas(id, atlas) {
    if (this.atlasId === id && this.atlas === atlas) return;
    const gl = this.gl;
    this.atlas = atlas;
    this.atlasId = id;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTexture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      atlas.width,
      atlas.height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      atlas.data
    );
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.activeTexture(gl.TEXTURE0);
  }

  draw(sourceCanvas, mix) {
    const gl = this.gl;
    if (this.canvas.width !== sourceCanvas.width || this.canvas.height !== sourceCanvas.height) {
      this.canvas.width = sourceCanvas.width;
      this.canvas.height = sourceCanvas.height;
    }
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sourceCanvas);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.lutTexture);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(this.uniforms.uLutSize, this.atlas.size);
    gl.uniform1f(this.uniforms.uLutMix, mix);
    gl.uniform3fv(this.uniforms.uLutDomainMin, this.atlas.domainMin);
    gl.uniform3fv(this.uniforms.uLutDomainMax, this.atlas.domainMax);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.enableVertexAttribArray(this.aPos);
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }

  dispose() {
    const gl = this.gl;
    gl.deleteTexture(this.texture);
    gl.deleteTexture(this.lutTexture);
    gl.deleteBuffer(this.buffer);
    gl.deleteProgram(this.program);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}

function createNodeLutPass() {
  try {
    return new NodeLutPass();
  } catch (err) {
    console.warn(
      '[kinetic] WebGL unavailable for the node graph LUT preview; ' +
        'the preview will show the picture without the LUT (the export ' +
        'still applies it).',
      err
    );
    return null;
  }
}

function cappedSize(w, h) {
  if (!w || !h) return { w: 640, h: 360 };
  if (w <= MAX_PREVIEW_W) return { w, h };
  return { w: MAX_PREVIEW_W, h: Math.round((h * MAX_PREVIEW_W) / w) };
}

export class NodeGraphPreviewRenderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.graph = null;
    this.clipsById = new Map();
    // nodeId → {kind, el, clipId, frameCanvas} for read nodes.
    this.sources = new Map();
    this.gradePass = undefined; // undefined = not tried yet, null = unavailable
    this.gradeFallback = false;
    this.onFallbackChange = null;
    this.lutPass = undefined; // undefined = not tried yet, null = unavailable
    this.lutFallback = false;
    this.onLutFallbackChange = null;
    // lutId → packed atlas, built once per LUT per renderer lifetime.
    this.lutAtlasById = new Map();
    this.onTimeUpdate = null;
    this.playing = false;
    this.time = 0;
    this.rafId = null;
    this.playStamp = 0;
    this.playStartTime = 0;
    this.pool = [];
    this.poolIndex = 0;
  }

  /** Duration rule shared with the panel: the longest assigned video;
   * images ride along at that length, or 10s when there are no videos. */
  getDuration() {
    let maxVideo = 0;
    let hasSource = false;
    for (const node of this.graph?.nodes ?? []) {
      if (node.type !== 'read' || !node.data?.clipId) continue;
      const clip = this.clipsById.get(node.data.clipId);
      if (!clip) continue;
      hasSource = true;
      if (clip.type === 'video') {
        maxVideo = Math.max(maxVideo, Number(clip.duration) || 0);
      }
    }
    if (maxVideo > 0) return maxVideo;
    return hasSource ? 10 : 0;
  }

  setGraph(graph, clipsById) {
    this.graph = graph;
    this.clipsById = clipsById ?? new Map();
    this.syncSources();
    this.render();
  }

  syncSources() {
    const wanted = new Map();
    for (const node of this.graph?.nodes ?? []) {
      if (node.type !== 'read' || !node.data?.clipId) continue;
      const clip = this.clipsById.get(node.data.clipId);
      if (clip) wanted.set(node.id, clip);
    }
    // Drop sources for nodes/clips that are no longer assigned.
    for (const [nodeId, source] of this.sources) {
      const clip = wanted.get(nodeId);
      if (!clip || clip.id !== source.clipId) {
        this.teardownSource(source);
        this.sources.delete(nodeId);
      }
    }
    for (const [nodeId, clip] of wanted) {
      if (this.sources.has(nodeId)) continue;
      if (clip.type === 'image') {
        const img = new Image();
        img.src = clip.url;
        img.onload = () => this.render();
        this.sources.set(nodeId, {
          kind: 'image', el: img, clipId: clip.id,
          frameCanvas: document.createElement('canvas'),
        });
      } else {
        const video = document.createElement('video');
        video.muted = true;
        video.playsInline = true;
        video.preload = 'auto';
        video.src = clip.url;
        video.addEventListener('seeked', () => {
          if (!this.playing) this.render();
        });
        video.addEventListener('loadeddata', () => this.render());
        this.sources.set(nodeId, {
          kind: 'video', el: video, clipId: clip.id,
          frameCanvas: document.createElement('canvas'),
        });
        if (this.playing) video.play().catch(() => {});
      }
    }
  }

  teardownSource(source) {
    if (source.kind === 'video') {
      source.el.pause();
      source.el.removeAttribute('src');
      source.el.load();
    }
  }

  setTime(t) {
    this.time = Math.max(0, t);
    for (const source of this.sources.values()) {
      if (source.kind !== 'video') continue;
      const video = source.el;
      const dur = Number.isFinite(video.duration) && video.duration > 0
        ? video.duration
        : null;
      const target = dur ? Math.min(this.time, Math.max(0, dur - 0.05)) : this.time;
      if (Math.abs(video.currentTime - target) > 0.04) {
        try { video.currentTime = target; } catch { /* not ready yet */ }
      }
    }
    this.render();
  }

  play() {
    if (this.playing) return;
    const duration = this.getDuration();
    if (duration > 0 && this.time >= duration) this.time = 0;
    this.setTime(this.time);
    this.playing = true;
    this.playStamp = performance.now();
    this.playStartTime = this.time;
    for (const source of this.sources.values()) {
      if (source.kind === 'video') source.el.play().catch(() => {});
    }
    const tick = () => {
      if (!this.playing) return;
      this.time = this.playStartTime + (performance.now() - this.playStamp) / 1000;
      const duration = this.getDuration();
      if (duration > 0 && this.time >= duration) {
        this.time = duration;
        this.render();
        this.onTimeUpdate?.(this.time);
        this.pause();
        return;
      }
      this.render();
      this.onTimeUpdate?.(this.time);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  pause() {
    this.playing = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = null;
    for (const source of this.sources.values()) {
      if (source.kind === 'video') source.el.pause();
    }
    this.onTimeUpdate?.(this.time);
  }

  dispose() {
    this.pause();
    for (const source of this.sources.values()) this.teardownSource(source);
    this.sources.clear();
    if (this.gradePass) this.gradePass.dispose();
    this.gradePass = undefined;
    if (this.lutPass) this.lutPass.dispose();
    this.lutPass = undefined;
    this.lutAtlasById.clear();
  }

  setGradeFallback(value) {
    if (this.gradeFallback === value) return;
    this.gradeFallback = value;
    this.onFallbackChange?.(value);
  }

  setLutFallback(value) {
    if (this.lutFallback === value) return;
    this.lutFallback = value;
    this.onLutFallbackChange?.(value);
  }

  acquireCanvas(w, h) {
    let canvas = this.pool[this.poolIndex];
    if (!canvas) {
      canvas = document.createElement('canvas');
      this.pool.push(canvas);
    }
    this.poolIndex += 1;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return canvas;
  }

  drawSourceFrame(source) {
    const el = source.el;
    const frame = source.frameCanvas;
    if (source.kind === 'image') {
      if (!el.complete || !el.naturalWidth) return null;
      const { w, h } = cappedSize(el.naturalWidth, el.naturalHeight);
      if (frame.width !== w || frame.height !== h) { frame.width = w; frame.height = h; }
      frame.getContext('2d').drawImage(el, 0, 0, w, h);
      return frame;
    }
    if (el.readyState < 2 || !el.videoWidth) {
      // No frame decoded yet: reuse the last drawn frame if there is one.
      return frame.width > 0 ? frame : null;
    }
    const { w, h } = cappedSize(el.videoWidth, el.videoHeight);
    if (frame.width !== w || frame.height !== h) { frame.width = w; frame.height = h; }
    frame.getContext('2d').drawImage(el, 0, 0, w, h);
    return frame;
  }

  evaluateNode(node, graph) {
    if (!node) return null;
    if (node.type === 'read') {
      const source = this.sources.get(node.id);
      if (!source) return null;
      return this.drawSourceFrame(source);
    }
    if (node.type === 'grade') {
      const inc = incomingEdges(graph, node).in;
      const input = inc
        ? this.evaluateNode(graph.nodes.find((n) => n.id === inc.source), graph)
        : null;
      if (!input) return null;
      if (isNeutralGrade(node.data?.params)) return input;
      if (this.gradePass === undefined) this.gradePass = createNodeGradePass();
      if (!this.gradePass) {
        // Labeled fallback: pass the image through ungraded.
        this.setGradeFallback(true);
        return input;
      }
      this.setGradeFallback(false);
      const graded = this.gradePass.draw(input, node.data?.params);
      // Copy out of the shared GL canvas so a second grade (or a merge
      // holding the result) can't be overwritten by a later pass.
      const copy = this.acquireCanvas(graded.width, graded.height);
      copy.getContext('2d').drawImage(graded, 0, 0);
      return copy;
    }
    if (node.type === 'lut') {
      const inc = incomingEdges(graph, node).in;
      const input = inc
        ? this.evaluateNode(graph.nodes.find((n) => n.id === inc.source), graph)
        : null;
      if (!input) return null;
      const lutId = node.data?.lutId ?? null;
      // No LUT chosen: pass-through, matching the compiler. A chosen
      // LUT that this session hasn't loaded (a reopened project — LUT
      // data is session-held) also passes through; the panel labels
      // that state on the node card and in its settings, and the
      // export stops on it, so the preview never pretends the LUT is
      // applied when it isn't.
      if (!lutId) return input;
      const mix = clampLutMix(node.data?.mix);
      if (mix <= 0) return input; // Zero intensity is exactly the input.
      const entry = getLut(lutId);
      if (!entry) return input;
      if (this.lutPass === undefined) this.lutPass = createNodeLutPass();
      if (!this.lutPass) {
        // Labeled fallback: pass the picture through without the LUT.
        this.setLutFallback(true);
        return input;
      }
      this.setLutFallback(false);
      let atlas = this.lutAtlasById.get(lutId);
      if (!atlas) {
        atlas = buildLutAtlas(entry.parsed);
        this.lutAtlasById.set(lutId, atlas);
      }
      this.lutPass.ensureAtlas(lutId, atlas);
      const lutApplied = this.lutPass.draw(input, mix);
      // Copy out of the shared GL canvas, like the grade pass.
      const copy = this.acquireCanvas(lutApplied.width, lutApplied.height);
      copy.getContext('2d').drawImage(lutApplied, 0, 0);
      return copy;
    }
    if (node.type === 'merge') {
      const inc = incomingEdges(graph, node);
      const byId = (edge) =>
        edge ? this.evaluateNode(graph.nodes.find((n) => n.id === edge.source), graph) : null;
      const a = byId(inc.a);
      const b = byId(inc.b);
      if (!a) return b;
      if (!b) return a;
      const out = this.acquireCanvas(a.width, a.height);
      const ctx = out.getContext('2d');
      ctx.globalAlpha = 1;
      ctx.drawImage(a, 0, 0);
      const mix = Math.min(1, Math.max(0, Number(node.data?.mix ?? 1) || 0));
      ctx.globalAlpha = mix;
      ctx.drawImage(b, 0, 0, a.width, a.height);
      ctx.globalAlpha = 1;
      return out;
    }
    if (node.type === 'viewer') {
      const inc = incomingEdges(graph, node).in;
      return inc
        ? this.evaluateNode(graph.nodes.find((n) => n.id === inc.source), graph)
        : null;
    }
    return null;
  }

  render() {
    if (!this.canvas || !this.graph) return;
    this.poolIndex = 0;
    const viewer = findViewer(this.graph);
    const result = viewer ? this.evaluateNode(viewer, this.graph) : null;
    const ctx = this.ctx;
    if (!result) {
      if (this.canvas.width !== 640) { this.canvas.width = 640; this.canvas.height = 360; }
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, this.canvas.width, this.canvas.height);
      return;
    }
    if (this.canvas.width !== result.width || this.canvas.height !== result.height) {
      this.canvas.width = result.width;
      this.canvas.height = result.height;
    }
    ctx.drawImage(result, 0, 0);
  }
}
