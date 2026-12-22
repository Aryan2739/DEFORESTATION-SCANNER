const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

const APP_CONFIG = {
  app_name: "Deforestation Scanner",
  current_year: new Date().getFullYear(),
  regions: {
    "Hasdeo Arand PEKB Mine, India": [82.775, 22.795, 82.845, 22.854],
    "Rond�nia: Amazon Arc, Brazil": [-63.50, -10.75, -63.40, -10.65],
    "East Kalimantan: Borneo, Indonesia": [117.35, 0.95, 117.45, 1.05],
    "Chandrapur: Tadoba Buffer, India": [79.32, 19.82, 79.44, 19.94],
    "Congo Basin, DR Congo": [24.40, 0.90, 24.50, 1.00],
    "Select on Map / Custom AOI": null,
  },
  preset_defaults: {
    "Hasdeo Arand PEKB Mine, India": { y1: 2017, y2: 2024, m1: 10, m2: 12 },
    "Rond�nia: Amazon Arc, Brazil": { y1: 2017, y2: 2024, m1: 1, m2: 12 },
    "East Kalimantan: Borneo, Indonesia": { y1: 2017, y2: 2024, m1: 1, m2: 12 },
    "Chandrapur: Tadoba Buffer, India": { y1: 2017, y2: 2024, m1: 10, m2: 12 },
    "Congo Basin, DR Congo": { y1: 2017, y2: 2024, m1: 1, m2: 12 },
  },
  max_area_by_res: GeoUtils.MAX_AREA_BY_RES,
  max_timeline_area_10m: GeoUtils.MAX_TIMELINE_AREA_10M,
};

const appConfig = APP_CONFIG;
let currentBbox = [82.775, 22.795, 82.845, 22.854];
let map = null;
let aoiRect = null;
let drawnItems = null;
let resultsMap = null;
let resultsBoundsRect = null;
let resultOverlayLayers = {};
let resultOverlayUrls = [];
let lastResult = null;
let activeArea = null;
let reportArea = null;
let overlayGeneration = 0;

function sameArea(area) {
  return area && area.bbox.every((value, i) => value === currentBbox[i]);
}
let tlChart = null;
let analysisWorker = null;
let activeRequestId = 0;
let cancelFallbackTimer = null;
let activeRunMode = "standard";

const STANDARD_PROFILE = {
  mode: "standard",
  sceneConcurrency: 3,
  hansenCacheSize: 256,
};

const LIGHT_MODE_PROFILE = {
  mode: "light",
  sceneConcurrency: 1,
  hansenCacheSize: 32,
};

function isTouchMobileViewport() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  const noHover = window.matchMedia("(hover: none)").matches;
  const coarsePointer = window.matchMedia("(pointer: coarse)").matches;
  const vw = window.innerWidth || document.documentElement?.clientWidth || 9999;
  return noHover && coarsePointer && vw <= 900;
}

const el = (id) => document.getElementById(id);

function updateAdvancedSummary() {
  const preview = el("adv-settings-preview");
  if (!preview) return;
  const resVal = el("res")?.value || "20";
  const cloudVal = el("max-cloud")?.value || "20";
  const m1Idx = parseInt(el("m1")?.value || "10", 10) - 1;
  const m2Idx = parseInt(el("m2")?.value || "12", 10) - 1;
  const fmt = (idx) => {
    const raw = MONTH_NAMES[idx] || "OCT";
    return raw.charAt(0) + raw.slice(1).toLowerCase();
  };
  preview.textContent = `${resVal} m/px \u00b7 <=${cloudVal}% cloud \u00b7 ${fmt(m1Idx)}-${fmt(m2Idx)}`;
}

function updateTelemetryStrip() {
  const res = parseInt(el("res").value, 10);
  const maxKm2 = appConfig.max_area_by_res[res] || 500;
  const area = GeoUtils.calcAreaKm2(currentBbox);
  const crs = GeoUtils.utmCrs(currentBbox);
  const [w, s, e, n] = currentBbox;
  const coord = (n, positive, negative) => Math.abs(n).toFixed(4) + "�" + (n < 0 ? negative : positive);
  el("map-place").textContent = appConfig.regions[el("region-preset").value]
    ? el("region-preset").value : "Custom area";
  el("area-size").textContent = area.toFixed(1) + " km� / " + maxKm2 + " km�";
  el("telemetry-text").innerHTML =
    `<strong>${area.toFixed(1)} km�</strong> of ${maxKm2} km� &nbsp; � &nbsp; ${crs} &nbsp; � &nbsp; ` +
    `${coord(w, "E", "W")}, ${coord(s, "N", "S")} to ${coord(e, "E", "W")}, ${coord(n, "N", "S")}`;
  const cLat = (s + n) / 2;
  const cLon = (w + e) / 2;
  const latStr = cLat.toFixed(4);
  const lonStr = cLon.toFixed(4);
  el("osm-link").href = `https://www.openstreetmap.org/?mlat=${latStr}&mlon=${lonStr}#map=12/${latStr}/${lonStr}`;
  updateAdvancedSummary();
}

function syncInputsFromBbox() {
  // A previous report stays available while the map is being used for a new selection.
  if (reportArea && !sameArea(reportArea) && !el("map-tools").classList.contains("hidden")) {
    clearResultMapOverlays();
  }
  el("aoi-west").value = currentBbox[0].toFixed(3);
  el("aoi-south").value = currentBbox[1].toFixed(3);
  el("aoi-east").value = currentBbox[2].toFixed(3);
  el("aoi-north").value = currentBbox[3].toFixed(3);
  updateTelemetryStrip();
  if (map && aoiRect) {
    const bounds = [[currentBbox[1], currentBbox[0]], [currentBbox[3], currentBbox[2]]];
    aoiRect.setBounds(bounds);
    frameSelection(bounds);
  }
}

function frameSelection(bounds) {
  const wide = matchMedia("(min-width: 901px)").matches;
  const panel = el("scan-panel").getBoundingClientRect();
  const layers = !el("map-tools").classList.contains("hidden");
  map.fitBounds(bounds, {
    paddingTopLeft: wide ? [panel.right + 28, layers ? 240 : 144] : [18, 24],
    paddingBottomRight: wide ? [84, 102] : [62, 36],
    animate: false
  });
}

