import React from 'react';
import { TRANSITION_TYPES } from '../utils/exportTransitions.js';

function fmt(seconds) {
  if (seconds == null || Number.isNaN(seconds)) {
    return '0:00.0';
  }

  const mins = Math.floor(seconds / 60);
  const secs = (seconds % 60).toFixed(1).padStart(4, '0');

  return `${mins}:${secs}`;
}

export default function TransitionControls({
  selectedClipId,
  clip,
  isFirstClip,
  onMainTrack,
  onFadeChange,
  onEffectChange,
  onTransitionChange,
}) {
  if (!selectedClipId || !clip) {
    return (
      <div className="transition-controls empty">
        <p className="muted">Select a video clip to edit transitions.</p>
      </div>
    );
  }

  const transitionIn = clip.transitionIn ?? { type: 'none', duration: 0.5 };

  return (
    <div className="transition-controls">
      <div className="panel-header">
        <h3>Transitions</h3>
      </div>

      <div className="transition-group">
        <label>
          Fade In
          <span className="time-badge">{fmt(clip.fadeIn || 0)}</span>
        </label>

        <div className="transition-row">
          <input
            type="range"
            min="0"
            max="2"
            step="0.1"
            value={clip.fadeIn || 0}
            onChange={(e) =>
              onFadeChange(selectedClipId, 'fadeIn', Number(e.target.value))
            }
          />

          <input
            type="number"
            min="0"
            max="2"
            step="0.1"
            value={clip.fadeIn || 0}
            onChange={(e) =>
              onFadeChange(selectedClipId, 'fadeIn', Number(e.target.value))
            }
          />
        </div>
      </div>

      <div className="transition-group">
        <label>
          Fade Out
          <span className="time-badge">{fmt(clip.fadeOut || 0)}</span>
        </label>

        <div className="transition-row">
          <input
            type="range"
            min="0"
            max="2"
            step="0.1"
            value={clip.fadeOut || 0}
            onChange={(e) =>
              onFadeChange(selectedClipId, 'fadeOut', Number(e.target.value))
            }
          />

          <input
            type="number"
            min="0"
            max="2"
            step="0.1"
            value={clip.fadeOut || 0}
            onChange={(e) =>
              onFadeChange(selectedClipId, 'fadeOut', Number(e.target.value))
            }
          />
        </div>
      </div>


      <div className="transition-group">
        <label>
          Transition In
          <span className="time-badge">
            {TRANSITION_TYPES.find((t) => t.id === transitionIn.type)?.label ??
              'None (hard cut)'}
          </span>
        </label>

        {!onMainTrack ? (
          <p className="muted">
            Boundary transitions apply to clips on the main video track.
          </p>
        ) : isFirstClip ? (
          <p className="muted">
            This is the first clip on the track — nothing plays into it.
          </p>
        ) : (
          <>
            <div className="transition-row">
              <select
                value={transitionIn.type}
                onChange={(e) =>
                  onTransitionChange(selectedClipId, { type: e.target.value })
                }
              >
                {TRANSITION_TYPES.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label}
                  </option>
                ))}
              </select>
            </div>

            {transitionIn.type !== 'none' && (
              <div className="transition-row">
                <input
                  type="range"
                  min="0.1"
                  max="2"
                  step="0.1"
                  value={transitionIn.duration || 0.5}
                  onChange={(e) =>
                    onTransitionChange(selectedClipId, {
                      duration: Number(e.target.value),
                    })
                  }
                />

                <input
                  type="number"
                  min="0.1"
                  max="2"
                  step="0.1"
                  value={transitionIn.duration || 0.5}
                  onChange={(e) =>
                    onTransitionChange(selectedClipId, {
                      duration: Number(e.target.value),
                    })
                  }
                />
              </div>
            )}
          </>
        )}
      </div>

      <div className="transition-note">
        <small>
          Fades and transitions are applied during export via FFmpeg
          filters. Crossfade and Wipe overlap the join, so the export
          runs that much shorter; Dip to black keeps the full length.
        </small>
      </div>
    </div>
  );
}
