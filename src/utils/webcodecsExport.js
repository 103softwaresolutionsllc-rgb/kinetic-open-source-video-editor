// WebCodecs export path — the default MP4 exporter, behind the
// 'webcodecs-export' feature flag (src/utils/featureFlags.js, ON by
// default). FFmpeg.wasm remains the fallback.
//
// What it does: renders an MP4 export without FFmpeg.wasm. Each clip
// is demuxed with mp4box and decoded with VideoDecoder; frames are
// composited on a canvas at the export size (letterboxed, like the
// FFmpeg path's scale+pad), boundary transitions are blended during
// compositing, and the result is encoded with VideoEncoder and muxed
// to MP4 with mp4-muxer. Clip audio is decoded with Web Audio
// (decodeAudioData), mixed to one stereo track offline — trims,
// volume, fades and transition crossfades applied sample by sample —
// and encoded as AAC. When the browser's AudioEncoder can produce
// AAC, that encoder is used directly. When it cannot (desktop Chrome
// and Firefox on Linux currently offer Opus only), the mix is written
// as WAV and remuxed to AAC with FFmpeg.wasm so the MP4 still carries
// AAC audio. Opus-in-MP4 is not used.
//
// Supported scope (anything else falls back, see below):
//   - MP4 output at the requested resolution / fps / bitrate
//   - input clips whose video is H.264 (avc1) or VP9 (vp09) in an
//     MP4 container, with or without an AAC audio track
//   - hard cuts, crossfade and dip-to-black boundary transitions
//   - per-clip trims, volume, and fade-in / fade-out
//
// Fallback rules — the FFmpeg.wasm export remains the safety net.
// planWebCodecsExport() rejects a project up front, and
// exportWithWebCodecs() throws WebCodecsFallbackError, whenever
// the prototype cannot handle something: a non-MP4 format, text
// overlays, brand-kit settings, separate audio tracks, cropped or
// graded/effected clips, wipe transitions, an input codec outside
// the list above, or a browser without a usable WebCodecs video
// encoder (Firefox Android, older Safari, Linux WebKit ports whose
// VideoEncoder.configure crashes the page, …). The caller
// (VideoEditor) logs and displays the reason and runs the standard
// export instead — a fallback is always explicit, never a silent
// failure or a quietly different file.

import { fetchFile } from '@ffmpeg/util';
import { createFile, DataStream } from 'mp4box';
import { Muxer, ArrayBufferTarget } from 'mp4-muxer';
import { planBoundaryTransitions } from './exportTransitions.js';
import { buildEffectFilters } from './videoEffects.js';
import { brandSettingsAffectExport } from './exportBranding.js';

// An expected, named reason the WebCodecs path cannot run. The
// caller treats this (and any other exportWithWebCodecs failure)
// as an explicit fallback to the FFmpeg.wasm export.
export class WebCodecsFallbackError extends Error {
  constructor(reason) {
    super(reason);
    this.name = 'WebCodecsFallbackError';
    this.reason = reason;
  }
}

function fallback(reason) {
  return new WebCodecsFallbackError(reason);
}

const SUPPORTED_TRANSITIONS = ['none', 'crossfade', 'dip'];

// Static eligibility of a project for the prototype, decided from
// the project/settings alone (no browser probing). Returns
// { ok: true } or { ok: false, reason }.
export function planWebCodecsExport({
  clips,
  settings = {},
  textOverlays = [],
  brandSettings = null,
  audioClips = [],
}) {
  const no = (reason) => ({ ok: false, reason });
  if (settings.format && settings.format !== 'mp4') {
    return no(`exports to ${settings.format.toUpperCase()} are not supported by the WebCodecs prototype`);
  }
  if (!clips || clips.length === 0) {
    return no('the project has no video clips');
  }
  if (textOverlays && textOverlays.length > 0) {
    return no('text overlays are not supported by the WebCodecs prototype yet');
  }
  if (brandSettings && brandSettingsAffectExport(brandSettings)) {
    return no('brand kit settings are not supported by the WebCodecs prototype yet');
  }
  if (audioClips && audioClips.length > 0) {
    return no('separate audio tracks are not supported by the WebCodecs prototype yet');
  }
  for (let i = 0; i < clips.length; i++) {
    const clip = clips[i];
    const label = `clip ${i + 1}${clip.name ? ` ("${clip.name}")` : ''}`;
    if (!clip.file) {
      return no(`${label} has no source file in this session`);
    }
    if (clip.crop) {
      return no(`${label} is cropped, which the WebCodecs prototype does not support yet`);
    }
    const effects = buildEffectFilters(clip);
    if (effects.length > 0) {
      return no(`${label} uses effects or grading, which the WebCodecs prototype does not support yet`);
    }
    const t = clip.transitionIn;
    if (t && t.type && !SUPPORTED_TRANSITIONS.includes(t.type)) {
      return no(`${t.type} transitions are not supported by the WebCodecs prototype yet`);
    }
  }
  if (!webCodecsVideoEncodeLikelySafe()) {
    return no('WebCodecs is not available in this browser');
  }
  return { ok: true };
}

