# 🕵️‍♂️ CounterForensics

A 100% client-side toolkit for AI detection evasion and image forensics.

![CounterForensics](public/assets/banner.png)

Designed as a companion to *"[How to Trick AI Detectors](https://alig.dev/blog/how-to-trick-ai-detectors)"*.

Live demo: [forensics.alig.dev](https://forensics.alig.dev)

> **Privacy Guarantee:** CounterForensics v2 runs entirely in your browser using pure TypeScript DSP inside a Web Worker. Images are processed locally on your device and are never uploaded to any server.

## Features

- **The Scanner (`/scanner`)** — 2D FFT & 1D radial power spectrum, lazy-loaded 3D topology surface, Noise Residual, Error Level Analysis (ELA), C2PA/JUMBF detection, and full EXIF/GPS/XMP/IPTC/PNG metadata inspection.
- **The Humanizer (`/humanizer`)** — Inscribed perspective tilt, sub-pixel grid break, RGGB Bayer CFA demosaicing, quadratic radial chromatic aberration, vignetting, spatially correlated ISO grain, JPEG encoding, and realistic camera EXIF/GPS injection.
- **The Faker (`/faker`)** — Hermitian conjugate-symmetric spectral grid injection, edge-preserving bilateral plasticity smoothing, unsharp masking, chroma blur, Gemini watermark compositing, and format-accurate AI provenance metadata (JPEG XMP/EXIF & PNG `tEXt` chunks).

## Local Development

### Prerequisites

- Node.js 22+
- npm

### Setup & Commands

```bash
git clone https://github.com/AliGaygisiz/CounterForensics.git
cd CounterForensics
npm install

# Start dev server
npm run dev

# Type-check & run tests
npx tsc --noEmit
npx vitest run

# Build static bundle into dist/
npm run build

# Preview production build locally
npm run preview
```
