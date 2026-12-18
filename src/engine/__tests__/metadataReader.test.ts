import { describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isPng, parsePngTextChunks } from '../pngChunks';
import { detectC2pa } from '../c2paDetector';
import { extractMetadata } from '../metadataReader';

const encoder = new TextEncoder();

// ---------------------------------------------------------------------------
// Synthetic Binary Fixture Builders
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

function makePngChunk(type: string, payload: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + payload.byteLength);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, payload.byteLength, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(payload, 8);
  // Dummy 4-byte CRC (sufficient for parser tests; CRC verification is not enforced on read)
  view.setUint32(8 + payload.byteLength, 0xdeadbeef, false);
  return chunk;
}

function makeMinimalIhdr(): Uint8Array {
  // 1x1 8-bit RGB PNG IHDR (13 bytes)
  const payload = new Uint8Array([
    0, 0, 0, 1, // width = 1
    0, 0, 0, 1, // height = 1
    8, // bit depth
    2, // color type = RGB
    0, 0, 0, // compression, filter, interlace
  ]);
  return makePngChunk('IHDR', payload);
}

function makePng(extraChunks: Uint8Array[]): Uint8Array {
  return concatBytes(PNG_SIG, makeMinimalIhdr(), ...extraChunks, makePngChunk('IEND', new Uint8Array(0)));
}

function makeTextPayload(keyword: string, text: string): Uint8Array {
  const kwBytes = Uint8Array.from(keyword, (c) => c.charCodeAt(0) & 0xff);
  const txtBytes = Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);
  return concatBytes(kwBytes, new Uint8Array([0]), txtBytes);
}

function makeZtxtPayload(keyword: string, text: string, compressionMethod = 0): Uint8Array {
  const kwBytes = Uint8Array.from(keyword, (c) => c.charCodeAt(0) & 0xff);
  const txtBytes = Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);
  const compressed = new Uint8Array(deflateSync(txtBytes));
  return concatBytes(kwBytes, new Uint8Array([0, compressionMethod]), compressed);
}

function makeItxtPayload(
  keyword: string,
  text: string,
  opts: { compressed?: boolean; lang?: string; translatedKeyword?: string } = {},
): Uint8Array {
  const kwBytes = Uint8Array.from(keyword, (c) => c.charCodeAt(0) & 0xff);
  const langBytes = encoder.encode(opts.lang ?? '');
  const transBytes = encoder.encode(opts.translatedKeyword ?? '');
  const rawText = encoder.encode(text);
  const textBytes = opts.compressed ? new Uint8Array(deflateSync(rawText)) : rawText;
  return concatBytes(
    kwBytes,
    new Uint8Array([0, opts.compressed ? 1 : 0, 0]),
    langBytes,
    new Uint8Array([0]),
    transBytes,
    new Uint8Array([0]),
    textBytes,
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

function makeMinimalJpeg(segments: Uint8Array[]): Uint8Array {
  const soi = new Uint8Array([0xff, 0xd8]);
  // Minimal SOS + dummy entropy byte + EOI
  const sos = new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00]);
  const eoi = new Uint8Array([0xff, 0xd9]);
  return concatBytes(soi, ...segments, sos, eoi);
}

/**
 * Builds a valid Big-Endian TIFF/EXIF APP1 payload with IFD0, Exif SubIFD, and GPS IFD.
 */
