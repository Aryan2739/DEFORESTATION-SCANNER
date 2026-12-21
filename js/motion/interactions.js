// Pure CSS/pointer interactions (no external dependencies):
// - 3D card tilt + specular border spotlight on capability cards
// - Restrained magnetic hover on primary CTA buttons
// - Pointer, touch, and keyboard draggable Hasdeo Arand comparison slider
//   (notifies scroll choreography to yield scrub immediately on manual control)

function initCardTilt() {
  const canHover = window.matchMedia("(hover: hover)").matches;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!canHover || reduced) return;

  const cards = document.querySelectorAll("[data-tilt]");
  for (const card of cards) {
    let rafId = null;
    card.addEventListener("pointermove", (ev) => {
      const rect = card.getBoundingClientRect();
      const px = (ev.clientX - rect.left) / Math.max(rect.width, 1);
      const py = (ev.clientY - rect.top) / Math.max(rect.height, 1);
      if (rafId) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        card.style.setProperty("--mx", `${(px * 100).toFixed(1)}%`);
        card.style.setProperty("--my", `${(py * 100).toFixed(1)}%`);
        const rotY = (px - 0.5) * 9;
        const rotX = (0.5 - py) * 9;
        card.style.transform = `perspective(1000px) rotateX(${rotX.toFixed(2)}deg) rotateY(${rotY.toFixed(2)}deg)`;
      });
    });
    card.addEventListener("pointerleave", () => {
      if (rafId) cancelAnimationFrame(rafId);
      card.style.transform = "";
    });
  }
}

function initMagneticButtons() {
  const canHover = window.matchMedia("(hover: hover)").matches;
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!canHover || reduced) return;

  const buttons = document.querySelectorAll(".btn-magnetic");
  for (const btn of buttons) {
    btn.addEventListener("pointermove", (ev) => {
      if (btn.disabled) return;
      const rect = btn.getBoundingClientRect();
      const dx = ((ev.clientX - rect.left) / Math.max(rect.width, 1) - 0.5) * 8;
      const dy = ((ev.clientY - rect.top) / Math.max(rect.height, 1) - 0.5) * 8;
      btn.style.transform = `translate3d(${dx.toFixed(2)}px, ${dy.toFixed(2)}px, 0)`;
    });
    btn.addEventListener("pointerleave", () => {
      btn.style.transform = "";
    });
  }
}

function initCaseStudySlider() {
  const frame = document.getElementById("case-study-frame");
  const handle = document.getElementById("case-slider-handle");
  if (!frame || !handle) return;

  let pct = parseFloat(handle.getAttribute("aria-valuenow")) || 50;
  let dragging = false;
  let rafId = null;
  let manualNotified = false;

  const notifyManual = () => {
    if (manualNotified) return;
    manualNotified = true;
    window.dispatchEvent(new CustomEvent("ds:case-manual"));
  };

  const readCurrentPct = () => {
    const raw = parseFloat(frame.style.getPropertyValue("--split"));
    if (Number.isFinite(raw)) return raw;
    const aria = parseFloat(handle.getAttribute("aria-valuenow"));
    return Number.isFinite(aria) ? aria : pct;
  };

  const applySplit = (nextPct) => {
    pct = Math.max(0, Math.min(100, nextPct));
    if (rafId) cancelAnimationFrame(rafId);
    rafId = requestAnimationFrame(() => {
      frame.style.setProperty("--split", `${pct.toFixed(2)}%`);
      handle.setAttribute("aria-valuenow", String(Math.round(pct)));
    });
  };

  const setFromClientX = (clientX) => {
    const rect = frame.getBoundingClientRect();
    if (rect.width <= 0) return;
    applySplit(((clientX - rect.left) / rect.width) * 100);
  };

  const onPointerDown = (ev) => {
    notifyManual();
    dragging = true;
    try {
      handle.setPointerCapture(ev.pointerId);
    } catch {
      // Ignore synthetic events without pointer capture support
    }
    setFromClientX(ev.clientX);
  };

  const onPointerMove = (ev) => {
    if (!dragging) return;
    setFromClientX(ev.clientX);
  };

  const onPointerUp = () => {
    dragging = false;
  };

  handle.addEventListener("pointerdown", onPointerDown);
  frame.addEventListener("pointerdown", (ev) => {
    if (ev.target === handle || handle.contains(ev.target)) return;
    notifyManual();
    setFromClientX(ev.clientX);
    dragging = true;
  });
  window.addEventListener("pointermove", onPointerMove, { passive: true });
  window.addEventListener("pointerup", onPointerUp, { passive: true });
  window.addEventListener("pointercancel", onPointerUp, { passive: true });

  handle.addEventListener("keydown", (ev) => {
    const step = ev.shiftKey ? 10 : 5;
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight" || ev.key === "Home" || ev.key === "End") {
      ev.preventDefault();
      notifyManual();
      const base = readCurrentPct();
      if (ev.key === "ArrowLeft") applySplit(base - step);
      else if (ev.key === "ArrowRight") applySplit(base + step);
      else if (ev.key === "Home") applySplit(0);
      else if (ev.key === "End") applySplit(100);
    }
  });
}

function initInteractions() {
  initCardTilt();
  initMagneticButtons();
  initCaseStudySlider();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initInteractions);
} else {
  initInteractions();
}
