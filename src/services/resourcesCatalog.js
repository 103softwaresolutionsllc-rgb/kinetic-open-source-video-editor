// Resources shelf catalog + session store (Resources Phase 2).
//
// The starter pack below is served from public/assets (referenced
// root-absolute, the same way App.jsx references /assets/kinetic-logo.png
// and the export fetches /fonts/Roboto-Regular.ttf):
//   • LUTs     — scripts/generate-starter-luts.mjs → public/assets/luts/
//   • Overlays — scripts/generate-overlays.mjs     → public/assets/overlays/
//   • SFX      — Kenney audio packs (CC0 1.0), conditioned to MP3 with
//                ffmpeg → public/assets/sfx/; per-file provenance in
//                public/assets/sfx/PROVENANCE.md
// scripts/verify-resources.mjs cross-checks the LUT/overlay catalog
// against the files on disk, and scripts/verify-sfx-starters.mjs does
// the same for the sounds, so the two can't drift apart unnoticed.
//
// Imported items live in the store at the bottom of this module — a
// module-level list, the same pattern as the LUT registry — so they
// survive the shelf panel closing and reopening. Since Phase 3b they
// also survive the tab closing: shelfStorage.js keeps the imported
// files (NOT the bundled starters — those ship with the app) plus the
// collections in the browser's file store, and bootstrapShelf() below
// rehydrates this list from it on load. Items the browser couldn't keep
// (quota, or a browser with no file store) stay session-only, flagged
// `persisted: false`, and the shelf says which is which.

export const STARTER_LUTS = [
  {
    id: 'cinematic',
    name: 'Cinematic',
    file: 'cinematic.cube',
    blurb: "Kinetic's Cinematic preset grade as a LUT (color only — the preset's vignette is spatial and isn't in the file).",
  },
  {
    id: 'warm',
    name: 'Warm',
    file: 'warm.cube',
    blurb: "Kinetic's Warm Tone preset grade as a LUT.",
  },
  {
    id: 'cool',
    name: 'Cool',
    file: 'cool.cube',
    blurb: "Kinetic's Cool Tone preset grade as a LUT.",
  },
  {
    id: 'vivid',
    name: 'Vivid',
    file: 'vivid.cube',
    blurb: "Kinetic's Vivid preset grade as a LUT.",
  },
  {
    id: 'teal-orange',
    name: 'Teal & Orange',
    file: 'teal-orange.cube',
    blurb: 'A split tone made for this pack: shadows toward teal, highlights toward warm orange, skin-range hues protected.',
  },
];

export const STARTER_OVERLAYS = [
  {
    id: 'film-grain',
    name: 'Film Grain',
    file: 'film-grain.webm',
    blurb: 'Animated grain in a transparent layer — merge it over footage in the Node Graph.',
  },
  {
    id: 'dust-scratches',
    name: 'Dust & Scratches',
    file: 'dust-scratches.webm',
    blurb: 'Flecks and hairline scratches over transparency, like aged film.',
  },
  {
    id: 'light-leak',
    name: 'Light Leak',
    file: 'light-leak.webm',
    blurb: 'Warm light blooms drifting across a transparent layer. Loops seamlessly.',
  },
  {
    id: 'vignette-pulse',
    name: 'Vignette Pulse',
    file: 'vignette-pulse.webm',
    blurb: 'Edges that slowly darken and breathe over your footage. Loops seamlessly.',
  },
];

