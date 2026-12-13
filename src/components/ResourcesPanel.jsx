import React, { useEffect, useRef, useState } from 'react';
import {
  STARTER_LUTS,
  STARTER_OVERLAYS,
  STARTER_SFX,
  lutAssetUrl,
  overlayAssetUrl,
  sfxAssetUrl,
  addImportedItem,
  listImportedItems,
  bootstrapShelf,
  persistLutImport,
  persistMediaImport,
  removeImportedItem,
  listCollections,
  createShelfCollection,
  deleteShelfCollection,
  addLutToCollection,
  removeLutFromCollection,
  starterLutKey,
} from '../services/resourcesCatalog.js';
import { STORAGE_UNAVAILABLE_NOTE } from '../services/shelfStorage.js';
import { getLut, registerLut } from '../services/lutRegistry.js';
import { sampleLut } from '../utils/lut.js';
import { isAudioFile, isVideoFile } from '../utils/clipTimeline.js';

// Resources shelf (Resources Phase 2): LUTs · Overlays · SFX.
//
// Every action reuses an existing editor path — nothing here is a side
// channel:
//   • Applying a LUT writes the clip's lutId/lutName through the same
//     onEffectChange handler the Properties inspector's LUT row uses, so
//     the unified grade model (preview + export) picks it up.
//   • "Add to timeline" hands a File to the editor's importMediaFiles
//     (via onAddMedia), the exact path the file pickers use — overlays
//     land on the video layer, sounds on the audio layer.
//   • Starter LUTs are fetched from public/assets and registered in the
//     session LUT registry like any imported .cube; starter overlays and
//     starter sounds are fetched and turned into Files. Starter sounds
//     (Phase 4) preview through the same SfxCard <audio> path as imported
//     ones. Imported items join the store in resourcesCatalog.js and
//     behave identically.
//   • Since Phase 3b, imported items are also kept between visits by
//     shelfStorage.js (files in the browser's file store — see that
//     module for the rules) and restored by bootstrapShelf(); LUTs can
//     be grouped into collections, which live in the same store.

// Starter LUTs are fetched + registered once per session, however often
// the shelf is opened and closed. Each LUT loads independently: one bad
// file must not sink the other four. A total failure is NOT cached —
// the previous version cached the first attempt's promise forever, so
// a single transient fetch failure left the tab on "Loading the
// bundled LUTs…" for the rest of the session with no way to retry.
let starterLutsPromise = null;
function loadStarterLuts() {
  if (!starterLutsPromise) {
    starterLutsPromise = Promise.allSettled(
      STARTER_LUTS.map(async (entry) => {
        const res = await fetch(lutAssetUrl(entry.file));
        if (!res.ok) {
          throw new Error(`Couldn't load the bundled ${entry.name} LUT.`);
        }
        const text = await res.text();
        const { id, parsed } = registerLut(entry.name, text);
        return { entry, lutId: id, parsed };
      })
    ).then((results) => {
      const loaded = results
        .filter((r) => r.status === 'fulfilled')
        .map((r) => r.value);
      const failed = results.filter((r) => r.status === 'rejected');
      if (loaded.length === 0) {
        starterLutsPromise = null;
        throw (
          failed[0]?.reason ??
          new Error("Couldn't load the bundled LUTs.")
        );
      }
      return { loaded, failedCount: failed.length };
    });
  }
  return starterLutsPromise;
}

