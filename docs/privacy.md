# Privacy and Local Storage

Deforestation Scanner does not require accounts, login credentials, or a backend database. Satellite raster processing runs locally inside your browser using a Web Worker.

## What Runs Locally in Your Browser

- Downloading only the intersecting GeoTIFF byte-range windows for the bounding box you select.
- SCL cloud masking, median compositing, NDVI/NBR/NDWI calculation, canopy loss detection, morphological filtering, and connected-patch labeling.
- Rule-based confidence classification (`Low`, `Moderate`, `High`) and temporal persistence/recovery checks.
- Strict and buffered accuracy comparison against streamed Hansen GFC `lossyear` windows.
- Rendering map overlays, swipe comparisons, printable PDF reports (`window.print()`), and generating PNG, CSV, GeoJSON, and Markdown downloads via local `Blob` objects.

## External Services That Receive Requests

The application has no custom storage backend, so analysis inputs are sent directly only to the external endpoints needed to fetch data:

- **AWS Earth Search (Element 84):** receives your selected bounding-box coordinates, year/month range, and cloud-cover filter for Sentinel-2 L2A STAC search and direct COG byte-range downloads.
- **Cloudflare Pages Function (`/api/hansen`) and Google Cloud Public Datasets:** when **Verify vs. Hansen** is enabled, the function receives only whitelisted 10x10-degree Hansen tile filenames (derived from your bounding box) and HTTP `Range` headers. Upstream bytes are streamed through without buffering or application-level logging. Valid `200`/`206` tile chunks may be cached at the CDN edge (`Cache-Control: public, max-age=86400`); errors are never cached (`no-store`).
- **Photon (Komoot) and Open-Meteo Geocoding:** receive free-text place names only when you run a search in the **Place or coordinate search** input. Coordinate inputs (`lat, lon` or map URLs) are parsed locally without calling either geocoder.
- **Basemap and CDN providers (Esri, OpenStreetMap, jsDelivr, unpkg, Google Fonts):** receive standard browser requests (IP address, map tile coordinates `z/x/y`, and asset URLs) when loading libraries or viewing maps.
- **Cloudflare Web Analytics:** the site includes a cookieless Cloudflare Web Analytics beacon for aggregate page-view counts.

## What Is Stored Locally (IndexedDB)

To avoid re-downloading identical Sentinel-2 composites across page reloads, `js/idb-cache.js` stores finished annual composites in your browser's IndexedDB database:

When you enable verification, this browser also keeps up to three successful Hansen reference grids (up to 4 MiB each) in deforestation-scanner-hansen. Keys include area coordinates, grid geometry, dataset version and comparison years. Both caches operate even with scan history off. Clear site data to remove both.

- **Database / store:** `deforestation-scanner-cache` / `composites`
- **Cache key:** schema version (`v1`), rounded bounding box (5 decimal places), year, start/end months, max cloud %, and resolution.
- **Contents:** finished RGB (`uint8`) and spectral index (`NDVI`, `NBR`, `NDWI`, `validMask`) typed arrays plus scene acquisition metadata.
- **Retention limit:** strict LRU cap of **6 composites** per browser origin. Older entries and entries from older schema versions are deleted automatically.
- **Failure behavior:** every IndexedDB call is wrapped in safe `try/catch` fallbacks. In private browsing windows, restricted storage modes, or quota errors, caching silently falls back to the in-memory LRU cache with no user-facing error.
- **Clearing cached data:** clear site data/storage for `deforestation-scanner.tech` in your browser settings at any time to delete all cached composites immediately.

## Data Not Collected

Deforestation Scanner does not store personal information, field notes, downloaded reports, or scan histories on any project server. Field notes stay strictly in the current browser tab until you export them.

## Saved areas, history and sharing

Saving an area writes coordinates and scan settings to local storage on this browser. History is off by default. Turning it on stores up to 12 recent summaries including area boundaries, dates, settings and estimated loss. Turning it off stops new entries. Remove individual records under My scans or clear site data to remove all entries. Other users of the same browser profile may see them.

Shared links include the area and settings in the URL fragment. They omit notes and report files. Anyone with a link can see the coordinates. Opening a link loads the location on the map, which requests tiles from the basemap service. Running the analysis is a separate action.
