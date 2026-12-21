# Data Sources and Attribution

Deforestation Scanner combines open Earth observation archives, a lightweight reference-data proxy, and standard web mapping and geocoding services.

## Satellite Imagery

- **Sentinel-2 Level-2A (Surface Reflectance)**
  - Provider: European Space Agency (ESA) / Copernicus Programme.
  - Access endpoint: AWS Earth Search STAC API (`https://earth-search.aws.element84.com/v1/search`, collection `sentinel-2-l2a`) backed by Element 84 Cloud Optimized GeoTIFFs (`sentinel-cogs` on AWS Open Data).
  - Archive coverage: 2017 to present (global land surface, 10 m and 20 m native bands).
  - Assets read: `visual` (true-color display `TCI.tif`), `green` (B03), `red` (B04), `nir` (B08), `swir22` (B12), and `scl` (Scene Classification Layer).
  - License / terms: Copernicus Sentinel Data open, free, and full access policy. Attribution: "Contains modified Copernicus Sentinel data."

## Reference Validation Dataset

- **Hansen Global Forest Change (GFC)**
  - Version preferred: `GFC-2025-v1.13` (coverage 2000 to 2025), with automatic fallback to `GFC-2024-v1.12` and `GFC-2023-v1.11`.
  - Authors: Hansen, M. C., Potapov, P. V., Moore, R., et al. (University of Maryland GLAD / Google Earth Engine).
  - Source URL: `https://storage.googleapis.com/earthenginepartners-hansen/` (proxied via `/api/hansen` Cloudflare Pages Function for CORS-safe byte-range streaming).
  - Layer used: `lossyear` (annual Landsat 30 m forest loss year encoded as `1..25` for `2001..2025`).
  - License / attribution: Creative Commons Attribution 4.0 International (CC BY 4.0). Source portal: `https://glad.earthengine.app/view/global-forest-change`.

## Globe and Case Study Imagery

The region selector illustrates location only. Its textures are separate from the imagery used in a scan.

- [NASA Earth Observatory, Blue Marble: Next Generation](https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/), July 2004. Produced by Reto Stöckli, NASA Goddard Space Flight Center. [4096 px derivative and processing notes](https://github.com/MaxwellLee/physics-lab/blob/main/assets/textures/SOURCES.md).
- [Cloud texture](https://github.com/mrdoob/three.js/blob/r173/examples/textures/planets/earth_clouds_1024.png) from three.js r173. See the [license](../assets/three-LICENSE.txt).

- **Hasdeo Arand (PEKB Coal Mine) Reference Comparison**
  - Published PlanetScope before/after frame pair (2016 vs. 2025) referenced from `https://sgveeravalli.com/blog/2025/hasdeoarand/`.

## Basemaps

- **Esri World Imagery** (`https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}`): Attribution "Tiles (c) Esri".
- **Esri World Boundaries and Places** (`Reference/World_Boundaries_and_Places`): Attribution "Labels (c) Esri".
- **OpenStreetMap Streets** (`https://tile.openstreetmap.org/{z}/{x}/{y}.png`): Attribution "(c) OpenStreetMap contributors".

## Geocoding Providers

- **Primary:** Photon by Komoot (`https://photon.komoot.io/api/`), powered by OpenStreetMap data.
- **Fallback:** Open-Meteo Geocoding API (`https://geocoding-api.open-meteo.com/v1/search`).

## Client-Side Libraries

- `geotiff@3.0.5` (via jsDelivr CDN) for HTTP Range GeoTIFF reads inside the Web Worker.
- `leaflet@1.9.4` and `leaflet-draw@1.0.4` (via unpkg CDN) for AOI drawing and interactive raster overlays.
- `chart.js@4.4.4` (via jsDelivr CDN) for Annual Progression plots.
- `Inter`, `Instrument Serif` and `IBM Plex Mono` (via Google Fonts).
