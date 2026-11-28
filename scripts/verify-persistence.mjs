// ─────────────────────────────────────────────────────────────────────────────
// Shelf persistence verification harness (Phase 3b).
//
// Proves the shelf store's logic in node, against the in-memory backend
// (plus a thin wrapper that presents it as a persistent backend, so the
// store's persisted/session-only answers are exercised through the same
// interface the OPFS and Cache adapters implement):
//   1. Manifest round-trip: items of all three kinds + a collection are
//      written by one store instance and read back, unchanged, by a
//      fresh one over the same backend — same ids, same memberships.
//   2. The stable-id rule: a persisted LUT re-registers into the LUT
//      registry under its ORIGINAL id after a reload.
//   3. Collections: create, add two LUTs, remove one, delete the
//      collection — the LUT items themselves survive.
//   4. Missing-file reconciliation: a manifest entry whose file is gone
//      (browser reclaimed the space) is dropped at load; the rest of
//      the shelf is untouched, and the cleaned manifest is what the
//      next load sees.
//   5. Collection pruning: memberships pointing at LUTs that no longer
//      exist are pruned at load; vouched-for keys (starter LUTs) stay.
//   6. Quota path: a backend whose writes throw leaves the item out of
//      the manifest, reports persisted: false, and produces the exact
//      plain-language notice. The session-only backend reports
//      persisted: false with NO notice (nothing was promised).
//
// Usage: node scripts/verify-persistence.mjs
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const {
  createMemoryBackend,
  createShelfStore,
  detectBrowserBackend,
  shelfItemPath,
  STORAGE_UNAVAILABLE_NOTE,
  storageQuotaNotice,
} = await import(join(root, 'src', 'services', 'shelfStorage.js'));
const { registerLutWithId, hasLut, getLut } = await import(
  join(root, 'src', 'services', 'lutRegistry.js')
);
const { bakeCube } = await import(join(root, 'src', 'utils', 'lut.js'));

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

// Present a memory backend as a persistent one (same interface, honest
// kind label) so addItem's persisted answers can be exercised.
function asPersistent(mem) {
  return {
    kind: 'opfs',
    readFile: mem.readFile,
    writeFile: mem.writeFile,
    deleteFile: mem.deleteFile,
    listFiles: mem.listFiles,
  };
}

const cubeText = bakeCube((r, g, b) => [r * r, g, b * 0.5], 4, 'Test Look');
const overlayBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4]);
const sfxBytes = new Uint8Array([0x49, 0x44, 0x33, 5, 6, 7, 8]);

// ── 1 + 2. round-trip and the stable-id rule ─────────────────────────────────

{
  const backend = asPersistent(createMemoryBackend());
  const store = createShelfStore(backend);
  await store.load();

  const lut = await store.addItem({
    id: 'lut-test-1',
    kind: 'lut',
    name: 'Test Look',
    ext: 'cube',
    data: cubeText,
  });
  check(
    'addItem on a persistent backend reports persisted',
    lut.persisted === true && lut.notice === null && lut.item.id === 'lut-test-1'
  );
  const overlay = await store.addItem({
    kind: 'overlay',
    name: 'grain.webm',
    ext: 'webm',
    data: overlayBytes,
  });
  const sfx = await store.addItem({
    kind: 'sfx',
    name: 'click.mp3',
    ext: 'mp3',
    data: sfxBytes,
  });
  const collection = await store.createCollection('My Looks');
  await store.addToCollection(collection.id, 'lut-test-1');
  await store.addToCollection(collection.id, 'starter:cinematic');
  await store.addToCollection(collection.id, 'lut-gone-1');

  // A fresh store over the same backend = the next visit.
  const reloaded = createShelfStore(backend);
  const { items, collections, dropped } = await reloaded.load({
    isKnownLutKey: (key) => key === 'starter:cinematic',
  });
  const ids = items.map((i) => i.id).sort();
  check(
    'round-trip: all three kinds reload with the same ids',
    dropped.length === 0 &&
      ids.length === 3 &&
      ids.includes('lut-test-1') &&
      ids.includes(overlay.item.id) &&
      ids.includes(sfx.item.id),
    ids.join(', ')
  );
  check(
    'round-trip: the collection survives with its live memberships',
    collections.length === 1 &&
      collections[0].name === 'My Looks' &&
      collections[0].lutIds.includes('lut-test-1') &&
      collections[0].lutIds.includes('starter:cinematic'),
    JSON.stringify(collections[0]?.lutIds ?? [])
  );
  check(
    'collection pruning: a membership for a vanished LUT is pruned at load',
    !collections[0].lutIds.includes('lut-gone-1')
  );

  const lutItem = items.find((i) => i.id === 'lut-test-1');
  const bytes = await reloaded.readItemBytes(lutItem);
  const text = new TextDecoder().decode(bytes);
  check('round-trip: the stored LUT file is byte-identical', text === cubeText);

  registerLutWithId(lutItem.id, lutItem.name, text);
  check(
    'stable-id rule: the reloaded LUT registers under its original id',
    hasLut('lut-test-1') && getLut('lut-test-1')?.parsed.size === 4
  );
}

// ── 3. collections lifecycle ─────────────────────────────────────────────────

