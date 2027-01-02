// Desktop CSP must allow the same-origin and blob fetches the editor already uses.
// connect-src does not fall back to default-src, so a missing 'self' or blob:
// blocks font, LUT, overlay, SFX, waveform, and brand-logo fetches in Tauri.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8'));
const csp = config?.app?.security?.csp;

if (typeof csp !== 'string' || !csp.trim()) {
  console.error('src-tauri/tauri.conf.json is missing app.security.csp');
  process.exit(1);
}

const connectSrc = csp
  .split(';')
  .map((part) => part.trim())
  .find((part) => part.startsWith('connect-src '));

if (!connectSrc) {
  console.error('Desktop CSP has no connect-src directive');
  process.exit(1);
}

const tokens = new Set(connectSrc.split(/\s+/).slice(1));
const required = ["'self'", 'blob:', 'ipc:', 'http://ipc.localhost', 'https://unpkg.com'];
const missing = required.filter((token) => !tokens.has(token));

if (missing.length > 0) {
  console.error(`Desktop connect-src is missing: ${missing.join(', ')}`);
  console.error(`Current connect-src: ${connectSrc}`);
  process.exit(1);
}

console.log('Desktop CSP connect-src allows app-origin and blob fetches.');
