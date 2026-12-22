const nav = document.getElementById("site-nav");
const toggle = nav.querySelector(".menu-toggle");
const links = [...nav.querySelectorAll(".nav-links a")];

function menu(open) {
  toggle.setAttribute("aria-expanded", String(open));
  nav.classList.toggle("expanded", open);
}

toggle.addEventListener("click", () => menu(!nav.classList.contains("expanded")));
document.addEventListener("click", ev => {
  if (!toggle.contains(ev.target)) menu(false);
});
nav.addEventListener("focusout", ev => {
  if (!nav.contains(ev.relatedTarget)) menu(false);
});
document.addEventListener("keydown", ev => {
  if (ev.key === "Escape" && nav.classList.contains("expanded")) {
    menu(false);
    toggle.focus();
  }
});
matchMedia("(max-width: 900px)").addEventListener("change", () => menu(false));

function updateNav() {
  nav.classList.toggle("scrolled", window.scrollY > 12);
  const active = links.findIndex(link => {
    if (link.classList.contains("hidden") || !link.hash) return false;
    const section = document.querySelector(link.hash);
    if (!section || section.classList.contains("hidden")) return false;
    const { top, bottom } = section.getBoundingClientRect();
    return top <= innerHeight * .35 && bottom > innerHeight * .35;
  });
  links.forEach((link, i) => {
    if (i === active) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  });
}
window.addEventListener("scroll", updateNav, { passive: true });
updateNav();

// Manual comparison keeps its position while the reader scrolls.
const frame = document.getElementById("case-study-frame");
const handle = document.getElementById("case-slider-handle");
function split(percent) {
  const value = Math.max(0, Math.min(100, percent));
  frame.style.setProperty("--split", value + "%");
  handle.setAttribute("aria-valuenow", Math.round(value));
  handle.setAttribute("aria-valuetext", Math.round(value) + "% of the 2016 image visible");
}

let touched = false;
function scrub(ev) {
  touched = true;
  const rect = frame.getBoundingClientRect();
  split(100 * (ev.clientX - rect.left) / rect.width);
}
frame.addEventListener("pointerdown", ev => {
  if (!ev.isPrimary || ev.button !== 0) return;
  frame.classList.add("engaged");
  frame.setPointerCapture(ev.pointerId);
  scrub(ev);
});
frame.addEventListener("pointermove", ev => {
  if (frame.hasPointerCapture(ev.pointerId)) scrub(ev);
});
handle.addEventListener("keydown", ev => {
  const value = parseFloat(frame.style.getPropertyValue("--split"));
  const by = ev.shiftKey ? 10 : 5;
  const next = { Home: 0, End: 100, ArrowLeft: value - by, ArrowRight: value + by,
    ArrowUp: value + by, ArrowDown: value - by };
  if (Object.hasOwn(next, ev.key)) {
    ev.preventDefault();
    touched = true;
    frame.classList.add("engaged");
    split(next[ev.key]);
  }
});

// Never present a modern basemap as a historical scene if a frame fails.
function missingImage() {
  frame.classList.add("unavailable");
  document.getElementById("case-caption").textContent =
    "Comparison imagery is unavailable. Open the original case study to see the frames.";
}
for (const image of frame.querySelectorAll("img")) {
  image.addEventListener("error", missingImage);
  if (image.complete && !image.naturalWidth) missingImage();
}

if ("IntersectionObserver" in window) {
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  // One pass demonstrates the divider, always yielding to input.
  const sample = new IntersectionObserver(([entry]) => {
    if (!entry.isIntersecting || entry.intersectionRatio < .71) return;
    sample.disconnect();
    if (motion.matches || touched || ![...frame.querySelectorAll("img")].every(img => img.naturalWidth)) return;
    const start = performance.now();
    const area = document.getElementById("case-area");
    const hectares = Number(area.textContent.replaceAll(",", ""));
    function intro(now) {
      const t = motion.matches ? 1 : Math.min(1, (now - start) / 1800);
      const angle = Math.PI * t;
      if (!touched) split(50 + Math.sin(2 * angle) * Math.sin(angle) * 35);
      area.textContent = Math.round(hectares * (1 - (1 - t) ** 3)).toLocaleString("en-US");
      if (t < 1) requestAnimationFrame(intro);
    }
    requestAnimationFrame(intro);
  }, { threshold: .72 });
  sample.observe(frame);

  const reveal = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("revealed");
      reveal.unobserve(entry.target);
    }
  }, { threshold: .1 });
  document.querySelectorAll(".case-copy, .verify-card, .verify-panel, .results-head-screen")
    .forEach(node => reveal.observe(node));
}

