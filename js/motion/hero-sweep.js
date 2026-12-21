// Interactive Hasdeo Arand before/after hero detection showcase with gentle emerald scan sweep.
// Pauses automatically on hover/drag, when #hero scrolls off-screen, when the tab is hidden,
// while a live scan is running, or when prefers-reduced-motion: reduce is active.

function setHeroSweepState(patch) {
  window.__dsHeroSweep = {
    ...(window.__dsHeroSweep || {}),
    ...patch,
  };
}

function initHeroSweep() {
  const hero = document.getElementById("hero");
  const frame = document.getElementById("hero-detect-frame");
  const handle = document.getElementById("hero-detect-handle");
  if (!hero || !frame || !handle) return;

  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  let pct = 54;
  let dir = -1; // -1 sweeps toward 2025 clearing (left), +1 back toward 2016 forest
  let hovering = false;
  let dragging = false;
  let heroVisible = true;
  let tabHidden = document.hidden;
  const cancelBtn = document.getElementById("cancel-btn");
  let scanRunning = Boolean(cancelBtn && !cancelBtn.classList.contains("hidden"));
  let rafId = null;
  let lastTs = performance.now();

  const applySplit = (nextPct) => {
    pct = Math.max(8, Math.min(92, nextPct));
    frame.style.setProperty("--hero-split", `${pct.toFixed(2)}%`);
    handle.setAttribute("aria-valuenow", String(Math.round(pct)));
  };

  const pauseReason = () => {
    if (reducedMotion) return "reduced-motion";
    if (dragging) return "dragging";
    if (hovering) return "hover";
    if (scanRunning) return "scan-running";
    if (tabHidden) return "tab-hidden";
    if (!heroVisible) return "hero-offscreen";
    return null;
  };

  const syncLoop = () => {
    const reason = pauseReason();
    frame.classList.toggle("is-paused", Boolean(reason));
    setHeroSweepState({
      active: !reducedMotion,
      paused: Boolean(reason),
      reason,
      split: Math.round(pct),
    });
    if (reason) {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      return;
    }
    if (rafId === null) {
      lastTs = performance.now();
      rafId = requestAnimationFrame(tick);
    }
  };

  const tick = (now) => {
    const reason = pauseReason();
    if (reason) {
      rafId = null;
      setHeroSweepState({ paused: true, reason, split: Math.round(pct) });
      return;
    }
    const dt = Math.min((now - lastTs) / 1000, 0.08);
    lastTs = now;
    // Gentle ping-pong sweep between 22% (mostly 2025 clearing) and 78% (mostly 2016 forest)
    pct += dir * dt * 11;
    if (pct <= 22) {
      pct = 22;
      dir = 1;
    } else if (pct >= 78) {
      pct = 78;
      dir = -1;
    }
    frame.style.setProperty("--hero-split", `${pct.toFixed(2)}%`);
    handle.setAttribute("aria-valuenow", String(Math.round(pct)));
    setHeroSweepState({ paused: false, reason: null, split: Math.round(pct) });
    rafId = requestAnimationFrame(tick);
  };

  const setFromClientX = (clientX) => {
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0) return;
    applySplit(((clientX - rect.left) / rect.width) * 100);
    setHeroSweepState({ split: Math.round(pct) });
  };

  // Hover & pointer drag interaction
  frame.addEventListener("pointerenter", () => {
    hovering = true;
    syncLoop();
  });
  frame.addEventListener("pointerleave", () => {
    hovering = false;
    if (!dragging) syncLoop();
  });
  const startDrag = (ev) => {
    dragging = true;
    try {
      handle.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore synthetic events without pointer capture support
    }
    setFromClientX(ev.clientX);
    syncLoop();
  };
  handle.addEventListener("pointerdown", startDrag);
  frame.addEventListener("pointerdown", (ev) => {
    if (ev.target === handle || handle.contains(ev.target)) return;
    dragging = true;
    setFromClientX(ev.clientX);
    syncLoop();
  });
  window.addEventListener("pointermove", (ev) => {
    if (!dragging) return;
    setFromClientX(ev.clientX);
  }, { passive: true });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    syncLoop();
  };
  window.addEventListener("pointerup", endDrag, { passive: true });
  window.addEventListener("pointercancel", endDrag, { passive: true });

  // Keyboard accessible split handle
  handle.addEventListener("keydown", (ev) => {
    const step = ev.shiftKey ? 10 : 5;
    if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      hovering = true;
      applySplit(pct - step);
      syncLoop();
    } else if (ev.key === "ArrowRight") {
      ev.preventDefault();
      hovering = true;
      applySplit(pct + step);
      syncLoop();
    } else if (ev.key === "Home") {
      ev.preventDefault();
      hovering = true;
      applySplit(8);
      syncLoop();
    } else if (ev.key === "End") {
      ev.preventDefault();
      hovering = true;
      applySplit(92);
      syncLoop();
    }
  });

  // Pause when off-screen, tab-hidden, or during live scan
  if (typeof IntersectionObserver === "function") {
    const io = new IntersectionObserver(
      (entries) => {
        heroVisible = entries.some((entry) => entry.isIntersecting);
        syncLoop();
      },
      { threshold: 0.12 }
    );
    io.observe(hero);
  }
  document.addEventListener("visibilitychange", () => {
    tabHidden = document.hidden;
    syncLoop();
  });
  window.addEventListener("ds:scan-state", (ev) => {
    scanRunning = Boolean(ev.detail && ev.detail.running);
    syncLoop();
  });

  applySplit(pct);
  syncLoop();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initHeroSweep);
} else {
  initHeroSweep();
}
