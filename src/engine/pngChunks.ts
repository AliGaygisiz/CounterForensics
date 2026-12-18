const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export type PngTextChunkType = 'tEXt' | 'zTXt' | 'iTXt';

export interface PngTextChunk {
  type: PngTextChunkType;
  keyword: string;
  text: string;
  languageTag?: string;
  translatedKeyword?: string;
}

function toUint8Array(bytes: ArrayBuffer | Uint8Array): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

/**
 * Checks whether a byte buffer starts with the standard 8-byte PNG signature.
 */
export function isPng(bytes: ArrayBuffer | Uint8Array): boolean {
  const data = toUint8Array(bytes);
  if (data.byteLength < PNG_SIGNATURE.length) {
    return false;
  }
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (data[i] !== PNG_SIGNATURE[i]) {
      return false;
    }
  }
  return true;
}

function decodeLatin1(bytes: Uint8Array): string {
  // Chunked conversion avoids call-stack limits on large text payloads while
  // preserving exact ISO-8859-1 (Latin-1) 1:1 byte-to-code-unit mapping.
  const CHUNK = 0x8000;
  let result = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    result += String.fromCharCode(...slice);
  }
  return result;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

function decodeUtf8(bytes: Uint8Array): string {
  return utf8Decoder.decode(bytes);
}

function findNullByte(data: Uint8Array, start: number): number {
  for (let i = start; i < data.length; i++) {
    if (data[i] === 0) {
      return i;
    }
  }
  return -1;
}

function readChunkType(data: Uint8Array, offset: number): string {
  return String.fromCharCode(
    data[offset],
    data[offset + 1],
    data[offset + 2],
    data[offset + 3],
  );
}

/**
 * Inflates a zlib-wrapped (RFC 1950) deflate stream using the Web Streams
 * `DecompressionStream` API. Returns `null` if decompression is unavailable
 * or if the compressed payload is malformed.
 */
async function inflateZlib(compressed: Uint8Array): Promise<Uint8Array | null> {
  if (compressed.byteLength === 0) {
    return new Uint8Array(0);
  }
  if (typeof DecompressionStream === 'undefined') {
    return null;
  }

  try {
    const ds = new DecompressionStream('deflate');
    const writer = ds.writable.getWriter();
    // Copy into a standalone ArrayBuffer-backed Uint8Array so SharedArrayBuffer
    // or offset views never trip strict BufferSource checks.
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);

    const writePromise = writer
      .write(copy)
      .then(() => writer.close())
      .catch(() => {
        // Ignore write errors here; reader will surface or reject cleanly.
      });

    const reader = ds.readable.getReader();
    const parts: Uint8Array[] = [];
    let totalLength = 0;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        parts.push(value);
        totalLength += value.byteLength;
      }
    }

    await writePromise;

    const output = new Uint8Array(totalLength);
    let pos = 0;
    for (const part of parts) {
      output.set(part, pos);
      pos += part.byteLength;
    }
    return output;
  } catch {
    return null;
  }
}

function parseTextChunk(payload: Uint8Array): PngTextChunk | null {
  const nullIdx = findNullByte(payload, 0);
  if (nullIdx <= 0) {
    return null;
  }
  const keyword = decodeLatin1(payload.subarray(0, nullIdx));
  const text = decodeLatin1(payload.subarray(nullIdx + 1));
  return { type: 'tEXt', keyword, text };
}

async function parseZtxtChunk(payload: Uint8Array): Promise<PngTextChunk | null> {
  const nullIdx = findNullByte(payload, 0);
  // Need keyword + NUL + 1 byte compression method.
  if (nullIdx <= 0 || nullIdx + 2 > payload.length) {
    return null;
  }
  const keyword = decodeLatin1(payload.subarray(0, nullIdx));
  const compressionMethod = payload[nullIdx + 1];
  if (compressionMethod !== 0) {
    return null;
  }

  const compressed = payload.subarray(nullIdx + 2);
  const inflated = await inflateZlib(compressed);
  if (inflated === null) {
    return null;
  }
  return {
    type: 'zTXt',
    keyword,
    text: decodeLatin1(inflated),
  };
}

async function parseItxtChunk(payload: Uint8Array): Promise<PngTextChunk | null> {
  const kwEnd = findNullByte(payload, 0);
  // Need keyword + NUL + compressionFlag + compressionMethod.
  if (kwEnd <= 0 || kwEnd + 3 > payload.length) {
    return null;
  }

  const keyword = decodeLatin1(payload.subarray(0, kwEnd));
  const compressionFlag = payload[kwEnd + 1];
  const compressionMethod = payload[kwEnd + 2];

  if (compressionFlag !== 0 && compressionFlag !== 1) {
    return null;
  }
  if (compressionFlag === 1 && compressionMethod !== 0) {
    return null;
  }

  const langStart = kwEnd + 3;
  const langEnd = findNullByte(payload, langStart);
  if (langEnd < 0) {
    return null;
  }
  const languageTag = decodeLatin1(payload.subarray(langStart, langEnd));

  const transStart = langEnd + 1;
  const transEnd = findNullByte(payload, transStart);
  if (transEnd < 0) {
    return null;
  }
  const translatedKeyword = decodeUtf8(payload.subarray(transStart, transEnd));

  const textBytes = payload.subarray(transEnd + 1);
  let text: string;
  if (compressionFlag === 1) {
    const inflated = await inflateZlib(textBytes);
    if (inflated === null) {
      return null;
    }
    text = decodeUtf8(inflated);
  } else {
    text = decodeUtf8(textBytes);
  }

  const chunk: PngTextChunk = { type: 'iTXt', keyword, text };
  if (languageTag.length > 0) {
    chunk.languageTag = languageTag;
  }
  if (translatedKeyword.length > 0) {
    chunk.translatedKeyword = translatedKeyword;
  }
  return chunk;
}

/**
 * Parses `tEXt`, `zTXt`, and `iTXt` textual metadata chunks from a PNG byte stream.
 * Gracefully handles non-PNG buffers and truncated/malformed chunks without throwing.
 */
export async function parsePngTextChunks(
  bytes: ArrayBuffer | Uint8Array,
): Promise<PngTextChunk[]> {
  const data = toUint8Array(bytes);
  if (!isPng(data)) {
    return [];
  }

  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const chunks: PngTextChunk[] = [];
  let offset = PNG_SIGNATURE.length;

  while (offset + 12 <= data.byteLength) {
    const length = view.getUint32(offset, false);
    const type = readChunkType(data, offset + 4);
    const dataStart = offset + 8;

    // Guard against truncated chunks or 32-bit length overflow.
    if (length > data.byteLength - dataStart - 4) {
      break;
    }

    const payload = data.subarray(dataStart, dataStart + length);

    if (type === 'tEXt') {
      const parsed = parseTextChunk(payload);
      if (parsed) {
        chunks.push(parsed);
      }
    } else if (type === 'zTXt') {
      const parsed = await parseZtxtChunk(payload);
      if (parsed) {
        chunks.push(parsed);
      }
    } else if (type === 'iTXt') {
      const parsed = await parseItxtChunk(payload);
      if (parsed) {
        chunks.push(parsed);
      }
    } else if (type === 'IEND') {
      break;
    }

    offset = dataStart + length + 4; // skip payload + 4-byte CRC
  }

  return chunks;
}
