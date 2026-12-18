import { isPng } from './pngChunks';

export interface C2paDetectionResult {
  detected: boolean;
  container: 'jpeg-app11' | 'png-cabx' | null;
  markers: string[];
}

/**
 * Primary 4-byte JUMBF / C2PA box type signatures inside JPEG APP11 segments.
 */
const PRIMARY_JUMBF_SIGNATURES = ['jumb', 'c2pa', 'c2ma', 'c2as'] as const;

/**
 * Additional JUMBF / C2PA box types and standard assertion labels reported
 * alongside primary signatures when C2PA content is detected.
 */
const SECONDARY_C2PA_MARKERS = [
  'jumd',
  'c2cl',
  'c2cs',
  'c2pa.assertions',
  'c2pa.claim',
  'c2pa.signature',
  'c2pa.actions',
  'c2pa.hash.data',
] as const;

const encoder = new TextEncoder();

const PRIMARY_PATTERNS = PRIMARY_JUMBF_SIGNATURES.map((label) => ({
  label,
  bytes: encoder.encode(label),
}));

const SECONDARY_PATTERNS = SECONDARY_C2PA_MARKERS.map((label) => ({
  label,
  bytes: encoder.encode(label),
}));

function toUint8Array(bytes: ArrayBuffer | Uint8Array): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function containsSubsequence(haystack: Uint8Array, needle: Uint8Array): boolean {
  const nLen = needle.length;
  const hLen = haystack.length;
  if (nLen === 0 || nLen > hLen) {
    return false;
  }
  const first = needle[0];
  const limit = hLen - nLen;

  outer: for (let i = 0; i <= limit; i++) {
    if (haystack[i] !== first) continue;
    for (let j = 1; j < nLen; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return true;
  }
  return false;
}

function scanPayloadForMarkers(
  payload: Uint8Array,
  markers: Set<string>,
  requirePrimary: boolean,
): boolean {
  let foundPrimary = false;
  for (const { label, bytes } of PRIMARY_PATTERNS) {
    if (containsSubsequence(payload, bytes)) {
      foundPrimary = true;
      markers.add(label);
    }
  }

  if (foundPrimary || !requirePrimary) {
    for (const { label, bytes } of SECONDARY_PATTERNS) {
      if (containsSubsequence(payload, bytes)) {
        markers.add(label);
      }
    }
  }

  return foundPrimary;
}

function isJpeg(data: Uint8Array): boolean {
  return data.byteLength >= 2 && data[0] === 0xff && data[1] === 0xd8;
}

function detectJpegC2pa(data: Uint8Array): C2paDetectionResult {
  const markers = new Set<string>();
  let detected = false;
  let offset = 2;

  while (offset < data.byteLength) {
    // JPEG markers start with one or more 0xFF bytes.
    if (data[offset] !== 0xff) {
      break;
    }
    while (offset < data.byteLength && data[offset] === 0xff) {
      offset++;
    }
    if (offset >= data.byteLength) {
      break;
    }

    const marker = data[offset];
    offset++;

    // End of Image (EOI) or Start of Scan (SOS) — APP segments precede SOS.
    if (marker === 0xd9 || marker === 0xda) {
      break;
    }

    // Standalone markers without a 2-byte length field: RST0..RST7, SOI, TEM.
    if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) {
      continue;
    }

    if (offset + 2 > data.byteLength) {
      break;
    }
    const segmentLength = (data[offset] << 8) | data[offset + 1];
    if (segmentLength < 2 || offset + segmentLength > data.byteLength) {
      break;
    }

    // APP11 (0xFF 0xEB) carries JPEG XT / JUMBF / C2PA boxes.
    if (marker === 0xeb) {
      const payload = data.subarray(offset + 2, offset + segmentLength);
      if (scanPayloadForMarkers(payload, markers, true)) {
        detected = true;
      }
    }

    offset += segmentLength;
  }

  return {
    detected,
    container: detected ? 'jpeg-app11' : null,
    markers: Array.from(markers),
  };
}

function detectPngC2pa(data: Uint8Array): C2paDetectionResult {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const markers = new Set<string>();
  let detected = false;
  let offset = 8; // skip 8-byte PNG signature

  while (offset + 12 <= data.byteLength) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      data[offset + 4],
      data[offset + 5],
      data[offset + 6],
      data[offset + 7],
    );
    const dataStart = offset + 8;

    if (length > data.byteLength - dataStart - 4) {
      break;
    }

    if (type === 'caBX') {
      detected = true;
      markers.add('caBX');
      const payload = data.subarray(dataStart, dataStart + length);
      scanPayloadForMarkers(payload, markers, false);
    } else if (type === 'IEND') {
      break;
    }

    offset = dataStart + length + 4;
  }

  return {
    detected,
    container: detected ? 'png-cabx' : null,
    markers: Array.from(markers),
  };
}

/**
 * Detects C2PA / JUMBF Content Credentials in JPEG (`APP11` / `0xFF 0xEB`) and
 * PNG (`caBX` chunk) byte streams without requiring external native/WASM SDKs.
 */
export function detectC2pa(bytes: ArrayBuffer | Uint8Array): C2paDetectionResult {
  const data = toUint8Array(bytes);
  if (isJpeg(data)) {
    return detectJpegC2pa(data);
  }
  if (isPng(data)) {
    return detectPngC2pa(data);
  }
  return {
    detected: false,
    container: null,
    markers: [],
  };
}
