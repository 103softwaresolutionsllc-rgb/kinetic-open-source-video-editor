import { test, expect } from '@playwright/test';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { makeShortClip, makeSoakClip, probeMedia, fixturesDir } from './helpers/media.js';
import { probePage, exportClipInPage } from './helpers/browser-export.js';

const shortClipPath = makeShortClip();
const shortClipBytes = readFileSync(shortClipPath);
const shortDuration = Number(probeMedia(shortClipPath).format.duration);

async function openApp(page) {
  await page.goto('/');
  await expect(page.getByRole('button', { name: /Start Editing/i })).toBeVisible();
}

test.describe('WebCodecs desktop browser checks', () => {
  test('probes encoders or reports a clean fallback', async ({ page, browserName }) => {
    await openApp(page);
    const probe = await probePage(page);
    test.info().annotations.push({
      type: 'probe',
      description: JSON.stringify({ browserName, ...probe }),
    });

    if (!probe.safe) {
      expect(probe.safe).toBe(false);
      return;
    }

    expect(probe.video, `${browserName} should offer a WebCodecs video encoder`).toBeTruthy();
  });

  test('exports AAC MP4 where WebCodecs video encode works', async ({ page, browserName }) => {
    test.setTimeout(6 * 60 * 1000);
    await openApp(page);
    const probe = await probePage(page);
    if (!probe.safe || !probe.video) {
      test.skip(true, `${browserName} has no usable WebCodecs video encoder`);
    }

    const exported = await exportClipInPage(page, {
      bytesBase64: shortClipBytes.toString('base64'),
      name: 'short-clip.mp4',
      duration: shortDuration,
      settings: { format: 'mp4', resolution: '640x360', fps: 24, bitrate: '1M' },
    });
    expect(exported.ok, exported.reason || 'export failed').toBe(true);

    mkdirSync(fixturesDir, { recursive: true });
    const outPath = join(fixturesDir, `webcodecs-${browserName}-short.mp4`);
    writeFileSync(outPath, Buffer.from(exported.bytesBase64, 'base64'));
    const info = probeMedia(outPath);
    const video = info.streams.find((s) => s.codec_type === 'video');
    const audio = info.streams.find((s) => s.codec_type === 'audio');
    const duration = Number(info.format.duration);

    expect(video, 'output has a video stream').toBeTruthy();
    expect(audio, 'output has an audio stream').toBeTruthy();
    expect(audio.codec_name, 'audio must be AAC').toBe('aac');
    expect(Math.abs(duration - shortDuration)).toBeLessThan(0.2);
    expect(Math.abs(Number(video.duration || duration) - Number(audio.duration || duration))).toBeLessThan(0.15);

    test.info().annotations.push({
      type: 'export',
      description: JSON.stringify({
        browserName,
        videoCodec: exported.videoCodec,
        audioCodec: exported.audioCodec,
        duration,
        bytes: exported.byteLength,
        elapsedMs: exported.elapsedMs,
        nativeAac: probe.audio,
      }),
    });
  });

  test('falls back to FFmpeg.wasm in the app when WebCodecs cannot run', async ({ page, browserName }) => {
    test.setTimeout(6 * 60 * 1000);
    await openApp(page);
    const probe = await probePage(page);
    test.skip(probe.safe && probe.video, `${browserName} can run WebCodecs; fallback is covered separately`);

    await page.getByRole('button', { name: /Start Editing/i }).click();
    await page.evaluate(() => localStorage.setItem('kinetic-flag-webcodecs-export', 'on'));
    await page.locator('input.file-input[accept="video/*"]').setInputFiles(shortClipPath);
    await expect(page.locator('.timeline-clip.video')).toHaveCount(1, { timeout: 20_000 });
    await page.getByRole('button', { name: /Export/i }).click();
    const fallbackLogs = [];
    page.on('console', (msg) => {
      const text = msg.text();
      if (/webcodecs-export/i.test(text)) fallbackLogs.push(text);
    });
    const downloadPromise = page.waitForEvent('download', { timeout: 5 * 60 * 1000 });
    await page.getByRole('button', { name: /Export as MP4/i }).click();
    const download = await downloadPromise;
    expect(
      fallbackLogs.some((text) => /Not used:|Falling back to the standard export/i.test(text)),
      `expected an explicit WebCodecs fallback log, got: ${fallbackLogs.join(' | ') || '(none)'}`
    ).toBe(true);
    const outPath = join(fixturesDir, `fallback-${browserName}.mp4`);
    await download.saveAs(outPath);
    const info = probeMedia(outPath);
    expect(info.streams.some((s) => s.codec_type === 'video')).toBe(true);
    expect(Number(info.format.duration)).toBeGreaterThan(1.5);
  });
});