function initMap() {
  if (!window.L?.Control?.Draw) return;
  if (map) {
    setTimeout(() => map.invalidateSize(), 100);
    return;
  }
  const [w, s, e, n] = currentBbox;
  map = L.map("map", { center: [(s + n) / 2, (w + e) / 2], zoom: 11, zoomControl: false, scrollWheelZoom: false, zoomSnap: .25 });
  L.control.zoom({ position: "topright" }).addTo(map);

  const esriSat = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    { attribution: "Tiles &copy; Esri" }
  ).addTo(map);

  const osmStreets = L.tileLayer(
    "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    { attribution: "&copy; OpenStreetMap contributors" }
  );

  const labels = L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}",
    { attribution: "Labels &copy; Esri" }
  ).addTo(map);

  L.control.layers(
    { "Esri Satellite": esriSat, "OpenStreetMap Streets": osmStreets },
    { "Place Names & Labels": labels },
    { collapsed: true }
  ).addTo(map);

  aoiRect = L.rectangle([[s, w], [n, e]], {
    color: "#ffffff",
    className: "scan-outline", weight: 2,
    fillColor: "#ffffff",
    fillOpacity: 0.08,
  }).addTo(map);

  drawnItems = new L.FeatureGroup().addTo(map);
  const drawControl = new L.Control.Draw({
    position: "topright",
    draw: {
      polyline: false,
      polygon: false,
      circle: false,
      marker: false,
      circlemarker: false,
      rectangle: { shapeOptions: { color: "#ffffff", weight: 2 } },
    },
    edit: false,
  });
  map.addControl(drawControl);

  map.on(L.Draw.Event.CREATED, (ev) => {
    el("region-preset").value = "Select on Map / Custom AOI";
    drawnItems.clearLayers();
    const b = ev.layer.getBounds();
    currentBbox = [
      +b.getWest().toFixed(4),
      +b.getSouth().toFixed(4),
      +b.getEast().toFixed(4),
      +b.getNorth().toFixed(4),
    ];
    syncInputsFromBbox();
  });

  map.on("click", (ev) => {
    el("region-preset").value = "Select on Map / Custom AOI";
    const { lat, lng } = ev.latlng;
    currentBbox = [
      +(lng - 0.06).toFixed(4),
      +Math.max(-90, lat - 0.06).toFixed(4),
      +(lng + 0.06).toFixed(4),
      +Math.min(90, lat + 0.06).toFixed(4),
    ];
    syncInputsFromBbox();
  });
}

function toggleMapVisibility() {
  el("map-section").classList.remove("hidden");
  const preset = el("region-preset");
  const picker = el("region-picker-button");
  if (preset && picker) picker.firstChild.textContent = `${preset.selectedOptions[0]?.textContent || "Custom area"} `;
  initMap();
}

async function fetchJsonWithTimeout(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { signal: controller.signal });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return await resp.json();
  } finally {
    clearTimeout(timer);
  }
}

