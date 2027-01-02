import React, { useRef, useState, useEffect, useCallback, useMemo } from 'react';
import WaveSurfer from 'wavesurfer.js';
import MultiLayerTimeline from './MultiLayerTimeline.jsx';
import TransitionControls from './TransitionControls.jsx';
import PropertiesInspector from './PropertiesInspector.jsx';
import {
  useFFmpeg,
  getRecentFFmpegLogs,
  createProgressStages,
} from '../hooks/useFFmpeg.js';
import { useEditor } from '../contexts/EditorContext.jsx';
import { useTimeline } from '../contexts/TimelineContext.jsx';
import {
  VIDEO_LAYER_ID,
  AUDIO_LAYER_ID,
  clipTrimmedDuration,
  findClipAtTimeOnProject,
  findClipById,
  findLayerForClip,
  getOrderedVideoClips,
  getOrderedAudioClips,
  projectDuration,
  isAudioFile,
  isVideoFile,
} from '../utils/clipTimeline.js';
import {
  resolveDurationCommit,
  resolveStartCommit,
} from '../utils/clipTimingInput.js';
import { probeMediaDuration } from '../utils/mediaProbe.js';
import {
  applyBrandToVideo,
  brandSettingsAffectExport,
  buildFadeFilters,
} from '../utils/exportBranding.js';
import {
  buildEffectFilters,
  resolveClipGrade,
} from '../utils/videoEffects.js';
import { getLut, hasLut } from '../services/lutRegistry.js';
import {
  buildMixedCubeText,
  lutExportFileName,
} from '../utils/lut.js';
import { mixAudioTrackIntoVideo } from '../utils/exportAudioMix.js';
import {
  planBoundaryTransitions,
  renderBoundaryBodies,
  renderOneBoundaryTransition,
} from '../utils/exportTransitions.js';
import {
  filterExportAudioClips,
  shouldEncodeClipAudio,
} from '../utils/audioExportFilters.js';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts.js';
import { isWebCodecsExportEnabled } from '../utils/featureFlags.js';
import {
  planWebCodecsExport,
  exportWithWebCodecs,
  WebCodecsFallbackError,
} from '../utils/webcodecsExport.js';
import {
  buildClipPreview,
  generateWaveformPreview,
} from '../utils/clipThumbnails.js';
import { useSequencePlayback } from '../hooks/useSequencePlayback.js';
import {
  exportProjectFile,
  importProjectFile,
} from '../services/ProjectStorage.js';
import { wipeLocalEditorData } from '../services/sessionPrivacy.js';
import {
  collectMediaUrls,
  revokeAllLayerMedia,
  revokeClipMedia,
} from '../utils/mediaUrls.js';

// Integrated components
import AudioMixer from './AudioMixer.jsx';
import NodeGraphPanel from './NodeGraphPanel.jsx';
import ResourcesPanel from './ResourcesPanel.jsx';
import { createDefaultNodeGraph } from '../nodes/nodeGraphModel.js';
import PreviewCompositor from './PreviewCompositor.jsx';
import CropTool from './CropTool.jsx';
import ExportPresets from './ExportPresets.jsx';
import TextOverlay from './TextOverlay.jsx';
import {
  captureThumbnail,
  THUMBNAIL_FILENAME,
} from '../utils/thumbnailCapture.js';

const THUMB_TITLE_COLORS = [
  { name: 'White', value: '#ffffff' },
  { name: 'Yellow', value: '#ffd21f' },
  { name: 'Black', value: '#111111' },
  { name: 'ByteBot blue', value: '#35a7ff' },
  { name: 'Red', value: '#ef4444' },
  { name: 'Green', value: '#22c55e' },
];

function fmt(s) {
  if (s == null || isNaN(s)) return '0:00.0';

  const m = Math.floor(s / 60);
  const sec = (s % 60).toFixed(1).padStart(4, '0');

  return `${m}:${sec}`;
}

