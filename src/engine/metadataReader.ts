import exifr from 'exifr';
import { isPng, parsePngTextChunks } from './pngChunks';

export type MetadataGroup = 'EXIF' | 'GPS' | 'XMP' | 'IPTC' | 'PNG' | 'C2PA';

export interface MetadataEntry {
  group: MetadataGroup;
  tag: string;
  value: string;
}

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });
const utf16beDecoder = new TextDecoder('utf-16be', { fatal: false });
const utf16leDecoder = new TextDecoder('utf-16le', { fatal: false });

const MAX_OBJECT_DEPTH = 4;
const MAX_ARRAY_DISPLAY = 16;

function toUint8Array(bytes: ArrayBuffer | Uint8Array): Uint8Array {
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatDate(date: Date): string | null {
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  const yyyy = date.getFullYear();
  const mm = pad2(date.getMonth() + 1);
  const dd = pad2(date.getDate());
  const hh = pad2(date.getHours());
  const min = pad2(date.getMinutes());
  const ss = pad2(date.getSeconds());
  return `${yyyy}-${mm}-${dd} ${hh}:${min}:${ss}`;
}

function cleanString(str: string): string {
  // Remove embedded NUL characters and trim surrounding whitespace.
  return str.replace(/\0+/g, '').trim();
}

function isPrintableAscii(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  let printable = 0;
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b === 0) continue;
    if ((b >= 0x20 && b <= 0x7e) || b === 0x09 || b === 0x0a || b === 0x0d) {
      printable++;
    } else {
      return false;
    }
  }
  return printable > 0;
}

function decodeUserComment(raw: Uint8Array): string {
  if (raw.byteLength === 0) {
    return '';
  }

  if (raw.byteLength >= 8) {
    const prefix = String.fromCharCode(
      raw[0],
      raw[1],
      raw[2],
      raw[3],
      raw[4],
      raw[5],
      raw[6],
      raw[7],
    );
    const body = raw.subarray(8);

    if (prefix === 'ASCII\0\0\0') {
      return cleanString(utf8Decoder.decode(body));
    }

    if (prefix === 'UNICODE\0') {
      if (body.byteLength >= 2) {
        if (body[0] === 0xff && body[1] === 0xfe) {
          return cleanString(utf16leDecoder.decode(body.subarray(2)));
        }
        if (body[0] === 0xfe && body[1] === 0xff) {
          return cleanString(utf16beDecoder.decode(body.subarray(2)));
        }
        // Heuristic: count zero bytes at even vs odd positions to distinguish BE vs LE.
        let evenZeros = 0;
        let oddZeros = 0;
        for (let i = 0; i < Math.min(body.byteLength, 32); i++) {
          if (body[i] === 0) {
            if (i % 2 === 0) evenZeros++;
            else oddZeros++;
          }
        }
        const decoded =
          oddZeros > evenZeros
            ? utf16leDecoder.decode(body)
            : utf16beDecoder.decode(body);
        return cleanString(decoded);
      }
      return '';
    }

    if (prefix === '\0\0\0\0\0\0\0\0' && isPrintableAscii(body)) {
      return cleanString(utf8Decoder.decode(body));
    }
  }

  if (isPrintableAscii(raw)) {
    return cleanString(utf8Decoder.decode(raw));
  }

  return `[Binary: ${raw.byteLength} bytes]`;
}

function formatNumber(tag: string, value: number): string | null {
  if (!Number.isFinite(value)) {
    return null;
  }

  if (tag === 'ExposureTime') {
    if (value > 0 && value < 1) {
      const denom = 1 / value;
      const rounded = Math.round(denom);
      if (Math.abs(denom - rounded) < 0.01) {
        return `1/${rounded} s`;
      }
      return `${Number(value.toFixed(4))} s`;
    }
    return `${Number(value.toFixed(2))} s`;
  }

  if (tag === 'FNumber') {
    return `f/${Number(value.toFixed(2))}`;
  }

  if (tag === 'FocalLength' || tag === 'FocalLengthIn35mmFormat') {
    return `${Number(value.toFixed(3))} mm`;
  }

  if (tag === 'latitude' || tag === 'longitude') {
    return `${value.toFixed(6)}°`;
  }

  if (tag === 'GPSAltitude') {
    return `${Number(value.toFixed(2))} m`;
  }

  return Number(value.toFixed(6)).toString();
}

function formatBinary(tag: string, bytes: Uint8Array): string {
  if (tag === 'UserComment') {
    return decodeUserComment(bytes);
  }
  if (
    (tag === 'ExifVersion' || tag === 'FlashpixVersion') &&
    bytes.byteLength <= 8 &&
    isPrintableAscii(bytes)
  ) {
    return cleanString(utf8Decoder.decode(bytes));
  }
  return `[Binary: ${bytes.byteLength} bytes]`;
}