async function geocodeClient(query) {
  const parsed = GeoUtils.parseCoordsOrUrl(query);
  if (parsed) {
    return {
      lat: parsed.lat,
      lon: parsed.lon,
      display_name: `${parsed.lat.toFixed(4)}, ${parsed.lon.toFixed(4)}`,
    };
  }

  // 1. Photon (Komoot OSM geocoder, CORS-enabled)
  try {
    const pUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=1`;
    const pData = await fetchJsonWithTimeout(pUrl, 8000);
    const feat = pData?.features?.[0];
    if (feat?.geometry?.coordinates?.length >= 2) {
      const [lon, lat] = feat.geometry.coordinates;
      const props = feat.properties || {};
      const parts = [props.name, props.state, props.country].filter(Boolean);
      return {
        lat: Number(lat),
        lon: Number(lon),
        display_name: parts.length ? parts.join(", ") : query,
      };
    }
  } catch (err) {
    console.warn("Photon geocoding failed, trying Open-Meteo fallback:", err);
  }

  // 2. Open-Meteo Geocoding fallback (CORS-enabled)
  const mUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=1&format=json`;
  const mData = await fetchJsonWithTimeout(mUrl, 8000);
  const r0 = mData?.results?.[0];
  if (r0) {
    const parts = [r0.name, r0.admin1, r0.country].filter(Boolean);
    return {
      lat: Number(r0.latitude),
      lon: Number(r0.longitude),
      display_name: parts.length ? parts.join(", ") : query,
    };
  }
  return null;
}

async function handleSearch() {
  const q = el("place-search").value.trim();
  if (!q) {
    el("place-search-msg").textContent = "Enter a place name or latitude, longitude.";
    return;
  }
  el("place-search-msg").textContent = "Searching...";
  try {
    const data = await geocodeClient(q);
    if (!data) {
      el("place-search-msg").textContent = `No matching location found for '${q}'.`;
      return;
    }
    currentBbox = [
      +(data.lon - 0.06).toFixed(4),
      +Math.max(-90, data.lat - 0.06).toFixed(4),
      +(data.lon + 0.06).toFixed(4),
      +Math.min(90, data.lat + 0.06).toFixed(4),
    ];
    el("region-preset").value = "Select on Map / Custom AOI";
    toggleMapVisibility();
    syncInputsFromBbox();
    el("place-search-msg").textContent = `Centered a custom area on ${data.display_name}.`;
  } catch {
    el("place-search-msg").textContent = "Location lookup failed. Please retry or enter coordinates.";
  }
}

function isMemoryErrorMessage(msg) {
  return /out of memory|\boom\b|allocation failed|could not allocate|array buffer|invalid typed array length|rangeerror|memory/i.test(
    String(msg || "")
  );
}

function clearCancelTimer() {
  if (cancelFallbackTimer) {
    clearTimeout(cancelFallbackTimer);
    cancelFallbackTimer = null;
  }
}

function showStatus(msg, isError = false, options = null) {
  const box = el("status-box");
  box.textContent = msg;
  box.classList.remove("hidden", "error");
  if (isError) box.classList.add("error");

  if (options && options.offerLightRetry) {
    const actions = document.createElement("div");
    actions.className = "status-actions";
    const retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "btn-secondary btn-sm";
    retryBtn.textContent = "Retry in Light Mode (40 m)";
    retryBtn.addEventListener("click", () => {
      el("res").value = "40";
      updateTelemetryStrip();
      runAnalysis(LIGHT_MODE_PROFILE);
    });
    actions.appendChild(retryBtn);
    box.appendChild(actions);
  }
}

function renderAnalysisInfo(info) {
  const details = el("technical-details");
  const preview = el("tech-details-preview");
  const grid = el("analysis-info-grid");
  if (!info || typeof info !== "object") {
    details.classList.add("hidden");
    preview.textContent = "";
    grid.innerHTML = "";
    return;
  }

  const totalScenes = (info.baseline?.selected ?? 0) + (info.target?.selected ?? 0);
  preview.textContent = `${info.baseline_year} vs ${info.target_year} | ${info.resolution_m} m/px | ${totalScenes} scenes`;

  const formatSceneStats = (block) => {
    if (!block) return "N/A";
    const cloud = block.avg_cloud_cover_pct == null ? "N/A" : `${block.avg_cloud_cover_pct}%`;
    return `${block.selected} selected / ${block.discovered} discovered (avg cloud ${cloud})`;
  };
  const formatDates = (block) => {
    if (!block || !Array.isArray(block.dates) || block.dates.length === 0) return "N/A";
    if (block.dates.length <= 6) return block.dates.join(", ");
    return `${block.date_range} (${block.dates.length} dates)`;
  };

  const rows = [
    ["Years compared", `${info.baseline_year} vs ${info.target_year}`],
    ["Seasonal window", `${info.months_label} (months ${info.month_start}-${info.month_end})`],
    ["Resolution & mode", `${info.resolution_m} m/px (${info.device_mode})`],
    ["Baseline scenes", formatSceneStats(info.baseline)],
    ["Baseline dates", formatDates(info.baseline)],
    ["Target scenes", formatSceneStats(info.target)],
    ["Target dates", formatDates(info.target)],
    ["MGRS tile IDs", Array.isArray(info.mgrs_tiles) && info.mgrs_tiles.length > 0 ? info.mgrs_tiles.join(", ") : "N/A"],
    ["Cloud masking", `${info.cloud_masking}`],
    ["Cloud filter status", `${info.cloud_relaxation_status}`],
    ["Reference dataset", `${info.hansen_dataset}`],
  ];

  grid.innerHTML = "";
  for (const [label, value] of rows) {
    const wrap = document.createElement("div");
    wrap.className = "info-meta-item";
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    wrap.appendChild(dt);
    wrap.appendChild(dd);
    grid.appendChild(wrap);
  }
  details.open = false;
  details.classList.remove("hidden");
}

function drawRgbaToCanvas(canvas, width, height, rgba) {
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
}

const LAYER_ORDER = ["baselineRgb", "targetRgb", "dndvi", "dnbr", "confidence", "hansen"];

function clearResultMapOverlays() {
  overlayGeneration++;
  el("map-tools").classList.add("hidden");
  el("mapped-years").textContent = "";
  el("map-key").classList.add("hidden");
  if (resultsMap) {
    for (const key of Object.keys(resultOverlayLayers)) {
      const layer = resultOverlayLayers[key];
      if (layer && resultsMap.hasLayer(layer)) {
        resultsMap.removeLayer(layer);
      }
    }
    if (resultsBoundsRect && resultsMap.hasLayer(resultsBoundsRect)) {
      resultsMap.removeLayer(resultsBoundsRect);
      resultsBoundsRect = null;
    }
  }
  resultOverlayLayers = {};
  for (const u of resultOverlayUrls) {
    try {
      URL.revokeObjectURL(u);
    } catch {
      // Ignore revoke errors on already-released URLs
    }
  }
  resultOverlayUrls = [];
}

function gridBoundsWgs84(transform, width, height, crs) {
  const [originX, originY, pxW, pxH] = transform;
  const parsed = GeoUtils.parseEpsgUtm(crs);
  if (!parsed) {
    return [[currentBbox[1], currentBbox[0]], [currentBbox[3], currentBbox[2]]];
  }
  const corners = [
    [originX, originY],
    [originX + width * pxW, originY],
    [originX, originY + height * pxH],
    [originX + width * pxW, originY + height * pxH],
  ];
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [x, y] of corners) {
    const [lat, lon] = GeoUtils.utmToLatLon(x, y, parsed.zone, parsed.isNorth);
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  return [[minLat, minLon], [maxLat, maxLon]];
}

function ensureResultsMap() {
  initMap();
  resultsMap = map;
  return resultsMap;
}

function rgbaToObjectUrl(width, height, rgba) {
  return new Promise((resolve) => {
    const c = document.createElement("canvas");
    drawRgbaToCanvas(c, width, height, rgba);
    c.toBlob((blob) => {
      if (!blob) return resolve(null);
      const url = URL.createObjectURL(blob);
      resolve(url);
    }, "image/png");
  });
}

function syncResultLayerVisibility() {
  if (!resultsMap) return;
  const opacity = parseInt(el("map-opacity").value, 10) / 100;
  el("map-opacity-val").textContent = `${Math.round(opacity * 100)}%`;

  for (const name of LAYER_ORDER) {
    const layer = resultOverlayLayers[name];
    const cb = document.querySelector(`#layer-toggles input[data-layer="${name}"]`);
    if (!layer || !cb) continue;
    if (cb.checked) {
      if (!resultsMap.hasLayer(layer)) layer.addTo(resultsMap);
      layer.setOpacity(opacity);
      layer.bringToFront();
    } else if (resultsMap.hasLayer(layer)) {
      resultsMap.removeLayer(layer);
    }
  }
}

async function populateResultMapOverlays(r) {
  clearResultMapOverlays();
  if (!map) return;
  el("map-tools").classList.remove("hidden");
  el("mapped-years").textContent = r.years.join(" - ");
  el("map-key").classList.remove("hidden");
  const rMap = ensureResultsMap();
  const bounds = gridBoundsWgs84(r.transform, r.width, r.height, r.crs);
  const opacity = parseInt(el("map-opacity").value, 10) / 100;
  const generation = overlayGeneration;

  const layerDefs = [
    ["baselineRgb", r.rgbBRgba],
    ["targetRgb", r.rgbARgba],
    ["dndvi", r.dndviRgba],
    ["dnbr", r.dnbrRgba],
    ["confidence", r.confRgba],
    ["hansen", r.hansenLayerRgba],
  ];

  el("key-hansen").classList.toggle("hidden", !r.hansenLayerRgba);
  el("layer-hansen-wrap").classList.toggle("hidden", !r.hansenLayerRgba);
  const hansenCb = document.querySelector('#layer-toggles input[data-layer="hansen"]');
  if (hansenCb && !r.hansenLayerRgba) hansenCb.checked = false;

  const created = await Promise.all(
    layerDefs.map(async ([name, rgba]) => {
      if (!rgba) return null;
      const objUrl = await rgbaToObjectUrl(r.width, r.height, rgba);
      return objUrl ? [name, objUrl] : null;
    })
  );

  // If user started/cancelled another scan while encoding PNG blobs, revoke immediately
  if (generation !== overlayGeneration) {
    for (const item of created) {
      if (item) URL.revokeObjectURL(item[1]);
    }
    return;
  }

  for (const item of created) {
    if (!item) continue;
    const [name, objUrl] = item;
    resultOverlayUrls.push(objUrl);
    resultOverlayLayers[name] = L.imageOverlay(objUrl, bounds, { opacity, interactive: false });
  }

  resultsBoundsRect = L.rectangle(bounds, {
    color: "#267349",
    weight: 1.5,
    fill: false,
    dashArray: "4 4",
  }).addTo(rMap);

  syncResultLayerVisibility();
  frameSelection(bounds);
}

function renderConfidence(conf) {
  const card = el("confidence-card");
  const tbody = el("conf-table-body");
  const rulesDetails = el("classification-rules-details");
  const rulesBody = el("classification-rules-body");
  if (!conf || !conf.tiers) {
    card.classList.add("hidden");
    tbody.innerHTML = "";
    rulesBody.innerHTML = "";
    return;
  }

  tbody.innerHTML = "";

  const entries = [
    ["Low", "swatch-low", "conf-bar-low", conf.tiers.low, "Mild greenness change or later recovery"],
    ["Moderate", "swatch-mod", "conf-bar-mod", conf.tiers.moderate, "Drop in both greenness and moisture"],
    ["High", "swatch-high", "conf-bar-high", conf.tiers.high, "Sharp dual-signal drop or persistent multi-year loss"],
  ];

  for (const [label, swatchClass, barClass, stats, plainMeaning] of entries) {
    const tr = document.createElement("tr");

    const tdTier = document.createElement("td");
    tdTier.className = "conf-tier-cell";
    const sw = document.createElement("i");
    sw.className = `swatch ${swatchClass}`;
    sw.style.marginRight = "6px";
    sw.style.verticalAlign = "middle";
    tdTier.appendChild(sw);
    tdTier.appendChild(document.createTextNode(label));

    const tdMetric = document.createElement("td");
    tdMetric.className = "conf-metric-cell";
    const barWrap = document.createElement("div");
    barWrap.className = "conf-bar-wrap";
    const track = document.createElement("div");
    track.className = "conf-bar-track";
    const fill = document.createElement("div");
    fill.className = `conf-bar-fill ${barClass}`;
    const targetPct = Math.max(0, Math.min(100, Number(stats.pct) || 0));
    fill.style.width = "0%";
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        fill.style.width = `${targetPct}%`;
      });
    });
    track.appendChild(fill);
    const statLine = document.createElement("span");
    statLine.className = "conf-bar-stats";
    statLine.textContent = `${stats.ha.toLocaleString()} ha (${stats.pct}%)`;
    barWrap.appendChild(track);
    barWrap.appendChild(statLine);
    tdMetric.appendChild(barWrap);

    const tdMeaning = document.createElement("td");
    tdMeaning.textContent = plainMeaning;

    tr.appendChild(tdTier);
    tr.appendChild(tdMetric);
    tr.appendChild(tdMeaning);
    tbody.appendChild(tr);
  }

  // Exact spectral/temporal rules tucked inside collapsed drawer
  rulesBody.innerHTML = "";
  const intro = document.createElement("p");
  intro.style.margin = "0 0 6px";
  intro.textContent = conf.note || "Rule-based evidence tiers summing to 100% of detected canopy loss (not calibrated probabilities).";
  rulesBody.appendChild(intro);

  const ul = document.createElement("ul");
  for (const [tierLabel, ruleText] of [
    ["Low", conf.rules?.low || ""],
    ["Moderate", conf.rules?.moderate || ""],
    ["High", conf.rules?.high || ""],
  ]) {
    const li = document.createElement("li");
    const b = document.createElement("strong");
    b.textContent = `${tierLabel}: `;
    li.appendChild(b);
    li.appendChild(document.createTextNode(ruleText));
    ul.appendChild(li);
  }
  rulesBody.appendChild(ul);

  if (conf.reference_agreement) {
    const ra = conf.reference_agreement;
    const raNote = document.createElement("p");
    raNote.style.margin = "8px 0 0";
    raNote.textContent =
      `Hansen strict overlap (reported separately, not added to tier totals): ${ra.agreed_ha.toLocaleString()} ha ` +
      `(${ra.agreed_pct_of_detected}% of detected loss; Low: ${ra.by_tier_ha.low} ha, ` +
      `Moderate: ${ra.by_tier_ha.moderate} ha, High: ${ra.by_tier_ha.high} ha).`;
    rulesBody.appendChild(raNote);
  }

  rulesDetails.open = false;
  card.classList.remove("hidden");
}

