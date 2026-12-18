import type { RgbImage } from '../engine/types.ts';

export interface DecodedRgbImage extends RgbImage {
  /** Intrinsic source image width before optional downscaling. */
  originalWidth: number;
  /** Intrinsic source image height before optional downscaling. */
  originalHeight: number;
}

export type EncodableMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

interface CanvasSurface {
  width: number;
  height: number;
  getContext(contextId: '2d'): CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
  convertToBlob?: (options?: ImageEncodeOptions) => Promise<Blob>;
  toBlob?: (callback: BlobCallback, type?: string, quality?: number) => void;
}

function createCanvasSurface(width: number, height: number): CanvasSurface {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  throw new Error('No Canvas API available in this environment.');
}

function releaseCanvasSurface(canvas: CanvasSurface): void {
  canvas.width = 0;
  canvas.height = 0;
}

function toBlobPart(bytes: ArrayBuffer | Uint8Array): BlobPart {
  if (bytes instanceof ArrayBuffer) {
    return bytes;
  }
  // Copy into a fresh ArrayBuffer-backed Uint8Array to avoid SharedArrayBuffer / mutation issues.
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy;
}

function validateRgbBuffer(rgb: RgbImage, fnName: string): void {
  const { width, height, data } = rgb;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError(
      `${fnName}: width (${width}) and height (${height}) must be positive integers`,
    );
  }
  const expected = width * height * 3;
  if (data.length !== expected) {
    throw new RangeError(
      `${fnName}: RGB buffer length (${data.length}) does not match width * height * 3 (${expected})`,
    );
  }
}

/**
 * Converts a tightly packed RGB image into an RGBA `ImageData` object (alpha = 255).
 * Does not mutate `rgb.data`.
 */
export function rgbToImageData(rgb: RgbImage): ImageData {
  validateRgbBuffer(rgb, 'rgbToImageData');
  const { data, width, height } = rgb;
  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);

  for (let i = 0, p3 = 0, p4 = 0; i < pixelCount; i++, p3 += 3, p4 += 4) {
    rgba[p4] = data[p3];
    rgba[p4 + 1] = data[p3 + 1];
    rgba[p4 + 2] = data[p3 + 2];
    rgba[p4 + 3] = 255;
  }

  return new ImageData(rgba, width, height);
}

/**
 * Decodes encoded image bytes (JPEG, PNG, WebP, etc.) into a tightly packed RGB buffer
 * using `createImageBitmap` and a 2D Canvas.
 *
 * - Processes at full/original resolution when `maxDim` is omitted.
 * - Downscales proportionally when `maxDim` is specified and smaller than `max(W, H)`.
 * - Always calls `bitmap.close()` and releases canvas backing storage in `finally`.
 */
export async function decodeImageToRgb(
  bytes: ArrayBuffer | Uint8Array,
  maxDim?: number,
): Promise<DecodedRgbImage> {
  if (typeof createImageBitmap !== 'function') {
    throw new Error('decodeImageToRgb: createImageBitmap is not available in this environment.');
  }

  const blob = new Blob([toBlobPart(bytes)]);
  const bitmap = await createImageBitmap(blob);

  let canvas: CanvasSurface | null = null;
  try {
    const originalWidth = bitmap.width;
    const originalHeight = bitmap.height;

    let width = originalWidth;
    let height = originalHeight;
    if (
      typeof maxDim === 'number' &&
      Number.isFinite(maxDim) &&
      maxDim > 0 &&
      Math.max(originalWidth, originalHeight) > maxDim
    ) {
      const scale = maxDim / Math.max(originalWidth, originalHeight);
      width = Math.max(1, Math.round(originalWidth * scale));
      height = Math.max(1, Math.round(originalHeight * scale));
    }

    canvas = createCanvasSurface(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('decodeImageToRgb: Failed to acquire 2D canvas context.');
    }

    ctx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ctx) {
      ctx.imageSmoothingQuality = 'high';
    }
    ctx.drawImage(bitmap, 0, 0, width, height);

    const imageData = ctx.getImageData(0, 0, width, height);
    const rgba = imageData.data;
    const pixelCount = width * height;
    const rgbData = new Uint8ClampedArray(pixelCount * 3);

    for (let i = 0, p3 = 0, p4 = 0; i < pixelCount; i++, p3 += 3, p4 += 4) {
      rgbData[p3] = rgba[p4];
      rgbData[p3 + 1] = rgba[p4 + 1];
      rgbData[p3 + 2] = rgba[p4 + 2];
    }

    return {
      data: rgbData,
      width,
      height,
      originalWidth,
      originalHeight,
    };
  } finally {
    bitmap.close();
    if (canvas) {
      releaseCanvasSurface(canvas);
    }
  }
}

