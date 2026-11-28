// Shelf storage (Phase 3b) — imported Resources items kept as FILES.
//
// When a user imports a LUT, an overlay, or a sound into the Resources
// shelf, this module stores the actual file in the browser's file store
// so it is still there on the next visit:
//   shelf/manifest.json          items + collections (metadata, as a file)
//   shelf/luts/<id>.cube
//   shelf/overlays/<id>.<ext>
//   shelf/sfx/<id>.<ext>
// There is NO database involved — no IndexedDB, no blob store. The
// manifest is a JSON file; the items are the files themselves.
//
// Backends, in order:
//   1. OPFS (navigator.storage.getDirectory) — a real per-origin file
//      system; the items live in a `shelf/` directory.
//   2. Cache Storage (caches.open) — the browser's file cache under the
//      same manifest discipline, for browsers without OPFS.
//   3. An in-memory stand-in — nothing survives the session, and the
//      shelf says so out loud (STORAGE_UNAVAILABLE_NOTE). Persistence
//      never fails silently: a write that throws (quota, private mode)
//      leaves the item session-only and produces storageQuotaNotice().
//
// POLICY BOUNDARY — read this before "fixing" anything:
// ProjectStorage.js sets ALLOW_BROWSER_MEDIA_PERSISTENCE = false, which
// governs PROJECT media (the clip files inside saved projects): a public
// session must not leave a visitor's footage behind. That flag and that
// behavior are UNCHANGED by this module. The shelf store is a separate,
// deliberate carve-out for shelf items only — looks, overlays, and
// sounds a user chose to import into the shelf — authorized by Isaac on
// Nov 28, 2026. The two stores share nothing.
//
// Stable ids: a persisted LUT keeps the SAME id across sessions. The
// shelf registers persisted LUTs back into the LUT registry under their
// stored id at load, so a reopened project whose clips reference that id
// finds the LUT already loaded instead of asking for a re-import.
//
// The store's logic (manifest, collections, reconciliation) is written
// against a small backend interface — readFile / writeFile / deleteFile /
// listFiles over slash-separated paths — so scripts/verify-persistence.mjs
// can prove it in node against the in-memory backend.

// ── User-facing copy ─────────────────────────────────────────────────────────

export const STORAGE_UNAVAILABLE_NOTE =
  "This browser can't keep imported items between visits.";

export function storageQuotaNotice(name) {
  return (
    `Couldn't keep "${name}" between visits — the browser is out of ` +
    "room for stored items. It'll stay for this session."
  );
}

// ── Manifest ─────────────────────────────────────────────────────────────────

const MANIFEST_PATH = 'manifest.json';
const MANIFEST_VERSION = 1;
const KIND_DIRS = { lut: 'luts', overlay: 'overlays', sfx: 'sfx' };

export function shelfItemPath(item) {
  return `${KIND_DIRS[item.kind]}/${item.id}.${item.ext}`;
}

function emptyManifest() {
  return { version: MANIFEST_VERSION, items: [], collections: [] };
}

function normalizeManifest(raw) {
  if (!raw || typeof raw !== 'object') return emptyManifest();
  const items = (Array.isArray(raw.items) ? raw.items : [])
    .filter(
      (i) =>
        i &&
        typeof i.id === 'string' &&
        KIND_DIRS[i.kind] &&
        typeof i.name === 'string' &&
        typeof i.ext === 'string'
    )
    .map((i) => ({
      id: i.id,
      kind: i.kind,
      name: i.name,
      ext: i.ext,
      size: typeof i.size === 'number' ? i.size : 0,
      addedAt: typeof i.addedAt === 'string' ? i.addedAt : '',
    }));
  // Defensive dedupe: first entry wins for a repeated id.
  const seen = new Set();
  const collections = (Array.isArray(raw.collections) ? raw.collections : [])
    .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string')
    .map((c) => ({
      id: c.id,
      name: c.name,
      lutIds: Array.isArray(c.lutIds)
        ? c.lutIds.filter((k) => typeof k === 'string')
        : [],
    }));
  return {
    version: MANIFEST_VERSION,
    items: items.filter((i) => (seen.has(i.id) ? false : (seen.add(i.id), true))),
    collections,
  };
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function toBytes(data) {
  if (typeof data === 'string') return encoder.encode(data);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer());
  }
  throw new Error('Shelf storage only stores text or file data.');
}