function renderKeyFindings(r) {
  const f = r.facts;
  const [yBefore, yAfter] = r.years;
  const season = r.analysis_info?.months_label || "";
  const seasonText = season ? ` (${season})` : "";
  const highPct = r.confidence?.tiers?.high?.pct;
  const highText = typeof highPct === "number"
    ? `. Strong signals cover ${highPct}% of the flagged area`
    : "";

  const sentence1 =
    `We flagged ${f.canopy_loss_detected_ha.toLocaleString()} ha of possible canopy loss between ` +
    `${yBefore} and ${yAfter}${seasonText}${highText}.`;

  const agreedPct = r.confidence?.reference_agreement?.agreed_pct_of_detected;
  const agreedHa = r.confidence?.reference_agreement?.agreed_ha;
  const hansenMatchEl = el("m-hansen-match");
  let sentence2;
  const hansenHighlight = el("hansen-highlight");
  if (typeof agreedPct === "number" && r.hansen_ver) {
    if (hansenMatchEl) hansenMatchEl.textContent = `${agreedPct}%`;
    sentence2 =
      `We found ${f.disturbance_patches_count.toLocaleString()} patches covering ${f.percent_canopy_loss_detected}% of the starting canopy, with ` +
      `${agreedPct}% overlapping Hansen global reference data.`;
    const haNote = typeof agreedHa === "number" ? `${agreedHa.toLocaleString()} ha matched | ` : "";
    hansenHighlight.textContent = `${haNote}Hansen through ${r.last_year}. Overlap measures agreement between maps. It cannot tell you the accuracy or the cause of the change.`;
    hansenHighlight.classList.remove("hidden");
  } else {
    if (hansenMatchEl) hansenMatchEl.textContent = "N/A";
    sentence2 =
      `That spans ${f.disturbance_patches_count.toLocaleString()} disturbance patches ` +
      `(${f.percent_canopy_loss_detected}% of the baseline canopy).`;
    hansenHighlight.classList.add("hidden");
    hansenHighlight.textContent = "";
  }

  el("key-findings-text").textContent = f.canopy_loss_detected_ha ? `${sentence1} ${sentence2}` :
    "No canopy loss met these thresholds. Check image quality and seasonal coverage before concluding that the area was unchanged.";
  el("follow-up").textContent = "Compare the same patch in both images. Check for harvest, fire or seasonal change before interpreting a clearing as permanent.";
}

