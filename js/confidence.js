(function (root) {
  "use strict";

  const TIER_NONE = 0;
  const TIER_LOW = 1;
  const TIER_MODERATE = 2;
  const TIER_HIGH = 3;

  // Color ramp (RGB): Low = amber, Moderate = orange, High = crimson
  const TIER_COLORS = {
    [TIER_LOW]: [245, 196, 66],
    [TIER_MODERATE]: [235, 118, 36],
    [TIER_HIGH]: [214, 40, 40],
  };

  function roundTo(val, digits) {
    if (!Number.isFinite(val)) return 0;
    const p = 10 ** digits;
    return Math.round(val * p) / p;
  }

  // Normalized difference ratio (a - b) / (a + b) guarded against NaN/Infinity and near-zero denominators.
  function safeNormalizedDiff(a, b) {
    if (!Number.isFinite(a) || !Number.isFinite(b)) return 0.0;
    const denom = a + b;
    if (!Number.isFinite(denom) || Math.abs(denom) < 1e-6) return 0.0;
    const ratio = (a - b) / denom;
    return Number.isFinite(ratio) ? ratio : 0.0;
  }

  function getThresholds(minDrop) {
    const md = Number.isFinite(Number(minDrop)) && Number(minDrop) > 0 ? Number(minDrop) : 0.22;
    return {
      primary_ndvi_drop: roundTo(md, 3),
      primary_nbr_drop: roundTo(md * 0.65, 3),
      moderate_nbr_drop: roundTo(md * 0.9, 3),
      high_ndvi_drop: roundTo(md * 1.4, 3),
      high_nbr_drop: roundTo(md * 1.15, 3),
    };
  }

  /**
   * Classify every detected canopy loss pixel into mutually exclusive tiers:
   *   1 = Low, 2 = Moderate, 3 = High
   *
   * Rules (rule-based spectral/temporal evidence tiers, NOT calibrated probabilities):
   * - Low: meets primary detection without strong multi-index dNBR agreement
   *        (dNBR <= 0.90 * minDrop), OR shows vegetation recovery in an intermediate
   *        timeline year before the target year.
   * - Moderate: multi-index agreement (dNDVI > minDrop AND dNBR > 0.90 * minDrop)
   *        without meeting High criteria or showing recovery.
   * - High: strong multi-index spectral drop (dNDVI > 1.40 * minDrop AND
   *        dNBR > 1.15 * minDrop), OR multi-index loss that persists across consecutive
   *        years without recovery in Annual Timeline mode.
   */
  function classifyConfidence({
    lossMask,
    ndviDrop,
    nbrDrop,
    width,
    height,
    haPx,
    minDrop,
    timelineHistory = null,
    hansenStrict = null,
  }) {
    const n = width * height;
    const tiers = new Uint8Array(n);
    const th = getThresholds(minDrop);
    const hasTimeline = Array.isArray(timelineHistory) && timelineHistory.length >= 2;
    const tLen = hasTimeline ? timelineHistory.length : 0;

    let totalCount = 0;
    let lowCount = 0;
    let modCount = 0;
    let highCount = 0;
    let recoveredCount = 0;
    let persistentCount = 0;

    let refAgreedTotal = 0;
    let refAgreedLow = 0;
    let refAgreedMod = 0;
    let refAgreedHigh = 0;

    const safeHaPx = Number.isFinite(haPx) && haPx > 0 ? haPx : 0;
    for (let i = 0; i < n; i++) {
      if (!lossMask || !lossMask[i]) continue;
      totalCount += 1;

      const dN = ndviDrop && Number.isFinite(ndviDrop[i]) ? ndviDrop[i] : 0;
      const dB = nbrDrop && Number.isFinite(nbrDrop[i]) ? nbrDrop[i] : 0;
      const hasMultiIndex = dN > th.primary_ndvi_drop && dB > th.moderate_nbr_drop;
      const hasElevatedDrop = dN > th.high_ndvi_drop && dB > th.high_nbr_drop;

      let recovered = false;
      let persistedConsecutive = false;

      if (hasTimeline) {
        let seenLoss = false;
        let seenRecoveryAfterLoss = false;
        for (let t = 0; t < tLen; t++) {
          const entry = timelineHistory[t];
          if (!entry) continue;
          const flagged = Boolean(entry.loss && entry.loss[i]);
          const valid = !entry.validMask || Boolean(entry.validMask[i]);
          const yrNdviDrop = entry.ndviDrop ? entry.ndviDrop[i] : NaN;
          const ndviRebound =
            valid && Number.isFinite(yrNdviDrop) && yrNdviDrop < th.primary_ndvi_drop * 0.5;

          if (seenLoss && ((!flagged && valid) || ndviRebound)) {
            seenRecoveryAfterLoss = true;
          }
          if (flagged) {
            seenLoss = true;
          }
        }
        recovered = seenRecoveryAfterLoss;
        const prevEntry = timelineHistory[tLen - 2];
        const lastEntry = timelineHistory[tLen - 1];
        const isConsecutiveYear =
          prevEntry &&
          lastEntry &&
          (!Number.isInteger(prevEntry.year) ||
            !Number.isInteger(lastEntry.year) ||
            lastEntry.year - prevEntry.year === 1);
        persistedConsecutive =
          !recovered &&
          Boolean(isConsecutiveYear) &&
          Boolean(prevEntry && prevEntry.loss && prevEntry.loss[i]) &&
          Boolean(lastEntry && lastEntry.loss && lastEntry.loss[i]);
      }

      if (recovered) recoveredCount += 1;
      if (persistedConsecutive) persistentCount += 1;

      let tier;
      if (recovered || !hasMultiIndex) {
        tier = TIER_LOW;
        lowCount += 1;
      } else if (hasElevatedDrop || persistedConsecutive) {
        tier = TIER_HIGH;
        highCount += 1;
      } else {
        tier = TIER_MODERATE;
        modCount += 1;
      }
      tiers[i] = tier;

      if (hansenStrict && hansenStrict[i]) {
        refAgreedTotal += 1;
        if (tier === TIER_LOW) refAgreedLow += 1;
        else if (tier === TIER_MODERATE) refAgreedMod += 1;
        else refAgreedHigh += 1;
      }
    }

    const lowPct = totalCount > 0 ? roundTo((100 * lowCount) / totalCount, 1) : 0;
    const modPct = totalCount > 0 ? roundTo((100 * modCount) / totalCount, 1) : 0;
    const highPct = totalCount > 0 ? roundTo(Math.max(0, 100 - lowPct - modPct), 1) : 0;

    const totalHa = roundTo(totalCount * safeHaPx, 1);
    const lowHa = roundTo(lowCount * safeHaPx, 1);
    const modHa = roundTo(modCount * safeHaPx, 1);
    const highHa = roundTo(highCount * safeHaPx, 1);

    const rules = {
      low: `dNDVI drop without strong dNBR agreement (dNBR <= ${th.moderate_nbr_drop}), or shows vegetation recovery in a subsequent timeline year.`,
      moderate: `Multi-index agreement (dNDVI > ${th.primary_ndvi_drop} and dNBR > ${th.moderate_nbr_drop}) without meeting High criteria or showing recovery.`,
      high: `Elevated multi-index spectral drop (dNDVI > ${th.high_ndvi_drop} and dNBR > ${th.high_nbr_drop}), or multi-index loss persisting across consecutive years without recovery when Annual Timeline is enabled.`,
    };

    const summary = {
      classification_type: "rule_based_spectral_temporal_tiers",
      note: "Mutually exclusive evidence tiers summing to 100% of detected canopy loss (not calibrated probabilities).",
      temporal_mode: hasTimeline ? `annual_timeline (${tLen} observations)` : "single_pair",
      thresholds: th,
      total_pixels: totalCount,
      total_ha: totalHa,
      recovered_pixels: recoveredCount,
      persistent_pixels: persistentCount,
      tiers: {
        low: { pixels: lowCount, ha: lowHa, pct: lowPct, color: "#f5c442" },
        moderate: { pixels: modCount, ha: modHa, pct: modPct, color: "#eb7624" },
        high: { pixels: highCount, ha: highHa, pct: highPct, color: "#d62828" },
      },
      rules,
      reference_agreement: hansenStrict
        ? {
            note: "Subset of detected canopy loss overlapping Hansen strict loss (reported separately; never added to tier totals).",
            agreed_pixels: refAgreedTotal,
            agreed_ha: roundTo(refAgreedTotal * safeHaPx, 1),
            agreed_pct_of_detected:
              totalCount > 0 ? roundTo((100 * refAgreedTotal) / totalCount, 1) : 0,
            by_tier_ha: {
              low: roundTo(refAgreedLow * safeHaPx, 1),
              moderate: roundTo(refAgreedMod * safeHaPx, 1),
              high: roundTo(refAgreedHigh * safeHaPx, 1),
            },
          }
        : null,
    };

    return { tiers, summary };
  }

  function makeConfidenceOverlayRgba(tiers, width, height) {
    const n = width * height;
    const rgba = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      const t = tiers[i];
      if (!t) continue;
      const rgb = TIER_COLORS[t];
      if (!rgb) continue;
      const d = i * 4;
      rgba[d] = rgb[0];
      rgba[d + 1] = rgb[1];
      rgba[d + 2] = rgb[2];
      rgba[d + 3] = 225;
    }
    return rgba;
  }

  // Diverging spectral-drop heatmap for Leaflet L.imageOverlay (transparent on stable/invalid pixels).
  // dropArr = base - target (positive = spectral drop / canopy loss).
  function makeChangeHeatmapRgba(dropArr, validMask, width, height, variant = "dndvi") {
    const n = width * height;
    const rgba = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n; i++) {
      if (validMask && !validMask[i]) continue;
      const v = dropArr[i];
      if (!Number.isFinite(v)) continue;
      const d = i * 4;

      if (v < -0.08) {
        // Vegetation gain / recovery
        const t = Math.min(1, (-v - 0.08) / 0.25);
        rgba[d] = variant === "dndvi" ? 40 : 28;
        rgba[d + 1] = variant === "dndvi" ? 158 : 148;
        rgba[d + 2] = variant === "dndvi" ? 96 : 138;
        rgba[d + 3] = Math.round(70 + t * 115);
      } else if (v <= 0.06) {
        // Minimal change -> transparent so basemap stays readable
        continue;
      } else if (v <= 0.16) {
        const t = (v - 0.06) / 0.1;
        rgba[d] = 245;
        rgba[d + 1] = Math.round(218 - t * 38);
        rgba[d + 2] = 68;
        rgba[d + 3] = Math.round(95 + t * 70);
      } else if (v <= 0.30) {
        const t = (v - 0.16) / 0.14;
        rgba[d] = Math.round(238 - t * 14);
        rgba[d + 1] = Math.round(148 - t * 78);
        rgba[d + 2] = Math.round(42 - t * 12);
        rgba[d + 3] = Math.round(170 + t * 45);
      } else {
        rgba[d] = variant === "dndvi" ? 201 : 176;
        rgba[d + 1] = 36;
        rgba[d + 2] = variant === "dndvi" ? 36 : 62;
        rgba[d + 3] = 230;
      }
    }
    return rgba;
  }

  function makeHansenLayerRgba(hansenStrict, width, height) {
    const n = width * height;
    const rgba = new Uint8ClampedArray(n * 4);
    if (!hansenStrict) return rgba;
    for (let i = 0; i < n; i++) {
      if (!hansenStrict[i]) continue;
      const d = i * 4;
      rgba[d] = 38;
      rgba[d + 1] = 132;
      rgba[d + 2] = 245;
      rgba[d + 3] = 215;
    }
    return rgba;
  }

  const ConfidenceUtils = {
    TIER_NONE,
    TIER_LOW,
    TIER_MODERATE,
    TIER_HIGH,
    TIER_COLORS,
    safeNormalizedDiff,
    getThresholds,
    classifyConfidence,
    makeConfidenceOverlayRgba,
    makeChangeHeatmapRgba,
    makeHansenLayerRgba,
  };

  root.ConfidenceUtils = ConfidenceUtils;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = ConfidenceUtils;
  }
})(typeof globalThis !== "undefined" ? globalThis : self);
