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

// Sample the existing, moving image into a small lens. No additional requests,
// pixel readback or full-screen filter. All geometry is in CSS pixels.
function installLens() {
  const enabled = matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)");
  const layer = hero.closest(".feature-story").querySelector(".photographs");
  const lens = document.createElement("canvas");
  const ctx = lens.getContext("2d");
  if (!ctx) return;
  lens.className = "water-lens";
  lens.hidden = true;
  layer.append(lens);
  let x, y, tx, ty, radius, half, alpha = 0, active = false;
  let tick = 0, last = 0, angle = 0, stretch = 0;
  const tau = Math.PI * 2;

  function resize() {
    radius = Math.min(136, Math.max(76, innerWidth * .084), innerHeight * .2);
    half = Math.ceil(radius * 1.58);
    const density = Math.min(2, devicePixelRatio);
    lens.width = lens.height = Math.ceil(half * 2 * density);
    lens.style.width = lens.style.height = 2 * half + "px";
    ctx.setTransform(density, 0, 0, density, half * density, half * density);
  }
  function reset() {
    cancelAnimationFrame(tick);
    tick = last = alpha = stretch = 0;
    active = false;
    lens.hidden = true;
  }
  function move(event) {
    if (!enabled.matches || event.pointerType !== "mouse" ||
        event.target.closest("a,button,.gallery") || event.buttons) {
      active = false;
      return;
    }
    tx = event.clientX;
    ty = event.clientY;
    active = true;
    if (!tick) {
      if (!radius) resize();
      x = tx;
      y = ty;
      tick = requestAnimationFrame(draw);
    }
  }
  function draw(now) {
    const dt = Math.min(54, now - last || 16);
    if (dt < 25 && Math.abs(tx-x) + Math.abs(ty-y) < .4 && alpha > .99 && active) {
      tick = requestAnimationFrame(draw);
      return;
    }
    last = now;
    const dx = tx - x, dy = ty - y;
    const speed = Math.hypot(dx, dy);
    const follow = 1 - Math.exp(-dt / 57);
    x += dx * follow;
    y += dy * follow;
    alpha += ((active ? 1 : 0) - alpha) * (1 - Math.exp(-dt / 108));
    if (!active && alpha < .012) return reset();
    stretch += (Math.min(.28, speed / 490) - stretch) * (1 - Math.exp(-dt / 95));
    if (speed > 2) {
      const delta = Math.atan2(dy, dx) - angle;
      angle += Math.atan2(Math.sin(delta), Math.cos(delta)) * follow;
    }

    const box = layer.getBoundingClientRect();
    const t = now * .001;
    const r = radius * (.66 + alpha * .34);
    const rim = new Path2D();
    for (let i = 0; i < 96; i++) {
      const a = tau * i / 96;
      const ripple = .046 * Math.sin(3*a + 1.45*t) + .025 * Math.cos(4*a - t);
      const distance = r * (1 + ripple + stretch * Math.cos(2*(a-angle)) * .8);
      rim.lineTo(distance * Math.cos(a), distance * Math.sin(a));
    }
    rim.closePath();
    ctx.clearRect(-half, -half, half*2, half*2);
    ctx.save();
    ctx.clip(rim);
    // Match object-fit: cover, including the slideshow camera and the Bolivia crop.
    for (const photo of photos) {
      if (!photo.naturalWidth) continue;
      const style = getComputedStyle(photo);
      const weight = Number(style.opacity);
      if (!weight) continue;
      const b = photo.getBoundingClientRect();
      const [px, py] = style.objectPosition.split(" ").map(v => parseFloat(v) / 100);
      const scale = Math.max(b.width / photo.naturalWidth, b.height / photo.naturalHeight);
      const w = photo.naturalWidth * scale, h = photo.naturalHeight * scale;
      const left = b.left + (b.width-w) * px - x;
      const top = b.top + (b.height-h) * py - y;
      ctx.globalAlpha = weight;
      const zoom = 1 + .095 * alpha;
      ctx.drawImage(photo, left * zoom, top * zoom, w * zoom, h * zoom);
    }
    ctx.globalAlpha = 1;
    const edge = ctx.createRadialGradient(0,0,r*.62,0,0,r*1.09);
    edge.addColorStop(0,"#00000000");
    edge.addColorStop(.77,"#04202a38");
    edge.addColorStop(1,"#c8ffff40");
    ctx.fillStyle = edge;
    ctx.fillRect(-half,-half,half*2,half*2);
    ctx.restore();
    const glint = ctx.createLinearGradient(-r,-r,r,r);
    glint.addColorStop(0,"#ffffffee");
    glint.addColorStop(.48,"#aaffff14");
    glint.addColorStop(1,"#d8ffffba");
    ctx.strokeStyle = glint;
    ctx.lineWidth = 1.25;
    ctx.stroke(rim);
    lens.style.transform = "translate3d(" + (x-box.left-half) + "px," + (y-box.top-half) + "px,0)";
    lens.style.opacity = alpha * .79;
    lens.hidden = false;
    tick = requestAnimationFrame(draw);
  }
  hero.addEventListener("pointermove", move, { passive:true });
  for (const type of ["pointerleave","pointercancel","pointerdown"]) {
    hero.addEventListener(type, () => { active = false; });
  }
  window.addEventListener("scroll", () => { active = false; }, { passive:true });
  window.addEventListener("resize", () => { reset(); radius = 0; });
  window.addEventListener("blur", () => { active = false; });
  document.addEventListener("visibilitychange", reset);
  enabled.addEventListener("change", reset);
}
installLens();
