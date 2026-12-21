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
//
// Customization (all optional; the defaults reproduce the original
// Save Thumbnail behavior): title color / font style / weight / size /
// position, backing and outline toggles, and logo corner + size.

export const THUMBNAIL_WIDTH = 1280;
export const THUMBNAIL_HEIGHT = 720;
export const THUMBNAIL_FILENAME = 'kinetic-thumbnail.jpg';

const TITLE_MAX_FONT = 88;
const TITLE_MIN_FONT = 24;
const TITLE_EDGE_MARGIN = 32;
const TITLE_BOTTOM_MARGIN = 48;
const LOGO_MARGIN = 24;
const LOGO_BOXES = {
  small: { w: 110, h: 100 },
  medium: { w: 160, h: 150 },
  large: { w: 224, h: 200 },
};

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

function titleFont(fontStyle, bold, size) {
  const weight = bold ? 'bold ' : '';
  if (fontStyle === 'rounded') {
    return `${weight}${size}px "Arial Rounded MT Bold", "Trebuchet MS", Arial, sans-serif`;
  }
  // 'bold-sans' and 'outlined' share the sans stack; 'outlined' adds a
  // dark stroke around the fill at draw time.
  return `${weight}${size}px Arial, Helvetica, sans-serif`;
}

// The rect the brand logo will occupy, contained in the box for its size
// selection and placed in the chosen corner. Returns null without a logo.
function logoRectFor(img, position, sizeKey, W, H) {
  if (!img?.naturalWidth || !img?.naturalHeight) return null;
  const box = LOGO_BOXES[sizeKey] || LOGO_BOXES.medium;
  const scale = Math.min(
    box.w / img.naturalWidth,
    box.h / img.naturalHeight
  );
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;
  const x = String(position).includes('left')
    ? LOGO_MARGIN
    : W - LOGO_MARGIN - w;
  const y = String(position).includes('top')
    ? LOGO_MARGIN
    : H - LOGO_MARGIN - h;
  return { x, y, w, h };
}

// The user-typed title line, drawn per the customization options. The
// title starts at the user's chosen position; if (and only if) its box
// would overlap the logo's rect, it shifts vertically clear of the logo
// — a bottom logo lifts it up, a top logo pushes it down — clamped to
// the frame. Positions that don't collide are used exactly as chosen.
function drawTitle(ctx, title, opts, W, H, logoRect) {
  const {
    color = '#ffffff',
    fontStyle = 'bold-sans',
    bold = true,
    backing = true,
    outline = true,
    position = 'bottom',
  } = opts;

  let size = Math.min(TITLE_MAX_FONT, Math.max(TITLE_MIN_FONT, opts.size || TITLE_MAX_FONT));
  let lines = [];
  while (size > TITLE_MIN_FONT) {
    ctx.font = titleFont(fontStyle, bold, size);
    lines = wrapLines(ctx, title, W * 0.86);
    if (lines.length <= 2) break;
    size -= 8;
  }
  ctx.font = titleFont(fontStyle, bold, size);

  const lineHeight = size * 1.15;
  const blockH = lines.length * lineHeight;
  const widest = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const padX = Math.round(size * 0.45);
  const padY = Math.round(size * 0.28);
  const boxW = widest + padX * 2;
  const boxH = blockH + padY * 2;
  const boxX = (W - boxW) / 2;

  let boxY;
  switch (position) {
    case 'top':
      boxY = TITLE_EDGE_MARGIN;
      break;
    case 'center':
      boxY = (H - boxH) / 2;
      break;
    case 'bottom':
      boxY = H - TITLE_BOTTOM_MARGIN - boxH;
      break;
    case 'lower-third':
    default:
      boxY = (2 * H) / 3 - boxH / 2;
      break;
  }

  if (logoRect) {
    const gap = 12;
    const overlaps =
      boxX < logoRect.x + logoRect.w + gap &&
      boxX + boxW > logoRect.x - gap &&
      boxY < logoRect.y + logoRect.h + gap &&
      boxY + boxH > logoRect.y - gap;
    if (overlaps) {
      const logoIsBottom = logoRect.y + logoRect.h / 2 > H / 2;
      boxY = logoIsBottom
        ? logoRect.y - gap - boxH
        : logoRect.y + logoRect.h + gap;
      boxY = Math.max(16, Math.min(boxY, H - 16 - boxH));
    }
  }

  ctx.save();
  if (backing) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
    if (typeof ctx.roundRect === 'function') {
      ctx.beginPath();
      ctx.roundRect(boxX, boxY, boxW, boxH, 14);
      ctx.fill();
    } else {
      ctx.fillRect(boxX, boxY, boxW, boxH);
    }
  }

  ctx.font = titleFont(fontStyle, bold, size);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  if (outline) {
    ctx.shadowColor = 'rgba(0, 0, 0, 0.85)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetX = 2;
    ctx.shadowOffsetY = 2;
  }
  ctx.fillStyle = color;
  lines.forEach((line, i) => {
    const ly = boxY + padY + lineHeight * (i + 0.5);
    if (fontStyle === 'outlined') {
      ctx.save();
      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.9)';
      ctx.lineWidth = Math.max(2, size / 12);
      ctx.lineJoin = 'round';
      ctx.strokeText(line, W / 2, ly);
      ctx.restore();
    }
    ctx.fillText(line, W / 2, ly);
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

/**
 * Capture the preview frame at the playhead as a 1280×720 JPEG blob.
 * Returns null when there is no frame to capture.
 *
 * Title/logo customization options (all optional, defaults reproduce
 * the original behavior): titleColor, titleFontStyle ('bold-sans' |
 * 'rounded' | 'outlined'), titleBold, titleSize (px, 24–88),
 * titlePosition ('bottom' | 'lower-third' | 'center' | 'top'),
 * titleBacking, titleOutline, logoPosition ('bottom-right' |
 * 'bottom-left' | 'top-right' | 'top-left'), logoSize ('small' |
 * 'medium' | 'large').
 */
export async function captureThumbnail({
  video,
  clip,
  brandSettings = null,
  textOverlays = [],
  currentTime = 0,
  title = '',
  includeBrandLogo = false,
  titleColor = '#ffffff',
  titleFontStyle = 'bold-sans',
  titleBold = true,
  titleSize = TITLE_MAX_FONT,
  titlePosition = 'bottom',
  titleBacking = true,
  titleOutline = true,
  logoPosition = 'bottom-right',
  logoSize = 'medium',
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

  // Load the logo first so the title placement can avoid its rect.
  let logoImg = null;
  let logoRect = null;
  if (includeBrandLogo && brandSettings?.logo) {
    try {
      logoImg = await loadImage(brandSettings.logo);
      logoRect = logoRectFor(logoImg, logoPosition, logoSize, W, H);
    } catch {
      // A logo that fails to load must not lose the whole thumbnail.
      logoImg = null;
      logoRect = null;
    }
  }

  const trimmedTitle = (title || '').trim();
  if (trimmedTitle) {
    drawTitle(
      ctx,
      trimmedTitle,
      {
        color: titleColor,
        fontStyle: titleFontStyle,
        bold: titleBold,
        size: titleSize,
        position: titlePosition,
        backing: titleBacking,
        outline: titleOutline,
      },
      W,
      H,
      logoRect
    );
  }
  if (logoImg && logoRect) {
    ctx.drawImage(logoImg, logoRect.x, logoRect.y, logoRect.w, logoRect.h);
  }

  return new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
}