for (const image of document.querySelectorAll(".step-photo img")) {
  const hide = () => { image.parentElement.hidden = true; };
  image.addEventListener("error", hide);
  if (image.complete && !image.naturalWidth) hide();
}

if ("IntersectionObserver" in window) {
  const steps = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("in-view");
      steps.unobserve(entry.target);
    }
  }, { rootMargin:"0px 0px -5% 0px", threshold:.08 });
  document.querySelectorAll(".steps article").forEach(node => steps.observe(node));

  // Decorative counters are siblings. Exports and screen readers always get
  // the original result, including its precision, sign and units.
  const reduce = matchMedia("(prefers-reduced-motion: reduce)");
  const readings = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (!isIntersecting) continue;
      readings.unobserve(target);
      const raw = target.textContent.trim();
      const parts = raw.match(/^([+−-]?)([\d,]+)(\.\d+)?(\s*%?)$/);
      if (!parts || reduce.matches) continue;
      const value = Number((parts[2] + (parts[3] || "")).replaceAll(",", ""));
      if (!value || !Number.isFinite(value)) continue;
      const digits = (parts[3]?.length || 1) - 1;
      const format = new Intl.NumberFormat("en-US", {
        minimumFractionDigits:digits, maximumFractionDigits:digits,
        useGrouping:parts[2].includes(",")
      });
      const copy = document.createElement("div");
      copy.className = "metric-val roll";
      copy.setAttribute("aria-hidden", "true");
      target.after(copy);
      target.classList.add("counting");
      const start = performance.now();
      function count(now) {
        const t = Math.max(0, (now-start)/640);
        if (t >= 1 || reduce.matches || target.textContent.trim() !== raw) {
          target.classList.remove("counting");
          copy.remove();
          return;
        }
        copy.textContent = parts[1] + format.format(value * (1 - (1-t)**4)) + parts[4];
        requestAnimationFrame(count);
      }
      count(start);
    }
  }, {threshold:.4});
  document.querySelectorAll(".metric-card .metric-val").forEach(node => readings.observe(node));
}

// Measure the stationary wrapper so the moving image cannot jitter its own hit area.
const tiltAllowed = matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
for (const stage of document.querySelectorAll(".tilt-stage")) {
  let frameId = 0;
  let x, y;
  function tilt() {
    frameId = 0;
    const bounds = stage.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const u = (x - bounds.left) / bounds.width;
    const v = (y - bounds.top) / bounds.height;
    stage.style.setProperty("--pitch", (0.5-v)*18 + "deg");
    stage.style.setProperty("--yaw", (u-0.5)*15 + "deg");
    stage.style.setProperty("--hot-x", u*100 + "%");
    stage.style.setProperty("--hot-y", v*100 + "%");
    stage.classList.add("is-tilting");
  }
  function settle() {
    cancelAnimationFrame(frameId);
    frameId = 0;
    stage.classList.remove("is-tilting");
  }
  stage.addEventListener("pointermove", event => {
    if (!tiltAllowed.matches || event.pointerType !== "mouse") return;
    x = event.clientX;
    y = event.clientY;
    if (!frameId) frameId = requestAnimationFrame(tilt);
  }, {passive:true});
  stage.addEventListener("pointerleave", settle);
  stage.addEventListener("pointercancel", settle);
  tiltAllowed.addEventListener("change", settle);
  window.addEventListener("blur", settle);
}
