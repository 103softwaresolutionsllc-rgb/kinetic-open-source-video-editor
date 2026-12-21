import { createGradeRenderer } from '../render/glGradeRenderer.js';
import { buildLutAtlas } from '../render/lutAtlas.js';
import { buildGradeUniforms, getPreviewEffectFilter } from './videoEffects.js';
import { getCropUvRect, EXPORT_REF_WIDTH } from './previewCrop.js';
import { getLut } from '../services/lutRegistry.js';

// Save Thumbnail capture: renders the frame the preview is showing at the
// playhead into a 1280×720 JPEG (YouTube thumbnail size).
//
// The base frame is rendered with the SAME grade pipeline the preview uses
// (createGradeRenderer + buildGradeUniforms + crop UV), drawn into an
// offscreen canvas we control — the on-screen WebGL canvas is not read
// back, because without preserveDrawingBuffer its contents are cleared
// once the browser composites it, so a click-time read would race the
// compositor and can come back blank. If WebGL is unavailable, the
// fallback mirrors the preview's own CSS-filter fallback (the app's
// documented approximation). The preview's DOM layers — text overlays
// visible at the playhead, plus the optional title line and brand logo —
// are then drawn onto the image with the same positioning math the
// preview uses, so what is downloaded is what the editor shows.

export const THUMBNAIL_WIDTH = 1280;
export const THUMBNAIL_HEIGHT = 720;
export const THUMBNAIL_FILENAME = 'kinetic-thumbnail.jpg';

const TITLE_MAX_FONT = 88;
const TITLE_MIN_FONT = 40;
const LOGO_MAX_W = 160;
const LOGO_MAX_H = 150;
const LOGO_MARGIN = 24;

// Copied from PreviewCompositor's neon CSS filter so the fallback path
// matches what the preview shows when WebGL is unavailable.
const NEON_PREVIEW_FILTER =
  'saturate(1.15) hue-rotate(285deg) brightness(1.05) contrast(1.05)';

function renderGradedFrame(video, clip, brandSettings) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return null;

  const glCanvas = document.createElement('canvas');
  const renderer = createGradeRenderer(glCanvas);
  if (!renderer) return null;

  try {
    const uniforms = buildGradeUniforms(clip, {
      neon: brandSettings?.neonGlow,
    });
    const crop = clip?.crop ?? null;
    const regionW = crop?.width || vw;
    const regionH = crop?.height || vh;
    // Same internal render-resolution cap as the preview (§5).
    const scale = Math.min(1, 1920 / regionW, 1080 / regionH);
    renderer.setSize(
      Math.max(2, Math.round(regionW * scale)),
      Math.max(2, Math.round(regionH * scale))
    );

    const lut = uniforms.lut;
    const wantLutId = lut?.loaded ? lut.id : null;
    const entry = wantLutId ? getLut(wantLutId) : null;
    renderer.setLutAtlas(entry ? buildLutAtlas(entry.parsed) : null);

    renderer.draw(video, uniforms, getCropUvRect(crop, vw, vh));

    const out = document.createElement('canvas');
    out.width = glCanvas.width;
    out.height = glCanvas.height;
    out.getContext('2d').drawImage(glCanvas, 0, 0);
    return out;
  } catch {
    return null;
  } finally {
    renderer.dispose();
  }
}

function renderFallbackFrame(video, clip, brandSettings) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh || video.readyState < 2) return null;

  const crop = clip?.crop ?? null;
  const sx = crop?.x ?? 0;
  const sy = crop?.y ?? 0;
  const sw = crop?.width || vw;
  const sh = crop?.height || vh;

  const out = document.createElement('canvas');
  out.width = sw;
  out.height = sh;
  const ctx = out.getContext('2d');

  const filter = [
    brandSettings?.neonGlow ? NEON_PREVIEW_FILTER : '',
    getPreviewEffectFilter(clip),
  ]
    .filter(Boolean)
    .join(' ');
  if (filter) {
    try {
      ctx.filter = filter;
    } catch {
      // Canvas filter unsupported: draw unfiltered rather than fail.
    }
  }
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, sw, sh);
  return out;
}

function drawCover(ctx, source, W, H) {
  const scale = Math.max(W / source.width, H / source.height);
  const dw = source.width * scale;
  const dh = source.height * scale;
  ctx.drawImage(source, (W - dw) / 2, (H - dh) / 2, dw, dh);
}

function wrapLines(ctx, text, maxWidth) {
  const lines = [];
  for (const paragraph of String(text).split('\n')) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (!words.length) {
      lines.push('');
      continue;
    }
    let line = words[0];
    for (let i = 1; i < words.length; i++) {
      const candidate = `${line} ${words[i]}`;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
      } else {
        lines.push(line);
        line = words[i];
      }
    }
    lines.push(line);
  }
  return lines;
}

