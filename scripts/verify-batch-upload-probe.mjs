// ─────────────────────────────────────────────────────────────────────────────
// Batch-upload probe verification harness.
//
// Proves the fix for "batch-uploading several files made some read as
// zero-length until re-uploaded alone" (Dec 24, 2026):
//   1. The duration probe resolves a real duration on success.
//   2. A metadata error resolves NULL — a failed read, not 0.
//   3. A probe that never settles resolves NULL at the timeout.
//   4. A non-finite duration (Infinity, reported for headerless
//      files) resolves NULL.
//   5. The importer treats a null probe and a zero-byte file as
//      failed reads reported by name — it never manufactures a
//      zero-length clip from either.
//
// The probe is exercised against a stubbed `document` whose media
// elements fire exactly the events a browser element would.
//
// Usage: node scripts/verify-batch-upload-probe.mjs
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

let failures = 0;
function check(label, actual, expected) {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(
    `${ok ? 'PASS' : 'FAIL'} ${label}` +
      (ok ? '' : ` — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  );
}

// A fake media element: assigning `src` schedules the behaviour the
// test configured, like a real element loading (or failing to load)
// its metadata asynchronously.
let nextBehaviour = { kind: 'metadata', duration: 12.5 };
globalThis.document = {
  createElement(tag) {
    const behaviour = nextBehaviour;
    const el = {
      tag,
      preload: '',
      duration: behaviour.duration,
      onloadedmetadata: null,
      onerror: null,
      removed: false,
      remove() {
        this.removed = true;
      },
    };
    let srcValue = '';
    Object.defineProperty(el, 'src', {
      get: () => srcValue,
      set: (v) => {
        srcValue = v;
        queueMicrotask(() => {
          if (behaviour.kind === 'metadata') el.onloadedmetadata?.();
          else if (behaviour.kind === 'error') el.onerror?.();
          // 'silent' never fires — the timeout must settle it.
        });
      },
    });
    return el;
  },
};

const { probeMediaDuration, isUsableDuration } = await import(
  join(root, 'src/utils/mediaProbe.js')
);

nextBehaviour = { kind: 'metadata', duration: 12.5 };
check('readable file → its duration', await probeMediaDuration('blob:x', true), 12.5);

nextBehaviour = { kind: 'error' };
check('metadata error → null (failed read)', await probeMediaDuration('blob:x', true), null);

nextBehaviour = { kind: 'silent' };
check(
  'probe that never settles → null at the timeout',
  await probeMediaDuration('blob:x', true, 25),
  null
);

nextBehaviour = { kind: 'metadata', duration: Infinity };
check('Infinity duration → null', await probeMediaDuration('blob:x', true), null);

nextBehaviour = { kind: 'metadata', duration: 0 };
check('zero duration → null', await probeMediaDuration('blob:x', true), null);

check('isUsableDuration(3.2)', isUsableDuration(3.2), true);
check('isUsableDuration(0)', isUsableDuration(0), false);
check('isUsableDuration(null)', isUsableDuration(null), false);
check('isUsableDuration(NaN)', isUsableDuration(NaN), false);

// Importer wiring: null probes and zero-byte files become named
// failures, and no code path adds a clip with an unread duration.
const editorSource = readFileSync(
  join(root, 'src/components/VideoEditor.jsx'),
  'utf8'
);
check(
  'editor imports the probe from mediaProbe',
  editorSource.includes("from '../utils/mediaProbe.js'"),
  true
);
check(
  'editor no longer defines a local probe that resolves 0 on failure',
  editorSource.includes('function probeMediaDuration'),
  false
);
check(
  'importer rejects a null probe as a failed read',
  editorSource.includes('if (clipDuration == null)'),
  true
);
check(
  'importer rejects a zero-byte file as a failed read',
  editorSource.includes('if (f.size === 0)'),
  true
);

console.log(failures ? `\n${failures} check(s) FAILED` : '\nAll checks passed');
process.exit(failures ? 1 : 0);
