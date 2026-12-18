import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type {
  FftChannel,
  ProcessingResolution,
  RadialProfile,
  RgbImage,
} from '../engine/types.ts';
import {
  extractMetadata,
  type MetadataEntry,
} from '../engine/metadataReader.ts';
import {
  detectC2pa,
  type C2paDetectionResult,
} from '../engine/c2paDetector.ts';
import {
  computeElaImageData,
  decodeImageToRgb,
  encodeImageDataToBlob,
  rgbToImageData,
  type DecodedRgbImage,
} from '../utils/imageCodec.ts';
import {
  dspClient as defaultDspClient,
  isDspCancelledError,
  type AnalyzeImageOptions,
} from '../worker/dspClient.ts';
import type { AnalyzeImageResult } from '../worker/protocol.ts';
import type { SampleAsset } from '../data/samples.ts';

export const HIGH_RES_WARNING_THRESHOLD = 2048;

export interface ProcessedResult {
  mode: 'humanized' | 'faked';
  blob: Blob;
  objectUrl: string;
  filename: string;
  mimeType: 'image/jpeg' | 'image/png';
  width: number;
  height: number;
  rgbData: Uint8ClampedArray;
  fftMagnitude: Float32Array;
  radialProfile: RadialProfile;
}

export interface ImageSession {
  id: string;
  filename: string;
  mimeType: string;
  fileSize: number;
  sourceKind: 'upload' | 'sample' | 'roundtrip';
  originalBytes: ArrayBuffer;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  processingResolution: ProcessingResolution;
  rgbData: Uint8ClampedArray;
  previewUrl: string;
  performanceWarning: string | null;
  fftChannel: FftChannel;
  fftMagnitude: Float32Array | null;
  radialProfile: RadialProfile | null;
  noiseResidualUrl: string | null;
  elaUrl: string | null;
  metadata: MetadataEntry[] | null;
  c2pa: C2paDetectionResult | null;
  processed: ProcessedResult | null;
}

export interface SessionSnapshot {
  session: ImageSession | null;
  processingResolution: ProcessingResolution;
  isLoading: boolean;
  isAnalyzing: boolean;
  error: string | null;
}

export interface SessionDspClient {
  analyzeImage(
    rgb: RgbImage,
    channel?: FftChannel,
    options?: AnalyzeImageOptions,
  ): Promise<AnalyzeImageResult>;
  cancel(reason?: string): void;
}

export interface ImageSessionDeps {
  dspClient: SessionDspClient;
  decodeImageToRgb: (
    bytes: ArrayBuffer | Uint8Array,
    maxDim?: number,
  ) => Promise<DecodedRgbImage>;
  extractMetadata: (bytes: ArrayBuffer | Uint8Array) => Promise<MetadataEntry[]>;
  detectC2pa: (bytes: ArrayBuffer | Uint8Array) => C2paDetectionResult;
  computeElaImageData: (
    rgb: RgbImage,
    quality?: number,
    scale?: number,
  ) => Promise<ImageData>;
  rgbToImageData: (rgb: RgbImage) => ImageData;
  encodeImageDataToBlob: (
    imageData: ImageData,
    mimeType?: 'image/jpeg' | 'image/png' | 'image/webp',
    quality?: number,
  ) => Promise<Blob>;
  createObjectUrl: (blob: Blob) => string;
  revokeObjectUrl: (url: string) => void;
  fetchSampleBytes: (url: string) => Promise<ArrayBuffer>;
  createId: () => string;
}

export function buildPerformanceWarning(
  originalWidth: number,
  originalHeight: number,
  resolution: ProcessingResolution,
): string | null {
  const longestEdge = Math.max(originalWidth, originalHeight);
  if (longestEdge <= HIGH_RES_WARNING_THRESHOLD) {
    return null;
  }

  if (resolution === 'original') {
    return (
      `High-resolution image (${originalWidth}×${originalHeight}). ` +
      'Processing at Original resolution runs a full Web Worker 2D FFT/IFFT and may take longer or use significant browser memory. ' +
      'Switch to 2048px or 1024px for faster interactive analysis.'
    );
  }

  return (
    `High-resolution source (${originalWidth}×${originalHeight}). ` +
    `Currently downscaled to ${resolution}px on the longest edge to reduce Web Worker 2D FFT/IFFT runtime and browser memory usage.`
  );
}

function resolutionToMaxDim(res: ProcessingResolution): number | undefined {
  return res === 'original' ? undefined : res;
}

