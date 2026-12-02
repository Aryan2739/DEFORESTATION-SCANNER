const MONTH_NAMES = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

let appConfig = null;
let currentBbox = [82.775, 22.795, 82.845, 22.854];
let map = null;
let aoiRect = null;
let drawnItems = null;
let lastResult = null;
let tlChart = null;

const el = (id) => document.getElementById(id);

function calcAreaKm2(bbox) {
  const [w, s, e, n] = bbox;
  if (e <= w || n <= s) return 0;
  const latRad = ((s + n) / 2) * (Math.PI / 180);
  const wKm = (e - w) * 111.32 * Math.cos(latRad);
  const hKm = (n - s) * 110.57;
  return Math.max(0, wKm * hKm);
}

function utmCrs(bbox) {
  const lon = (bbox[0] + bbox[2]) / 2;
  const lat = (bbox[1] + bbox[3]) / 2;
  const zone = Math.max(1, Math.min(60, Math.floor((lon + 180) / 6) + 1));
  return `EPSG:${(lat >= 0 ? 32600 : 32700) + zone}`;
}

function updateTelemetryStrip() {
  const res = parseInt(el("res").value, 10);
  const maxKm2 = (appConfig?.max_area_by_res?.[res]) || 500;
  const area = calcAreaKm2(currentBbox);
  const crs = utmCrs(currentBbox);
  const [w, s, e, n] = currentBbox;
  el("telemetry-text").innerHTML =
    `<b>Area bounds</b> [${w.toFixed(4)}E, ${s.toFixed(4)}N, ${e.toFixed(4)}E, ${n.toFixed(4)}N] &nbsp;|&nbsp; ` +
    `<b>Projection</b> ${crs} &nbsp;|&nbsp; <b>Footprint</b> ${area.toFixed(1)} km&sup2; (Limit at ${res}m: ${maxKm2} km&sup2;)`;
  const cLat = (s + n) / 2;
  const cLon = (w + e) / 2;
  el("osm-link").href = `https://www.openstreetmap.org/#map=12/${cLat.toFixed(4)}/${cLon.toFixed(4)}`;
}

function syncInputsFromBbox() {
  el("aoi-west").value = currentBbox[0].toFixed(3);
  el("aoi-south").value = currentBbox[1].toFixed(3);
  el("aoi-east").value = currentBbox[2].toFixed(3);
  el("aoi-north").value = currentBbox[3].toFixed(3);
  updateTelemetryStrip();
  if (map && aoiRect) {
    const bounds = [[currentBbox[1], currentBbox[0]], [currentBbox[3], currentBbox[2]]];
    aoiRect.setBounds(bounds);
    map.fitBounds(bounds, { padding: [30, 30] });
  }
}

