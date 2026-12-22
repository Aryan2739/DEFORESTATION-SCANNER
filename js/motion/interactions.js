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
    if (!entry.isIntersecting) return;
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
  }, { threshold: .45 });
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