test.describe('WebCodecs long soak', () => {
  test('long video keeps duration, AAC, A/V sync, and bounded memory', async ({ page, browserName }) => {
    const soakSeconds = Number(process.env.KINETIC_SOAK_SECONDS || 120);
    test.setTimeout(Math.max(10, soakSeconds) * 8 * 1000 + 120_000);
    test.skip(browserName !== 'chromium', 'soak runs on Chromium; other engines cover the short export');

    await openApp(page);
    const probe = await probePage(page);
    test.skip(!probe.safe || !probe.video, 'Chromium has no usable WebCodecs video encoder');

    const soakPath = makeSoakClip(soakSeconds);
    const soakBytes = readFileSync(soakPath);
    const soakDuration = Number(probeMedia(soakPath).format.duration);

    const exported = await exportClipInPage(page, {
      bytesBase64: soakBytes.toString('base64'),
      name: `soak-${soakSeconds}s.mp4`,
      duration: soakDuration,
      settings: { format: 'mp4', resolution: '640x360', fps: 24, bitrate: '1M' },
    });
    expect(exported.ok, exported.reason || 'soak export failed').toBe(true);

    const outPath = join(fixturesDir, `webcodecs-soak-${soakSeconds}s.mp4`);
    writeFileSync(outPath, Buffer.from(exported.bytesBase64, 'base64'));
    const info = probeMedia(outPath);
    const video = info.streams.find((s) => s.codec_type === 'video');
    const audio = info.streams.find((s) => s.codec_type === 'audio');
    const duration = Number(info.format.duration);
    const videoDur = Number(video.duration || duration);
    const audioDur = Number(audio.duration || duration);
    const heapPeakMb = exported.heapPeak ? exported.heapPeak / (1024 * 1024) : null;

    expect(audio.codec_name).toBe('aac');
    expect(Math.abs(duration - soakDuration)).toBeLessThan(0.35);
    expect(Math.abs(videoDur - audioDur)).toBeLessThan(0.2);
    if (heapPeakMb != null) {
      // 10 minutes of decoded stereo float audio is ~230 MB; leave
      // headroom for frames, mux buffers, and the FFmpeg remux.
      expect(heapPeakMb).toBeLessThan(soakSeconds >= 600 ? 1500 : 800);
    }

    const report = {
      browserName,
      soakSeconds,
      expectedDuration: soakDuration,
      outputDuration: duration,
      videoDuration: videoDur,
      audioDuration: audioDur,
      avDelta: Math.abs(videoDur - audioDur),
      audioCodec: audio.codec_name,
      videoCodec: exported.videoCodec,
      bytes: exported.byteLength,
      elapsedMs: exported.elapsedMs,
      heapBefore: exported.heapBefore,
      heapPeak: exported.heapPeak,
      heapPeakMb,
    };
    mkdirSync(join(fixturesDir, '..', 'results'), { recursive: true });
    writeFileSync(
      join(fixturesDir, '..', 'results', 'webcodecs-soak.json'),
      JSON.stringify(report, null, 2)
    );
    test.info().annotations.push({ type: 'soak', description: JSON.stringify(report) });
  });
});