function downloadBeforeAfterPair(r) {
  if (!r || !r.rgbBRgba || !r.rgbARgba) return;
  const gap = 16;
  const pad = 16;
  const headerH = 38;
  const w = r.width;
  const h = r.height;
  const out = document.createElement("canvas");
  out.width = pad * 2 + w * 2 + gap;
  out.height = pad * 2 + headerH + h;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#fdfefb";
  ctx.fillRect(0, 0, out.width, out.height);

  ctx.fillStyle = "#10231a";
  ctx.font = "600 16px 'IBM Plex Sans', sans-serif";
  const [yBefore, yAfter] = r.years;
  ctx.fillText(`Baseline: ${yBefore}`, pad, pad + 22);
  ctx.fillText(`Target: ${yAfter}`, pad + w + gap, pad + 22);

  ctx.putImageData(new ImageData(r.rgbBRgba, w, h), pad, pad + headerH);
  ctx.putImageData(new ImageData(r.rgbARgba, w, h), pad + w + gap, pad + headerH);

  out.toBlob((blob) => {
    if (blob) downloadBlob(blob, "before_after_comparison.png", "image/png");
  }, "image/png");
}

function selectReportPanel(name) {
  document.querySelectorAll(".tab-btn").forEach(button => {
    const active = button.dataset.tab === name;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
    el("tab-" + button.dataset.tab).classList.toggle("active", active);
  });
}

function renderResults(r) {
  lastResult = r;
  reportArea = activeArea;
  if (!sameArea(reportArea)) {
    currentBbox = [...reportArea.bbox];
    el("region-preset").value = reportArea.region_name;
    syncInputsFromBbox();
  }
  const resultsBand = el("results");
  if (resultsBand) resultsBand.classList.remove("hidden");
  el("results-section").classList.remove("hidden");

  selectReportPanel("overlay");
  el("swipe-range").value = "50";
  el("swipe-range").dispatchEvent(new Event("input"));

  const warnBox = el("warnings-container");
  warnBox.innerHTML = "";
  (r.warnings || []).forEach((w) => {
    const div = document.createElement("div");
    div.className = "status-box";
    div.textContent = w;
    warnBox.appendChild(div);
  });

  const f = r.facts;
  el("m-baseline").textContent = f.baseline_canopy_ha.toLocaleString();
  el("m-loss").textContent = f.canopy_loss_detected_ha.toLocaleString();
  el("m-pct").textContent = `${f.percent_canopy_loss_detected}%`;
  el("m-patches").textContent = f.disturbance_patches_count.toLocaleString();
  el("m-co2").textContent = f.potential_co2_equiv_tonnes.toLocaleString();

  renderKeyFindings(r);
  renderAnalysisInfo(r.analysis_info);
  renderConfidence(r.confidence);

  // Print report header
  const [yBefore, yAfter] = r.years;
  el("report-title").textContent = f.region;
  el("report-meta").textContent = [`${yBefore} to ${yAfter}`, r.analysis_info?.months_label,
    r.analysis_info?.resolution_m && `${r.analysis_info.resolution_m} m/px`].filter(Boolean).join(" � ");
  el("print-report-title").textContent = `${f.region} (${yBefore} vs ${yAfter})`;
  el("print-report-meta").textContent =
    `Generated ${new Date().toISOString().slice(0, 10)} | Resolution: ${r.analysis_info?.resolution_m ?? ""} m/px | ` +
    `Projection: ${r.crs} | Hansen: ${r.analysis_info?.hansen_dataset ?? "N/A"}`;

  drawRgbaToCanvas(el("overlay-img"), r.width, r.height, r.overlayRgba);
  el("overlay-caption").textContent =
    `Red overlay indicates spectral canopy loss detected between ${yBefore} and ${yAfter} (${r.width}x${r.height} px, ${r.crs}).`;

  // Split comparison canvases
  drawRgbaToCanvas(el("swipe-after"), r.width, r.height, r.rgbARgba);
  drawRgbaToCanvas(el("swipe-before"), r.width, r.height, r.rgbBRgba);
  el("swipe-label-b").textContent = `${yBefore} (${r.scenes[0]} SCENES)`;
  el("swipe-label-a").textContent = `${yAfter} (${r.scenes[1]} SCENES)`;
  drawRgbaToCanvas(el("side-before"), r.width, r.height, r.rgbBRgba);
  drawRgbaToCanvas(el("side-after"), r.width, r.height, r.rgbARgba);
  el("side-before-cap").textContent = `Baseline Composite: ${yBefore}`;
  el("side-after-cap").textContent = `Target Composite: ${yAfter}`;

  // Timeline
  const hasTl = r.tl && r.tl.framesRgba.length > 1;
  el("tab-btn-timeline").classList.toggle("hidden", !hasTl);
  el("dl-gif-btn").classList.add("hidden"); // Phase 1: GIF export deferred
  if (hasTl) {
    const slider = el("tl-year-slider");
    slider.min = 0;
    slider.max = r.tl.years.length - 1;
    slider.value = r.tl.years.length - 1;
    const updateTlFrame = () => {
      const idx = parseInt(slider.value, 10);
      const yr = r.tl.years[idx];
      el("tl-year-val").textContent = yr;
      drawRgbaToCanvas(el("tl-frame-img"), r.width, r.height, r.tl.framesRgba[idx]);
      el("tl-frame-cap").textContent =
        `Cumulative canopy loss detected from ${yBefore} through ${yr}: ${r.tl.ha[idx].toLocaleString()} ha`;
    };
    slider.oninput = updateTlFrame;
    updateTlFrame();

    if (tlChart) tlChart.destroy();
    if (window.Chart) tlChart = new Chart(el("tl-chart"), {
      type: "line",
      options: { color: "#d5e1dc", scales: { x: { ticks: { color: "#bbc6ce" } }, y: { ticks: { color: "#bbc6ce" } } } },
      data: {
        labels: r.tl.years,
        datasets: [{
          label: `Cumulative Canopy Loss since ${yBefore} (ha)`,
          data: r.tl.ha,
          borderColor: "#ffffff",
          backgroundColor: "rgba(155,232,244,0.12)",
          fill: true,
          tension: 0.2,
        }],
      },
    });
  }

  // Hansen validation
  const hasHansen = Boolean(r.acc);
  el("tab-btn-hansen").classList.toggle("hidden", !hasHansen);
  el("tab-hansen").classList.toggle("print-hidden-hansen", !hasHansen);
  if (hasHansen) {
    const fillScoreGrid = (gridId, prefix, scores) => {
      el(gridId).innerHTML = [
        ["PRECISION", scores.precision],
        ["RECALL", scores.recall],
        ["F1 SCORE", scores.f1],
        ["IoU", scores.iou],
      ]
        .map(([k, v]) => `<div class="metric-card"><div class="metric-label">${prefix} ${k}</div><div class="metric-val">${v}</div></div>`)
        .join("");
    };
    fillScoreGrid("hansen-strict-grid", "STRICT", r.acc.strict);
    fillScoreGrid("hansen-buf-grid", "BUFFERED", r.acc.buffered);
    const agreedPct = r.confidence?.reference_agreement?.agreed_pct_of_detected;
    const agreedLabel = typeof agreedPct === "number"
      ? `${agreedPct}% overlap with Hansen global reference data`
      : "Compared against Hansen global reference data";
    el("hansen-tab-summary").textContent = `${agreedLabel}${r.hansen_ver ? ` (${r.hansen_ver}, through ${r.last_year})` : ""}.`;
    el("validation-scorecard-details").open = false;
    if (r.accImgRgba) {
      drawRgbaToCanvas(el("hansen-img"), r.width, r.height, r.accImgRgba);
    }
    const verText = r.hansen_ver ? ` (${r.hansen_ver}, through ${r.last_year})` : "";
    const haText = typeof r.acc.hansen_loss_ha === "number"
      ? ` | Hansen strict loss: ${r.acc.hansen_loss_ha.toLocaleString()} ha`
      : "";
    el("hansen-caption").textContent =
      `Green = Agreement with Hansen GFC${verText} | Red = Flagged only by Sentinel-2 | Blue = Flagged only by Hansen GFC${haText}`;
  }

  if (sameArea(reportArea)) populateResultMapOverlays(r);
  window.dispatchEvent(
    new CustomEvent("ds:results-ready", {
      detail: {
        baseline: f.baseline_canopy_ha,
        loss: f.canopy_loss_detected_ha,
        pct: f.percent_canopy_loss_detected,
        patches: f.disturbance_patches_count,
        co2: f.potential_co2_equiv_tonnes,
        hansenMatch: r.confidence?.reference_agreement?.agreed_pct_of_detected ?? null,
      },
    })
  );
}