// True when this page can attempt VideoEncoder without a known
// crash. Playwright's Linux WebKit (and the GTK WebKit port) expose
// VideoEncoder, but configure() kills the page, so those sessions
// must take the FFmpeg.wasm fallback instead of probing. Real Safari
// platforms report MacIntel, iPhone, or iPad — not Linux.
export function isLinuxAppleWebKit(
  nav = typeof navigator === 'undefined' ? null : navigator
) {
  const vendor = nav?.vendor || '';
  const platform = nav?.platform || '';
  return /Apple/i.test(vendor) && /Linux/i.test(platform);
}

export function webCodecsVideoEncodeLikelySafe(
  nav = typeof navigator === 'undefined' ? null : navigator
) {
  if (
    typeof VideoEncoder === 'undefined' ||
    typeof VideoDecoder === 'undefined' ||
    typeof EncodedVideoChunk === 'undefined'
  ) {
    return false;
  }
  if (isLinuxAppleWebKit(nav)) {
    return false;
  }
  return true;
}

// Candidate encoder configurations, in preference order. Probed
// with isConfigSupported against the exact export settings; the
// first supported one wins. Exported so tooling (and the benchmark
// harness) can report the same probe results the export would see.
export function videoEncoderCandidates({ width, height, fps, bitrate }) {
  const base = { width, height, bitrate, framerate: fps };
  return [
    { config: { codec: 'avc1.640028', ...base }, muxerCodec: 'avc', label: 'H.264 (avc1.640028)' },
    { config: { codec: 'avc1.4d0028', ...base }, muxerCodec: 'avc', label: 'H.264 (avc1.4d0028)' },
    { config: { codec: 'avc1.42001f', ...base }, muxerCodec: 'avc', label: 'H.264 (avc1.42001f)' },
    { config: { codec: 'vp09.00.10.08', ...base }, muxerCodec: 'vp9', label: 'VP9 (vp09.00.10.08)' },
  ];
}

export function audioEncoderCandidates({ sampleRate }) {
  const base = { sampleRate, numberOfChannels: 2, bitrate: 128_000 };
  // AAC only. Opus-in-MP4 plays in some browsers but is not a
  // substitute for the AAC track the FFmpeg.wasm exporter writes.
  return [
    { config: { codec: 'mp4a.40.2', ...base }, muxerCodec: 'aac', label: 'AAC-LC' },
  ];
}

// PCM16 stereo WAV of a planar float mix. Used when the browser
// cannot AAC-encode and FFmpeg.wasm remuxes the soundtrack instead.
export function mixToWav(mix, sampleRate) {
  const numChannels = 2;
  const numFrames = mix[0].length;
  const bytesPerSample = 2;
  const dataSize = numFrames * numChannels * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);
  let offset = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, mix[c][i] || 0));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }
  return new Uint8Array(buffer);
}