function inferMimeType(filename: string, fallback: string): string {
  if (fallback && fallback.startsWith('image/')) {
    return fallback;
  }
  const lower = filename.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'application/octet-stream';
}

function collectSessionObjectUrls(session: ImageSession | null): string[] {
  if (!session) return [];
  const urls: string[] = [];
  if (session.previewUrl) urls.push(session.previewUrl);
  if (session.noiseResidualUrl) urls.push(session.noiseResidualUrl);
  if (session.elaUrl) urls.push(session.elaUrl);
  if (session.processed?.objectUrl) urls.push(session.processed.objectUrl);
  return urls;
}

function defaultCreateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `session-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

async function defaultFetchSampleBytes(url: string): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load sample image (${response.status} ${response.statusText}).`);
  }
  return response.arrayBuffer();
}

export function createDefaultImageSessionDeps(): ImageSessionDeps {
  return {
    dspClient: defaultDspClient,
    decodeImageToRgb,
    extractMetadata,
    detectC2pa,
    computeElaImageData,
    rgbToImageData,
    encodeImageDataToBlob,
    createObjectUrl: (blob) => URL.createObjectURL(blob),
    revokeObjectUrl: (url) => URL.revokeObjectURL(url),
    fetchSampleBytes: defaultFetchSampleBytes,
    createId: defaultCreateId,
  };
}

interface LoadSourcePayload {
  bytes: ArrayBuffer;
  filename: string;
  mimeType: string;
  fileSize: number;
  sourceKind: ImageSession['sourceKind'];
  resolution?: ProcessingResolution;
  channel?: FftChannel;
}

/**
 * Pure controller managing the unified `ImageSession` lifecycle.
 *
 * Guarantees:
 * - Atomic reset on every new load (`upload`, `sample`, `roundtrip`).
 * - Cancels any in-flight DSP Web Worker job and aborts pending analysis before starting a new one.
 * - Revokes all prior `ObjectURL`s (`previewUrl`, `noiseResidualUrl`, `elaUrl`, `processed.objectUrl`)
 *   whenever a session is replaced or disposed.
 * - Monotonic load-generation guard prevents stale async results from leaking into newer sessions.
 */
export class ImageSessionController {
  private readonly deps: ImageSessionDeps;
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private activeAbort: AbortController | null = null;
  private state: SessionSnapshot = {
    session: null,
    processingResolution: 'original',
    isLoading: false,
    isAnalyzing: false,
    error: null,
  };

  constructor(deps: Partial<ImageSessionDeps> = {}) {
    this.deps = { ...createDefaultImageSessionDeps(), ...deps };
  }

  getSnapshot(): SessionSnapshot {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private setState(next: SessionSnapshot): void {
    this.state = next;
    for (const listener of this.listeners) {
      listener();
    }
  }

  private patchSession(sessionId: string, updater: (prev: ImageSession) => ImageSession): void {
    const current = this.state.session;
    if (!current || current.id !== sessionId) {
      return;
    }
    this.setState({
      ...this.state,
      session: updater(current),
    });
  }

  private revokeUrls(urls: string[]): void {
    for (const url of urls) {
      if (url) {
        try {
          this.deps.revokeObjectUrl(url);
        } catch {
          // Best-effort cleanup.
        }
      }
    }
  }

  private cancelInFlight(reason: string): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.deps.dspClient.cancel(reason);
  }

  private clearSessionInternal(error: string | null = null): void {
    const urls = collectSessionObjectUrls(this.state.session);
    this.setState({
      ...this.state,
      session: null,
      isLoading: false,
      isAnalyzing: false,
      error,
    });
    this.revokeUrls(urls);
  }

