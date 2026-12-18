import piexif, { type ExifDict, type ExifDmsRational } from 'piexifjs';
import type { AiSignatureProfile, CameraModelProfile } from './types';

export type JpegMetadataProfile =
  | CameraModelProfile
  | Extract<AiSignatureProfile, 'Google Tag' | 'ChatGPT Tag'>;

export type PngMetadataProfile =
  | 'None'
  | Extract<AiSignatureProfile, 'Midjourney Tag' | 'Stable Diffusion'>;

export interface JpegMetadataParams {
  injectGps?: boolean;
  latitude?: number;
  longitude?: number;
  /** Optional local timestamp override (primarily for deterministic testing). */
  date?: Date;
}

export interface PngMetadataParams {
  prompt?: string;
  width?: number;
  height?: number;
  /** Optional deterministic 8-digit job ID for Midjourney Tag. */
  jobId?: number | string;
  /** Optional deterministic 9-digit seed for Stable Diffusion. */
  seed?: number;
}

export interface PngTextEntry {
  keyword: string;
  text: string;
}

const DEFAULT_PROMPT = 'A futuristic cyberpunk city...';
const DEFAULT_LATITUDE = 40.7128;
const DEFAULT_LONGITUDE = -74.006;

const JPEG_SOI_0 = 0xff;
const JPEG_SOI_1 = 0xd8;
const JPEG_APP0 = 0xe0;
const JPEG_APP1 = 0xe1;
const JPEG_SOS = 0xda;
const JPEG_EOI = 0xd9;

const EXIF_HEADER = new Uint8Array([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]); // "Exif\0\0"
const XMP_APP1_HEADER = new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0');
const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const utf8Encoder = new TextEncoder();

// ---------------------------------------------------------------------------
// IEEE 802.3 / ISO 3309 CRC32 (PNG chunk integrity)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/**
 * Computes the standard IEEE 802.3 / PNG CRC32 checksum (unsigned 32-bit).
 */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.byteLength; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// ---------------------------------------------------------------------------
// Shared Byte & Formatting Helpers
// ---------------------------------------------------------------------------