// Probe the browser for the encoders an export at these settings
// would need. Returns { video, audio, probes } where video/audio are
// the chosen candidate (or null) and probes is the full
// isConfigSupported transcript — the honest answer to "what can
// this browser actually encode", kept for diagnostics/benchmarks.
export async function probeWebCodecsEncoders({ width, height, fps, bitrate, sampleRate = 48000 }) {
  const probes = [];
  let video = null;
  let audio = null;
  if (typeof VideoEncoder !== 'undefined') {
    for (const cand of videoEncoderCandidates({ width, height, fps, bitrate })) {
      let supported = false;
      try {
        const res = await VideoEncoder.isConfigSupported(cand.config);
        supported = !!res.supported;
      } catch {
        supported = false;
      }
      probes.push({ kind: 'video', codec: cand.config.codec, supported });
      if (supported && !video) video = cand;
    }
  }
  if (typeof AudioEncoder !== 'undefined') {
    for (const cand of audioEncoderCandidates({ sampleRate })) {
      let supported = false;
      try {
        const res = await AudioEncoder.isConfigSupported(cand.config);
        supported = !!res.supported;
      } catch {
        supported = false;
      }
      probes.push({ kind: 'audio', codec: cand.config.codec, supported });
      if (supported && !audio) audio = cand;
    }
  } else {
    probes.push({ kind: 'audio', codec: 'mp4a.40.2', supported: false });
  }
  // Diagnostic only: older prototypes treated Opus as a second
  // choice. The exporter no longer muxes Opus, but the probe still
  // records whether the browser offered it.
  if (typeof AudioEncoder !== 'undefined') {
    let opusSupported = false;
    try {
      const res = await AudioEncoder.isConfigSupported({
        codec: 'opus',
        sampleRate,
        numberOfChannels: 2,
        bitrate: 128_000,
      });
      opusSupported = !!res.supported;
    } catch {
      opusSupported = false;
    }
    probes.push({ kind: 'audio', codec: 'opus', supported: opusSupported });
  }
  return { video, audio, probes };
}

// ─────────────────────────────────────────────
// MP4 demuxing (mp4box) — video track only; audio goes through
// Web Audio decode, which needs no sample-level access.
// ─────────────────────────────────────────────

function demuxMp4(arrayBuffer) {
  return new Promise((resolve, reject) => {
    // mp4box 2.x: createFile() defaults to DISCARDING mdat data as
    // it parses (a streaming default), which leaves sample
    // extraction with nothing to read. keepMdatData=true retains
    // the media data so extractSamples can deliver sample payloads.
    const file = createFile(true);
    file.onError = (e) => reject(fallback(`the clip could not be demuxed (${e})`));
    file.onReady = (info) => resolve({ file, info });
    arrayBuffer.fileStart = 0;
    file.appendBuffer(arrayBuffer);
    file.flush();
  });
}

function extractSamples(file, trackId, nbSamples) {
  if (nbSamples === 0) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const samples = [];
    const timer = setTimeout(() => {
      reject(fallback('timed out reading samples from a clip'));
    }, 30000);
    file.onSamples = (id, user, batch) => {
      samples.push(...batch);
      if (samples.length >= nbSamples) {
        clearTimeout(timer);
        resolve(samples);
      }
    };
    file.setExtractionOptions(trackId, null, { nbSamples: Infinity });
    file.start();
  });
}

// The decoder description (avcC / vpcC box payload) for a track, as
// WebCodecs requires it: serialize the box and strip its 8-byte
// size+type header. Returns undefined when the entry carries none
// (VP9 in some muxes, where the codec string alone is enough).
function decoderDescription(file, trackId) {
  const trak = file.moov?.traks?.find((t) => t.tkhd?.track_id === trackId);
  const entry = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0];
  const box = entry?.avcC || entry?.hvcC || entry?.vpcC || entry?.av1C;
  if (!box) return undefined;
  const stream = new DataStream(undefined, 0, DataStream.BIG_ENDIAN);
  box.write(stream);
  return new Uint8Array(stream.buffer, 8);
}

// Pull-based decoded-frame source for one clip. Samples are fed to
// the decoder in batches as the render playhead advances (decoded
// frames are the memory hog, so the decoder never runs far ahead),
// and frames are closed as the playhead passes them.
class ClipFrameSource {
  constructor(samples, timescale, decoderConfig) {
    this.samples = samples;
    this.timescale = timescale || 1;
    this.frames = [];
    this.held = null;
    this.nextSample = 0;
    this.flushed = false;
    this.error = null;
    this.notify = null;
    this.decoder = new VideoDecoder({
      output: (frame) => {
        this.frames.push(frame);
        this.wake();
      },
      error: (e) => {
        this.error = e;
        this.wake();
      },
    });
    this.decoder.configure(decoderConfig);
  }

