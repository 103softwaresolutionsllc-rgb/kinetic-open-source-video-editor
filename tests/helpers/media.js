import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
export const fixturesDir = join(here, '..', 'fixtures');

export function ensureFixture(name, ffmpegArgs) {
  mkdirSync(fixturesDir, { recursive: true });
  const path = join(fixturesDir, name);
  const result = spawnSync('ffmpeg', ['-y', ...ffmpegArgs, path], {
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed for ${name}: ${result.stderr || result.error || result.status}`);
  }
  return path;
}

export function makeShortClip() {
  return ensureFixture('short-clip.mp4', [
    '-f', 'lavfi', '-i', 'testsrc=size=640x360:rate=24:duration=4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest',
  ]);
}

export function makeAudioClip(name = 'tone.wav', seconds = 3, freq = 660) {
  return ensureFixture(name, [
    '-f', 'lavfi', '-i', `sine=frequency=${freq}:sample_rate=48000:duration=${seconds}`,
  ]);
}
