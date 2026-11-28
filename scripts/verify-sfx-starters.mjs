// ─────────────────────────────────────────────────────────────────────────────
// SFX starter pack verification harness (Phase 4).
//
// Proves the bundled sounds are real, conditioned as documented, and
// consistent across the three places they are recorded — before any
// browser is involved:
//   1. Every STARTER_SFX file exists on disk, ffprobe-decodes as MP3,
//      and has a sane duration (0.05–10 s — these are UI sounds, not
//      loops or stingers).
//   2. No starter is silent and none can clip: the decoded peak (ffmpeg
//      astats) must be ≤ 0 dBFS. Conditioning targeted −3 dBFS, so the
//      peak must also land in a plausible window around it (≥ −12 dBFS)
//      — a file far under that would mean the normalize pass didn't run.
//   3. Catalog ↔ files on disk match exactly, both ways (.mp3 only —
//      PROVENANCE.md lives in the same folder and is not a sound).
//   4. Catalog ↔ PROVENANCE.md match one-to-one: every shipped file has
//      a provenance row, and every .mp3 the note names is in the
//      catalog. Provenance is the feature; drift here is a failure.
//   5. The whole pack stays small: total shipped audio < 1 MB.
//
// Usage: node scripts/verify-sfx-starters.mjs
// ─────────────────────────────────────────────────────────────────────────────

import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const sfxDir = join(root, 'public', 'assets', 'sfx');
const provenancePath = join(sfxDir, 'PROVENANCE.md');

const { STARTER_SFX } = await import(
  join(root, 'src', 'services', 'resourcesCatalog.js')
);

let failures = 0;
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures += 1;
}

let hasFfprobe = true;
try {
  execFileSync('ffprobe', ['-version'], { stdio: 'ignore' });
  execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
} catch {
  hasFfprobe = false;
}
if (!hasFfprobe) {
  console.log('NOTE  ffprobe/ffmpeg not available — decode checks skipped.');
}

// ── 1 + 2: the sounds themselves ─────────────────────────────────────────────
let totalBytes = 0;
for (const entry of STARTER_SFX) {
  const path = join(sfxDir, entry.file);
  if (!existsSync(path)) {
    check(`${entry.name}: file exists`, false, entry.file);
    continue;
  }
  totalBytes += statSync(path).size;
  if (!hasFfprobe) continue;

  let probe;
  try {
    probe = JSON.parse(
      execFileSync(
        'ffprobe',
        [
          '-v', 'error',
          '-show_entries', 'format=duration:stream=codec_name',
          '-of', 'json',
          path,
        ],
        { encoding: 'utf8' }
      )
    );
  } catch (err) {
    check(`${entry.name}: ffprobe decodes`, false, err.message);
    continue;
  }
  const codec = probe.streams?.[0]?.codec_name;
  const duration = Number(probe.format?.duration);
  check(
    `${entry.name}: decodes as MP3`,
    codec === 'mp3',
    `codec ${codec ?? 'none'}`
  );
  check(
    `${entry.name}: duration sane (0.05–10 s)`,
    Number.isFinite(duration) && duration >= 0.05 && duration <= 10,
    `${Number.isFinite(duration) ? duration.toFixed(3) : 'NaN'} s`
  );

  // astats reports on stderr; spawnSync so both streams are in reach.
  const astatsRun = spawnSync(
    'ffmpeg',
    ['-v', 'info', '-i', path, '-af', 'astats=metadata=1', '-f', 'null', '-'],
    { encoding: 'utf8' }
  );
  const astats = `${astatsRun.stdout ?? ''}\n${astatsRun.stderr ?? ''}`;
  const peaks = [...astats.matchAll(/Peak level[^:]*:\s*(-?[\d.]+)/g)].map(
    (m) => Number(m[1])
  );
  const peak = peaks.length ? Math.max(...peaks) : NaN;
  check(
    `${entry.name}: not silent, peak ≤ 0 dBFS`,
    Number.isFinite(peak) && peak <= 0 && peak >= -40,
    `peak ${Number.isFinite(peak) ? peak.toFixed(2) : 'NaN'} dBFS`
  );
  check(
    `${entry.name}: peak in the conditioned window (≥ −12 dBFS)`,
    Number.isFinite(peak) && peak >= -12,
    `peak ${Number.isFinite(peak) ? peak.toFixed(2) : 'NaN'} dBFS`
  );
}

// ── 3: catalog ↔ disk, both ways ─────────────────────────────────────────────
const onDisk = readdirSync(sfxDir)
  .filter((f) => f.endsWith('.mp3'))
  .sort();
const inCatalog = STARTER_SFX.map((e) => e.file).sort();
check(
  'SFX: catalog matches files on disk',
  JSON.stringify(onDisk) === JSON.stringify(inCatalog),
  `disk [${onDisk.join(', ')}] vs catalog [${inCatalog.join(', ')}]`
);

// ── 4: catalog ↔ PROVENANCE.md, one-to-one ───────────────────────────────────
check('PROVENANCE.md exists', existsSync(provenancePath));
if (existsSync(provenancePath)) {
  const provenance = readFileSync(provenancePath, 'utf8');
  for (const entry of STARTER_SFX) {
    check(
      `${entry.name}: has a provenance row`,
      provenance.includes(`| ${entry.file} |`),
      entry.file
    );
  }
  const namedInProvenance = [
    ...new Set([...provenance.matchAll(/[\w-]+\.mp3/g)].map((m) => m[0])),
  ].sort();
  check(
    'SFX: provenance names exactly the catalog files',
    JSON.stringify(namedInProvenance) === JSON.stringify(inCatalog),
    `provenance [${namedInProvenance.join(', ')}]`
  );
  check(
    'PROVENANCE.md states the CC0 license',
    /CC0/.test(provenance) && /kenney\.nl/i.test(provenance)
  );
}

// ── 5: pack size ─────────────────────────────────────────────────────────────
check(
  'SFX: total pack under 1 MB',
  totalBytes > 0 && totalBytes < 1024 * 1024,
  `${totalBytes} bytes across ${STARTER_SFX.length} sounds`
);

console.log(
  failures === 0
    ? '\nAll SFX starter checks passed.'
    : `\n${failures} SFX starter check(s) FAILED.`
);
process.exit(failures === 0 ? 0 : 1);