  wake() {
    if (this.notify) {
      const notify = this.notify;
      this.notify = null;
      notify();
    }
  }

  waitForOutput() {
    return new Promise((resolve) => {
      this.notify = resolve;
      // The decoder may legitimately produce nothing new for a
      // batch (e.g. reorder delay); don't wait forever.
      setTimeout(resolve, 50);
    });
  }

  feedBatch(count) {
    const end = Math.min(this.samples.length, this.nextSample + count);
    for (; this.nextSample < end; this.nextSample++) {
      const s = this.samples[this.nextSample];
      this.decoder.decode(
        new EncodedVideoChunk({
          type: s.is_sync ? 'key' : 'delta',
          timestamp: Math.round((s.cts / this.timescale) * 1e6),
          duration: Math.round((s.duration / this.timescale) * 1e6),
          data: s.data,
        })
      );
    }
  }

  get allFed() {
    return this.nextSample >= this.samples.length;
  }

  // Ensure the queue holds a frame newer than targetUs, or that the
  // stream is fully decoded (in which case the queue holds the tail).
  async ensure(targetUs) {
    while (true) {
      if (this.error) throw this.error;
      const last = this.frames[this.frames.length - 1];
      if (last && last.timestamp > targetUs) return;
      if (this.allFed) {
        if (!this.flushed) {
          await this.decoder.flush().catch(() => {});
          this.flushed = true;
        }
        return;
      }
      this.feedBatch(24);
      await this.waitForOutput();
    }
  }

  // The frame showing at source time timeSec (the latest frame at
  // or before it), or null if the clip has no frame there yet.
  async frameAt(timeSec) {
    const targetUs = Math.round(timeSec * 1e6);
    await this.ensure(targetUs);
    while (this.frames.length && this.frames[0].timestamp <= targetUs) {
      if (this.held) this.held.close();
      this.held = this.frames.shift();
    }
    return this.held;
  }

  close() {
    if (this.held) this.held.close();
    for (const frame of this.frames) frame.close();
    this.frames = [];
    this.held = null;
    try {
      if (this.decoder.state !== 'closed') this.decoder.close();
    } catch {
      // Already closed.
    }
  }
}

// ─────────────────────────────────────────────
// Render plan. Mirrors the FFmpeg path's model (exportTransitions):
// the output is [body0, T1, body1, T2, …] where each transition
// segment composites the outgoing clip's tail with the incoming
// clip's head. All times below are seconds; "local" time is time
// within a clip's trimmed range (0 = clip.sourceStart).
// ─────────────────────────────────────────────

function buildRenderSegments(clips) {
  const items = clips.map((clip) => ({
    duration: (clip.sourceEnd ?? clip.duration ?? 0) - (clip.sourceStart ?? 0),
    transitionIn: clip.transitionIn,
  }));
  const plan = planBoundaryTransitions(items);
  const byIncoming = new Map(plan.boundaries.map((b) => [b.incomingIndex, b]));
  const segments = [];
  let out = 0;
  for (let i = 0; i < clips.length; i++) {
    const boundary = byIncoming.get(i);
    if (boundary) {
      segments.push({
        kind: 'transition',
        type: boundary.type,
        outStart: out,
        duration: boundary.duration,
        aIndex: i - 1,
        bIndex: i,
        aTake: boundary.aTake,
        bTake: boundary.bTake,
      });
      out += boundary.duration;
    }
    const bodyDuration = Math.max(
      0,
      items[i].duration - plan.headTrim[i] - plan.tailTrim[i]
    );
    segments.push({
      kind: 'body',
      clipIndex: i,
      outStart: out,
      duration: bodyDuration,
      localStart: plan.headTrim[i],
    });
    out += bodyDuration;
  }
  return { segments, totalDuration: out, items };
}

function clipTrimmedDuration(clip) {
  return (clip.sourceEnd ?? clip.duration ?? 0) - (clip.sourceStart ?? 0);
}

