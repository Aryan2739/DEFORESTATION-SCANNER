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
  let tick = 0, last = 0;
  const wake = Array.from({length: 8}, () => ({x:0, y:0}));
  // A compact density field lets the drops merge, neck and break apart.
  // Only this procedural mask is sampled. Satellite pixels stay on the GPU.
  const size = 256, mid = size / 2;
  const field = new Float32Array(size * size);
  const mask = document.createElement("canvas");
  mask.width = mask.height = size;
  const ink = mask.getContext("2d");
  const pixels = ink.createImageData(size, size);
  function drop(cx, cy, r) {
    const reach = 1.65 * r, inv = 1 / (reach * reach);
    const right = Math.min(size, Math.ceil(cx + reach));
    const bottom = Math.min(size, Math.ceil(cy + reach));
    const left = Math.max(0, Math.floor(cx - reach));
    for (let j = Math.max(0, Math.floor(cy - reach)); j < bottom; j++) {
      const h = (j-cy) ** 2;
      for (let i = left; i < right; i++) {
        const d = 1 - ((i-cx) ** 2 + h) * inv;
        if (d > 0) field[j*size+i] += d*d*d;
      }
    }
  }

  function surface(t, dt) {
    field.fill(0);
    const unit = mid / half;
    const r = radius * unit * (.42 + .58 * alpha);
    drop(mid,mid,r*.88);
    for (let i=0; i<3; i++) {
      const a = t*.65 + i*2.094;
      const distance = r*(.63 + .19*Math.sin(t*1.8+i*4));
      drop(mid + distance*Math.cos(a), mid + distance*Math.sin(a), r*(.43+.07*i));
    }
    // Two orbiting beads alternately join the main body and drift clear.
    for (let i=0; i<2; i++) {
      const a = i*3.5 - t*.48;
      const distance = r*(1.28+.32*Math.sin(t*1.65+i*3));
      drop(mid + Math.cos(a)*distance,mid + Math.sin(a)*distance,r*(.14+i*.055));
    }
    let px=x, py=y;
    for (const [i, bead] of wake.entries()) {
      const ease = 1-Math.exp(-dt/(35+3*i));
      bead.x += (px-bead.x)*ease;
      bead.y += (py-bead.y)*ease;
      px=bead.x;
      py=bead.y;
      const u=(px-x)*unit, v=(py-y)*unit;
      const distance=Math.hypot(u,v);
      const fade=Math.min(1, distance/r, (mid-distance)/(r*.95));
      if (fade>.045) drop(mid+u,mid+v,r*(.8-i*.09)*fade);
    }
    const data=pixels.data;
    for (let k=0; k<field.length; k++) {
      const d=field[k];
      data[k*4+3]=(d-.212)*3400;
    }
    ink.putImageData(pixels,0,0);
    ctx.globalCompositeOperation="destination-in";
    ctx.drawImage(mask,-half,-half,2*half,2*half);
    ctx.globalCompositeOperation="source-over";
    // Directional specular light follows the changing normal of each edge.
    for (let k=0; k<field.length; k++) {
      const d=field[k], j=k*4;
      if (d<.19 || d>.61) { data[j+3]=0; continue; }
      const nx=field[k+1]-field[k-1], ny=field[k+size]-field[k-size];
      const light=(nx+.7*ny)/Math.sqrt(.0001+nx*nx+ny*ny);
      const shine=Math.min(1,Math.abs(light)*.82);
      const line=Math.max(0,1-Math.abs(d-.254)*14);
      const glow=(.61-d)*2;
      data[j]=65+175*shine;
      data[j+1]=160+94*shine;
      data[j+2]=178+77*shine;
      data[j+3]=(line*175+glow*75)*(.18+shine*shine);
    }
    ink.putImageData(pixels,0,0);
    ctx.drawImage(mask,-half,-half,2*half,2*half);
  }

  function resize() {
    radius = Math.min(136, Math.max(76, innerWidth * .084), innerHeight * .2);
    half = Math.ceil(radius * 2.55);
    const density = Math.min(1.4, devicePixelRatio);
    lens.width = lens.height = Math.ceil(half * 2 * density);
    lens.style.width = lens.style.height = 2 * half + "px";
    ctx.setTransform(density, 0, 0, density, half * density, half * density);
  }
  function reset() {
    cancelAnimationFrame(tick);
    tick = last = alpha = 0;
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
      for (const bead of wake) { bead.x=x; bead.y=y; }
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
    const follow = 1 - Math.exp(-dt / 46);
    x += dx * follow;
    y += dy * follow;
    alpha += ((active ? 1 : 0) - alpha) * (1 - Math.exp(-dt / 108));
    if (!active && alpha < .012) return reset();
    const box = layer.getBoundingClientRect();
    ctx.clearRect(-half, -half, half*2, half*2);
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
      const zoom = 1 + .16 * alpha;
      ctx.drawImage(photo, left * zoom, top * zoom, w * zoom, h * zoom);
    }
    ctx.globalAlpha = 1;
    surface(now*.001, dt);
    lens.style.transform = "translate3d(" + (x-box.left-half) + "px," + (y-box.top-half) + "px,0)";
    lens.style.opacity = alpha * .92;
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
