/* Web Worker: AWS Earth Search Sentinel-2 L2A STAC + geotiff.js composite + canopy loss detection */
"use strict";

importScripts("https://cdn.jsdelivr.net/npm/geotiff@3.0.5/dist-browser/geotiff.js");
importScripts("./geo.js?v=21");
importScripts("./confidence.js?v=21");
importScripts("./idb-cache.js?v=21");

const STAC_SEARCH_URL = "https://earth-search.aws.element84.com/v1/search";
const BAD_SCL = new Uint8Array(256);
for (const code of [0, 1, 3, 6, 8, 9, 10, 11]) {
  BAD_SCL[code] = 1;
}

const SPEC_BANDS = ["green", "red", "nir", "swir22"];
const HANSEN_VERSIONS = ["GFC-2025-v1.13", "GFC-2024-v1.12", "GFC-2023-v1.11"];
const DEFAULT_COMPOSITE_CACHE_LIMIT = 4;
const DEFAULT_SCENE_CONCURRENCY = 3;
const DEFAULT_HANSEN_CACHE_SIZE = 256;
const MONTH_LABELS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
let compositeCacheLimit = DEFAULT_COMPOSITE_CACHE_LIMIT;
const compositeCache = new Map();
const idbCompositeCache = IdbCacheUtils.createCompositeIdbCache({ maxEntries: 6 });
// Keep validation data separate so that it never evicts Sentinel imagery.
const referenceCache = IdbCacheUtils.createCompositeIdbCache({
  dbName: "deforestation-scanner-hansen", maxEntries: 3
});
const referenceMemory = new Map();
const MAX_REFERENCE_BYTES = 4 * 1024 * 1024;
let activeAbortController = null;
let activeWorkerRequestId = null;

function makeAbortError(message = "Analysis cancelled by user.") {
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function isAbortError(err, signal) {
  return Boolean(signal?.aborted || err?.name === "AbortError");
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw makeAbortError();
}

function combineSignals(sigA, sigB) {
  if (!sigA) return { signal: sigB, cleanup: () => {} };
  if (!sigB) return { signal: sigA, cleanup: () => {} };
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (sigA.aborted || sigB.aborted) {
    ctrl.abort();
    return { signal: ctrl.signal, cleanup: () => {} };
  }
  sigA.addEventListener("abort", onAbort, { once: true });
  sigB.addEventListener("abort", onAbort, { once: true });
  return {
    signal: ctrl.signal,
    cleanup: () => {
      sigA.removeEventListener("abort", onAbort);
      sigB.removeEventListener("abort", onAbort);
    },
  };
}

function abortableDelay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(makeAbortError());
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(makeAbortError());
    }
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
  });
}

function closeGeoTiff(tiff) {
  if (tiff && typeof tiff.close === "function") {
    try {
      tiff.close();
    } catch {
      // Ignore close errors on already-released handles
    }
  }
}

function ensureCacheRoom(key) {
  if (compositeCache.has(key)) return;
  while (compositeCache.size >= compositeCacheLimit) {
    const oldestKey = compositeCache.keys().next().value;
    compositeCache.delete(oldestKey);
  }
}

function postProgress(requestId, message) {
  self.postMessage({ type: "progress", requestId, message });
}

function getCacheKey(bbox, year, m1, m2, maxCloud, res) {
  return [
    `v${IdbCacheUtils.CACHE_SCHEMA_VERSION}`,
    bbox.map((v) => v.toFixed(5)).join(","),
    year,
    m1,
    m2,
    maxCloud,
    res,
  ].join("|");
}

async function cacheGetWithIdb(key) {
  const mem = cacheGet(key);
  if (mem) return mem;
  const persisted = await idbCompositeCache.get(key);
  if (persisted && persisted.rgbU8 && persisted.ndvi && persisted.nbr && persisted.validMask) {
    ensureCacheRoom(key);
    cacheSet(key, persisted);
    return persisted;
  }
  return null;
}

function cacheGet(key) {
  if (!compositeCache.has(key)) return null;
  const val = compositeCache.get(key);
  // Refresh LRU recency
  compositeCache.delete(key);
  compositeCache.set(key, val);
  return val;
}

function cacheSet(key, val) {
  if (compositeCache.has(key)) compositeCache.delete(key);
  compositeCache.set(key, val);
  while (compositeCache.size > compositeCacheLimit) {
    const oldestKey = compositeCache.keys().next().value;
    compositeCache.delete(oldestKey);
  }
}

function tileKeyForItem(item) {
  const p = item.properties || {};
  if (p["grid:code"]) return p["grid:code"];
  if (p["mgrs:utm_zone"] && p["mgrs:latitude_band"] && p["mgrs:grid_square"]) {
    return `MGRS-${p["mgrs:utm_zone"]}${p["mgrs:latitude_band"]}${p["mgrs:grid_square"]}`;
  }
  return p["s2:mgrs_tile"] || "default";
}

function getRawScaleOffset(asset, item) {
  const rb = asset?.["raster:bands"]?.[0];
  const scale = typeof rb?.scale === "number" ? rb.scale : 0.0001;
  let offset = typeof rb?.offset === "number" ? rb.offset : null;
  if (offset === null) {
    const p = item.properties || {};
    if (p["earthsearch:boa_offset_applied"] === true) {
      offset = 0.0;
    } else if (typeof p.datetime === "string" && p.datetime.slice(0, 10) >= "2022-01-25") {
      offset = -0.1;
    } else {
      offset = 0.0;
    }
  }
  return { scale, offset };
}

function percentileFromSorted(sorted, len, p) {
  if (len === 0) return NaN;
  const idx = (len - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.min(len - 1, Math.ceil(idx));
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

// Element 84's sentinel-cogs bucket already removes the +1000 BOA offset from COG pixels,
// even when STAC raster:bands[0].offset still reports -0.1 (and occasionally when
// earthsearch:boa_offset_applied is false, e.g. S2C_44QPL_20241210_1_L2A).
// Detect already-shifted scenes once per item so we never double-subtract -0.1.
function resolveItemOffsetZeroed(item, sclE, redE, nirE, grid, sameCrs, targetUtm, itemUtm, res) {
  if (item.properties?.["earthsearch:boa_offset_applied"] === true) {
    return true;
  }
  if (!(redE.offset < 0)) {
    return false;
  }
  const stepY = Math.max(1, Math.floor(grid.height / 40));
  const stepX = Math.max(1, Math.floor(grid.width / 40));
  const redSamples = [];
  for (let gy = 0; gy < grid.height; gy += stepY) {
    const utmY = grid.maxY - (gy + 0.5) * res;
    for (let gx = 0; gx < grid.width; gx += stepX) {
      const utmX = grid.minX + (gx + 0.5) * res;
      let sx = utmX;
      let sy = utmY;
      if (!sameCrs) {
        const [lat, lon] = GeoUtils.utmToLatLon(utmX, utmY, targetUtm.zone, targetUtm.isNorth);
        [sx, sy] = GeoUtils.latLonToUtm(lat, lon, itemUtm.zone, itemUtm.isNorth);
      }
      const sclVal = sampleNearest(
        sclE.data, sclE.win,
        (sx - sclE.info.bbox[0]) / sclE.info.resX,
        (sclE.info.bbox[3] - sy) / sclE.info.resY
      );
      if (sclVal < 0 || sclVal > 255 || BAD_SCL[sclVal]) continue;
      const b04 = sampleBilinearNoZeroBleed(
        redE.data, redE.win,
        (sx - redE.info.bbox[0]) / redE.info.resX,
        (redE.info.bbox[3] - sy) / redE.info.resY
      );
      const b08 = sampleBilinearNoZeroBleed(
        nirE.data, nirE.win,
        (sx - nirE.info.bbox[0]) / nirE.info.resX,
        (nirE.info.bbox[3] - sy) / nirE.info.resY
      );
      if (!(b04 > 0 && b08 > 0)) continue;
      redSamples.push(b04);
    }
  }
  if (redSamples.length < 20) return false;
  redSamples.sort((a, b) => a - b);
  const redP5 = percentileFromSorted(redSamples, redSamples.length, 0.05);
  // Genuine un-shifted PB04+ scenes carry a +1000 DN offset, so valid p5 stays >= ~1000.
  return redP5 < 950;
}

function getItemEpsg(item) {
  const epsg = item?.properties?.["proj:epsg"];
  if (typeof epsg === "number") return `EPSG:${epsg}`;
  if (typeof epsg === "string") return epsg.startsWith("EPSG:") ? epsg : `EPSG:${epsg}`;
  return null;
}

async function searchStacItems(bbox, year, m1, m2, maxCloud, signal) {
  const lastDay = GeoUtils.lastDayOfMonth(year, m2);
  const startDt = `${year}-${String(m1).padStart(2, "0")}-01T00:00:00Z`;
  const endDt = `${year}-${String(m2).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}T23:59:59Z`;

  const baseBody = {
    collections: ["sentinel-2-l2a"],
    bbox,
    datetime: `${startDt}/${endDt}`,
    query: {
      "eo:cloud_cover": { lte: maxCloud },
    },
    sortby: [{ field: "properties.eo:cloud_cover", direction: "asc" }],
    limit: 100,
  };

  let allFeatures = [];
  let url = STAC_SEARCH_URL;
  let body = baseBody;

  for (let page = 0; page < 3; page++) {
    throwIfAborted(signal);
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
    if (!resp.ok) {
      throw new Error(`STAC catalog returned HTTP ${resp.status} for ${year}.`);
    }
    const data = await resp.json();
    const features = Array.isArray(data.features) ? data.features : [];
    allFeatures = allFeatures.concat(features);

    const nextLink = Array.isArray(data.links)
      ? data.links.find((l) => l.rel === "next" && l.href)
      : null;
    if (!nextLink || features.length < 100) break;
    if (nextLink.method === "POST" && nextLink.body) {
      url = nextLink.href;
      body = nextLink.body;
    } else {
      break;
    }
  }
  return allFeatures;
}

function createDiagnosticClient(url, stepLabel, runSignal) {
  const client = {
    url,
    lastError: null,
    async request({ headers, signal } = {}) {
      const hdrs = headers ? { ...headers } : {};
      const range = hdrs.Range || hdrs.range || "";
      const rangeNote = range ? ` [Range: ${range}]` : "";
      const maxAttempts = 2;

      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        throwIfAborted(runSignal);
        const combined = combineSignals(runSignal, signal);
        let resp;
        try {
          resp = await fetch(url, { headers: hdrs, signal: combined.signal });
        } catch (err) {
          combined.cleanup();
          if (isAbortError(err, runSignal)) {
            throw makeAbortError();
          }
          const msg = `${stepLabel}: network error (${err?.message || err}) on ${url}${rangeNote}`;
          client.lastError = msg;
          if (attempt < maxAttempts && !signal?.aborted) {
            await abortableDelay(350, runSignal);
            continue;
          }
          throw new Error(msg);
        }
        combined.cleanup();

        if (resp.status >= 200 && resp.status <= 299) {
          return {
            ok: true,
            status: resp.status,
            getHeader: (name) => resp.headers.get(name) || undefined,
            getData: () => resp.arrayBuffer(),
          };
        }

        const msg = `${stepLabel}: HTTP ${resp.status} ${resp.statusText || "Error"} on ${url}${rangeNote}`;
        client.lastError = msg;
        const retryable = resp.status === 429 || resp.status >= 500;
        if (retryable && attempt < maxAttempts && !signal?.aborted && !runSignal?.aborted) {
          await abortableDelay(350, runSignal);
          continue;
        }
        return {
          ok: false,
          status: resp.status,
          getHeader: (name) => resp.headers.get(name) || undefined,
          getData: () => resp.arrayBuffer(),
        };
      }
    },
  };
  return client;
}

function formatTiffError(stepLabel, url, client, err, signal) {
  if (isAbortError(err, signal)) return makeAbortError();
  if (client?.lastError) return new Error(client.lastError);
  const msg = String(err?.message || err || "Unknown GeoTIFF error");
  if (msg.includes(url)) return new Error(msg);
  return new Error(`${stepLabel}: ${msg} on ${url}`);
}

async function openBestOverview(url, targetRes, stepLabel, signal) {
  // Sentinel-2 COGs are already internally tiled (1024x1024), so omit BlockedSource
  // to avoid cache eviction / AggregateError masking while preserving exact HTTP errors.
  const label = stepLabel || "Sentinel-2 COG read";
  const client = createDiagnosticClient(url, label, signal);
  let tiff, count, fullImg, bestImg;
  try {
    tiff = await GeoTIFF.fromCustomClient(client, { allowFullFile: false });
    count = await tiff.getImageCount();
    fullImg = await tiff.getImage(0);
    const fullBbox = fullImg.getBoundingBox(); // [minX, minY, maxX, maxY]
    const spanX = fullBbox[2] - fullBbox[0];
    const spanY = fullBbox[3] - fullBbox[1];

    bestImg = fullImg;
    let bestResX = Math.abs(spanX / fullImg.getWidth());

    // Select the coarsest overview whose native resolution is still <= targetRes * 1.05
    for (let i = 1; i < count; i++) {
      throwIfAborted(signal);
      const img = await tiff.getImage(i);
      const rx = Math.abs(spanX / img.getWidth());
      const ry = Math.abs(spanY / img.getHeight());
      if (rx <= targetRes * 1.05 && ry <= targetRes * 1.05 && rx >= bestResX) {
        bestImg = img;
        bestResX = rx;
      }
    }
    const imgW = bestImg.getWidth();
    const imgH = bestImg.getHeight();
    return {
      tiff,
      image: bestImg,
      client,
      url,
      stepLabel: label,
      bbox: fullBbox,
      width: imgW,
      height: imgH,
      resX: spanX / imgW,
      resY: spanY / imgH,
    };
  } catch (err) {
    closeGeoTiff(tiff);
    throw formatTiffError(label, url, client, err, signal);
  }
}

// Compute the source pixel window covering target grid bbox, returning null if disjoint
function computeSourceWindow(srcInfo, queryBounds) {
  const [sMinX, sMinY, sMaxX, sMaxY] = srcInfo.bbox;
  const [qMinX, qMinY, qMaxX, qMaxY] = queryBounds;

  if (qMaxX <= sMinX || qMinX >= sMaxX || qMaxY <= sMinY || qMinY >= sMaxY) {
    return null;
  }

  // Pad by 1 pixel so bilinear interpolation at grid edges has valid neighbors
  const x0 = Math.max(0, Math.floor((qMinX - sMinX) / srcInfo.resX) - 1);
  const x1 = Math.min(srcInfo.width, Math.ceil((qMaxX - sMinX) / srcInfo.resX) + 1);
  const y0 = Math.max(0, Math.floor((sMaxY - qMaxY) / srcInfo.resY) - 1);
  const y1 = Math.min(srcInfo.height, Math.ceil((sMaxY - qMinY) / srcInfo.resY) + 1);

  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1, winW: x1 - x0, winH: y1 - y0 };
}