// Text overlays visible at the playhead, replicating PreviewCompositor's
// rendering: centred on (position.x%, position.y%), font size scaled from
// the 1920 export reference width, same shadow.
function drawTextOverlays(ctx, textOverlays, currentTime, W, H) {
  const visible = (textOverlays || []).filter(
    (t) =>
      currentTime >= t.startTime &&
      currentTime <= t.startTime + (t.duration ?? 0)
  );

  for (const t of visible) {
    const size = (t.fontSize ?? 48) * (W / EXPORT_REF_WIDTH);
    ctx.font = `${t.fontFamily === 'Impact' ? 'bold ' : ''}${size}px ${
      t.fontFamily || 'Arial'
    }`;
    const lines = wrapLines(ctx, t.text || '', W * 0.9);
    const lineHeight = size * 1.2;
    const cx = ((t.position?.x ?? 50) / 100) * W;
    const cy = ((t.position?.y ?? 50) / 100) * H;

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 2;
    ctx.fillStyle = t.color || '#ffffff';
    lines.forEach((line, i) => {
      ctx.fillText(line, cx, cy + (i - (lines.length - 1) / 2) * lineHeight);
    });
    ctx.restore();
  }
}

// The user-typed title line: large bold text in the lower third on a
// translucent dark backing, shrunk until it fits two lines.
function drawTitle(ctx, title, W, H, bottomMargin) {
  let size = TITLE_MAX_FONT;
  let lines = [];
  while (size > TITLE_MIN_FONT) {
    ctx.font = `bold ${size}px Arial, sans-serif`;
    lines = wrapLines(ctx, title, W * 0.86);
    if (lines.length <= 2) break;
    size -= 8;
  }

  const lineHeight = size * 1.15;
  const blockH = lines.length * lineHeight;
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const padX = Math.round(size * 0.45);
  const padY = Math.round(size * 0.28);
  const boxW = widest + padX * 2;
  const boxH = blockH + padY * 2;
  const boxX = (W - boxW) / 2;
  const boxY = H - bottomMargin - boxH;

  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  if (typeof ctx.roundRect === 'function') {
    ctx.beginPath();
    ctx.roundRect(boxX, boxY, boxW, boxH, 14);
    ctx.fill();
  } else {
    ctx.fillRect(boxX, boxY, boxW, boxH);
  }

  ctx.font = `bold ${size}px Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetX = 2;
  ctx.shadowOffsetY = 2;
  ctx.fillStyle = '#ffffff';
  lines.forEach((line, i) => {
    ctx.fillText(line, W / 2, boxY + padY + lineHeight * (i + 0.5));
  });
  ctx.restore();
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

// Brand logo in the bottom-right corner, contained in a 160×150 box (the
// proportion of the logo box on the show's YouTube thumbnails).
async function drawBrandLogo(ctx, logoSrc, W, H) {
  const img = await loadImage(logoSrc);
  if (!img.naturalWidth || !img.naturalHeight) return;
  const scale = Math.min(
    LOGO_MAX_W / img.naturalWidth,
    LOGO_MAX_H / img.naturalHeight
  );
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;
  ctx.drawImage(img, W - LOGO_MARGIN - w, H - LOGO_MARGIN - h, w, h);
}

/**
 * Capture the preview frame at the playhead as a 1280×720 JPEG blob.
 * Returns null when there is no frame to capture.
 */
export async function captureThumbnail({
  video,
  clip,
  brandSettings = null,
  textOverlays = [],
  currentTime = 0,
  title = '',
  includeBrandLogo = false,
}) {
  if (!video || !clip) return null;

  const base =
    renderGradedFrame(video, clip, brandSettings) ||
    renderFallbackFrame(video, clip, brandSettings);
  if (!base) return null;

  const W = THUMBNAIL_WIDTH;
  const H = THUMBNAIL_HEIGHT;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, W, H);

  drawCover(ctx, base, W, H);
  drawTextOverlays(ctx, textOverlays, currentTime, W, H);

  const wantsLogo = Boolean(includeBrandLogo && brandSettings?.logo);
  const trimmedTitle = (title || '').trim();
  if (trimmedTitle) {
    // Keep the title clear of the logo's corner when both are present.
    drawTitle(ctx, trimmedTitle, W, H, wantsLogo ? LOGO_MAX_H + 56 : 48);
  }
  if (wantsLogo) {
    try {
      await drawBrandLogo(ctx, brandSettings.logo, W, H);
    } catch {
      // A logo that fails to load must not lose the whole thumbnail.
    }
  }

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
}
