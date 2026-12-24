import React, { useState, useRef, useMemo, useCallback } from 'react';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragOverlay,
} from '@dnd-kit/core';
import { sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import { useTimeline } from '../contexts/TimelineContext.jsx';
import TimelineLayer from './TimelineLayer.jsx';
import TimelinePlayhead from './TimelinePlayhead.jsx';
import {
  clipTrimmedDuration,
  clipTimelineEnd,
  projectDuration,
  parseClipDragId,
  resolveCrossLayerMove,
  VIDEO_LAYER_ID,
} from '../utils/clipTimeline.js';

function formatTime(seconds) {
  if (seconds == null || isNaN(seconds)) return '0:00';
  const minutes = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60)
    .toString()
    .padStart(2, '0');
  return `${minutes}:${secs}`;
}

export default function MultiLayerTimeline({
  onSeek,
  onClipSelect,
  onPlayToggle,
  onImportFiles,
}) {
  const {
    layers,
    currentTime,
    selectedClip,
    selectedLayer,
    isPlaying,
    setCurrentTime,
    selectClip,
    setPlaying,
    moveClip,
    reorderClips,
    repositionClip,
    updateClip,
    updateLayer,
    splitClip,
    duplicateClip,
    addLayer,
    removeLayer,
  } = useTimeline();

  const [draggedClip, setDraggedClip] = useState(null);
  const [fileDragOver, setFileDragOver] = useState(false);
  const timelineRef = useRef(null);
  const trackRef = useRef(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  const totalDuration = useMemo(
    () => Math.max(projectDuration(layers), 60),
    [layers]
  );

  const trackWidth = trackRef.current?.clientWidth ?? 800;
  const pixelsPerSecond = trackWidth / totalDuration;

  const handleTrimChange = useCallback(
    (layerId, clipId, updates) => {
      updateClip(layerId, clipId, updates);
    },
    [updateClip]
  );

  const handleLayerMute = useCallback(
    (layerId) => {
      const layer = layers.find((l) => l.id === layerId);
      if (!layer) return;
      updateLayer(layerId, { muted: !layer.muted });
    },
    [layers, updateLayer]
  );

  const handleLayerSolo = useCallback(
    (layerId) => {
      const layer = layers.find((l) => l.id === layerId);
      if (!layer) return;
      updateLayer(layerId, { solo: !layer.solo });
    },
    [layers, updateLayer]
  );

  const handleLayerLock = useCallback(
    (layerId) => {
      const layer = layers.find((l) => l.id === layerId);
      if (!layer) return;
      updateLayer(layerId, { locked: !layer.locked });
    },
    [layers, updateLayer]
  );

  // Magnetic snap for a freely positioned clip: nearest clip edge or the
  // playhead within a quarter second wins, for either the start or the end
  // edge of the dragged clip.
  const snapStartTime = useCallback(
    (rawStart, draggedClip) => {
      const threshold = 0.25;
      const ownLength = clipTrimmedDuration(draggedClip);
      let best = rawStart;
      let bestDist = threshold;
      const consider = (candidateStart) => {
        const d = Math.abs(candidateStart - rawStart);
        if (d < bestDist) {
          bestDist = d;
          best = candidateStart;
        }
      };
      consider(currentTime);
      consider(currentTime - ownLength);
      for (const layer of layers) {
        for (const other of layer.clips) {
          if (other.id === draggedClip.id) continue;
          const start = other.timelineStart ?? 0;
          const end = clipTimelineEnd(other);
          consider(start);
          consider(end);
          consider(start - ownLength);
          consider(end - ownLength);
        }
      }
      return Math.max(0, best);
    },
    [layers, currentTime]
  );

  const handleLayerRemove = useCallback(
    (layerId) => {
      removeLayer(layerId);
    },
    [removeLayer]
  );

  const resolveDropTarget = useCallback(
    (target) => {
      const layerEl = target?.closest?.('.timeline-layer');
      if (layerEl) {
        const layerId = layerEl.dataset.layerId;
        const layerType = layerEl.dataset.layerType;
        const layer = layers.find((l) => l.id === layerId);
        if (layer) {
          return { layerId: layer.id, layerType: layer.type };
        }
        if (layerId && layerType) {
          return { layerId, layerType };
        }
      }

      return {
        layerId: VIDEO_LAYER_ID,
        layerType: 'video',
      };
    },
    [layers]
  );

  const handleFileDragEnter = useCallback((e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    setFileDragOver(true);
  }, []);

  const handleFileDragOver = useCallback((e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setFileDragOver(true);
  }, []);

  const handleFileDragLeave = useCallback((e) => {
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setFileDragOver(false);
  }, []);

  const handleFileDrop = useCallback(
    (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      setFileDragOver(false);

      const { layerId, layerType } = resolveDropTarget(e.target);
      onImportFiles?.(e.dataTransfer.files, layerId, layerType);
    },
    [onImportFiles, resolveDropTarget]
  );

  const handleAddVideoLayer = useCallback(() => {
    const count = layers.filter((l) => l.type === 'video').length;
    addLayer(`Video Track ${count + 1}`, 'video');
  }, [layers, addLayer]);

  const handleAddAudioLayer = useCallback(() => {
    const count = layers.filter((l) => l.type === 'audio').length;
    addLayer(`Audio Track ${count + 1}`, 'audio');
  }, [layers, addLayer]);

  const handleSplit = useCallback(() => {
    if (!selectedClip || !selectedLayer) return;
    splitClip(selectedLayer, selectedClip, currentTime);
  }, [selectedClip, selectedLayer, currentTime, splitClip]);

  const handleDuplicate = useCallback(() => {
    if (!selectedClip || !selectedLayer) return;
    duplicateClip(selectedLayer, selectedClip);
  }, [selectedClip, selectedLayer, duplicateClip]);

  const handleDragStart = (event) => {
    const parsed = parseClipDragId(event.active.id);
    if (!parsed) return;

    const layer = layers.find((l) => l.id === parsed.layerId);
    const clip = layer?.clips.find((c) => c.id === parsed.clipId);

    if (clip) {
      setDraggedClip({ ...clip, layerId: parsed.layerId });
    }
  };

  // Which layer row the dragged clip actually ended over, from its
  // rendered drop rect — the same technique the main-track fallback
  // below uses. dnd-kit's `over` cannot answer this for a cross-track
  // drop onto empty track space (it only resolves registered clips,
  // and closest-center happily names a clip on another track), which
  // is why cross-track drags used to need a near-vertical drop landing
  // exactly on a target clip.
  const resolveDropLayerId = (event) => {
    const translated = event.active?.rect?.current?.translated;
    if (!translated || !timelineRef.current) return null;
    const centerX = translated.left + translated.width / 2;
    const centerY = translated.top + translated.height / 2;
    const layerEls = timelineRef.current.querySelectorAll('.timeline-layer');
    for (const el of layerEls) {
      const rect = el.getBoundingClientRect();
      if (
        centerX >= rect.left &&
        centerX <= rect.right &&
        centerY >= rect.top &&
        centerY <= rect.bottom
      ) {
        return el.dataset.layerId ?? null;
      }
    }
    return null;
  };

  const handleDragEnd = (event) => {
    const { active, over, delta } = event;
    const activeParsed = parseClipDragId(active.id);

    if (!activeParsed) {
      setDraggedClip(null);
      return;
    }

    const { layerId: fromLayerId, clipId } = activeParsed;
    const fromLayer = layers.find((l) => l.id === fromLayerId);
    const clip = fromLayer?.clips.find((c) => c.id === clipId);
    let handled = false;

    // Cross-track move first: if the clip was dropped over a
    // different free track of the same type (another audio track, say),
    // the gesture is a move, not a reposition — even when it also
    // travelled horizontally. resolveCrossLayerMove excludes the main
    // track on both sides, so this cannot recreate the old bug where
    // a horizontal audio drag landed the clip in the video track: the
    // drop row here is measured from the pointer's real end position,
    // not guessed from the nearest clip.
    if (clip && fromLayerId !== VIDEO_LAYER_ID) {
      const toLayerId = resolveCrossLayerMove(
        layers,
        fromLayerId,
        resolveDropLayerId(event)
      );
      if (toLayerId) {
        const rawStart =
          pixelsPerSecond > 0
            ? (clip.timelineStart ?? 0) + delta.x / pixelsPerSecond
            : clip.timelineStart ?? 0;
        moveClip(
          fromLayerId,
          toLayerId,
          clipId,
          snapStartTime(Math.max(0, rawStart), clip)
        );
        selectClip(clipId, toLayerId);
        handled = true;
      }
    }

    if (
      !handled &&
      clip &&
      fromLayerId !== VIDEO_LAYER_ID &&
      Math.abs(delta.x) > 4 &&
      pixelsPerSecond > 0
    ) {
      const newStart = Math.max(
        0,
        (clip.timelineStart ?? 0) + delta.x / pixelsPerSecond
      );
      repositionClip(fromLayerId, clipId, snapStartTime(newStart, clip));
      handled = true;
    }

    // A reposition on a non-main layer is the whole gesture: the
    // drop branches below must not also fire. They did — dnd-kit's
    // closest-center collision resolves `over` to a main-layer clip
    // for a horizontal audio-track drag (the audio track's own clips
    // are sparse), and the cross-layer branch then MOVED the audio
    // clip into the video track, shifting every later video clip.
    // Reposition handled it; nothing else runs.
    if (!handled && over && active.id !== over.id) {
      const overParsed = parseClipDragId(over.id);

      if (overParsed && clip) {
        const { layerId: toLayerId, clipId: overClipId } = overParsed;

        if (fromLayerId === toLayerId && fromLayerId === VIDEO_LAYER_ID) {
          const sorted = [...fromLayer.clips].sort(
            (a, b) => (a.timelineStart ?? 0) - (b.timelineStart ?? 0)
          );
          const fromIndex = sorted.findIndex((c) => c.id === clipId);
          const toIndex = sorted.findIndex((c) => c.id === overClipId);

          if (fromIndex >= 0 && toIndex >= 0 && fromIndex !== toIndex) {
            reorderClips(fromLayerId, fromIndex, toIndex);
            handled = true;
          }
        } else if (fromLayerId !== toLayerId) {
          const rect = timelineRef.current?.getBoundingClientRect();
          if (rect) {
            const newStartTime = Math.max(
              0,
              (clip.timelineStart ?? 0) + delta.x / pixelsPerSecond
            );
            moveClip(fromLayerId, toLayerId, clipId, newStartTime);
            handled = true;
          }
        }
      }
    }

    // Fallback for the main layer: a drop that lands on empty track —
    // past the last clip, or between clips without resolving an `over`
    // target — used to do nothing at all. Derive the insertion index
    // from where the dragged clip actually ended up on screen: count
    // the sibling clips whose rendered centers sit left of the dropped
    // clip's center.
    if (!handled && clip && fromLayerId === VIDEO_LAYER_ID) {
      const translated = event.active?.rect?.current?.translated;
      const layerEl = timelineRef.current?.querySelector(
        `.timeline-layer[data-layer-id="${fromLayerId}"] .layer-content`
      );
      if (translated && layerEl) {
        const sorted = [...fromLayer.clips].sort(
          (a, b) => (a.timelineStart ?? 0) - (b.timelineStart ?? 0)
        );
        const fromIndex = sorted.findIndex((c) => c.id === clipId);
        const clipEls = layerEl.querySelectorAll('.timeline-clip');
        const centerX = translated.left + translated.width / 2;
        let toIndex = 0;
        for (const sibling of sorted) {
          if (sibling.id === clipId) continue;
          const renderIndex = fromLayer.clips.findIndex(
            (c) => c.id === sibling.id
          );
          const el = clipEls[renderIndex];
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (rect.left + rect.width / 2 < centerX) toIndex += 1;
        }
        if (fromIndex >= 0 && toIndex !== fromIndex) {
          reorderClips(fromLayerId, fromIndex, toIndex);
        }
      }
    }

    setDraggedClip(null);
  };

  const handleTimelineClick = (e) => {
    if (e.target.closest('.timeline-clip')) return;

    const rect = e.currentTarget.getBoundingClientRect();
    const trackLeft = 40;
    const x = Math.max(0, e.clientX - rect.left - trackLeft);
    const usableWidth = rect.width - trackLeft;
    const newTime = (x / usableWidth) * totalDuration;

    const clamped = Math.max(0, Math.min(totalDuration, newTime));
    setCurrentTime(clamped);
    onSeek?.(clamped);
  };

  const handlePlayheadSeek = useCallback(
    (time) => {
      setCurrentTime(time);
      onSeek?.(time);
    },
    [setCurrentTime, onSeek]
  );

  const handleClipSelect = (clipId, layerId) => {
    selectClip(clipId, layerId);
    onClipSelect?.(clipId, layerId);
  };

  const handlePlayClick = () => {
    if (onPlayToggle) {
      onPlayToggle(!isPlaying);
    } else {
      setPlaying(!isPlaying);
    }
  };

  const clipCount = layers.reduce((n, layer) => n + layer.clips.length, 0);

  return (
    <div className="multi-layer-timeline" ref={timelineRef}>
      <div className="timeline-header">
        <h3>Timeline</h3>
        <div className="timeline-controls">
          <button
            type="button"
            className={`play-button ${isPlaying ? 'playing' : ''}`}
            onClick={handlePlayClick}
            disabled={clipCount === 0}
          >
            {isPlaying ? '⏸' : '▶'}
          </button>
          <button
            type="button"
            className="secondary"
            onClick={handleSplit}
            disabled={!selectedClip}
            title="Split at playhead (S)"
          >
            ✂️ Split
          </button>
          <button
            type="button"
            className="secondary"
            onClick={handleDuplicate}
            disabled={!selectedClip}
            title="Duplicate clip (Ctrl+D)"
          >
            ⧉ Duplicate
          </button>
          <span className="time-display">
            {formatTime(currentTime)} / {formatTime(totalDuration)}
          </span>
        </div>
      </div>

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        <div
          className={`timeline-content ${fileDragOver ? 'file-drag-over' : ''}`}
          ref={trackRef}
          onClick={handleTimelineClick}
          onDragEnter={handleFileDragEnter}
          onDragOver={handleFileDragOver}
          onDragLeave={handleFileDragLeave}
          onDrop={handleFileDrop}
          role="presentation"
        >
          {fileDragOver && (
            <div className="timeline-drop-overlay" aria-hidden="true">
              <span>Drop files on a track to import</span>
            </div>
          )}
          <div className="time-ruler">
            {Array.from(
              { length: Math.ceil(totalDuration / 10) + 1 },
              (_, i) => (
                <div
                  key={i}
                  className="time-marker"
                  style={{ left: `${(i * 10 / totalDuration) * 100}%` }}
                >
                  {formatTime(i * 10)}
                </div>
              )
            )}
          </div>

          <div className="layers-container">
            {layers.map((layer) => (
              <TimelineLayer
                key={layer.id}
                layer={layer}
                totalDuration={totalDuration}
                selectedClip={selectedClip}
                selectedLayer={selectedLayer}
                onSelectClip={handleClipSelect}
                onTrimChange={handleTrimChange}
                onLayerMute={handleLayerMute}
                onLayerLock={handleLayerLock}
                onLayerSolo={handleLayerSolo}
                onLayerRemove={handleLayerRemove}
              />
            ))}
          </div>

          <TimelinePlayhead
            currentTime={currentTime}
            totalDuration={totalDuration}
            onSeek={handlePlayheadSeek}
          />
        </div>

        <DragOverlay>
          {draggedClip && (
            <div className="dragging-clip">
              <div className="clip-preview">
                <div className="clip-name">{draggedClip.name}</div>
                <div className="clip-duration">
                  {formatTime(clipTrimmedDuration(draggedClip))}
                </div>
              </div>
            </div>
          )}
        </DragOverlay>
      </DndContext>

      <div className="timeline-footer">
        <button
          type="button"
          className="add-layer-btn"
          onClick={handleAddVideoLayer}
        >
          + Video Track
        </button>
        <button
          type="button"
          className="add-layer-btn secondary"
          onClick={handleAddAudioLayer}
        >
          + Audio Track
        </button>
        <div className="layer-info">
          {layers.length} layer{layers.length !== 1 ? 's' : ''} •{' '}
          {Math.round(totalDuration)}s total
        </div>
      </div>
    </div>
  );
}