function formatDmsArray(dms: number[]): string | null {
  if (dms.length !== 3 || !dms.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return null;
  }
  const [deg, min, sec] = dms;
  return `${Math.trunc(deg)}° ${Math.trunc(min)}' ${Number(sec.toFixed(2))}"`;
}

function formatGpsTimeStamp(hms: number[]): string | null {
  if (hms.length !== 3 || !hms.every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return null;
  }
  const [h, m, s] = hms;
  return `${pad2(Math.trunc(h))}:${pad2(Math.trunc(m))}:${pad2(Math.round(s))}`;
}

function formatScalarOrArray(tag: string, value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'string') {
    let cleaned = value;
    if (tag === 'UserComment' && cleaned.startsWith('ASCII\0\0\0')) {
      cleaned = cleaned.slice(8);
    }
    cleaned = cleanString(cleaned);
    return cleaned.length > 0 ? cleaned : null;
  }

  if (typeof value === 'number') {
    return formatNumber(tag, value);
  }

  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }

  if (value instanceof Date) {
    return formatDate(value);
  }

  if (value instanceof Uint8Array) {
    const formatted = formatBinary(tag, value);
    return formatted.length > 0 ? formatted : null;
  }

  if (value instanceof ArrayBuffer) {
    return `[Binary: ${value.byteLength} bytes]`;
  }

  if (ArrayBuffer.isView(value)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    const formatted = formatBinary(tag, bytes);
    return formatted.length > 0 ? formatted : null;
  }

  if (Array.isArray(value)) {
    if (value.length === 0) {
      return null;
    }
    if (tag === 'GPSLatitude' || tag === 'GPSLongitude') {
      const dms = formatDmsArray(value as number[]);
      if (dms) return dms;
    }
    if (tag === 'GPSTimeStamp') {
      const ts = formatGpsTimeStamp(value as number[]);
      if (ts) return ts;
    }
    if (value.length > MAX_ARRAY_DISPLAY && value.every((v) => typeof v === 'number')) {
      return `[Binary: ${value.length} values]`;
    }
    const items: string[] = [];
    for (const item of value) {
      if (item && typeof item === 'object' && 'value' in item && !Array.isArray(item)) {
        const inner = formatScalarOrArray(tag, (item as { value: unknown }).value);
        if (inner) items.push(inner);
      } else {
        const formatted = formatScalarOrArray(tag, item);
        if (formatted) items.push(formatted);
      }
    }
    return items.length > 0 ? items.join(', ') : null;
  }

  return null;
}

function collectEntries(
  group: MetadataGroup,
  source: Record<string, unknown>,
  out: MetadataEntry[],
  seen: Set<string>,
  prefix = '',
  depth = 0,
  skipTags?: Set<string>,
): void {
  if (depth > MAX_OBJECT_DEPTH) {
    return;
  }

  for (const [rawKey, value] of Object.entries(source)) {
    if (value === null || value === undefined) continue;
    const tag = prefix ? `${prefix}.${rawKey}` : rawKey;
    if (skipTags?.has(tag)) continue;

    // Handle plain nested objects (e.g., XMP namespaces or lang-alt structs).
    if (
      typeof value === 'object' &&
      !(value instanceof Date) &&
      !(value instanceof Uint8Array) &&
      !(value instanceof ArrayBuffer) &&
      !ArrayBuffer.isView(value) &&
      !Array.isArray(value)
    ) {
      const record = value as Record<string, unknown>;
      // XMP language-alternative object: `{ lang: 'x-default', value: '...' }`
      if ('value' in record && typeof record.value !== 'object') {
        const formatted = formatScalarOrArray(tag, record.value);
        if (formatted) {
          const dedupKey = `${group}:${tag}`;
          if (!seen.has(dedupKey)) {
            seen.add(dedupKey);
            out.push({ group, tag, value: formatted });
          }
        }
        continue;
      }
      collectEntries(group, record, out, seen, tag, depth + 1, skipTags);
      continue;
    }

    const formatted = formatScalarOrArray(tag, value);
    if (formatted !== null) {
      const dedupKey = `${group}:${tag}`;
      if (!seen.has(dedupKey)) {
        seen.add(dedupKey);
        out.push({ group, tag, value: formatted });
      }
    }
  }
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return (
    typeof val === 'object' &&
    val !== null &&
    !Array.isArray(val) &&
    !(val instanceof Date) &&
    !(val instanceof Uint8Array) &&
    !(val instanceof ArrayBuffer)
  );
}

const NON_XMP_TOP_LEVEL_KEYS = new Set([
  'ifd0',
  'ifd1',
  'exif',
  'gps',
  'interop',
  'iptc',
  'icc',
  'jfif',
  'ihdr',
  'makerNote',
  'userComment',
  'errors',
]);