// Black-overlay alpha from a clip's own fade-in / fade-out at
// trimmed-local time lt (the FFmpeg path fades from/to black).
function clipFadeAlpha(clip, lt) {
  const dur = clipTrimmedDuration(clip);
  let alpha = 0;
  const fadeIn = clip.fadeIn || 0;
  const fadeOut = clip.fadeOut || 0;
  if (fadeIn > 0 && lt < fadeIn) alpha = Math.max(alpha, 1 - lt / fadeIn);
  if (fadeOut > 0 && dur > fadeOut && lt > dur - fadeOut) {
    alpha = Math.max(alpha, (lt - (dur - fadeOut)) / fadeOut);
  }
  return Math.min(1, Math.max(0, alpha));
}

// ─────────────────────────────────────────────
// Audio: decode each clip with Web Audio, mix offline, encode the
// mix. Regions follow the same segment plan as the video, so audio
// transitions line up with the picture by construction.
// ─────────────────────────────────────────────

async function decodeClipAudio(bytes, sampleRate) {
  const Ctx = globalThis.OfflineAudioContext;
  if (!Ctx) {
    throw fallback('Web Audio is not available in this browser to decode clip audio');
  }
  const ctx = new Ctx(2, 1, sampleRate);
  try {
    // decodeAudioData detaches the buffer it is given — hand it an
    // exact copy of the view's bytes (the view's .buffer may be a
    // larger allocation than the view itself).
    const copy = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    );
    return await ctx.decodeAudioData(copy);
  } catch {
    // No audio track (or an undecodable one): the clip contributes
    // silence, exactly like the FFmpeg path's silent-track segments.
    return null;
  }
}

// Add one region of a decoded clip into the stereo mix. gainAt(t)
// is the region-local envelope (transition ramps); the clip's own
// volume and fades are applied on top, at trimmed-local time.
function mixRegion(mix, srcBuffer, { srcLocalStart, outStart, duration, sampleRate, clip, gainAt }) {
  if (!srcBuffer || duration <= 0) return;
  const left = srcBuffer.getChannelData(0);
  const right = srcBuffer.numberOfChannels > 1 ? srcBuffer.getChannelData(1) : left;
  const volume = clip.volume ?? 1;
  const fadeIn = clip.fadeIn || 0;
  const fadeOut = clip.fadeOut || 0;
  const dur = clipTrimmedDuration(clip);
  const srcRate = srcBuffer.sampleRate;
  const n = Math.floor(duration * sampleRate);
  const outOff = Math.round(outStart * sampleRate);
  for (let i = 0; i < n; i++) {
    const oi = outOff + i;
    if (oi >= mix[0].length) break;
    const lt = srcLocalStart + i / sampleRate;
    const si = Math.floor((clip.sourceStart ?? 0) * srcRate + lt * srcRate);
    if (si < 0 || si >= left.length) continue;
    let g = volume * (gainAt ? gainAt(i / sampleRate) : 1);
    if (fadeIn > 0 && lt < fadeIn) g *= lt / fadeIn;
    if (fadeOut > 0 && dur > fadeOut && lt > dur - fadeOut) {
      g *= Math.max(0, (dur - lt) / fadeOut);
    }
    if (g === 0) continue;
    mix[0][oi] += left[si] * g;
    mix[1][oi] += right[si] * g;
  }
}

