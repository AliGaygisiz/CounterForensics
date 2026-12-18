import type { RgbImage } from '../engine/types.ts';

export const GEMINI_SVG_URL = '/assets/gemini.svg';

export interface WatermarkLayout {
  logoSize: number;
  padding: number;
}

export interface RasterizedWatermark extends WatermarkLayout {
  /** Tightly packed RGBA mask of length `logoSize * logoSize * 4` (pure white, scaled alpha). */
  mask: Uint8ClampedArray;
}

const rasterizedMaskCache = new Map<string, Uint8ClampedArray>();

/**
 * Computes the Gemini watermark dimensions and bottom-right padding from image dimensions:
 * - `logoSize = Math.floor(Math.sqrt(Math.min(H, W)) * 1.5)`
 * - `padding = Math.floor(logoSize * 0.66)`
 */
export function computeGeminiWatermarkLayout(
  width: number,
  height: number,
): WatermarkLayout {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { logoSize: 0, padding: 0 };
  }
  const shortSide = Math.min(width, height);
  const logoSize = Math.floor(Math.sqrt(shortSide) * 1.5);
  const padding = Math.floor(logoSize * 0.66);
  return { logoSize, padding };
}

/**
 * Prepares SVG markup with explicit pixel dimensions and white fill so browsers
 * rasterize vector paths crisply at `logoSize x logoSize` instead of `1em`.
 */
function prepareWhiteSvgMarkup(svgText: string, logoSize: number): string {
  return svgText.replace(/<svg\b([^>]*)>/i, (_match, attrs: string) => {
    const cleaned = attrs
      .replace(/\bwidth\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\bheight\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\bfill\s*=\s*["'][^"']*["']/gi, '');
    return `<svg${cleaned} width="${logoSize}" height="${logoSize}" fill="#ffffff">`;
  });
}

function loadImageFromBlobUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to decode SVG watermark image.'));
    img.src = url;
  });
}

/**
 * Rasterizes `/assets/gemini.svg` to a pure-white (`#ffffff`) RGBA mask at `opacity`
 * (default `0.5`) of dimensions `logoSize x logoSize`.
 *
 * Returns a fresh `Uint8ClampedArray` copy so callers may safely transfer its buffer
 * to a Web Worker without detaching the internal cache.
 */
export async function rasterizeGeminiWatermark(
  logoSize: number,
  svgUrl: string = GEMINI_SVG_URL,
  opacity = 0.5,
): Promise<Uint8ClampedArray> {
  if (!Number.isInteger(logoSize) || logoSize <= 0) {
    return new Uint8ClampedArray(0);
  }

  const clampedOpacity = Number.isFinite(opacity)
    ? Math.max(0, Math.min(1, opacity))
    : 0.5;
  const cacheKey = `${svgUrl}::${logoSize}::${clampedOpacity}`;
  const cached = rasterizedMaskCache.get(cacheKey);
  if (cached) {
    return cached.slice();
  }

  if (typeof document === 'undefined' || typeof fetch !== 'function') {
    throw new Error(
      'rasterizeGeminiWatermark: Browser DOM and fetch APIs are required to rasterize SVG.',
    );
  }

  const response = await fetch(svgUrl);
  if (!response.ok) {
    throw new Error(
      `rasterizeGeminiWatermark: Failed to fetch "${svgUrl}" (HTTP ${response.status}).`,
    );
  }
  const rawSvg = await response.text();
  const whiteSvg = prepareWhiteSvgMarkup(rawSvg, logoSize);
  const svgBlob = new Blob([whiteSvg], { type: 'image/svg+xml;charset=utf-8' });
  const blobUrl = URL.createObjectURL(svgBlob);

  const canvas = document.createElement('canvas');
  canvas.width = logoSize;
  canvas.height = logoSize;

  try {
    const img = await loadImageFromBlobUrl(blobUrl);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('rasterizeGeminiWatermark: Failed to acquire 2D canvas context.');
    }

    ctx.clearRect(0, 0, logoSize, logoSize);
    ctx.drawImage(img, 0, 0, logoSize, logoSize);

    const imageData = ctx.getImageData(0, 0, logoSize, logoSize);
    const rgba = imageData.data;

    // Force pure white RGB (#ffffff) and scale alpha by opacity (0.5 default).
    for (let i = 0; i < rgba.length; i += 4) {
      rgba[i] = 255;
      rgba[i + 1] = 255;
      rgba[i + 2] = 255;
      rgba[i + 3] = Math.round(rgba[i + 3] * clampedOpacity);
    }

    const mask = new Uint8ClampedArray(rgba);
    rasterizedMaskCache.set(cacheKey, mask);
    return mask.slice();
  } finally {
    URL.revokeObjectURL(blobUrl);
    canvas.width = 0;
    canvas.height = 0;
  }
}

