import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import piexif from 'piexifjs';
import { extractMetadata, type MetadataEntry } from '../metadataReader';
import { isPng, parsePngTextChunks } from '../pngChunks';
import {
  buildGoogleXmpPacket,
  buildPngTextChunk,
  crc32,
  degToDmsRational,
  injectJpegApp1Xmp,
  injectJpegMetadata,
  injectPngMetadata,
  injectPngTextChunks,
} from '../metadataWriter';

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

// ---------------------------------------------------------------------------
// Synthetic Container Builders & Binary Inspectors
// ---------------------------------------------------------------------------

const PNG_SIG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((acc, p) => acc + p.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

function makeValidPngChunk(type: string, payload: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + payload.byteLength);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.byteLength, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(payload, 8);
  view.setUint32(8 + payload.byteLength, crc32(chunk.subarray(4, 8 + payload.byteLength)), false);
  return chunk;
}

function makeMinimalValidPng(width = 640, height = 480, extraPreIdatChunks: Uint8Array[] = []): Uint8Array {
  const ihdrPayload = new Uint8Array(13);
  const view = new DataView(ihdrPayload.buffer);
  view.setUint32(0, width, false);
  view.setUint32(4, height, false);
  ihdrPayload[8] = 8; // bit depth
  ihdrPayload[9] = 2; // RGB
  // Minimal dummy IDAT payload
  const idatPayload = new Uint8Array([0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01]);
  return concatBytes(
    PNG_SIG,
    makeValidPngChunk('IHDR', ihdrPayload),
    ...extraPreIdatChunks,
    makeValidPngChunk('IDAT', idatPayload),
    makeValidPngChunk('IEND', new Uint8Array(0)),
  );
}

function makeJpegSegment(markerSecondByte: number, payload: Uint8Array): Uint8Array {
  const length = payload.byteLength + 2;
  const seg = new Uint8Array(2 + length);
  seg[0] = 0xff;
  seg[1] = markerSecondByte;
  seg[2] = (length >> 8) & 0xff;
  seg[3] = length & 0xff;
  seg.set(payload, 4);
  return seg;
}

function makeMinimalJpeg(withApp0 = true): Uint8Array {
  const soi = new Uint8Array([0xff, 0xd8]);
  const app0 = makeJpegSegment(
    0xe0,
    new Uint8Array([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00]),
  );
  // Dummy DQT segment so we can verify APP1 XMP lands before DQT/SOS
  const dqt = makeJpegSegment(0xdb, new Uint8Array([0x00, 0x10, 0x10, 0x10]));
  // Minimal SOS + dummy entropy-coded scan bytes + EOI
  const sosAndScan = new Uint8Array([
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
    0x12, 0x34, 0x56, 0x78, 0x9a,
  ]);
  const eoi = new Uint8Array([0xff, 0xd9]);
  return withApp0
    ? concatBytes(soi, app0, dqt, sosAndScan, eoi)
    : concatBytes(soi, dqt, sosAndScan, eoi);
}

interface ParsedJpegSegment {
  marker: number;
  payload: Uint8Array;
}

function parseJpegSegmentsBeforeSos(jpeg: Uint8Array): {
  segments: ParsedJpegSegment[];
  sosOffset: number;
} {
  expect(jpeg[0]).toBe(0xff);
  expect(jpeg[1]).toBe(0xd8);
  const segments: ParsedJpegSegment[] = [];
  let offset = 2;

  while (offset < jpeg.byteLength) {
    expect(jpeg[offset]).toBe(0xff);
    while (offset < jpeg.byteLength && jpeg[offset] === 0xff) {
      offset++;
    }
    const marker = jpeg[offset++];
    if (marker === 0xda) {
      return { segments, sosOffset: offset - 2 };
    }
    if (marker === 0xd9) {
      return { segments, sosOffset: offset - 2 };
    }
    const segLen = (jpeg[offset] << 8) | jpeg[offset + 1];
    expect(segLen).toBeGreaterThanOrEqual(2);
    const payload = jpeg.subarray(offset + 2, offset + segLen);
    segments.push({ marker, payload });
    offset += segLen;
  }

  return { segments, sosOffset: -1 };
}

interface ParsedPngChunk {
  type: string;
  payload: Uint8Array;
  storedCrc: number;
  computedCrc: number;
}

