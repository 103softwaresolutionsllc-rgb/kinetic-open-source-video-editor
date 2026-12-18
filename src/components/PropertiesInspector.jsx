import React, { useEffect, useRef, useState } from 'react';
import { EFFECT_PRESETS, resolveClipGrade } from '../utils/videoEffects.js';
import { hasLut, registerLut } from '../services/lutRegistry.js';
import { clipTrimmedDuration } from '../utils/clipTimeline.js';
import {
  formatTimeInput,
  parseTimeInput,
} from '../utils/clipTimingInput.js';

function fmt(seconds) {
  if (seconds == null || !Number.isFinite(seconds)) return null;
  const mins = Math.floor(seconds / 60);
  const secs = (seconds % 60).toFixed(1).padStart(4, '0');
  return `${mins}:${secs}`;
}

function clipLength(clip) {
  if (Number.isFinite(clip?.end) && Number.isFinite(clip?.start)) {
    return clip.end - clip.start;
  }
  if (Number.isFinite(clip?.duration)) return clip.duration;
  return null;
}

/**
 * Properties inspector (R2): the selected clip's identity and timing,
 * plus — for video clips — its color grade. Grade values are read
 * through resolveClipGrade — the same unified model the preview
 * compositor and the exporter use — and written through the editor's
 * existing effect-change handler, so what is set here is what renders
 * in both. Timing values (Start, Duration) are typed as m:ss.s or
 * plain seconds and written through the timing handlers, which commit
 * through the same timeline state paths as a drag or a resize. Audio
 * clips have no picture to grade, so for them the inspector shows
 * identity and timing only. Fades stay in TransitionControls (bin);
 * text overlays and audio gain keep their own panels.
 */