function initMap() {
  if (map) {
    setTimeout(() => map.invalidateSize(), 100);
    return;
  }
  const [w, s, e, n] = currentBbox;
  map = L.map("map", { center: [(s + n) / 2, (w + e) / 2], zoom: 11 });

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
    { collapsed: false }
  ).addTo(map);

  aoiRect = L.rectangle([[s, w], [n, e]], {
    color: "#267349",
    weight: 2,
    fillColor: "#267349",
    fillOpacity: 0.12,
  }).addTo(map);

  drawnItems = new L.FeatureGroup().addTo(map);
  const drawControl = new L.Control.Draw({
    draw: {
      polyline: false,
      polygon: false,
      circle: false,
      marker: false,
      circlemarker: false,
      rectangle: { shapeOptions: { color: "#1f5c3f", weight: 2 } },
    },
    edit: { featureGroup: drawnItems, edit: false, remove: true },
  });
  map.addControl(drawControl);

  map.on(L.Draw.Event.CREATED, (ev) => {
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
  const selected = el("region-preset").value;
  const isCustom = appConfig.regions[selected] === null;
  el("map-section").classList.toggle("hidden", !isCustom);
  if (isCustom) {
    initMap();
  }
}

async function handleSearch() {
  const q = el("place-search").value.trim();
  if (!q) {
    el("place-search-msg").textContent = "Enter a place name or latitude, longitude.";
    return;
  }
  el("place-search-msg").textContent = "Searching...";
  try {
    const resp = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
    const data = await resp.json();
    if (!resp.ok) {
      el("place-search-msg").textContent = data.detail || "Location not found.";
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
    el("place-search-msg").textContent = "Location lookup failed. Please retry.";
  }
}

function showStatus(msg, isError = false) {
  const box = el("status-box");
  box.textContent = msg;
  box.classList.remove("hidden", "error");
  if (isError) box.classList.add("error");
}

function renderResults(r) {
  lastResult = r;
  el("empty-state").classList.add("hidden");
  el("results-section").classList.remove("hidden");

  // Reset to Canopy Loss Overlay tab on every new scan so hidden tabs don't stay active
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  document.querySelector('.tab-btn[data-tab="overlay"]').classList.add("active");
  el("tab-overlay").classList.add("active");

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

  el("summary-text").textContent = r.summary;
  if (r.ai_briefing) {
    el("ai-briefing-text").textContent = `Server Briefing: ${r.ai_briefing}`;
    el("ai-briefing-text").classList.remove("hidden");
  } else {
    el("ai-briefing-text").classList.add("hidden");
  }

  const [yBefore, yAfter] = r.years;
  el("overlay-img").src = `data:image/jpeg;base64,${r.overlay_b64}`;
  el("overlay-caption").textContent = `Red overlay indicates spectral canopy loss detected between ${yBefore} and ${yAfter}.`;

  // Split comparison
  el("swipe-after").src = `data:image/jpeg;base64,${r.rgb_a_b64}`;
  el("swipe-before").src = `data:image/jpeg;base64,${r.rgb_b_b64}`;
  el("swipe-label-b").textContent = `${yBefore} (${r.scenes[0]} SCENES)`;
  el("swipe-label-a").textContent = `${yAfter} (${r.scenes[1]} SCENES)`;
  el("side-before").src = `data:image/jpeg;base64,${r.rgb_b_b64}`;
  el("side-after").src = `data:image/jpeg;base64,${r.rgb_a_b64}`;
  el("side-before-cap").textContent = `Baseline Composite: ${yBefore}`;
  el("side-after-cap").textContent = `Target Composite: ${yAfter}`;

  // Timeline
  const hasTl = r.tl && r.tl.frames_b64.length > 1;
  el("tab-btn-timeline").classList.toggle("hidden", !hasTl);
  if (hasTl) {
    const slider = el("tl-year-slider");
    slider.min = 0;
    slider.max = r.tl.years.length - 1;
    slider.value = r.tl.years.length - 1;
    const updateTlFrame = () => {
      const idx = parseInt(slider.value, 10);
      const yr = r.tl.years[idx];
      el("tl-year-val").textContent = yr;
      el("tl-frame-img").src = `data:image/jpeg;base64,${r.tl.frames_b64[idx]}`;
      el("tl-frame-cap").textContent = `Cumulative canopy loss detected from ${yBefore} through ${yr}: ${r.tl.ha[idx].toLocaleString()} ha`;
    };
    slider.oninput = updateTlFrame;
    updateTlFrame();

    if (tlChart) tlChart.destroy();
    tlChart = new Chart(el("tl-chart"), {
      type: "line",
      data: {
        labels: r.tl.years,
        datasets: [{
          label: `Cumulative Canopy Loss since ${yBefore} (ha)`,
          data: r.tl.ha,
          borderColor: "#267349",
          backgroundColor: "rgba(38,115,73,0.12)",
          fill: true,
          tension: 0.2,
        }],
      },
    });
    el("dl-gif-btn").classList.toggle("hidden", !r.gif_b64);
  }

  // Hansen validation
  const hasHansen = Boolean(r.acc);
  el("tab-btn-hansen").classList.toggle("hidden", !hasHansen);
  if (hasHansen) {
    const fillScoreGrid = (gridId, prefix, scores) => {
      el(gridId).innerHTML = [
        ["PRECISION", scores.precision],
        ["RECALL", scores.recall],
        ["F1 SCORE", scores.f1],
        ["IoU", scores.iou],
      ].map(([k, v]) => `<div class="metric-card"><div class="metric-label">${prefix} ${k}</div><div class="metric-val">${v}</div></div>`).join("");
    };
    fillScoreGrid("hansen-strict-grid", "STRICT", r.acc.strict);
    fillScoreGrid("hansen-buf-grid", "BUFFERED", r.acc.buffered);
    if (r.acc_img_b64) {
      el("hansen-img").src = `data:image/jpeg;base64,${r.acc_img_b64}`;
    }
  }
}

async function runAnalysis() {
  const btn = el("run-btn");
  btn.disabled = true;
  btn.textContent = "Running analysis...";
  el("engine-status").innerHTML = "<i></i> PROCESSING SATELLITE IMAGERY";
  showStatus("Querying Microsoft Planetary Computer Sentinel-2 L2A & computing composites... This may take 15-45 seconds.");

  const payload = {
    bbox: currentBbox,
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
  };

  try {
    const startResp = await fetch("/api/analyze", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const startText = await startResp.text();
    let startData = {};
    try { startData = JSON.parse(startText); } catch {}
    if (!startResp.ok) {
      showStatus(startData.detail || `Server error (${startResp.status}).`, true);
      return;
    }

    const jobId = startData.job_id;
    let netRetries = 0;
    while (true) {
      await new Promise((r) => setTimeout(r, 2000));
      let pollResp;
      try {
        pollResp = await fetch(`/api/jobs/${jobId}`);
        netRetries = 0;
      } catch (pollErr) {
        netRetries += 1;
        if (netRetries <= 5) {
          showStatus(`Reconnecting to analysis server (${netRetries}/5)...`);
          continue;
        }
        throw pollErr;
      }
      const pollText = await pollResp.text();
      let pollData = {};
      try {
        pollData = JSON.parse(pollText);
      } catch {
        showStatus(`Server returned HTTP ${pollResp.status} (likely out of memory on 512 MB tier — try 40 m resolution or a smaller area).`, true);
        return;
      }

      if (!pollResp.ok) {
        showStatus(pollData.detail || `Server error (${pollResp.status}).`, true);
        return;
      }

      if (pollData.status === "done") {
        el("status-box").classList.add("hidden");
        renderResults(pollData.result);
        el("results-section").scrollIntoView({ behavior: "smooth" });
        return;
      }
      if (pollData.status === "error") {
        showStatus(pollData.error || "Analysis failed.", true);
        return;
      }
      if (pollData.progress) {
        showStatus(pollData.progress);
      }
    }
  } catch (err) {
    showStatus(`Connection interrupted (${err?.message || "network error"}). Please retry with 40 m resolution or a smaller area.`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Run analysis";
    el("engine-status").innerHTML = "<i></i> ANALYSIS ENGINE READY";
  }
}

function downloadBlob(content, filename, mime) {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function b64ToBlob(b64, mime) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

async function init() {
  const resp = await fetch("/api/config");
  appConfig = await resp.json();

  el("hero-before").src = appConfig.hero_before_url;
  el("hero-after").src = appConfig.hero_after_url;
  el("y1").max = appConfig.current_year;
  el("y2").max = appConfig.current_year;
  el("footer-copy").innerHTML = `&copy; ${appConfig.current_year} ${appConfig.app_name}`;
  el("contact-link").href = `mailto:${appConfig.contact_email}`;
  el("contact-link").textContent = `Inquiries: ${appConfig.contact_email}`;

  const presetSel = el("region-preset");
  Object.keys(appConfig.regions).forEach((name) => {
    const opt = document.createElement("option");
    opt.value = name;
    opt.textContent = name;
    presetSel.appendChild(opt);
  });

  const firstBbox = appConfig.regions[presetSel.value];
  if (firstBbox) currentBbox = [...firstBbox];

  // Months
  MONTH_NAMES.forEach((m, i) => {
    const o1 = new Option(m, i + 1);
    const o2 = new Option(m, i + 1);
    el("m1").add(o1);
    el("m2").add(o2);
  });
  el("m1").value = "10";
  el("m2").value = "12";
  const updateMonthLabel = () => {
    const a = parseInt(el("m1").value, 10);
    const b = parseInt(el("m2").value, 10);
    el("months-display").textContent = `${MONTH_NAMES[a - 1]} - ${MONTH_NAMES[b - 1]}`;
  };
  el("m1").addEventListener("change", updateMonthLabel);
  el("m2").addEventListener("change", updateMonthLabel);

  el("y2").addEventListener("input", () => {
    el("hansen-year-note").classList.toggle("hidden", parseInt(el("y2").value, 10) <= 2024);
  });

  presetSel.addEventListener("change", () => {
    const b = appConfig.regions[presetSel.value];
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

  el("forest-thresh").addEventListener("input", (e) => el("forest-thresh-val").textContent = parseFloat(e.target.value).toFixed(2));
  el("min-drop").addEventListener("input", (e) => el("min-drop-val").textContent = parseFloat(e.target.value).toFixed(2));
  el("biomass").addEventListener("input", (e) => el("biomass-val").textContent = e.target.value);

  el("run-btn").addEventListener("click", runAnalysis);

  // Tabs
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      el(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  // Swipe slider
  el("swipe-range").addEventListener("input", (e) => {
    const v = e.target.value;
    el("swipe-before").style.clipPath = `inset(0 ${100 - v}% 0 0)`;
    el("swipe-line").style.left = `${v}%`;
    el("swipe-handle").style.left = `${v}%`;
  });

  // Downloads
  el("dl-md").addEventListener("click", async () => {
    if (!lastResult) return;
    const resp = await fetch("/api/export/markdown", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        facts: lastResult.facts,
        years: lastResult.years,
        summary: lastResult.summary,
        ai_briefing: lastResult.ai_briefing,
        acc: lastResult.acc,
        story: el("field-notes").value,
      }),
    });
    const data = await resp.json();
    downloadBlob(data.markdown, "canopy_loss_report.md", "text/markdown");
  });
  el("dl-csv").addEventListener("click", () => lastResult && downloadBlob(lastResult.csv, "canopy_loss_metrics.csv", "text/csv"));
  el("dl-png").addEventListener("click", () => lastResult && downloadBlob(b64ToBlob(lastResult.overlay_png_b64, "image/png"), "canopy_loss_detected.png"));
  el("dl-geojson").addEventListener("click", () => lastResult && downloadBlob(lastResult.geojson, "canopy_loss_detected.geojson", "application/geo+json"));
  el("dl-gif-btn").addEventListener("click", () => lastResult?.gif_b64 && downloadBlob(b64ToBlob(lastResult.gif_b64, "image/gif"), "canopy_progression.gif"));

  // Modals
  el("open-privacy").addEventListener("click", (e) => {
    e.preventDefault();
    el("modal-body").innerHTML = `
      <h3>Privacy Policy &amp; Data Notice</h3>
      <p><b>1. What data this tool processes:</b> Coordinates and dates you select are sent to Microsoft Planetary Computer and Google Cloud Public Datasets to fetch satellite imagery. Place searches are sent to OpenStreetMap Nominatim. We do not collect personal accounts, passwords, or tracking cookies.</p>
      <p><b>2. Please read before using the results:</b> Spectral canopy loss does not prove permanent deforestation. Verify results with field visits or high-resolution imagery.</p>
      <p><b>3. Area limits:</b> 10 m up to 150 km&sup2;, 20 m up to 500 km&sup2;, 40 m up to 900 km&sup2;.</p>
    `;
    el("modal-overlay").classList.remove("hidden");
  });
  el("open-terms").addEventListener("click", (e) => {
    e.preventDefault();
    el("modal-body").innerHTML = `
      <h3>Terms and Conditions</h3>
      <p>This tool is free and made for learning and research. You are responsible for how you use the results. Automated spectral estimates are provided "as is" without warranty.</p>
    `;
    el("modal-overlay").classList.remove("hidden");
  });
  el("modal-close").addEventListener("click", () => el("modal-overlay").classList.add("hidden"));
  el("modal-overlay").addEventListener("click", (e) => {
    if (e.target === el("modal-overlay")) el("modal-overlay").classList.add("hidden");
  });

  syncInputsFromBbox();
}

init();