export default function VideoEditor() {
  const videoRef = useRef(null);
  const fileInputRef = useRef(null);
  const audioFileInputRef = useRef(null);
  const projectFileInputRef = useRef(null);
  const wavesurferRef = useRef(null);
  const wsReadyRef = useRef(false);
  const previewIsAudioRef = useRef(false);

  const [previewClipId, setPreviewClipId] = useState(null);
  const [message, setMessage] = useState('Ready. Add a video to get started.');
  // The most recent bin/timeline deletion, held for Undo: the clip
  // object, its layer, and its index there. Its object URL is NOT
  // revoked while it sits here — revoking is what made deletion
  // permanent. The expiry timer (or the next deletion) finalizes it.
  const [pendingRemoval, setPendingRemoval] = useState(null);
  const pendingRemovalRef = useRef(null);
  const pendingRemovalTimerRef = useRef(null);
  const [activeTab, setActiveTab] = useState('clips');
  const [exportOpen, setExportOpen] = useState(false);
  const [thumbnailOpen, setThumbnailOpen] = useState(false);
  const [thumbTitle, setThumbTitle] = useState('');
  const [thumbBrand, setThumbBrand] = useState(true);
  const [thumbTitleColor, setThumbTitleColor] = useState('#ffffff');
  const [thumbTitleStyle, setThumbTitleStyle] = useState('bold-sans');
  const [thumbTitleBold, setThumbTitleBold] = useState(true);
  const [thumbTitleSize, setThumbTitleSize] = useState(88);
  const [thumbTitlePosition, setThumbTitlePosition] = useState('bottom');
  const [thumbTitleBacking, setThumbTitleBacking] = useState(true);
  const [thumbTitleOutline, setThumbTitleOutline] = useState(true);
  const [thumbLogoPosition, setThumbLogoPosition] = useState('bottom-right');
  const [thumbLogoSize, setThumbLogoSize] = useState('medium');
  const [textOverlays, setTextOverlays] = useState([]);
  const [cropClip, setCropClip] = useState(null);
  const [cropImage, setCropImage] = useState(null);
  const [isExportingLocal, setIsExportingLocal] = useState(false);
  const [nodeGraph, setNodeGraph] = useState(() => createDefaultNodeGraph());
  const [nodeGraphOpen, setNodeGraphOpen] = useState(false);
  const [resourcesOpen, setResourcesOpen] = useState(false);

  const {
    ffmpeg,
    fetchFile,
    loaded,
    progress,
    load,
    terminate,
    beginProgressRun,
    setProgressStage,
    completeProgress,
    endProgressRun,
  } = useFFmpeg();

  // ffmpeg.exec has no built-in timeout: if the wasm worker stalls, an
  // export hangs at 0% forever with no error. Race every export encode
  // against a generous timeout; on timeout, kill the worker so the
  // failure surfaces and FFmpeg can be reloaded for the next attempt.
  //
  // ffmpeg.exec also RESOLVES with a non-zero exit code when a command
  // fails — it does not reject. Every export step must therefore check
  // the exit code itself: an unchecked failure sails on as if it had
  // succeeded, fallbacks keyed on `catch` never run, and the export
  // eventually dies reading a file that was never created, surfacing
  // only as "Export failed: undefined".
  // Stage timeouts scale with the amount of timeline the stage
  // processes: a flat cap starves long projects — on Dec 21, 2026 a
  // 140s export's full-length conversion stage blew a flat 240s in a
  // background-throttled tab and the export died at 84% — while a
  // genuine stall on a short stage should still surface quickly.
  // 4s of timeout per second of timeline, floored at 240s, capped
  // at 1800s.
  function stageTimeoutMs(seconds) {
    const s = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
    return Math.min(1800000, Math.max(240000, Math.round(s * 4000)));
  }

  async function execWithTimeout(args, timeoutMs, label) {
    let timer;
    let timeoutError = null;
    try {
      const exitCode = await Promise.race([
        ffmpeg.exec(args),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            // Build the timeout error BEFORE terminating the core:
            // terminate() makes the exec promise reject with
            // 'called FFmpeg.terminate()', and that rejection used
            // to win this race, so a timeout surfaced as a bare
            // terminate error with the stage and limit masked. The
            // stored error lets the catch below surface the real
            // timeout instead, whichever rejection arrives first.
            timeoutError = new Error(
              `${label} timed out after ${Math.round(timeoutMs / 1000)}s. ` +
                'The encoder stalled — please try again, or use a lower-resolution preset.'
            );
            terminate();
            reject(timeoutError);
          }, timeoutMs);
        }),
      ]);
      if (exitCode !== 0) {
        const logs = getRecentFFmpegLogs();
        throw new Error(
          `${label} failed (FFmpeg exit code ${exitCode}).` +
            (logs ? `\nLast FFmpeg output:\n${logs}` : '')
        );
      }
      return exitCode;
    } catch (err) {
      if (timeoutError) throw timeoutError;
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // A WebAssembly trap (e.g. "RuntimeError: memory access out of bounds")
  // corrupts the encoder core's heap: the instance can never run another
  // command, yet useFFmpeg's module-level coreLoaded flag stays true, so
  // load() silently no-ops and every later export dies at its first core
  // operation with the identical error — only a full page reload on a
  // fresh tab recovered. When an export fails with a trap, terminate the
  // core so the next attempt (Export or Preload FFmpeg) loads a genuinely
  // fresh one, and say so in the failure message.
  function isWasmTrapError(err) {
    const text = `${err?.name || ''}: ${err?.message || String(err)}`;
    return /RuntimeError|memory access out of bounds/i.test(text);
  }

  function handleExportFailure(err) {
    console.error(err);
    endProgressRun();
    if (isWasmTrapError(err)) {
      terminate();
      setMessage(
        `❌ Export failed: ${err?.message || String(err)} ` +
          'The encoder crashed and has been reset — please export again.'
      );
    } else {
      setMessage(`❌ Export failed: ${err?.message || String(err)}`);
    }
  }

  // Delete a file from the FFmpeg in-memory filesystem, ignoring errors
  // (the file may not exist). Export intermediates are large; leaving
  // them behind lets repeated attempts accumulate until the wasm memory
  // ceiling kills a later step.
  async function deleteExportFile(name) {
    try {
      await ffmpeg.deleteFile(name);
    } catch {
      // Not present — nothing to clean.
    }
  }

  // Verify an export stage actually produced its file. readFile on a
  // missing file rejects with a bridged error that carries no message,
  // which is how export failures used to surface as "undefined" — check
  // explicitly and throw an error that names the stage instead.
  async function assertExportFile(name, label) {
    let data = null;
    try {
      data = await ffmpeg.readFile(name);
    } catch {
      data = null;
    }
    if (!data || data.length === 0) {
      throw new Error(
        `${label} produced no output file (${name}). The step reported ` +
          'success but wrote nothing — please try the export again.'
      );
    }
  }
  const { registerActions, setFFmpegLoaded, brandSettings, setBrandSettings } = useEditor();
  const {
    layers,
    currentTime,
    selectedClip,
    selectedLayer,
    isPlaying,
    addClip,
    removeClip,
    updateClip,
    reorderClips,
    repositionClip,
    selectClip,
    setCurrentTime,
    setDuration,
    setPlaying,
    splitClip,
    duplicateClip,
    clearProject: clearTimeline,
    loadProject,
    duration,
  } = useTimeline();

  // Latest layers for the deletion-Undo timer: it fires seconds
  // after the render that scheduled it, and whether the removed
  // clip's URL is still in use must be judged against the layers as
  // they are then, not as they were at deletion time.
  const layersRef = useRef(layers);
  layersRef.current = layers;

  const videoClips = useMemo(
    () => getOrderedVideoClips(layers),
    [layers]
  );

  const audioClips = useMemo(
    () => getOrderedAudioClips(layers),
    [layers]
  );

  // Flat list of the project's video/image clips for the node graph's
  // Read nodes (audio clips can't be composited as pictures).
  const nodeMediaSources = useMemo(
    () =>
      layers.flatMap((layer) =>
        layer.clips
          .filter((clip) => clip.type === 'video' || clip.type === 'image')
          .map((clip) => ({
            id: clip.id,
            name: clip.name,
            type: clip.type,
            url: clip.url,
            file: clip.file,
            duration: clip.duration,
            thumbnail: clip.thumbnail,
          }))
      ),
    [layers]
  );


  const selectedVideoClip = useMemo(() => {
    if (!selectedClip) return null;
    const layer = findLayerForClip(layers, selectedClip);
    if (layer?.type !== 'video') return null;
    return layer.clips.find((c) => c.id === selectedClip) ?? null;
  }, [selectedClip, layers]);

  // The properties inspector serves the selected clip on ANY layer.
  // Its timing handlers are layer-agnostic (free layers reposition
  // exactly, the main track reorders), so an audio clip gets the same
  // Start / Duration fields; the inspector itself hides the video-only
  // grade sections for audio. Video-only panels (transitions,
  // resources) keep using selectedVideoClip above, unchanged.
  const selectedInspectorClip = useMemo(() => {
    if (!selectedClip) return null;
    return findClipById(layers, selectedClip)?.clip ?? null;
  }, [selectedClip, layers]);

  const hasContent = videoClips.length > 0 || audioClips.length > 0;

  const updateClipById = useCallback(
    (clipId, updates) => {
      const layer = findLayerForClip(layers, clipId);
      if (!layer) return;
      updateClip(layer.id, clipId, updates);
    },
    [layers, updateClip]
  );

  const previewVideoClip = useMemo(() => {
    if (previewClipId) {
      return videoClips.find((c) => c.id === previewClipId) ?? null;
    }
    if (selectedClip && videoClips.some((c) => c.id === selectedClip)) {
      return videoClips.find((c) => c.id === selectedClip) ?? null;
    }
    return null;
  }, [previewClipId, selectedClip, videoClips]);

  const previewIsAudio = useMemo(
    () =>
      Boolean(
        previewClipId && audioClips.some((c) => c.id === previewClipId)
      ),
    [previewClipId, audioClips]
  );

  useEffect(() => {
    setDuration(Math.max(projectDuration(layers), 60));
  }, [layers, setDuration]);

  // ─────────────────────────────────────────────
  // WaveSurfer Init
  // ─────────────────────────────────────────────
  useEffect(() => {
    wavesurferRef.current = WaveSurfer.create({
      container: '#waveform',
      waveColor: '#0ea5a4',
      progressColor: '#3b82f6',
      height: 80,
      interact: true,
    });

    return () => {
      wavesurferRef.current?.destroy();
    };
  }, []);

  // ─────────────────────────────────────────────
  // RAF timeline sync (sequence position when previewing)
  // ─────────────────────────────────────────────
  useEffect(() => {
    let frame;

    const updateTime = () => {
      const video = videoRef.current;

      if (previewClipId) {
        const found = findClipById(layers, previewClipId);

        if (found?.clip.type === 'audio' && wavesurferRef.current && wsReadyRef.current) {
          const { clip } = found;
          const wsTime = wavesurferRef.current.getCurrentTime();
          setCurrentTime(
            (clip.timelineStart ?? 0) +
              Math.max(0, wsTime - (clip.sourceStart ?? 0))
          );
        } else if (video && found?.clip.type !== 'audio') {
          const { clip } = found;
          setCurrentTime(
            (clip.timelineStart ?? 0) +
              Math.max(0, (video.currentTime || 0) - (clip.sourceStart ?? 0))
          );
        }
      }

      frame = requestAnimationFrame(updateTime);
    };

    frame = requestAnimationFrame(updateTime);

    return () => cancelAnimationFrame(frame);
  }, [layers, previewClipId, setCurrentTime]);

  // ─────────────────────────────────────────────
  // Video event listeners
  // ─────────────────────────────────────────────
  useEffect(() => {
    const video = videoRef.current;

    if (!video) return;

    const onTimeUpdate = () => {
      const ws = wavesurferRef.current;

      if (
        ws &&
        wsReadyRef.current &&
        video.duration > 0
      ) {
        const target = video.currentTime / video.duration;
        const current = ws.getCurrentTime() / video.duration;

        if (Math.abs(target - current) > 0.01) {
          ws.seekTo(target);
        }
      }
    };

    video.addEventListener('timeupdate', onTimeUpdate);

    return () => {
      video.removeEventListener('timeupdate', onTimeUpdate);
    };
  }, []);

  // ─────────────────────────────────────────────
  // Timeline handlers
  // ─────────────────────────────────────────────
  const handleTimelineSeek = useCallback(
    (newTime) => {
      const hit = findClipAtTimeOnProject(layers, newTime);

      if (!hit?.clip) return;

      setCurrentTime(newTime);
      selectClip(hit.clip.id, hit.layerId);
      previewClip(hit.clip, hit.clip.id, hit.layerId);

      const mediaTime = (hit.clip.sourceStart ?? 0) + hit.localTime;

      if (hit.clip.type === 'audio') {
        wavesurferRef.current?.setTime(mediaTime);
      } else if (videoRef.current) {
        videoRef.current.currentTime = mediaTime;
      }
    },
    [layers, selectClip, setCurrentTime]
  );

  const handleClipSelect = useCallback(
    (clipId, layerId) => {
      const found = findClipById(layers, clipId);
      if (found) {
        selectClip(clipId, layerId);
        previewClip(found.clip, clipId, layerId);
      }
    },
    [layers, selectClip]
  );

  const handleFadeChange = useCallback(
    (clipId, field, value) => {
      updateClipById(clipId, { [field]: value });
    },
    [updateClipById]
  );

  const handleEffectChange = useCallback(
    (clipId, field, value) => {
      updateClipById(clipId, { [field]: value });
    },
    [updateClipById]
  );

  // Numeric Start from the inspector: the same state paths a timeline
  // drag commits — REPOSITION_CLIP on free layers (exact value, clamp
  // at 0), REORDER_CLIPS on the packed main track (nearest place in
  // the sequence). resolveStartCommit decides which, and how far.
  const handleClipStartChange = useCallback(
    (clipId, targetSeconds) => {
      const layer = findLayerForClip(layers, clipId);
      const clip = layer?.clips.find((c) => c.id === clipId);
      if (!layer || !clip) return;
      const commit = resolveStartCommit({
        layerId: layer.id,
        clips: layer.clips,
        clipId,
        targetStart: targetSeconds,
      });
      if (!commit) return;
      if (commit.kind === 'reposition') {
        if ((clip.timelineStart ?? 0) !== commit.timelineStart) {
          repositionClip(layer.id, clipId, commit.timelineStart);
        }
      } else if (commit.toIndex !== commit.fromIndex) {
        reorderClips(layer.id, commit.fromIndex, commit.toIndex);
      }
    },
    [layers, repositionClip, reorderClips]
  );

  // Numeric Duration from the inspector: the same update the
  // timeline's right resize handle commits (a sourceEnd move, clamped
  // to the source media with a 0.1s floor).
  const handleClipDurationChange = useCallback(
    (clipId, targetSeconds) => {
      const layer = findLayerForClip(layers, clipId);
      const clip = layer?.clips.find((c) => c.id === clipId);
      if (!layer || !clip) return;
      const commit = resolveDurationCommit(clip, targetSeconds);
      if (!commit) return;
      const currentEnd = clip.sourceEnd ?? clip.end ?? clip.duration ?? 0;
      if (commit.sourceEnd !== currentEnd) {
        updateClip(layer.id, clipId, { sourceEnd: commit.sourceEnd });
      }
    },
    [layers, updateClip]
  );

  const handleTransitionChange = useCallback(
    (clipId, patch) => {
      const layer = findLayerForClip(layers, clipId);
      const clip = layer?.clips.find((c) => c.id === clipId);
      updateClipById(clipId, {
        transitionIn: {
          type: 'none',
          duration: 0.5,
          ...(clip?.transitionIn ?? {}),
          ...patch,
        },
      });
    },
    [layers, updateClipById]
  );

  const {
    handlePlayToggle,
    stopSequence,
    exitSequenceMode,
  } = useSequencePlayback({
    videoRef,
    wavesurferRef,
    wsReadyRef,
    layers,
    videoClips,
    audioClips,
    currentTime,
    previewClipId,
    setPreviewClipId,
    setCurrentTime,
    setPlaying,
    selectClip,
    previewIsAudioRef,
  });

  const backfillClipPreviews = useCallback(
    async (loadedLayers) => {
      for (const layer of loadedLayers) {
        for (const clip of layer.clips) {
          if (!clip.url) continue;

          const needsVideoThumb =
            clip.type === 'video' && !clip.thumbnail;
          const needsAudioWave =
            clip.type === 'audio' && !clip.waveform?.length;

          if (!needsVideoThumb && !needsAudioWave) continue;

          const preview = await buildClipPreview(
            clip.url,
            clip.type,
            clip.sourceStart ?? 0
          );

          const updates = {};
          if (needsVideoThumb && preview.thumbnail) {
            updates.thumbnail = preview.thumbnail;
          }
          if (needsAudioWave && preview.waveform) {
            updates.waveform = preview.waveform;
          }

          if (Object.keys(updates).length) {
            updateClip(layer.id, clip.id, updates);
          }
        }
      }
    },
    [updateClip]
  );

  const applyLoadedProject = useCallback(
    (project, statusMessage) => {
      loadProject({
        layers: project.layers,
        currentTime: 0,
        duration: Math.max(projectDuration(project.layers), 60),
      });
      setTextOverlays(project.textOverlays ?? []);
      setBrandSettings(project.brandSettings ?? null);
      setNodeGraph(project.nodeGraph ?? createDefaultNodeGraph());
      setPreviewClipId(null);
      previewIsAudioRef.current = false;
      setMessage(statusMessage);

      if (videoRef.current) {
        videoRef.current.pause();
        videoRef.current.removeAttribute('src');
        videoRef.current.load();
      }
      wavesurferRef.current?.empty();
      wsReadyRef.current = false;

      backfillClipPreviews(project.layers);
    },
    [loadProject, setBrandSettings, backfillClipPreviews]
  );

  const saveProject = useCallback(async () => {
    try {
      await exportProjectFile({ layers, textOverlays, brandSettings, nodeGraph });
      setMessage('💾 Project file saved to your downloads. Nothing was stored on this site.');
    } catch (err) {
      console.error(err);
      setMessage(`❌ Save failed: ${err.message}`);
    }
  }, [layers, textOverlays, brandSettings, nodeGraph]);

  const downloadProject = saveProject;

  const handleImportProject = useCallback(
    async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;

      try {
        const project = await importProjectFile(file);
        applyLoadedProject(project, `📂 Loaded project: ${file.name}`);
      } catch (err) {
        console.error(err);
        setMessage(`❌ Import failed: ${err.message}`);
      }

      e.target.value = '';
    },
    [applyLoadedProject]
  );

  const clearProject = useCallback(async () => {
    stopSequence();
    revokeAllLayerMedia(layers);
    clearTimeline();
    setTextOverlays([]);
    setBrandSettings(null);
    setNodeGraph(createDefaultNodeGraph());
    setPreviewClipId(null);
    previewIsAudioRef.current = false;
    setMessage('Session cleared. Nothing remains in this browser for the next visitor.');

    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
    }

    wavesurferRef.current?.empty();
    wsReadyRef.current = false;

    try {
      await wipeLocalEditorData();
    } catch (err) {
      console.error(err);
    }
  }, [clearTimeline, layers, setBrandSettings, stopSequence]);

  useEffect(() => {
    const onBeforeUnload = (event) => {
      if (!hasContent && textOverlays.length === 0 && !brandSettings) return;
      event.preventDefault();
      event.returnValue = '';
    };

    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [brandSettings, hasContent, textOverlays.length]);

  useEffect(() => {
    setFFmpegLoaded(loaded);
  }, [loaded, setFFmpegLoaded]);

  // Clear the deletion-Undo timer on unmount so it cannot fire into
  // an unmounted editor.
  useEffect(() => {
    return () => {
      if (pendingRemovalTimerRef.current) {
        clearTimeout(pendingRemovalTimerRef.current);
        pendingRemovalTimerRef.current = null;
      }
    };
  }, []);


  const importMediaFiles = useCallback(
    async (files, layerId, type) => {
      const isVideo = type === 'video';
      let added = 0;
      const failedNames = [];

      for (const f of files) {
        // One unreadable file must not take the rest of the batch
        // down with it, and a partial import must say so — previously
        // a stall or throw mid-batch left the remaining files missing
        // with no message at all.
        try {
          // A failed read must surface as a failed file, never as a
          // zero-length clip: the duration probe resolves null when
          // it cannot read the file (in a batch, some files' metadata
          // loads fail under the media stack's load and used to come
          // back as duration 0), and a zero-byte file has nothing to
          // read at all. Both land in failedNames, which every caller
          // reports by name.
          if (f.size === 0) {
            failedNames.push(f.name);
            continue;
          }
          const url = URL.createObjectURL(f);
          const clipDuration = await probeMediaDuration(url, isVideo);
          if (clipDuration == null) {
            URL.revokeObjectURL(url);
            failedNames.push(f.name);
            continue;
          }
          const preview = await buildClipPreview(url, type, 0);

          addClip(layerId, {
            id: crypto.randomUUID(),
            file: f,
            name: f.name,
            url,
            type,
            duration: clipDuration,
            sourceStart: 0,
            sourceEnd: clipDuration,
            fadeIn: 0,
            fadeOut: 0,
            volume: 1,
            muted: false,
            thumbnail: preview.thumbnail,
            waveform: preview.waveform,
          });
          added += 1;
        } catch (err) {
          console.error(err);
          failedNames.push(f.name);
        }
      }

      return { added, failedNames };
    },
    [addClip]
  );

  const handleTimelineImport = useCallback(
    async (files, layerId, layerType) => {
      const list = Array.from(files);
      const filtered = list.filter(
        layerType === 'audio' ? isAudioFile : isVideoFile
      );

      if (!filtered.length) {
        setMessage(
          layerType === 'audio'
            ? 'Drop audio files (MP3, WAV, etc.) on an audio track.'
            : 'Drop video files (MP4, WebM, etc.) on a video track.'
        );
        return;
      }

      const { added, failedNames } = await importMediaFiles(
        filtered,
        layerId,
        layerType
      );
      setMessage(
        failedNames.length
          ? `Added ${added} of ${filtered.length} ${layerType} clip(s) — couldn't read: ${failedNames.join(', ')}`
          : `✅ Added ${added} ${layerType} clip(s) to timeline`
      );
    },
    [importMediaFiles]
  );

  // Resources shelf "Add to timeline": the same import path the file
  // pickers use — overlays land on the video layer, sounds on the audio
  // layer, as ordinary clips.
  const handleShelfAddMedia = useCallback(
    async (files, type) => {
      await importMediaFiles(
        files,
        type === 'audio' ? AUDIO_LAYER_ID : VIDEO_LAYER_ID,
        type
      );
    },
    [importMediaFiles]
  );

  function handleFiles(e) {
    const files = Array.from(e.target.files).filter(isVideoFile);
    e.target.value = '';
    importMediaFiles(files, VIDEO_LAYER_ID, 'video').then(
      ({ added, failedNames }) => {
        setMessage(
          failedNames.length
            ? `Added ${added} of ${files.length} video clip(s) — couldn't read: ${failedNames.join(', ')}`
            : `✅ Added ${added} video clip(s) to timeline`
        );
      }
    );
  }

  function handleAudioFiles(e) {
    const files = Array.from(e.target.files).filter(isAudioFile);
    e.target.value = '';
    importMediaFiles(files, AUDIO_LAYER_ID, 'audio').then(
      ({ added, failedNames }) => {
        setMessage(
          failedNames.length
            ? `Added ${added} of ${files.length} audio clip(s) — couldn't read: ${failedNames.join(', ')}`
            : `✅ Added ${added} audio clip(s) to timeline`
        );
      }
    );
  }

  const setClipRangeById = useCallback(
    (clipId, sourceStart, sourceEnd) => {
      updateClipById(clipId, {
        sourceStart: Number(sourceStart),
        sourceEnd: sourceEnd === null ? null : Number(sourceEnd),
      });
    },
    [updateClipById]
  );

  const handleOpenCrop = useCallback((clip) => {
    const video = videoRef.current;
    if (!video) return;

    // Capture current frame from the video
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 640;
    canvas.height = video.videoHeight || 360;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    try {
      const dataUrl = canvas.toDataURL('image/jpeg');
      setCropImage(dataUrl);
      setCropClip(clip);
    } catch (e) {
      console.error('Failed to capture frame for crop:', e);
      alert('Failed to capture frame. Please make sure the video is loaded and playing.');
    }
  }, []);

  const handleCropComplete = useCallback((cropData) => {
    if (cropClip) {
      updateClipById(cropClip.id, { crop: cropData.croppedAreaPixels });
      setMessage(`Applied crop to "${cropClip.name}"`);
    }
    setCropClip(null);
    setCropImage(null);
  }, [cropClip, updateClipById]);

  const audioTracksForMixer = useMemo(() => {
    return [
      ...videoClips.map((c) => ({
        id: c.id,
        name: c.name,
        type: 'Video Audio',
        url: c.url,
        volume: c.volume ?? 1,
        muted: c.muted ?? false,
        solo: c.solo ?? false,
      })),
      ...audioClips.map((c) => ({
        id: c.id,
        name: c.name,
        type: 'Audio Track',
        url: c.url,
        volume: c.volume ?? 1,
        muted: c.muted ?? false,
        solo: c.solo ?? false,
      })),
    ];
  }, [videoClips, audioClips]);

  const handleVolumeChange = useCallback(
    (id, volume) => {
      updateClipById(id, { volume });
    },
    [updateClipById]
  );

  const handleMuteToggle = useCallback(
    (id) => {
      const found = findClipById(layers, id);
      if (found) {
        updateClipById(id, { muted: !found.clip.muted });
      }
    },
    [layers, updateClipById]
  );

  const handleSoloToggle = useCallback(
    (id) => {
      const found = findClipById(layers, id);
      if (found) {
        updateClipById(id, { solo: !found.clip.solo });
      }
    },
    [layers, updateClipById]
  );

  const handleMuteAll = useCallback(() => {
    layers.forEach((layer) => {
      layer.clips.forEach((clip) => {
        updateClip(layer.id, clip.id, { muted: true });
      });
    });
  }, [layers, updateClip]);

  const handleSoloNone = useCallback(() => {
    layers.forEach((layer) => {
      layer.clips.forEach((clip) => {
        updateClip(layer.id, clip.id, { solo: false });
      });
    });
  }, [layers, updateClip]);

  const [isRecording, setIsRecording] = useState(false);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);

  const handleRecordVoice = useCallback(() => {
    if (isRecording) {
      mediaRecorderRef.current?.stop();
      setIsRecording(false);
      setMessage('Processing voice recording…');
    } else {
      navigator.mediaDevices.getUserMedia({ audio: true })
        .then(stream => {
          audioChunksRef.current = [];
          const mediaRecorder = new MediaRecorder(stream);
          mediaRecorderRef.current = mediaRecorder;
          mediaRecorder.ondataavailable = e => {
            if (e.data.size > 0) audioChunksRef.current.push(e.data);
          };
          mediaRecorder.onstop = () => {
            const blob = new Blob(audioChunksRef.current, { type: 'audio/webm' });
            const file = new File([blob], `voiceover-${Date.now()}.webm`, { type: 'audio/webm' });
            const url = URL.createObjectURL(file);
            
            const audioHelper = document.createElement('audio');
            audioHelper.src = url;
            audioHelper.onloadedmetadata = async () => {
              const clipId = crypto.randomUUID();
              const waveform = await generateWaveformPreview(url);

              addClip(AUDIO_LAYER_ID, {
                id: clipId,
                file,
                name: `Voiceover (${fmt(audioHelper.duration)})`,
                url,
                type: 'audio',
                duration: audioHelper.duration,
                sourceStart: 0,
                sourceEnd: audioHelper.duration,
                fadeIn: 0,
                fadeOut: 0,
                volume: 1,
                muted: false,
                waveform,
              });
              setMessage('🎤 Voiceover added to audio track!');
            };
            stream.getTracks().forEach(t => t.stop());
          };
          mediaRecorder.start();
          setIsRecording(true);
          setMessage('🎙️ Recording voice… click "Record Voice" again to stop.');
        })
        .catch(err => {
          console.error('Failed to start recording:', err);
          alert('Microphone access is required to record voiceovers.');
        });
    }
  }, [isRecording, addClip]);

  const handleTextAdd = useCallback((newText) => {
    setTextOverlays(prev => [...prev, newText]);
    setMessage('📝 Text overlay added!');
  }, []);

  const handleTextUpdate = useCallback((id, updates) => {
    setTextOverlays(prev => prev.map(t => t.id === id ? { ...t, ...updates } : t));
    setMessage('📝 Text overlay updated!');
  }, []);

  const handleTextRemove = useCallback((id) => {
    setTextOverlays(prev => prev.filter(t => t.id !== id));
    setMessage('🗑️ Text overlay removed.');
  }, []);

  // Finalize the held deletion, if any: revoke the removed clip's
  // object URL unless a surviving clip still uses it (a duplicate
  // shares the same URL), and clear the Undo slot. Runs when the
  // Undo window expires and when a new deletion supersedes the held
  // one — a deletion is only permanent from this point.
  const finalizePendingRemoval = useCallback(() => {
    if (pendingRemovalTimerRef.current) {
      clearTimeout(pendingRemovalTimerRef.current);
      pendingRemovalTimerRef.current = null;
    }
    const pending = pendingRemovalRef.current;
    pendingRemovalRef.current = null;
    setPendingRemoval(null);
    if (!pending) return;
    revokeClipMedia(pending.clip, collectMediaUrls(layersRef.current));
  }, []);

  const undoPendingRemoval = useCallback(() => {
    if (pendingRemovalTimerRef.current) {
      clearTimeout(pendingRemovalTimerRef.current);
      pendingRemovalTimerRef.current = null;
    }
    const pending = pendingRemovalRef.current;
    pendingRemovalRef.current = null;
    setPendingRemoval(null);
    if (!pending) return;

    const { clip, layerId, index } = pending;
    const layer = layersRef.current.find((l) => l.id === layerId);
    if (!layer) return;
    if (layer.locked) {
      setMessage(`Couldn't restore "${clip.name}" — its track is locked.`);
      return;
    }

    // ADD_CLIP appends (and, on the main track, packs in array
    // order), so position is restored explicitly afterwards: a
    // reorder on the packed main track, a reposition on free layers.
    // Both are the same state paths a timeline drag commits.
    addClip(layerId, clip);
    if (layerId === VIDEO_LAYER_ID) {
      const fromIndex = layer.clips.length;
      const toIndex = Math.min(index, layer.clips.length);
      if (fromIndex !== toIndex) {
        reorderClips(layerId, fromIndex, toIndex);
      }
    } else {
      repositionClip(layerId, clip.id, clip.timelineStart ?? 0);
    }
    selectClip(clip.id, layerId);
    setMessage(`↩️ Restored "${clip.name}".`);
  }, [addClip, reorderClips, repositionClip, selectClip]);

  const removeClipById = useCallback(
    (clipId) => {
      const found = findClipById(layers, clipId);
      if (!found) return;

      // A new deletion finalizes the one still held for Undo.
      finalizePendingRemoval();

      const layer = layers.find((l) => l.id === found.layerId);
      const index = layer
        ? layer.clips.findIndex((c) => c.id === clipId)
        : -1;

      // Hold the clip for Undo instead of revoking its URL here:
      // the revoke was the point of no return. The clip object keeps
      // its File and URL, so restoring it is exact.
      const pending = { clip: found.clip, layerId: found.layerId, index };
      pendingRemovalRef.current = pending;
      setPendingRemoval(pending);
      pendingRemovalTimerRef.current = setTimeout(
        finalizePendingRemoval,
        10000
      );

      removeClip(found.layerId, clipId);
      if (previewClipId === clipId) {
        setPreviewClipId(null);
        previewIsAudioRef.current = false;
      }
      setMessage(`🗑️ Removed "${found.clip.name}".`);
    },
    [layers, removeClip, previewClipId, finalizePendingRemoval]
  );

  function previewClip(clip, clipId, layerId) {
    exitSequenceMode();
    setPlaying(false);

    if (clipId != null && layerId) {
      setPreviewClipId(clipId);
      selectClip(clipId, layerId);
    }

    const isAudio = clip.type === 'audio';
    previewIsAudioRef.current = isAudio;
    wsReadyRef.current = false;

    const video = videoRef.current;

    if (isAudio) {
      video?.pause();
      wavesurferRef.current?.load(clip.url);
      wavesurferRef.current?.once('ready', () => {
        wsReadyRef.current = true;
        wavesurferRef.current?.setTime(clip.sourceStart ?? 0);
        wavesurferRef.current?.play();
      });
      return;
    }

    if (!video) return;

    video.src = clip.url;
    video.currentTime = clip.sourceStart ?? 0;

    wavesurferRef.current?.load(clip.url);
    wavesurferRef.current?.once('ready', () => {
      wsReadyRef.current = true;
    });

    video.play();
  }

  // ─────────────────────────────────────────────
  // Download helper
  // ─────────────────────────────────────────────
  function triggerDownload(data, filename, mime) {
    const blob = new Blob([data.buffer], { type: mime });

    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = filename;

    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);

    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }

  // ─────────────────────────────────────────────
  // Save Thumbnail: capture the preview frame at the playhead (grade,
  // crop, visible text overlays), plus an optional title line and the
  // Brand Kit logo, as a 1280×720 JPEG. No export run needed.
  // ─────────────────────────────────────────────
  async function handleSaveThumbnail() {
    const video = videoRef.current;
    if (!video || !previewVideoClip || previewIsAudio) {
      setMessage(
        '📸 Load a video clip and park the playhead on the frame you want first.'
      );
      return;
    }

    try {
      const blob = await captureThumbnail({
        video,
        clip: previewVideoClip,
        brandSettings,
        textOverlays,
        currentTime,
        title: thumbTitle,
        includeBrandLogo: thumbBrand,
        titleColor: thumbTitleColor,
        titleFontStyle: thumbTitleStyle,
        titleBold: thumbTitleBold,
        titleSize: thumbTitleSize,
        titlePosition: thumbTitlePosition,
        titleBacking: thumbTitleBacking,
        titleOutline: thumbTitleOutline,
        logoPosition: thumbLogoPosition,
        logoSize: thumbLogoSize,
      });
      if (!blob) {
        setMessage(
          '📸 Could not capture the current frame — make sure the video is loaded.'
        );
        return;
      }
      const data = await blob.arrayBuffer();
      triggerDownload(new Uint8Array(data), THUMBNAIL_FILENAME, 'image/jpeg');
      setMessage(`📸 Thumbnail saved (${THUMBNAIL_FILENAME}, 1280×720).`);
    } catch (e) {
      console.error('Failed to save thumbnail:', e);
      setMessage('📸 Thumbnail capture failed — see console for details.');
    }
  }

  // ─────────────────────────────────────────────
  // Export Video with Settings, Presets, and Overlays
  // ─────────────────────────────────────────────
  // WebCodecs export prototype — attempted only when the
  // 'webcodecs-export' feature flag is on (OFF by default; see
  // utils/featureFlags.js). Returns true when the export completed
  // through the WebCodecs path. Every other outcome — the project or
  // the browser is outside the prototype's scope, or the path fails
  // mid-run — is an EXPLICIT fallback: the reason is logged and
  // shown, and exportVideo continues with the standard FFmpeg.wasm
  // pipeline. Nothing about the fallback is silent.
  async function attemptWebCodecsExport(prototypeSettings) {
    const plan = planWebCodecsExport({
      clips: videoClips,
      settings: prototypeSettings,
      textOverlays,
      brandSettings,
      audioClips,
    });
    if (!plan.ok) {
      console.warn(
        `[webcodecs-export] Not used: ${plan.reason} — falling back to the standard export.`
      );
      setMessage(
        `WebCodecs export not used (${plan.reason}) — using the standard export instead.`
      );
      return false;
    }
    try {
      beginProgressRun();
      const result = await exportWithWebCodecs({
        clips: videoClips,
        settings: prototypeSettings,
        includeClipAudio: (clip) => shouldEncodeClipAudio(clip, layers),
        remuxAac: async ({ videoMp4, wavBytes }) => {
          await load();
          try {
            await ffmpeg.writeFile('wc-video.mp4', new Uint8Array(videoMp4));
            await ffmpeg.writeFile('wc-audio.wav', new Uint8Array(wavBytes));
            await execWithTimeout(
              [
                '-i', 'wc-video.mp4',
                '-i', 'wc-audio.wav',
                '-c:v', 'copy',
                '-c:a', 'aac',
                '-b:a', '128k',
                '-ac', '2',
                '-ar', '48000',
                '-shortest',
                '-movflags', '+faststart',
                'wc-out.mp4',
              ],
              stageTimeoutMs(videoClips.reduce((n, clip) => n + (clip.duration || 0), 0)),
              'AAC remux'
            );
            return new Uint8Array(await ffmpeg.readFile('wc-out.mp4'));
          } finally {
            await deleteExportFile('wc-video.mp4');
            await deleteExportFile('wc-audio.wav');
            await deleteExportFile('wc-out.mp4');
          }
        },
        onProgress: (ratio) => {
          // The shared progress model advances by stage windows; a
          // zero-span window at the current percentage moves the bar
          // to exactly that point, and the run's high-water mark
          // keeps it monotonic.
          setProgressStage(Math.min(99, Math.round(ratio * 100)), 0);
        },
        onMessage: setMessage,
      });
      const data = new Uint8Array(await result.blob.arrayBuffer());
      triggerDownload(data, 'kinetic-project.mp4', 'video/mp4');
      completeProgress();
      setMessage(
        'Your downloads are ready! ' +
          `(WebCodecs prototype export — ${result.videoCodec} video, ${result.audioCodec} audio.)`
      );
      return true;
    } catch (err) {
      endProgressRun();
      const reason =
        err instanceof WebCodecsFallbackError
          ? err.reason
          : `it failed (${err?.message || err})`;
      console.warn(
        `[webcodecs-export] Falling back to the standard export: ${reason}`,
        err
      );
      setMessage(
        `WebCodecs export not used (${reason}) — using the standard export instead.`
      );
      return false;
    }
  }

  async function exportVideo(settings = {}) {
    if (videoClips.length === 0) {
      alert('Add at least one clip first.');
      return;
    }

    // LUT preflight: a clip graded with a LUT that isn't loaded in this
    // session (e.g. a reopened project — LUT data is session-held) must
    // stop the export here, never render silently without its LUT.
    for (const clip of videoClips) {
      const grade = resolveClipGrade(clip);
      if (grade.lutId && !hasLut(grade.lutId)) {
        setMessage(
          `Export stopped: the LUT "${grade.lutName || 'Untitled LUT'}" on ` +
            `clip "${clip.name || 'Untitled clip'}" isn't loaded in this ` +
            'session. Re-import it from the clip\'s grade settings, then ' +
            'export again.'
        );
        return;
      }
    }

    const {
      format = 'mp4',
      resolution = '1920x1080',
      bitrate = '5M',
      fps = 30,
      gifFps = 10,
      gifDuration = 5
    } = settings;

    setIsExportingLocal(true);

    try {
      // WebCodecs prototype (feature-flagged, off by default): with
      // the flag on, try the fast path first. A completed WebCodecs
      // export ends here; anything else falls through to the
      // standard FFmpeg.wasm pipeline below, with the reason logged
      // and shown by attemptWebCodecsExport.
      if (format === 'mp4' && isWebCodecsExportEnabled()) {
        const done = await attemptWebCodecsExport({
          format,
          resolution,
          bitrate,
          fps,
        });
        if (done) return;
      }

      setMessage('Loading FFmpeg…');
      await load();

      // Clear intermediates left behind by any earlier export attempt in
      // this session — they accumulate in the in-memory filesystem and
      // eat into the wasm memory available to this attempt.
      for (let i = 0; i < 64; i++) {
        await deleteExportFile(`in${i}.mp4`);
        await deleteExportFile(`seg${i}.mp4`);
      }
      for (const stale of [
        'concat.txt',
        'output.mp4',
        'output_text.mp4',
        'branded-output.mp4',
        `output_final.${format}`,
      ]) {
        await deleteExportFile(stale);
      }

      // Write the LUT files the export chain references (buildEffectFilters
      // names them via lutExportFileName, so the two can't disagree). At
      // full intensity the registry's original file goes in verbatim; a
      // partial intensity writes the mix-baked copy — sampling that LUT
      // renders exactly the blend the preview shows (see lut.js).
      const lutFiles = new Map();
      for (const clip of videoClips) {
        const grade = resolveClipGrade(clip);
        if (!grade.lutId) continue;
        const fileName = lutExportFileName(grade.lutId, grade.lutMix);
        if (lutFiles.has(fileName)) continue;
        const entry = getLut(grade.lutId);
        lutFiles.set(
          fileName,
          grade.lutMix >= 1
            ? entry.cubeText
            : buildMixedCubeText(entry.parsed, grade.lutMix)
        );
      }
      for (const [fileName, text] of lutFiles) {
        await ffmpeg.writeFile(fileName, text);
      }

      // Boundary-transition plan, computed up front (it is a pure
      // function of the clips) because the progress plan below needs
      // to know whether the transition phase will run at all.
      const transitionItems = videoClips.map((clip) => ({
        duration:
          (clip.sourceEnd ?? clip.duration ?? 0) - (clip.sourceStart ?? 0),
        transitionIn: clip.transitionIn,
      }));
      const transitionPlan = planBoundaryTransitions(transitionItems);

      // Overall-progress plan. The core reports progress per exec,
      // so without a model the displayed percentage restarts at 0
      // for every stage — a 28-clip export's bar hit 100% once per
      // clip encode and again per post-join stage. Enumerate the
      // stages this run will actually execute, in execution order,
      // and give each its slice of one 0..100 (see useFFmpeg).
      // Weights: an encode weighs the seconds of timeline it
      // processes — each segment its own trimmed duration, and the
      // full-length passes (text overlays, brand kit, format
      // conversion) the whole timeline duration. The join weighs 5%
      // of the timeline (a stream-copy remux; the slice also absorbs
      // the rare re-encode fallback, which then simply moves through
      // it more slowly). The transition-bodies pass and each boundary
      // render weigh 1 apiece (a ≤2s encode plus, per boundary, a
      // fresh-core reload).
      const segDurations = videoClips.map((clip) => {
        const d =
          (clip.sourceEnd ?? clip.duration ?? 0) - (clip.sourceStart ?? 0);
        return Number.isFinite(d) && d > 0 ? d : (clip.duration ?? 5);
      });
      const totalDuration = segDurations.reduce((a, b) => a + b, 0);
      const stageWeights = segDurations.map((d) => Math.max(0.1, d));
      if (transitionPlan.boundaries.length) {
        for (let k = 0; k <= transitionPlan.boundaries.length; k++) {
          stageWeights.push(1);
        }
      }
      stageWeights.push(Math.max(1, totalDuration * 0.05)); // join
      if (textOverlays.length > 0) {
        stageWeights.push(Math.max(0.1, totalDuration));
      }
      if (brandSettingsAffectExport(brandSettings)) {
        stageWeights.push(Math.max(0.1, totalDuration));
      }
      // The audio mix is one stage whose slice the util's substeps
      // subdivide: one encode per active audio clip, weighted by
      // that clip's trimmed duration, plus the final mixdown at 5%
      // of the timeline (video is stream-copied; audio only).
      const mixClips = filterExportAudioClips(audioClips, layers);
      let mixSubStages = null;
      if (mixClips.length > 0) {
        const mixSubWeights = mixClips.map((clip) =>
          Math.max(0.1, clipTrimmedDuration(clip))
        );
        mixSubWeights.push(Math.max(1, totalDuration * 0.05));
        mixSubStages = createProgressStages(mixSubWeights);
        stageWeights.push(mixSubWeights.reduce((a, b) => a + b, 0));
      }
      if (
        format === 'gif' ||
        format !== 'mp4' ||
        resolution !== '1920x1080'
      ) {
        stageWeights.push(
          Math.max(0.1, format === 'gif' ? gifDuration : totalDuration)
        );
      }
      const progressPlan = createProgressStages(stageWeights);
      let currentStageWindow = null;
      const beginStage = () => {
        currentStageWindow = progressPlan.beginNext();
        if (currentStageWindow) {
          setProgressStage(currentStageWindow.base, currentStageWindow.span);
        }
      };
      const beginMixSubstep = () => {
        const sub = mixSubStages?.beginNext();
        if (!sub || !currentStageWindow) return;
        setProgressStage(
          currentStageWindow.base + (sub.base / 100) * currentStageWindow.span,
          (sub.span / 100) * currentStageWindow.span
        );
      };
      beginProgressRun();

      const segFiles = [];
      const [widthStr, heightStr] = resolution.split('x');
      const w = Number(widthStr);
      const h = Number(heightStr);

      for (let i = 0; i < videoClips.length; i++) {
        const clip = videoClips[i];
        const inName = `in${i}.mp4`;
        const segName = `seg${i}.mp4`;

        setMessage(`Encoding clip ${i + 1} of ${videoClips.length}…`);
        beginStage();
        await ffmpeg.writeFile(inName, await fetchFile(clip.file));

        const start = clip.sourceStart ?? 0;
        const sourceEnd = clip.sourceEnd ?? clip.duration;
        const dur = sourceEnd != null ? sourceEnd - start : null;
        const { videoFilters, audioFilters } = buildFadeFilters(clip, dur);

        // Apply Crop if configured
        if (clip.crop) {
          videoFilters.push(`crop=${Math.round(clip.crop.width)}:${Math.round(clip.crop.height)}:${Math.round(clip.crop.x)}:${Math.round(clip.crop.y)}`);
        }

        videoFilters.push(...buildEffectFilters(clip));

        // Standardize output resolution to match preset (preserve aspect with padding)
        videoFilters.push(`scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2`);
        videoFilters.push(`fps=${fps}`);
        videoFilters.push('setsar=1');

        const includeAudio = shouldEncodeClipAudio(clip, layers);
        const afChain = [...audioFilters];
        const vol = clip.volume ?? 1;
        if (includeAudio && vol !== 1) {
          afChain.push(`volume=${vol}`);
        }

        // Every segment must carry the SAME stream layout — H.264 video
        // plus AAC stereo 44.1kHz audio — because the join step uses the
        // concat demuxer, which assumes uniform streams across files.
        // A clip whose audio is excluded (muted, or not found on any
        // layer) used to be encoded with no audio stream at all, leaving
        // the segment set with mixed layouts the join cannot rely on.
        // Encode a silent track for those clips instead of none.
        await execWithTimeout(
          includeAudio
            ? [
                '-ss', `${start}`,
                '-i', inName,
                ...(dur ? ['-t', `${dur}`] : []),
                ...(videoFilters.length ? ['-vf', videoFilters.join(',')] : []),
                ...(afChain.length ? ['-af', afChain.join(',')] : []),
                '-c:v', 'libx264',
                '-preset', 'veryfast',
                '-c:a', 'aac',
                '-ar', '44100',
                '-ac', '2',
                segName,
              ]
            : [
                '-ss', `${start}`,
                '-i', inName,
                '-f', 'lavfi',
                '-i', 'anullsrc=channel_layout=stereo:sample_rate=44100',
                ...(dur ? ['-t', `${dur}`] : []),
                '-map', '0:v:0',
                '-map', '1:a:0',
                ...(videoFilters.length ? ['-vf', videoFilters.join(',')] : []),
                '-c:v', 'libx264',
                '-preset', 'veryfast',
                '-c:a', 'aac',
                '-ar', '44100',
                '-ac', '2',
                '-shortest',
                segName,
              ],
          stageTimeoutMs(dur ?? clip.duration ?? 5),
          `Encoding clip ${i + 1}`
        );

        segFiles.push(segName);
        // The per-clip source copy is dead the moment its segment
        // exists (every clip gets its own in${i} copy, splits
        // included). A 15-clip export otherwise holds all 15 sources
        // in the in-browser filesystem for the entire run.
        await deleteExportFile(inName);
      }

      // Boundary transitions (crossfade / dip / wipe) render as their
      // own segments between re-trimmed clip bodies; without any, the
      // join runs over the plain segments exactly as before. A failed
      // transition render fails the export with the step named. (The
      // plan itself was computed before the segment loop, for the
      // progress plan.)
      let joinFiles = segFiles;
      let transitionTempFiles = [];
      if (transitionPlan.boundaries.length) {
        // Phase-isolated transition rendering. Measured against this
        // exact workload (15 clips, 13 transitions), the
        // single-threaded core's heap jumps ~150 MB at the first
        // xfade and is never released for the life of the core; a
        // one-core export dies with 'memory access out of bounds'
        // mid-transition-phase wherever the browser's ceiling is.
        // So: bodies render on the segment core, every transition
        // renders on its OWN fresh core (files ferried through JS
        // memory), and the join + later stages run on another fresh
        // core. No core ever holds more than one transition's
        // working set.
        const execStep = (label, args, seconds) =>
          execWithTimeout(args, stageTimeoutMs(seconds), label);
        beginStage();
        const bodies = await renderBoundaryBodies({
          execStep,
          plan: transitionPlan,
          items: transitionItems,
          segFiles,
        });
        joinFiles = bodies.joinFiles;
        transitionTempFiles = [...bodies.tempFiles];

        // Ferry through JS memory. The bytes readFile returns can be
        // a view over the worker's wasm memory, which WebKit refuses
        // to structured-clone when the data is later posted back
        // into a fresh worker ('The object can not be cloned') —
        // copy every file into a plain, self-owned Uint8Array.
        const stash = new Map();
        for (const name of [...segFiles, ...bodies.tempFiles]) {
          stash.set(name, new Uint8Array(await ffmpeg.readFile(name, 'binary')));
        }
        // writeFile TRANSFERS the posted buffer to the worker,
        // detaching the sender's copy — and an interior segment is
        // written twice (once as each of its two boundaries' input)
        // plus again at the join. Posting the stash entry itself
        // died on the second write with 'An ArrayBuffer is detached
        // and could not be cloned'. Always post a fresh copy; the
        // stash entry stays intact for its next write.
        const writeStashed = async (name) => {
          await ffmpeg.writeFile(name, new Uint8Array(stash.get(name)));
        };

        const total = transitionPlan.boundaries.length;
        for (let bi = 0; bi < total; bi++) {
          const boundary = transitionPlan.boundaries[bi];
          setMessage(`Rendering transition ${bi + 1} of ${total}…`);
          beginStage();
          terminate();
          await load();
          const a = boundary.incomingIndex - 1;
          const b = boundary.incomingIndex;
          await writeStashed(segFiles[a]);
          await writeStashed(segFiles[b]);
          const name = await renderOneBoundaryTransition({
            execStep,
            boundary,
            items: transitionItems,
            segFiles,
          });
          stash.set(name, new Uint8Array(await ffmpeg.readFile(name, 'binary')));
          transitionTempFiles.push(name);
        }

        setMessage('Joining clips…');
        terminate();
        await load();
        for (const name of joinFiles) {
          await writeStashed(name);
        }
      }

      // Phase isolation for everything the transition path does not
      // cover. The fresh-core treatment above exists only when a
      // project HAS boundary transitions; a project with none ran its
      // whole export on the segment core — every per-clip encode, the
      // join, then each post-join stage (text overlays, brand kit,
      // the audio mix, the format conversion), each of those a
      // full-length encode or a many-input mux on a heap that only
      // ever ratchets upward. A 28-clip / 14-audio-track export died
      // exactly there on Dec 21, 2026: 'memory access out of bounds'
      // in the final conversion, minutes in, after every earlier
      // stage had succeeded on the same core. So the plain path
      // ferries its segments to a fresh core for the join (matching
      // the transition path), and each post-join stage ferries the
      // current movie file to its own fresh core before it runs. No
      // core accumulates more than one stage's working set. The
      // ferry follows the same rules as the transition stash: bytes
      // are copied into plain self-owned arrays on the way out, and
      // every write posts a fresh copy, because writeFile transfers
      // (detaches) the buffer it is handed.
      const ferryToFreshCore = async (names) => {
        const stash = new Map();
        for (const name of names) {
          stash.set(
            name,
            new Uint8Array(await ffmpeg.readFile(name, 'binary'))
          );
        }
        terminate();
        await load();
        for (const name of names) {
          await ffmpeg.writeFile(name, new Uint8Array(stash.get(name)));
        }
      };

      if (!transitionPlan.boundaries.length) {
        setMessage('Joining clips…');
        await ferryToFreshCore(segFiles);
      }

      await ffmpeg.writeFile(
        'concat.txt',
        joinFiles.map((f) => `file '${f}'`).join('\n')
      );

      setMessage('Joining clips…');
      beginStage();
      try {
        await execWithTimeout(
          [
            '-f', 'concat',
            '-safe', '0',
            '-i', 'concat.txt',
            '-c', 'copy',
            'output.mp4',
          ],
          stageTimeoutMs(totalDuration),
          'Joining clips'
        );
      } catch {
        setMessage('Re-encoding for compatibility…');
        await execWithTimeout(
          [
            '-f', 'concat',
            '-safe', '0',
            '-i', 'concat.txt',
            '-c:v', 'libx264',
            '-preset', 'veryfast',
            '-c:a', 'aac',
            '-ar', '44100',
            '-ac', '2',
            'output.mp4',
          ],
          stageTimeoutMs(totalDuration),
          'Joining clips'
        );
      }

      // The join is the step whose silent failure used to surface only
      // as "Export failed: undefined" at the final read — prove the
      // joined file exists before any later stage builds on it.
      await assertExportFile('output.mp4', 'Joining clips');

      // The segments and their inputs are no longer needed; free their
      // memory before the overlay / conversion stages run.
      for (let i = 0; i < segFiles.length; i++) {
        await deleteExportFile(`in${i}.mp4`);
        await deleteExportFile(segFiles[i]);
      }
      for (const name of transitionTempFiles) {
        await deleteExportFile(name);
      }
      await deleteExportFile('concat.txt');

      let outputFile = 'output.mp4';

      // ─────────────────────────────────────────────
      // Apply Text Overlays
      // ─────────────────────────────────────────────
      if (textOverlays.length > 0) {
        setMessage('Applying text overlays…');
        beginStage();
        // A full-length re-encode — it runs on a fresh core, not on
        // the heap the segment encodes and the join accumulated.
        await ferryToFreshCore([outputFile]);
        try {
          const fontResponse = await fetch('/fonts/Roboto-Regular.ttf');
          const fontBuffer = await fontResponse.arrayBuffer();
          await ffmpeg.writeFile('Roboto.ttf', new Uint8Array(fontBuffer));

          // The input label prefixes the first filter directly. A
          // comma between '[0:v]' and the first drawtext creates an
          // empty filter entry and the whole graph fails to initialise
          // ("No such filter: ''") — that malformed chain is what
          // dropped every text overlay from exports while the catch
          // below swallowed the error.
          const drawtextFilters = [];
          for (let oi = 0; oi < textOverlays.length; oi++) {
            const overlay = textOverlays[oi];
            const { text, fontSize, color, position, startTime, duration } = overlay;
            const enable = `between(t,${startTime},${startTime + duration})`;
            const colorHex = color.replace('#', '0x');
            if (overlay.animation === 'roll-up') {
              // Rolling credits: the text block scrolls from below
              // the frame to above it across the overlay's duration.
              // The text goes through a textfile so multi-line
              // credits survive the filtergraph intact; text_h in
              // the y expression makes the scroll distance exact for
              // any block height — at startTime the block is fully
              // below the frame, at startTime+duration fully above.
              const textFile = `rolltext${oi}.txt`;
              await ffmpeg.writeFile(textFile, text);
              const lineSpacing = Math.max(4, Math.round(fontSize * 0.8));
              drawtextFilters.push(`drawtext=textfile=${textFile}:fontfile=Roboto.ttf:fontsize=${fontSize}:fontcolor=${colorHex}:line_spacing=${lineSpacing}:x=(w-text_w)/2:y=h-(t-${startTime})*(h+text_h)/${duration}:enable='${enable}'`);
            } else {
              // The editor preview centres the text on the overlay's
              // (x%, y%) point, but drawtext's x/y are the text's
              // top-left corner — offset by half the text size so the
              // export lands where the preview shows it.
              const x = `w*${position.x}/100-text_w/2`;
              const y = `h*${position.y}/100-text_h/2`;
              drawtextFilters.push(`drawtext=text='${text.replace(/'/g, "\\'")}':fontfile=Roboto.ttf:fontsize=${fontSize}:fontcolor=${colorHex}:x=${x}:y=${y}:enable='${enable}'`);
            }
          }
          const filterComplex = '[0:v]' + drawtextFilters.join(',');

          await execWithTimeout(
            [
              '-i', outputFile,
              '-filter_complex', filterComplex,
              '-c:v', 'libx264',
              '-preset', 'veryfast',
              '-c:a', 'copy',
              'output_text.mp4'
            ],
            stageTimeoutMs(totalDuration),
            'Applying text overlays'
          );
          // The pre-overlay file is superseded; free it before the
          // later stages run (stage handoffs keep one movie file in
          // the in-browser filesystem, not one per stage).
          await deleteExportFile(outputFile);
          outputFile = 'output_text.mp4';
        } catch (fontErr) {
          // Never ship an export that silently lost its overlays.
          // Fail the export and name the stage, so the user sees the
          // problem instead of discovering missing text later.
          throw new Error(
            `Applying text overlays failed: ${fontErr.message || fontErr}`
          );
        }
      }

      // ─────────────────────────────────────────────
      // Apply Brand Kit
      // ─────────────────────────────────────────────
      if (brandSettingsAffectExport(brandSettings)) {
        setMessage('Applying brand kit…');
        beginStage();
        await ferryToFreshCore([outputFile]);
        const beforeBrand = outputFile;
        outputFile = await applyBrandToVideo(
          ffmpeg,
          fetchFile,
          brandSettings,
          outputFile
        );
        if (outputFile !== beforeBrand) await deleteExportFile(beforeBrand);
      }

      // ─────────────────────────────────────────────
      // Mix Audio Track
      // ─────────────────────────────────────────────
      if (audioClips.length > 0) {
        setMessage('Mixing audio track…');
        // The progress plan only has a mix stage when at least one
        // audio clip survives filtering; with none active the util
        // runs no encodes and there is no stage to begin.
        if (mixClips.length > 0) beginStage();
        // The mix prepares one segment per audio clip and then muxes
        // them all against the movie in a single many-input command —
        // its own heap peak, so it gets a fresh core too.
        await ferryToFreshCore([outputFile]);
        const beforeMix = outputFile;
        outputFile = await mixAudioTrackIntoVideo(
          ffmpeg,
          fetchFile,
          outputFile,
          audioClips,
          layers,
          mixClips.length > 0 ? beginMixSubstep : null
        );
        if (outputFile !== beforeMix) await deleteExportFile(beforeMix);
      }

      // ─────────────────────────────────────────────
      // Convert format / resolution custom transcode
      // ─────────────────────────────────────────────
      let finalFile = outputFile;
      let mimeType = 'video/mp4';
      let extension = format;

      // The conversion below is another full-length encode (any
      // non-default resolution takes it, e.g. a 720p export whose
      // segments are already 720p — it exists to apply the requested
      // bitrate). It was the stage that died in the Dec 21, 2026
      // export, running last on the most accumulated heap of the
      // whole pipeline; on a fresh core it holds only its own
      // working set.
      if (format === 'gif' || format !== 'mp4' || resolution !== '1920x1080') {
        await ferryToFreshCore([outputFile]);
      }

      if (format === 'gif') {
        setMessage('Generating high-quality GIF…');
        beginStage();
        await execWithTimeout(
          [
            '-i', outputFile,
            '-t', `${gifDuration}`,
            '-vf', `fps=${gifFps},scale=${w}:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse`,
            '-loop', '0',
            'output.gif'
          ],
          stageTimeoutMs(gifDuration),
          'Generating GIF'
        );
        finalFile = 'output.gif';
        mimeType = 'image/gif';
      } else if (format !== 'mp4' || resolution !== '1920x1080') {
        setMessage(`Converting to ${format.toUpperCase()}…`);
        beginStage();
        const formattedOut = `output_final.${format}`;
        const formatCodec = format === 'webm' ? ['-c:v', 'libvpx-vp9', '-c:a', 'libopus'] : ['-c:v', 'libx264', '-c:a', 'aac'];
        
        await execWithTimeout(
          [
            '-i', outputFile,
            ...formatCodec,
            '-preset', 'veryfast',
            '-b:v', bitrate,
            formattedOut
          ],
          stageTimeoutMs(totalDuration),
          'Converting format'
        );
        finalFile = formattedOut;
        mimeType = format === 'webm' ? 'video/webm' : format === 'mov' ? 'video/quicktime' : 'video/mp4';
      }

      const data = await ffmpeg.readFile(finalFile);
      triggerDownload(data, `kinetic-project.${extension}`, mimeType);

      // The file exists and the download has started — only now may
      // the overall progress show 100.
      completeProgress();
      setMessage('Your downloads are ready!');
    } catch (err) {
      handleExportFailure(err);
    } finally {
      setIsExportingLocal(false);
    }
  }

  // ─────────────────────────────────────────────
  // Export MP3
  // ─────────────────────────────────────────────
  async function exportAudio() {
    const sourceClips = audioClips.length > 0 ? audioClips : videoClips;

    if (sourceClips.length === 0) {
      alert('Add at least one video or audio clip first.');
      return;
    }

    const exportClips = filterExportAudioClips(sourceClips, layers);

    if (exportClips.length === 0) {
      alert('All audio tracks are muted or solo-disabled.');
      return;
    }

    try {
      setMessage('Loading FFmpeg…');

      await load();

      // Same overall-progress model as exportVideo: one slice per
      // clip encode (weighted by duration) plus one for the merge,
      // so the bar climbs 0→100 once instead of once per clip.
      const audioWeights = exportClips.map((clip) => {
        const d =
          (clip.sourceEnd ?? clip.duration ?? 0) - (clip.sourceStart ?? 0);
        return Math.max(
          0.1,
          Number.isFinite(d) && d > 0 ? d : (clip.duration ?? 5)
        );
      });
      const audioTotal = audioWeights.reduce((a, b) => a + b, 0);
      audioWeights.push(Math.max(1, audioTotal * 0.05)); // merge
      const audioPlan = createProgressStages(audioWeights);
      const beginAudioStage = () => {
        const win = audioPlan.beginNext();
        if (win) setProgressStage(win.base, win.span);
      };
      beginProgressRun();

      const segFiles = [];
      const fromAudioTrack = audioClips.length > 0;

      for (let i = 0; i < exportClips.length; i++) {
        const clip = exportClips[i];
        const inName = `in${i}`;
        const segName = `seg${i}.mp3`;

        setMessage(`Processing audio ${i + 1} of ${exportClips.length}…`);
        beginAudioStage();

        await ffmpeg.writeFile(inName, await fetchFile(clip.file));

        const start = clip.sourceStart ?? 0;
        const sourceEnd = clip.sourceEnd ?? clip.duration;
        const dur = sourceEnd != null ? sourceEnd - start : null;

        await execWithTimeout(
          [
            '-ss', `${start}`,
            '-i', inName,
            ...(dur ? ['-t', `${dur}`] : []),
            ...(fromAudioTrack ? [] : ['-vn']),
            '-c:a', 'libmp3lame',
            segName,
          ],
          stageTimeoutMs(dur ?? clip.duration ?? 5),
          `Processing audio ${i + 1}`
        );

        segFiles.push(segName);
      }

      await ffmpeg.writeFile(
        'concat.txt',
        segFiles.map((f) => `file '${f}'`).join('\n')
      );

      setMessage('Merging audio…');
      beginAudioStage();

      await execWithTimeout(
        [
          '-f', 'concat',
          '-safe', '0',
          '-i', 'concat.txt',
          '-c', 'copy',
          'output.mp3',
        ],
        stageTimeoutMs(audioTotal),
        'Merging audio'
      );

      await assertExportFile('output.mp3', 'Merging audio');

      const data = await ffmpeg.readFile('output.mp3');

      triggerDownload(data, 'audio.mp3', 'audio/mp3');

      completeProgress();
      setMessage('✅ MP3 download started!');
    } catch (err) {
      handleExportFailure(err);
    }
  }

  const actionHandlersRef = useRef({});
  actionHandlersRef.current = {
    addVideos: () => fileInputRef.current?.click(),
    addAudio: () => audioFileInputRef.current?.click(),
    preloadFFmpeg: () =>
      load()
        .then(() => setMessage('✅ FFmpeg ready!'))
        .catch((err) => setMessage(`❌ FFmpeg failed to load: ${err.message}`)),
    saveProject,
    downloadProject,
    importProject: () => projectFileInputRef.current?.click(),
    clearProject,
    exportVideo: () => exportVideo(),
    exportAudio: () => exportAudio(),
  };

  useEffect(() => {
    registerActions({
      addVideos: () => actionHandlersRef.current.addVideos(),
      addAudio: () => actionHandlersRef.current.addAudio(),
      preloadFFmpeg: () => actionHandlersRef.current.preloadFFmpeg(),
      saveProject: () => actionHandlersRef.current.saveProject(),
      downloadProject: () => actionHandlersRef.current.downloadProject(),
      importProject: () => actionHandlersRef.current.importProject(),
      clearProject: () => actionHandlersRef.current.clearProject(),
      exportVideo: () => actionHandlersRef.current.exportVideo(),
      exportAudio: () => actionHandlersRef.current.exportAudio(),
    });
  }, [registerActions]);

  const handleDeleteSelected = useCallback(() => {
    if (!selectedClip || !selectedLayer) return;
    removeClipById(selectedClip);
  }, [selectedClip, selectedLayer, removeClipById]);

  useKeyboardShortcuts(
    {
      onPlayPause: () => handlePlayToggle(!isPlaying),
      onSave: saveProject,
      onOpen: () => projectFileInputRef.current?.click(),
      onDelete: handleDeleteSelected,
      onDuplicate: () => {
        if (selectedClip && selectedLayer) {
          duplicateClip(selectedLayer, selectedClip);
        }
      },
      onSplit: () => {
        if (selectedClip && selectedLayer) {
          splitClip(selectedLayer, selectedClip, currentTime);
        }
      },
      onSeekBack: () => handleTimelineSeek(Math.max(0, currentTime - 1)),
      onSeekForward: () =>
        handleTimelineSeek(Math.min(duration, currentTime + 1)),
    },
    true
  );

  // ─────────────────────────────────────────────
  // Render
  // ─────────────────────────────────────────────
  return (
    <div className="video-editor">
      <div className="hidden-file-inputs" aria-hidden="true">
        <input
          ref={fileInputRef}
          className="file-input"
          type="file"
          accept="video/*"
          multiple
          onChange={handleFiles}
        />
        <input
          ref={audioFileInputRef}
          className="file-input"
          type="file"
          accept="audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac"
          multiple
          onChange={handleAudioFiles}
        />
        <input
          ref={projectFileInputRef}
          className="file-input"
          type="file"
          accept=".json,.kinetic.json,application/json"
          onChange={handleImportProject}
        />
      </div>

      {progress > 0 && (
        <div className="progress-wrap">
          <span className="progress-label">{progress}%</span>

          <div className="progress-container">
            <div
              className="progress-bar"
              style={{ width: `${progress}%` }}
            />
          </div>
        </div>
      )}

      <div className="editor-toolbar">
        <button
          type="button"
          className="editor-toolbar-title"
          onClick={() => {
            setNodeGraphOpen(false);
            setResourcesOpen(false);
            setExportOpen(false);
          }}
          aria-pressed={!nodeGraphOpen && !resourcesOpen && !exportOpen}
          title="Back to the editor — closes Node Graph, Resources and Export"
        >
          Editor
        </button>
        <div className="editor-toolbar-actions">
          <button
            type="button"
            className="toolbar-graph-btn"
            onClick={() => {
              setNodeGraphOpen((v) => !v);
              setResourcesOpen(false);
            }}
            aria-pressed={nodeGraphOpen}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M7.3 10.6 16.4 6.4" />
              <path d="M7.3 13.4 16.4 17.6" />
              <circle cx="5" cy="12" r="2.4" fill="currentColor" stroke="none" />
              <circle cx="19" cy="5" r="2.4" fill="currentColor" stroke="none" />
              <circle cx="19" cy="19" r="2.4" fill="currentColor" stroke="none" />
            </svg>
            Node Graph
          </button>
          <button
            type="button"
            className="toolbar-resources-btn"
            onClick={() => {
              setResourcesOpen((v) => !v);
              setNodeGraphOpen(false);
            }}
            aria-pressed={resourcesOpen}
          >
            <svg
              width="15"
              height="15"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
              <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
              <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
              <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
            </svg>
            Resources
          </button>
          <button
            type="button"
            className="toolbar-export-btn"
            onClick={() => {
              setThumbnailOpen(false);
              setExportOpen((v) => !v);
            }}
            aria-pressed={exportOpen}
          >
            📤 Export
          </button>
          <button
            type="button"
            className="toolbar-export-btn"
            onClick={() => {
              setExportOpen(false);
              setThumbnailOpen((v) => !v);
            }}
            aria-pressed={thumbnailOpen}
          >
            📸 Thumbnail
          </button>
        </div>
      </div>

      <div className="editor-body">
        <aside className="clips-sidebar bin-panel" aria-label="Media bin">
          <div className="sidebar-tabs" style={{ display: 'flex', gap: '4px', marginBottom: '16px', borderBottom: '1px solid var(--border)', paddingBottom: '8px' }}>
            <button
              className={`sidebar-tab ${activeTab === 'clips' ? 'active' : ''}`}
              onClick={() => { setActiveTab('clips'); setExportOpen(false); }}
              style={{
                flex: 1,
                background: activeTab === 'clips' ? 'rgba(191, 0, 255, 0.15)' : 'transparent',
                border: '1px solid',
                borderColor: activeTab === 'clips' ? 'var(--accent, #00FFD1)' : 'transparent',
                padding: '8px 4px',
                fontSize: '0.85rem',
                color: activeTab === 'clips' ? 'var(--accent, #00FFD1)' : 'var(--text-secondary, #94a3b8)',
                cursor: 'pointer',
                borderRadius: '4px',
                transition: 'all 0.2s ease'
              }}
            >
              📁 Clips
            </button>
            <button
              className={`sidebar-tab ${activeTab === 'text' ? 'active' : ''}`}
              onClick={() => { setActiveTab('text'); setExportOpen(false); }}
              style={{
                flex: 1,
                background: activeTab === 'text' ? 'rgba(191, 0, 255, 0.15)' : 'transparent',
                border: '1px solid',
                borderColor: activeTab === 'text' ? 'var(--accent, #00FFD1)' : 'transparent',
                padding: '8px 4px',
                fontSize: '0.85rem',
                color: activeTab === 'text' ? 'var(--accent, #00FFD1)' : 'var(--text-secondary, #94a3b8)',
                cursor: 'pointer',
                borderRadius: '4px',
                transition: 'all 0.2s ease'
              }}
            >
              📝 Text
            </button>
            <button
              className={`sidebar-tab ${activeTab === 'audio' ? 'active' : ''}`}
              onClick={() => { setActiveTab('audio'); setExportOpen(false); }}
              style={{
                flex: 1,
                background: activeTab === 'audio' ? 'rgba(191, 0, 255, 0.15)' : 'transparent',
                border: '1px solid',
                borderColor: activeTab === 'audio' ? 'var(--accent, #00FFD1)' : 'transparent',
                padding: '8px 4px',
                fontSize: '0.85rem',
                color: activeTab === 'audio' ? 'var(--accent, #00FFD1)' : 'var(--text-secondary, #94a3b8)',
                cursor: 'pointer',
                borderRadius: '4px',
                transition: 'all 0.2s ease'
              }}
            >
              🎚️ Mixer
            </button>
          </div>

          <div className="sidebar-tab-content">
            {activeTab === 'clips' && (
              <>
                <h3>
                  Video{' '}
                  {videoClips.length > 0 && (
                    <span className="badge">{videoClips.length}</span>
                  )}
                </h3>

                {videoClips.length === 0 && (
                  <div className="empty-state">
                    <p className="muted">No video clips yet.</p>
                    <button type="button" onClick={() => fileInputRef.current?.click()}>
                      📹 Add Videos
                    </button>
                  </div>
                )}

                {videoClips.map((clip) => {
                  const layerId = findLayerForClip(layers, clip.id)?.id;
                  if (!layerId) return null;

                  return (
                  <div
                    key={clip.id}
                    className={`clip-item${
                      selectedClip === clip.id ? ' selected' : ''
                    }`}
                    onClick={() => selectClip(clip.id, layerId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        selectClip(clip.id, layerId);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                  >
                    <div className="clip-row">
                      <div
                        className="clip-name"
                        title={clip.name}
                      >
                        {clip.name}
                      </div>

                      <div className="clip-actions">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            previewClip(clip, clip.id, layerId);
                          }}
                        >
                          ▶ Preview
                        </button>

                        <button
                          className="danger"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeClipById(clip.id);
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </div>

                    <div className="clip-controls">
                      {/* Trim/gain controls render only for the selected
                          clip: a range slider commits onChange the
                          moment a click lands on its track, so an
                          always-live In slider inside this clickable
                          item let a plain selection click silently
                          re-trim the clip (Episode 2, Dec 18 2026). */}
                      {selectedClip === clip.id && (<>
                      <div className="range-row">
                        <label>
                          In{' '}
                          <span className="time-badge">
                            {fmt(clip.sourceStart ?? 0)}
                          </span>
                        </label>

                        <input
                          type="range"
                          min="0"
                          max={clip.duration}
                          step="0.1"
                          value={clip.sourceStart ?? 0}
                          onChange={(e) =>
                            setClipRangeById(
                              clip.id,
                              e.target.value,
                              clip.sourceEnd
                            )
                          }
                        />
                      </div>

                      <div className="range-row">
                        <label>
                          Out{' '}
                          <span className="time-badge">
                            {fmt(clip.sourceEnd ?? clip.duration)}
                          </span>
                        </label>

                        <input
                          type="range"
                          min={clip.sourceStart ?? 0}
                          max={clip.duration}
                          step="0.1"
                          value={clip.sourceEnd ?? clip.duration}
                          onChange={(e) =>
                            setClipRangeById(
                              clip.id,
                              clip.sourceStart ?? 0,
                              e.target.value
                            )
                          }
                        />
                      </div>

                      {/* Crop Trigger Button */}
                      <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                        <button 
                          className="secondary small"
                          onClick={(e) => {
                            e.stopPropagation();
                            selectClip(clip.id, layerId);
                            handleOpenCrop(clip);
                          }}
                          style={{ flex: 1, fontSize: '0.8rem', padding: '6px 12px', background: 'transparent', border: '1px solid var(--border)', borderRadius: '4px', cursor: 'pointer', color: 'var(--text-primary)' }}
                        >
                          📐 Crop Frame
                        </button>
                        {clip.crop && (
                          <span style={{ fontSize: '0.8rem', color: '#00FFD1', alignSelf: 'center', fontWeight: 'bold' }}>
                            ✓ Cropped
                          </span>
                        )}
                      </div>

                      </>)}
                      <div className="clip-duration-info" style={{ marginTop: 8 }}>
                        Duration:{' '}
                        {fmt(clipTrimmedDuration(clip))}
                      </div>
                    </div>
                  </div>
                  );
                })}

                <h3 style={{ marginTop: 20 }}>
                  Audio{' '}
                  {audioClips.length > 0 && (
                    <span className="badge">{audioClips.length}</span>
                  )}
                </h3>

                {audioClips.length === 0 && (
                  <div className="empty-state">
                    <p className="muted">No audio clips yet.</p>
                    <button type="button" onClick={() => audioFileInputRef.current?.click()}>
                      🎵 Add Audio
                    </button>
                  </div>
                )}

                {audioClips.map((clip) => {
                  const layerId = findLayerForClip(layers, clip.id)?.id;
                  if (!layerId) return null;

                  return (
                  <div
                    key={clip.id}
                    className={`clip-item${
                      selectedClip === clip.id ? ' selected' : ''
                    }`}
                    onClick={() => selectClip(clip.id, layerId)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        selectClip(clip.id, layerId);
                      }
                    }}
                    role="button"
                    tabIndex={0}
                  >
                    <div className="clip-row">
                      <div className="clip-name" title={clip.name}>
                        {clip.name}
                      </div>
                      <div className="clip-actions">
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            previewClip(clip, clip.id, layerId);
                          }}
                        >
                          ▶ Preview
                        </button>
                        <button
                          className="danger"
                          onClick={(e) => {
                            e.stopPropagation();
                            removeClipById(clip.id);
                          }}
                        >
                          ✕
                        </button>
                      </div>
                    </div>

                    <div className="clip-controls">
                      {/* Trim/gain controls render only for the selected
                          clip: a range slider commits onChange the
                          moment a click lands on its track, so an
                          always-live In slider inside this clickable
                          item let a plain selection click silently
                          re-trim the clip (Episode 2, Dec 18 2026). */}
                      {selectedClip === clip.id && (<>
                      <div className="range-row">
                        <label>
                          In{' '}
                          <span className="time-badge">
                            {fmt(clip.sourceStart ?? 0)}
                          </span>
                        </label>
                        <input
                          type="range"
                          min="0"
                          max={clip.duration}
                          step="0.1"
                          value={clip.sourceStart ?? 0}
                          onChange={(e) =>
                            setClipRangeById(
                              clip.id,
                              e.target.value,
                              clip.sourceEnd
                            )
                          }
                        />
                      </div>
                      <div className="range-row">
                        <label>
                          Out{' '}
                          <span className="time-badge">
                            {fmt(clip.sourceEnd ?? clip.duration)}
                          </span>
                        </label>
                        <input
                          type="range"
                          min={clip.sourceStart ?? 0}
                          max={clip.duration}
                          step="0.1"
                          value={clip.sourceEnd ?? clip.duration}
                          onChange={(e) =>
                            setClipRangeById(
                              clip.id,
                              clip.sourceStart ?? 0,
                              e.target.value
                            )
                          }
                        />
                      </div>
                      <div className="range-row">
                        <label>
                          Volume{' '}
                          <span className="time-badge">
                            {Math.round((clip.volume ?? 1) * 100)}%
                          </span>
                        </label>
                        <input
                          type="range"
                          min="0"
                          max="2"
                          step="0.05"
                          value={clip.volume ?? 1}
                          onChange={(e) =>
                            updateClipById(clip.id, {
                              volume: Number(e.target.value),
                            })
                          }
                        />
                      </div>
                      <div className="range-row">
                        <label>
                          Fade Out{' '}
                          <span className="time-badge">
                            {fmt(clip.fadeOut || 0)}
                          </span>
                        </label>
                        <input
                          type="range"
                          min="0"
                          max="2"
                          step="0.1"
                          value={clip.fadeOut || 0}
                          onChange={(e) =>
                            updateClipById(clip.id, {
                              fadeOut: Number(e.target.value),
                            })
                          }
                        />
                      </div>
                      </>)}
                      <div className="clip-duration-info">
                        Timeline: {fmt(clip.timelineStart ?? 0)} • Duration:{' '}
                        {fmt(clipTrimmedDuration(clip))}
                      </div>
                    </div>
                  </div>
                  );
                })}

                <TransitionControls
                  selectedClipId={selectedVideoClip?.id ?? null}
                  clip={selectedVideoClip}
                  isFirstClip={
                    selectedVideoClip != null &&
                    layers
                      .find((l) => l.id === VIDEO_LAYER_ID)
                      ?.clips[0]?.id === selectedVideoClip.id
                  }
                  onMainTrack={
                    selectedVideoClip != null &&
                    findLayerForClip(layers, selectedVideoClip.id)?.id ===
                      VIDEO_LAYER_ID
                  }
                  onFadeChange={handleFadeChange}
                  onEffectChange={handleEffectChange}
                  onTransitionChange={handleTransitionChange}
                />
              </>
            )}

            {activeTab === 'text' && (
              <TextOverlay
                texts={textOverlays}
                onTextAdd={handleTextAdd}
                onTextUpdate={handleTextUpdate}
                onTextRemove={handleTextRemove}
                currentTime={currentTime}
              />
            )}

            {activeTab === 'audio' && (
              <AudioMixer
                audioTracks={audioTracksForMixer}
                onVolumeChange={handleVolumeChange}
                onMuteToggle={handleMuteToggle}
                onSoloToggle={handleSoloToggle}
                onImportMusic={() => audioFileInputRef.current?.click()}
                onRecordVoice={handleRecordVoice}
                onMuteAll={handleMuteAll}
                onSoloNone={handleSoloNone}
              />
            )}

          </div>
        </aside>
        <div className="preview-column">
          <PreviewCompositor
            videoRef={videoRef}
            videoClip={previewVideoClip}
            textOverlays={textOverlays}
            brandSettings={brandSettings}
            currentTime={currentTime}
            isPlaying={isPlaying && !previewIsAudio}
            isAudioPreview={previewIsAudio}
          >
            <div className="playback-controls">
              <button
                type="button"
                onClick={() => handlePlayToggle(!isPlaying)}
                title={isPlaying ? 'Pause' : 'Play sequence'}
              >
                {isPlaying ? '⏸' : '▶'}
              </button>

              <button
                type="button"
                onClick={() => {
                  stopSequence();
                  setCurrentTime(0);
                  const first = videoClips[0] ?? audioClips[0];
                  if (first) {
                    const layer = videoClips[0] ? VIDEO_LAYER_ID : AUDIO_LAYER_ID;
                    previewClip(first, first.id, layer);
                  }
                }}
                title="Stop and rewind"
              >
                ⏹
              </button>
            </div>
          </PreviewCompositor>

          <div
            id="waveform"
            style={{
              width: '100%',
              marginTop: 12,
              borderRadius: 6,
              overflow: 'hidden',
            }}
          />

          <div className="waveform-controls">
            <button onClick={() => wavesurferRef.current?.play()}>
              ▶ Play
            </button>

            <button onClick={() => wavesurferRef.current?.pause()}>
              ⏸ Pause
            </button>

            <label>Zoom:</label>

            <input
              type="range"
              min="0"
              max="200"
              defaultValue="0"
              onChange={(e) =>
                wavesurferRef.current?.zoom(Number(e.target.value))
              }
            />
          </div>

          {hasContent && (
            <p className="hint">
              💡 Click timeline clips to preview. Audio plays in the waveform.
            </p>
          )}
        </div>
        <PropertiesInspector
          clip={selectedInspectorClip}
          isAudio={
            selectedInspectorClip != null &&
            findLayerForClip(layers, selectedInspectorClip.id)?.type ===
              'audio'
          }
          onEffectChange={handleEffectChange}
          onStartChange={handleClipStartChange}
          onDurationChange={handleClipDurationChange}
          onMainTrack={
            selectedInspectorClip != null &&
            findLayerForClip(layers, selectedInspectorClip.id)?.id ===
              VIDEO_LAYER_ID
          }
        />

        {exportOpen && (
          <aside className="export-panel" aria-label="Export panel">
            <div className="export-panel-header">
              <h3>Export</h3>
              <button
                type="button"
                className="export-panel-close"
                onClick={() => setExportOpen(false)}
                aria-label="Close export panel"
              >
                ✕
              </button>
            </div>
            <ExportPresets
              onExport={exportVideo}
              onExportAudio={exportAudio}
              onLoadFFmpeg={load}
              ffmpegLoaded={loaded}
              exportProgress={progress}
              isExporting={isExportingLocal}
            />
          </aside>
        )}

        {thumbnailOpen && (
          <aside className="export-panel" aria-label="Thumbnail panel">
            <div className="export-panel-header">
              <h3>Thumbnail</h3>
              <button
                type="button"
                className="export-panel-close"
                onClick={() => setThumbnailOpen(false)}
                aria-label="Close thumbnail panel"
              >
                ✕
              </button>
            </div>
            <p className="hint">
              Captures the frame at the playhead — grade, crop, and any text
              overlays showing — as a 1280×720 JPEG (YouTube thumbnail size).
            </p>
            <div className="setting-group">
              <label htmlFor="thumbnail-title">Title text (optional)</label>
              <input
                id="thumbnail-title"
                type="text"
                value={thumbTitle}
                onChange={(e) => setThumbTitle(e.target.value)}
                placeholder="e.g. Ep. 102 — The Glitch-Garden Awaits"
              />
            </div>
            <div className="setting-group">
              <label>Title color</label>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                }}
              >
                {THUMB_TITLE_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    title={c.name}
                    aria-label={`Title color ${c.name}`}
                    aria-pressed={thumbTitleColor === c.value}
                    onClick={() => setThumbTitleColor(c.value)}
                    style={{
                      width: 26,
                      height: 26,
                      borderRadius: '50%',
                      background: c.value,
                      border:
                        thumbTitleColor === c.value
                          ? '3px solid #35a7ff'
                          : '2px solid rgba(255,255,255,0.4)',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  />
                ))}
                <input
                  type="color"
                  aria-label="Custom title color"
                  value={thumbTitleColor}
                  onChange={(e) => setThumbTitleColor(e.target.value)}
                />
              </div>
            </div>
            <div className="setting-group">
              <label htmlFor="thumbnail-title-style">Title style</label>
              <select
                id="thumbnail-title-style"
                value={thumbTitleStyle}
                onChange={(e) => setThumbTitleStyle(e.target.value)}
              >
                <option value="bold-sans">Bold sans</option>
                <option value="rounded">Rounded / friendly</option>
                <option value="outlined">Outlined display</option>
              </select>
              <label>
                <input
                  type="checkbox"
                  checked={thumbTitleBold}
                  onChange={(e) => setThumbTitleBold(e.target.checked)}
                />{' '}
                Bold
              </label>
            </div>
            <div className="setting-group">
              <label htmlFor="thumbnail-title-size">
                Title size — {thumbTitleSize}px
              </label>
              <input
                id="thumbnail-title-size"
                type="range"
                min={40}
                max={88}
                step={4}
                value={thumbTitleSize}
                onChange={(e) => setThumbTitleSize(Number(e.target.value))}
              />
            </div>
            <div className="setting-group">
              <label htmlFor="thumbnail-title-position">Title position</label>
              <select
                id="thumbnail-title-position"
                value={thumbTitlePosition}
                onChange={(e) => setThumbTitlePosition(e.target.value)}
              >
                <option value="bottom">Bottom</option>
                <option value="lower-third">Lower third</option>
                <option value="center">Center</option>
                <option value="top">Top</option>
              </select>
              <label>
                <input
                  type="checkbox"
                  checked={thumbTitleBacking}
                  onChange={(e) => setThumbTitleBacking(e.target.checked)}
                />{' '}
                Dark backing behind title
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={thumbTitleOutline}
                  onChange={(e) => setThumbTitleOutline(e.target.checked)}
                />{' '}
                Title shadow (outline emphasis)
              </label>
            </div>
            <div className="setting-group">
              <label>
                <input
                  type="checkbox"
                  checked={thumbBrand && Boolean(brandSettings?.logo)}
                  disabled={!brandSettings?.logo}
                  onChange={(e) => setThumbBrand(e.target.checked)}
                />{' '}
                Include brand logo
                {brandSettings?.logo
                  ? ''
                  : ' — no logo set in the Brand Kit, so this is off'}
              </label>
              <label htmlFor="thumbnail-logo-position">Logo position</label>
              <select
                id="thumbnail-logo-position"
                value={thumbLogoPosition}
                disabled={!brandSettings?.logo}
                onChange={(e) => setThumbLogoPosition(e.target.value)}
              >
                <option value="bottom-right">Bottom-right</option>
                <option value="bottom-left">Bottom-left</option>
                <option value="top-right">Top-right</option>
                <option value="top-left">Top-left</option>
              </select>
              <label htmlFor="thumbnail-logo-size">Logo size</label>
              <select
                id="thumbnail-logo-size"
                value={thumbLogoSize}
                disabled={!brandSettings?.logo}
                onChange={(e) => setThumbLogoSize(e.target.value)}
              >
                <option value="small">Small</option>
                <option value="medium">Medium</option>
                <option value="large">Large</option>
              </select>
            </div>
            <div className="export-actions">
              <button
                type="button"
                className="export-button"
                onClick={handleSaveThumbnail}
              >
                📸 Save Thumbnail
              </button>
            </div>
          </aside>
        )}
      </div>

      {nodeGraphOpen && (
        <NodeGraphPanel
          graph={nodeGraph}
          onGraphChange={setNodeGraph}
          mediaSources={nodeMediaSources}
        />
      )}

      {resourcesOpen && (
        <ResourcesPanel
          selectedClip={selectedVideoClip}
          onEffectChange={handleEffectChange}
          onAddMedia={handleShelfAddMedia}
        />
      )}

      <MultiLayerTimeline
        onSeek={handleTimelineSeek}
        onClipSelect={handleClipSelect}
        onPlayToggle={handlePlayToggle}
        onImportFiles={handleTimelineImport}
      />

      {/* Crop Tool Overlay Modal */}
      {cropClip && cropImage && (
        <CropTool
          image={cropImage}
          onCropComplete={handleCropComplete}
          onClose={() => {
            setCropClip(null);
            setCropImage(null);
          }}
          initialAspect={16/9}
        />
      )}

      <div className="status-row">
        <span
          className="status-dot"
          style={{
            background: loaded ? '#22c55e' : '#f59e0b',
          }}
        />

        <strong>Status:</strong>&nbsp;{message}
        {pendingRemoval && (
          <button
            type="button"
            className="undo-removal-btn"
            style={{ marginLeft: 12 }}
            onClick={undoPendingRemoval}
          >
            ↩️ Undo delete
          </button>
        )}
      </div>

      <div className="note muted">
        <small>
          🔒 All processing happens in this tab. No uploads. No leftover projects.
          Closing Kinetic erases the session so nobody else can view your clips.
        </small>
      </div>
    </div>
  );
}