export default function PropertiesInspector({
  clip,
  isAudio = false,
  onEffectChange,
  onStartChange,
  onDurationChange,
  onMainTrack,
}) {
  const lutFileRef = useRef(null);
  const [lutError, setLutError] = useState(null);
  // Drafts hold the text being typed; null means "show the clip's
  // current value". A commit (Enter or blur) parses the draft — an
  // invalid draft is simply dropped, so the field reverts to the
  // clip's real value instead of moving anything.
  const [startDraft, setStartDraft] = useState(null);
  const [durationDraft, setDurationDraft] = useState(null);

  useEffect(() => {
    setLutError(null);
    setStartDraft(null);
    setDurationDraft(null);
  }, [clip?.id]);

  const startSeconds = clip?.timelineStart ?? 0;
  const durationSeconds = clip ? clipTrimmedDuration(clip) : 0;

  const commitStart = () => {
    if (!clip || startDraft == null) return;
    const parsed = parseTimeInput(startDraft);
    setStartDraft(null);
    if (parsed != null && Math.abs(parsed - startSeconds) > 0.001) {
      onStartChange?.(clip.id, parsed);
    }
  };

  const commitDuration = () => {
    if (!clip || durationDraft == null) return;
    const parsed = parseTimeInput(durationDraft);
    setDurationDraft(null);
    if (parsed != null && Math.abs(parsed - durationSeconds) > 0.001) {
      onDurationChange?.(clip.id, parsed);
    }
  };

  const timeFieldKeys = (commit, revert) => ({
    onKeyDown: (e) => {
      if (e.key === 'Enter') e.currentTarget.blur();
      if (e.key === 'Escape') revert();
    },
    onBlur: commit,
  });

  if (!clip) {
    return (
      <aside className="properties-inspector" aria-label="Properties">
        <h3>Properties</h3>
        <p className="muted">
          Select a clip in the bin or timeline to edit its properties.
        </p>
      </aside>
    );
  }

  const grade = isAudio ? null : resolveClipGrade(clip);
  const length = fmt(clipLength(clip));
  const lutLoaded = grade?.lutId ? hasLut(grade.lutId) : false;

  const handleLutFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const { id, name } = registerLut(file.name, text);
      // Importing (or re-importing) points the clip at the new
      // registration — LUT data is session-held, so a reopened project
      // picks its LUT up again by importing the file once more.
      onEffectChange(clip.id, 'lutId', id);
      onEffectChange(clip.id, 'lutName', name);
      setLutError(null);
    } catch (err) {
      setLutError(err.message);
    }
  };

  const handleLutRemove = () => {
    onEffectChange(clip.id, 'lutId', null);
    onEffectChange(clip.id, 'lutName', null);
    setLutError(null);
  };

  return (
    <aside className="properties-inspector" aria-label="Properties">
      <h3>Properties</h3>
      <div className="inspector-clip-name" title={clip.name || ''}>
        {isAudio ? '🎵' : '🎬'} {clip.name || 'Untitled clip'}
      </div>
      {length && (
        <div className="inspector-row">
          <span>Length</span>
          <span className="time-badge">{length}</span>
        </div>
      )}

      {onStartChange && (
        <div className="inspector-group">
          <label htmlFor="inspector-clip-start">Start</label>
          <input
            id="inspector-clip-start"
            type="text"
            inputMode="decimal"
            value={startDraft ?? formatTimeInput(startSeconds)}
            onChange={(e) => setStartDraft(e.target.value)}
            {...timeFieldKeys(commitStart, () => setStartDraft(null))}
          />
          {onMainTrack && (
            <div className="inspector-note">
              <small>
                Main track clips play back-to-back, so a start time moves
                this clip to the nearest place in the sequence.
              </small>
            </div>
          )}
        </div>
      )}

      {onDurationChange && (
        <div className="inspector-group">
          <label htmlFor="inspector-clip-duration">Duration</label>
          <input
            id="inspector-clip-duration"
            type="text"
            inputMode="decimal"
            value={durationDraft ?? formatTimeInput(durationSeconds)}
            onChange={(e) => setDurationDraft(e.target.value)}
            {...timeFieldKeys(commitDuration, () => setDurationDraft(null))}
          />
        </div>
      )}

      {!isAudio && (
        <>
      <div className="inspector-group">
        <label htmlFor="inspector-effect-preset">Effect Preset</label>
        <select
          id="inspector-effect-preset"
          value={grade.preset}
          onChange={(e) => onEffectChange(clip.id, 'effectPreset', e.target.value)}
        >
          {EFFECT_PRESETS.map((preset) => (
            <option key={preset.id} value={preset.id}>
              {preset.label}
            </option>
          ))}
        </select>
      </div>

      <div className="inspector-group">
        <label>
          Brightness
          <span className="time-badge">{grade.brightness.toFixed(2)}</span>
        </label>
        <input
          type="range"
          min="-0.5"
          max="0.5"
          step="0.05"
          value={grade.brightness}
          onChange={(e) =>
            onEffectChange(clip.id, 'brightness', Number(e.target.value))
          }
        />
      </div>

      <div className="inspector-group">
        <label>
          Contrast
          <span className="time-badge">{grade.contrast.toFixed(2)}</span>
        </label>
        <input
          type="range"
          min="0.5"
          max="2"
          step="0.05"
          value={grade.contrast}
          onChange={(e) =>
            onEffectChange(clip.id, 'contrast', Number(e.target.value))
          }
        />
      </div>

      <div className="inspector-group">
        <label>
          Saturation
          <span className="time-badge">{grade.saturation.toFixed(2)}</span>
        </label>
        <input
          type="range"
          min="0"
          max="2"
          step="0.05"
          value={grade.saturation}
          onChange={(e) =>
            onEffectChange(clip.id, 'saturation', Number(e.target.value))
          }
        />
      </div>

      <div className="inspector-group">
        <label>LUT</label>
        {grade.lutId == null && (
          <button type="button" onClick={() => lutFileRef.current?.click()}>
            Import LUT (.cube)
          </button>
        )}
        {grade.lutId != null && lutLoaded && (
          <>
            <div className="inspector-lut-name" title={grade.lutName || ''}>
              🎞️ {grade.lutName || 'Untitled LUT'}
            </div>
            <label>
              Intensity
              <span className="time-badge">{grade.lutMix.toFixed(2)}</span>
            </label>
            <input
              type="range"
              min="0"
              max="1"
              step="0.01"
              value={grade.lutMix}
              onChange={(e) =>
                onEffectChange(clip.id, 'lutMix', Number(e.target.value))
              }
            />
            <div className="inspector-lut-actions">
              <button type="button" onClick={() => lutFileRef.current?.click()}>
                Replace
              </button>
              <button type="button" onClick={handleLutRemove}>
                Remove
              </button>
            </div>
          </>
        )}
        {grade.lutId != null && !lutLoaded && (
          <>
            <div className="inspector-warning">
              “{grade.lutName || 'Untitled LUT'}” isn't loaded in this
              session. Import it again to use it — and to export this clip.
            </div>
            <button type="button" onClick={() => lutFileRef.current?.click()}>
              Import LUT (.cube)
            </button>
          </>
        )}
        {lutError && <div className="inspector-warning">{lutError}</div>}
        <input
          ref={lutFileRef}
          type="file"
          accept=".cube"
          style={{ display: 'none' }}
          onChange={handleLutFile}
        />
      </div>

      <div className="inspector-note">
        <small>
          Grades use the unified grade model — the preview and the export
          render exactly what is set here.
        </small>
      </div>
        </>
      )}
    </aside>
  );
}