function buildAudioMix({ clips, segments, decodedAudio, totalDuration, sampleRate }) {
  const totalSamples = Math.ceil(totalDuration * sampleRate);
  const mix = [new Float32Array(totalSamples), new Float32Array(totalSamples)];
  const items = clips.map((clip) => ({ duration: clipTrimmedDuration(clip) }));
  for (const seg of segments) {
    if (seg.kind === 'body') {
      const clip = clips[seg.clipIndex];
      mixRegion(mix, decodedAudio[seg.clipIndex], {
        srcLocalStart: seg.localStart,
        outStart: seg.outStart,
        duration: seg.duration,
        sampleRate,
        clip,
        gainAt: null,
      });
    } else if (seg.type === 'crossfade') {
      const d = seg.duration;
      mixRegion(mix, decodedAudio[seg.aIndex], {
        srcLocalStart: items[seg.aIndex].duration - seg.aTake,
        outStart: seg.outStart,
        duration: seg.aTake,
        sampleRate,
        clip: clips[seg.aIndex],
        gainAt: (t) => 1 - t / d,
      });
      mixRegion(mix, decodedAudio[seg.bIndex], {
        srcLocalStart: 0,
        outStart: seg.outStart,
        duration: seg.bTake,
        sampleRate,
        clip: clips[seg.bIndex],
        gainAt: (t) => t / d,
      });
    } else {
      // dip: outgoing tail fades to black/silence, incoming head fades in.
      mixRegion(mix, decodedAudio[seg.aIndex], {
        srcLocalStart: items[seg.aIndex].duration - seg.aTake,
        outStart: seg.outStart,
        duration: seg.aTake,
        sampleRate,
        clip: clips[seg.aIndex],
        gainAt: (t) => 1 - t / seg.aTake,
      });
      mixRegion(mix, decodedAudio[seg.bIndex], {
        srcLocalStart: 0,
        outStart: seg.outStart + seg.aTake,
        duration: seg.bTake,
        sampleRate,
        clip: clips[seg.bIndex],
        gainAt: (t) => t / seg.bTake,
      });
    }
  }
  return mix;
}

async function encodeAudioMix({ mix, sampleRate, encoderChoice, muxer, onProgress }) {
  const encoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (e) => {
      throw e;
    },
  });
  encoder.configure(encoderChoice.config);
  const total = mix[0].length;
  const CHUNK = 2048;
  for (let off = 0; off < total; off += CHUNK) {
    const n = Math.min(CHUNK, total - off);
    const data = new ArrayBuffer(n * 4 * 2);
    const plane = new Float32Array(data);
    plane.set(mix[0].subarray(off, off + n), 0);
    plane.set(mix[1].subarray(off, off + n), n);
    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: n,
      numberOfChannels: 2,
      timestamp: Math.round((off / sampleRate) * 1e6),
      data,
    });
    encoder.encode(audioData);
    audioData.close();
    while (encoder.encodeQueueSize > 16) {
      await new Promise((r) => setTimeout(r, 5));
    }
    onProgress?.(off / total);
  }
  await encoder.flush();
  encoder.close();
}

// ─────────────────────────────────────────────
// The export itself.
// ─────────────────────────────────────────────

function parseBitrate(bitrate) {
  if (typeof bitrate === 'number' && bitrate > 0) return Math.round(bitrate);
  const m = /^([\d.]+)\s*([kKmM])?$/.exec(String(bitrate || ''));
  if (!m) return 5_000_000;
  const mult = m[2] ? (m[2].toLowerCase() === 'm' ? 1e6 : 1e3) : 1;
  return Math.round(parseFloat(m[1]) * mult);
}

function makeCanvas(width, height) {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

// Draw one clip frame into the scratch canvas: letterboxed onto
// black (mirroring the FFmpeg path's scale+pad), with the clip's
// own fade-to/from-black applied.
function drawClipFrame(ctx, frame, clip, localTime, width, height) {
  ctx.globalAlpha = 1;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, width, height);
  if (frame) {
    const fw = frame.displayWidth || frame.codedWidth;
    const fh = frame.displayHeight || frame.codedHeight;
    const scale = Math.min(width / fw, height / fh);
    const dw = Math.round(fw * scale);
    const dh = Math.round(fh * scale);
    ctx.drawImage(frame, Math.round((width - dw) / 2), Math.round((height - dh) / 2), dw, dh);
  }
  const alpha = clipFadeAlpha(clip, localTime);
  if (alpha > 0) {
    ctx.fillStyle = `rgba(0,0,0,${alpha})`;
    ctx.fillRect(0, 0, width, height);
  }
}

