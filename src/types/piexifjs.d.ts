declare module 'piexifjs' {
  export type ExifRational = [number, number];
  export type ExifDmsRational = [ExifRational, ExifRational, ExifRational];
  export type ExifTagValue =
    | string
    | number
    | number[]
    | ExifRational
    | ExifRational[];

  export type ExifIfdRecord = Record<number, ExifTagValue>;

  export interface ExifDict {
    '0th'?: ExifIfdRecord;
    Exif?: ExifIfdRecord;
    GPS?: ExifIfdRecord;
    Interop?: ExifIfdRecord;
    '1st'?: ExifIfdRecord;
    thumbnail?: string | null;
  }

  export interface ImageIFDConstants {
    readonly ImageDescription: number;
    readonly Make: number;
    readonly Model: number;
    readonly Orientation: number;
    readonly XResolution: number;
    readonly YResolution: number;
    readonly ResolutionUnit: number;
    readonly Software: number;
    readonly DateTime: number;
    readonly Artist: number;
    readonly XMLPacket: number;
    readonly Copyright: number;
    readonly ExifTag: number;
    readonly GPSTag: number;
    readonly [key: string]: number;
  }

  export interface ExifIFDConstants {
    readonly ExposureTime: number;
    readonly FNumber: number;
    readonly ExposureProgram: number;
    readonly ISOSpeedRatings: number;
    readonly ExifVersion: number;
    readonly DateTimeOriginal: number;
    readonly DateTimeDigitized: number;
    readonly MeteringMode: number;
    readonly Flash: number;
    readonly FocalLength: number;
    readonly UserComment: number;
    readonly ColorSpace: number;
    readonly WhiteBalance: number;
    readonly FocalLengthIn35mmFilm: number;
    readonly LensMake: number;
    readonly LensModel: number;
    readonly [key: string]: number;
  }

  export interface GPSIFDConstants {
    readonly GPSVersionID: number;
    readonly GPSLatitudeRef: number;
    readonly GPSLatitude: number;
    readonly GPSLongitudeRef: number;
    readonly GPSLongitude: number;
    readonly GPSAltitudeRef: number;
    readonly GPSAltitude: number;
    readonly GPSTimeStamp: number;
    readonly GPSDateStamp: number;
    readonly [key: string]: number;
  }

  export interface PiexifModule {
    readonly version: string;
    readonly ImageIFD: ImageIFDConstants;
    readonly ExifIFD: ExifIFDConstants;
    readonly GPSIFD: GPSIFDConstants;
    readonly InteropIFD: Record<string, number>;
    dump(exifDict: ExifDict): string;
    insert(exifBytes: string, jpegBinary: string): string;
    load(jpegBinary: string): ExifDict;
    remove(jpegBinary: string): string;
  }

  const piexif: PiexifModule;
  export default piexif;
}