// SFX starters (Phase 4): Kenney sounds, CC0 1.0 — see
// public/assets/sfx/PROVENANCE.md for the per-file record. MP3 because
// Safari's <audio> won't play the OGG Vorbis Kenney ships; conditioned
// (dead air trimmed, peaks at −3 dBFS) so they sit evenly together.
export const STARTER_SFX = [
  {
    id: 'ui-click',
    name: 'UI Click',
    file: 'ui-click.mp3',
    blurb: 'A short, clean click for buttons and selections.',
  },
  {
    id: 'back',
    name: 'Back',
    file: 'back.mp3',
    blurb: 'A soft reverse blip for going back or cancelling.',
  },
  {
    id: 'pop',
    name: 'Pop',
    file: 'pop.mp3',
    blurb: 'A light pluck-pop for things appearing or being picked up.',
  },
  {
    id: 'whoosh',
    name: 'Whoosh',
    file: 'whoosh.mp3',
    blurb: 'A quick upward sweep for transitions and reveals.',
  },
  {
    id: 'riser',
    name: 'Riser',
    file: 'riser.mp3',
    blurb: 'A rising sweep that builds into the next moment.',
  },
  {
    id: 'sweep-down',
    name: 'Sweep Down',
    file: 'sweep-down.mp3',
    blurb: 'A falling sweep for exits and dismissals.',
  },
  {
    id: 'success-chime',
    name: 'Success Chime',
    file: 'success-chime.mp3',
    blurb: 'A bright confirmation for finished, saved, done.',
  },
  {
    id: 'error',
    name: 'Error',
    file: 'error.mp3',
    blurb: "A low error tone — something didn't work.",
  },
  {
    id: 'notification-ding',
    name: 'Notification Ding',
    file: 'notification-ding.mp3',
    blurb: 'A gentle ding for notifications and reminders.',
  },
  {
    id: 'soft-impact',
    name: 'Soft Impact',
    file: 'soft-impact.mp3',
    blurb: 'A soft thud for gentle landings and bumps.',
  },
  {
    id: 'pickup',
    name: 'Pickup',
    file: 'pickup.mp3',
    blurb: 'A rising sparkle for pickups, points, and rewards.',
  },
  {
    id: 'toggle',
    name: 'Toggle',
    file: 'toggle.mp3',
    blurb: 'A chunky switch sound for toggles and settings.',
  },
  {
    id: 'drop',
    name: 'Drop',
    file: 'drop.mp3',
    blurb: 'A soft drop for placing or setting something down.',
  },
];

export function lutAssetUrl(file) {
  return `/assets/luts/${file}`;
}

export function overlayAssetUrl(file) {
  return `/assets/overlays/${file}`;
}

export function sfxAssetUrl(file) {
  return `/assets/sfx/${file}`;
}

// ── Store for imported shelf items ───────────────────────────────────────────
// Items: { key, kind: 'lut'|'overlay'|'sfx', name, file (File), url
// (object URL for overlay/sfx previews), lutId (registered LUT id, luts
// only), persisted (kept between visits by shelfStorage), shelfId (the
// shelf store's item id — for LUTs this is the registry id itself) }.
// Files are kept so "Add to timeline" can hand the exact File to the
// editor's normal import path.

import {
  createShelfStore,
  detectBrowserBackend,
} from './shelfStorage.js';
import {
  registerLutWithId,
  removeLut as unregisterLut,
} from './lutRegistry.js';

const importedItems = [];
let importCounter = 0;

export function addImportedItem(item) {
  importCounter += 1;
  const stored = { ...item, key: `imported-${importCounter}` };
  importedItems.push(stored);
  return stored;
}

export function listImportedItems(kind) {
  return importedItems.filter((item) => item.kind === kind);
}

// ── Shelf persistence (Phase 3b) ─────────────────────────────────────────────

let shelfStore = null;
let shelfBackendKind = null;
let bootstrapPromise = null;

function getShelfStore() {
  if (!shelfStore) shelfStore = createShelfStore(detectBrowserBackend());
  return shelfStore;
}

/** 'opfs' | 'cache' | 'memory' once bootstrapShelf() has run, else null. */
export function getShelfBackendKind() {
  return shelfBackendKind;
}

/** Collection membership key for a bundled starter LUT. */
export function starterLutKey(entry) {
  return `starter:${entry.id}`;
}

export function isStarterLutKey(key) {
  return (
    typeof key === 'string' &&
    STARTER_LUTS.some((entry) => starterLutKey(entry) === key)
  );
}

const MEDIA_TYPES = {
  webm: 'video/webm',
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  m4v: 'video/mp4',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
};

function extOfFile(file) {
  const fromName = /\.([a-z0-9]{1,5})$/i.exec(file?.name ?? '')?.[1];
  if (fromName) return fromName.toLowerCase();
  const fromType = Object.entries(MEDIA_TYPES).find(
    ([, type]) => type === file?.type
  )?.[0];
  return fromType ?? 'bin';
}