  private async runInitialAnalysis(
    sessionId: string,
    generation: number,
    bytes: ArrayBuffer,
    rgb: RgbImage,
    channel: FftChannel,
    signal: AbortSignal,
  ): Promise<void> {
    // 1) Metadata & C2PA (fast, independent of Web Worker)
    const metadataPromise = (async () => {
      const [metadata, c2pa] = await Promise.all([
        this.deps.extractMetadata(bytes),
        Promise.resolve(this.deps.detectC2pa(bytes)),
      ]);
      if (this.generation !== generation || signal.aborted) return;
      this.patchSession(sessionId, (prev) => ({
        ...prev,
        metadata,
        c2pa,
      }));
    })().catch(() => {
      if (this.generation !== generation || signal.aborted) return;
      this.patchSession(sessionId, (prev) => ({
        ...prev,
        metadata: [],
        c2pa: { detected: false, container: null, markers: [] },
      }));
    });

    // 2) ELA (browser JPEG re-compression diff)
    const elaPromise = (async () => {
      const elaData = await this.deps.computeElaImageData(rgb, 0.9, 15);
      if (this.generation !== generation || signal.aborted) return;
      const elaBlob = await this.deps.encodeImageDataToBlob(elaData, 'image/png');
      if (this.generation !== generation || signal.aborted) return;
      const elaUrl = this.deps.createObjectUrl(elaBlob);
      if (this.generation !== generation || signal.aborted) {
        this.revokeUrls([elaUrl]);
        return;
      }
      const prevUrl = this.state.session?.id === sessionId ? this.state.session.elaUrl : null;
      this.patchSession(sessionId, (prev) => ({
        ...prev,
        elaUrl,
      }));
      if (prevUrl && prevUrl !== elaUrl) {
        this.revokeUrls([prevUrl]);
      }
    })().catch(() => {
      // Non-fatal: keep elaUrl as null if environment cannot encode JPEG.
    });

    // 3) Web Worker: 2D FFT, 1D Radial Profile, and Noise Residual
    const workerPromise = (async () => {
      const result = await this.deps.dspClient.analyzeImage(rgb, channel, {
        includeNoiseResidual: true,
        signal,
      });
      if (this.generation !== generation || signal.aborted) return;

      let noiseResidualUrl: string | null = null;
      if (result.noiseResidual) {
        try {
          const residualImageData = this.deps.rgbToImageData(result.noiseResidual);
          const residualBlob = await this.deps.encodeImageDataToBlob(residualImageData, 'image/png');
          if (this.generation !== generation || signal.aborted) return;
          noiseResidualUrl = this.deps.createObjectUrl(residualBlob);
          if (this.generation !== generation || signal.aborted) {
            this.revokeUrls([noiseResidualUrl]);
            return;
          }
        } catch {
          noiseResidualUrl = null;
        }
      }

      const prevResidualUrl =
        this.state.session?.id === sessionId ? this.state.session.noiseResidualUrl : null;
      this.patchSession(sessionId, (prev) => ({
        ...prev,
        fftChannel: result.channel,
        fftMagnitude: result.fftMagnitude,
        radialProfile: result.radialProfile,
        noiseResidualUrl,
      }));
      if (prevResidualUrl && prevResidualUrl !== noiseResidualUrl) {
        this.revokeUrls([prevResidualUrl]);
      }
    })().catch((err: unknown) => {
      if (isDspCancelledError(err) || this.generation !== generation || signal.aborted) {
        return;
      }
      const message =
        err instanceof Error ? err.message : 'Failed to analyze image spectrum.';
      this.setState({
        ...this.state,
        error: message,
      });
    });

    await Promise.all([metadataPromise, elaPromise, workerPromise]);

    if (this.generation === generation) {
      this.activeAbort = null;
      this.setState({
        ...this.state,
        isAnalyzing: false,
      });
    }
  }

