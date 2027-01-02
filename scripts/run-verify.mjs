// Run every node verification harness in scripts/verify-*.mjs.
// Usage: node scripts/run-verify.mjs

import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = readdirSync(here)
  .filter((name) => name.startsWith('verify-') && name.endsWith('.mjs'))
  .sort();

if (scripts.length === 0) {
  console.error('No scripts/verify-*.mjs harnesses found.');
  process.exit(1);
}

let failed = 0;
for (const name of scripts) {
  console.log(`\n── ${name} ──`);
  const result = spawnSync(process.execPath, [join(here, name)], {
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    failed += 1;
    console.error(`${name} failed with exit ${result.status ?? 'null'}`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} verification harness${failed === 1 ? '' : 'es'} failed.`);
  process.exit(1);
}

console.log(`\nAll ${scripts.length} verification harnesses passed.`);
