const nav = document.getElementById("site-nav");
const toggle = nav.querySelector(".menu-toggle");
const links = [...nav.querySelectorAll(".nav-links a")];
const sections = links.map(link => document.querySelector(link.hash));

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
  const active = sections.findIndex(section => {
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

function scrub(ev) {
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
  const reveal = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add("revealed");
      reveal.unobserve(entry.target);
    }
  }, { threshold: .1 });
  document.querySelectorAll(".capabilities-grid li, .case-copy, .trust-card, .results-head-screen")
    .forEach(node => reveal.observe(node));
}