  private async loadFromBytes(payload: LoadSourcePayload): Promise<ImageSession> {
    const generation = ++this.generation;
    this.cancelInFlight('Superseded by new image load.');

    // Atomic reset: revoke prior ObjectURLs and drop all prior derived caches immediately.
    const previousUrls = collectSessionObjectUrls(this.state.session);
    const resolution = payload.resolution ?? this.state.processingResolution;
    const channel: FftChannel = payload.channel ?? 'green';

    this.setState({
      ...this.state,
      session: null,
      processingResolution: resolution,
      isLoading: true,
      isAnalyzing: false,
      error: null,
    });
    this.revokeUrls(previousUrls);

    const abortController = new AbortController();
    this.activeAbort = abortController;

    let decoded: DecodedRgbImage;
    try {
      decoded = await this.deps.decodeImageToRgb(
        payload.bytes,
        resolutionToMaxDim(resolution),
      );
    } catch (err: unknown) {
      if (this.generation === generation) {
        this.activeAbort = null;
        const message =
          err instanceof Error ? err.message : 'Failed to decode image.';
        this.setState({
          ...this.state,
          isLoading: false,
          isAnalyzing: false,
          error: message,
        });
      }
      throw err;
    }

    if (this.generation !== generation) {
      throw new Error('Image load was superseded.');
    }

    const previewBlob = new Blob([payload.bytes], { type: payload.mimeType });
    const previewUrl = this.deps.createObjectUrl(previewBlob);

    const sessionId = this.deps.createId();
    const session: ImageSession = {
      id: sessionId,
      filename: payload.filename,
      mimeType: payload.mimeType,
      fileSize: payload.fileSize,
      sourceKind: payload.sourceKind,
      originalBytes: payload.bytes,
      originalWidth: decoded.originalWidth,
      originalHeight: decoded.originalHeight,
      width: decoded.width,
      height: decoded.height,
      processingResolution: resolution,
      rgbData: decoded.data,
      previewUrl,
      performanceWarning: buildPerformanceWarning(
        decoded.originalWidth,
        decoded.originalHeight,
        resolution,
      ),
      fftChannel: channel,
      fftMagnitude: null,
      radialProfile: null,
      noiseResidualUrl: null,
      elaUrl: null,
      metadata: null,
      c2pa: null,
      processed: null,
    };

    this.setState({
      ...this.state,
      session,
      processingResolution: resolution,
      isLoading: false,
      isAnalyzing: true,
      error: null,
    });

    // Run metadata, ELA, and Worker FFT/Noise Residual asynchronously so navigation is instant.
    void this.runInitialAnalysis(
      sessionId,
      generation,
      payload.bytes,
      { data: decoded.data, width: decoded.width, height: decoded.height },
      channel,
      abortController.signal,
    );

    return session;
  }

  async loadUploadedFile(file: File): Promise<ImageSession> {
    const bytes = await file.arrayBuffer();
    const mimeType = inferMimeType(file.name, file.type);
    return this.loadFromBytes({
      bytes,
      filename: file.name,
      mimeType,
      fileSize: bytes.byteLength,
      sourceKind: 'upload',
    });
  }

  async loadSample(sample: SampleAsset): Promise<ImageSession> {
    const bytes = await this.deps.fetchSampleBytes(sample.url);
    return this.loadFromBytes({
      bytes,
      filename: sample.filename,
      mimeType: sample.mimeType,
      fileSize: bytes.byteLength,
      sourceKind: 'sample',
    });
  }

  async loadFromBlob(blob: Blob, filename: string): Promise<ImageSession> {
    const bytes = await blob.arrayBuffer();
    const mimeType = inferMimeType(filename, blob.type);
    return this.loadFromBytes({
      bytes,
      filename,
      mimeType,
      fileSize: bytes.byteLength,
      sourceKind: 'roundtrip',
    });
  }

  async setFftChannel(channel: FftChannel): Promise<void> {
    const current = this.state.session;
    if (!current || current.fftChannel === channel) {
      return;
    }

    const generation = ++this.generation;
    this.cancelInFlight('FFT channel changed.');

    const abortController = new AbortController();
    this.activeAbort = abortController;
    const sessionId = current.id;

    this.setState({
      ...this.state,
      session: {
        ...current,
        fftChannel: channel,
      },
      isAnalyzing: true,
      error: null,
    });

    try {
      const result = await this.deps.dspClient.analyzeImage(
        {
          data: current.rgbData,
          width: current.width,
          height: current.height,
        },
        channel,
        {
          includeNoiseResidual: false,
          signal: abortController.signal,
        },
      );
      if (this.generation !== generation) {
        return;
      }
      this.activeAbort = null;
      this.patchSession(sessionId, (prev) => ({
        ...prev,
        fftChannel: result.channel,
        fftMagnitude: result.fftMagnitude,
        radialProfile: result.radialProfile,
      }));
      this.setState({
        ...this.state,
        isAnalyzing: false,
      });
    } catch (err: unknown) {
      if (isDspCancelledError(err) || this.generation !== generation) {
        return;
      }
      this.activeAbort = null;
      const message =
        err instanceof Error ? err.message : 'Failed to recompute FFT channel.';
      this.setState({
        ...this.state,
        isAnalyzing: false,
        error: message,
      });
    }
  }

  setProcessedResult(result: ProcessedResult | null): void {
    const current = this.state.session;
    if (!current) {
      if (result?.objectUrl) {
        this.revokeUrls([result.objectUrl]);
      }
      return;
    }

    const oldUrl = current.processed?.objectUrl;
    this.setState({
      ...this.state,
      session: {
        ...current,
        processed: result,
      },
    });
    if (oldUrl && oldUrl !== result?.objectUrl) {
      this.revokeUrls([oldUrl]);
    }
  }