function sampleNearest(data, win, srcX, srcY) {
  const ix = Math.floor(srcX) - win.x0;
  const iy = Math.floor(srcY) - win.y0;
  if (ix < 0 || ix >= win.winW || iy < 0 || iy >= win.winH) return 0;
  return data[iy * win.winW + ix];
}

function sampleBilinearNoZeroBleed(data, win, srcX, srcY) {
  const fx = srcX - 0.5 - win.x0;
  const fy = srcY - 0.5 - win.y0;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const dx = fx - x0;
  const dy = fy - y0;

  let sum = 0.0;
  let wSum = 0.0;
  for (let oy = 0; oy <= 1; oy++) {
    const yy = y0 + oy;
    if (yy < 0 || yy >= win.winH) continue;
    const wy = oy === 0 ? 1.0 - dy : dy;
    const rowOff = yy * win.winW;
    for (let ox = 0; ox <= 1; ox++) {
      const xx = x0 + ox;
      if (xx < 0 || xx >= win.winW) continue;
      const v = data[rowOff + xx];
      if (v > 0 && Number.isFinite(v)) {
        const w = wy * (ox === 0 ? 1.0 - dx : dx);
        sum += v * w;
        wSum += w;
      }
    }
  }
  return wSum > 0.0 ? sum / wSum : 0.0;
}

// Bilinear interpolation for 3-band uint8 TCI visual imagery, ignoring only (0,0,0) swath nodata.
function sampleRgbBilinear(visR, visG, visB, win, srcX, srcY) {
  const fx = srcX - 0.5 - win.x0;
  const fy = srcY - 0.5 - win.y0;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const dx = fx - x0;
  const dy = fy - y0;

  let sr = 0.0, sg = 0.0, sb = 0.0, wSum = 0.0;
  for (let oy = 0; oy <= 1; oy++) {
    const yy = y0 + oy;
    if (yy < 0 || yy >= win.winH) continue;
    const wy = oy === 0 ? 1.0 - dy : dy;
    const rowOff = yy * win.winW;
    for (let ox = 0; ox <= 1; ox++) {
      const xx = x0 + ox;
      if (xx < 0 || xx >= win.winW) continue;
      const p = rowOff + xx;
      const r = visR[p];
      const g = visG[p];
      const b = visB[p];
      if ((r | g | b) !== 0) {
        const w = wy * (ox === 0 ? 1.0 - dx : dx);
        sr += r * w;
        sg += g * w;
        sb += b * w;
        wSum += w;
      }
    }
  }
  if (wSum <= 0.0) return null;
  return [
    Math.min(255, Math.max(0, Math.round(sr / wSum))),
    Math.min(255, Math.max(0, Math.round(sg / wSum))),
    Math.min(255, Math.max(0, Math.round(sb / wSum))),
  ];
}

async function mapBands(assets, limit, read, signal, onBand) {
  const results = new Array(assets.length);
  let next = 0;
  let failed = false;
  async function consume() {
    while (!failed && next < assets.length) {
      throwIfAborted(signal);
      const index = next++;
      try {
        results[index] = await read(assets[index]);
        throwIfAborted(signal);
        onBand?.();
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(assets.length, limit)}, consume));
  return results;
}