function parseAllPngChunks(png: Uint8Array): ParsedPngChunk[] {
  expect(isPng(png)).toBe(true);
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const chunks: ParsedPngChunk[] = [];
  let offset = 8;

  while (offset + 12 <= png.byteLength) {
    const length = view.getUint32(offset, false);
    const type = String.fromCharCode(
      png[offset + 4],
      png[offset + 5],
      png[offset + 6],
      png[offset + 7],
    );
    const payload = png.subarray(offset + 8, offset + 8 + length);
    const storedCrc = view.getUint32(offset + 8 + length, false);
    const computedCrc = crc32(png.subarray(offset + 4, offset + 8 + length));
    chunks.push({ type, payload, storedCrc, computedCrc });
    offset += 12 + length;
    if (type === 'IEND') break;
  }

  return chunks;
}

function findEntry(entries: MetadataEntry[], group: MetadataEntry['group'], tag: string): MetadataEntry | undefined {
  return entries.find((e) => e.group === group && e.tag === tag);
}

// ---------------------------------------------------------------------------
// Tests: CRC32 & Helper Primitives
// ---------------------------------------------------------------------------

describe('crc32 & helper primitives', () => {
  it('matches the IEEE 802.3 standard check value for "123456789"', () => {
    expect(crc32(encoder.encode('123456789'))).toBe(0xcbf43926);
    expect(crc32(new Uint8Array(0))).toBe(0x00000000);
  });

  it('converts decimal degrees to EXIF DMS rationals with carry-over safety', () => {
    // 40.7128° -> 40° 42' 46.08"
    expect(degToDmsRational(40.7128)).toEqual([
      [40, 1],
      [42, 1],
      [4608, 100],
    ]);
    // Negative degrees use absolute magnitude (hemisphere is stored in Ref tag)
    expect(degToDmsRational(-74.006)).toEqual([
      [74, 1],
      [0, 1],
      [2160, 100],
    ]);
    // Boundary rounding near 60 seconds carries cleanly into minutes/degrees
    expect(degToDmsRational(35.9999999)).toEqual([
      [36, 1],
      [0, 1],
      [0, 100],
    ]);
  });

  it('builds valid CRC32-signed PNG tEXt chunks and rejects invalid keyword lengths', () => {
    const chunk = buildPngTextChunk('Software', 'Midjourney v7');
    const view = new DataView(chunk.buffer);
    const length = view.getUint32(0, false);
    expect(length).toBe('Software'.length + 1 + 'Midjourney v7'.length);
    expect(decoder.decode(chunk.subarray(4, 8))).toBe('tEXt');
    const storedCrc = view.getUint32(8 + length, false);
    expect(storedCrc).toBe(crc32(chunk.subarray(4, 8 + length)));

    expect(() => buildPngTextChunk('', 'value')).toThrow();
    expect(() => buildPngTextChunk('a'.repeat(80), 'value')).toThrow();
  });
});

// ---------------------------------------------------------------------------
// Tests: JPEG Camera Profiles Round-Trip (iPhone 15 Pro & Sony A7III)
// ---------------------------------------------------------------------------

