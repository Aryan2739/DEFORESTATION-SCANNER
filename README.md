# Deforestation Scanner

[![Live Demo](https://img.shields.io/badge/Live%20Demo-deforestation--scanner.tech-267349?style=for-the-badge)](https://deforestation-scanner.tech/)
[![GitHub Stars](https://img.shields.io/github/stars/Aryan2739/DEFORESTATION-SCANNER?style=for-the-badge&color=10231a)](https://github.com/Aryan2739/DEFORESTATION-SCANNER/stargazers)
[![Cloudflare Pages](https://img.shields.io/badge/Cloudflare%20Pages-Static%20%2B%20Functions-F38020?style=for-the-badge&logo=cloudflarepages&logoColor=white)](https://pages.cloudflare.com/)
[![Sentinel-2](https://img.shields.io/badge/Sentinel--2-L2A-1f5c3f?style=for-the-badge)](https://earth-search.aws.element84.com/v1)
[![Hansen GFC](https://img.shields.io/badge/Hansen%20GFC-2000--2025-267349?style=for-the-badge)](https://glad.earthengine.app/view/global-forest-change)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow?style=for-the-badge)](./LICENSE)

**Live Website:** [https://deforestation-scanner.tech/](https://deforestation-scanner.tech/)

A browser-based geospatial platform for multi-spectral **canopy loss** detection. All Sentinel-2 L2A raster processing runs locally inside a browser Web Worker, paired with a lightweight Cloudflare Pages Function (`/api/hansen`) that streams **Hansen Global Forest Change (GFC-2025-v1.13, 2000-2025)** reference data for accuracy validation.

## Demo

https://github.com/user-attachments/assets/955a35ae-c6b4-4461-975d-a117baf05df5

## Architecture

- **Static frontend (Cloudflare Pages):** `index.html`, `styles.css`, and `app.js` run directly from the repository root with Leaflet AOI drawing, an Interactive Map tab with toggleable `L.imageOverlay` raster layers (`Baseline RGB`, `Target RGB`, `dNDVI Heatmap`, `dNBR Heatmap`, `Confidence Loss`, `Hansen Reference Loss`) and opacity slider, before/after swipe comparisons, an Analysis Information metadata panel, a Rule-Based Confidence Breakdown table, Chart.js annual timelines, a `@media print` PDF report layout, and client-side Blob exports (PNG, CSV, GeoJSON with top-level `metadata`, and Markdown).
- **Local Web Worker processing (`js/worker.js`):** All satellite I/O and raster math run off the main thread using `geotiff@3.0.5` HTTP Range Requests. Only the intersecting bounding-box windows are fetched.
  - **Persistent IndexedDB cache (`js/idb-cache.js`):** Stores up to `6` finished annual Sentinel-2 composites (schema-versioned LRU) for near-instant warm reloads, with safe `try/catch` fallback to the in-memory cache when storage is unavailable or full.
  - **Rule-based confidence tiers (`js/confidence.js`):** Classifies every detected canopy loss pixel into mutually exclusive `Low`, `Moderate`, and `High` evidence tiers summing to 100% (never described as calibrated probabilities). Multi-index `dNDVI`/`dNBR` drops drive single-pair tiers, while Annual Timeline mode promotes consecutive calendar-year persistent loss to `High` and demotes pixels showing recovery in a subsequent year to `Low`. Hansen strict overlap (`Reference-agreed`) is reported separately so tier totals are never double-counted.
  - **Cancellation and memory cleanup:** An `AbortController` propagates cancel clicks to in-flight STAC, Sentinel-2 COG, and Hansen requests without reloading the page. Temporary typed arrays are released, GeoTIFF handles are closed after compositing, older composite cache entries are evicted proactively, and Leaflet `L.imageOverlay` object URLs are revoked whenever a scan starts, completes, or is cancelled.
  - **Worker crash and OOM recovery:** If the Web Worker encounters a memory error or terminates unexpectedly in Standard mode, the UI offers a one-click option to **Retry in Light Mode (40 m)** (`sceneConcurrency = 1`, `hansenCacheSize = 32`, `compositeCacheLimit = 2`, `40 m/px`).
- **Sentinel-2 Earth Search STAC (`sentinel-2-l2a`):**
  - Unmodified `assets.visual` (`TCI.tif`) imagery is used for natural true-color display with no artificial stretch, gamma curve, or SCL holes.
  - Spectral bands (`green`, `red`, `nir`, `swir22`) and `scl` (masking `BAD_SCL` classes `[0, 1, 3, 6, 8, 9, 10, 11]`) drive median compositing, `NDVI`, `NBR`, `NDWI`, canopy loss thresholds, and morphological filtering (3x3 opening and 2x2 closing).
  - Runs a parallel STAC pre-flight across all requested years before downloading any GeoTIFF pixels, automatically relaxing tile cloud filters up to 50% when needed, failing fast if start or end years are unavailable, and skipping missing intermediate timeline years with a warning.
  - Loads scenes with a bounded parallel concurrency pool (`3` scenes in parallel in Standard mode, `1` in Light Mode) plus an LRU composite cache (`4` composites Standard, `2` Light Mode).
  - Returns full acquisition metadata for every run: baseline and target years, month range, resolution, scenes discovered vs. selected, acquisition dates, average cloud cover %, MGRS tile IDs, cloud-masking and relaxation status, and exact Hansen dataset version used.
- **Hansen GFC byte-range proxy (`functions/api/hansen.js`):** A lightweight, hardened Cloudflare Pages Function at `/api/hansen?file=<filename>` that:
  - Whitelists only official `Hansen_GFC-20xx-v1.x_(lossyear|treecover2000)_*.tif` filenames.
  - Restricts `Access-Control-Allow-Origin` dynamically (with `Vary: Origin`) to `https://deforestation-scanner.tech`, `https://www.deforestation-scanner.tech`, `https://deforestation-scanner.pages.dev`, `https://*.deforestation-scanner.pages.dev` preview deployments, and `http://127.0.0.1:*` / `http://localhost:*`.
  - Validates `Range` headers strictly against `^bytes=\d+-\d*$` (returning `400` on invalid syntax or reversed ranges).
  - Enforces a 15-second upstream fetch timeout (`AbortSignal.timeout(15000)`).
  - Streams upstream byte-range responses from Google Cloud Public Datasets (`GFC-2025-v1.13`, fallback `GFC-2024-v1.12` and `GFC-2023-v1.11`) without server-side buffering, applying `Cache-Control: public, max-age=86400` only to `200`/`206` responses and `no-store` to errors.
  - Pairs with `BlockedSource` coalescing (`128 KB` blocks; cache size `256` Standard, `32` Light Mode) to compute Strict and Buffered Precision, Recall, F1, and IoU scores. Buffered Recall compares strict Hansen `[y1+1, y2]` loss against a 3x3-dilated prediction so scans are not penalized for future-year clearings.
- **Geocoding:** Browser-side place search queries Photon (Komoot) with Open-Meteo Geocoding fallback.

## External Services and Data Sent

No personal data or analysis outputs are stored on a project backend. Depending on what you run, the browser sends:

- **AWS Earth Search (Element 84):** selected bounding-box coordinates, date window, and cloud filter for Sentinel-2 L2A STAC search and COG byte-range reads.
- **Cloudflare Pages Function (`/api/hansen`) and Google Cloud Public Datasets:** when Hansen validation is checked, the 10x10-degree Hansen tile filename(s) derived from your bounding box and HTTP byte-range headers.
- **Photon (Komoot) / Open-Meteo Geocoding:** place-name query text only when you use the location search box.

## Memory Safeguards & Reactive Light Mode

There are no upfront hardware lockouts or warning banners based on browser RAM/CPU heuristics. Every visitor gets standard validation limits by default: `150 km2` at `10 m`, `500 km2` at `20 m`, and `900 km2` at `40 m` (annual timelines at `10 m` are limited to `75 km2`).

- **Silent mobile default:** On touch-only mobile viewports (`(hover: none)` and `(pointer: coarse)` with width `<= 900 px`), the resolution dropdown quietly starts at `40 m/px` on initial load with all options unlocked and no banner.
- **Active memory management:** `js/worker.js` closes GeoTIFF handles in `finally` blocks, evicts older cached composites before new allocations, releases temporary typed arrays after compositing, and supports full mid-flight cancellation via the **Cancel** button (`AbortController`).
- **Reactive Light Mode fallback:** Only if a scan genuinely fails with a memory error or unexpected worker crash in Standard mode, the error panel offers a one-click **Retry in Light Mode (40 m)** button (`sceneConcurrency = 1`, `hansenCacheSize = 32`, `compositeCacheLimit = 2`, `40 m/px`).

## Built-in Presets

| Preset | Area (approx.) | Default Window |
| --- | --- | --- |
| Hasdeo Arand PEKB Mine, India | 46.9 km2 | 2017 to 2024 (OCT-DEC) |
| Rondônia: Amazon Arc, Brazil | 120.9 km2 | 2017 to 2024 (JAN-DEC) |
| East Kalimantan: Borneo, Indonesia | 123.1 km2 | 2017 to 2024 (JAN-DEC) |
| Chandrapur: Tadoba Buffer, India | 166.7 km2 | 2017 to 2024 (OCT-DEC) |

## Project Structure

- `index.html`, `styles.css`, `app.js`: Main UI, Leaflet AOI map and interactive results raster overlays, confidence breakdown table, `@media print` PDF report, cancellation, reactive Light Mode recovery, silent mobile default, Analysis Information panel, and download handlers.
- `js/worker.js`: Web Worker for abortable STAC pre-flight, parallel COG loading, handle/memory cleanup, composite building, canopy loss detection, heatmap/confidence RGBA generation, acquisition metadata, and Hansen GFC validation.
- `js/idb-cache.js`: Schema-versioned IndexedDB LRU composite cache (max 6 entries) with silent in-memory fallback.
- `js/confidence.js`: Pure-JS `safeNormalizedDiff`, rule-based confidence classification (`Low` / `Moderate` / `High` with consecutive-year persistence and recovery checks), and heatmap/overlay color ramps.
- `js/geo.js`: Pure-JS WGS84/UTM projection math, area calculation, coordinate parsing, and standard parameter validation (`150 / 500 / 900 km2`).
- `js/exports.js`: Client-side GeoJSON polygonization (with top-level `metadata`), CSV telemetry, and Markdown report generators including Analysis Information and confidence tiers.
- `functions/api/hansen.js`: Hardened Cloudflare Pages Function streaming byte-range proxy for `/api/hansen`.
- `docs/`: Scientific and trust documentation (`methodology.md`, `data-sources.md`, `privacy.md`).
- `tests/run-tests.mjs` and `.github/workflows/ci.yml`: Zero-dependency Node 20 test suite and GitHub Actions CI workflow.
- `.nojekyll`: Disables Jekyll processing for static hosting.
- `legacy/`: Archived Python/FastAPI backend files (`server.py`, `analysis.py`, `exports.py`, `test_analysis.py`, `Dockerfile`, `.dockerignore`, `requirements.txt`) retained for reference only. See [`legacy/README.md`](./legacy/README.md).

## Documentation

- [Methodology](./docs/methodology.md): Sentinel-2 acquisition, SCL masking, index formulas, confidence tier rules, temporal persistence, Hansen validation math, and optical limitations.
- [Data Sources and Attribution](./docs/data-sources.md): Satellite, reference, basemap, geocoding, and library sources with versions and licenses.
- [Privacy and Local Storage](./docs/privacy.md): Local Web Worker processing, external endpoints receiving requests, and IndexedDB cache retention.

## Running Tests

```bash
node tests/run-tests.mjs
```

GitHub Actions (`.github/workflows/ci.yml`) runs this suite on Node 20 for pushes and pull requests to `main` and `dev`.

## Running Locally

With the `/api/hansen` Cloudflare Pages Function enabled (full Hansen validation support):

```bash
npx wrangler pages dev .
```

Frontend-only static server (Sentinel-2 scans work; Hansen validation is skipped if `/api/hansen` is unavailable):

```bash
python -m http.server 8765
```

Then open the local URL printed in your terminal.

## Deployment (Cloudflare Pages)

1. Connect this GitHub repository in the Cloudflare Dashboard under **Workers & Pages > Create application > Pages**.
2. Set **Framework preset** to `None`, leave **Build command** empty, and set **Build output directory** to `/` (root).
3. Cloudflare Pages automatically serves static assets and mounts `functions/api/hansen.js` at `/api/hansen`.
4. Optionally attach a custom domain under **Custom domains** in the Pages project settings.

## Limitations

Spectral canopy loss (`dNDVI` / `dNBR`) detects drops in greenness or moisture and does not by itself prove permanent deforestation. Wildfires, crop harvests, and dry-season deciduous leaf-fall can produce similar signals. Always verify findings with field evidence or higher-resolution reference imagery.
