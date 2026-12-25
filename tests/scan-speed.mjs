import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { setTimeout as sleep } from "node:timers/promises";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const worker = fs.readFileSync(new URL("../js/worker.js", import.meta.url), "utf8");
const baseline = process.argv[2] && fs.readFileSync(process.argv[2], "utf8");

// Use the real grid, compositing, loss detection, validation and map code.
// Only cloud I/O and persistent storage are simulated.
async function scan(source, opts = {}) {
  const {limited, light, timeline, disabled, failed, cancel, missing, delay = 4} = opts;
  const messages = [];
  let reads = 0, refs = 0, overlap = false, active = false, aborted = false;
  const ctx = vm.createContext({
    importScripts() {}, console, AbortController, setTimeout, clearTimeout,
    self: { postMessage(m) { messages.push(structuredClone(m)); } },
    GeoUtils: require("../js/geo.js"), ConfidenceUtils: require("../js/confidence.js"),
    IdbCacheUtils: { CACHE_SCHEMA_VERSION: 1, createCompositeIdbCache: ({dbName}) => ({
      async get(key) {
        if (!dbName) reads++;
        return dbName && opts.disk ? structuredClone(opts.disk.get(key)) : null;
      },
      async set(key, value) {
        if (dbName && opts.disk) opts.disk.set(key, structuredClone(value));
        return true;
      }
    }) }
  });
  vm.runInContext(source, ctx);
  ctx.findStacItemsWithRelax = async (_, year) => ({
    items: missing && year === 2024 ? [] : [
      { id: String(year), properties: {datetime: year + "-10-10T00:00:00Z", "eo:cloud_cover": 5} }
    ], effectiveCloud: 20, cloudNote: null
  });
  ctx.readItemOntoGrid = async (item, grid, crs, res, signal, limit, onBand) => {
    if (source === worker) {
      assert.equal(limit, limited ? 2 : light ? 3 : 6);
      for (let i = 0; i < 6; i++) onBand();
    }
    if (item.id === "2024") {
      active = true;
      await sleep(delay);
      active = false;
      signal.throwIfAborted();
      if (failed) throw new Error("target failed");
    }
    const n = grid.width * grid.height;
    const band = v => new Float32Array(n).fill(v);
    const visual = v => new Uint8Array(n).fill(v);
    return { red: band(.15), green: band(.08), nir: band(item.id === String(opts.start || 2022) ? .75 : .18),
      swir22: band(.21), visR: visual(60), visG: visual(110), visB: visual(33), visValid: visual(1) };
  };
  ctx.readHansenVersionLossyear = async (ver, tiles, bbox, crs, transform, w, h, size, signal) => {
    refs++;
    if (refs === 1) overlap = active;
    if (opts.unavailable) throw new Error("HTTP 501");
    if (cancel) await ctx.self.onmessage({data: {type: "cancel", requestId: 1}});
    try { await sleep(failed ? 100 : opts.slowReference ? 55 : delay, null, {signal}); }
    catch (e) { aborted = signal.aborted; throw e; }
    return new Uint8Array(w * h).fill(23);
  };
  const req = { type: "analyze", requestId: 1, bbox: [79, 20, 79.01, 20.01],
    y1: opts.start || 2022, y2: 2024, m1: 10, m2: 12, max_cloud: 20, res: light ? 40 : 20,
    timeline: !!timeline, check_acc: !disabled, device_profile: {limitedNetwork: !!limited, mode: light ? "light" : "standard"},
    min_drop: .2, forest_thresh: .4, biomass: 100 };
  const start = performance.now();
  await ctx.self.onmessage({data: req});
  const elapsed = Math.round(performance.now() - start);
  await sleep(0);
  const last = messages.at(-1);
  assert.equal(last.type, cancel ? "cancelled" : failed || missing ? "error" : "done", last.error);
  if (failed) assert.match(last.error, /target failed/);
  if (last.type === "done") {
    assert.ok(last.result.lossMask.some(Boolean));
    assert.equal(Boolean(last.result.acc), !disabled && !opts.unavailable);
    if (source === worker) {
      const progress = messages.filter(m => m.type === "scan-progress").map(m => m.percent);
      assert.equal(progress.at(-1), 96);
      assert.ok(progress.every((v, i) => v > (progress[i - 1] || 0) && v < 100));
      const early = messages.find(m => m.type === "preliminary");
      if (disabled) assert.equal(early, undefined);
      if (light || limited || opts.slowReference) {
        assert.equal(early.lossHa, last.result.facts.canopy_loss_detected_ha);
        assert.equal(early.percentLoss, last.result.facts.percent_canopy_loss_detected);
      }
    }
    const before = reads;
    await ctx.self.onmessage({data:req});
    assert.deepEqual(messages.at(-1), last);
    assert.equal(reads, before);
    if (source === worker) assert.equal(refs, disabled || opts.diskHit ? 0 : opts.unavailable ? 2 : 1, "repeat Hansen download policy");
  }
  return {last, elapsed, reads, refs, overlap, aborted};
}

for (const opts of [{delay:120}, {timeline:true}, {limited:true}, {slowReference:true}, {light:true}, {disabled:true}, {missing:true},
                     {failed:true}, {cancel:true}]) {
  const run = await scan(worker, opts);
  assert.equal(run.reads, opts.timeline ? 3 : 2);
  assert.equal(run.overlap, !(opts.limited || opts.light || opts.disabled || opts.missing));
  if (opts.failed || opts.cancel) assert.ok(run.aborted);
  if (opts.disabled || opts.missing) assert.equal(run.refs, 0);
  if (baseline && !opts.failed && !opts.cancel) {
    const old = await scan(baseline, opts);
    assert.deepEqual(run.last, old.last);
    if (opts.delay) console.log("Simulated target and reference each 120ms. Before", old.elapsed,
      "ms, after", run.elapsed, "ms. Persistent reads", old.reads, "->", run.reads);
  }
  console.log("PASS", opts);
}

const context = vm.createContext({importScripts() {}, self:{}, IdbCacheUtils: {createCompositeIdbCache: () => ({})}});
vm.runInContext(worker, context);
let active = 0, peak = 0;
const bands = await context.mapBands([1,2,3,4,5,6], 2, async value => {
  peak = Math.max(++active, peak);
  await sleep(value === 1 ? 10 : 2);
  active--;
  return value;
});
assert.equal(peak, 2);
assert.deepEqual(Array.from(bands), [1,2,3,4,5,6]);
console.log("PASS constrained band concurrency and order");

const disk = new Map();
const cold = await scan(worker, { disk });
const warm = await scan(worker, { disk, diskHit:true });
assert.deepEqual(warm.last, cold.last);
assert.equal(warm.refs, 0);
await scan(worker, { disk, start:2021 });
assert.equal(disk.size, 2);
const invalid = new Map();
await scan(worker, { disk:invalid, unavailable:true });
assert.equal(invalid.size, 0);
console.log("PASS reload reuse, changed years, and verification retry");

const app = fs.readFileSync(new URL("../app.js", import.meta.url), "utf8");
const limited = vm.runInNewContext("(" + app.slice(app.indexOf("function limitedConnection"), app.indexOf("function setRunningState")) + ")");
for (const c of [{saveData:true}, {effectiveType:"3g"}, {downlink:0.7}]) assert.ok(limited(c));
for (const c of [undefined, {effectiveType:"4g",downlink:12}]) assert.equal(limited(c), false);
console.log("PASS network profile selection");
