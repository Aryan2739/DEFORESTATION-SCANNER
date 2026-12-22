import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const require = createRequire(import.meta.url);

function runSyntaxChecks() {
  const files = [
    "app.js",
    "js/geo.js",
    "js/confidence.js",
    "js/idb-cache.js",
    "js/exports.js",
    "js/worker.js",
    "js/motion/photographs.js",
    "js/motion/interactions.js",
    "js/studio.js",
    "functions/api/hansen.js",
  ];
  for (const rel of files) {
    execFileSync(process.execPath, ["--check", path.join(ROOT, rel)], { stdio: "inherit" });
  }
  console.log(`PASS syntax check (${files.length} JS files)`);
}

async function runHansenProxyTests() {
  const hansenUrl = pathToFileURL(path.join(ROOT, "functions/api/hansen.js")).href;
  const { onRequest } = await import(hansenUrl);
  const validFile = "Hansen_GFC-2025-v1.13_lossyear_30N_080E.tif";
  const makeReq = (file = validFile, { method = "GET", origin = null, range = null } = {}) => {
    const headers = {};
    if (origin !== null) headers.Origin = origin;
    if (range !== null) headers.Range = range;
    return new Request(
      `https://deforestation-scanner.tech/api/hansen?file=${encodeURIComponent(file)}`,
      { method, headers }
    );
  };

  const origFetch = globalThis.fetch;
  let mockBehavior = {
    status: 206,
    body: "abc",
    headers: {
      "content-range": "bytes 0-2/100",
      "content-length": "3",
      "accept-ranges": "bytes",
      "content-type": "image/tiff",
    },
  };
  globalThis.fetch = async (_url, init) => {
    assert.ok(init.signal, "Expected AbortSignal timeout on upstream fetch");
    if (mockBehavior.throwErr) throw mockBehavior.throwErr;
    return new Response(init.method === "HEAD" ? null : mockBehavior.body, {
      status: mockBehavior.status,
      headers: mockBehavior.headers,
    });
  };

  try {
    const allowedOrigins = [
      "https://deforestation-scanner.tech",
      "https://www.deforestation-scanner.tech",
      "https://deforestation-scanner.pages.dev",
      "https://a1b2c3.deforestation-scanner.pages.dev",
      "http://127.0.0.1:8766",
      "http://localhost:8788",
    ];
    for (const origin of allowedOrigins) {
      const res = await onRequest({ request: makeReq(validFile, { origin, range: "bytes=0-2" }) });
      assert.equal(res.status, 206, `Expected 206 for ${origin}`);
      assert.equal(res.headers.get("access-control-allow-origin"), origin);
      assert.equal(res.headers.get("vary"), "Origin");
      assert.equal(res.headers.get("cache-control"), "public, max-age=86400");
    }

    const noOrigin = await onRequest({ request: makeReq(validFile, { range: "bytes=0-2" }) });
    assert.equal(noOrigin.status, 206);
    assert.equal(noOrigin.headers.get("access-control-allow-origin"), null);
    assert.equal(noOrigin.headers.get("vary"), "Origin");

    const blockedOrigins = [
      "https://evil.example",
      "https://evil-deforestation-scanner.pages.dev",
      "https://a.b.deforestation-scanner.pages.dev",
      "http://127.0.0.1.evil.com",
      "https://deforestation-scanner.tech.evil.com",
    ];
    for (const origin of blockedOrigins) {
      const res = await onRequest({ request: makeReq(validFile, { origin }) });
      assert.equal(res.status, 403, `Expected 403 for ${origin}`);
      assert.equal(res.headers.get("access-control-allow-origin"), null);
      assert.equal(res.headers.get("vary"), "Origin");
      assert.equal(res.headers.get("cache-control"), "no-store");
    }

    const okOpt = await onRequest({
      request: makeReq(validFile, { method: "OPTIONS", origin: "https://deforestation-scanner.tech" }),
    });
    assert.equal(okOpt.status, 204);
    const badOpt = await onRequest({
      request: makeReq(validFile, { method: "OPTIONS", origin: "https://evil.example" }),
    });
    assert.equal(badOpt.status, 403);

    for (const validRange of ["bytes=0-100", "bytes=512-", "bytes=0-0"]) {
      const res = await onRequest({ request: makeReq(validFile, { range: validRange }) });
      assert.equal(res.status, 206, `Valid range rejected: ${validRange}`);
    }
    for (const badRange of ["bytes=-500", "bytes=0-10, 20-30", "bytes=50-10", "items=0-10", "", "bytes=abc-def", "bytes="]) {
      const res = await onRequest({ request: makeReq(validFile, { range: badRange }) });
      assert.equal(res.status, 400, `Invalid range should return 400: ${JSON.stringify(badRange)}`);
      assert.equal(res.headers.get("cache-control"), "no-store");
    }

    mockBehavior = { status: 200, body: "ok", headers: { "content-type": "image/tiff" } };
    assert.equal((await onRequest({ request: makeReq() })).headers.get("cache-control"), "public, max-age=86400");

    for (const errStatus of [403, 404, 500, 503]) {
      mockBehavior = { status: errStatus, body: "err", headers: {} };
      const res = await onRequest({ request: makeReq() });
      assert.equal(res.status, errStatus);
      assert.equal(res.headers.get("cache-control"), "no-store");
    }

    mockBehavior = { throwErr: Object.assign(new Error("timeout"), { name: "TimeoutError" }) };
    const toRes = await onRequest({ request: makeReq() });
    assert.equal(toRes.status, 504);
    assert.equal(toRes.headers.get("cache-control"), "no-store");

    mockBehavior = { throwErr: new TypeError("fetch failed") };
    const netRes = await onRequest({ request: makeReq() });
    assert.equal(netRes.status, 502);
    assert.equal(netRes.headers.get("cache-control"), "no-store");

    const badFileRes = await onRequest({ request: makeReq("../../etc/passwd") });
    assert.equal(badFileRes.status, 400);
    assert.equal(badFileRes.headers.get("cache-control"), "no-store");

    mockBehavior = { status: 200, body: "ignored", headers: {} };
    const headRes = await onRequest({ request: makeReq(validFile, { method: "HEAD" }) });
    assert.equal(await headRes.text(), "");
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log("PASS /api/hansen proxy rules (CORS, Range, Cache-Control, timeout, errors, HEAD)");
}

function runGeoTests() {
  const G = require(path.join(ROOT, "js/geo.js"));
  assert.strictEqual(G.CONSTRAINED_MAX_AREA_KM2, undefined);
  const today = new Date(Date.UTC(2026, 11, 21));

  assert.deepEqual(G.validateRunParams([79.32, 19.82, 79.44, 19.94], 2017, 2024, 10, 12, 20, true, today), []);
  assert.deepEqual(
    G.validateRunParams([79.32, 19.82, 79.44, 19.94], 2017, 2024, 10, 12, 20, true, today, {
      deviceProfile: { mode: "constrained" },
    }),
    []
  );
  assert.ok(
    G.validateRunParams([79.32, 19.82, 79.44, 19.94], 2017, 2024, 10, 12, 10, false, today)[0].includes("150 km²")
  );
  assert.ok(
    G.validateRunParams([-63.5, -10.75, -63.4, -10.65], 2017, 2024, 1, 12, 10, true, today)[0].includes("75 km²")
  );
  assert.ok(
    G.validateRunParams([79.2, 19.7, 79.45, 19.95], 2017, 2024, 10, 12, 20, false, today)[0].includes("500 km²")
  );
  assert.ok(
    G.validateRunParams([79.1, 19.6, 79.45, 19.95], 2017, 2024, 10, 12, 40, false, today)[0].includes("900 km²")
  );

  // Invalid, inverted, out-of-range, NaN, and zero-area bounding boxes
  assert.ok(G.validateRunParams([NaN, 22, 82, 23], 2017, 2024, 10, 12, 20, false, today)[0].includes("valid numbers"));
  assert.ok(G.validateRunParams([190, 22, 191, 23], 2017, 2024, 10, 12, 20, false, today)[0].includes("out of range"));
  assert.ok(G.validateRunParams([82, -95, 83, -91], 2017, 2024, 10, 12, 20, false, today)[0].includes("out of range"));
  assert.ok(G.validateRunParams([82.9, 22.8, 82.7, 22.9], 2017, 2024, 10, 12, 20, false, today)[0].includes("inverted"));
  assert.ok(G.validateRunParams([82.8, 22.9, 82.9, 22.7], 2017, 2024, 10, 12, 20, false, today)[0].includes("inverted"));
  assert.ok(G.validateRunParams([82.8, 22.8, 82.8, 22.9], 2017, 2024, 10, 12, 20, false, today)[0].includes("zero-area"));
  assert.ok(G.validateRunParams([82.8, 22.8, 82.8005, 22.8005], 2017, 2024, 10, 12, 20, false, today)[0].includes("0.1 km²"));
  assert.equal(G.calcAreaKm2([190, 22, 191, 23]), 0);
  assert.equal(G.calcAreaKm2([82.9, 22.8, 82.7, 22.9]), 0);

  // UTM round-trip precision (< 0.0001 deg)
  const [x, y] = G.latLonToUtm(22.825, 82.81, 44, true);
  const [lat, lon] = G.utmToLatLon(x, y, 44, true);
  assert.ok(Math.abs(lat - 22.825) < 1e-5 && Math.abs(lon - 82.81) < 1e-5);
  assert.equal(G.utmCrs([-63.5, -10.75, -63.4, -10.65]), "EPSG:32720");
  console.log("PASS js/geo.js validation limits, invalid bboxes, and UTM round-trip");
}

function runSpectralAndEdgeCaseTests() {
  const C = require(path.join(ROOT, "js/confidence.js"));
  const E = require(path.join(ROOT, "js/exports.js"));

  // NDVI/NBR/NDWI zero-denominator & NaN/Infinity guards
  assert.equal(C.safeNormalizedDiff(0, 0), 0);
  assert.equal(C.safeNormalizedDiff(-1e-6, 1e-6), 0);
  assert.equal(C.safeNormalizedDiff(NaN, 0.3), 0);
  assert.equal(C.safeNormalizedDiff(0.4, Infinity), 0);
  assert.ok(Math.abs(C.safeNormalizedDiff(0.5, 0.1) - (0.4 / 0.6)) < 1e-9);

  // Skipped intermediate year (2022 -> 2024 gap) must NOT count as consecutive-year persistence
  const gapHistory = [
    { year: 2022, loss: new Uint8Array([1]), validMask: new Uint8Array([1]), ndviDrop: new Float32Array([0.25]) },
    { year: 2024, loss: new Uint8Array([1]), validMask: new Uint8Array([1]), ndviDrop: new Float32Array([0.25]) },
  ];
  const gapRes = C.classifyConfidence({
    lossMask: new Uint8Array([1]),
    ndviDrop: new Float32Array([0.25]),
    nbrDrop: new Float32Array([0.22]),
    width: 1,
    height: 1,
    haPx: 0.16,
    minDrop: 0.22,
    timelineHistory: gapHistory,
  });
  assert.equal(gapRes.tiers[0], C.TIER_MODERATE, "Skipped intermediate year must not promote to High");
  assert.equal(gapRes.summary.persistent_pixels, 0);

  // All-cloud / no-data mask produces zero NaN values
  const allMasked = C.classifyConfidence({
    lossMask: new Uint8Array(9),
    ndviDrop: new Float32Array(9).fill(NaN),
    nbrDrop: new Float32Array(9).fill(Infinity),
    width: 3,
    height: 3,
    haPx: 0.04,
    minDrop: 0.22,
    hansenStrict: new Uint8Array(9),
  });
  assert.equal(allMasked.summary.total_ha, 0);
  assert.equal(allMasked.summary.tiers.low.pct, 0);
  assert.equal(allMasked.summary.reference_agreement.agreed_pct_of_detected, 0);

  // Single-pixel GeoJSON edge case
  const singleGj = JSON.parse(E.maskToGeoJson(new Uint8Array([1]), 1, 1, [500000, 2500000, 40, -40], "EPSG:32644", 0.16));
  assert.equal(singleGj.features.length, 1);
  console.log("PASS spectral guards, skipped-year gap, all-masked, and 1x1 edge cases");
}

async function runIdbCacheTests() {
  const { createCompositeIdbCache } = require(path.join(ROOT, "js/idb-cache.js"));

  // 1. Unavailable / missing indexedDB -> silent fallback
  const noIdb = createCompositeIdbCache({ indexedDB: undefined });
  assert.equal(await noIdb.get("k"), null);
  assert.equal(await noIdb.set("k", { ok: true }), false);
  assert.equal(await noIdb.count(), 0);

  // 2. Throwing open() (Safari private mode SecurityError) -> silent fallback
  const throwingIdb = createCompositeIdbCache({
    indexedDB: { open() { throw new Error("SecurityError"); } },
  });
  assert.equal(await throwingIdb.get("k"), null);
  assert.equal(await throwingIdb.set("k", { ok: true }), false);

  // 3. In-memory fake IndexedDB testing hit/miss, schema invalidation, and strict LRU cap (max 6)
  const records = new Map();
  let simulateQuota = false;
  const makeReq = (executor) => {
    const req = { onsuccess: null, onerror: null, result: undefined };
    queueMicrotask(() => {
      try {
        req.result = executor();
        if (req.onsuccess) req.onsuccess();
      } catch {
        if (req.onerror) req.onerror();
      }
    });
    return req;
  };
  const fakeDb = {
    objectStoreNames: { contains: () => true },
    transaction() {
      const tx = { oncomplete: null, onerror: null, onabort: null };
      const store = {
        get: (k) => makeReq(() => records.get(k)),
        put: (v) => makeReq(() => {
          if (simulateQuota) throw new Error("QuotaExceededError");
          records.set(v.key, v);
          return v.key;
        }),
        delete: (k) => makeReq(() => { records.delete(k); }),
        getAll: () => makeReq(() => [...records.values()]),
        count: () => makeReq(() => records.size),
      };
      tx.objectStore = () => store;
      queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
      return tx;
    },
  };
  const fakeIdb = {
    open() {
      const req = { onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null, result: fakeDb };
      queueMicrotask(() => {
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };

  const cache = createCompositeIdbCache({ indexedDB: fakeIdb, maxEntries: 6, schemaVersion: 1 });
  for (let i = 0; i < 8; i++) {
    await cache.set(`k${i}`, { idx: i });
    await new Promise((r) => setTimeout(r, 4));
  }
  assert.equal(await cache.count(), 6, "Expected strict LRU cap of 6 entries");
  assert.equal(await cache.get("k0"), null, "Oldest entry k0 should be evicted");
  assert.equal(await cache.get("k1"), null, "Second oldest entry k1 should be evicted");
  assert.deepEqual(await cache.get("k7"), { idx: 7 });

  // Schema mismatch auto-invalidates entry
  records.set("stale", { key: "stale", schemaVersion: 0, lastAccessed: Date.now(), value: { old: true } });
  assert.equal(await cache.get("stale"), null);
  assert.equal(records.has("stale"), false);

  // Quota error returns false without throwing
  simulateQuota = true;
  assert.equal(await cache.set("kQuota", { big: true }), false);
  console.log("PASS js/idb-cache.js LRU cap, schema invalidation, and safe fallbacks");
}

function runConfidenceTests() {
  const C = require(path.join(ROOT, "js/confidence.js"));
  const minDrop = 0.22; // moderateNbr > 0.198, highNdvi > 0.308, highNbr > 0.253

  // 6 pixels (3x2 grid):
  // 0: not loss (ignored)
  // 1: Low (dNDVI > 0.22, weak dNBR <= 0.198)
  // 2: Moderate (dNDVI=0.25, dNBR=0.22 -> multi-index, below High, no persistence)
  // 3: High via elevated spectral drop (dNDVI=0.35, dNBR=0.28)
  // 4: High via consecutive-year persistence in timeline (dNDVI=0.24, dNBR=0.21, 1->1 no recovery)
  // 5: Low via temporal recovery in timeline (dNDVI=0.36, dNBR=0.30, 1->0->1 recovered)
  const lossMask = new Uint8Array([0, 1, 1, 1, 1, 1]);
  const ndviDrop = new Float32Array([0.0, 0.25, 0.25, 0.35, 0.24, 0.36]);
  const nbrDrop = new Float32Array([0.0, 0.16, 0.22, 0.28, 0.21, 0.30]);
  const hansenStrict = new Uint8Array([1, 0, 1, 1, 0, 0]); // overlaps pixels 2 & 3 only

  // Single-pair classification
  const single = C.classifyConfidence({
    lossMask,
    ndviDrop,
    nbrDrop,
    width: 3,
    height: 2,
    haPx: 0.04,
    minDrop,
    timelineHistory: null,
    hansenStrict,
  });
  assert.equal(single.tiers[0], C.TIER_NONE);
  assert.equal(single.tiers[1], C.TIER_LOW);
  assert.equal(single.tiers[2], C.TIER_MODERATE);
  assert.equal(single.tiers[3], C.TIER_HIGH);
  assert.equal(single.tiers[4], C.TIER_MODERATE); // no timeline -> Moderate
  assert.equal(single.tiers[5], C.TIER_HIGH);     // no timeline -> High (elevated drop)

  const sumSingle =
    single.summary.tiers.low.pixels +
    single.summary.tiers.moderate.pixels +
    single.summary.tiers.high.pixels;
  assert.equal(sumSingle, single.summary.total_pixels);
  assert.equal(
    Number((single.summary.tiers.low.pct + single.summary.tiers.moderate.pct + single.summary.tiers.high.pct).toFixed(1)),
    100.0
  );
  // Reference agreement reported separately (pixels 2 and 3 -> 2 * 0.04 = 0.08 -> rounds to 0.1 ha)
  assert.equal(single.summary.reference_agreement.agreed_pixels, 2);
  assert.equal(single.summary.reference_agreement.agreed_ha, 0.1);
  assert.equal(single.summary.reference_agreement.agreed_pct_of_detected, 40.0);

  // Annual Timeline persistence + recovery
  const history = [
    {
      year: 2022,
      loss: new Uint8Array([0, 0, 0, 1, 1, 1]),
      validMask: new Uint8Array([1, 1, 1, 1, 1, 1]),
      ndviDrop: new Float32Array([0.0, 0.0, 0.0, 0.34, 0.24, 0.30]),
    },
    {
      year: 2023,
      loss: new Uint8Array([0, 0, 0, 1, 1, 0]), // pixel 5 recovered in 2023
      validMask: new Uint8Array([1, 1, 1, 1, 1, 1]),
      ndviDrop: new Float32Array([0.0, 0.0, 0.0, 0.35, 0.24, 0.05]),
    },
    {
      year: 2024,
      loss: lossMask,
      validMask: new Uint8Array([1, 1, 1, 1, 1, 1]),
      ndviDrop,
    },
  ];
  const tl = C.classifyConfidence({
    lossMask,
    ndviDrop,
    nbrDrop,
    width: 3,
    height: 2,
    haPx: 1.0,
    minDrop,
    timelineHistory: history,
    hansenStrict,
  });
  assert.equal(tl.tiers[1], C.TIER_LOW);      // weak dNBR
  assert.equal(tl.tiers[2], C.TIER_MODERATE); // multi-index, first seen 2024
  assert.equal(tl.tiers[3], C.TIER_HIGH);     // elevated + persisted
  assert.equal(tl.tiers[4], C.TIER_HIGH);     // promoted to High by consecutive-year persistence
  assert.equal(tl.tiers[5], C.TIER_LOW);      // demoted to Low by 2023 recovery
  assert.equal(tl.summary.recovered_pixels, 1);
  assert.equal(tl.summary.persistent_pixels, 2);
  assert.equal(tl.summary.tiers.low.ha + tl.summary.tiers.moderate.ha + tl.summary.tiers.high.ha, 5);
  assert.equal(
    Number((tl.summary.tiers.low.pct + tl.summary.tiers.moderate.pct + tl.summary.tiers.high.pct).toFixed(1)),
    100.0
  );
  // Reference-agreed stays strictly separate from tier totals
  assert.equal(tl.summary.reference_agreement.agreed_ha, 2);
  assert.equal(tl.summary.reference_agreement.by_tier_ha.moderate, 1);
  assert.equal(tl.summary.reference_agreement.by_tier_ha.high, 1);

  // Zero-loss edge case
  const empty = C.classifyConfidence({
    lossMask: new Uint8Array(4),
    ndviDrop: new Float32Array(4),
    nbrDrop: new Float32Array(4),
    width: 2,
    height: 2,
    haPx: 0.04,
    minDrop,
  });
  assert.equal(empty.summary.total_pixels, 0);
  assert.equal(empty.summary.tiers.low.pct, 0);
  assert.equal(empty.summary.tiers.high.pct, 0);
  assert.equal(empty.summary.reference_agreement, null);

  // Overlay & heatmap RGBA buffers
  assert.equal(C.makeConfidenceOverlayRgba(tl.tiers, 3, 2).length, 24);
  assert.equal(C.makeChangeHeatmapRgba(ndviDrop, new Uint8Array(6).fill(1), 3, 2, "dndvi").length, 24);
  assert.equal(C.makeHansenLayerRgba(hansenStrict, 3, 2).length, 24);
  console.log("PASS js/confidence.js tiers, persistence, recovery, zero-loss, and overlays");
}

function runExportsTests() {
  const E = require(path.join(ROOT, "js/exports.js"));
  const info = {
    baseline_year: 2017,
    target_year: 2024,
    months_label: "OCT - DEC",
    month_start: 10,
    month_end: 12,
    resolution_m: 20,
    device_mode: "standard",
    cloud_masking: "Sentinel-2 SCL (classes 0, 1, 3, 6, 8, 9, 10, 11 masked)",
    cloud_relaxation_status: "Not relaxed (<=20% tile cloud cover)",
    baseline: { discovered: 14, selected: 3, date_range: "2017-10-21 to 2017-12-25", dates: ["2017-10-21"], avg_cloud_cover_pct: 2.4 },
    target: { discovered: 19, selected: 3, date_range: "2024-10-14 to 2024-12-10", dates: ["2024-10-14"], avg_cloud_cover_pct: 0.8 },
    mgrs_tiles: ["MGRS-44QPL"],
    hansen_dataset: "GFC-2025-v1.13 (coverage through 2025)",
  };
  const confidence = {
    classification_type: "rule_based_spectral_temporal_tiers",
    note: "Mutually exclusive evidence tiers summing to 100% of detected canopy loss (not calibrated probabilities).",
    temporal_mode: "single_pair",
    tiers: {
      low: { pixels: 20, ha: 20.0, pct: 20.0 },
      moderate: { pixels: 30, ha: 30.0, pct: 30.0 },
      high: { pixels: 50, ha: 50.0, pct: 50.0 },
    },
    rules: {
      low: "Weak dNBR or recovery",
      moderate: "Multi-index agreement",
      high: "Elevated multi-index drop or persistence",
    },
    reference_agreement: { agreed_ha: 65.0, agreed_pct_of_detected: 65.0 },
  };
  const sample = {
    facts: { region: "Hasdeo", compared_years: "2017 vs 2024", baseline_canopy_ha: 3000, canopy_loss_detected_ha: 100, percent_canopy_loss_detected: 3.3, disturbance_patches_count: 5, major_patches_over_5ha: 3, potential_co2_equiv_tonnes: 34500 },
    years: [2017, 2024],
    scenes: [3, 3],
    summary: "Test summary",
    analysis_info: info,
    confidence,
    acc: { strict: { precision: 0.5, recall: 0.8, f1: 0.6, iou: 0.5 }, buffered: { precision: 0.7, recall: 0.9, f1: 0.8, iou: 0.6 } },
  };

  const csv = E.makeMetricsCsv(sample);
  assert.ok(csv.includes("confidence_low_ha,20"));
  assert.ok(csv.includes("confidence_moderate_ha,30"));
  assert.ok(csv.includes("confidence_high_ha,50"));
  assert.ok(csv.includes("hansen_reference_agreed_ha,65"));
  assert.ok(csv.includes("mgrs_tiles,MGRS-44QPL"));

  const md = E.makeMarkdown(sample, "Field note");
  assert.ok(md.includes("## Rule-Based Confidence Breakdown"));
  assert.ok(md.includes("Reference-agreed subset"));
  assert.ok(md.includes("## Analysis Information"));

  const mask = new Uint8Array([0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0]);
  const gj = JSON.parse(E.maskToGeoJson(mask, 4, 4, [500000, 2500000, 20, -20], "EPSG:32644", 0.04, info, confidence));
  assert.equal(gj.type, "FeatureCollection");
  assert.equal(gj.features.length, 1);
  assert.equal(gj.metadata.hansen_dataset, "GFC-2025-v1.13 (coverage through 2025)");
  assert.equal(gj.metadata.confidence.tiers.high.ha, 50.0);
  console.log("PASS js/exports.js metadata and confidence outputs");
}

function runRepoHygieneTests() {
  const html = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
  const css = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");
  const appJs = fs.readFileSync(path.join(ROOT, "app.js"), "utf8");
  const workerJs = fs.readFileSync(path.join(ROOT, "js/worker.js"), "utf8");
  const readme = fs.readFileSync(path.join(ROOT, "README.md"), "utf8");

  assert.ok(!/VERIFIED RESULTS/i.test(html) && html.includes("Check a second record") && !/plain-english guide/i.test(html));
  assert.ok(!readme.includes("\u2014") && !readme.includes("\u2013"));
  assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(readme));
  for (const banned of ["device-mode-banner", "unlock-limits-link", "detectDeviceProfile", "CONSTRAINED_MAX_AREA_KM2"]) {
    assert.ok(!(html + css + appJs + workerJs).includes(banned), `Found removed identifier: ${banned}`);
  }
  assert.ok(html.includes("styles.css?v=7044"));
  assert.ok(html.includes('id="support"') && html.includes("Buy me a Coke"));
  assert.ok(html.indexOf('id="support"') > html.indexOf('<footer'));
  const tips = [...html.matchAll(/href="(upi:\/\/pay\?[^"]+)"/g)].map(m => new URL(m[1].replaceAll("&amp;", "&")).searchParams);
  assert.deepEqual(tips.map(t => t.get("am")), ["100", "200", "300"]);
  assert.ok(tips.every(t => t.get("cu") === "INR" && t.get("pa") && t.get("pa") === tips[0].get("pa")));
  assert.ok(!html.includes("support-qr") && !html.includes("copy-support-upi"));
  const scannerTitle = html.indexOf('id="scanner-title"');
  assert.ok(scannerTitle > html.indexOf('id="workspace"') && scannerTitle < html.indexOf('class="workspace-cockpit"'));
  assert.ok(html.includes('aria-labelledby="scanner-title"'));
  assert.ok(html.includes("js/geo.js?v=26"));
  assert.ok(html.includes("js/confidence.js?v=26"));
  assert.ok(html.includes("js/exports.js?v=26"));
  assert.ok(html.includes("app.js?v=7038"));
  assert.ok(html.includes("js/motion/photographs.js?v=7036"));
  assert.ok(html.includes("js/motion/interactions.js?v=7044"));
  assert.ok(appJs.includes("./js/worker.js?v=23"));
  // Protected worker.js remains untouched, so its internal importScripts stay pinned at ?v=21
  assert.ok(workerJs.includes("./geo.js?v=21"));
  assert.ok(workerJs.includes("./confidence.js?v=21"));
  assert.ok(workerJs.includes("./idb-cache.js?v=21"));
  assert.ok(!html.includes("SINGLE_PAIR") && html.includes('id="advanced-settings"') && html.includes('id="technical-details"') && html.includes('id="classification-rules-details"') && html.includes('id="validation-scorecard-details"'));
  assert.ok(!/<details[^>]*id="advanced-settings"[^>]*\bopen\b/i.test(html), "advanced-settings must start collapsed");
  assert.ok(!html.includes('href="#"') && !html.includes('href=""'), "Found dead href link in index.html");
  assert.ok(html.includes('<h1 id="hero-title"><span>Track forest loss</span> <span>from space.</span></h1>'));
  assert.ok(html.includes("How verification works") && !html.includes("View sample report"));
  const photos = [...html.matchAll(/<img class="scene[^>]*>/g)];
  assert.equal(photos.length, 3);
  for (const [tag] of photos) {
    assert.match(tag, /data-credit="[^"]+"/);
    assert.match(tag, /data-source="https:/);
  }
  // Exact section flow: Hero -> Case Study -> How Verification Works -> Workspace -> Live Results -> Footer
  const orderMarks = [
    html.indexOf('id="hero"'),
    html.indexOf('id="case-study"'),
    html.indexOf('id="guide"'),
    html.indexOf('id="workspace"'),
    html.indexOf('id="results"'),
    html.indexOf('id="verification"'),
    html.indexOf('id="about"'),
    html.indexOf("<footer"),
  ];
  assert.ok(orderMarks.every((idx) => idx >= 0), "Missing required section");
  for (let i = 1; i < orderMarks.length; i++) {
    assert.ok(orderMarks[i - 1] < orderMarks[i], `Section order broken at index ${i}`);
  }
  // Removed sample preview & Region Explorer
  for (const removed of ["SAMPLE RESULT", "run-sample-live-btn", "170.9", "2,836", "Region explorer", 'id="explore"', "globe.js", "Where will you look"]) {
    assert.ok(!html.includes(removed), `Removed text/element still present: ${removed}`);
  }
  assert.match(html, /class="results-band hidden" id="results"/);
  // Formula-free Verification UI
  for (const formula of ["NIR - RED", "NIR + RED", "NIR - SWIR", "GREEN - NIR", "B04", "B08", "B12"]) {
    assert.ok(!html.includes(formula), `Raw formula found in index.html: ${formula}`);
  }
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  assert.equal(new Set(ids).size, ids.length, "IDs must be unique");
  assert.ok(html.includes("js/studio.js?v=3"));
  assert.ok(html.includes('id="choose-area" href="#place-search"'));
  assert.ok(html.indexOf('id="choose-area"') < html.indexOf('id="sites"'));
  assert.ok(html.includes("Or try an example location") && !html.includes("Try a forest with real satellite data"));
  const studio = fs.readFileSync(path.join(ROOT, "js/studio.js"), "utf8");
  for (const [, id] of studio.matchAll(/\bel\("([^"]+)"\)/g)) {
    assert.ok(ids.includes(id), "Missing studio control: " + id);
  }
  assert.ok(html.includes("Scan Hasdeo · 2017–2024") && html.includes("cannot be compared directly"));
  for (const [, name] of html.matchAll(/href="#([^"]+)"/g)) {
    assert.ok(ids.includes(name), "Missing destination: " + name);
  }
  assert.match(photos[0][0], /landsat_madeira_22aug00/);
  assert.match(photos[0][0], /data-title="Fishbone clearings, Brazil"/);
  assert.match(photos[2][0], /boliviaradial_oli_2022234/);
  assert.equal(html.match(/class="photographs"/g).length, 1);
  assert.ok(html.includes('aria-describedby="scan-caution status-box"') && html.includes('id="report-caution"'));
  for (const name of ["xingu.webp", "orbit.webp", "expedition.webp", "earth.jpg", "clouds.png", "mark.svg", "stars.svg"]) {
    assert.ok(fs.statSync(path.join(ROOT, "assets", name)).size > 0);
  }
  for (const script of ["js/motion/photographs.js", "js/motion/interactions.js"]) {
    const src = fs.readFileSync(path.join(ROOT, script), "utf8");
    for (const [, id] of src.matchAll(/getElementById\("([^"]+)"\)/g)) {
      assert.ok(ids.includes(id), "Missing control for " + script + ": " + id);
    }
  }
  for (const [, id] of html.matchAll(/data-tab="([^"]+)"/g)) {
    assert.ok(ids.includes("tab-" + id), "Missing report panel: " + id);
  }
  assert.ok(html.indexOf('id="status-box"') < html.indexOf('id="advanced-settings"'));
  assert.equal(html.match(/class="step-photo"/g)?.length, 3);
  assert.ok(css.includes("animation-timeline:view()"));
  const gallery = fs.readFileSync(path.join(ROOT, "js/motion/photographs.js"), "utf8");
  assert.ok(!gallery.includes("installLens") && !css.includes(".water-lens"));
  assert.ok(html.includes('class="scene bolivia"') && css.includes(".scene.bolivia"));
  assert.equal(html.match(/class="tilt-stage"/g)?.length, 3);
  const interactions = fs.readFileSync(path.join(ROOT, "js/motion/interactions.js"), "utf8");
  assert.ok(interactions.includes("(pointer: fine) and (prefers-reduced-motion: no-preference)"));
  assert.ok(css.includes("prefers-reduced-motion: reduce"));
  assert.match(html, /id="map-tools" class="map-glass-bar hidden"/);
  assert.ok(!html.includes('id="site-nav"') && !html.includes("mailto:") && !appJs.includes("contact_email"));
  assert.ok(html.includes("DEFORESTATION-SCANNER/issues") && !css.includes("IBM Plex Mono"));
  for (const name of ["methodology","data-sources","privacy"]) {
    assert.ok(html.includes("docs/" + name + ".html"));
    const page = fs.readFileSync(path.join(ROOT, "docs", name + ".html"), "utf8");
    assert.ok(page.includes("<h1>") && page.includes("reader.css") && page.includes('href="../#workspace"'));
  }
  assert.ok(html.includes('<dialog id="privacy-dialog"') && html.includes('<dialog id="terms-dialog"'));
  assert.ok(html.includes("https://www.openstreetmap.org/?mlat="));
  assert.ok(html.includes("GIS &amp; Data Exports") && html.includes('id="dl-png-pair"'));

  // Confirm legacy files archived cleanly and docs contain no emojis or em/en dashes
  for (const archived of ["server.py", "analysis.py", "exports.py", "test_analysis.py", "Dockerfile", "requirements.txt", ".dockerignore"]) {
    assert.ok(!fs.existsSync(path.join(ROOT, archived)), `Legacy file still at root: ${archived}`);
    assert.ok(fs.existsSync(path.join(ROOT, "legacy", archived)), `Legacy file missing from legacy/: ${archived}`);
  }
  assert.ok(fs.existsSync(path.join(ROOT, "legacy/README.md")));
  for (const doc of ["docs/methodology.md", "docs/data-sources.md", "docs/privacy.md"]) {
    const content = fs.readFileSync(path.join(ROOT, doc), "utf8");
    assert.ok(!content.includes("\u2014") && !content.includes("\u2013"), `Dash found in ${doc}`);
    assert.ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(content), `Emoji found in ${doc}`);
  }
  assert.ok(!(html + appJs + workerJs).includes("legacy/"));
  console.log("PASS repo hygiene, legacy archive, docs, layout invariants, and frontend cache-busters");
}

runSyntaxChecks();
await runHansenProxyTests();
runGeoTests();
runSpectralAndEdgeCaseTests();
await runIdbCacheTests();
runConfidenceTests();
runExportsTests();
runRepoHygieneTests();
console.log("ALL TESTS PASSED");