async function readItemOntoGrid(item, grid, targetCrs, res, signal, bandLimit = 6, onBand) {
  throwIfAborted(signal);
  const targetUtm = GeoUtils.parseEpsgUtm(targetCrs);
  const itemCrs = getItemEpsg(item) || targetCrs;
  const sameCrs = itemCrs === targetCrs;
  const itemUtm = sameCrs ? targetUtm : GeoUtils.parseEpsgUtm(itemCrs);
  if (!itemUtm) {
    throw new Error(`Unsupported item CRS: ${itemCrs}`);
  }

  // Compute query bounds in item's native CRS
  let queryBounds;
  if (sameCrs) {
    queryBounds = [grid.minX, grid.minY, grid.maxX, grid.maxY];
  } else {
    const corners = [
      [grid.minX, grid.minY],
      [grid.maxX, grid.minY],
      [grid.minX, grid.maxY],
      [grid.maxX, grid.maxY],
    ];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [gx, gy] of corners) {
      const [lat, lon] = GeoUtils.utmToLatLon(gx, gy, targetUtm.zone, targetUtm.isNorth);
      const [ix, iy] = GeoUtils.latLonToUtm(lat, lon, itemUtm.zone, itemUtm.isNorth);
      if (ix < minX) minX = ix;
      if (ix > maxX) maxX = ix;
      if (iy < minY) minY = iy;
      if (iy > maxY) maxY = iy;
    }
    queryBounds = [minX, minY, maxX, maxY];
  }

  // Read unmodified 3-band uint8 TCI visual asset for display + green/red/nir/swir22/scl for detection
  const assetNames = ["visual", ...SPEC_BANDS, "scl"];
  const bandAssets = assetNames.map((name) => {
    const asset = item.assets?.[name];
    if (!asset?.href) {
      throw new Error(`Missing asset '${name}' in Sentinel-2 item ${item.id}.`);
    }
    return { name, asset };
  });

  // Queue band reads on constrained connections without dropping any bands.
  const loaded = await mapBands(bandAssets, bandLimit, async ({ name, asset }) => {
      const stepLabel = `Reading ${item.id} (${name})`;
      const info = await openBestOverview(asset.href, res, stepLabel, signal);
      try {
        const win = computeSourceWindow(info, queryBounds);
        if (!win) return { name, empty: true };
        if (name === "visual") {
          const rasters = await info.image.readRasters({
            window: [win.x0, win.y0, win.x1, win.y1],
            samples: [0, 1, 2],
            signal,
          });
          return {
            name,
            empty: false,
            info: { bbox: info.bbox, resX: info.resX, resY: info.resY },
            win,
            r: rasters[0],
            g: rasters[1],
            b: rasters[2],
          };
        }
        const rasters = await info.image.readRasters({
          window: [win.x0, win.y0, win.x1, win.y1],
          samples: [0],
          signal,
        });
        const data = rasters[0];
        const { scale, offset } = name === "scl"
          ? { scale: 1.0, offset: 0.0 }
          : getRawScaleOffset(asset, item);
        return {
          name,
          empty: false,
          info: { bbox: info.bbox, resX: info.resX, resY: info.resY },
          win,
          data,
          scale,
          offset,
        };
      } catch (err) {
        throw formatTiffError(stepLabel, asset.href, info.client, err, signal);
      } finally {
        closeGeoTiff(info.tiff);
        info.tiff = null;
        info.image = null;
      }
    }, signal, onBand);

  throwIfAborted(signal);

  const byName = {};
  for (const entry of loaded) {
    if (entry.empty) return null; // Item doesn't overlap AOI
    byName[entry.name] = entry;
  }

  const nPx = grid.width * grid.height;
  const out = {
    green: new Float32Array(nPx),
    red: new Float32Array(nPx),
    nir: new Float32Array(nPx),
    swir22: new Float32Array(nPx),
    // Unmodified uint8 TCI display bands + valid flag (0 only on swath nodata, NO SCL masking)
    visR: new Uint8Array(nPx),
    visG: new Uint8Array(nPx),
    visB: new Uint8Array(nPx),
    visValid: new Uint8Array(nPx),
  };
  for (const b of SPEC_BANDS) out[b].fill(NaN);

  const visE = byName.visual;
  const sclE = byName.scl;
  const greenE = byName.green;
  const redE = byName.red;
  const nirE = byName.nir;
  const swirE = byName.swir22;

  const offsetAlreadyZeroed = resolveItemOffsetZeroed(
    item, sclE, redE, nirE, grid, sameCrs, targetUtm, itemUtm, res
  );
  const b03Off = offsetAlreadyZeroed ? 0.0 : greenE.offset;
  const b04Off = offsetAlreadyZeroed ? 0.0 : redE.offset;
  const b08Off = offsetAlreadyZeroed ? 0.0 : nirE.offset;
  const b12Off = offsetAlreadyZeroed ? 0.0 : swirE.offset;

  for (let gy = 0; gy < grid.height; gy++) {
    const utmY = grid.maxY - (gy + 0.5) * res;
    const rowOff = gy * grid.width;

    for (let gx = 0; gx < grid.width; gx++) {
      const utmX = grid.minX + (gx + 0.5) * res;

      let sx = utmX;
      let sy = utmY;
      if (!sameCrs) {
        const [lat, lon] = GeoUtils.utmToLatLon(utmX, utmY, targetUtm.zone, targetUtm.isNorth);
        [sx, sy] = GeoUtils.latLonToUtm(lat, lon, itemUtm.zone, itemUtm.isNorth);
      }

      const idx = rowOff + gx;

      // 1. Display RGB from unmodified assets.visual (TCI.tif) with NO SCL masking
      const vX = (sx - visE.info.bbox[0]) / visE.info.resX;
      const vY = (visE.info.bbox[3] - sy) / visE.info.resY;
      const rgb = sampleRgbBilinear(visE.r, visE.g, visE.b, visE.win, vX, vY);
      if (rgb) {
        out.visR[idx] = rgb[0];
        out.visG[idx] = rgb[1];
        out.visB[idx] = rgb[2];
        out.visValid[idx] = 1;
      }

      // 2. Spectral indices strictly cloud-masked with SCL (nearest neighbor)
      const sclX = (sx - sclE.info.bbox[0]) / sclE.info.resX;
      const sclY = (sclE.info.bbox[3] - sy) / sclE.info.resY;
      const sclVal = sampleNearest(sclE.data, sclE.win, sclX, sclY);
      if (sclVal < 0 || sclVal > 255 || BAD_SCL[sclVal]) continue;

      const b04X = (sx - redE.info.bbox[0]) / redE.info.resX;
      const b04Y = (redE.info.bbox[3] - sy) / redE.info.resY;
      const b08X = (sx - nirE.info.bbox[0]) / nirE.info.resX;
      const b08Y = (nirE.info.bbox[3] - sy) / nirE.info.resY;

      // Check raw DN > 0 on B04 and B08 before applying scale/offset (B02 dropped since visual handles RGB)
      const rawB04 = sampleBilinearNoZeroBleed(redE.data, redE.win, b04X, b04Y);
      const rawB08 = sampleBilinearNoZeroBleed(nirE.data, nirE.win, b08X, b08Y);
      if (!(rawB04 > 0 && rawB08 > 0)) continue;

      const b03X = (sx - greenE.info.bbox[0]) / greenE.info.resX;
      const b03Y = (greenE.info.bbox[3] - sy) / greenE.info.resY;
      const b12X = (sx - swirE.info.bbox[0]) / swirE.info.resX;
      const b12Y = (swirE.info.bbox[3] - sy) / swirE.info.resY;
      const rawB03 = sampleBilinearNoZeroBleed(greenE.data, greenE.win, b03X, b03Y);
      const rawB12 = sampleBilinearNoZeroBleed(swirE.data, swirE.win, b12X, b12Y);

      out.green[idx] = rawB03 > 0 ? rawB03 * greenE.scale + b03Off : NaN;
      out.red[idx] = rawB04 * redE.scale + b04Off;
      out.nir[idx] = rawB08 * nirE.scale + b08Off;
      out.swir22[idx] = rawB12 > 0 ? rawB12 * swirE.scale + b12Off : NaN;
    }
  }

  // Release temporary COG raster buffers immediately after resampling onto the analysis grid
  byName.visual = byName.scl = byName.green = byName.red = byName.nir = byName.swir22 = null;
  loaded.length = 0;

  return out;
}

function medianOfSorted(arr, count) {
  if (count === 0) return NaN;
  if (count === 1) return arr[0];
  if (count === 2) return (arr[0] + arr[1]) * 0.5;
  // Simple insertion sort — count is tiny (usually <= 8 solar days)
  for (let i = 1; i < count; i++) {
    const v = arr[i];
    let j = i - 1;
    while (j >= 0 && arr[j] > v) {
      arr[j + 1] = arr[j];
      j--;
    }
    arr[j + 1] = v;
  }
  const mid = count >> 1;
  return count % 2 === 1 ? arr[mid] : (arr[mid - 1] + arr[mid]) * 0.5;
}

async function findStacItemsWithRelax(bbox, year, m1, m2, maxCloud, signal) {
  const mm1 = String(m1).padStart(2, "0");
  const mm2 = String(m2).padStart(2, "0");
  let items = await searchStacItems(bbox, year, m1, m2, maxCloud, signal);
  let effectiveCloud = maxCloud;
  let cloudNote = null;

  if (items.length === 0 && maxCloud < 50) {
    const relaxedCloud = 50;
    items = await searchStacItems(bbox, year, m1, m2, relaxedCloud, signal);
    if (items.length > 0) {
      effectiveCloud = relaxedCloud;
      cloudNote =
        `Cloud filter relaxed for ${year}: no Sentinel-2 scenes had <=${maxCloud}% tile cloud cover ` +
        `(months ${mm1}-${mm2}), so the search automatically expanded to <=${relaxedCloud}% ` +
        `(clouds are masked per pixel with SCL).`;
    }
  }

  return { year, items, effectiveCloud, cloudNote };
}