function setRunningState(running) {
  const btn = el("run-btn");
  const cancelBtn = el("cancel-btn");
  btn.disabled = running;
  const resultsBand = el("results");
  if (resultsBand) resultsBand.classList.toggle("hidden", running || !lastResult);
  el("results-section").classList.toggle("hidden", running || !lastResult);
  el("map-report").classList.toggle("hidden", running || !lastResult);
  el("start-scan").querySelector("span").textContent = running ? "View progress" : "Start scanning";
  el("start-scan").href = running ? "#status-box" : "#workspace";
  const resultsLink = document.querySelector("a[data-results]");
  if (resultsLink) {
    resultsLink.classList.toggle("hidden", !running && !lastResult);
    resultsLink.href = running ? "#status-box" : "#results";
    resultsLink.textContent = running ? "Progress" : "Results";
  }
  btn.classList.toggle("is-scanning", running);
  btn.textContent = running ? "Scanning." : "Run analysis";
  if (cancelBtn) {
    cancelBtn.classList.toggle("hidden", !running);
    cancelBtn.disabled = false;
    cancelBtn.textContent = "Cancel";
  }
  el("engine-status").innerHTML = running
    ? "<i></i> Scanning imagery"
    : "<i></i> Ready to scan";
  window.dispatchEvent(new CustomEvent("ds:scan-state", { detail: { running } }));
}

function cancelAnalysis() {
  clearResultMapOverlays();
  if (!analysisWorker) {
    clearCancelTimer();
    setRunningState(false);
    showStatus("Analysis cancelled.");
    return;
  }
  const reqId = activeRequestId;
  const cancelBtn = el("cancel-btn");
  if (cancelBtn) {
    cancelBtn.disabled = true;
    cancelBtn.textContent = "Cancelling...";
  }
  showStatus("Cancelling in-flight requests...");
  analysisWorker.postMessage({ type: "cancel", requestId: reqId });

  clearCancelTimer();
  cancelFallbackTimer = setTimeout(() => {
    cancelFallbackTimer = null;
    if (analysisWorker) {
      analysisWorker.terminate();
      analysisWorker = null;
    }
    activeRequestId += 1;
    setRunningState(false);
    showStatus("Analysis cancelled.");
  }, 2500);
}

function ensureWorker() {
  if (analysisWorker) return analysisWorker;
  analysisWorker = new Worker("./js/worker.js?v=23");

  analysisWorker.onmessage = (ev) => {
    const msg = ev.data;
    if (!msg || msg.requestId !== activeRequestId) return;

    if (msg.type === "progress") {
      if (window.scanProgress) window.scanProgress(msg.message);
      else showStatus(msg.message);
      return;
    }
    if (msg.type === "cancelled") {
      clearCancelTimer();
      activeRequestId += 1;
      setRunningState(false);
      showStatus("Analysis cancelled.");
      return;
    }
    if (msg.type === "done") {
      clearCancelTimer();
      el("status-box").classList.add("hidden");
      renderResults(msg.result);
      window.dispatchEvent(new CustomEvent("ds:report"));
      setRunningState(false);
      el("results-section").scrollIntoView();
      return;
    }
    if (msg.type === "error") {
      clearCancelTimer();
      const errMsg = msg.error || "Analysis failed.";
      const offerRetry = activeRunMode === "standard" && isMemoryErrorMessage(errMsg);
      const displayMsg = offerRetry
        ? `${errMsg} You can retry in Light Mode (40 m) to reduce browser memory usage.`
        : errMsg;
      showStatus(displayMsg, true, { offerLightRetry: offerRetry });
      setRunningState(false);
    }
  };

  analysisWorker.onerror = (err) => {
    clearCancelTimer();
    console.error("Worker error:", err);
    const offerRetry = activeRunMode === "standard";
    const baseMsg = `Browser satellite worker terminated unexpectedly (${err?.message || "possible out-of-memory error"}).`;
    showStatus(
      offerRetry
        ? `${baseMsg} Retry in Light Mode (40 m) to lower peak memory usage.`
        : `${baseMsg} Please retry with a smaller area.`,
      true,
      { offerLightRetry: offerRetry }
    );
    activeRequestId += 1;
    setRunningState(false);
    if (analysisWorker) {
      analysisWorker.terminate();
      analysisWorker = null;
    }
  };

  return analysisWorker;
}