function toUint8Array(bytes: ArrayBuffer | Uint8Array): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const part of parts) {
    total += part.byteLength;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function hasPrefix(data: Uint8Array, offset: number, prefix: Uint8Array): boolean {
  if (offset + prefix.byteLength > data.byteLength) {
    return false;
  }
  for (let i = 0; i < prefix.byteLength; i++) {
    if (data[offset + i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

function bytesToBinaryString(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let result = '';
  for (let i = 0; i < bytes.byteLength; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.byteLength));
    result += String.fromCharCode(...slice);
  }
  return result;
}

function binaryStringToBytes(str: string): Uint8Array {
  const out = new Uint8Array(str.length);
  for (let i = 0; i < str.length; i++) {
    out[i] = str.charCodeAt(i) & 0xff;
  }
  return out;
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatExifTimestamp(date: Date): string {
  const yyyy = date.getFullYear();
  const mm = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const min = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  return `${yyyy}:${mm}:${dd} ${hh}:${min}:${ss}`;
}

function isJpeg(data: Uint8Array): boolean {
  return data.byteLength >= 2 && data[0] === JPEG_SOI_0 && data[1] === JPEG_SOI_1;
}

function isPngBytes(data: Uint8Array): boolean {
  return data.byteLength >= PNG_SIGNATURE.byteLength && hasPrefix(data, 0, PNG_SIGNATURE);
}

/**
 * Converts decimal degrees (non-negative magnitude) into EXIF GPS DMS rationals:
 * `[[degrees, 1], [minutes, 1], [seconds * 100, 100]]`.
 */
export function degToDmsRational(deg: number): ExifDmsRational {
  const absDeg = Math.abs(deg);
  let d = Math.floor(absDeg);
  const minFloat = (absDeg - d) * 60;
  let m = Math.floor(minFloat);
  let secHundredths = Math.round((minFloat - m) * 60 * 100);

  if (secHundredths >= 6000) {
    secHundredths -= 6000;
    m += 1;
  }
  if (m >= 60) {
    m -= 60;
    d += 1;
  }

  return [
    [d, 1],
    [m, 1],
    [secHundredths, 100],
  ];
}

function buildGpsIfd(latitude: number, longitude: number): Record<number, unknown> {
  const clampedLat = Math.max(-90, Math.min(90, latitude));
  const clampedLon = Math.max(-180, Math.min(180, longitude));

  return {
    [piexif.GPSIFD.GPSLatitudeRef]: clampedLat >= 0 ? 'N' : 'S',
    [piexif.GPSIFD.GPSLatitude]: degToDmsRational(clampedLat),
    [piexif.GPSIFD.GPSLongitudeRef]: clampedLon >= 0 ? 'E' : 'W',
    [piexif.GPSIFD.GPSLongitude]: degToDmsRational(clampedLon),
  };
}

/**
 * Builds the standard Adobe XMP RDF/XML packet for Google Generative AI provenance.
 */
export function buildGoogleXmpPacket(): string {
  return [
    '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>',
    '<x:xmpmeta xmlns:x="adobe:ns:meta/" x:xmptk="XMP Core 4.4.0">',
    ' <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '  <rdf:Description rdf:about=""',
    '    xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"',
    '    xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/">',
    '   <photoshop:Credit>Made with Google AI</photoshop:Credit>',
    '   <Iptc4xmpExt:DigitalSourceType>http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia</Iptc4xmpExt:DigitalSourceType>',
    '  </rdf:Description>',
    ' </rdf:RDF>',
    '</x:xmpmeta>',
    '<?xpacket end="w"?>',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// JPEG APP1 XMP Segment Injector
// ---------------------------------------------------------------------------

function buildJpegApp1XmpSegment(xmpXml: string): Uint8Array {
  const xmlBytes = utf8Encoder.encode(xmpXml);
  const segmentLength = 2 + XMP_APP1_HEADER.byteLength + xmlBytes.byteLength;
  if (segmentLength > 0xffff) {
    throw new Error(`XMP APP1 segment exceeds maximum JPEG segment size (${segmentLength} bytes)`);
  }

  const segment = new Uint8Array(2 + segmentLength);
  segment[0] = 0xff;
  segment[1] = JPEG_APP1;
  segment[2] = (segmentLength >>> 8) & 0xff;
  segment[3] = segmentLength & 0xff;
  segment.set(XMP_APP1_HEADER, 4);
  segment.set(xmlBytes, 4 + XMP_APP1_HEADER.byteLength);
  return segment;
}

function isStandaloneJpegMarker(marker: number): boolean {
  return (
    marker === 0x01 ||
    (marker >= 0xd0 && marker <= 0xd7) ||
    marker === JPEG_SOI_1 ||
    marker === JPEG_EOI
  );
}

/**
 * Injects a standard JPEG `APP1` XMP segment (`0xFF 0xE1` + `http://ns.adobe.com/xap/1.0/\0`)
 * immediately after any leading `APP0` / `APP1` EXIF segments and before image/scan markers.
 * Replaces any pre-existing `APP1` XMP segments without mutating the input buffer.
 */
export function injectJpegApp1Xmp(
  jpegBytes: ArrayBuffer | Uint8Array,
  xmpXml: string,
): Uint8Array {
  const data = toUint8Array(jpegBytes);
  if (!isJpeg(data)) {
    throw new Error('Invalid JPEG byte stream: missing SOI marker (0xFF 0xD8)');
  }

  const xmpSegment = buildJpegApp1XmpSegment(xmpXml);
  const leadingParts: Uint8Array[] = [data.subarray(0, 2)]; // SOI
  const trailingParts: Uint8Array[] = [];
  let placedAfterLead = false;

  let offset = 2;
  while (offset < data.byteLength) {
    // Skip any 0xFF fill bytes before marker byte.
    if (data[offset] !== 0xff) {
      trailingParts.push(data.subarray(offset));
      break;
    }

    const markerStart = offset;
    while (offset < data.byteLength && data[offset] === 0xff) {
      offset++;
    }
    if (offset >= data.byteLength) {
      trailingParts.push(data.subarray(markerStart));
      break;
    }

    const marker = data[offset];
    offset++;

    // Start of Scan (SOS) or End of Image (EOI): copy remainder verbatim.
    if (marker === JPEG_SOS || marker === JPEG_EOI) {
      trailingParts.push(data.subarray(markerStart));
      break;
    }

    if (isStandaloneJpegMarker(marker)) {
      placedAfterLead = true;
      trailingParts.push(data.subarray(markerStart, offset));
      continue;
    }

    if (offset + 2 > data.byteLength) {
      trailingParts.push(data.subarray(markerStart));
      break;
    }

    const segLength = (data[offset] << 8) | data[offset + 1];
    if (segLength < 2 || offset + segLength > data.byteLength) {
      trailingParts.push(data.subarray(markerStart));
      break;
    }

    const payloadStart = offset + 2;
    const segEnd = offset + segLength;
    const segmentSlice = data.subarray(markerStart, segEnd);

    // Strip any existing APP1 XMP segment so re-injection does not duplicate XMP.
    if (marker === JPEG_APP1 && hasPrefix(data, payloadStart, XMP_APP1_HEADER)) {
      offset = segEnd;
      continue;
    }

    const isLeadHeader =
      !placedAfterLead &&
      (marker === JPEG_APP0 ||
        (marker === JPEG_APP1 && hasPrefix(data, payloadStart, EXIF_HEADER)));

    if (isLeadHeader) {
      leadingParts.push(segmentSlice);
    } else {
      placedAfterLead = true;
      trailingParts.push(segmentSlice);
    }

    offset = segEnd;
  }

  return concatBytes(...leadingParts, xmpSegment, ...trailingParts);
}

// ---------------------------------------------------------------------------
// JPEG Metadata Injector (Camera Profiles + Google Tag + ChatGPT Tag)
// ---------------------------------------------------------------------------

/**
 * Injects complete EXIF (and optional GPS / standard JPEG APP1 XMP) metadata
 * into a JPEG byte stream for the specified profile. Never mutates the input.
 */
export function injectJpegMetadata(
  jpegBytes: ArrayBuffer | Uint8Array,
  profile: JpegMetadataProfile,
  params: JpegMetadataParams = {},
): Uint8Array {
  const data = toUint8Array(jpegBytes);
  if (profile === 'None') {
    return new Uint8Array(data);
  }
  if (!isJpeg(data)) {
    throw new Error('Invalid JPEG byte stream: missing SOI marker (0xFF 0xD8)');
  }

  const timestamp = formatExifTimestamp(params.date ?? new Date());
  const exifDict: ExifDict = {
    '0th': {},
    Exif: {
      [piexif.ExifIFD.ExifVersion]: '0232',
    },
    GPS: {},
    '1st': {},
    thumbnail: null,
  };

  let xmpPacketToInject: string | null = null;

  if (profile === 'iPhone 15 Pro') {
    exifDict['0th'] = {
      [piexif.ImageIFD.Make]: 'Apple',
      [piexif.ImageIFD.Model]: 'iPhone 15 Pro',
      [piexif.ImageIFD.Software]: '17.5.1',
      [piexif.ImageIFD.DateTime]: timestamp,
    };
    exifDict.Exif = {
      [piexif.ExifIFD.LensModel]: 'iPhone 15 Pro back triple camera 6.765mm f/1.78',
      [piexif.ExifIFD.FocalLength]: [6765, 1000],
      [piexif.ExifIFD.FNumber]: [178, 100],
      [piexif.ExifIFD.ExposureTime]: [1, 120],
      [piexif.ExifIFD.ISOSpeedRatings]: 64,
      [piexif.ExifIFD.WhiteBalance]: 0,
      [piexif.ExifIFD.ColorSpace]: 1,
      [piexif.ExifIFD.MeteringMode]: 5,
      [piexif.ExifIFD.Flash]: 16,
      [piexif.ExifIFD.DateTimeOriginal]: timestamp,
      [piexif.ExifIFD.DateTimeDigitized]: timestamp,
      [piexif.ExifIFD.ExifVersion]: '0232',
    };
    if (params.injectGps) {
      const lat =
        typeof params.latitude === 'number' && Number.isFinite(params.latitude)
          ? params.latitude
          : DEFAULT_LATITUDE;
      const lon =
        typeof params.longitude === 'number' && Number.isFinite(params.longitude)
          ? params.longitude
          : DEFAULT_LONGITUDE;
      exifDict.GPS = buildGpsIfd(lat, lon) as ExifDict['GPS'];
    }
  } else if (profile === 'Sony A7III') {
    exifDict['0th'] = {
      [piexif.ImageIFD.Make]: 'SONY',
      [piexif.ImageIFD.Model]: 'ILCE-7M3',
      [piexif.ImageIFD.Software]: 'ILCE-7M3 v4.01',
      [piexif.ImageIFD.DateTime]: timestamp,
    };
    exifDict.Exif = {
      [piexif.ExifIFD.LensModel]: 'FE 35mm F1.4 GM',
      [piexif.ExifIFD.FocalLength]: [350, 10],
      [piexif.ExifIFD.FNumber]: [28, 10],
      [piexif.ExifIFD.ExposureTime]: [1, 250],
      [piexif.ExifIFD.ISOSpeedRatings]: 100,
      [piexif.ExifIFD.WhiteBalance]: 0,
      [piexif.ExifIFD.ColorSpace]: 1,
      [piexif.ExifIFD.MeteringMode]: 5,
      [piexif.ExifIFD.Flash]: 16,
      [piexif.ExifIFD.DateTimeOriginal]: timestamp,
      [piexif.ExifIFD.DateTimeDigitized]: timestamp,
      [piexif.ExifIFD.ExifVersion]: '0232',
    };
    if (params.injectGps) {
      const lat =
        typeof params.latitude === 'number' && Number.isFinite(params.latitude)
          ? params.latitude
          : DEFAULT_LATITUDE;
      const lon =
        typeof params.longitude === 'number' && Number.isFinite(params.longitude)
          ? params.longitude
          : DEFAULT_LONGITUDE;
      exifDict.GPS = buildGpsIfd(lat, lon) as ExifDict['GPS'];
    }
  } else if (profile === 'Google Tag') {
    const xmpXml = buildGoogleXmpPacket();
    xmpPacketToInject = xmpXml;
    const xmpByteArray = Array.from(utf8Encoder.encode(xmpXml));

    exifDict['0th'] = {
      [piexif.ImageIFD.Make]: 'Google',
      [piexif.ImageIFD.Model]: 'Google Generative AI',
      [piexif.ImageIFD.Software]: 'Picasa',
      [piexif.ImageIFD.ImageDescription]:
        'Digital Source Type: http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
      [piexif.ImageIFD.XMLPacket]: xmpByteArray,
    };
  } else if (profile === 'ChatGPT Tag') {
    exifDict['0th'] = {
      [piexif.ImageIFD.Make]: 'OpenAI',
      [piexif.ImageIFD.Model]: 'DALL-E 3',
      [piexif.ImageIFD.Software]: 'GPT-4o, OpenAI API',
      [piexif.ImageIFD.ImageDescription]: 'AI Generated Image',
    };
    exifDict.Exif = {
      [piexif.ExifIFD.UserComment]:
        'JUMD Label: c2pa | Actions: c2pa.created | Digital Source Type: trainedAlgorithmicMedia',
      [piexif.ExifIFD.ExifVersion]: '0232',
    };
  }

  const exifBinary = piexif.dump(exifDict);
  const jpegWithExifBinary = piexif.insert(exifBinary, bytesToBinaryString(data));
  const jpegWithExif = binaryStringToBytes(jpegWithExifBinary);

  if (xmpPacketToInject !== null) {
    return injectJpegApp1Xmp(jpegWithExif, xmpPacketToInject);
  }

  return jpegWithExif;
}

// ---------------------------------------------------------------------------
// PNG tEXt Chunk Serializer & Injector (IEEE CRC32)
// ---------------------------------------------------------------------------

function encodeLatin1(str: string): Uint8Array {
  // Strip NUL bytes (which act as keyword/text separators in PNG tEXt chunks)
  // and map code points > 0xFF to '?' per ISO-8859-1.
  const bytes: number[] = [];
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code === 0) continue;
    bytes.push(code <= 0xff ? code : 0x3f);
  }
  return Uint8Array.from(bytes);
}

/**
 * Serializes a single PNG `tEXt` chunk with big-endian length, ASCII chunk type,
 * `keyword\0text` Latin-1 payload, and IEEE CRC32 checksum.
 */
export function buildPngTextChunk(keyword: string, text: string): Uint8Array {
  const kwBytes = encodeLatin1(keyword.trim());
  if (kwBytes.byteLength === 0 || kwBytes.byteLength > 79) {
    throw new Error(`Invalid PNG tEXt keyword length (${kwBytes.byteLength}); must be 1..79 bytes`);
  }
  const textBytes = encodeLatin1(text);
  const payloadLength = kwBytes.byteLength + 1 + textBytes.byteLength;

  const chunk = new Uint8Array(12 + payloadLength);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payloadLength, false);

  // Chunk type: "tEXt"
  chunk[4] = 0x74; // 't'
  chunk[5] = 0x45; // 'E'
  chunk[6] = 0x58; // 'X'
  chunk[7] = 0x74; // 't'

  chunk.set(kwBytes, 8);
  chunk[8 + kwBytes.byteLength] = 0x00;
  chunk.set(textBytes, 8 + kwBytes.byteLength + 1);

  const checksum = crc32(chunk.subarray(4, 8 + payloadLength));
  view.setUint32(8 + payloadLength, checksum, false);

  return chunk;
}

function readPngChunkType(data: Uint8Array, offset: number): string {
  return String.fromCharCode(
    data[offset],
    data[offset + 1],
    data[offset + 2],
    data[offset + 3],
  );
}

function readPngDimensionsFromIhdr(data: Uint8Array): { width: number; height: number } | null {
  if (data.byteLength < 33) {
    return null;
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const ihdrLength = view.getUint32(8, false);
  const ihdrType = readPngChunkType(data, 12);
  if (ihdrType !== 'IHDR' || ihdrLength < 8) {
    return null;
  }
  const width = view.getUint32(16, false);
  const height = view.getUint32(20, false);
  return { width, height };
}

function readTextChunkKeyword(payload: Uint8Array): string | null {
  let nullIdx = -1;
  for (let i = 0; i < payload.byteLength; i++) {
    if (payload[i] === 0) {
      nullIdx = i;
      break;
    }
  }
  if (nullIdx <= 0) {
    return null;
  }
  let kw = '';
  for (let i = 0; i < nullIdx; i++) {
    kw += String.fromCharCode(payload[i]);
  }
  return kw;
}

/**
 * Injects one or more CRC32-signed PNG `tEXt` chunks immediately before the first
 * `IDAT` chunk (or before `IEND` if no `IDAT` chunk is present). Replaces any
 * pre-existing `tEXt` chunks sharing the same keyword. Never mutates input bytes.
 */
export function injectPngTextChunks(
  pngBytes: ArrayBuffer | Uint8Array,
  entries: PngTextEntry[],
): Uint8Array {
  const data = toUint8Array(pngBytes);
  if (!isPngBytes(data)) {
    throw new Error('Invalid PNG byte stream: missing 8-byte PNG signature');
  }
  if (entries.length === 0) {
    return new Uint8Array(data);
  }

  const newChunks = entries.map((e) => buildPngTextChunk(e.keyword, e.text));
  const injectedKeywords = new Set(entries.map((e) => e.keyword.trim()));
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);

  const outputParts: Uint8Array[] = [data.subarray(0, PNG_SIGNATURE.byteLength)];
  let inserted = false;
  let offset = PNG_SIGNATURE.byteLength;

  while (offset + 12 <= data.byteLength) {
    const length = view.getUint32(offset, false);
    const type = readPngChunkType(data, offset + 4);
    const chunkTotal = 12 + length;

    if (length > data.byteLength - (offset + 12)) {
      // Truncated trailing chunk: insert before it if not yet inserted and copy remainder.
      if (!inserted) {
        outputParts.push(...newChunks);
        inserted = true;
      }
      outputParts.push(data.subarray(offset));
      return concatBytes(...outputParts);
    }

    if (!inserted && (type === 'IDAT' || type === 'IEND')) {
      outputParts.push(...newChunks);
      inserted = true;
    }

    // Drop duplicate tEXt chunks with matching keywords so re-injection is idempotent.
    if (type === 'tEXt') {
      const payload = data.subarray(offset + 8, offset + 8 + length);
      const kw = readTextChunkKeyword(payload);
      if (kw !== null && injectedKeywords.has(kw)) {
        offset += chunkTotal;
        continue;
      }
    }

    outputParts.push(data.subarray(offset, offset + chunkTotal));
    offset += chunkTotal;

    if (type === 'IEND') {
      break;
    }
  }

  if (!inserted) {
    outputParts.push(...newChunks);
  }

  if (offset < data.byteLength) {
    outputParts.push(data.subarray(offset));
  }

  return concatBytes(...outputParts);
}

function randomIntInclusive(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * Injects AI provenance PNG `tEXt` chunks (`Midjourney Tag` or `Stable Diffusion`)
 * with valid IEEE CRC32 checksums before the first `IDAT` chunk.
 * Never mutates the input buffer.
 */
export function injectPngMetadata(
  pngBytes: ArrayBuffer | Uint8Array,
  profile: PngMetadataProfile,
  params: PngMetadataParams = {},
): Uint8Array {
  const data = toUint8Array(pngBytes);
  if (profile === 'None') {
    return new Uint8Array(data);
  }
  if (!isPngBytes(data)) {
    throw new Error('Invalid PNG byte stream: missing 8-byte PNG signature');
  }

  const prompt =
    typeof params.prompt === 'string' && params.prompt.trim().length > 0
      ? params.prompt.trim()
      : DEFAULT_PROMPT;

  if (profile === 'Midjourney Tag') {
    const jobId =
      params.jobId !== undefined
        ? String(params.jobId)
        : String(randomIntInclusive(10_000_000, 99_999_999));

    return injectPngTextChunks(data, [
      { keyword: 'Description', text: `${prompt} --v 7 Job ID: ${jobId}` },
      { keyword: 'Author', text: 'Midjourney' },
      { keyword: 'Software', text: 'Midjourney v7' },
    ]);
  }

  if (profile === 'Stable Diffusion') {
    const ihdrDims = readPngDimensionsFromIhdr(data);
    const width = params.width ?? ihdrDims?.width ?? 1024;
    const height = params.height ?? ihdrDims?.height ?? 1024;
    const seed = params.seed ?? randomIntInclusive(100_000_000, 999_999_999);

    const parametersText =
      `${prompt}\n` +
      `Negative prompt: blurry, lowres, watermark\n` +
      `Steps: 30, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: ${seed}, Size: ${width}x${height}, Model: sd_xl_base_1.0`;

    return injectPngTextChunks(data, [{ keyword: 'parameters', text: parametersText }]);
  }

  return new Uint8Array(data);
}