/**
 * Extracts EXIF (IFD0 + Exif SubIFD), GPS, XMP, IPTC, and PNG textual metadata
 * from an image byte buffer, returning cleanly formatted, categorized entries.
 *
 * Never throws on malformed, empty, or metadata-free inputs.
 */
export async function extractMetadata(
  bytes: ArrayBuffer | Uint8Array,
): Promise<MetadataEntry[]> {
  const data = toUint8Array(bytes);
  if (data.byteLength === 0) {
    return [];
  }

  const entries: MetadataEntry[] = [];
  const seen = new Set<string>();
  let hasXmp = false;

  try {
    const parsed = (await exifr.parse(data, {
      tiff: true,
      ifd0: {},
      ifd1: false,
      exif: true,
      gps: true,
      interop: false,
      xmp: { parse: true },
      iptc: true,
      jfif: false,
      ihdr: false,
      icc: false,
      userComment: true,
      makerNote: false,
      mergeOutput: false,
      translateKeys: true,
      translateValues: true,
      reviveValues: true,
      sanitize: true,
    })) as Record<string, unknown> | undefined;

    if (parsed && typeof parsed === 'object') {
      // With `mergeOutput: false` and `xmp: { parse: true }`, exifr attaches each
      // XMP namespace (e.g. `photoshop`, `Iptc4xmpExt`, `dc`, `xmp`) as a top-level key.
      const xmpNamespaces: Array<[string, unknown]> = [];
      for (const [key, val] of Object.entries(parsed)) {
        if (NON_XMP_TOP_LEVEL_KEYS.has(key)) continue;
        if (
          (isPlainRecord(val) && Object.keys(val).length > 0) ||
          (typeof val === 'string' && val.trim().length > 0)
        ) {
          xmpNamespaces.push([key, val]);
        }
      }
      hasXmp = xmpNamespaces.length > 0;

      // Skip raw TIFF tag 700 (ApplicationNotes) binary XML blob when XMP was parsed cleanly.
      const ifd0Skip = hasXmp ? new Set(['ApplicationNotes']) : undefined;

      if (isPlainRecord(parsed.ifd0)) {
        collectEntries('EXIF', parsed.ifd0, entries, seen, '', 0, ifd0Skip);
      }
      if (isPlainRecord(parsed.exif)) {
        collectEntries('EXIF', parsed.exif, entries, seen);
      }
      // With `mergeOutput: false` + `sanitize: true`, exifr hoists tag 37510
      // out of `exif` onto the top-level `userComment` property.
      if (parsed.userComment !== undefined && parsed.userComment !== null) {
        const formattedComment = formatScalarOrArray('UserComment', parsed.userComment);
        if (formattedComment !== null && !seen.has('EXIF:UserComment')) {
          seen.add('EXIF:UserComment');
          entries.push({ group: 'EXIF', tag: 'UserComment', value: formattedComment });
        }
      }
      if (isPlainRecord(parsed.gps)) {
        collectEntries('GPS', parsed.gps, entries, seen);
      }
      for (const [ns, block] of xmpNamespaces) {
        if (isPlainRecord(block)) {
          collectEntries('XMP', block, entries, seen, ns);
        } else if (typeof block === 'string') {
          const cleaned = cleanString(block);
          if (cleaned.length > 0) {
            const tag = ns === 'xmp' ? 'RawXMP' : ns;
            const dedupKey = `XMP:${tag}`;
            if (!seen.has(dedupKey)) {
              seen.add(dedupKey);
              entries.push({ group: 'XMP', tag, value: cleaned });
            }
          }
        }
      }
      if (isPlainRecord(parsed.iptc)) {
        collectEntries('IPTC', parsed.iptc, entries, seen);
      }
    }
  } catch {
    // Gracefully fall through to PNG chunk parsing on exifr parse errors.
  }

  if (isPng(data)) {
    try {
      const pngChunks = await parsePngTextChunks(data);
      for (const chunk of pngChunks) {
        // Avoid duplicating raw XMP packet in PNG group when exifr already parsed XMP.
        if (hasXmp && chunk.keyword === 'XML:com.adobe.xmp') {
          continue;
        }
        const cleanedText = cleanString(chunk.text);
        if (cleanedText.length === 0) {
          continue;
        }
        const dedupKey = `PNG:${chunk.keyword}`;
        if (!seen.has(dedupKey)) {
          seen.add(dedupKey);
          entries.push({
            group: 'PNG',
            tag: chunk.keyword,
            value: cleanedText,
          });
        }
      }
    } catch {
      // Never throw on malformed PNG streams.
    }
  }

  return entries;
}