function buildSyntheticExifApp1(): Uint8Array {
  // Layout (offsets relative to TIFF header start):
  //   0..7:   TIFF header ('MM', 0x002A, offset to IFD0 = 8)
  //   8..:    IFD0 entries
  // We'll build dynamically using a two-pass writer for clarity and exact offsets.
  interface TiffEntry {
    tag: number;
    type: number; // 2=ASCII, 3=SHORT, 4=LONG, 5=RATIONAL, 7=UNDEFINED
    count: number;
    data: Uint8Array;
  }

  function asciiEntry(tag: number, str: string): TiffEntry {
    const bytes = concatBytes(encoder.encode(str), new Uint8Array([0]));
    return { tag, type: 2, count: bytes.byteLength, data: bytes };
  }

  function shortEntry(tag: number, val: number): TiffEntry {
    const buf = new Uint8Array(2);
    new DataView(buf.buffer).setUint16(0, val, false);
    return { tag, type: 3, count: 1, data: buf };
  }

  function longEntry(tag: number, val: number): TiffEntry {
    const buf = new Uint8Array(4);
    new DataView(buf.buffer).setUint32(0, val, false);
    return { tag, type: 4, count: 1, data: buf };
  }

  function rationalEntry(tag: number, pairs: Array<[number, number]>): TiffEntry {
    const buf = new Uint8Array(pairs.length * 8);
    const dv = new DataView(buf.buffer);
    pairs.forEach(([num, den], idx) => {
      dv.setUint32(idx * 8, num, false);
      dv.setUint32(idx * 8 + 4, den, false);
    });
    return { tag, type: 5, count: pairs.length, data: buf };
  }

  function undefinedEntry(tag: number, bytes: Uint8Array): TiffEntry {
    return { tag, type: 7, count: bytes.byteLength, data: bytes };
  }

  function writeIfd(entries: TiffEntry[], startOffset: number): { bytes: Uint8Array; endOffset: number } {
    const sorted = [...entries].sort((a, b) => a.tag - b.tag);
    const dirSize = 2 + sorted.length * 12 + 4;
    let valueOffset = startOffset + dirSize;

    const dir = new Uint8Array(dirSize);
    const dv = new DataView(dir.buffer);
    dv.setUint16(0, sorted.length, false);

    const extraChunks: Uint8Array[] = [];

    sorted.forEach((entry, idx) => {
      const pos = 2 + idx * 12;
      dv.setUint16(pos, entry.tag, false);
      dv.setUint16(pos + 2, entry.type, false);
      dv.setUint32(pos + 4, entry.count, false);

      if (entry.data.byteLength <= 4) {
        dir.set(entry.data, pos + 8);
      } else {
        dv.setUint32(pos + 8, valueOffset, false);
        extraChunks.push(entry.data);
        valueOffset += entry.data.byteLength;
        if (entry.data.byteLength % 2 === 1) {
          extraChunks.push(new Uint8Array([0]));
          valueOffset += 1;
        }
      }
    });

    // Next IFD offset = 0
    dv.setUint32(2 + sorted.length * 12, 0, false);

    return {
      bytes: concatBytes(dir, ...extraChunks),
      endOffset: valueOffset,
    };
  }

  const userCommentBytes = concatBytes(
    encoder.encode('ASCII\0\0\0'),
    encoder.encode('Digital Source Type: trainedAlgorithmicMedia'),
  );

  // Reserve placeholder offsets for ExifIFD and GPSIFD inside IFD0
  const baseIfd0: TiffEntry[] = [
    asciiEntry(0x010f, 'Apple'), // Make
    asciiEntry(0x0110, 'iPhone 15 Pro'), // Model
    asciiEntry(0x0131, '17.5.1'), // Software
    longEntry(0x8769, 0), // ExifIFDPointer (patched below)
    longEntry(0x8825, 0), // GPSInfoIFDPointer (patched below)
  ];

  // Pass 1: measure IFD0 size
  const ifd0Measure = writeIfd(baseIfd0, 8);
  const exifOffset = ifd0Measure.endOffset;

  const exifEntries: TiffEntry[] = [
    rationalEntry(0x829a, [[1, 120]]), // ExposureTime = 1/120 s
    rationalEntry(0x829d, [[178, 100]]), // FNumber = f/1.78
    shortEntry(0x8827, 64), // ISO = 64
    undefinedEntry(0x9000, encoder.encode('0232')), // ExifVersion
    asciiEntry(0x9003, '2025:06:15 14:30:45'), // DateTimeOriginal
    rationalEntry(0x920a, [[6765, 1000]]), // FocalLength = 6.765 mm
    undefinedEntry(0x9286, userCommentBytes), // UserComment
    asciiEntry(0xa434, 'iPhone 15 Pro back triple camera 6.765mm f/1.78'), // LensModel
  ];
  const exifWritten = writeIfd(exifEntries, exifOffset);
  const gpsOffset = exifWritten.endOffset;

  const gpsEntries: TiffEntry[] = [
    asciiEntry(0x0001, 'N'), // GPSLatitudeRef
    rationalEntry(0x0002, [
      [40, 1],
      [42, 1],
      [4608, 100],
    ]), // GPSLatitude = 40° 42' 46.08"
    asciiEntry(0x0003, 'W'), // GPSLongitudeRef
    rationalEntry(0x0004, [
      [74, 1],
      [0, 1],
      [2160, 100],
    ]), // GPSLongitude = 74° 0' 21.6"
  ];
  const gpsWritten = writeIfd(gpsEntries, gpsOffset);

  // Patch pointers in IFD0
  const finalIfd0Entries: TiffEntry[] = [
    asciiEntry(0x010f, 'Apple'),
    asciiEntry(0x0110, 'iPhone 15 Pro'),
    asciiEntry(0x0131, '17.5.1'),
    longEntry(0x8769, exifOffset),
    longEntry(0x8825, gpsOffset),
  ];
  const ifd0Written = writeIfd(finalIfd0Entries, 8);

  const tiffHeader = new Uint8Array([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]);
  const exifPrefix = encoder.encode('Exif\0\0');

  return makeJpegSegment(
    0xe1,
    concatBytes(exifPrefix, tiffHeader, ifd0Written.bytes, exifWritten.bytes, gpsWritten.bytes),
  );
}