{
  const backend = asPersistent(createMemoryBackend());
  const store = createShelfStore(backend);
  await store.load();
  await store.addItem({ id: 'lut-a', kind: 'lut', name: 'A', ext: 'cube', data: cubeText });
  await store.addItem({ id: 'lut-b', kind: 'lut', name: 'B', ext: 'cube', data: cubeText });

  const collection = await store.createCollection('Temp');
  await store.addToCollection(collection.id, 'lut-a');
  await store.addToCollection(collection.id, 'lut-b');
  await store.addToCollection(collection.id, 'lut-a'); // duplicate add
  let current = store.getCollections().find((c) => c.id === collection.id);
  check(
    'collections: adding the same LUT twice keeps one membership',
    current.lutIds.length === 2,
    current.lutIds.join(', ')
  );

  await store.removeFromCollection(collection.id, 'lut-a');
  current = store.getCollections().find((c) => c.id === collection.id);
  check(
    'collections: removing one membership leaves the other',
    current.lutIds.length === 1 && current.lutIds[0] === 'lut-b'
  );

  await store.deleteCollection(collection.id);
  check(
    'collections: deleting the collection removes the grouping',
    store.getCollections().length === 0
  );
  const { items } = await createShelfStore(backend).load();
  check(
    'collections: the LUT items survive the collection being deleted',
    items.filter((i) => i.kind === 'lut').length === 2,
    items.map((i) => i.id).join(', ')
  );

  // Removing a LUT ungroups it everywhere.
  const c2 = await store.createCollection('Keep');
  await store.addToCollection(c2.id, 'lut-a');
  await store.removeItem('lut-a');
  check(
    'removal: deleting a LUT removes its file, entry, and memberships',
    store.getCollections()[0].lutIds.length === 0 &&
      (await createShelfStore(backend).load()).items.every(
        (i) => i.id !== 'lut-a'
      )
  );
}

// ── 4. missing-file reconciliation ───────────────────────────────────────────

{
  const mem = createMemoryBackend();
  const backend = asPersistent(mem);
  const store = createShelfStore(backend);
  await store.load();
  const kept = await store.addItem({
    id: 'lut-kept',
    kind: 'lut',
    name: 'Kept',
    ext: 'cube',
    data: cubeText,
  });
  const gone = await store.addItem({
    id: 'lut-gone',
    kind: 'lut',
    name: 'Gone',
    ext: 'cube',
    data: cubeText,
  });
  // The browser reclaims the space: the file vanishes, the manifest stays.
  await mem.deleteFile(shelfItemPath(gone.item));

  const reloaded = createShelfStore(backend);
  const { items, dropped } = await reloaded.load();
  check(
    'reconciliation: the entry whose file is missing is dropped at load',
    items.length === 1 &&
      items[0].id === kept.item.id &&
      dropped.length === 1 &&
      dropped[0].id === 'lut-gone',
    `kept: ${items.map((i) => i.id).join(', ')}; dropped: ${dropped.map((i) => i.id).join(', ')}`
  );
  const again = await createShelfStore(backend).load();
  check(
    'reconciliation: the cleaned manifest is what the next load sees',
    again.items.length === 1 && again.dropped.length === 0
  );
}

// ── 5. quota failure + session-only honesty ──────────────────────────────────

{
  check(
    'copy: the storage-unavailable note is the brief’s sentence',
    STORAGE_UNAVAILABLE_NOTE ===
      "This browser can't keep imported items between visits."
  );

  const mem = createMemoryBackend();
  const backend = asPersistent(mem);
  const store = createShelfStore(backend);
  await store.load();
  mem.failWrites = true;
  const failed = await store.addItem({
    id: 'lut-big',
    kind: 'lut',
    name: 'Big Look',
    ext: 'cube',
    data: cubeText,
  });
  check(
    'quota: a failed write reports persisted: false',
    failed.persisted === false
  );
  check(
    'quota: the notice is the exact plain-language line, naming the item',
    failed.notice === storageQuotaNotice('Big Look') &&
      failed.notice.includes('"Big Look"') &&
      failed.notice.includes("It'll stay for this session."),
    failed.notice ?? '(null)'
  );
  mem.failWrites = false;
  const { items } = await createShelfStore(backend).load();
  check(
    'quota: the failed item never entered the manifest',
    items.length === 0
  );

  const sessionStore = createShelfStore(createMemoryBackend());
  check(
    'session-only: the memory backend identifies itself',
    (await sessionStore.getBackendKind()) === 'memory' &&
      (await sessionStore.isPersistent()) === false
  );
  const sessionAdd = await sessionStore.addItem({
    kind: 'sfx',
    name: 'blip.mp3',
    ext: 'mp3',
    data: sfxBytes,
  });
  check(
    'session-only: addItem reports persisted: false with no quota notice',
    sessionAdd.persisted === false && sessionAdd.notice === null
  );

  // In node there is no OPFS or Cache Storage, so detection must land
  // on the session-only stand-in rather than throw.
  const detected = await detectBrowserBackend();
  check(
    'detection: with no browser storage, the fallback is the memory backend',
    detected.kind === 'memory'
  );
}

console.log(
  failures === 0
    ? '\nAll persistence checks passed.'
    : `\n${failures} check(s) FAILED.`
);
process.exit(failures === 0 ? 0 : 1);