function hslToRgb(h, s, l) {
  const f = (n) => {
    const k = (n + h * 12) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

// A LUT card's preview: a standard test strip (hue sweep over a lightness
// range, with a neutral ramp along the bottom) run through the LUT with
// the JS sampler. No media involved — what you see is the LUT's own math.
function LutStrip({ parsed }) {
  const ref = useRef(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !parsed) return;
    const w = canvas.width;
    const h = canvas.height;
    const ctx = canvas.getContext('2d');
    const img = ctx.createImageData(w, h);
    const sweepH = Math.floor(h * 0.72);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const rgb =
          y < sweepH
            ? hslToRgb(x / (w - 1), 0.75, 0.78 - 0.56 * (y / sweepH))
            : (() => {
                const v = x / (w - 1);
                return [v, v, v];
              })();
        const out = sampleLut(parsed, rgb[0], rgb[1], rgb[2]);
        const i = (y * w + x) * 4;
        img.data[i] = Math.round(out[0] * 255);
        img.data[i + 1] = Math.round(out[1] * 255);
        img.data[i + 2] = Math.round(out[2] * 255);
        img.data[i + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }, [parsed]);

  return (
    <canvas
      ref={ref}
      width={168}
      height={56}
      className="resource-lut-strip"
      aria-hidden="true"
    />
  );
}

function formatBytes(n) {
  if (n < 1024) return `${n} bytes`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// Blurb for an imported item: kept between visits, or session-only —
// the card says which, never a blend of the two.
function importedBlurb(item) {
  return item.persisted
    ? 'Imported — kept between visits on this browser.'
    : 'Imported — here for this session.';
}

// One card (and one <audio> player path) for every sound on the shelf:
// bundled starters pass their asset URL and no onRemove (starters ship
// with the app and can't be removed); imported sounds pass their object
// URL, the kept/session-only blurb, and a Remove handler.
function SfxCard({ name, url, blurb, onAdd, adding, onRemove }) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);

  const togglePlay = () => {
    const audio = audioRef.current;
    if (!audio) return;
    if (playing) audio.pause();
    else audio.play();
  };

  return (
    <div className="resource-card">
      <div className="resource-audio-preview">
        <audio
          ref={audioRef}
          src={url}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
        />
        <button type="button" onClick={togglePlay}>
          {playing ? 'Pause' : 'Play'}
        </button>
      </div>
      <div className="resource-name" title={name}>
        {name}
      </div>
      <p className="resource-blurb">{blurb}</p>
      <div className="resource-actions">
        <button type="button" onClick={onAdd} disabled={adding}>
          {adding ? 'Adding…' : 'Add to timeline'}
        </button>
        {onRemove && (
          <button type="button" onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
    </div>
  );
}

const TABS = [
  { id: 'luts', label: 'LUTs' },
  { id: 'overlays', label: 'Overlays' },
  { id: 'sfx', label: 'SFX' },
];

const IMPORT_LABELS = {
  luts: 'Import LUT (.cube)',
  overlays: 'Import video',
  sfx: 'Import audio',
};

export default function ResourcesPanel({
  selectedClip,
  onEffectChange,
  onAddMedia,
}) {
  const [tab, setTab] = useState('luts');
  const [starterLuts, setStarterLuts] = useState(null);
  const [starterLutsFailed, setStarterLutsFailed] = useState(false);
  const [lutLoadTick, setLutLoadTick] = useState(0);
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [addingKey, setAddingKey] = useState(null);
  const [, setImportTick] = useState(0);
  const fileInputRef = useRef(null);
  // Shelf persistence (Phase 3b): which backend keeps imported items
  // ('opfs' | 'cache' | 'memory' = session-only), the site's total
  // storage usage for the footer, and the LUT collection UI state.
  const [backendKind, setBackendKind] = useState(null);
  const [storageUsage, setStorageUsage] = useState(null);
  const [activeCollectionId, setActiveCollectionId] = useState(null);
  const [creatingCollection, setCreatingCollection] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');

  const refresh = () => setImportTick((n) => n + 1);

  useEffect(() => {
    let cancelled = false;
    loadStarterLuts()
      .then(({ loaded, failedCount }) => {
        if (cancelled) return;
        setStarterLuts(loaded);
        setStarterLutsFailed(false);
        if (failedCount > 0) {
          setError(
            `${failedCount} of the bundled LUTs couldn't be loaded; the rest are on the shelf.`
          );
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setStarterLutsFailed(true);
          setError(err.message);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [lutLoadTick]);

  useEffect(() => {
    let cancelled = false;
    bootstrapShelf()
      .then(({ backendKind: kind }) => {
        if (cancelled) return;
        setBackendKind(kind);
        refresh();
        if (kind !== 'memory' && typeof navigator !== 'undefined' && navigator.storage?.estimate) {
          navigator.storage
            .estimate()
            .then((est) => {
              if (!cancelled && typeof est?.usage === 'number') {
                setStorageUsage(est.usage);
              }
            })
            .catch(() => {});
        }
      })
      .catch(() => {
        // Bootstrap failing must not take the shelf down: imported items
        // simply stay session-only, which 'memory' already says.
        if (!cancelled) setBackendKind('memory');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const importedLuts = listImportedItems('lut');
  const importedOverlays = listImportedItems('overlay');
  const importedSfx = listImportedItems('sfx');

  const collections = listCollections();
  const activeCollection =
    collections.find((c) => c.id === activeCollectionId) ?? null;
  const inActiveCollection = (lutKey) =>
    !activeCollection || activeCollection.lutIds.includes(lutKey);
  const visibleStarterLuts = (starterLuts ?? []).filter(({ entry }) =>
    inActiveCollection(starterLutKey(entry))
  );
  const visibleImportedLuts = importedLuts.filter((item) =>
    inActiveCollection(item.lutId)
  );

  const applyLut = (lutId, lutName) => {
    if (!selectedClip) return;
    onEffectChange(selectedClip.id, 'lutId', lutId);
    onEffectChange(selectedClip.id, 'lutName', lutName);
    setError(null);
    setStatus(
      `Applied ${lutName} to "${selectedClip.name || 'Untitled clip'}". ` +
        'You can blend it with the Intensity slider in Properties.'
    );
  };

  const addMedia = async (key, files, type, displayName) => {
    setAddingKey(key);
    try {
      await onAddMedia(files, type);
      setError(null);
      setStatus(`Added ${displayName} to the timeline.`);
    } catch (err) {
      setError(`Couldn't add ${displayName}: ${err.message}`);
    } finally {
      setAddingKey(null);
    }
  };

  const addBundledOverlay = async (entry) => {
    setAddingKey(entry.id);
    try {
      const res = await fetch(overlayAssetUrl(entry.file));
      if (!res.ok) {
        throw new Error(`Couldn't load the bundled ${entry.name} overlay.`);
      }
      const blob = await res.blob();
      const file = new File([blob], entry.file, { type: 'video/webm' });
      await onAddMedia([file], 'video');
      setError(null);
      setStatus(`Added ${entry.name} to the timeline.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setAddingKey(null);
    }
  };

  const addBundledSfx = async (entry) => {
    setAddingKey(entry.id);
    try {
      const res = await fetch(sfxAssetUrl(entry.file));
      if (!res.ok) {
        throw new Error(`Couldn't load the bundled ${entry.name} sound.`);
      }
      const blob = await res.blob();
      const file = new File([blob], entry.file, { type: 'audio/mpeg' });
      await onAddMedia([file], 'audio');
      setError(null);
      setStatus(`Added ${entry.name} to the timeline.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setAddingKey(null);
    }
  };

  const handleImportFiles = async (e) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    if (!files.length) return;
    setError(null);

    if (tab === 'luts') {
      for (const file of files) {
        try {
          const text = await file.text();
          const { id, name } = registerLut(file.name, text);
          // Keep the file between visits under the registry id — the
          // stable-id rule is what lets reopened projects find it.
          const { persisted, notice } = await persistLutImport({
            id,
            name,
            text,
          });
          addImportedItem({
            kind: 'lut',
            name,
            file,
            lutId: id,
            persisted,
            shelfId: id,
          });
          if (notice) setStatus(notice);
          else if (persisted) {
            setStatus(`Imported ${name}. It's kept on this shelf between visits.`);
          } else {
            setStatus(`Imported ${name}. It's on the shelf for this session.`);
          }
        } catch (err) {
          setError(err.message);
        }
      }
    } else if (tab === 'overlays' || tab === 'sfx') {
      const isOverlay = tab === 'overlays';
      const usable = files.filter(isOverlay ? isVideoFile : isAudioFile);
      if (!usable.length) {
        setError(
          isOverlay
            ? "That file isn't a video Kinetic can use. Try an MP4 or WebM."
            : "That file isn't an audio file Kinetic can use. Try an MP3 or WAV."
        );
        return;
      }
      let notice = null;
      let allPersisted = true;
      for (const file of usable) {
        const result = await persistMediaImport({
          kind: isOverlay ? 'overlay' : 'sfx',
          name: file.name,
          file,
        });
        if (result.notice) notice = result.notice;
        if (!result.persisted) allPersisted = false;
        addImportedItem({
          kind: isOverlay ? 'overlay' : 'sfx',
          name: file.name,
          file,
          url: URL.createObjectURL(file),
          persisted: result.persisted,
          shelfId: result.id,
        });
      }
      if (notice) setStatus(notice);
      else if (allPersisted) {
        setStatus('Imported to the shelf — kept between visits on this browser.');
      } else {
        setStatus('Imported to the shelf for this session.');
      }
    }
    refresh();
  };

  const handleRemoveItem = async (item) => {
    await removeImportedItem(item.key);
    setError(null);
    setStatus(`Removed ${item.name} from the shelf.`);
    refresh();
  };

  const handleCreateCollection = async () => {
    const name = newCollectionName.trim();
    if (!name) return;
    const collection = await createShelfCollection(name);
    setNewCollectionName('');
    setCreatingCollection(false);
    setActiveCollectionId(collection.id);
    setError(null);
    setStatus(
      `Created the collection "${collection.name}". Add LUTs to it from any LUT card.`
    );
    refresh();
  };

  const handleDeleteActiveCollection = async () => {
    if (!activeCollection) return;
    await deleteShelfCollection(activeCollection.id);
    setError(null);
    setStatus(
      `Deleted the collection "${activeCollection.name}". Its LUTs are still on the shelf.`
    );
    setActiveCollectionId(null);
    refresh();
  };

  const handleAddToCollection = async (collectionId, lutKey) => {
    await addLutToCollection(collectionId, lutKey);
    refresh();
  };

  const handleRemoveFromCollection = async (lutKey) => {
    if (!activeCollection) return;
    await removeLutFromCollection(activeCollection.id, lutKey);
    refresh();
  };

  const renderLutCard = ({
    key,
    name,
    blurb,
    parsed,
    lutId,
    lutKey,
    removable = false,
    onRemove,
  }) => (
    <div className="resource-card" key={key}>
      <LutStrip parsed={parsed} />
      <div className="resource-name" title={name}>
        {name}
      </div>
      {blurb && <p className="resource-blurb">{blurb}</p>}
      <div className="resource-actions">
        <button
          type="button"
          disabled={!selectedClip}
          onClick={() => applyLut(lutId, name)}
        >
          Apply to selected clip
        </button>
        {removable && (
          <button type="button" onClick={onRemove}>
            Remove
          </button>
        )}
      </div>
      {collections.length > 0 &&
        (activeCollection?.lutIds.includes(lutKey) ? (
          <button
            type="button"
            className="resource-collection-btn"
            onClick={() => handleRemoveFromCollection(lutKey)}
          >
            Remove from collection
          </button>
        ) : (
          <select
            className="resource-collection-select"
            value=""
            aria-label={`Add ${name} to a collection`}
            onChange={(e) => {
              if (e.target.value) {
                handleAddToCollection(e.target.value, lutKey);
              }
            }}
          >
            <option value="">Add to collection…</option>
            {collections.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        ))}
    </div>
  );

  return (
    <section className="resources-panel" aria-label="Resources">
      <div className="resources-header">
        <h3>Resources</h3>
        <div className="resources-tabs" role="tablist" aria-label="Resource types">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={tab === t.id ? 'active' : ''}
              onClick={() => setTab(t.id)}
            >
              {t.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="resources-import-btn"
          onClick={() => fileInputRef.current?.click()}
        >
          {IMPORT_LABELS[tab]}
        </button>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={
            tab === 'luts'
              ? '.cube'
              : tab === 'overlays'
                ? 'video/*'
                : 'audio/*,.mp3,.wav,.ogg,.m4a,.aac,.flac'
          }
          style={{ display: 'none' }}
          onChange={handleImportFiles}
        />
      </div>

      {backendKind === 'memory' && (
        <p className="resources-hint">{STORAGE_UNAVAILABLE_NOTE}</p>
      )}
      {status && (
        <p className="resources-status" role="status">
          {status}
        </p>
      )}
      {error && <p className="resources-error">{error}</p>}

      {tab === 'luts' && (
        <>
          {!selectedClip && (
            <p className="resources-hint">
              Select a clip first — then Apply puts the look on it.
            </p>
          )}
          <div className="resources-collections">
            <div className="resources-chips">
              <button
                type="button"
                className={!activeCollection ? 'active' : ''}
                onClick={() => setActiveCollectionId(null)}
              >
                All LUTs
              </button>
              {collections.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={activeCollection?.id === c.id ? 'active' : ''}
                  onClick={() => setActiveCollectionId(c.id)}
                >
                  {c.name}
                </button>
              ))}
            </div>
            {creatingCollection ? (
              <span className="resources-new-collection">
                <input
                  type="text"
                  value={newCollectionName}
                  placeholder="Collection name"
                  aria-label="Collection name"
                  onChange={(e) => setNewCollectionName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCreateCollection();
                    if (e.key === 'Escape') setCreatingCollection(false);
                  }}
                />
                <button
                  type="button"
                  onClick={handleCreateCollection}
                  disabled={!newCollectionName.trim()}
                >
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => setCreatingCollection(false)}
                >
                  Cancel
                </button>
              </span>
            ) : (
              <button
                type="button"
                onClick={() => setCreatingCollection(true)}
              >
                New collection
              </button>
            )}
            {activeCollection && (
              <button type="button" onClick={handleDeleteActiveCollection}>
                Delete collection
              </button>
            )}
          </div>
          {activeCollection &&
            starterLuts !== null &&
            visibleStarterLuts.length === 0 &&
            visibleImportedLuts.length === 0 && (
              <p className="resources-hint">
                Nothing in this collection yet. Use "Add to collection" on
                any LUT card to put it here.
              </p>
            )}
          <div className="resources-grid">
            {starterLuts === null && !starterLutsFailed && !activeCollection && (
              <p className="resources-hint">Loading the bundled LUTs…</p>
            )}
            {starterLuts === null && starterLutsFailed && !activeCollection && (
              <p className="resources-hint">
                The bundled LUTs couldn't be loaded.{' '}
                <button
                  type="button"
                  onClick={() => {
                    setStarterLutsFailed(false);
                    setError(null);
                    setLutLoadTick((n) => n + 1);
                  }}
                >
                  Retry
                </button>
              </p>
            )}
            {visibleStarterLuts.map(({ entry, lutId, parsed }) =>
              renderLutCard({
                key: entry.id,
                name: entry.name,
                blurb: entry.blurb,
                parsed,
                lutId,
                lutKey: starterLutKey(entry),
              })
            )}
            {visibleImportedLuts.map((item) =>
              renderLutCard({
                key: item.key,
                name: item.name,
                blurb: importedBlurb(item),
                parsed: getLut(item.lutId)?.parsed ?? null,
                lutId: item.lutId,
                lutKey: item.lutId,
                removable: true,
                onRemove: () => handleRemoveItem(item),
              })
            )}
          </div>
        </>
      )}

      {tab === 'overlays' && (
        <>
          <p className="resources-hint">
            Overlays are transparent layers. Add one to the timeline, then
            merge it over a clip in the Node Graph to lay it over your
            footage.
          </p>
          <div className="resources-grid">
            {STARTER_OVERLAYS.map((entry) => (
              <div className="resource-card" key={entry.id}>
                <div className="resource-video-wrap">
                  <video
                    src={overlayAssetUrl(entry.file)}
                    muted
                    loop
                    autoPlay
                    playsInline
                    preload="auto"
                  />
                </div>
                <div className="resource-name" title={entry.name}>
                  {entry.name}
                </div>
                <p className="resource-blurb">{entry.blurb}</p>
                <button
                  type="button"
                  disabled={addingKey === entry.id}
                  onClick={() => addBundledOverlay(entry)}
                >
                  {addingKey === entry.id ? 'Adding…' : 'Add to timeline'}
                </button>
              </div>
            ))}
            {importedOverlays.map((item) => (
              <div className="resource-card" key={item.key}>
                <div className="resource-video-wrap">
                  <video
                    src={item.url}
                    muted
                    loop
                    autoPlay
                    playsInline
                    preload="auto"
                  />
                </div>
                <div className="resource-name" title={item.name}>
                  {item.name}
                </div>
                <p className="resource-blurb">{importedBlurb(item)}</p>
                <div className="resource-actions">
                  <button
                    type="button"
                    disabled={addingKey === item.key}
                    onClick={() =>
                      addMedia(item.key, [item.file], 'video', item.name)
                    }
                  >
                    {addingKey === item.key ? 'Adding…' : 'Add to timeline'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemoveItem(item)}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      {tab === 'sfx' && (
        <>
          <p className="resources-hint">
            The bundled starters are everyday editing sounds (CC0 — see
            the provenance note in the pack). Import your own audio and
            it'll be kept here between visits on this browser.
          </p>
          <div className="resources-grid">
            {STARTER_SFX.map((entry) => (
              <SfxCard
                key={entry.id}
                name={entry.name}
                url={sfxAssetUrl(entry.file)}
                blurb={entry.blurb}
                adding={addingKey === entry.id}
                onAdd={() => addBundledSfx(entry)}
              />
            ))}
            {importedSfx.map((item) => (
              <SfxCard
                key={item.key}
                name={item.name}
                url={item.url}
                blurb={importedBlurb(item)}
                adding={addingKey === item.key}
                onAdd={() => addMedia(item.key, [item.file], 'audio', item.name)}
                onRemove={() => handleRemoveItem(item)}
              />
            ))}
          </div>
        </>
      )}

      {storageUsage !== null && backendKind !== 'memory' && (
        <p className="resources-footer">
          This site is using about {formatBytes(storageUsage)} of this
          browser's storage in total, shelf items included.
        </p>
      )}
    </section>
  );
}
