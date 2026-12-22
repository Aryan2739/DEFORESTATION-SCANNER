// Credited photographs change independently of the scanner and its data.
const hero = document.getElementById("hero");
const photos = [...hero.closest(".feature-story").querySelectorAll(".scene")];
const toggle = document.getElementById("photo-toggle");
const prev = document.getElementById("photo-prev");
const next = document.getElementById("photo-next");
const count = hero.querySelector(".photo-count");
const source = document.getElementById("photo-source");
const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const duration = 12000;
const pad = n => String(n).padStart(2, "0");
let slide = photos[0];
let visible = true;
let paused = reduced.matches;
let elapsed = 0;
let started = 0;
let timer;
let camera;
let progress;

function controls() {
  // A cached secondary photo should never displace the opening image during load.
  if (!slide.complete) return;
  const ready = photos.filter(image => image.complete && image.naturalWidth);
  const index = ready.indexOf(slide);
  if (index < 0 && ready.length) {
    show(ready[0]);
    return;
  }
  document.getElementById("photo-number").textContent = pad(index + 1);
  document.getElementById("photo-total").textContent = pad(ready.length);
  toggle.hidden = prev.hidden = next.hidden = count.hidden = ready.length < 2;
  source.hidden = !ready.length;
  hero.querySelector(".gallery").hidden = !ready.length;
  sync();
}

function stop() {
  if (timer) {
    clearTimeout(timer);
    timer = null;
    elapsed += performance.now() - started;
  }
  camera?.pause();
  progress?.pause();
}

function sync() {
  stop();
  toggle.classList.toggle("paused", paused);
  toggle.setAttribute("aria-label", paused ? "Play slideshow" : "Pause slideshow");
  source.setAttribute("aria-live", paused ? "polite" : "off");
  if (paused || !visible || document.hidden || toggle.hidden || source.matches(":focus, :hover")) return;
  if (!camera && !reduced.matches) {
    camera = slide.animate([
      { transform: "scale(1.035) translate3d(0,0,0)" },
      { transform: "scale(1.14) translate3d(-1.5%,1.5%,0)" },
    ], { duration: duration + 1500, fill: "both" });
    progress = count.querySelector("i").animate(
      [{ transform: "scaleX(0)" }, { transform: "scaleX(1)" }],
      { duration, fill: "both" }
    );
  }
  camera?.play();
  progress?.play();
  started = performance.now();
  timer = setTimeout(() => advance(1), Math.max(0, duration - elapsed));
}

function show(image) {
  stop();
  // Freeze the outgoing photo while it fades, so it never jumps back to its initial crop.
  const outgoing = camera;
  if (outgoing) setTimeout(() => outgoing.cancel(), 1350);
  progress?.cancel();
  camera = progress = null;
  elapsed = 0;
  slide.classList.remove("current");
  slide = image;
  slide.classList.add("current");
  source.href = image.dataset.source;
  document.getElementById("photo-title").textContent = image.dataset.title;
  document.getElementById("photo-credit").textContent = image.dataset.credit;
  controls();
}

function advance(direction, manual = false) {
  const ready = photos.filter(image => image.complete && image.naturalWidth);
  if (ready.length < 2) return;
  if (manual) paused = true;
  show(ready[(ready.indexOf(slide) + direction + ready.length) % ready.length]);
}

toggle.addEventListener("click", () => { paused = !paused; sync(); });
prev.addEventListener("click", () => advance(-1, true));
next.addEventListener("click", () => advance(1, true));
hero.querySelector(".gallery").addEventListener("keydown", event => {
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    advance(event.key === "ArrowLeft" ? -1 : 1, true);
  }
});
// Horizontal swipes browse photos without intercepting vertical page scrolling.
let touch;
hero.addEventListener("touchstart", event => {
  touch = event.touches.length === 1 && !event.target.closest("button, a") ? event.touches[0] : null;
}, { passive: true });
hero.addEventListener("touchend", event => {
  if (!touch) return;
  const dx = event.changedTouches[0].clientX - touch.clientX;
  const dy = event.changedTouches[0].clientY - touch.clientY;
  touch = null;
  if (Math.abs(dx) > Math.max(55, 2 * Math.abs(dy))) advance(dx < 0 ? 1 : -1, true);
}, { passive: true });
hero.addEventListener("touchcancel", () => { touch = null; });
for (const event of ["pointerenter", "pointerleave", "focus", "blur"]) source.addEventListener(event, sync);
for (const image of photos) {
  image.addEventListener("load", controls);
  image.addEventListener("error", controls);
}
document.addEventListener("visibilitychange", sync);
reduced.addEventListener("change", () => { paused = reduced.matches; show(slide); });
new IntersectionObserver(([entry]) => {
  visible = entry.isIntersecting;
  sync();
}).observe(hero);
controls();

const forest = document.querySelector(".canopy img");
if (forest) {
  const hideForest = () => {
    forest.parentElement.hidden = true;
    forest.closest(".guide")?.classList.add("no-photo");
  };
  forest.addEventListener("error", hideForest);
  if (forest.complete && !forest.naturalWidth) hideForest();
}