/**
 * Convenience helper that computes the Gemini watermark layout for `(width, height)`
 * and rasterizes `/assets/gemini.svg` to the corresponding pure-white 50%-opacity RGBA mask.
 */
export async function prepareGeminiWatermark(
  width: number,
  height: number,
  svgUrl: string = GEMINI_SVG_URL,
  opacity = 0.5,
): Promise<RasterizedWatermark> {
  const { logoSize, padding } = computeGeminiWatermarkLayout(width, height);
  if (logoSize <= 0) {
    return { logoSize: 0, padding: 0, mask: new Uint8ClampedArray(0) };
  }
  const mask = await rasterizeGeminiWatermark(logoSize, svgUrl, opacity);
  return { logoSize, padding, mask };
}

/**
 * Alpha-blends a rasterized `logoSize x logoSize` RGBA watermark mask into the
 * bottom-right corner of `rgb` with `padding` pixels from the bottom and right edges.
 *
 * Always returns a new `RgbImage` and never mutates `rgb.data` or `mask`.
 */
export function applyGeminiWatermark(
  rgb: RgbImage,
  mask: Uint8ClampedArray,
  logoSize: number,
  padding: number,
): RgbImage {
  const { data, width, height } = rgb;
  if (!Number.isInteger(width) || width < 0 || !Number.isInteger(height) || height < 0) {
    throw new RangeError(
      `applyGeminiWatermark: width (${width}) and height (${height}) must be non-negative integers`,
    );
  }
  const expectedRgbLen = width * height * 3;
  if (data.length !== expectedRgbLen) {
    throw new RangeError(
      `applyGeminiWatermark: RGB buffer length (${data.length}) does not match width * height * 3 (${expectedRgbLen})`,
    );
  }

  const out = new Uint8ClampedArray(data);

  if (
    width === 0 ||
    height === 0 ||
    !Number.isInteger(logoSize) ||
    logoSize <= 0 ||
    mask.length === 0
  ) {
    return { data: out, width, height };
  }

  const expectedMaskLen = logoSize * logoSize * 4;
  if (mask.length !== expectedMaskLen) {
    throw new RangeError(
      `applyGeminiWatermark: mask length (${mask.length}) does not match logoSize * logoSize * 4 (${expectedMaskLen})`,
    );
  }

  const safePadding = Number.isFinite(padding) ? Math.max(0, Math.floor(padding)) : 0;
  const yOffset = height - logoSize - safePadding;
  const xOffset = width - logoSize - safePadding;

  if (yOffset < 0 || xOffset < 0) {
    return { data: out, width, height };
  }

  for (let my = 0; my < logoSize; my++) {
    const maskRow = my * logoSize * 4;
    const dstRow = (yOffset + my) * width * 3;

    for (let mx = 0; mx < logoSize; mx++) {
      const mIdx = maskRow + mx * 4;
      const alphaByte = mask[mIdx + 3];
      if (alphaByte === 0) {
        continue;
      }

      const alpha = alphaByte / 255;
      const invAlpha = 1 - alpha;
      const dstIdx = dstRow + (xOffset + mx) * 3;

      out[dstIdx] = Math.round(mask[mIdx] * alpha + out[dstIdx] * invAlpha);
      out[dstIdx + 1] = Math.round(mask[mIdx + 1] * alpha + out[dstIdx + 1] * invAlpha);
      out[dstIdx + 2] = Math.round(mask[mIdx + 2] * alpha + out[dstIdx + 2] * invAlpha);
    }
  }

  return { data: out, width, height };
}