// ── Backends ─────────────────────────────────────────────────────────────────
// Interface: {
//   kind: 'opfs' | 'cache' | 'memory',
//   readFile(path)    -> Promise<Uint8Array | null>,
//   writeFile(path, bytes) -> Promise<void>,   // throws on failure
//   deleteFile(path)  -> Promise<void>,        // missing file is not an error
//   listFiles(prefix) -> Promise<string[]>,    // paths under prefix
// }

export function createMemoryBackend() {
  const files = new Map();
  const backend = {
    kind: 'memory',
    // Tests flip this to simulate a quota/private-mode write failure.
    failWrites: false,
    async readFile(path) {
      const bytes = files.get(path);
      return bytes ? bytes.slice() : null;
    },
    async writeFile(path, bytes) {
      if (backend.failWrites) {
        throw new Error('Simulated storage write failure.');
      }
      files.set(path, bytes.slice());
    },
    async deleteFile(path) {
      files.delete(path);
    },
    async listFiles(prefix = '') {
      return [...files.keys()].filter((p) => p.startsWith(prefix));
    },
  };
  return backend;
}

function createOpfsBackend(shelfDir) {
  const segments = (path) => path.split('/').filter(Boolean);

  async function dirHandle(parts, create) {
    let dir = shelfDir;
    for (const part of parts) {
      dir = await dir.getDirectoryHandle(part, { create });
    }
    return dir;
  }

  async function fileHandle(path, create) {
    const parts = segments(path);
    const name = parts.pop();
    const dir = await dirHandle(parts, create);
    return dir.getFileHandle(name, { create });
  }

  return {
    kind: 'opfs',
    async readFile(path) {
      try {
        const handle = await fileHandle(path, false);
        const file = await handle.getFile();
        return new Uint8Array(await file.arrayBuffer());
      } catch (err) {
        if (err?.name === 'NotFoundError') return null;
        throw err;
      }
    },
    async writeFile(path, bytes) {
      const handle = await fileHandle(path, true);
      const writable = await handle.createWritable();
      await writable.write(bytes);
      await writable.close();
    },
    async deleteFile(path) {
      try {
        const parts = segments(path);
        const name = parts.pop();
        const dir = await dirHandle(parts, false);
        await dir.removeEntry(name);
      } catch (err) {
        if (err?.name !== 'NotFoundError') throw err;
      }
    },
    async listFiles(prefix = '') {
      const out = [];
      const walk = async (dir, base) => {
        for await (const entry of dir.values()) {
          const path = base ? `${base}/${entry.name}` : entry.name;
          if (entry.kind === 'directory') await walk(entry, path);
          else if (path.startsWith(prefix)) out.push(path);
        }
      };
      await walk(shelfDir, '');
      return out;
    },
  };
}

const CACHE_NAME = 'kinetic-shelf-v1';
const CACHE_BASE = 'https://shelf.kinetic.local/';