/**
 * Encodes an `ImageData` buffer to a `Blob` via `OffscreenCanvas` or HTML Canvas.
 */
export async function encodeImageDataToBlob(
  imageData: ImageData,
  mimeType: EncodableMimeType = 'image/png',
  quality?: number,
): Promise<Blob> {
  const canvas = createCanvasSurface(imageData.width, imageData.height);
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('encodeImageDataToBlob: Failed to acquire 2D canvas context.');
    }
    ctx.putImageData(imageData, 0, 0);

    if (typeof canvas.convertToBlob === 'function') {
      return await canvas.convertToBlob({ type: mimeType, quality });
    }

    if (typeof canvas.toBlob === 'function') {
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob!(
          (blob) => {
            if (blob) {
              resolve(blob);
            } else {
              reject(new Error(`encodeImageDataToBlob: Failed to encode ${mimeType} blob.`));
            }
          },
          mimeType,
          quality,
        );
      });
    }

    throw new Error('encodeImageDataToBlob: Canvas implementation cannot export blobs.');
  } finally {
    releaseCanvasSurface(canvas);
  }
}

/**
 * Encodes a tightly packed RGB image to a `Blob` (`image/jpeg`, `image/png`, or `image/webp`)
 * using `OffscreenCanvas` with HTML Canvas fallback. Does not mutate `rgb.data`.
 */
export async function encodeRgbToBlob(
  rgb: RgbImage,
  mimeType: EncodableMimeType = 'image/png',
  quality?: number,
): Promise<Blob> {
  const imageData = rgbToImageData(rgb);
  return encodeImageDataToBlob(imageData, mimeType, quality);
}

/**
 * Computes Error Level Analysis (ELA) by re-compressing `rgb` as JPEG at `quality`
 * (default `0.90`), decoding back to RGB, and amplifying `|Original - Recompressed|`
 * by `scale` (default `15`). Does not mutate `rgb.data`.
 */
export async function computeElaImageData(
  rgb: RgbImage,
  quality = 0.9,
  scale = 15,
): Promise<ImageData> {
  validateRgbBuffer(rgb, 'computeElaImageData');

  const clampedQuality = Number.isFinite(quality)
    ? Math.max(0.01, Math.min(1, quality))
    : 0.9;
  const effectiveScale = Number.isFinite(scale) && scale > 0 ? scale : 0;

  const jpegBlob = await encodeRgbToBlob(rgb, 'image/jpeg', clampedQuality);
  const jpegBytes = await jpegBlob.arrayBuffer();
  const recompressed = await decodeImageToRgb(jpegBytes);

  const { data: orig, width, height } = rgb;
  const { data: recomp } = recompressed;
  if (recompressed.width !== width || recompressed.height !== height) {
    throw new Error(
      `computeElaImageData: Recompressed dimensions (${recompressed.width}x${recompressed.height}) do not match source (${width}x${height}).`,
    );
  }

  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);

  for (let i = 0, p3 = 0, p4 = 0; i < pixelCount; i++, p3 += 3, p4 += 4) {
    rgba[p4] = Math.round(Math.abs(orig[p3] - recomp[p3]) * effectiveScale);
    rgba[p4 + 1] = Math.round(Math.abs(orig[p3 + 1] - recomp[p3 + 1]) * effectiveScale);
    rgba[p4 + 2] = Math.round(Math.abs(orig[p3 + 2] - recomp[p3 + 2]) * effectiveScale);
    rgba[p4 + 3] = 255;
  }

  return new ImageData(rgba, width, height);
}