function buildSyntheticXmpApp1(): Uint8Array {
  const xmpXml = `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
    <rdf:Description rdf:about=""
      xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/"
      xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/">
      <photoshop:Credit>Made with Google AI</photoshop:Credit>
      <Iptc4xmpExt:DigitalSourceType>http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia</Iptc4xmpExt:DigitalSourceType>
    </rdf:Description>
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

  const xmpHeader = encoder.encode('http://ns.adobe.com/xap/1.0/\0');
  return makeJpegSegment(0xe1, concatBytes(xmpHeader, encoder.encode(xmpXml)));
}

// ---------------------------------------------------------------------------
// Tests: PNG Text Chunk Parser
// ---------------------------------------------------------------------------

describe('parsePngTextChunks & isPng', () => {
  it('identifies PNG vs non-PNG buffers accurately', () => {
    const png = makePng([]);
    const jpeg = makeMinimalJpeg([]);
    expect(isPng(png)).toBe(true);
    expect(isPng(png.buffer as ArrayBuffer)).toBe(true);
    expect(isPng(jpeg)).toBe(false);
    expect(isPng(new Uint8Array(0))).toBe(false);
    expect(isPng(new Uint8Array([0x89, 0x50, 0x4e]))).toBe(false);
  });

  it('extracts Stable Diffusion `parameters` and Midjourney `Description` tEXt chunks', async () => {
    const sdParams =
      'A futuristic cyberpunk city\nNegative prompt: blurry, lowres\nSteps: 30, Sampler: DPM++ 2M Karras, CFG scale: 7, Seed: 123456789, Size: 512x512, Model: sd_xl_base_1.0';
    const mjDesc = 'neon rain alley --v 7 Job ID: 87654321';

    const png = makePng([
      makePngChunk('tEXt', makeTextPayload('parameters', sdParams)),
      makePngChunk('tEXt', makeTextPayload('Description', mjDesc)),
      makePngChunk('tEXt', makeTextPayload('Author', 'Midjourney')),
    ]);

    const chunks = await parsePngTextChunks(png.buffer as ArrayBuffer);
    expect(chunks).toEqual([
      { type: 'tEXt', keyword: 'parameters', text: sdParams },
      { type: 'tEXt', keyword: 'Description', text: mjDesc },
      { type: 'tEXt', keyword: 'Author', text: 'Midjourney' },
    ]);
  });

  it('extracts uncompressed and zlib-compressed iTXt chunks with UTF-8, language, and translated keyword', async () => {
    const png = makePng([
      makePngChunk(
        'iTXt',
        makeItxtPayload('Comment', 'Café — 日本語テスト', {
          compressed: false,
          lang: 'fr-FR',
          translatedKeyword: 'Commentaire',
        }),
      ),
      makePngChunk(
        'iTXt',
        makeItxtPayload('Prompt', 'Compressed UTF-8 prompt ✨', {
          compressed: true,
          lang: 'en',
        }),
      ),
    ]);

    const chunks = await parsePngTextChunks(png);
    expect(chunks).toEqual([
      {
        type: 'iTXt',
        keyword: 'Comment',
        text: 'Café — 日本語テスト',
        languageTag: 'fr-FR',
        translatedKeyword: 'Commentaire',
      },
      {
        type: 'iTXt',
        keyword: 'Prompt',
        text: 'Compressed UTF-8 prompt ✨',
        languageTag: 'en',
      },
    ]);
  });

  it('extracts zlib-compressed zTXt chunks accurately', async () => {
    const payload = makeZtxtPayload('Software', 'ComfyUI Pipeline v1.2');
    const png = makePng([makePngChunk('zTXt', payload)]);

    const chunks = await parsePngTextChunks(png);
    expect(chunks).toEqual([
      { type: 'zTXt', keyword: 'Software', text: 'ComfyUI Pipeline v1.2' },
    ]);
  });

  it('handles non-zero Uint8Array byteOffset views properly', async () => {
    const png = makePng([makePngChunk('tEXt', makeTextPayload('Software', 'CounterForensics'))]);
    const padded = concatBytes(new Uint8Array([0x00, 0x01, 0x02, 0x03]), png, new Uint8Array([0xff]));
    const view = padded.subarray(4, 4 + png.byteLength);

    const chunks = await parsePngTextChunks(view);
    expect(chunks).toEqual([
      { type: 'tEXt', keyword: 'Software', text: 'CounterForensics' },
    ]);
  });

  it('handles malformed, corrupt, and truncated PNG chunks gracefully without throwing', async () => {
    // 1. tEXt missing NUL separator
    const badText = makePngChunk('tEXt', encoder.encode('NoNullSeparatorHere'));
    // 2. zTXt with invalid compression method (1 instead of 0)
    const badZtxtMethod = makePngChunk('zTXt', makeZtxtPayload('BadMethod', 'hello', 1));
    // 3. zTXt with corrupt zlib payload
    const badZtxtData = makePngChunk(
      'zTXt',
      concatBytes(encoder.encode('CorruptZ'), new Uint8Array([0, 0, 0xde, 0xad, 0xbe, 0xef])),
    );
    // 4. Valid chunk after malformed ones should still be parsed
    const goodText = makePngChunk('tEXt', makeTextPayload('ValidKey', 'StillParsed'));

    const png = makePng([badText, badZtxtMethod, badZtxtData, goodText]);
    const chunks = await parsePngTextChunks(png);
    expect(chunks).toEqual([{ type: 'tEXt', keyword: 'ValidKey', text: 'StillParsed' }]);

    // Truncated PNG (cut in the middle of a chunk)
    const truncated = png.subarray(0, png.byteLength - 15);
    const partial = await parsePngTextChunks(truncated);
    expect(Array.isArray(partial)).toBe(true);

    // Non-PNG returns empty array
    expect(await parsePngTextChunks(makeMinimalJpeg([]))).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Tests: C2PA / JUMBF Detector
// ---------------------------------------------------------------------------

describe('detectC2pa', () => {
  it('detects C2PA/JUMBF inside synthetic JPEG APP11 (0xFF 0xEB) segments', () => {
    const app11Payload = concatBytes(
      encoder.encode('JP'),
      new Uint8Array([0x00, 0x01, 0x00, 0x00, 0x00, 0x40]),
      encoder.encode('jumb'),
      encoder.encode('jumd'),
      encoder.encode('c2pa'),
      encoder.encode('c2pa.assertions'),
    );
    const jpeg = makeMinimalJpeg([makeJpegSegment(0xeb, app11Payload)]);

    const result = detectC2pa(jpeg.buffer as ArrayBuffer);
    expect(result.detected).toBe(true);
    expect(result.container).toBe('jpeg-app11');
    expect(result.markers).toContain('jumb');
    expect(result.markers).toContain('c2pa');
    expect(result.markers).toContain('jumd');
    expect(result.markers).toContain('c2pa.assertions');
  });

  it('aggregates unique markers across multiple JPEG APP11 segments', () => {
    const seg1 = makeJpegSegment(0xeb, encoder.encode('JP..jumb..c2ma'));
    const seg2 = makeJpegSegment(0xeb, encoder.encode('JP..jumb..c2as..c2pa.claim'));
    const jpeg = makeMinimalJpeg([seg1, seg2]);

    const result = detectC2pa(jpeg);
    expect(result.detected).toBe(true);
    expect(result.container).toBe('jpeg-app11');
    expect(result.markers).toEqual(expect.arrayContaining(['jumb', 'c2ma', 'c2as', 'c2pa.claim']));
    // Ensure deduplication of 'jumb'
    expect(result.markers.filter((m) => m === 'jumb')).toHaveLength(1);
  });

  it('returns detected: false for plain JPEGs and non-C2PA APP11 segments', () => {
    const plainJpeg = makeMinimalJpeg([makeJpegSegment(0xe0, encoder.encode('JFIF\0\x01\x01'))]);
    expect(detectC2pa(plainJpeg)).toEqual({
      detected: false,
      container: null,
      markers: [],
    });

    // APP11 containing non-JUMBF/non-C2PA payload should not false-positive
    const nonC2paApp11 = makeMinimalJpeg([makeJpegSegment(0xeb, encoder.encode('HDR_GAINMAP_DATA'))]);
    expect(detectC2pa(nonC2paApp11)).toEqual({
      detected: false,
      container: null,
      markers: [],
    });
  });

  it('ignores C2PA byte sequences appearing after SOS (entropy-coded scan data)', () => {
    const soi = new Uint8Array([0xff, 0xd8]);
    const sos = new Uint8Array([0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00]);
    const fakeAfterSos = makeJpegSegment(0xeb, encoder.encode('jumbc2pa'));
    const eoi = new Uint8Array([0xff, 0xd9]);
    const jpeg = concatBytes(soi, sos, fakeAfterSos, eoi);

    expect(detectC2pa(jpeg)).toEqual({
      detected: false,
      container: null,
      markers: [],
    });
  });

  it('detects C2PA `caBX` chunk in synthetic PNG buffers', () => {
    const cabxPayload = concatBytes(
      new Uint8Array([0x00, 0x00, 0x00, 0x20]),
      encoder.encode('jumb'),
      encoder.encode('c2pa'),
      encoder.encode('c2pa.signature'),
    );
    const png = makePng([makePngChunk('caBX', cabxPayload)]);

    const result = detectC2pa(png.buffer as ArrayBuffer);
    expect(result.detected).toBe(true);
    expect(result.container).toBe('png-cabx');
    expect(result.markers).toContain('caBX');
    expect(result.markers).toContain('jumb');
    expect(result.markers).toContain('c2pa');
    expect(result.markers).toContain('c2pa.signature');
  });

  it('returns detected: false for plain PNGs and empty/corrupt buffers', () => {
    const plainPng = makePng([makePngChunk('tEXt', makeTextPayload('Software', 'Plain'))]);
    expect(detectC2pa(plainPng)).toEqual({
      detected: false,
      container: null,
      markers: [],
    });

    expect(detectC2pa(new Uint8Array(0))).toEqual({
      detected: false,
      container: null,
      markers: [],
    });

    // Truncated JPEG APP11
    const truncatedJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xeb, 0x00, 0x40, 0x6a, 0x75]);
    expect(detectC2pa(truncatedJpeg)).toEqual({
      detected: false,
      container: null,
      markers: [],
    });
  });
});

// ---------------------------------------------------------------------------
// Tests: Full Metadata Extractor
// ---------------------------------------------------------------------------

describe('extractMetadata', () => {
  it('extracts and formats EXIF (IFD0 + Exif SubIFD), GPS, and XMP from a synthetic JPEG', async () => {
    const jpeg = makeMinimalJpeg([buildSyntheticExifApp1(), buildSyntheticXmpApp1()]);
    const entries = await extractMetadata(jpeg.buffer as ArrayBuffer);

    const findEntry = (group: string, tag: string) =>
      entries.find((e) => e.group === group && e.tag === tag);

    // IFD0 -> EXIF
    expect(findEntry('EXIF', 'Make')?.value).toBe('Apple');
    expect(findEntry('EXIF', 'Model')?.value).toBe('iPhone 15 Pro');
    expect(findEntry('EXIF', 'Software')?.value).toBe('17.5.1');

    // Exif SubIFD -> EXIF with clean rational/date/UserComment formatting
    expect(findEntry('EXIF', 'LensModel')?.value).toBe(
      'iPhone 15 Pro back triple camera 6.765mm f/1.78',
    );
    expect(findEntry('EXIF', 'FocalLength')?.value).toBe('6.765 mm');
    expect(findEntry('EXIF', 'FNumber')?.value).toBe('f/1.78');
    expect(findEntry('EXIF', 'ExposureTime')?.value).toBe('1/120 s');
    expect(findEntry('EXIF', 'ISO')?.value).toBe('64');
    expect(findEntry('EXIF', 'DateTimeOriginal')?.value).toBe('2025-06-15 14:30:45');
    expect(findEntry('EXIF', 'UserComment')?.value).toBe(
      'Digital Source Type: trainedAlgorithmicMedia',
    );

    // GPS IFD -> GPS
    expect(findEntry('GPS', 'GPSLatitudeRef')?.value).toBe('N');
    expect(findEntry('GPS', 'GPSLatitude')?.value).toBe(`40° 42' 46.08"`);
    expect(findEntry('GPS', 'GPSLongitudeRef')?.value).toBe('W');
    expect(findEntry('GPS', 'GPSLongitude')?.value).toBe(`74° 0' 21.6"`);
    expect(findEntry('GPS', 'latitude')?.value).toMatch(/^40\.7128\d*°$/);
    expect(findEntry('GPS', 'longitude')?.value).toMatch(/^-74\.0060\d*°$/);

    // APP1 XMP -> XMP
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

  it('extracts PNG tEXt, zTXt, and iTXt chunks under the PNG group', async () => {
    const png = makePng([
      makePngChunk('tEXt', makeTextPayload('parameters', 'prompt text\nSteps: 20')),
      makePngChunk('zTXt', makeZtxtPayload('Software', 'Stable Diffusion')),
      makePngChunk('iTXt', makeItxtPayload('Description', 'AI artwork ✨', { compressed: true })),
    ]);

    const entries = await extractMetadata(png.buffer as ArrayBuffer);
    expect(entries).toEqual(
      expect.arrayContaining([
        { group: 'PNG', tag: 'parameters', value: 'prompt text\nSteps: 20' },
        { group: 'PNG', tag: 'Software', value: 'Stable Diffusion' },
        { group: 'PNG', tag: 'Description', value: 'AI artwork ✨' },
      ]),
    );
  });

  it('returns an empty array for plain images without metadata and corrupt/empty buffers', async () => {
    expect(await extractMetadata(makeMinimalJpeg([]))).toEqual([]);
    expect(await extractMetadata(makePng([]))).toEqual([]);
    expect(await extractMetadata(new ArrayBuffer(0))).toEqual([]);
    expect(await extractMetadata(new Uint8Array([0x12, 0x34, 0x56, 0x78]))).toEqual([]);
  });

  it('guards raw binary EXIF blobs instead of dumping byte arrays', async () => {
    // Build a minimal EXIF APP1 with a 32-byte non-printable binary UserComment
    // and a 24-byte raw binary CFAPattern (0xA302) tag in Exif SubIFD.
    const rawBinary = new Uint8Array(32);
    for (let i = 0; i < rawBinary.length; i++) {
      rawBinary[i] = (i * 17 + 0x80) & 0xff;
    }

    const tiffHeader = new Uint8Array([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08]);
    // IFD0 at offset 8: 1 entry (ExifIFDPointer = 0x8769 -> offset 26)
    const ifd0 = new Uint8Array(18);
    const dv0 = new DataView(ifd0.buffer);
    dv0.setUint16(0, 1, false);
    dv0.setUint16(2, 0x8769, false);
    dv0.setUint16(4, 4, false);
    dv0.setUint32(6, 1, false);
    dv0.setUint32(10, 26, false);
    dv0.setUint32(14, 0, false);

    // Exif SubIFD at offset 26: 1 entry (UserComment = 0x9286, UNDEFINED, count 32, offset 44)
    const exifIfd = new Uint8Array(18);
    const dvE = new DataView(exifIfd.buffer);
    dvE.setUint16(0, 1, false);
    dvE.setUint16(2, 0x9286, false);
    dvE.setUint16(4, 7, false);
    dvE.setUint32(6, rawBinary.byteLength, false);
    dvE.setUint32(10, 44, false);
    dvE.setUint32(14, 0, false);

    const app1 = makeJpegSegment(
      0xe1,
      concatBytes(encoder.encode('Exif\0\0'), tiffHeader, ifd0, exifIfd, rawBinary),
    );
    const jpeg = makeMinimalJpeg([app1]);

    const entries = await extractMetadata(jpeg);
    const uc = entries.find((e) => e.group === 'EXIF' && e.tag === 'UserComment');
    expect(uc?.value).toBe('[Binary: 32 bytes]');
  });

  it('safely inspects bundled sample assets without throwing', async () => {
    const couplePath = resolve(process.cwd(), 'public/assets/ai/couple.jpg');
    const birdPath = resolve(process.cwd(), 'public/assets/real/bird.jpg');

    const coupleBytes = readFileSync(couplePath);
    const birdBytes = readFileSync(birdPath);

    const coupleMeta = await extractMetadata(coupleBytes);
    const birdMeta = await extractMetadata(birdBytes);
    const coupleC2pa = detectC2pa(coupleBytes);
    const birdC2pa = detectC2pa(birdBytes);

    expect(Array.isArray(coupleMeta)).toBe(true);
    expect(Array.isArray(birdMeta)).toBe(true);
    expect(typeof coupleC2pa.detected).toBe('boolean');
    expect(typeof birdC2pa.detected).toBe('boolean');
  });
});