function runAnalysis(profileOverride = null) {
  const effectiveProfile =
    profileOverride && (profileOverride.mode === "standard" || profileOverride.mode === "light")
      ? profileOverride
      : STANDARD_PROFILE;
  activeRunMode = effectiveProfile.mode;
  const payload = {
    type: "analyze",
    requestId: ++activeRequestId,
    bbox: [...currentBbox],
    region_name: el("region-preset").value,
    y1: parseInt(el("y1").value, 10),
    y2: parseInt(el("y2").value, 10),
    m1: parseInt(el("m1").value, 10),
    m2: parseInt(el("m2").value, 10),
    res: parseInt(el("res").value, 10),
    max_cloud: parseInt(el("max-cloud").value, 10),
    timeline: el("timeline").checked,
    check_acc: el("check-acc").checked,
    forest_thresh: parseFloat(el("forest-thresh").value),
    min_drop: parseFloat(el("min-drop").value),
    biomass: parseInt(el("biomass").value, 10),
    device_profile: effectiveProfile,
  };

  const errors = GeoUtils.validateRunParams(
    payload.bbox,
    payload.y1,
    payload.y2,
    payload.m1,
    payload.m2,
    payload.res,
    payload.timeline
  );
  if (errors.length > 0) {
    showStatus(errors.join(" "), true);
    return;
  }

  activeArea = payload;
  clearResultMapOverlays();
  setRunningState(true);
  showStatus("Finding satellite images for the selected years.");
  el("status-box").scrollIntoView({ block: "nearest" });

  try {
    const worker = ensureWorker();
    worker.postMessage(payload);
  } catch (err) {
    clearCancelTimer();
    const errMsg = `Could not start browser worker (${err?.message || "unsupported"}).`;
    showStatus(errMsg, true, { offerLightRetry: activeRunMode === "standard" && isMemoryErrorMessage(errMsg) });
    setRunningState(false);
  }
}