export async function exportWithWebCodecs({
  clips,
  settings = {},
  includeClipAudio = () => true,
  onProgress = null,
  onMessage = null,
  remuxAac = null,
}) {
  if (!webCodecsVideoEncodeLikelySafe()) {
    throw fallback('WebCodecs is not available in this browser');
  }
  const [widthStr, heightStr] = String(settings.resolution || '1920x1080').split('x');
  const width = Math.max(2, Math.round(Number(widthStr) / 2) * 2 || 1920);
  const height = Math.max(2, Math.round(Number(heightStr) / 2) * 2 || 1080);
  const fps = Number(settings.fps) || 30;
  const bitrate = parseBitrate(settings.bitrate);
  const sampleRate = 48000;

  const probe = await probeWebCodecsEncoders({ width, height, fps, bitrate, sampleRate });
  if (!probe.video) {
    const tried = probe.probes.filter((p) => p.kind === 'video').map((p) => p.codec).join(', ');
    throw fallback(`no WebCodecs video encoder supports ${width}x${height} H.264/VP9 here (probed: ${tried || 'none'})`);
  }
  const nativeAac = !!probe.audio;
  if (!nativeAac && typeof remuxAac !== 'function') {
    throw fallback('AAC audio encode is not available in this browser');
  }
  const audioLabel = nativeAac ? probe.audio.label : 'AAC-LC (FFmpeg.wasm remux)';
  onMessage?.(`Exporting with the WebCodecs prototype (${probe.video.label} + ${audioLabel})…`);

  const { segments, totalDuration } = buildRenderSegments(clips);
  if (!(totalDuration > 0)) throw fallback('the project timeline is empty');
  const totalFrames = Math.max(1, Math.round(totalDuration * fps));

  // Fetch every clip's bytes once: the demuxer and the audio
  // decoder both read them.
  const clipBytes = [];
  for (const clip of clips) {
    const data = await fetchFile(clip.file);
    clipBytes.push(data instanceof Uint8Array ? data : new Uint8Array(data));
  }

  // Build a frame source per clip (demux + decoder config). A clip
  // whose container or codec is outside the prototype's scope fails
  // the whole attempt here — explicitly, with the clip named.
  const sources = [];
  try {
    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i];
      const exact = clipBytes[i].buffer.slice(
        clipBytes[i].byteOffset,
        clipBytes[i].byteOffset + clipBytes[i].byteLength
      );
      const { file, info } = await demuxMp4(exact);
      const track = info.videoTracks?.[0];
      if (!track) throw fallback(`clip ${i + 1}${clip.name ? ` ("${clip.name}")` : ''} has no video track`);
      if (!/^(avc1|vp09|vp08)/.test(track.codec || '')) {
        throw fallback(
          `clip ${i + 1}${clip.name ? ` ("${clip.name}")` : ''} uses video codec ${track.codec || 'unknown'}, which the WebCodecs prototype cannot decode`
        );
      }
      const config = {
        codec: track.codec,
        codedWidth: track.video.width,
        codedHeight: track.video.height,
        optimizeForLatency: true,
      };
      const support = await VideoDecoder.isConfigSupported(config);
      if (!support.supported) {
        throw fallback(`this browser cannot decode ${track.codec} video (clip ${i + 1})`);
      }
      const description = decoderDescription(file, track.id);
      if (description) config.description = description;
      const samples = await extractSamples(file, track.id, track.nb_samples);
      sources.push(new ClipFrameSource(samples, track.timescale, config));
    }
  } catch (err) {
    for (const s of sources) s.close();
    throw err;
  }

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: { codec: probe.video.muxerCodec, width, height },
    ...(nativeAac
      ? { audio: { codec: probe.audio.muxerCodec, numberOfChannels: 2, sampleRate } }
      : {}),
    fastStart: 'in-memory',
    firstTimestampBehavior: 'cross-track-offset',
  });

  const videoEncoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (e) => {
      throw e;
    },
  });
  videoEncoder.configure({ ...probe.video.config, latencyMode: 'quality' });

  const canvas = makeCanvas(width, height);
  const ctx = canvas.getContext('2d');
  const scratch = makeCanvas(width, height);
  const scratchCtx = scratch.getContext('2d');
  const frameDurationUs = Math.round(1e6 / fps);

  try {
    let segIndex = 0;
    for (let f = 0; f < totalFrames; f++) {
      const t = f / fps;
      while (segIndex < segments.length - 1 && t >= segments[segIndex].outStart + segments[segIndex].duration) {
        segIndex++;
      }
      const seg = segments[segIndex];
      const local = t - seg.outStart;
      ctx.globalAlpha = 1;
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, width, height);
      if (seg.kind === 'body') {
        const clip = clips[seg.clipIndex];
        const lt = seg.localStart + local;
        const frame = await sources[seg.clipIndex].frameAt((clip.sourceStart ?? 0) + lt);
        drawClipFrame(ctx, frame, clip, lt, width, height);
      } else if (seg.type === 'crossfade') {
        const aClip = clips[seg.aIndex];
        const bClip = clips[seg.bIndex];
        const aLt = clipTrimmedDuration(aClip) - seg.aTake + local;
        const aFrame = await sources[seg.aIndex].frameAt((aClip.sourceStart ?? 0) + aLt);
        drawClipFrame(ctx, aFrame, aClip, aLt, width, height);
        const bFrame = await sources[seg.bIndex].frameAt((bClip.sourceStart ?? 0) + local);
        drawClipFrame(scratchCtx, bFrame, bClip, local, width, height);
        ctx.globalAlpha = Math.min(1, Math.max(0, local / seg.duration));
        ctx.drawImage(scratch, 0, 0);
        ctx.globalAlpha = 1;
      } else {
        // dip: first the outgoing tail fading out, then the
        // incoming head fading in — never both at once.
        if (local < seg.aTake) {
          const aClip = clips[seg.aIndex];
          const aLt = clipTrimmedDuration(aClip) - seg.aTake + local;
          const aFrame = await sources[seg.aIndex].frameAt((aClip.sourceStart ?? 0) + aLt);
          drawClipFrame(ctx, aFrame, aClip, aLt, width, height);
          ctx.fillStyle = `rgba(0,0,0,${local / seg.aTake})`;
          ctx.fillRect(0, 0, width, height);
        } else {
          const bClip = clips[seg.bIndex];
          const bLt = local - seg.aTake;
          const bFrame = await sources[seg.bIndex].frameAt((bClip.sourceStart ?? 0) + bLt);
          drawClipFrame(ctx, bFrame, bClip, bLt, width, height);
          ctx.fillStyle = `rgba(0,0,0,${1 - bLt / seg.bTake})`;
          ctx.fillRect(0, 0, width, height);
        }
      }
      const outFrame = new VideoFrame(canvas, {
        timestamp: f * frameDurationUs,
        duration: frameDurationUs,
      });
      videoEncoder.encode(outFrame, { keyFrame: f % (fps * 2) === 0 });
      outFrame.close();
      while (videoEncoder.encodeQueueSize > 8) {
        await new Promise((r) => setTimeout(r, 5));
      }
      if (f % 10 === 0) onProgress?.((f / totalFrames) * 0.85);
    }
    await videoEncoder.flush();
    videoEncoder.close();
    onProgress?.(0.85);
  } finally {
    for (const s of sources) s.close();
  }

  // Audio: decode + mix + encode.
  onMessage?.('Mixing audio (WebCodecs prototype)…');
  const decodedAudio = [];
  for (let i = 0; i < clips.length; i++) {
    decodedAudio.push(
      includeClipAudio(clips[i])
        ? await decodeClipAudio(clipBytes[i], sampleRate)
        : null
    );
  }
  const mix = buildAudioMix({ clips, segments, decodedAudio, totalDuration, sampleRate });
  if (nativeAac) {
    await encodeAudioMix({
      mix,
      sampleRate,
      encoderChoice: probe.audio,
      muxer,
      onProgress: (r) => onProgress?.(0.85 + r * 0.14),
    });
    muxer.finalize();
    onProgress?.(1);
    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    return {
      blob,
      videoCodec: probe.video.label,
      audioCodec: probe.audio.label,
      durationSeconds: totalDuration,
      probes: probe.probes,
    };
  }

  muxer.finalize();
  onProgress?.(0.9);
  onMessage?.('Encoding AAC audio with FFmpeg.wasm…');
  const wavBytes = mixToWav(mix, sampleRate);
  const remuxed = await remuxAac({
    videoMp4: new Uint8Array(target.buffer),
    wavBytes,
    sampleRate,
    durationSeconds: totalDuration,
  });
  onProgress?.(1);
  const blob = remuxed instanceof Blob
    ? remuxed
    : new Blob([remuxed], { type: 'video/mp4' });
  return {
    blob,
    videoCodec: probe.video.label,
    audioCodec: audioLabel,
    durationSeconds: totalDuration,
    probes: probe.probes,
  };
}