/**
 * Load persisted shelf items into the session store, once. Persisted
 * LUTs re-register under their stored ids (the stable-id rule), so a
 * reopened project's clips find them loaded; persisted overlays and
 * sounds come back as Files rebuilt from the stored bytes. Returns
 * { backendKind } — 'memory' means this browser keeps nothing.
 */
export function bootstrapShelf() {
  if (!bootstrapPromise) {
    bootstrapPromise = (async () => {
      const store = getShelfStore();
      shelfBackendKind = await store.getBackendKind();
      const { items } = await store.load({ isKnownLutKey: isStarterLutKey });
      for (const item of items) {
        try {
          const bytes = await store.readItemBytes(item);
          if (!bytes) continue;
          if (item.kind === 'lut') {
            const { name } = registerLutWithId(
              item.id,
              item.name,
              new TextDecoder().decode(bytes)
            );
            addImportedItem({
              kind: 'lut',
              name,
              file: new File([bytes], `${item.name}.cube`, {
                type: 'text/plain',
              }),
              lutId: item.id,
              persisted: true,
              shelfId: item.id,
            });
          } else {
            const file = new File([bytes], item.name, {
              type: MEDIA_TYPES[item.ext] ?? '',
            });
            addImportedItem({
              kind: item.kind,
              name: item.name,
              file,
              url: URL.createObjectURL(file),
              persisted: true,
              shelfId: item.id,
            });
          }
        } catch {
          // A stored file Kinetic can no longer read (corrupt bytes, a
          // LUT that no longer parses): drop it from the store rather
          // than surface a broken shelf entry.
          await store.removeItem(item.id).catch(() => {});
        }
      }
      return { backendKind: shelfBackendKind };
    })();
  }
  return bootstrapPromise;
}

/**
 * Keep an imported LUT's file between visits, under its registry id.
 * Returns { persisted, notice } — notice is the line to show when the
 * browser refused the write.
 */
export async function persistLutImport({ id, name, text }) {
  const { persisted, notice } = await getShelfStore().addItem({
    id,
    kind: 'lut',
    name,
    ext: 'cube',
    data: text,
  });
  return { persisted, notice };
}

/** Same, for an imported overlay or sound File. Returns { id, persisted, notice }. */
export async function persistMediaImport({ kind, name, file }) {
  const { item, persisted, notice } = await getShelfStore().addItem({
    kind,
    name,
    ext: extOfFile(file),
    data: file,
  });
  return { id: item.id, persisted, notice };
}

/**
 * Remove an imported item everywhere: the session list, its stored file
 * + manifest entry (when persisted), its collection memberships, and —
 * for LUTs — the registry. Returns the removed item, or null.
 */
export async function removeImportedItem(key) {
  const index = importedItems.findIndex((item) => item.key === key);
  if (index === -1) return null;
  const [item] = importedItems.splice(index, 1);
  if (item.url) URL.revokeObjectURL(item.url);
  const store = getShelfStore();
  if (item.kind === 'lut' && item.lutId) {
    unregisterLut(item.lutId);
    if (item.persisted) await store.removeItem(item.lutId).catch(() => {});
    else await store.forgetLut(item.lutId).catch(() => {});
  } else if (item.persisted && item.shelfId) {
    await store.removeItem(item.shelfId).catch(() => {});
  }
  return item;
}

// ── LUT collections (Phase 3b) ───────────────────────────────────────────────
// Collections live in the shelf manifest (metadata about files, stored
// as a file). Membership keys: a LUT's registry id for imported LUTs,
// `starter:<id>` for the bundled ones.

export function listCollections() {
  return shelfStore ? shelfStore.getCollections() : [];
}

export function createShelfCollection(name) {
  return getShelfStore().createCollection(name);
}

export function deleteShelfCollection(id) {
  return getShelfStore().deleteCollection(id);
}

export function addLutToCollection(collectionId, lutKey) {
  return getShelfStore().addToCollection(collectionId, lutKey);
}

export function removeLutFromCollection(collectionId, lutKey) {
  return getShelfStore().removeFromCollection(collectionId, lutKey);
}