  async setProcessingResolution(res: ProcessingResolution): Promise<void> {
    const current = this.state.session;
    if (!current) {
      this.setState({
        ...this.state,
        processingResolution: res,
      });
      return;
    }

    if (current.processingResolution === res && this.state.processingResolution === res) {
      return;
    }

    await this.loadFromBytes({
      bytes: current.originalBytes,
      filename: current.filename,
      mimeType: current.mimeType,
      fileSize: current.fileSize,
      sourceKind: current.sourceKind,
      resolution: res,
      channel: current.fftChannel,
    });
  }

  clearPerformanceWarning(): void {
    const current = this.state.session;
    if (!current || current.performanceWarning === null) {
      return;
    }
    this.setState({
      ...this.state,
      session: {
        ...current,
        performanceWarning: null,
      },
    });
  }

  clearError(): void {
    if (this.state.error === null) {
      return;
    }
    this.setState({
      ...this.state,
      error: null,
    });
  }

  dispose(): void {
    this.generation++;
    this.cancelInFlight('ImageSessionController disposed.');
    this.clearSessionInternal(null);
    this.listeners.clear();
  }
}

export interface ImageSessionContextValue extends SessionSnapshot {
  loadUploadedFile: (file: File) => Promise<ImageSession>;
  loadSample: (sample: SampleAsset) => Promise<ImageSession>;
  loadFromBlob: (blob: Blob, filename: string) => Promise<ImageSession>;
  setFftChannel: (channel: FftChannel) => Promise<void>;
  setProcessedResult: (result: ProcessedResult | null) => void;
  setProcessingResolution: (res: ProcessingResolution) => Promise<void>;
  clearPerformanceWarning: () => void;
  clearError: () => void;
}

const ImageSessionContext = createContext<ImageSessionContextValue | null>(null);

interface ImageSessionProviderProps {
  children: ReactNode;
  deps?: Partial<ImageSessionDeps>;
}

export function ImageSessionProvider({ children, deps }: ImageSessionProviderProps) {
  const controllerRef = useRef<ImageSessionController | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new ImageSessionController(deps);
  }

  const [snapshot, setSnapshot] = useState<SessionSnapshot>(() =>
    controllerRef.current!.getSnapshot(),
  );

  useEffect(() => {
    const controller = controllerRef.current!;
    const unsubscribe = controller.subscribe(() => {
      setSnapshot(controller.getSnapshot());
    });
    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, []);

  const loadUploadedFile = useCallback(
    (file: File) => controllerRef.current!.loadUploadedFile(file),
    [],
  );
  const loadSample = useCallback(
    (sample: SampleAsset) => controllerRef.current!.loadSample(sample),
    [],
  );
  const loadFromBlob = useCallback(
    (blob: Blob, filename: string) => controllerRef.current!.loadFromBlob(blob, filename),
    [],
  );
  const setFftChannel = useCallback(
    (channel: FftChannel) => controllerRef.current!.setFftChannel(channel),
    [],
  );
  const setProcessedResult = useCallback(
    (result: ProcessedResult | null) => controllerRef.current!.setProcessedResult(result),
    [],
  );
  const setProcessingResolution = useCallback(
    (res: ProcessingResolution) => controllerRef.current!.setProcessingResolution(res),
    [],
  );
  const clearPerformanceWarning = useCallback(
    () => controllerRef.current!.clearPerformanceWarning(),
    [],
  );
  const clearError = useCallback(
    () => controllerRef.current!.clearError(),
    [],
  );

  const value = useMemo<ImageSessionContextValue>(
    () => ({
      ...snapshot,
      loadUploadedFile,
      loadSample,
      loadFromBlob,
      setFftChannel,
      setProcessedResult,
      setProcessingResolution,
      clearPerformanceWarning,
      clearError,
    }),
    [
      snapshot,
      loadUploadedFile,
      loadSample,
      loadFromBlob,
      setFftChannel,
      setProcessedResult,
      setProcessingResolution,
      clearPerformanceWarning,
      clearError,
    ],
  );

  return (
    <ImageSessionContext.Provider value={value}>
      {children}
    </ImageSessionContext.Provider>
  );
}

export function useImageSession(): ImageSessionContextValue {
  const ctx = useContext(ImageSessionContext);
  if (!ctx) {
    throw new Error('useImageSession must be used inside an <ImageSessionProvider>.');
  }
  return ctx;
}