function downloadBlob(content, filename, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function init() {
  const tipMessage = el("tip-message");
  if (tipMessage) {
    const updateTipNotes = () => {
      document.querySelectorAll(".tip-amounts a").forEach((link) => {
        const base = link.dataset.baseHref || link.getAttribute("href");
        link.dataset.baseHref = base;
        const message = tipMessage.value.trim().replace(/\s+/g, " ");
        link.setAttribute("href", message
          ? base.replace(/tn=[^&]*/, `tn=${encodeURIComponent(`Deforestation Scanner support - ${message}`)}`)
          : base);
      });
    };
    tipMessage.addEventListener("input", updateTipNotes);
  }
  el("y1").max = appConfig.current_year;
  el("y2").max = appConfig.current_year;
  el("footer-copy").innerHTML = `&copy; ${appConfig.current_year} ${appConfig.app_name}`;

  const presetSel = el("region-preset");
  const customName = "Select on Map / Custom AOI";
  [customName, ...Object.keys(appConfig.regions).filter((name) => name !== customName)].forEach((name) => {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name.replace("Select on Map / Custom AOI", "Custom area").replace(" PEKB Mine", "");
    presetSel.appendChild(opt);
  });

  // Keep the original select as the scanner's state source while presenting a styled list.
  presetSel.value = "Hasdeo Arand PEKB Mine, India";
  const pickerButton = el("region-picker-button");
  const pickerList = el("region-picker-list");
  const updatePicker = () => {
    pickerButton.firstChild.textContent = `${presetSel.selectedOptions[0]?.textContent || "Custom area"} `;
    pickerList.querySelectorAll("[role=option]").forEach((item) => {
      item.setAttribute("aria-selected", String(item.dataset.value === presetSel.value));
    });
  };
  const closePicker = () => {
    pickerList.hidden = true;
    pickerButton.setAttribute("aria-expanded", "false");
  };
  [...presetSel.options].forEach((option) => {
    const item = document.createElement("button");
    item.type = "button";
    item.className = "region-picker-option";
    item.setAttribute("role", "option");
    item.dataset.value = option.value;
    item.textContent = option.textContent;
    item.addEventListener("click", () => {
      presetSel.value = option.value;
      presetSel.dispatchEvent(new Event("change"));
      closePicker();
      pickerButton.focus();
    });
    pickerList.appendChild(item);
  });
  pickerButton.addEventListener("click", () => {
    pickerList.hidden = !pickerList.hidden;
    pickerButton.setAttribute("aria-expanded", String(!pickerList.hidden));
  });
  pickerButton.addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      pickerList.hidden = false;
      pickerButton.setAttribute("aria-expanded", "true");
      const selected = [...pickerList.children].findIndex((node) => node.dataset.value === presetSel.value);
      pickerList.children[Math.max(0, selected)]?.focus();
    }
  });
  pickerList.addEventListener("keydown", (event) => {
    if (event.key === "Escape") { closePicker(); pickerButton.focus(); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const items = [...pickerList.children];
      items[(items.indexOf(document.activeElement) + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".region-picker")) closePicker();
  });
  presetSel.addEventListener("change", updatePicker);
  new MutationObserver(updatePicker).observe(presetSel, { attributes: true, attributeFilter: ["value"] });
  updatePicker();

  const firstBbox = appConfig.regions[presetSel.value];
  if (firstBbox) currentBbox = [...firstBbox];

  // Months
  MONTH_NAMES.forEach((m, i) => {
    el("m1").add(new Option(m, i + 1));
    el("m2").add(new Option(m, i + 1));
  });
  el("m1").value = "10";
  el("m2").value = "12";
  const updateMonthLabel = () => {
    const a = parseInt(el("m1").value, 10);
    const b = parseInt(el("m2").value, 10);
    el("months-display").textContent = `${MONTH_NAMES[a - 1]} - ${MONTH_NAMES[b - 1]}`;
    updateAdvancedSummary();
  };
  el("m1").addEventListener("change", updateMonthLabel);
  el("m2").addEventListener("change", updateMonthLabel);
  el("max-cloud").addEventListener("input", updateAdvancedSummary);
  el("max-cloud").addEventListener("change", updateAdvancedSummary);

  el("y2").addEventListener("input", () => {
    el("hansen-year-note").classList.toggle("hidden", parseInt(el("y2").value, 10) <= 2025);
  });
  el("hansen-year-note").classList.toggle("hidden", parseInt(el("y2").value, 10) <= 2025);

  presetSel.addEventListener("change", () => {
    el("place-search").value = "";
    el("place-search-msg").textContent = "";
    const b = appConfig.regions[presetSel.value];
    const defaults = appConfig.preset_defaults?.[presetSel.value];
    if (defaults) {
      el("y1").value = String(defaults.y1);
      el("y2").value = String(defaults.y2);
      el("m1").value = String(defaults.m1);
      el("m2").value = String(defaults.m2);
      updateMonthLabel();
      el("hansen-year-note").classList.toggle("hidden", defaults.y2 <= 2025);
    }
    if (b) {
      currentBbox = [...b];
      syncInputsFromBbox();
    }
    toggleMapVisibility();
  });

  ["aoi-west", "aoi-south", "aoi-east", "aoi-north"].forEach((id) => {
    el(id).addEventListener("change", () => {
      currentBbox = [
        parseFloat(el("aoi-west").value),
        parseFloat(el("aoi-south").value),
        parseFloat(el("aoi-east").value),
        parseFloat(el("aoi-north").value),
      ];
      el("region-preset").value = "Select on Map / Custom AOI";
      toggleMapVisibility();
      syncInputsFromBbox();
    });
  });

  el("res").addEventListener("change", updateTelemetryStrip);
  el("search-btn").addEventListener("click", handleSearch);
  el("place-search").addEventListener("keydown", (e) => {
    if (e.key === "Enter") handleSearch();
  });

  el("forest-thresh").addEventListener("input", (e) => {
    el("forest-thresh-val").textContent = parseFloat(e.target.value).toFixed(2);
  });
  el("min-drop").addEventListener("input", (e) => {
    el("min-drop-val").textContent = parseFloat(e.target.value).toFixed(2);
  });
  el("biomass").addEventListener("input", (e) => {
    el("biomass-val").textContent = e.target.value;
  });

  el("run-btn").addEventListener("click", () => runAnalysis());
  el("cancel-btn").addEventListener("click", cancelAnalysis);
  const caseScanBtn = el("case-scan");
  if (caseScanBtn) {
    caseScanBtn.addEventListener("click", () => {
      const hasdeoName = "Hasdeo Arand PEKB Mine, India";
      el("region-preset").value = hasdeoName;
      el("region-preset").dispatchEvent(new Event("change"));
    });
  }

  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      selectReportPanel(btn.dataset.tab);
      if (btn.dataset.tab === "map" && map) {
        if (reportArea && !sameArea(reportArea)) {
          currentBbox = [...reportArea.bbox];
          el("region-preset").value = reportArea.region_name;
          // Restore the scan's settings with its footprint and overlays.
          for (const id of ["y1", "y2", "m1", "m2", "res", "max-cloud", "forest-thresh", "min-drop", "biomass"]) {
            el(id).value = String(reportArea[id.replace("-", "_")]);
            el(id).dispatchEvent(new Event("input"));
          }
          el("timeline").checked = reportArea.timeline;
          el("check-acc").checked = reportArea.check_acc;
          updateMonthLabel();
          el("place-search").value = "";
          el("place-search-msg").textContent = "Showing the area from your last scan.";
          syncInputsFromBbox();
        }
        if (lastResult && !resultsBoundsRect) populateResultMapOverlays(lastResult);
        el("map-section").scrollIntoView();
        setTimeout(() => {
          map.invalidateSize();
          if (resultsBoundsRect) {
            frameSelection(resultsBoundsRect.getBounds());
          }
        }, 250);
      }
    });
  });

  // Interactive results map controls
  document.querySelectorAll('#layer-toggles input[data-layer]').forEach((cb) => {
    cb.addEventListener("change", syncResultLayerVisibility);
  });
  el("map-opacity").addEventListener("input", syncResultLayerVisibility);

  // Swipe slider
  el("swipe-range").addEventListener("input", (e) => {
    const v = e.target.value;
    el("swipe-before").style.clipPath = `inset(0 ${100 - v}% 0 0)`;
    el("swipe-line").style.left = `${v}%`;
    el("swipe-handle").style.left = `${v}%`;
  });

  // Client-side Blob downloads
  el("dl-md").addEventListener("click", () => {
    if (!lastResult) return;
    const md = ExportUtils.makeMarkdown(lastResult, el("field-notes").value);
    downloadBlob(md, "canopy_loss_report.md", "text/markdown;charset=utf-8");
  });
  el("dl-csv").addEventListener("click", () => {
    if (!lastResult) return;
    const csv = ExportUtils.makeMetricsCsv(lastResult);
    downloadBlob(csv, "canopy_loss_metrics.csv", "text/csv;charset=utf-8");
  });
  el("dl-png").addEventListener("click", () => {
    if (!lastResult) return;
    el("overlay-img").toBlob((blob) => {
      if (blob) downloadBlob(blob, "canopy_loss_detected.png", "image/png");
    }, "image/png");
  });
  el("dl-geojson").addEventListener("click", () => {
    if (!lastResult) return;
    const geojson = ExportUtils.maskToGeoJson(
      lastResult.lossMask,
      lastResult.width,
      lastResult.height,
      lastResult.transform,
      lastResult.crs,
      lastResult.haPx,
      lastResult.analysis_info,
      lastResult.confidence
    );
    downloadBlob(geojson, "canopy_loss_detected.geojson", "application/geo+json");
  });
  // Auto-expand collapsed result drawers when printing PDF reports
  let priorDrawerStates = null;
  const printDrawerIds = ["technical-details", "classification-rules-details", "validation-scorecard-details"];
  const expandDrawersForPrint = () => {
    if (!priorDrawerStates) {
      priorDrawerStates = printDrawerIds.map((id) => {
        const node = el(id);
        return [id, node ? node.open : false];
      });
    }
    for (const id of printDrawerIds) {
      const node = el(id);
      if (node && !node.classList.contains("hidden")) node.open = true;
    }
  };
  const restoreDrawersAfterPrint = () => {
    if (!priorDrawerStates) return;
    for (const [id, wasOpen] of priorDrawerStates) {
      const node = el(id);
      if (node) node.open = wasOpen;
    }
    priorDrawerStates = null;
  };
  window.addEventListener("beforeprint", expandDrawersForPrint);
  window.addEventListener("afterprint", restoreDrawersAfterPrint);

  el("dl-png-pair").addEventListener("click", () => downloadBeforeAfterPair(lastResult));
  el("dl-print").addEventListener("click", () => {
    if (!lastResult) return;
    expandDrawersForPrint();
    window.print();
  });

  // Accessible native <dialog> modals
  const bindDialog = (triggerId, dialogId) => {
    const trigger = el(triggerId);
    const dialog = el(dialogId);
    if (!trigger || !dialog) return;
    trigger.addEventListener("click", () => {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    });
    dialog.addEventListener("click", (ev) => {
      if (ev.target === dialog) dialog.close();
    });
  };
  bindDialog("open-privacy", "privacy-dialog");
  bindDialog("open-terms", "terms-dialog");
  document.querySelectorAll("[data-close-dialog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const dialog = el(btn.dataset.closeDialog);
      if (dialog && typeof dialog.close === "function") dialog.close();
    });
  });

  if (isTouchMobileViewport()) {
    el("res").value = "40";
  }
  if (!window.L?.Control?.Draw) {
    el("tab-btn-map").classList.add("hidden");
    syncInputsFromBbox();
    el("map").textContent = "Map unavailable. Select a region or enter coordinates in Expert settings.";
    return;
  }
  initMap();
  syncInputsFromBbox();
  if ("ResizeObserver" in window) {
    new ResizeObserver(() => map.invalidateSize({ pan: false })).observe(el("map"));
  }
  updateAdvancedSummary();
  setTimeout(() => { if (map) map.invalidateSize(); }, 250);
  let mapResizeTimer = null;
  window.addEventListener("resize", () => {
    clearTimeout(mapResizeTimer);
    mapResizeTimer = setTimeout(() => { if (map) { map.invalidateSize(); frameSelection(aoiRect.getBounds()); } }, 150);
  }, { passive: true });
}

init();
