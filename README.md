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

- **Static frontend (Cloudflare Pages):** `index.html`, `styles.css`, and `app.js` run directly from the repository root with Leaflet map drawing, before/after swipe comparisons, an Analysis Information metadata panel, Chart.js annual timelines, and client-side Blob exports (PNG, CSV, GeoJSON with top-level `metadata`, and Markdown).
- **Local Web Worker processing (`js/worker.js`):** All satellite I/O and raster math run off the main thread using `geotiff@3.0.5` HTTP Range Requests. Only the intersecting bounding-box windows are fetched.
  - **Cancellation and memory cleanup:** An `AbortController` propagates cancel clicks to in-flight STAC, Sentinel-2 COG, and Hansen requests without reloading the page. Temporary typed arrays are released and GeoTIFF handles are closed after compositing, with proactive LRU cache eviction before new raster allocations.
  - **Worker crash and OOM recovery:** If the Web Worker encounters a memory error or terminates unexpectedly in Standard mode, the UI offers a one-click option to retry in Constrained (`40 m`) mode.
- **Sentinel-2 Earth Search STAC (`sentinel-2-l2a`):**
  - Unmodified `assets.visual` (`TCI.tif`) imagery is used for natural true-color display with no artificial stretch, gamma curve, or SCL holes.
  - Spectral bands (`green`, `red`, `nir`, `swir22`) and `scl` (masking `BAD_SCL` classes `[0, 1, 3, 6, 8, 9, 10, 11]`) drive median compositing, `NDVI`, `NBR`, `NDWI`, canopy loss thresholds, and morphological filtering (3x3 opening and 2x2 closing).
  - Runs a parallel STAC pre-flight across all requested years before downloading any GeoTIFF pixels, automatically relaxing tile cloud filters up to 50% when needed, failing fast if start or end years are unavailable, and skipping missing intermediate timeline years with a warning.
  - Loads scenes with a bounded parallel concurrency pool (`3` scenes in parallel on standard devices, `1` on constrained devices) plus an LRU composite cache (`4` composites standard, `2` constrained).
  - Returns full acquisition metadata for every run: baseline and target years, month range, resolution, scenes discovered vs. selected, acquisition dates, average cloud cover %, MGRS tile IDs, cloud-masking and relaxation status, and exact Hansen dataset version used.
- **Hansen GFC byte-range proxy (`functions/api/hansen.js`):** A lightweight, hardened Cloudflare Pages Function at `/api/hansen?file=<filename>` that:
  - Whitelists only official `Hansen_GFC-20xx-v1.x_(lossyear|treecover2000)_*.tif` filenames.
  - Restricts `Access-Control-Allow-Origin` dynamically (with `Vary: Origin`) to `https://deforestation-scanner.tech`, `https://www.deforestation-scanner.tech`, `https://deforestation-scanner.pages.dev`, `https://*.deforestation-scanner.pages.dev` preview deployments, and `http://127.0.0.1:*` / `http://localhost:*`.
  - Validates `Range` headers strictly against `^bytes=\d+-\d*$` (returning `400` on invalid syntax or reversed ranges).
  - Enforces a 15-second upstream fetch timeout (`AbortSignal.timeout(15000)`).
  - Streams upstream byte-range responses from Google Cloud Public Datasets (`GFC-2025-v1.13`, fallback `GFC-2024-v1.12` and `GFC-2023-v1.11`) without server-side buffering, applying `Cache-Control: public, max-age=86400` only to `200`/`206` responses and `no-store` to errors.
  - Pairs with `BlockedSource` coalescing (`128 KB` blocks; cache size `256` standard, `32` constrained) to compute Strict and Buffered Precision, Recall, F1, and IoU scores. Buffered Recall compares strict Hansen `[y1+1, y2]` loss against a 3x3-dilated prediction so scans are not penalized for future-year clearings.
- **Geocoding:** Browser-side place search queries Photon (Komoot) with Open-Meteo Geocoding fallback.

## External Services and Data Sent

No personal data or analysis outputs are stored on a project backend. Depending on what you run, the browser sends:

- **AWS Earth Search (Element 84):** selected bounding-box coordinates, date window, and cloud filter for Sentinel-2 L2A STAC search and COG byte-range reads.
- **Cloudflare Pages Function (`/api/hansen`) and Google Cloud Public Datasets:** when Hansen validation is checked, the 10x10-degree Hansen tile filename(s) derived from your bounding box and HTTP byte-range headers.
- **Photon (Komoot) / Open-Meteo Geocoding:** place-name query text only when you use the location search box.

## Adaptive Device Limits

On page load, `detectDeviceProfile()` synchronously reads `navigator.deviceMemory`, `navigator.hardwareConcurrency`, mobile/touch signals (`navigator.userAgentData?.mobile` or coarse pointer with narrow viewport), and `navigator.connection?.saveData`. This check takes under 1 ms with no network calls or benchmarks.

- **Standard mode (unrestricted):** Desktop devices with `deviceMemory >= 8` GB (or desktop browsers such as Safari and Firefox where `deviceMemory` is unavailable and `hardwareConcurrency > 4`). Runs with no extra caps and hides the notice banner. Area limits are 150 km2 at 10 m, 500 km2 at 20 m, and 900 km2 at 40 m (annual timeline at 10 m is limited to 75 km2).
- **Constrained mode (light mode):** Mobile devices, Save-Data sessions, `deviceMemory <= 4` GB, or `hardwareConcurrency <= 4`. Locks resolution to `40 m/px`, caps scan area at `200 km2` (allowing all built-in presets, including Chandrapur at `166.7 km2`), caps annual timeline spans at `3` years, sets scene concurrency to `1`, shrinks the Hansen `BlockedSource` cache to `32` blocks, and limits composite cache entries to `2`. Displays an understated notice banner with an optional `Unlock full limits` link for advanced users.

## Built-in Presets

| Preset | Area (approx.) | Default Window |
| --- | --- | --- |
| Hasdeo Arand PEKB Mine, India | 46.9 km2 | 2017 to 2024 (OCT-DEC) |
| Rondônia: Amazon Arc, Brazil | 120.9 km2 | 2017 to 2024 (JAN-DEC) |
| East Kalimantan: Borneo, Indonesia | 123.1 km2 | 2017 to 2024 (JAN-DEC) |
| Chandrapur: Tadoba Buffer, India | 166.7 km2 | 2017 to 2024 (OCT-DEC) |

## Project Structure

- `index.html`, `styles.css`, `app.js`: Main UI, Leaflet map, cancellation and worker recovery, Analysis Information panel, Adaptive Device Limits, and download handlers.
- `js/worker.js`: Web Worker for abortable STAC pre-flight, parallel COG loading, handle/memory cleanup, composite building, canopy loss detection, acquisition metadata, and Hansen GFC validation.
- `js/geo.js`: Pure-JS WGS84/UTM projection math, area calculation, coordinate parsing, and parameter validation (`CONSTRAINED_MAX_AREA_KM2 = 200`).
- `js/exports.js`: Client-side GeoJSON polygonization (with top-level `metadata`), CSV telemetry, and Markdown report generators including Analysis Information.
- `functions/api/hansen.js`: Hardened Cloudflare Pages Function streaming byte-range proxy for `/api/hansen`.
- `.nojekyll`: Disables Jekyll processing for static hosting.
- Legacy files (`server.py`, `analysis.py`, `exports.py`, `test_analysis.py`, `Dockerfile`, `requirements.txt`): Retained in the repo from the earlier Python/FastAPI backend and no longer used in production.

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
