# Methodology

Deforestation Scanner estimates multi-spectral **canopy loss** directly in a browser Web Worker by comparing two seasonal Sentinel-2 L2A median composites (baseline year vs. target year). All thresholds, indices, and validation steps are deterministic and rule-based.

## 1. Imagery Acquisition and Pre-Flight

- **Catalog:** AWS Earth Search STAC API (`sentinel-2-l2a` collection).
- **Parallel pre-flight:** Before reading any GeoTIFF pixels, the worker queries scene availability across all requested years in parallel. If the baseline or target year has zero scenes, the run aborts immediately. Missing intermediate years in Annual Timeline mode are skipped with a warning.
- **Cloud-filter relaxation:** Queries filter by `eo:cloud_cover <= maxCloud` sorted clearest-first. If zero scenes match and `maxCloud < 50`, the query retries once with `eo:cloud_cover <= 50` and records the relaxation in Analysis Information.
- **Scene selection:** Up to 2 clearest scenes per MGRS tile at `10 m` resolution, or up to 3 at `20 m` / `40 m`. Same-day adjacent tiles are mosaicked before computing the temporal median.
- **BOA offset handling:** Element 84 `sentinel-cogs` scenes are checked with `resolveItemOffsetZeroed()` so already-shifted baseline scenes never have the `-0.1` (`-1000 DN`) offset subtracted twice.

## 2. Display Imagery vs. Spectral Cloud Masking

- **True-color display:** Read directly from unmodified `assets.visual` (`TCI.tif`, 3-band `uint8`) with no gamma correction, percentile stretch, or Scene Classification Layer (SCL) holes. Only `(0, 0, 0)` swath nodata pixels are ignored.
- **Cloud masking for indices:** Spectral bands (`green` B03, `red` B04, `nir` B08, `swir22` B12) are masked per pixel with `scl`, excluding `BAD_SCL` classes `[0, 1, 3, 6, 8, 9, 10, 11]` (no-data, saturated/defective, cloud shadow, water, medium/high cloud probability, cirrus, and snow/ice).

## 3. Spectral Indices and No-Data Handling

After taking the pixel-wise median across valid solar days, normalized difference ratios are computed using `safeNormalizedDiff(a, b)`:

- `NDVI = (NIR - Red) / (NIR + Red)`
- `NBR = (NIR - SWIR22) / (NIR + SWIR22)`
- `NDWI = (Green - NIR) / (Green + NIR)`

If either input band is non-finite or `|a + b| < 1e-6`, the helper returns `0.0` instead of `NaN` or `Infinity`. Pixels without finite `NIR` and `Red` are marked `validMask = 0` and excluded from canopy loss detection.

## 4. Canopy Loss Detection

For pixels valid in both composites and non-water (`NDWI_base < 0.05` and `NDWI_target < 0.08`):

1. **Baseline canopy gate:** `NDVI_base > forestThresh` (default `0.50`) and `NBR_base > 0.18`.
2. **Primary spectral loss criteria:**
   - `NDVI_base - NDVI_target > minDrop` (default `0.22`)
   - `NBR_base - NBR_target > 0.65 * minDrop` (default `0.143`)
   - `NDVI_target < 0.40` and `NBR_target < 0.18`
3. **Morphological filtering:** `3x3` binary opening (removes isolated noise) followed by `2x2` binary closing (fills 1-pixel interior gaps), matching `scipy.ndimage` border semantics (`border_value = 0`).
4. **Patch labeling:** 4-connected components are counted and patches `>= 5.0 ha` are flagged as major clearings.
5. **Biomass CO2 estimate:** `loss_ha * biomass_t_ha * 0.47 * 3.67` (defaults to `200 t/ha` aboveground biomass; illustrative carbon equivalent if clearing represents permanent biomass removal).

If every pixel is masked or zero canopy meets baseline criteria, counts, percentages, and carbon estimates cleanly return `0` with no `NaN` values.

## 5. Rule-Based Confidence Tiers and Temporal Persistence

Every detected loss pixel is assigned to exactly one mutually exclusive evidence tier summing to `100%` of detected canopy loss. These are **rule-based spectral and temporal tiers, not calibrated probabilities**.

Let `minDrop` be the configured `dNDVI` threshold (default `0.22`):

- **Low:** `dNDVI` drop without strong `dNBR` agreement (`dNBR <= 0.90 * minDrop`), OR in Annual Timeline mode shows vegetation recovery in a subsequent valid year (`loss === 0` or `dNDVI < 0.5 * minDrop`).
- **Moderate:** Multi-index agreement (`dNDVI > minDrop` and `dNBR > 0.90 * minDrop`) without meeting High criteria or showing recovery.
- **High:** Elevated multi-index spectral drop (`dNDVI > 1.40 * minDrop` and `dNBR > 1.15 * minDrop`), OR multi-index loss persisting across consecutive calendar years (`year_t - year_{t-1} === 1`) without recovery when Annual Timeline mode is enabled.

If an intermediate timeline year is skipped due to clouds, the gap does not count as consecutive-year persistence. When Hansen validation is available, **Reference-agreed hectares** (overlap with strict Hansen loss) are reported separately and never added to tier totals.

## 6. Hansen GFC Validation Math

When enabled and within reference dataset coverage, intersecting `lossyear` windows are aligned to the Sentinel-2 UTM grid via nearest-neighbor reprojection:

- **Strict window:** Hansen `lossyear` in `[y1 + 1, y2]`, exact pixel-to-pixel comparison.
- **Buffered tolerance (+/-1 pixel, +/-1 year):**
  - Buffered Precision checks predicted loss against 3x3-dilated Hansen loss in `[y1 - 1, y2 + 1]`.
  - Buffered Recall checks strict Hansen loss in `[y1 + 1, y2]` against 3x3-dilated predicted loss, so future-year clearings (such as 2025 inside a 2024 scan) do not penalize recall or F1.
- **Metrics:** Precision `TP / (TP + FP)`, Recall `TP / (TP + FN)`, F1 `2 * P * R / (P + R)`, and IoU `TP / (TP + FP + FN)`.

## 7. Optical Satellite Limitations

Spectral canopy loss detects declines in greenness and moisture, not permanent land-use conversion by itself. Wildfires, prescribed burns, dry-season deciduous leaf-fall, crop harvesting, plantation rotation, and residual cloud shadows can mimic clearing. Hansen GFC is an annual 30 m Landsat-derived product, so spatial boundary differences and acquisition-timing lags relative to 10/20/40 m Sentinel-2 composites are expected. Always verify significant findings with field evidence or higher-resolution imagery.