async function buildComposite(
  requestId, bbox, year, m1, m2, maxCloud, res,
  prefetched = null, sceneConcurrency = DEFAULT_SCENE_CONCURRENCY, signal = null,
  bandLimit = 6, reportFraction = () => {}
) {
  throwIfAborted(signal);
  const key = getCacheKey(bbox, year, m1, m2, maxCloud, res);
  // A supplied scene list means preflight already checked persistent storage.
  // On a preflight hit, recheck cache in case a long timeline evicted the year.
  const cached = prefetched ? cacheGet(key) : await cacheGetWithIdb(key);
  throwIfAborted(signal);
  if (cached) {
    postProgress(requestId, `Using cached Sentinel-2 L2A composite for ${year}...`);
    return cached;
  }

  const mm1 = String(m1).padStart(2, "0");
  const mm2 = String(m2).padStart(2, "0");
  let searchRes = prefetched;
  if (!searchRes) {
    postProgress(requestId, `Searching AWS Earth Search STAC for ${year} Sentinel-2 L2A scenes...`);
    searchRes = await findStacItemsWithRelax(bbox, year, m1, m2, maxCloud, signal);
  }
  const allItems = searchRes.items;
  const effectiveCloud = searchRes.effectiveCloud;
  const cloudNote = searchRes.cloudNote;

  if (allItems.length === 0) {
    const triedNote = maxCloud < 50 ? ` (even after relaxing to <=50%)` : "";
    throw new Error(
      `No Sentinel-2 scenes with <=${maxCloud}% cloud cover found for ${year} ` +
      `(months ${mm1} to ${mm2})${triedNote}. ` +
      `Try increasing Max Cloud (%) or widening the month range.`
    );
  }

  // Group by MGRS tile and pick clearest scenes (mirrors analysis.py:206-214)
  const byTile = new Map();
  for (const item of allItems) {
    const tk = tileKeyForItem(item);
    if (!byTile.has(tk)) byTile.set(tk, []);
    byTile.get(tk).push(item);
  }
  const maxScenes = res <= 10 ? 2 : 3;
  const selected = [];
  for (const tileItems of byTile.values()) {
    tileItems.sort(
      (a, b) => (a.properties?.["eo:cloud_cover"] ?? 100) - (b.properties?.["eo:cloud_cover"] ?? 100)
    );
    selected.push(...tileItems.slice(0, maxScenes));
  }

  const selectedDates = [...new Set(
    selected.map((it) => String(it.properties?.datetime || "").slice(0, 10)).filter(Boolean)
  )].sort();
  const selectedTiles = [...new Set(selected.map((it) => tileKeyForItem(it)).filter(Boolean))].sort();
  const cloudValues = selected
    .map((it) => it.properties?.["eo:cloud_cover"])
    .filter((v) => typeof v === "number" && Number.isFinite(v));
  const avgCloudCover = cloudValues.length > 0
    ? roundTo(cloudValues.reduce((a, b) => a + b, 0) / cloudValues.length, 1)
    : null;

  // Group selected items by solar day so adjacent tiles on the same pass mosaic cleanly
  const byDay = new Map();
  for (const item of selected) {
    const day = String(item.properties?.datetime || "").slice(0, 10) || item.id;
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(item);
  }

  // Evict oldest cached composites proactively before allocating new typed arrays
  ensureCacheRoom(key);

  const crs = GeoUtils.utmCrs(bbox);
  const utmBounds = GeoUtils.utmBoundsFromWgs84(bbox, crs);
  const grid = GeoUtils.snapBoundsToGrid(utmBounds, res);
  const nPx = grid.width * grid.height;

  // Load scenes with bounded concurrency (reduced in Light Mode to limit peak RAM)
  const tasks = [];
  for (const [day, items] of byDay.entries()) {
    for (const item of items) tasks.push({ day, item });
  }
  const sampledByIdx = new Array(tasks.length);
  let nextIdx = 0;
  let completedCount = 0;
  let bandsRead = 0;
  const onBand = () => reportFraction(0.9 * ++bandsRead / (tasks.length * 6));
  postProgress(requestId, `Reading ${year} scenes (0/${tasks.length}, ${res} m)...`);

  async function runSceneWorker() {
    while (nextIdx < tasks.length) {
      throwIfAborted(signal);
      const idx = nextIdx++;
      const { item } = tasks[idx];
      const sampled = await readItemOntoGrid(item, grid, crs, res, signal, bandLimit, onBand);
      sampledByIdx[idx] = sampled;
      completedCount += 1;
      reportFraction(0.9 * completedCount / tasks.length);
      postProgress(
        requestId,
        `Reading ${year} scenes (${completedCount}/${tasks.length}, ${res} m, latest: ${item.id})...`
      );
    }
  }

  const poolSize = Math.max(1, Math.min(sceneConcurrency, tasks.length));
  try {
    await Promise.all(Array.from({ length: poolSize }, () => runSceneWorker()));
  } catch (err) {
    for (let i = 0; i < sampledByIdx.length; i++) {
      const s = sampledByIdx[i];
      if (s) {
        s.green = s.red = s.nir = s.swir22 = null;
        s.visR = s.visG = s.visB = s.visValid = null;
      }
      sampledByIdx[i] = null;
    }
    sampledByIdx.length = 0;
    throw err;
  }

  throwIfAborted(signal);

  const mosaicByDay = new Map();
  for (let i = 0; i < tasks.length; i++) {
    const sampled = sampledByIdx[i];
    sampledByIdx[i] = null;
    if (!sampled) continue;
    const { day } = tasks[i];
    const mosaic = mosaicByDay.get(day);
    if (!mosaic) {
      mosaicByDay.set(day, sampled);
    } else {
      // Fill missing pixels from adjacent same-day tile (separately for display TCI and spectral bands)
      for (let p = 0; p < nPx; p++) {
        if (!mosaic.visValid[p] && sampled.visValid[p]) {
          mosaic.visR[p] = sampled.visR[p];
          mosaic.visG[p] = sampled.visG[p];
          mosaic.visB[p] = sampled.visB[p];
          mosaic.visValid[p] = 1;
        }
        if (Number.isNaN(mosaic.nir[p]) && !Number.isNaN(sampled.nir[p])) {
          for (const b of SPEC_BANDS) mosaic[b][p] = sampled[b][p];
        }
      }
      sampled.green = sampled.red = sampled.nir = sampled.swir22 = null;
      sampled.visR = sampled.visG = sampled.visB = sampled.visValid = null;
    }
  }
  sampledByIdx.length = 0;
  const dayMosaics = [...mosaicByDay.values()];
  mosaicByDay.clear();

  if (dayMosaics.length === 0) {
    throw new Error(`No overlapping Sentinel-2 COG data could be read for ${year}.`);
  }

  throwIfAborted(signal);
  postProgress(requestId, `Computing cloud-masked spectral indices and TCI median for ${year}...`);
  const ndvi = new Float32Array(nPx);
  const nbr = new Float32Array(nPx);
  const ndwi = new Float32Array(nPx);
  const validMask = new Uint8Array(nPx);
  // Raw unmodified Sentinel-2 TCI (0-255) pixel-wise median (no stretch, no gamma, no SCL mask)
  const rgbU8 = new Uint8Array(nPx * 3);

  const dCount = dayMosaics.length;
  let tmp = new Float32Array(dCount);
  let vTmp = new Uint8Array(dCount);

  for (let i = 0; i < nPx; i++) {
    let g, r, nir, sw2, vr, vg, vb;
    if (dCount === 1) {
      const m = dayMosaics[0];
      g = m.green[i];
      r = m.red[i];
      nir = m.nir[i];
      sw2 = m.swir22[i];
      vr = m.visR[i];
      vg = m.visG[i];
      vb = m.visB[i];
    } else {
      let c;
      c = 0; for (let d = 0; d < dCount; d++) { const v = dayMosaics[d].green[i]; if (!Number.isNaN(v)) tmp[c++] = v; } g = medianOfSorted(tmp, c);
      c = 0; for (let d = 0; d < dCount; d++) { const v = dayMosaics[d].red[i]; if (!Number.isNaN(v)) tmp[c++] = v; } r = medianOfSorted(tmp, c);
      c = 0; for (let d = 0; d < dCount; d++) { const v = dayMosaics[d].nir[i]; if (!Number.isNaN(v)) tmp[c++] = v; } nir = medianOfSorted(tmp, c);
      c = 0; for (let d = 0; d < dCount; d++) { const v = dayMosaics[d].swir22[i]; if (!Number.isNaN(v)) tmp[c++] = v; } sw2 = medianOfSorted(tmp, c);

      let vc;
      vc = 0; for (let d = 0; d < dCount; d++) { if (dayMosaics[d].visValid[i]) vTmp[vc++] = dayMosaics[d].visR[i]; }
      vr = vc === 0 ? 0 : Math.round(medianOfSorted(vTmp, vc));
      vc = 0; for (let d = 0; d < dCount; d++) { if (dayMosaics[d].visValid[i]) vTmp[vc++] = dayMosaics[d].visG[i]; }
      vg = vc === 0 ? 0 : Math.round(medianOfSorted(vTmp, vc));
      vc = 0; for (let d = 0; d < dCount; d++) { if (dayMosaics[d].visValid[i]) vTmp[vc++] = dayMosaics[d].visB[i]; }
      vb = vc === 0 ? 0 : Math.round(medianOfSorted(vTmp, vc));
    }

    const valid = Number.isFinite(nir) && Number.isFinite(r);
    validMask[i] = valid ? 1 : 0;

    ndvi[i] = valid ? ConfidenceUtils.safeNormalizedDiff(nir, r) : 0.0;
    nbr[i] = valid ? ConfidenceUtils.safeNormalizedDiff(nir, sw2) : 0.0;
    ndwi[i] = valid ? ConfidenceUtils.safeNormalizedDiff(g, nir) : 0.0;

    const o = i * 3;
    rgbU8[o] = vr;
    rgbU8[o + 1] = vg;
    rgbU8[o + 2] = vb;
  }

  // Explicitly release temporary day mosaic typed arrays after compositing
  for (let d = 0; d < dayMosaics.length; d++) {
    const m = dayMosaics[d];
    m.green = m.red = m.nir = m.swir22 = null;
    m.visR = m.visG = m.visB = m.visValid = null;
    dayMosaics[d] = null;
  }
  dayMosaics.length = 0;
  tmp = null;
  vTmp = null;

  const meta = {
    year,
    discoveredCount: allItems.length,
    selectedCount: selected.length,
    dates: selectedDates,
    dateRange: selectedDates.length > 0
      ? `${selectedDates[0]} to ${selectedDates[selectedDates.length - 1]}`
      : "N/A",
    avgCloudCover,
    mgrsTiles: selectedTiles,
    requestedMaxCloud: maxCloud,
    effectiveMaxCloud: effectiveCloud,
    cloudRelaxed: effectiveCloud > maxCloud,
  };

  const comp = {
    rgbU8,
    ndvi,
    nbr,
    ndwi,
    validMask,
    sceneCount: selected.length,
    cloudNote,
    meta,
    width: grid.width,
    height: grid.height,
    crs,
    transform: grid.transform,
  };
  cacheSet(key, comp);
  // Persist finished composite to IndexedDB (best effort; silent fallback on private browsing / quota errors)
  await idbCompositeCache.set(key, comp);
  return comp;
}

// 3x3 binary opening matching scipy.ndimage.binary_opening(..., np.ones((3,3))) (border=0)
function binaryOpening3x3(src, width, height) {
  const n = width * height;
  const eroded = new Uint8Array(n);
  for (let y = 1; y < height - 1; y++) {
    const r0 = (y - 1) * width;
    const r1 = y * width;
    const r2 = (y + 1) * width;
    for (let x = 1; x < width - 1; x++) {
      if (
        src[r0 + x - 1] && src[r0 + x] && src[r0 + x + 1] &&
        src[r1 + x - 1] && src[r1 + x] && src[r1 + x + 1] &&
        src[r2 + x - 1] && src[r2 + x] && src[r2 + x + 1]
      ) {
        eroded[r1 + x] = 1;
      }
    }
  }
  const out = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    const yStart = Math.max(0, y - 1);
    const yEnd = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const xStart = Math.max(0, x - 1);
      const xEnd = Math.min(width - 1, x + 1);
      let hit = 0;
      for (let yy = yStart; yy <= yEnd && !hit; yy++) {
        const ro = yy * width;
        for (let xx = xStart; xx <= xEnd; xx++) {
          if (eroded[ro + xx]) {
            hit = 1;
            break;
          }
        }
      }
      out[y * width + x] = hit;
    }
  }
  return out;
}