describe('injectJpegMetadata — Camera EXIF Profiles (round-trip)', () => {
  const fixedDate = new Date(2025, 5, 15, 14, 30, 45); // 2025-06-15 14:30:45 local

  it('round-trips full iPhone 15 Pro EXIF + GPS metadata through extractMetadata', async () => {
    const src = makeMinimalJpeg(true);
    const srcCopy = new Uint8Array(src);

    const out = injectJpegMetadata(src, 'iPhone 15 Pro', {
      injectGps: true,
      latitude: 40.7128,
      longitude: -74.006,
      date: fixedDate,
    });

    // Source buffer must never be mutated
    expect(src).toEqual(srcCopy);
    // Valid JPEG SOI / EOI framing
    expect(out[0]).toBe(0xff);
    expect(out[1]).toBe(0xd8);
    expect(out[out.byteLength - 2]).toBe(0xff);
    expect(out[out.byteLength - 1]).toBe(0xd9);

    const entries = await extractMetadata(out);

    expect(findEntry(entries, 'EXIF', 'Make')?.value).toBe('Apple');
    expect(findEntry(entries, 'EXIF', 'Model')?.value).toBe('iPhone 15 Pro');
    expect(findEntry(entries, 'EXIF', 'Software')?.value).toBe('17.5.1');
    expect(findEntry(entries, 'EXIF', 'LensModel')?.value).toBe(
      'iPhone 15 Pro back triple camera 6.765mm f/1.78',
    );
    expect(findEntry(entries, 'EXIF', 'FocalLength')?.value).toBe('6.765 mm');
    expect(findEntry(entries, 'EXIF', 'FNumber')?.value).toBe('f/1.78');
    expect(findEntry(entries, 'EXIF', 'ExposureTime')?.value).toBe('1/120 s');
    expect(findEntry(entries, 'EXIF', 'ISO')?.value).toBe('64');
    expect(findEntry(entries, 'EXIF', 'WhiteBalance')?.value).toBe('Auto');
    expect(findEntry(entries, 'EXIF', 'ColorSpace')?.value).toBe('1');
    expect(findEntry(entries, 'EXIF', 'MeteringMode')?.value).toBe('Pattern');
    expect(findEntry(entries, 'EXIF', 'Flash')?.value).toBe('Flash did not fire, compulsory flash mode');
    expect(findEntry(entries, 'EXIF', 'DateTimeOriginal')?.value).toBe('2025-06-15 14:30:45');
    // exifr translates EXIF tag 0x9004 (DateTimeDigitized) to 'CreateDate'
    expect(findEntry(entries, 'EXIF', 'CreateDate')?.value).toBe('2025-06-15 14:30:45');
    expect(findEntry(entries, 'EXIF', 'ExifVersion')?.value).toBe('2.3.2');

    // Also verify raw EXIF tag 0x9004 (DateTimeDigitized) is written
    const loaded = piexif.load(Array.from(out, (b) => String.fromCharCode(b)).join(''));
    expect(loaded.Exif?.[piexif.ExifIFD.DateTimeDigitized]).toBe('2025:06:15 14:30:45');

    // GPS IFD verification
    expect(findEntry(entries, 'GPS', 'GPSLatitudeRef')?.value).toBe('N');
    expect(findEntry(entries, 'GPS', 'GPSLatitude')?.value).toBe(`40° 42' 46.08"`);
    expect(findEntry(entries, 'GPS', 'GPSLongitudeRef')?.value).toBe('W');
    expect(findEntry(entries, 'GPS', 'GPSLongitude')?.value).toBe(`74° 0' 21.6"`);
    expect(findEntry(entries, 'GPS', 'latitude')?.value).toMatch(/^40\.7128\d*°$/);
    expect(findEntry(entries, 'GPS', 'longitude')?.value).toMatch(/^-74\.0060\d*°$/);
  });

  it('omits GPS IFD when injectGps is false or omitted', async () => {
    const out = injectJpegMetadata(makeMinimalJpeg(), 'iPhone 15 Pro', {
      injectGps: false,
      date: fixedDate,
    });
    const entries = await extractMetadata(out);

    expect(findEntry(entries, 'EXIF', 'Model')?.value).toBe('iPhone 15 Pro');
    expect(entries.filter((e) => e.group === 'GPS')).toHaveLength(0);
  });

  it('round-trips full Sony A7III EXIF + Southern/Eastern GPS through extractMetadata', async () => {
    const out = injectJpegMetadata(makeMinimalJpeg(), 'Sony A7III', {
      injectGps: true,
      latitude: -33.8688,
      longitude: 151.2093,
      date: fixedDate,
    });

    const entries = await extractMetadata(out);

    expect(findEntry(entries, 'EXIF', 'Make')?.value).toBe('SONY');
    expect(findEntry(entries, 'EXIF', 'Model')?.value).toBe('ILCE-7M3');
    expect(findEntry(entries, 'EXIF', 'Software')?.value).toBe('ILCE-7M3 v4.01');
    expect(findEntry(entries, 'EXIF', 'LensModel')?.value).toBe('FE 35mm F1.4 GM');
    expect(findEntry(entries, 'EXIF', 'FocalLength')?.value).toBe('35 mm');
    expect(findEntry(entries, 'EXIF', 'FNumber')?.value).toBe('f/2.8');
    expect(findEntry(entries, 'EXIF', 'ExposureTime')?.value).toBe('1/250 s');
    expect(findEntry(entries, 'EXIF', 'ISO')?.value).toBe('100');
    expect(findEntry(entries, 'EXIF', 'WhiteBalance')?.value).toBe('Auto');
    expect(findEntry(entries, 'EXIF', 'ColorSpace')?.value).toBe('1');
    expect(findEntry(entries, 'EXIF', 'MeteringMode')?.value).toBe('Pattern');
    expect(findEntry(entries, 'EXIF', 'Flash')?.value).toBe('Flash did not fire, compulsory flash mode');
    expect(findEntry(entries, 'EXIF', 'DateTimeOriginal')?.value).toBe('2025-06-15 14:30:45');
    expect(findEntry(entries, 'EXIF', 'CreateDate')?.value).toBe('2025-06-15 14:30:45');

    const loaded = piexif.load(Array.from(out, (b) => String.fromCharCode(b)).join(''));
    expect(loaded.Exif?.[piexif.ExifIFD.DateTimeDigitized]).toBe('2025:06:15 14:30:45');

    expect(findEntry(entries, 'GPS', 'GPSLatitudeRef')?.value).toBe('S');
    expect(findEntry(entries, 'GPS', 'GPSLongitudeRef')?.value).toBe('E');
    expect(findEntry(entries, 'GPS', 'latitude')?.value).toMatch(/^-33\.8688\d*°$/);
    expect(findEntry(entries, 'GPS', 'longitude')?.value).toMatch(/^151\.2093\d*°$/);
  });
});

