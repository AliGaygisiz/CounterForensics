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

### Optional Umami Analytics

Build-time injection is enabled only when both variables are set:

```bash
VITE_UMAMI_URL=https://umami.example/script.js VITE_UMAMI_ID=<website-id> npm run build
```

When unset, no analytics script is emitted into `dist/index.html`.

## Static Deployment (`forensics.alig.dev`)

`npm run build` outputs a self-contained static site in `dist/` with no backend runtime required.

### Docker (Multi-Stage `node:22-alpine` → `nginx:alpine`)

```bash
docker build \
  --build-arg VITE_UMAMI_URL=https://umami.example/script.js \
  --build-arg VITE_UMAMI_ID=<website-id> \
  -t counterforensics .

docker run -d -p 8080:80 counterforensics
```

### Nginx

Serve `dist/` using [`deploy/nginx.conf`](deploy/nginx.conf), which provides:
- SPA fallback (`try_files $uri $uri/ /index.html;`) for `/`, `/scanner`, `/humanizer`, and `/faker`
- Immutable long-term caching on `/assets/*`
- `no-cache, no-store, must-revalidate` on `index.html`

### Caddy

```caddyfile
forensics.alig.dev {
    root * /srv/counterforensics/dist
    encode gzip

    @assets path /assets/*
    header @assets Cache-Control "public, max-age=31536000, immutable"

    @index path /index.html
    header @index Cache-Control "no-cache, no-store, must-revalidate"

    try_files {path} /index.html
    file_server
}
```