// 2x2 binary closing matching scipy.ndimage.binary_closing(..., np.ones((2,2)), origin=(0,0), border_value=0)
// For kernel size 2 and origin=0, center is at index 1:
// - Dilation (border=0): checks (y, x), (y, x+1), (y+1, x), (y+1, x+1)
// - Erosion  (border=0): checks (y, x), (y, x-1), (y-1, x), (y-1, x-1)
function binaryClosing2x2(src, width, height) {
  const n = width * height;
  const dilated = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    const ro = y * width;
    const hasNextY = y + 1 < height;
    const roNext = ro + width;
    for (let x = 0; x < width; x++) {
      const hasNextX = x + 1 < width;
      if (
        src[ro + x] ||
        (hasNextX && src[ro + x + 1]) ||
        (hasNextY && src[roNext + x]) ||
        (hasNextY && hasNextX && src[roNext + x + 1])
      ) {
        dilated[ro + x] = 1;
      }
    }
  }
  const out = new Uint8Array(n);
  for (let y = 1; y < height; y++) {
    const ro = y * width;
    const roPrev = ro - width;
    for (let x = 1; x < width; x++) {
      if (
        dilated[roPrev + x - 1] &&
        dilated[roPrev + x] &&
        dilated[ro + x - 1] &&
        dilated[ro + x]
      ) {
        out[ro + x] = 1;
      }
    }
  }
  return out;
}

function detectLoss(base, target, minDrop, forestThresh) {
  const width = Math.min(base.width, target.width);
  const height = Math.min(base.height, target.height);
  const n = width * height;
  const rawLoss = new Uint8Array(n);
  const baselineCanopy = new Uint8Array(n);
  const nbrDropThresh = minDrop * 0.65;

  let forestCount = 0;
  for (let y = 0; y < height; y++) {
    const bOff = y * base.width;
    const tOff = y * target.width;
    const oOff = y * width;
    for (let x = 0; x < width; x++) {
      const bi = bOff + x;
      const ti = tOff + x;
      const oi = oOff + x;
      const bothValid =
        base.validMask[bi] &&
        target.validMask[ti] &&
        base.ndwi[bi] < 0.05 &&
        target.ndwi[ti] < 0.08;
      if (!bothValid) continue;

      const ndviB = base.ndvi[bi];
      const nbrB = base.nbr[bi];
      if (ndviB > forestThresh && nbrB > 0.18) {
        baselineCanopy[oi] = 1;
        forestCount += 1;
        const ndviA = target.ndvi[ti];
        const nbrA = target.nbr[ti];
        if (
          ndviB - ndviA > minDrop &&
          nbrB - nbrA > nbrDropThresh &&
          ndviA < 0.40 &&
          nbrA < 0.18
        ) {
          rawLoss[oi] = 1;
        }
      }
    }
  }

  const opened = binaryOpening3x3(rawLoss, width, height);
  const loss = binaryClosing2x2(opened, width, height);
  let lossCount = 0;
  for (let i = 0; i < n; i++) lossCount += loss[i];

  return { loss, baselineCanopy, width, height, forestCount, lossCount };
}

// 4-connected component labeling matching scipy.ndimage.label(final_loss) default structure
function labelConnectedPatches(mask, width, height, haPx) {
  const n = width * height;
  const visited = new Uint8Array(n);
  const stack = [];
  let numPatches = 0;
  let majorClearings = 0;

  for (let i = 0; i < n; i++) {
    if (!mask[i] || visited[i]) continue;
    numPatches += 1;
    let size = 0;
    visited[i] = 1;
    stack.push(i);
    while (stack.length > 0) {
      const idx = stack.pop();
      size += 1;
      const x = idx % width;
      const y = (idx - x) / width;
      if (x > 0 && mask[idx - 1] && !visited[idx - 1]) { visited[idx - 1] = 1; stack.push(idx - 1); }
      if (x + 1 < width && mask[idx + 1] && !visited[idx + 1]) { visited[idx + 1] = 1; stack.push(idx + 1); }
      if (y > 0 && mask[idx - width] && !visited[idx - width]) { visited[idx - width] = 1; stack.push(idx - width); }
      if (y + 1 < height && mask[idx + width] && !visited[idx + width]) { visited[idx + width] = 1; stack.push(idx + width); }
    }
    if (size * haPx >= 5.0) majorClearings += 1;
  }

  return { numPatches, majorClearings };
}

// Copy unmodified Sentinel-2 TCI uint8 RGB directly to canvas RGBA (no gamma, no stretch).
function rgbU8ToRgba(rgbU8, srcW, width, height) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    const sRow = y * srcW * 3;
    const dRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      const s = sRow + x * 3;
      const d = dRow + x * 4;
      rgba[d] = rgbU8[s];
      rgba[d + 1] = rgbU8[s + 1];
      rgba[d + 2] = rgbU8[s + 2];
      rgba[d + 3] = 255;
    }
  }
  return rgba;
}

// Blend loss pixels matching exports.py:21 -> 0.30 * tci + 0.70 * [0.92, 0.15, 0.10]
function makeOverlayRgba(rgbU8, srcW, loss, width, height) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const redC = 0.70 * 0.92 * 255;
  const greenC = 0.70 * 0.15 * 255;
  const blueC = 0.70 * 0.10 * 255;
  for (let y = 0; y < height; y++) {
    const sRow = y * srcW * 3;
    const mRow = y * width;
    const dRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      const s = sRow + x * 3;
      const d = dRow + x * 4;
      if (loss[mRow + x]) {
        rgba[d] = Math.min(255, Math.round(0.30 * rgbU8[s] + redC));
        rgba[d + 1] = Math.min(255, Math.round(0.30 * rgbU8[s + 1] + greenC));
        rgba[d + 2] = Math.min(255, Math.round(0.30 * rgbU8[s + 2] + blueC));
      } else {
        rgba[d] = rgbU8[s];
        rgba[d + 1] = rgbU8[s + 1];
        rgba[d + 2] = rgbU8[s + 2];
      }
      rgba[d + 3] = 255;
    }
  }
  return rgba;
}

function roundTo(val, digits) {
  const f = Math.pow(10, digits);
  return Math.round(val * f) / f;
}

// 3x3 binary dilation matching scipy.ndimage.binary_dilation(..., np.ones((3,3)), border_value=0)
function binaryDilate3x3(src, width, height) {
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - 1);
    const y1 = Math.min(height - 1, y + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - 1);
      const x1 = Math.min(width - 1, x + 1);
      let hit = 0;
      for (let yy = y0; yy <= y1 && !hit; yy++) {
        const ro = yy * width;
        for (let xx = x0; xx <= x1; xx++) {
          if (src[ro + xx]) {
            hit = 1;
            break;
          }
        }
      }
      out[y * width + x] = hit;
    }
  }
  return out;
}

function getHansenTileIds(bbox) {
  const [west, south, east, north] = bbox;
  const topStart = Math.ceil(south / 10) * 10;
  const topEnd = Math.ceil(north / 10) * 10;
  const leftStart = Math.floor(west / 10) * 10;
  const leftEnd = Math.floor(east / 10) * 10;

  const tiles = [];
  for (let t = topStart; t <= topEnd; t += 10) {
    const tStr = `${String(Math.abs(t)).padStart(2, "0")}${t >= 0 ? "N" : "S"}`;
    for (let l = leftStart; l <= leftEnd; l += 10) {
      const lStr = `${String(Math.abs(l)).padStart(3, "0")}${l >= 0 ? "E" : "W"}`;
      tiles.push(`${tStr}_${lStr}`);
    }
  }
  return tiles;
}

function hansenProxyUrl(filename) {
  // Resolve relative to worker script (/js/worker.js -> /api/hansen)
  const base = new URL("../api/hansen", self.location.href);
  base.searchParams.set("file", filename);
  return base.href;
}

async function readHansenVersionLossyear(
  ver, tileIds, bbox, crs, transform, width, height, hansenCacheSize = DEFAULT_HANSEN_CACHE_SIZE, signal = null
) {
  const [west, south, east, north] = bbox;
  const padMinLon = west - 0.01;
  const padMinLat = south - 0.01;
  const padMaxLon = east + 0.01;
  const padMaxLat = north + 0.01;

  // Read only the intersecting byte-range strip windows for each required tile
  const tileEntries = [];
  for (const tileId of tileIds) {
    throwIfAborted(signal);
    const filename = `Hansen_${ver}_lossyear_${tileId}.tif`;
    const url = hansenProxyUrl(filename);
    const stepLabel = `Reading Hansen ${ver} tile ${tileId}`;
    const client = createDiagnosticClient(url, stepLabel, signal);
    let tiff, img, rasters;
    try {
      // Enable BlockedSource coalescing: Hansen tiles are 1-row-per-strip LZW TIFFs (40,000 strips),
      // so without blockSize geotiff.js issues hundreds of 4-byte Range requests for strip tables.
      tiff = await GeoTIFF.fromCustomClient(client, {
        allowFullFile: false,
        blockSize: 131072,
        cacheSize: hansenCacheSize,
      });
      img = await tiff.getImage(0);
      const [tMinX, tMinY, tMaxX, tMaxY] = img.getBoundingBox();
      const imgW = img.getWidth();
      const imgH = img.getHeight();
      const resX = (tMaxX - tMinX) / imgW;
      const resY = (tMaxY - tMinY) / imgH;

      if (padMaxLon <= tMinX || padMinLon >= tMaxX || padMaxLat <= tMinY || padMinLat >= tMaxY) {
        continue;
      }

      const x0 = Math.max(0, Math.floor((padMinLon - tMinX) / resX));
      const x1 = Math.min(imgW, Math.ceil((padMaxLon - tMinX) / resX));
      const y0 = Math.max(0, Math.floor((tMaxY - padMaxLat) / resY));
      const y1 = Math.min(imgH, Math.ceil((tMaxY - padMinLat) / resY));
      if (x1 <= x0 || y1 <= y0) continue;

      rasters = await img.readRasters({
        window: [x0, y0, x1, y1],
        samples: [0],
        signal,
      });
      tileEntries.push({
        data: rasters[0],
        winW: x1 - x0,
        winH: y1 - y0,
        x0,
        y0,
        tMinX,
        tMaxY,
        resX,
        resY,
      });
    } catch (err) {
      throw formatTiffError(stepLabel, url, client, err, signal);
    } finally {
      closeGeoTiff(tiff);
      tiff = null;
      img = null;
    }
  }

  if (tileEntries.length === 0) {
    return null;
  }

  const parsedUtm = GeoUtils.parseEpsgUtm(crs);
  const [originX, originY, pxW, pxH] = transform;
  const dest = new Uint8Array(width * height);

  // Align via nearest-neighbor reprojection from EPSG:4326 to the Sentinel-2 UTM grid
  for (let gy = 0; gy < height; gy++) {
    const utmY = originY + (gy + 0.5) * pxH;
    const rowOff = gy * width;
    for (let gx = 0; gx < width; gx++) {
      const utmX = originX + (gx + 0.5) * pxW;
      const [lat, lon] = GeoUtils.utmToLatLon(utmX, utmY, parsedUtm.zone, parsedUtm.isNorth);
      for (let i = 0; i < tileEntries.length; i++) {
        const te = tileEntries[i];
        const ix = Math.floor((lon - te.tMinX) / te.resX) - te.x0;
        const iy = Math.floor((te.tMaxY - lat) / te.resY) - te.y0;
        if (ix >= 0 && ix < te.winW && iy >= 0 && iy < te.winH) {
          dest[rowOff + gx] = te.data[iy * te.winW + ix];
          break;
        }
      }
    }
  }
  for (let i = 0; i < tileEntries.length; i++) {
    tileEntries[i].data = null;
  }
  tileEntries.length = 0;
  return dest;
}

