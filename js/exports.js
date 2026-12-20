(function (root) {
  "use strict";

  const geo = root.GeoUtils || (typeof require === "function" ? require("./geo.js") : null);

  function csvEscape(value) {
    const str = String(value ?? "");
    if (/[",\r\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  function makeMetricsCsv(r) {
    const rows = [["Metric", "Value"]];
    const facts = r?.facts || {};
    for (const [k, v] of Object.entries(facts)) {
      rows.push([k, String(v)]);
    }
    if (Array.isArray(r?.years) && r.years.length >= 2) {
      rows.push(["baseline_year", String(r.years[0])]);
      rows.push(["target_year", String(r.years[1])]);
    }
    if (Array.isArray(r?.scenes) && r.scenes.length >= 2) {
      rows.push(["baseline_scenes", String(r.scenes[0])]);
      rows.push(["target_scenes", String(r.scenes[1])]);
    }
    if (r?.acc) {
      for (const mode of ["strict", "buffered"]) {
        const block = r.acc[mode];
        if (block && typeof block === "object") {
          for (const [k, v] of Object.entries(block)) {
            rows.push([`${mode}_${k}`, String(v)]);
          }
        }
      }
    }
    return rows.map((row) => row.map(csvEscape).join(",")).join("\r\n") + "\r\n";
  }

  function makeMarkdown(r, story) {
    const f = r.facts;
    const lines = [
      `# Spectral Canopy Loss Report: ${f.region}`,
      "",
      `Comparison (${r.years[0]} vs ${r.years[1]}) via Sentinel-2 L2A multi-spectral composites.`,
      "",
      "## Key Telemetry",
      "",
    ];
    for (const [k, v] of Object.entries(f)) {
      lines.push(`- **${k}**: ${v}`);
    }

    if (r.acc) {
      const s = r.acc.strict;
      const b = r.acc.buffered;
      lines.push(
        "",
        "## Hansen GFC Validation (Independent Baseline)",
        "",
        "| Metric | Strict (Exact Pixel & Year) | Buffered (+/-1 Pixel, +/-1 Year) |",
        "| :--- | :--- | :--- |",
        `| **Precision** | ${s.precision} | ${b.precision} |`,
        `| **Recall** | ${s.recall} | ${b.recall} |`,
        `| **F1 Score** | ${s.f1} | ${b.f1} |`,
        `| **IoU** | ${s.iou} | ${b.iou} |`
      );
    }

    lines.push(
      "",
      "## Interpretation & Limitations (What This Cannot Tell You)",
      "",
      "- **Canopy loss is not always permanent deforestation.** Satellite spectral drops (dNDVI / dNBR) detect loss of green canopy cover and moisture.",
      "- **Common look-alikes:** Wildfires, prescribed burns, rotational harvesting of crops or plantations, and seasonal leaf-fall in dry deciduous forests can trigger similar spectral drops.",
      "- Always verify major disturbance patches with high-resolution imagery or field inspection.",
      "",
      "## Summary",
      "",
      r.summary
    );

    if (r.ai_briefing) {
      lines.push("", "## Server AI Briefing", "", r.ai_briefing);
    }

    lines.push(
      "",
      "## Field Notes",
      "",
      story || "_No field notes recorded._"
    );
    return lines.join("\n");
  }

  function vertexKey(x, y, stride) {
    return y * stride + x;
  }

  // Direction indices in raster (x right, y down) coords:
  // 0: East (+1, 0), 1: South (0, +1), 2: West (-1, 0), 3: North (0, -1)
  // Left turn in screen coords (x right, y down) is (dir + 3) % 4.
  // Edges are oriented so filled pixels lie on the LEFT in screen coords
  // (which gives CCW exterior rings and CW hole rings in geographic [lon, lat]).
  function dirFromDelta(dx, dy) {
    if (dx === 1 && dy === 0) return 0;
    if (dx === 0 && dy === 1) return 1;
    if (dx === -1 && dy === 0) return 2;
    return 3;
  }

  function simplifyOrthogonalRing(ring) {
    const n = ring.length - 1; // exclude closing duplicate
    if (n < 4) return ring;
    const out = [];
    for (let i = 0; i < n; i++) {
      const prev = ring[(i - 1 + n) % n];
      const curr = ring[i];
      const next = ring[(i + 1) % n];
      const dx1 = curr[0] - prev[0];
      const dy1 = curr[1] - prev[1];
      const dx2 = next[0] - curr[0];
      const dy2 = next[1] - curr[1];
      if (dx1 * dy2 !== dy1 * dx2) {
        out.push(curr);
      }
    }
    if (out.length > 0) out.push([out[0][0], out[0][1]]);
    return out;
  }

  // Signed area in geographic orientation (x east, -y north):
  // > 0 => CCW (exterior ring), < 0 => CW (hole ring)
  function ringSignedAreaGeo(ring) {
    let sum = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const x1 = ring[i][0];
      const y1 = -ring[i][1];
      const x2 = ring[i + 1][0];
      const y2 = -ring[i + 1][1];
      sum += x1 * y2 - x2 * y1;
    }
    return sum * 0.5;
  }

  function pointInRing(px, py, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 2; i < ring.length - 1; j = i++) {
      const xi = ring[i][0], yi = ring[i][1];
      const xj = ring[j][0], yj = ring[j][1];
      const intersect = ((yi > py) !== (yj > py)) &&
        (px < ((xj - xi) * (py - yi)) / (yj - yi) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function holeSamplePoint(ring) {
    // Every CW hole ring has at least one horizontal East-going edge (dx > 0, dy == 0)
    // whose directly adjacent pixel below (y + 0.5) is guaranteed to be inside the hole.
    for (let i = 0; i < ring.length - 1; i++) {
      const [x1, y1] = ring[i];
      const [x2, y2] = ring[i + 1];
      if (y1 === y2 && x2 > x1) {
        return [(x1 + x2) * 0.5, y1 + 0.5];
      }
    }
    return [ring[0][0] + 0.5, ring[0][1] + 0.5];
  }

  function projectRingToWgs84(ring, transform, crs) {
    const [originX, originY, pxW, pxH] = transform;
    const isWgs84 = String(crs || "").toUpperCase() === "EPSG:4326";
    const parsed = isWgs84 ? null : geo.parseEpsgUtm(crs);
    const out = new Array(ring.length);
    for (let i = 0; i < ring.length; i++) {
      const x = originX + ring[i][0] * pxW;
      const y = originY + ring[i][1] * pxH;
      if (isWgs84) {
        out[i] = [+x.toFixed(7), +y.toFixed(7)];
      } else {
        const [lat, lon] = geo.utmToLatLon(x, y, parsed.zone, parsed.isNorth);
        out[i] = [+lon.toFixed(7), +lat.toFixed(7)];
      }
    }
    return out;
  }

  function maskToGeoJson(lossMask, width, height, transform, crs, haPx) {
    const stride = width + 1;
    const outgoing = new Map(); // vertexKey -> array of { x, y, dir, used }

    function addEdge(x1, y1, x2, y2) {
      const k = vertexKey(x1, y1, stride);
      let list = outgoing.get(k);
      if (!list) {
        list = [];
        outgoing.set(k, list);
      }
      list.push({ x1, y1, x2, y2, dir: dirFromDelta(x2 - x1, y2 - y1), used: false });
    }

    for (let y = 0; y < height; y++) {
      const rowOff = y * width;
      for (let x = 0; x < width; x++) {
        if (!lossMask[rowOff + x]) continue;
        // North empty -> go West
        if (y === 0 || !lossMask[rowOff - width + x]) {
          addEdge(x + 1, y, x, y);
        }
        // West empty -> go South
        if (x === 0 || !lossMask[rowOff + x - 1]) {
          addEdge(x, y, x, y + 1);
        }
        // South empty -> go East
        if (y === height - 1 || !lossMask[rowOff + width + x]) {
          addEdge(x, y + 1, x + 1, y + 1);
        }
        // East empty -> go North
        if (x === width - 1 || !lossMask[rowOff + x + 1]) {
          addEdge(x + 1, y + 1, x + 1, y);
        }
      }
    }

    const outers = [];
    const holes = [];

    for (const edges of outgoing.values()) {
      for (let i = 0; i < edges.length; i++) {
        const start = edges[i];
        if (start.used) continue;

        const ring = [[start.x1, start.y1]];
        let curr = start;
        curr.used = true;

        while (true) {
          ring.push([curr.x2, curr.y2]);
          if (curr.x2 === start.x1 && curr.y2 === start.y1) break;

          const nextKey = vertexKey(curr.x2, curr.y2, stride);
          const candidates = outgoing.get(nextKey);
          if (!candidates) break;

          // Prefer sharpest left turn in screen coords (filled interior on left)
          const preferredOrder = [
            (curr.dir + 3) % 4, // left
            curr.dir,           // straight
            (curr.dir + 1) % 4, // right
            (curr.dir + 2) % 4, // reverse
          ];
          let chosen = null;
          for (let p = 0; p < preferredOrder.length && !chosen; p++) {
            for (let c = 0; c < candidates.length; c++) {
              if (!candidates[c].used && candidates[c].dir === preferredOrder[p]) {
                chosen = candidates[c];
                break;
              }
            }
          }
          if (!chosen) break;
          chosen.used = true;
          curr = chosen;
        }

        const simplified = simplifyOrthogonalRing(ring);
        if (simplified.length < 4) continue;
        const area = ringSignedAreaGeo(simplified);
        if (area > 0) {
          outers.push({ ring: simplified, area, holes: [] });
        } else if (area < 0) {
          holes.push({ ring: simplified, absArea: -area });
        }
      }
    }

    // Assign each hole to the smallest-area outer ring containing an interior hole point
    for (let h = 0; h < holes.length; h++) {
      const [sx, sy] = holeSamplePoint(holes[h].ring);
      let bestIdx = -1;
      let bestArea = Infinity;
      for (let o = 0; o < outers.length; o++) {
        if (outers[o].area <= holes[h].absArea || outers[o].area >= bestArea) continue;
        if (pointInRing(sx, sy, outers[o].ring)) {
          bestArea = outers[o].area;
          bestIdx = o;
        }
      }
      if (bestIdx >= 0) {
        outers[bestIdx].holes.push(holes[h].ring);
      }
    }

    const pixelHa = +Number(haPx).toFixed(4);
    const features = outers.map((poly) => {
      const coords = [projectRingToWgs84(poly.ring, transform, crs)];
      for (let h = 0; h < poly.holes.length; h++) {
        coords.push(projectRingToWgs84(poly.holes[h], transform, crs));
      }
      return {
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: coords,
        },
        properties: {
          class: "canopy_loss_detected",
          pixel_ha: pixelHa,
        },
      };
    });

    return JSON.stringify({ type: "FeatureCollection", features }, null, 2);
  }

  const ExportUtils = {
    makeMetricsCsv,
    makeMarkdown,
    maskToGeoJson,
  };

  root.ExportUtils = ExportUtils;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = ExportUtils;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