function createCacheBackend(cache) {
  const urlFor = (path) => CACHE_BASE + path;
  return {
    kind: 'cache',
    async readFile(path) {
      const res = await cache.match(urlFor(path));
      if (!res) return null;
      return new Uint8Array(await res.arrayBuffer());
    },
    async writeFile(path, bytes) {
      await cache.put(
        urlFor(path),
        new Response(bytes, {
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      );
    },
    async deleteFile(path) {
      await cache.delete(urlFor(path));
    },
    async listFiles(prefix = '') {
      const requests = await cache.keys();
      return requests
        .map((r) => decodeURIComponent(new URL(r.url).pathname.replace(/^\//, '')))
        .filter((p) => p.startsWith(prefix));
    },
  };
}

/**
 * Pick the best storage backend this browser offers: OPFS, then Cache
 * Storage, then the in-memory stand-in (kind 'memory' = session-only).
 */
export async function detectBrowserBackend() {
  try {
    if (
      typeof navigator !== 'undefined' &&
      typeof navigator.storage?.getDirectory === 'function'
    ) {
      const root = await navigator.storage.getDirectory();
      const shelf = await root.getDirectoryHandle('shelf', { create: true });
      return createOpfsBackend(shelf);
    }
  } catch {
    // OPFS present but unusable (private mode, permissions) — fall through.
  }
  try {
    if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
      return createCacheBackend(await caches.open(CACHE_NAME));
    }
  } catch {
    // No Cache Storage either — fall through to session-only.
  }
  return createMemoryBackend();
}

// ── The store ────────────────────────────────────────────────────────────────

let idCounter = 0;
function genId(prefix) {
  idCounter += 1;
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}-${idCounter}-${rand}`;
}

/**
 * Create the shelf store over a backend (or a promise of one, which is
 * what detectBrowserBackend returns). Call load() once at shelf startup;
 * every other method loads lazily if needed.
 */
export function createShelfStore(backendOrPromise) {
  const backendPromise = Promise.resolve(backendOrPromise);
  let manifest = null;
  let loaded = false;

  const backend = () => backendPromise;

  async function getBackendKind() {
    return (await backend()).kind;
  }

  /** Backends that actually keep files between visits. */
  async function isPersistent() {
    const kind = await getBackendKind();
    return kind === 'opfs' || kind === 'cache';
  }

  async function persistManifest() {
    const b = await backend();
    await b.writeFile(
      MANIFEST_PATH,
      encoder.encode(JSON.stringify(manifest, null, 2))
    );
  }

  /**
   * Load the manifest and reconcile it against the files actually on
   * disk: entries whose file is gone (the browser reclaimed the space)
   * are dropped, and collection memberships pointing at LUTs that no
   * longer exist are pruned. `isKnownLutKey(key)` lets the caller vouch
   * for keys that aren't manifest LUT ids (the bundled starter LUTs).
   * Returns { items, collections, dropped }.
   */
  async function load({ isKnownLutKey } = {}) {
    if (loaded) return snapshot([]);
    const b = await backend();
    let parsed = null;
    try {
      const raw = await b.readFile(MANIFEST_PATH);
      if (raw) parsed = JSON.parse(decoder.decode(raw));
    } catch {
      parsed = null; // An unreadable manifest starts the shelf empty.
    }
    manifest = normalizeManifest(parsed);

    let changed = false;
    const dropped = [];
    let files = null;
    try {
      files = new Set(await b.listFiles(''));
    } catch {
      files = null; // Can't verify — keep everything rather than guess.
    }
    if (files) {
      const kept = [];
      for (const item of manifest.items) {
        if (files.has(shelfItemPath(item))) kept.push(item);
        else dropped.push(item);
      }
      if (dropped.length) {
        manifest.items = kept;
        changed = true;
      }
    }
    const liveLutIds = new Set(
      manifest.items.filter((i) => i.kind === 'lut').map((i) => i.id)
    );
    for (const collection of manifest.collections) {
      const pruned = collection.lutIds.filter(
        (key) => liveLutIds.has(key) || (isKnownLutKey?.(key) ?? false)
      );
      if (pruned.length !== collection.lutIds.length) {
        collection.lutIds = pruned;
        changed = true;
      }
    }
    loaded = true;
    if (changed) await persistManifest().catch(() => {});
    return snapshot(dropped);
  }

  function snapshot(dropped) {
    return {
      items: manifest.items.map((i) => ({ ...i })),
      collections: manifest.collections.map((c) => ({
        ...c,
        lutIds: [...c.lutIds],
      })),
      dropped: dropped.map((i) => ({ ...i })),
    };
  }

  async function ensureLoaded() {
    if (!loaded) await load();
  }

  /**
   * Store one imported item's file and add it to the manifest. `id` may
   * be supplied (LUTs pass their registry id — that's the stable-id
   * rule); otherwise one is generated. Returns { item, persisted,
   * notice }: on a write failure the item is NOT in the manifest, the
   * caller keeps it for the session, and `notice` is the plain-language
   * line to show (null when the backend simply has no persistence —
   * the standing STORAGE_UNAVAILABLE_NOTE covers that case).
   */
  async function addItem({ id, kind, name, ext, data }) {
    await ensureLoaded();
    const item = {
      id: id ?? genId(kind),
      kind,
      name,
      ext,
      size: 0,
      addedAt: new Date().toISOString(),
    };
    const bytes = await toBytes(data);
    item.size = bytes.length;
    const b = await backend();
    try {
      await b.writeFile(shelfItemPath(item), bytes);
    } catch {
      return { item, persisted: false, notice: await quotaNotice(name) };
    }
    manifest.items.push(item);
    try {
      await persistManifest();
    } catch {
      manifest.items = manifest.items.filter((i) => i.id !== item.id);
      await b.deleteFile(shelfItemPath(item)).catch(() => {});
      return { item, persisted: false, notice: await quotaNotice(name) };
    }
    return { item, persisted: await isPersistent(), notice: null };
  }

  async function quotaNotice(name) {
    // A failed write on a backend that normally persists is the quota /
    // private-mode case and earns the specific notice. On the in-memory
    // backend nothing was promised, so there is nothing to apologize for.
    return (await isPersistent()) ? storageQuotaNotice(name) : null;
  }

  /** Delete an item's file + manifest entry, and ungroup it everywhere. */
  async function removeItem(id) {
    await ensureLoaded();
    const item = manifest.items.find((i) => i.id === id);
    manifest.items = manifest.items.filter((i) => i.id !== id);
    scrubFromCollections(id);
    if (item) {
      const b = await backend();
      await b.deleteFile(shelfItemPath(item)).catch(() => {});
    }
    await persistManifest().catch(() => {});
    return Boolean(item);
  }

  /** Remove a LUT key from every collection (the LUT itself is elsewhere). */
  async function forgetLut(lutKey) {
    await ensureLoaded();
    if (scrubFromCollections(lutKey)) {
      await persistManifest().catch(() => {});
    }
  }

  function scrubFromCollections(lutKey) {
    let changed = false;
    for (const collection of manifest.collections) {
      const next = collection.lutIds.filter((k) => k !== lutKey);
      if (next.length !== collection.lutIds.length) {
        collection.lutIds = next;
        changed = true;
      }
    }
    return changed;
  }

  async function readItemBytes(item) {
    const b = await backend();
    return b.readFile(shelfItemPath(item));
  }

  // ── Collections ──────────────────────────────────────────────────────────

  function getCollections() {
    return manifest
      ? manifest.collections.map((c) => ({ ...c, lutIds: [...c.lutIds] }))
      : [];
  }

  async function createCollection(name) {
    await ensureLoaded();
    const collection = {
      id: genId('collection'),
      name: String(name ?? '').trim(),
      lutIds: [],
    };
    manifest.collections.push(collection);
    await persistManifest().catch(() => {});
    return { ...collection, lutIds: [] };
  }

  async function deleteCollection(id) {
    await ensureLoaded();
    const before = manifest.collections.length;
    manifest.collections = manifest.collections.filter((c) => c.id !== id);
    if (manifest.collections.length !== before) {
      await persistManifest().catch(() => {});
      return true;
    }
    return false;
  }

  async function addToCollection(collectionId, lutKey) {
    await ensureLoaded();
    const collection = manifest.collections.find((c) => c.id === collectionId);
    if (!collection) return null;
    if (!collection.lutIds.includes(lutKey)) {
      collection.lutIds.push(lutKey);
      await persistManifest().catch(() => {});
    }
    return { ...collection, lutIds: [...collection.lutIds] };
  }

  async function removeFromCollection(collectionId, lutKey) {
    await ensureLoaded();
    const collection = manifest.collections.find((c) => c.id === collectionId);
    if (!collection) return null;
    const next = collection.lutIds.filter((k) => k !== lutKey);
    if (next.length !== collection.lutIds.length) {
      collection.lutIds = next;
      await persistManifest().catch(() => {});
    }
    return { ...collection, lutIds: [...collection.lutIds] };
  }

  return {
    getBackendKind,
    isPersistent,
    load,
    addItem,
    removeItem,
    forgetLut,
    readItemBytes,
    getCollections,
    createCollection,
    deleteCollection,
    addToCollection,
    removeFromCollection,
  };
}