// Matches legacy analysis.py hansen_truth() (lossyear only; no treecover2000 threshold)
async function loadHansenTruth(
  requestId, bbox, crs, transform, width, height, y1, y2, hansenCacheSize = DEFAULT_HANSEN_CACHE_SIZE, signal = null
) {
  const tileIds = getHansenTileIds(bbox);
  let lastErrMsg = null;

  for (const ver of HANSEN_VERSIONS) {
    throwIfAborted(signal);
    postProgress(requestId, `Loading Hansen ${ver} lossyear reference tile(s) via /api/hansen...`);
    try {
      let lossDest = await readHansenVersionLossyear(
        ver, tileIds, bbox, crs, transform, width, height, hansenCacheSize, signal
      );
      if (!lossDest) continue;

      const lastYr = parseInt(ver.split("-")[1], 10);
      if (y1 >= lastYr) {
        lossDest = null;
        return {
          truth: null,
          warning:
            `Hansen ${ver} reference data ends in ${lastYr}, so it cannot validate ` +
            `changes between ${y1} and ${y2}. Set Baseline Year < ${lastYr} and Target Year <= ${lastYr} ` +
            `to compute Hansen validation scores.`,
        };
      }

      let warning = null;
      if (y2 > lastYr) {
        warning =
          `Note: Hansen ${ver} only covers through ${lastYr}. Validation metrics below ` +
          `compare against Hansen loss through ${lastYr} (post-${lastYr} losses are not in Hansen yet).`;
      }

      const y1Strict = Math.max(1, (y1 - 2000) + 1);
      const y2Strict = Math.min(lastYr - 2000, y2 - 2000);
      const y1Buf = Math.max(1, (y1 - 2000) - 1);
      const y2Buf = Math.min(lastYr - 2000, (y2 - 2000) + 1);

      const nPx = width * height;
      const truthStrict = new Uint8Array(nPx);
      const truthBuffered = new Uint8Array(nPx);
      let strictCount = 0;
      for (let i = 0; i < nPx; i++) {
        const v = lossDest[i];
        if (v >= y1Strict && v <= y2Strict) {
          truthStrict[i] = 1;
          strictCount += 1;
        }
        if (v >= y1Buf && v <= y2Buf) {
          truthBuffered[i] = 1;
        }
      }
      lossDest = null;

      return {
        truth: {
          truthStrict,
          truthBuffered,
          strictCount,
          lastYr,
          version: ver,
        },
        warning,
      };
    } catch (err) {
      if (isAbortError(err, signal)) throw makeAbortError();
      lastErrMsg = String(err?.message || err || "Unknown error");
      // If proxy endpoint doesn't exist locally (e.g. plain static file server), stop immediately
      if (/HTTP (405|501)|network error|Failed to fetch|NetworkError/i.test(lastErrMsg)) {
        return {
          truth: null,
          warning: `Hansen GFC validation proxy (/api/hansen) failed (skipped). Details: ${lastErrMsg}`,
        };
      }
      console.warn(`Hansen ${ver} read failed:`, err);
    }
  }

  return {
    truth: null,
    warning: lastErrMsg
      ? `Could not load Hansen reference data (validation skipped). Details: ${lastErrMsg}`
      : "Could not load the Hansen reference data. Validation was skipped; please retry later.",
  };
}

function computeScoreBlock(tpCount, fpCount, fnCount) {
  const prec = tpCount / Math.max(tpCount + fpCount, 1);
  const rec = tpCount / Math.max(tpCount + fnCount, 1);
  const f1 = (2 * prec * rec) / Math.max(prec + rec, 1e-9);
  const iou = tpCount / Math.max(tpCount + fpCount + fnCount, 1);
  return {
    precision: roundTo(prec, 3),
    recall: roundTo(rec, 3),
    f1: roundTo(f1, 3),
    iou: roundTo(iou, 3),
  };
}

// Strict + Buffered validation against Hansen GFC.
// Buffered Precision checks predicted loss against 3x3-dilated Hansen [y1-1, y2+1].
// Buffered Recall checks strict Hansen [y1+1, y2] against 3x3-dilated predicted loss
// so future-year clearings (e.g. 2025 inside a 2024 scan) do not penalize recall or F1.
function computeHansenAccuracy(pred, truthStrict, truthBuffered, rgbU8, srcW, width, height, haPx) {
  const n = width * height;
  let strictTp = 0, strictFp = 0, strictFn = 0, strictTruthCount = 0;
  for (let i = 0; i < n; i++) {
    const p = pred[i];
    const t = truthStrict[i];
    if (t) strictTruthCount += 1;
    if (p && t) strictTp += 1;
    else if (p && !t) strictFp += 1;
    else if (!p && t) strictFn += 1;
  }
  const strictScores = computeScoreBlock(strictTp, strictFp, strictFn);

  const tBuf = binaryDilate3x3(truthBuffered, width, height);
  const pBuf = binaryDilate3x3(pred, width, height);

  let tpPCount = 0, tpTCount = 0, nFp = 0, nFn = 0, bufTruthCount = 0;
  const accImgRgba = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const sRow = y * srcW * 3;
    const dRow = row * 4;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      const p = pred[i];
      const ts = truthStrict[i];
      const tb = truthBuffered[i];
      if (tb) bufTruthCount += 1;

      const tpP = p && tBuf[i];   // Predicted matched by dilated Hansen [y1-1, y2+1]
      const tpT = ts && pBuf[i];  // Strict Hansen [y1+1, y2] matched by dilated predicted
      const fpB = p && !tBuf[i];  // Predicted not in dilated Hansen [y1-1, y2+1]
      const fnB = ts && !pBuf[i]; // Strict Hansen [y1+1, y2] missed by dilated predicted

      if (tpP) tpPCount += 1;
      if (tpT) tpTCount += 1;
      if (fpB) nFp += 1;
      if (fnB) nFn += 1;

      const s = sRow + x * 3;
      const d = dRow + x * 4;
      let r = Math.min(255, Math.round(rgbU8[s] * 0.45));
      let g = Math.min(255, Math.round(rgbU8[s + 1] * 0.45));
      let b = Math.min(255, Math.round(rgbU8[s + 2] * 0.45));

      if (tpP || (p && ts)) {
        r = 38; g = 217; b = 89;   // [0.15, 0.85, 0.35] Agreement
      }
      if (fpB) {
        r = 230; g = 51; b = 38;   // [0.90, 0.20, 0.15] Sentinel-2 only
      }
      if (fnB) {
        r = 51; g = 140; b = 242;  // [0.20, 0.55, 0.95] Hansen strict only
      }
      accImgRgba[d] = r;
      accImgRgba[d + 1] = g;
      accImgRgba[d + 2] = b;
      accImgRgba[d + 3] = 255;
    }
  }

  const precBuf = tpPCount / Math.max(tpPCount + nFp, 1);
  const recBuf = tpTCount / Math.max(tpTCount + nFn, 1);
  const f1Buf = (2 * precBuf * recBuf) / Math.max(precBuf + recBuf, 1e-9);
  const nTp = Math.max(tpPCount, tpTCount);
  const iouBuf = nTp / Math.max(nTp + nFp + nFn, 1);
  const bufferedScores = {
    precision: roundTo(precBuf, 3),
    recall: roundTo(recBuf, 3),
    f1: roundTo(f1Buf, 3),
    iou: roundTo(iouBuf, 3),
  };
  const acc = {
    strict: strictScores,
    buffered: bufferedScores,
    precision: strictScores.precision,
    recall: strictScores.recall,
    f1: strictScores.f1,
    iou: strictScores.iou,
    hansen_loss_ha: roundTo(strictTruthCount * haPx, 1),
    hansen_buffered_loss_ha: roundTo(bufTruthCount * haPx, 1),
  };

  return { acc, accImgRgba };
}

async function cachedReference(requestId, bbox, base, width, height, req, cacheSize, signal) {
  const key = JSON.stringify([HANSEN_VERSIONS[0], bbox, base.crs, base.transform,
    width, height, req.res, req.y1, req.y2]);
  const n = width * height;
  const eligible = n * 2 <= MAX_REFERENCE_BYTES;
  if (eligible) {
    const hit = referenceMemory.get(key) || await referenceCache.get(key);
    throwIfAborted(signal);
    if (hit?.truth?.version === HANSEN_VERSIONS[0] &&
        hit.truth.truthStrict?.length === n && hit.truth.truthBuffered?.length === n) {
      referenceMemory.delete(key);
      referenceMemory.set(key, hit);
      if (referenceMemory.size > 3) referenceMemory.delete(referenceMemory.keys().next().value);
      postProgress(requestId, "Reusing cached Hansen reference.");
      // The caller releases its buffered mask after comparison.
      return { ...hit, truth: { ...hit.truth } };
    }
  }
  const result = await loadHansenTruth(requestId, bbox, base.crs, base.transform,
    width, height, req.y1, req.y2, cacheSize, signal);
  throwIfAborted(signal);
  // Do not preserve failures or fallback years. New dataset versions change the key.
  if (eligible && result.truth?.version === HANSEN_VERSIONS[0]) {
    const saved = { ...result, truth: { ...result.truth } };
    referenceMemory.set(key, saved);
    if (referenceMemory.size > 3) referenceMemory.delete(referenceMemory.keys().next().value);
    void referenceCache.set(key, saved).catch(() => {});
  }
  return result;
}