// ---------------------------------------------------------------------------
// Tests: JPEG AI Signature Profiles (Google Tag + APP1 XMP, ChatGPT Tag)
// ---------------------------------------------------------------------------

describe('injectJpegMetadata — AI Signature Profiles & APP1 XMP Placement', () => {
  it('round-trips Google Tag EXIF, TIFF tag 700 XMP, and standard JPEG APP1 XMP', async () => {
    const src = makeMinimalJpeg(true);
    const out = injectJpegMetadata(src, 'Google Tag');

    // 1. Verify raw JPEG segment structure and APP1 XMP placement
    const { segments, sosOffset } = parseJpegSegmentsBeforeSos(out);
    expect(sosOffset).toBeGreaterThan(0);

    const app0Idx = segments.findIndex((s) => s.marker === 0xe0);
    const exifIdx = segments.findIndex(
      (s) => s.marker === 0xe1 && decoder.decode(s.payload.subarray(0, 6)) === 'Exif\0\0',
    );
    const xmpIdx = segments.findIndex(
      (s) =>
        s.marker === 0xe1 &&
        decoder.decode(s.payload.subarray(0, 29)) === 'http://ns.adobe.com/xap/1.0/\0',
    );
    const dqtIdx = segments.findIndex((s) => s.marker === 0xdb);

    expect(exifIdx).toBeGreaterThanOrEqual(0);
    expect(xmpIdx).toBeGreaterThanOrEqual(0);
    expect(dqtIdx).toBeGreaterThan(xmpIdx);
    // APP1 XMP must be placed after APP0 and APP1 EXIF, and before DQT/SOS
    expect(xmpIdx).toBeGreaterThan(app0Idx);
    expect(xmpIdx).toBeGreaterThan(exifIdx);

    // Verify entropy-coded scan data + EOI preserved verbatim
    const srcSosIdx = parseJpegSegmentsBeforeSos(src).sosOffset;
    expect(out.subarray(sosOffset)).toEqual(src.subarray(srcSosIdx));

    // 2. Verify TIFF tag 700 (XMLPacket) is present inside IFD0
    const binaryStr = Array.from(out, (b) => String.fromCharCode(b)).join('');
    const loaded = piexif.load(binaryStr);
    const tag700 = loaded['0th']?.[piexif.ImageIFD.XMLPacket];
    expect(Array.isArray(tag700)).toBe(true);
    const tag700Xml = decoder.decode(Uint8Array.from(tag700 as number[]));
    expect(tag700Xml).toContain('<photoshop:Credit>Made with Google AI</photoshop:Credit>');
    expect(tag700Xml).toContain(
      '<Iptc4xmpExt:DigitalSourceType>http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia</Iptc4xmpExt:DigitalSourceType>',
    );

    // 3. Verify round-trip via extractMetadata
    const entries = await extractMetadata(out);

    expect(findEntry(entries, 'EXIF', 'Make')?.value).toBe('Google');
    expect(findEntry(entries, 'EXIF', 'Model')?.value).toBe('Google Generative AI');
    expect(findEntry(entries, 'EXIF', 'Software')?.value).toBe('Picasa');
    expect(findEntry(entries, 'EXIF', 'ImageDescription')?.value).toBe(
      'Digital Source Type: http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
    );

    const creditEntry = entries.find(
      (e) => e.group === 'XMP' && e.tag.endsWith('Credit') && e.value === 'Made with Google AI',
    );
    expect(creditEntry).toBeDefined();

    const dstEntry = entries.find(
      (e) =>
        e.group === 'XMP' &&
        e.tag.endsWith('DigitalSourceType') &&
        e.value === 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia',
    );
    expect(dstEntry).toBeDefined();
  });

  it('replaces pre-existing APP1 XMP segments rather than duplicating them', () => {
    const src = makeMinimalJpeg(true);
    const first = injectJpegApp1Xmp(src, buildGoogleXmpPacket());
    const second = injectJpegApp1Xmp(first, buildGoogleXmpPacket());

    const { segments } = parseJpegSegmentsBeforeSos(second);
    const xmpSegments = segments.filter(
      (s) =>
        s.marker === 0xe1 &&
        decoder.decode(s.payload.subarray(0, 29)) === 'http://ns.adobe.com/xap/1.0/\0',
    );
    expect(xmpSegments).toHaveLength(1);
  });

  it('round-trips ChatGPT Tag EXIF with corrected "Digital Source Type" spelling (typo fix)', async () => {
    const out = injectJpegMetadata(makeMinimalJpeg(), 'ChatGPT Tag');
    const entries = await extractMetadata(out);

    expect(findEntry(entries, 'EXIF', 'Make')?.value).toBe('OpenAI');
    expect(findEntry(entries, 'EXIF', 'Model')?.value).toBe('DALL-E 3');
    expect(findEntry(entries, 'EXIF', 'Software')?.value).toBe('GPT-4o, OpenAI API');
    expect(findEntry(entries, 'EXIF', 'ImageDescription')?.value).toBe('AI Generated Image');

    const userComment = findEntry(entries, 'EXIF', 'UserComment')?.value;
    expect(userComment).toBe(
      'JUMD Label: c2pa | Actions: c2pa.created | Digital Source Type: trainedAlgorithmicMedia',
    );
    // Explicitly guard against the legacy v1 typo ("Digtial")
    expect(userComment).not.toContain('Digtial');
  });

  it('round-trips cleanly on a real bundled JPEG sample asset (bird.jpg)', async () => {
    const birdBytes = readFileSync(resolve(process.cwd(), 'public/assets/real/bird.jpg'));
    const injected = injectJpegMetadata(birdBytes, 'Google Tag');

    const entries = await extractMetadata(injected);
    expect(findEntry(entries, 'EXIF', 'Make')?.value).toBe('Google');
    expect(findEntry(entries, 'EXIF', 'Model')?.value).toBe('Google Generative AI');
    expect(
      entries.some(
        (e) => e.group === 'XMP' && e.tag.endsWith('Credit') && e.value === 'Made with Google AI',
      ),
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Tests: PNG AI Signature Profiles (Midjourney Tag & Stable Diffusion)
// ---------------------------------------------------------------------------

describe('injectPngMetadata — PNG tEXt Chunks & CRC32 Integrity (round-trip)', () => {
  it('round-trips Midjourney Tag PNG tEXt chunks with valid CRC32 placed before IDAT', async () => {
    const src = makeMinimalValidPng(1024, 1024);
    const srcCopy = new Uint8Array(src);

    const out = injectPngMetadata(src, 'Midjourney Tag', {
      prompt: 'neon samurai in Kyoto rain',
      jobId: 87654321,
    });

    expect(src).toEqual(srcCopy);

    // Verify chunk ordering & IEEE CRC32 for EVERY chunk in the output PNG
    const chunks = parseAllPngChunks(out);
    const types = chunks.map((c) => c.type);
    const ihdrIdx = types.indexOf('IHDR');
    const idatIdx = types.indexOf('IDAT');
    const textIndices = types
      .map((t, idx) => (t === 'tEXt' ? idx : -1))
      .filter((idx) => idx >= 0);

    expect(ihdrIdx).toBe(0);
    expect(textIndices).toHaveLength(3);
    for (const idx of textIndices) {
      expect(idx).toBeGreaterThan(ihdrIdx);
      expect(idx).toBeLessThan(idatIdx);
    }
    for (const chunk of chunks) {
      expect(chunk.storedCrc).toBe(chunk.computedCrc);
    }

    // Verify round-trip via parsePngTextChunks and extractMetadata
    const parsedChunks = await parsePngTextChunks(out);
    expect(parsedChunks).toEqual([
      { type: 'tEXt', keyword: 'Description', text: 'neon samurai in Kyoto rain --v 7 Job ID: 87654321' },
      { type: 'tEXt', keyword: 'Author', text: 'Midjourney' },
      { type: 'tEXt', keyword: 'Software', text: 'Midjourney v7' },
    ]);

    const entries = await extractMetadata(out.buffer as ArrayBuffer);
    expect(findEntry(entries, 'PNG', 'Description')?.value).toBe(
      'neon samurai in Kyoto rain --v 7 Job ID: 87654321',
    );
    expect(findEntry(entries, 'PNG', 'Author')?.value).toBe('Midjourney');
    expect(findEntry(entries, 'PNG', 'Software')?.value).toBe('Midjourney v7');
  });

  it('generates a valid 8-digit Job ID and default prompt when Midjourney params are omitted', async () => {
    const out = injectPngMetadata(makeMinimalValidPng(), 'Midjourney Tag');
    const entries = await extractMetadata(out);
    const desc = findEntry(entries, 'PNG', 'Description')?.value;
    expect(desc).toMatch(/^A futuristic cyberpunk city\.\.\. --v 7 Job ID: \d{8}$/);
  });

  it('round-trips Stable Diffusion PNG parameters chunk using IHDR dimensions & explicit seed', async () => {
    const src = makeMinimalValidPng(768, 512);
    const out = injectPngMetadata(src, 'Stable Diffusion', {
      prompt: 'cinematic alpine lake at golden hour',
      seed: 123456789,
    });

    // Verify chunk placement & CRC32 integrity
    const chunks = parseAllPngChunks(out);
    const textIdx = chunks.findIndex((c) => c.type === 'tEXt');
    const idatIdx = chunks.findIndex((c) => c.type === 'IDAT');
    expect(textIdx).toBeGreaterThan(0);
    expect(textIdx).toBeLessThan(idatIdx);
    for (const chunk of chunks) {
      expect(chunk.storedCrc).toBe(chunk.computedCrc);
    }

    const entries = await extractMetadata(out);
    const expected =
      'cinematic alpine lake at golden hour\n' +
      'Negative prompt: blurry, lowres, watermark\n' +
      'Steps: 30, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: 123456789, Size: 768x512, Model: sd_xl_base_1.0';
    expect(findEntry(entries, 'PNG', 'parameters')?.value).toBe(expected);
  });

  it('supports explicit width/height overrides and random 9-digit seed for Stable Diffusion', async () => {
    const out = injectPngMetadata(makeMinimalValidPng(100, 100), 'Stable Diffusion', {
      prompt: 'studio portrait',
      width: 1024,
      height: 1536,
    });
    const entries = await extractMetadata(out);
    const params = findEntry(entries, 'PNG', 'parameters')?.value ?? '';
    expect(params).toContain('studio portrait\nNegative prompt: blurry, lowres, watermark\n');
    expect(params).toMatch(/Seed: \d{9}, Size: 1024x1536, Model: sd_xl_base_1\.0$/);
  });

  it('replaces duplicate tEXt keywords on re-injection without duplicating chunks', async () => {
    const src = makeMinimalValidPng(512, 512);
    const first = injectPngTextChunks(src, [{ keyword: 'Software', text: 'OldTool' }]);
    const second = injectPngMetadata(first, 'Midjourney Tag', {
      prompt: 'fresh prompt',
      jobId: 11223344,
    });

    const parsed = await parsePngTextChunks(second);
    const softwareChunks = parsed.filter((c) => c.keyword === 'Software');
    expect(softwareChunks).toHaveLength(1);
    expect(softwareChunks[0].text).toBe('Midjourney v7');
  });
});

// ---------------------------------------------------------------------------
// Tests: None Profile & Invalid Container Guards
// ---------------------------------------------------------------------------

describe('None profile & invalid container handling', () => {
  it('returns an immutable copy when profile is None', () => {
    const jpeg = makeMinimalJpeg();
    const jpegOut = injectJpegMetadata(jpeg, 'None');
    expect(jpegOut).toEqual(jpeg);
    expect(jpegOut).not.toBe(jpeg);

    const png = makeMinimalValidPng();
    const pngOut = injectPngMetadata(png, 'None');
    expect(pngOut).toEqual(png);
    expect(pngOut).not.toBe(png);
  });

  it('throws clear errors when injecting into mismatched or invalid containers', () => {
    const png = makeMinimalValidPng();
    const jpeg = makeMinimalJpeg();

    expect(() => injectJpegMetadata(png, 'iPhone 15 Pro')).toThrow(/Invalid JPEG/);
    expect(() => injectJpegApp1Xmp(png, buildGoogleXmpPacket())).toThrow(/Invalid JPEG/);
    expect(() => injectPngMetadata(jpeg, 'Midjourney Tag')).toThrow(/Invalid PNG/);
    expect(() => injectPngTextChunks(jpeg, [{ keyword: 'k', text: 'v' }])).toThrow(/Invalid PNG/);
  });
});
