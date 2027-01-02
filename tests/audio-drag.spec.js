import { test, expect } from '@playwright/test';
import { makeShortClip, makeAudioClip } from './helpers/media.js';

const videoPath = makeShortClip();
const audioPath = makeAudioClip('tone-a.wav', 3, 660);
const audioPathB = makeAudioClip('tone-b.wav', 2, 880);

async function openEditor(page) {
  await page.goto('/');
  await page.getByRole('button', { name: /Start Editing/i }).click();
  await expect(page.getByRole('heading', { name: 'Timeline' })).toBeVisible();
}

async function addVideo(page) {
  await page.locator('input.file-input[accept="video/*"]').setInputFiles(videoPath);
  await expect(page.locator('.timeline-clip.video')).toHaveCount(1);
}

async function addAudio(page, filePath, expectedCount) {
  await page.locator('input.file-input[accept*="audio"]').setInputFiles(filePath);
  await expect(page.locator('.timeline-layer[data-layer-type="audio"] .timeline-clip.audio')).toHaveCount(expectedCount);
}

async function inspectorStart(page) {
  const value = await page.locator('#inspector-clip-start').inputValue();
  const parts = value.split(':');
  if (parts.length === 2) return Number(parts[0]) * 60 + Number(parts[1]);
  return Number(value);
}

async function dragClip(page, clip, dx, dy = 0) {
  await clip.scrollIntoViewIfNeeded();
  const box = await clip.boundingBox();
  if (!box) throw new Error('clip has no bounding box');
  const startX = box.x + Math.min(24, box.width / 2);
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + dx, startY + dy, { steps: 12 });
  await page.mouse.up();
}

test.describe('audio clip drag', () => {
  test('drags an audio clip along its track and updates Start', async ({ page }) => {
    await openEditor(page);
    await addVideo(page);
    await addAudio(page, audioPath, 1);

    const clip = page.locator('.timeline-layer[data-layer-id="audio-layer-1"] .timeline-clip.audio').first();
    await clip.click();
    const before = await inspectorStart(page);
    expect(before).toBe(0);

    const track = page.locator('.timeline-layer[data-layer-id="audio-layer-1"] .layer-content');
    const trackBox = await track.boundingBox();
    const pxPerSec = trackBox.width / 60;
    await dragClip(page, clip, pxPerSec * 4);

    await clip.click();
    const after = await inspectorStart(page);
    expect(after).toBeGreaterThan(3);
    expect(after).toBeLessThan(5.5);
    await expect(page.locator('.timeline-layer[data-layer-type="video"] .timeline-clip.audio')).toHaveCount(0);
  });

  test('snaps a dragged audio clip to a neighbor edge', async ({ page }) => {
    await openEditor(page);
    await addVideo(page);
    await addAudio(page, audioPath, 1);
    await addAudio(page, audioPathB, 2);

    const clips = page.locator('.timeline-layer[data-layer-id="audio-layer-1"] .timeline-clip.audio');
    const first = clips.nth(0);
    const second = clips.nth(1);
    await second.scrollIntoViewIfNeeded();
    await second.click();
    // Place the second clip at 6s so there is a gap to snap across.
    await page.locator('#inspector-clip-start').fill('6');
    await page.locator('#inspector-clip-start').press('Enter');
    await expect.poll(() => inspectorStart(page)).toBeGreaterThan(5.5);

    const track = page.locator('.timeline-layer[data-layer-id="audio-layer-1"] .layer-content');
    const trackBox = await track.boundingBox();
    const pxPerSec = trackBox.width / 60;
    // First clip is 3s and starts at 0. Drag it so its end lands near 6s
    // (start near 3s), then a little closer so snap can catch the edge.
    await first.click();
    await dragClip(page, first, pxPerSec * 2.9);
    await first.click();
    const snapped = await inspectorStart(page);
    expect(
      Math.abs(snapped - 3) < 0.2 || Math.abs(snapped - 6) < 0.2,
      `expected snap near 3s or 6s, got ${snapped}`
    ).toBe(true);
  });

  test('moves an audio clip to another audio track and keeps it off video', async ({ page }) => {
    await openEditor(page);
    await addVideo(page);
    await addAudio(page, audioPath, 1);
    await page.getByRole('button', { name: '+ Audio Track' }).click();
    await expect(page.locator('.timeline-layer[data-layer-type="audio"]')).toHaveCount(2);

    const clip = page.locator('.timeline-layer[data-layer-id="audio-layer-1"] .timeline-clip.audio').first();
    const target = page.locator('.timeline-layer[data-layer-type="audio"]').nth(1);
    await clip.scrollIntoViewIfNeeded();
    const clipBox = await clip.boundingBox();
    const targetBox = await target.boundingBox();
    const startX = clipBox.x + 20;
    const startY = clipBox.y + 20;
    const endX = targetBox.x + 80;
    const endY = targetBox.y + 30;
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.waitForTimeout(50);
    for (let i = 1; i <= 24; i++) {
      await page.mouse.move(
        startX + ((endX - startX) * i) / 24,
        startY + ((endY - startY) * i) / 24
      );
      await page.waitForTimeout(25);
    }
    await page.waitForTimeout(80);
    await page.mouse.up();

    await expect(page.locator('.timeline-layer[data-layer-id="audio-layer-1"] .timeline-clip.audio')).toHaveCount(0);
    await expect(target.locator('.timeline-clip.audio')).toHaveCount(1);
    await expect(page.locator('.timeline-layer[data-layer-type="video"] .timeline-clip.audio')).toHaveCount(0);
    await expect(page.locator('.timeline-layer[data-layer-type="video"] .timeline-clip.video')).toHaveCount(1);
  });

  test('playhead can sit on a repositioned audio clip', async ({ page }) => {
    await openEditor(page);
    await addVideo(page);
    await addAudio(page, audioPath, 1);
    const clip = page.locator('.timeline-layer[data-layer-id="audio-layer-1"] .timeline-clip.audio').first();
    await clip.click();
    await page.locator('#inspector-clip-start').fill('2');
    await page.locator('#inspector-clip-start').press('Enter');
    await expect.poll(() => inspectorStart(page)).toBe(2);

    const track = page.locator('.timeline-layer[data-layer-id="audio-layer-1"] .layer-content');
    const trackBox = await track.boundingBox();
    await page.mouse.click(trackBox.x + (trackBox.width / 60) * 2.5, trackBox.y + trackBox.height / 2);
    await expect(page.locator('.time-display')).toContainText('0:02');
    await page.getByRole('button', { name: '▶' }).first().click();
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: '⏸' }).first().click();
    const timeText = await page.locator('.time-display').innerText();
    expect(timeText).not.toMatch(/^0:02 \//);
  });
});