async function runAnalysis(req, signal) {
  throwIfAborted(signal);
  const { requestId } = req;
  const profile = req.device_profile || { mode: "standard" };
  const isLightMode = profile.mode === "light";
  const limited = profile.limitedNetwork === true;
  const bandLimit = limited ? 2 : isLightMode ? 3 : 6;
  const sceneConcurrency = limited ? 1 : isLightMode
    ? Math.max(1, Math.min(2, Number(profile.sceneConcurrency) || 1))
    : DEFAULT_SCENE_CONCURRENCY;
  const hansenCacheSize = isLightMode
    ? Math.max(16, Math.min(64, Number(profile.hansenCacheSize) || 32))
    : DEFAULT_HANSEN_CACHE_SIZE;
  compositeCacheLimit = isLightMode ? 2 : DEFAULT_COMPOSITE_CACHE_LIMIT;
  while (compositeCache.size > compositeCacheLimit) {
    compositeCache.delete(compositeCache.keys().next().value);
  }

  const bbox = req.bbox.map(Number);
  const validationErrors = GeoUtils.validateRunParams(
    bbox, req.y1, req.y2, req.m1, req.m2, req.res, req.timeline
  );
  if (validationErrors.length > 0) {
    throw new Error(validationErrors.join(" "));
  }

  const years = [];
  if (req.timeline) {
    for (let yr = req.y1 + 1; yr <= req.y2; yr++) years.push(yr);
  } else {
    years.push(req.y2);
  }

  const warnings = [];
  const mm1 = String(req.m1).padStart(2, "0");
  const mm2 = String(req.m2).padStart(2, "0");
  const maxTriedCloud = Math.max(req.max_cloud, 50);

  // Parallel STAC pre-flight across every requested year before downloading any COG pixels
  const allYears = [req.y1, ...years];
  // Estimated progress is driven by completed work, never by a timer.
  let lastPercent = 0;
  function progress(percent) {
    const value = Math.floor(percent);
    if (value <= lastPercent || signal.aborted) return;
    lastPercent = value;
    self.postMessage({type: "scan-progress", requestId, percent: value});
  }
  let searched = 0;
  postProgress(requestId, `Checking Sentinel-2 scene availability for ${allYears.join(", ")}...`);
  const preflightResults = await Promise.all(
    allYears.map(async (yr) => {
      const cached = await cacheGetWithIdb(getCacheKey(bbox, yr, req.m1, req.m2, req.max_cloud, req.res));
      throwIfAborted(signal);
      const entry = cached
        ? { year: yr, cached: true, items: null, effectiveCloud: req.max_cloud, cloudNote: cached.cloudNote }
        : { year: yr, cached: false, ...await findStacItemsWithRelax(bbox, yr, req.m1, req.m2, req.max_cloud, signal) };
      progress(8 * ++searched / allYears.length);
      return entry;
    })
  );
  throwIfAborted(signal);

  const preflightByYear = new Map();
  const missingEndpoints = [];
  const skippedYears = new Set();
  for (const entry of preflightResults) {
    preflightByYear.set(entry.year, entry);
    if (!entry.cached && entry.items.length === 0) {
      if (entry.year === req.y1 || entry.year === req.y2) {
        missingEndpoints.push(entry.year);
      } else {
        skippedYears.add(entry.year);
      }
    }
  }

  if (missingEndpoints.length > 0) {
    const allMissing = [...missingEndpoints, ...skippedYears].sort((a, b) => a - b);
    const relaxNote = req.max_cloud < 50 ? ` (even after relaxing cloud cover up to <=${maxTriedCloud}%)` : "";
    throw new Error(
      `No Sentinel-2 scenes found for year(s): ${allMissing.join(", ")} ` +
      `(required endpoint${missingEndpoints.length > 1 ? "s" : ""}: ${missingEndpoints.join(", ")}, ` +
      `months ${mm1}-${mm2})${relaxNote}. ` +
      `Aborted before downloading imagery. Try increasing Max Cloud (%) or widening the month range.`
    );
  }

  for (const yr of [...skippedYears].sort((a, b) => a - b)) {
    const relaxNote = req.max_cloud < 50 ? ` (even after relaxing to <=${maxTriedCloud}%)` : "";
    warnings.push(
      `Skipped ${yr} in timeline: no Sentinel-2 scenes found for months ${mm1}-${mm2}${relaxNote}.`
    );
  }

  const usable = allYears.filter(yr => !skippedYears.has(yr));
  const workWeight = yr => preflightByYear.get(yr).cached ? 0.05 : 1;
  const totalWeight = usable.reduce((sum, yr) => sum + workWeight(yr), 0);
  let completedWeight = 0;
  const yearProgress = (yr, fraction) => progress(8 + (req.check_acc ? 75 : 86) *
    (completedWeight + workWeight(yr) * fraction) / totalWeight);
  const baseComp = await buildComposite(
    requestId, bbox, req.y1, req.m1, req.m2, req.max_cloud, req.res,
    preflightByYear.get(req.y1).cached ? null : preflightByYear.get(req.y1),
    sceneConcurrency,
    signal, bandLimit, fraction => yearProgress(req.y1, fraction)
  );
  yearProgress(req.y1, 1);
  completedWeight += workWeight(req.y1);
  if (baseComp.cloudNote) warnings.push(baseComp.cloudNote);
  const haPx = (req.res * req.res) / 10000.0;

  const completedYears = [];
  const tlHa = [];
  const tlFrames = [];
  const timelineHistory = req.timeline ? [] : null;
  const relaxedYears = [];
  if (baseComp.meta?.cloudRelaxed) relaxedYears.push(req.y1);
  const allMgrsTiles = new Set(baseComp.meta?.mgrsTiles || []);
  let finalLoss = null;
  let finalRgbA = null;
  let finalWidth = baseComp.width;
  let finalHeight = baseComp.height;
  let finalForestCount = 0;
  let finalLossCount = 0;
  let targetCompRef = null;
  let targetScenes = 0;
  let reference = null;
  let referenceReady = false;
  const readReference = (width, height) => cachedReference(
    requestId, bbox, baseComp, width, height, req, hansenCacheSize, signal
  );

  for (const yr of years) {
    throwIfAborted(signal);
    if (skippedYears.has(yr)) continue;
    const entry = preflightByYear.get(yr);
    let yrComp;
    try {
      // Attach rejection handling immediately so target failure or cancellation
      // can safely terminate the reference request before we await it.
      if (yr === req.y2 && req.check_acc && !isLightMode && !limited && !entry.cached) {
        reference = readReference(baseComp.width, baseComp.height).then(
          value => { referenceReady = true; return { value }; },
          error => ({ error })
        );
      }
      yrComp = await buildComposite(
        requestId, bbox, yr, req.m1, req.m2, req.max_cloud, req.res,
        entry.cached ? null : entry,
        sceneConcurrency,
        signal, bandLimit, fraction => yearProgress(yr, fraction)
      );
    } catch (err) {
      if (isAbortError(err, signal)) throw makeAbortError();
      if (yr !== req.y2) {
        warnings.push(`Skipped ${yr} in timeline: ${err?.message || "no usable scenes"}.`);
        completedWeight += workWeight(yr);
        continue;
      }
      throw err;
    }
    throwIfAborted(signal);
    if (yrComp.cloudNote) warnings.push(yrComp.cloudNote);
    yearProgress(yr, 1);
    completedWeight += workWeight(yr);
    if (yrComp.meta?.cloudRelaxed && !relaxedYears.includes(yr)) relaxedYears.push(yr);
    for (const tk of yrComp.meta?.mgrsTiles || []) allMgrsTiles.add(tk);

    postProgress(requestId, `Detecting canopy change for ${req.y1} to ${yr}...`);
    const det = detectLoss(baseComp, yrComp, req.min_drop, req.forest_thresh);
    const frameRgba = makeOverlayRgba(yrComp.rgbU8, yrComp.width, det.loss, det.width, det.height);
    const ha = roundTo(det.lossCount * haPx, 2);

    completedYears.push(yr);
    tlHa.push(ha);
    tlFrames.push(frameRgba);

    if (timelineHistory) {
      const nDet = det.width * det.height;
      const yrValid = new Uint8Array(nDet);
      const yrNdviDrop = new Float32Array(nDet);
      for (let yy = 0; yy < det.height; yy++) {
        const bOff = yy * baseComp.width;
        const tOff = yy * yrComp.width;
        const oOff = yy * det.width;
        for (let xx = 0; xx < det.width; xx++) {
          const bi = bOff + xx;
          const ti = tOff + xx;
          const oi = oOff + xx;
          if (baseComp.validMask[bi] && yrComp.validMask[ti]) {
            yrValid[oi] = 1;
            yrNdviDrop[oi] = baseComp.ndvi[bi] - yrComp.ndvi[ti];
          }
        }
      }
      timelineHistory.push({ year: yr, loss: det.loss, validMask: yrValid, ndviDrop: yrNdviDrop });
    }

    if (yr === req.y2) {
      finalLoss = det.loss;
      finalWidth = det.width;
      finalHeight = det.height;
      finalForestCount = det.forestCount;
      finalLossCount = det.lossCount;
      finalRgbA = rgbU8ToRgba(yrComp.rgbU8, yrComp.width, det.width, det.height);
      targetScenes = yrComp.sceneCount;
      targetCompRef = yrComp;
    }
  }

  throwIfAborted(signal);
  const rgbBRgba = rgbU8ToRgba(baseComp.rgbU8, baseComp.width, finalWidth, finalHeight);
  const { numPatches, majorClearings } = labelConnectedPatches(finalLoss, finalWidth, finalHeight, haPx);

  const lossHa = tlHa.length > 0 ? tlHa[tlHa.length - 1] : 0;
  const forestHa = Number.isFinite(finalForestCount * haPx) ? finalForestCount * haPx : 0;
  const pctLoss = forestHa > 0 ? roundTo((100.0 * lossHa) / Math.max(forestHa, 1.0), 2) : 0;
  const co2Raw = lossHa * req.biomass * 0.47 * 3.67;
  const co2 = Number.isFinite(co2Raw) ? co2Raw : 0;

  const [west, south, east, north] = bbox;
  const regionLabel =
    req.region_name && req.region_name !== "Select on Map / Custom AOI"
      ? req.region_name
      : `AOI (${west.toFixed(2)}, ${south.toFixed(2)}, ${east.toFixed(2)}, ${north.toFixed(2)})`;

  const facts = {
    region: regionLabel,
    compared_years: `${req.y1} vs ${req.y2}`,
    baseline_canopy_ha: Math.round(forestHa),
    canopy_loss_detected_ha: roundTo(lossHa, 1),
    percent_canopy_loss_detected: pctLoss,
    disturbance_patches_count: numPatches,
    major_patches_over_5ha: majorClearings,
    potential_co2_equiv_tonnes: Math.round(co2),
  };

  const summary =
    `Multi-spectral comparison between ${req.y1} and ${req.y2} detected ` +
    `${lossHa.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ha ` +
    `(${pctLoss}%) of spectral canopy loss across ${numPatches} disturbance patches ` +
    `(${majorClearings} patches >= 5 ha). If caused by permanent biomass removal rather than ` +
    `seasonal phenology or fire recovery, this corresponds to approximately ` +
    `${Math.round(co2).toLocaleString("en-US")} tCO2.`;

  let acc = null;
  let accImgRgba = null;
  let hansenLayerRgba = null;
  let hansenStrictForConf = null;
  let lastYear = null;
  let hansenVer = null;

  if (req.check_acc) {
    // detectLoss intersects the grids. Re-read on the exact output grid if
    // an older cached composite had different dimensions.
    const matchesGrid = finalWidth === baseComp.width && finalHeight === baseComp.height;
    progress(86);
    if (!referenceReady || !matchesGrid) {
      self.postMessage({ type: "preliminary", requestId, lossHa: facts.canopy_loss_detected_ha,
        percentLoss: pctLoss, years: [req.y1, req.y2] });
      postProgress(requestId, "Checking Hansen reference against detected changes...");
    }
    const pending = reference && matchesGrid ? await reference : null;
    if (pending?.error) throw pending.error;
    const hResult = pending ? pending.value : await readReference(finalWidth, finalHeight);
    throwIfAborted(signal);
    if (hResult.warning) warnings.push(hResult.warning);
    if (hResult.truth) {
      lastYear = hResult.truth.lastYr;
      hansenVer = hResult.truth.version;
      hansenStrictForConf = hResult.truth.truthStrict;
      hansenLayerRgba = ConfidenceUtils.makeHansenLayerRgba(
        hansenStrictForConf, finalWidth, finalHeight
      );
      const evalRes = computeHansenAccuracy(
        finalLoss,
        hResult.truth.truthStrict,
        hResult.truth.truthBuffered,
        targetCompRef.rgbU8,
        targetCompRef.width,
        finalWidth,
        finalHeight,
        haPx
      );
      acc = evalRes.acc;
      accImgRgba = evalRes.accImgRgba;
      hResult.truth.truthBuffered = null;
    }
  }

  throwIfAborted(signal);

  progress(96);
  // Compute target-pair spectral change rasters (base - target; positive = drop/loss)
  const nFinal = finalWidth * finalHeight;
  let pairValid = new Uint8Array(nFinal);
  let ndviDrop = new Float32Array(nFinal);
  let nbrDrop = new Float32Array(nFinal);
  for (let yy = 0; yy < finalHeight; yy++) {
    const bOff = yy * baseComp.width;
    const tOff = yy * targetCompRef.width;
    const oOff = yy * finalWidth;
    for (let xx = 0; xx < finalWidth; xx++) {
      const bi = bOff + xx;
      const ti = tOff + xx;
      const oi = oOff + xx;
      if (baseComp.validMask[bi] && targetCompRef.validMask[ti]) {
        pairValid[oi] = 1;
        ndviDrop[oi] = baseComp.ndvi[bi] - targetCompRef.ndvi[ti];
        nbrDrop[oi] = baseComp.nbr[bi] - targetCompRef.nbr[ti];
      }
    }
  }

  let confRes;
  let confidence;
  let confRgba;
  let dndviRgba;
  let dnbrRgba;
  try {
    confRes = ConfidenceUtils.classifyConfidence({
      lossMask: finalLoss,
      ndviDrop,
      nbrDrop,
      width: finalWidth,
      height: finalHeight,
      haPx,
      minDrop: req.min_drop,
      timelineHistory,
      hansenStrict: hansenStrictForConf,
    });
    confidence = confRes.summary;
    confRgba = ConfidenceUtils.makeConfidenceOverlayRgba(confRes.tiers, finalWidth, finalHeight);
    dndviRgba = ConfidenceUtils.makeChangeHeatmapRgba(ndviDrop, pairValid, finalWidth, finalHeight, "dndvi");
    dnbrRgba = ConfidenceUtils.makeChangeHeatmapRgba(nbrDrop, pairValid, finalWidth, finalHeight, "dnbr");
  } finally {
    // Explicitly release temporary change/confidence/timeline arrays even on error
    hansenStrictForConf = null;
    pairValid = null;
    ndviDrop = null;
    nbrDrop = null;
    if (confRes) confRes.tiers = null;
    if (timelineHistory) {
      for (let i = 0; i < timelineHistory.length; i++) {
        if (timelineHistory[i]) {
          timelineHistory[i].loss = null;
          timelineHistory[i].validMask = null;
          timelineHistory[i].ndviDrop = null;
          timelineHistory[i] = null;
        }
      }
      timelineHistory.length = 0;
    }
  }

  const hansenDatasetLabel = !req.check_acc
    ? "Disabled"
    : hansenVer
      ? `${hansenVer} (coverage through ${lastYear})`
      : "Unavailable or out of coverage (skipped)";

  const analysisInfo = {
    baseline_year: req.y1,
    target_year: req.y2,
    months_label: `${MONTH_LABELS[req.m1 - 1]} - ${MONTH_LABELS[req.m2 - 1]}`,
    month_start: req.m1,
    month_end: req.m2,
    resolution_m: req.res,
    device_mode: isLightMode ? "light" : "standard",
    requested_max_cloud_pct: req.max_cloud,
    cloud_masking: "Sentinel-2 SCL (classes 0, 1, 3, 6, 8, 9, 10, 11 masked)",
    cloud_relaxation_status: relaxedYears.length > 0
      ? `Auto-relaxed up to <=${maxTriedCloud}% for ${relaxedYears.join(", ")}`
      : `Not relaxed (<=${req.max_cloud}% tile cloud cover)`,
    baseline: {
      discovered: baseComp.meta.discoveredCount,
      selected: baseComp.meta.selectedCount,
      date_range: baseComp.meta.dateRange,
      dates: baseComp.meta.dates,
      avg_cloud_cover_pct: baseComp.meta.avgCloudCover,
      mgrs_tiles: baseComp.meta.mgrsTiles,
      effective_max_cloud_pct: baseComp.meta.effectiveMaxCloud,
      cloud_relaxed: baseComp.meta.cloudRelaxed,
    },
    target: {
      discovered: targetCompRef.meta.discoveredCount,
      selected: targetCompRef.meta.selectedCount,
      date_range: targetCompRef.meta.dateRange,
      dates: targetCompRef.meta.dates,
      avg_cloud_cover_pct: targetCompRef.meta.avgCloudCover,
      mgrs_tiles: targetCompRef.meta.mgrsTiles,
      effective_max_cloud_pct: targetCompRef.meta.effectiveMaxCloud,
      cloud_relaxed: targetCompRef.meta.cloudRelaxed,
    },
    mgrs_tiles: [...allMgrsTiles].sort(),
    hansen_dataset: hansenDatasetLabel,
    hansen_version: hansenVer,
    hansen_last_year: lastYear,
    timeline_years_completed: completedYears,
  };

  const overlayRgba = tlFrames[tlFrames.length - 1];
  const transfer = [
    rgbBRgba.buffer,
    finalRgbA.buffer,
    finalLoss.buffer,
    confRgba.buffer,
    dndviRgba.buffer,
    dnbrRgba.buffer,
    ...tlFrames.map((f) => f.buffer),
  ];
  if (accImgRgba) transfer.push(accImgRgba.buffer);
  if (hansenLayerRgba) transfer.push(hansenLayerRgba.buffer);

  self.postMessage(
    {
      type: "done",
      requestId,
      result: {
        facts,
        summary,
        ai_briefing: null,
        warnings,
        analysis_info: analysisInfo,
        confidence,
        years: [req.y1, req.y2],
        scenes: [baseComp.sceneCount, targetScenes],
        width: finalWidth,
        height: finalHeight,
        crs: baseComp.crs,
        transform: baseComp.transform,
        haPx,
        overlayRgba,
        rgbBRgba,
        rgbARgba: finalRgbA,
        confRgba,
        dndviRgba,
        dnbrRgba,
        hansenLayerRgba,
        lossMask: finalLoss,
        tl: {
          years: completedYears,
          ha: tlHa,
          framesRgba: tlFrames,
        },
        acc,
        accImgRgba,
        last_year: lastYear,
        hansen_ver: hansenVer,
      },
    },
    transfer
  );
}

self.onmessage = async (ev) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === "cancel") {
    if (activeAbortController && (!msg.requestId || msg.requestId === activeWorkerRequestId)) {
      activeAbortController.abort();
    }
    return;
  }

  if (msg.type !== "analyze") return;

  if (activeAbortController) {
    activeAbortController.abort();
  }
  const controller = new AbortController();
  activeAbortController = controller;
  activeWorkerRequestId = msg.requestId;

  try {
    await runAnalysis(msg, controller.signal);
  } catch (err) {
    if (isAbortError(err, controller.signal)) {
      self.postMessage({
        type: "cancelled",
        requestId: msg.requestId,
      });
      return;
    }
    // A failed target can leave a concurrent reference download in flight.
    controller.abort();
    self.postMessage({
      type: "error",
      requestId: msg.requestId,
      error: err?.message || "Satellite analysis failed. Please retry or choose a smaller area.",
    });
  } finally {
    if (activeAbortController === controller) {
      activeAbortController = null;
      activeWorkerRequestId = null;
    }
  }
};
