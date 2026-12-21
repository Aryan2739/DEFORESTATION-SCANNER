(function (root) {
  "use strict";

  const WGS84_A = 6378137.0;
  const WGS84_F = 1.0 / 298.257223563;
  const WGS84_E2 = WGS84_F * (2.0 - WGS84_F);
  const WGS84_EP2 = WGS84_E2 / (1.0 - WGS84_E2);
  const UTM_K0 = 0.9996;
  const DEG2RAD = Math.PI / 180.0;
  const RAD2DEG = 180.0 / Math.PI;

  const MAX_AREA_BY_RES = {
    10: 150.0,
    20: 500.0,
    40: 900.0,
  };
  const MAX_TIMELINE_AREA_10M = 75.0;
  const CONSTRAINED_MAX_AREA_KM2 = 200.0;
  const MONTH_ABBR = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];

  // Precomputed meridional arc coefficients
  const E2 = WGS84_E2;
  const E4 = E2 * E2;
  const E6 = E4 * E2;
  const M_C0 = 1.0 - E2 / 4.0 - (3.0 * E4) / 64.0 - (5.0 * E6) / 256.0;
  const M_C2 = (3.0 * E2) / 8.0 + (3.0 * E4) / 32.0 + (45.0 * E6) / 1024.0;
  const M_C4 = (15.0 * E4) / 256.0 + (45.0 * E6) / 1024.0;
  const M_C6 = (35.0 * E6) / 3072.0;

  const E1 = (1.0 - Math.sqrt(1.0 - E2)) / (1.0 + Math.sqrt(1.0 - E2));
  const E1_2 = E1 * E1;
  const E1_3 = E1_2 * E1;
  const E1_4 = E1_3 * E1;
  const J1 = (3.0 * E1) / 2.0 - (27.0 * E1_3) / 32.0;
  const J2 = (21.0 * E1_2) / 16.0 - (55.0 * E1_4) / 32.0;
  const J3 = (151.0 * E1_3) / 96.0;
  const J4 = (1097.0 * E1_4) / 512.0;

  function utmCrs(bbox) {
    const lon = (bbox[0] + bbox[2]) / 2.0;
    const lat = (bbox[1] + bbox[3]) / 2.0;
    const zone = Math.max(1, Math.min(60, Math.floor((lon + 180.0) / 6.0) + 1));
    return `EPSG:${(lat >= 0 ? 32600 : 32700) + zone}`;
  }

  function parseEpsgUtm(crs) {
    const m = /^EPSG:(326|327)(\d{2})$/i.exec(String(crs || "").trim());
    if (!m) return null;
    const isNorth = m[1] === "326";
    const zone = parseInt(m[2], 10);
    if (zone < 1 || zone > 60) return null;
    return { zone, isNorth };
  }

  function latLonToUtm(lat, lon, zone, isNorth) {
    const phi = lat * DEG2RAD;
    const lam = lon * DEG2RAD;
    const lam0 = ((zone - 1) * 6 - 180 + 3) * DEG2RAD;

    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    const tanPhi = Math.tan(phi);

    const N = WGS84_A / Math.sqrt(1.0 - E2 * sinPhi * sinPhi);
    const T = tanPhi * tanPhi;
    const C = WGS84_EP2 * cosPhi * cosPhi;
    const A = cosPhi * (lam - lam0);
    const A2 = A * A;
    const A3 = A2 * A;
    const A4 = A3 * A;
    const A5 = A4 * A;
    const A6 = A5 * A;

    const M =
      WGS84_A *
      (M_C0 * phi -
        M_C2 * Math.sin(2.0 * phi) +
        M_C4 * Math.sin(4.0 * phi) -
        M_C6 * Math.sin(6.0 * phi));

    const easting =
      UTM_K0 *
        N *
        (A +
          ((1.0 - T + C) * A3) / 6.0 +
          ((5.0 - 18.0 * T + T * T + 72.0 * C - 58.0 * WGS84_EP2) * A5) / 120.0) +
      500000.0;

    let northing =
      UTM_K0 *
      (M +
        N *
          tanPhi *
          (A2 / 2.0 +
            ((5.0 - T + 9.0 * C + 4.0 * C * C) * A4) / 24.0 +
            ((61.0 - 58.0 * T + T * T + 600.0 * C - 330.0 * WGS84_EP2) * A6) / 720.0));

    if (!isNorth) {
      northing += 10000000.0;
    }
    return [easting, northing];
  }

  function utmToLatLon(easting, northing, zone, isNorth) {
    const x = easting - 500000.0;
    const y = isNorth ? northing : northing - 10000000.0;

    const M = y / UTM_K0;
    const mu = M / (WGS84_A * M_C0);

    const fp =
      mu +
      J1 * Math.sin(2.0 * mu) +
      J2 * Math.sin(4.0 * mu) +
      J3 * Math.sin(6.0 * mu) +
      J4 * Math.sin(8.0 * mu);

    const sinFp = Math.sin(fp);
    const cosFp = Math.cos(fp);
    const tanFp = Math.tan(fp);

    const C1 = WGS84_EP2 * cosFp * cosFp;
    const T1 = tanFp * tanFp;
    const denom = 1.0 - E2 * sinFp * sinFp;
    const sqrtDenom = Math.sqrt(denom);
    const N1 = WGS84_A / sqrtDenom;
    const R1 = (WGS84_A * (1.0 - E2)) / (denom * sqrtDenom);
    const D = x / (N1 * UTM_K0);
    const D2 = D * D;
    const D3 = D2 * D;
    const D4 = D3 * D;
    const D5 = D4 * D;
    const D6 = D5 * D;

    const latRad =
      fp -
      ((N1 * tanFp) / R1) *
        (D2 / 2.0 -
          ((5.0 + 3.0 * T1 + 10.0 * C1 - 4.0 * C1 * C1 - 9.0 * WGS84_EP2) * D4) / 24.0 +
          ((61.0 + 90.0 * T1 + 298.0 * C1 + 45.0 * T1 * T1 - 252.0 * WGS84_EP2 - 3.0 * C1 * C1) *
            D6) /
            720.0);

    const lam0 = ((zone - 1) * 6 - 180 + 3) * DEG2RAD;
    const lonRad =
      lam0 +
      (D -
        ((1.0 + 2.0 * T1 + C1) * D3) / 6.0 +
        ((5.0 - 2.0 * C1 + 28.0 * T1 - 3.0 * C1 * C1 + 8.0 * WGS84_EP2 + 24.0 * T1 * T1) * D5) /
          120.0) /
        cosFp;

    return [latRad * RAD2DEG, lonRad * RAD2DEG];
  }

  function utmBoundsFromWgs84(bbox, crs) {
    const parsed = parseEpsgUtm(crs);
    if (!parsed) throw new Error(`Unsupported UTM CRS: ${crs}`);
    const [w, s, e, n] = bbox;
    const midLon = (w + e) / 2.0;
    const midLat = (s + n) / 2.0;
    const pts = [
      [s, w], [s, midLon], [s, e],
      [midLat, w], [midLat, e],
      [n, w], [n, midLon], [n, e],
    ];
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      const [x, y] = latLonToUtm(pts[i][0], pts[i][1], parsed.zone, parsed.isNorth);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    return [minX, minY, maxX, maxY];
  }

  function snapBoundsToGrid(utmBounds, res) {
    const minX = Math.floor(utmBounds[0] / res) * res;
    const minY = Math.floor(utmBounds[1] / res) * res;
    const maxX = Math.ceil(utmBounds[2] / res) * res;
    const maxY = Math.ceil(utmBounds[3] / res) * res;
    const width = Math.max(1, Math.round((maxX - minX) / res));
    const height = Math.max(1, Math.round((maxY - minY) / res));
    return {
      minX,
      minY,
      maxX: minX + width * res,
      maxY,
      width,
      height,
      transform: [minX, maxY, res, -res], // [originX, originY, pixelWidth, pixelHeight]
    };
  }

  function calcAreaKm2(bbox) {
    const [west, south, east, north] = bbox;
    if (
      !Number.isFinite(west) ||
      !Number.isFinite(south) ||
      !Number.isFinite(east) ||
      !Number.isFinite(north) ||
      east <= west ||
      north <= south
    ) {
      return 0.0;
    }
    const latRad = ((south + north) / 2.0) * DEG2RAD;
    const wKm = (east - west) * 111.32 * Math.cos(latRad);
    const hKm = (north - south) * 110.57;
    return Math.max(0.0, wKm * hKm);
  }

  function parseCoordsOrUrl(urlOrText) {
    const text = String(urlOrText || "").trim();
    const patterns = [
      /@(-?\d+\.\d+),(-?\d+\.\d+)/,
      /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/,
      /(-?\d+\.\d+)\s*,\s*(-?\d+\.\d+)/,
    ];
    for (let i = 0; i < patterns.length; i++) {
      const m = patterns[i].exec(text);
      if (m) {
        const lat = parseFloat(m[1]);
        const lon = parseFloat(m[2]);
        if (lat >= -90.0 && lat <= 90.0 && lon >= -180.0 && lon <= 180.0) {
          return { lat, lon };
        }
      }
    }
    return null;
  }

  function lastDayOfMonth(year, month) {
    return new Date(Date.UTC(year, month, 0)).getUTCDate();
  }

  function validateRunParams(bbox, y1, y2, m1, m2, res, timeline, today, options) {
    const now = today || new Date();
    const curYear = now.getFullYear();
    const curMonth = now.getMonth() + 1;
    const curDay = now.getDate();
    const profile = options && options.deviceProfile;
    const isConstrained = Boolean(profile && profile.mode === "constrained");

    const errors = [];
    const km2 = calcAreaKm2(bbox);
    const defaultMaxKm2 = MAX_AREA_BY_RES[res] || 500.0;
    const maxKm2 = isConstrained
      ? Math.min(
          defaultMaxKm2,
          typeof profile.maxAreaKm2 === "number" ? profile.maxAreaKm2 : CONSTRAINED_MAX_AREA_KM2
        )
      : defaultMaxKm2;

    if (isConstrained && res < 40) {
      errors.push(
        `Device memory mode limits resolution to 40 m to keep browser memory safe (selected: ${res} m). ` +
        `Switch to 40 m or unlock full limits.`
      );
    }

    if (km2 <= 0.1) {
      errors.push("Selected bounding box is invalid or smaller than 0.1 km².");
    } else if (km2 > maxKm2) {
      const modeHint = isConstrained
        ? "Draw a smaller box or unlock full limits."
        : "Switch to 20 m / 40 m resolution or draw a smaller box.";
      errors.push(
        `Selected area is ${km2.toFixed(1)} km², which exceeds the ${maxKm2.toFixed(0)} km² ` +
        `limit for ${res} m resolution. ${modeHint}`
      );
    }

    if (res === 10 && timeline && km2 > MAX_TIMELINE_AREA_10M) {
      errors.push(
        `Annual Timeline at 10 m resolution is limited to ${MAX_TIMELINE_AREA_10M.toFixed(0)} km² ` +
        `(current: ${km2.toFixed(1)} km²) to keep browser memory safe. Use 20 m resolution.`
      );
    }

    if (
      isConstrained &&
      timeline &&
      typeof profile.maxTimelineSpanYears === "number" &&
      Number.isInteger(y1) &&
      Number.isInteger(y2) &&
      y2 - y1 > profile.maxTimelineSpanYears
    ) {
      errors.push(
        `Device memory mode limits Annual Timeline spans to ${profile.maxTimelineSpanYears} years ` +
        `(current: ${y2 - y1} years). Shorten the year range, uncheck Annual timeline, or unlock full limits.`
      );
    }

    if (!Number.isInteger(y1) || !Number.isInteger(y2) || y1 < 2017 || y2 < 2017) {
      errors.push("Years must be 2017 or later (Sentinel-2 L2A archive coverage).");
    } else if (y1 >= y2) {
      errors.push("Baseline year must be earlier than Target year.");
    }

    if (!Number.isInteger(m1) || !Number.isInteger(m2) || m1 < 1 || m1 > 12 || m2 < 1 || m2 > 12) {
      errors.push("Acquisition months must be between January and December.");
    } else if (m1 > m2) {
      errors.push("From month must not be later than To month.");
    }

    if (Number.isInteger(m1) && Number.isInteger(m2) && m1 >= 1 && m2 <= 12) {
      const checks = [
        ["Baseline year", y1],
        ["Target year", y2],
      ];
      for (const [label, yr] of checks) {
        if (!Number.isInteger(yr)) continue;
        if (yr > curYear) {
          errors.push(`${label} (${yr}) is in the future.`);
        } else if (yr === curYear) {
          const lastDay = lastDayOfMonth(yr, m2);
          const isAfterToday =
            m2 > curMonth || (m2 === curMonth && lastDay > curDay);
          if (isAfterToday) {
            const isoToday = `${curYear}-${String(curMonth).padStart(2, "0")}-${String(curDay).padStart(2, "0")}`;
            errors.push(
              `Acquisition window ${MONTH_ABBR[m1 - 1]} to ${MONTH_ABBR[m2 - 1]} ${yr} ` +
              `is not complete yet (today is ${isoToday}). ` +
              `Select an earlier target year (e.g., ${curYear - 1}) or earlier completed months.`
            );
          }
        }
      }
    }

    return errors;
  }

  const GeoUtils = {
    MAX_AREA_BY_RES,
    MAX_TIMELINE_AREA_10M,
    CONSTRAINED_MAX_AREA_KM2,
    utmCrs,
    parseEpsgUtm,
    latLonToUtm,
    utmToLatLon,
    utmBoundsFromWgs84,
    snapBoundsToGrid,
    calcAreaKm2,
    parseCoordsOrUrl,
    lastDayOfMonth,
    validateRunParams,
  };

  root.GeoUtils = GeoUtils;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = GeoUtils;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
