// Orthographic globe. Only draw on resize or while flying to a region.
// Presets come from the scanner so the map and the locator use the same bounds.
const planet = document.getElementById("planet");
const canvas = document.getElementById("earth");
const beacon = document.getElementById("beacon");
const preset = document.getElementById("region-preset");
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)");
const regions = Object.entries(APP_CONFIG.regions)
  .filter(([, bounds]) => bounds)
  .map(([name, [west, south, east, north]]) => ({
    name,
    label: name.replace(/ PEKB Mine|: [^,]+/g, ""),
    lat: (south + north) / 2,
    lon: (west + east) / 2,
  }));

let selected = 0;
let picked = false;
let longitude = regions[0].lon + 12;
let latitude = regions[0].lat - 12;
let frame;
let render;
const rad = Math.PI / 180;
const coordinate = (n, directions) => Math.abs(n).toFixed(2) + "° " + directions[n < 0 ? 1 : 0];
const pad = n => String(n).padStart(2, "0");

const list = document.getElementById("region-list");
const choices = regions.map(({ label }, index) => {
  const button = document.createElement("button");
  const number = document.createElement("small");
  number.setAttribute("aria-hidden", "true");
  number.textContent = pad(index + 1);
  button.type = "button";
  button.append(number, label);
  button.addEventListener("click", () => selectRegion(index));
  list.append(button);
  return button;
});
document.getElementById("open-region").addEventListener("click", () => openRegion(regions[selected]));

function openRegion(region) {
  picked = false;
  preset.value = region.name;
  preset.dispatchEvent(new Event("change"));
}

function draw() {
  const { lat, lon } = regions[selected];
  // Project the pin into the same coordinate system as the shader.
  const x = Math.cos(lat * rad) * Math.sin((lon - longitude) * rad);
  const y = Math.sin(lat * rad) * Math.cos(latitude * rad)
    - Math.cos(lat * rad) * Math.cos((lon - longitude) * rad) * Math.sin(latitude * rad);
  if (render) {
    render(longitude * rad, latitude * rad);
    beacon.style.left = (1 + x) * 50 + "%";
    beacon.style.top = (1 - y) * 50 + "%";
  } else {
    // The flat fallback texture is 240% wide. Keep the selected point under the pin.
    planet.style.setProperty("--map-x", ((80 + lon / 1.5) / 1.4) + "%");
    planet.style.setProperty("--map-y", (100 - lat / .3) + "%");
    beacon.style.left = beacon.style.top = "40%";
  }
}

function selectRegion(index, userPicked = true) {
  picked = userPicked;
  selected = (index + regions.length) % regions.length;
  choices.forEach((button, i) => button.setAttribute("aria-pressed", String(i === selected)));
  const { label, lat, lon } = regions[selected];
  const coords = coordinate(lat, "NS") + "  " + coordinate(lon, "EW");
  document.getElementById("place").textContent = label;
  document.getElementById("coordinates").textContent = coords;
  document.getElementById("region-number").textContent = pad(selected + 1);
  document.getElementById("region-announcement").textContent = label + ", " + coords;
  beacon.setAttribute("aria-label", "Open " + label + " in scanner");

  cancelAnimationFrame(frame);
  const startLon = longitude;
  const startLat = latitude;
  const delta = ((lon + 12 - startLon) % 360 + 540) % 360 - 180;
  const start = performance.now();
  const duration = 480 + Math.abs(delta) * 4;
  function fly(now) {
    const t = reduceMotion.matches || !render ? 1 : Math.min(1, Math.max(0, (now - start) / duration));
    const ease = t * t * (3 - 2 * t);
    longitude = startLon + delta * ease;
    latitude = startLat + (lat - 12 - startLat) * ease;
    planet.classList.toggle("flying", t < 0.91);
    draw();
    if (t < 1) frame = requestAnimationFrame(fly);
  }
  fly(start);
}

document.getElementById("region-total").textContent = pad(regions.length);
document.getElementById("prev-region").addEventListener("click", () => selectRegion(selected - 1));
document.getElementById("next-region").addEventListener("click", () => selectRegion(selected + 1));
beacon.addEventListener("click", () => openRegion(regions[selected]));
document.getElementById("case-scan").addEventListener("click", () => openRegion(regions[0]));

let dragStart;
canvas.addEventListener("pointerdown", ev => {
  if (!ev.isPrimary || ev.button !== 0) return;
  canvas.setPointerCapture(ev.pointerId);
  dragStart = ev.clientX;
});
canvas.addEventListener("pointerup", ev => {
  if (!ev.isPrimary || dragStart == null) return;
  const dx = ev.clientX - dragStart;
  dragStart = null;
  if (Math.abs(dx) > 36) selectRegion(selected + Math.sign(-dx));
});
canvas.addEventListener("pointercancel", () => { dragStart = null; });
selectRegion(0, false);
preset.addEventListener("change", () => { picked = false; });
document.getElementById("start-scan").addEventListener("click", () => {
  if (picked && !document.getElementById("run-btn").disabled) openRegion(regions[selected]);
});

const vertex = `
  attribute vec2 position;
  varying vec2 plane;
  void main() {
    plane = position;
    gl_Position = vec4(position, 0., 1.);
  }
`;

const fragment = `
  precision highp float;
  varying vec2 plane;
  uniform sampler2D surface;
  uniform sampler2D clouds;
  uniform vec2 center;
  const float pi = 3.14159265;
  void main() {
    float rr = dot(plane, plane);
    if (rr > 1.) discard;
    vec3 n = vec3(plane, sqrt(1. - rr));
    float c = cos(center.y), s = sin(center.y);
    vec3 v = vec3(n.x, n.y * c + n.z * s, n.z * c - n.y * s);
    vec2 uv = vec2(.5 + (atan(v.x, v.z) + center.x) / (2. * pi),
                   .5 - asin(clamp(v.y, -1., 1.)) / pi);

    vec3 ground = texture2D(surface, uv).rgb;
    float water = smoothstep(.015, .14, ground.b - ground.r);
    vec3 ocean = vec3(.014, .085, .12) + ground * vec3(.25, .9, .56);
    vec3 land = ground * vec3(.84, 1.16, .88);
    vec3 color = mix(land, ocean, water);
    float vapor = texture2D(clouds, uv).a;
    float shade = texture2D(clouds, uv - vec2(.0012, .002)).a;
    color = mix(color * (1. - .42 * shade), vec3(.91, .99, 1.), .78 * vapor);
    vec3 sun = normalize(vec3(-.82, .87, .53));
    float light = dot(n, sun);
    float day = smoothstep(-.18, .86, light);
    float rim = 1. - n.z;
    color *= .035 + 1.23 * day;
    color += vec3(.05, .25, .32) * pow(rim, 1.7) * day;
    color += vec3(.50, .94, 1.) * pow(rim, 5.) * (.06 + day);
    color += vec3(.35, .60, .74) * pow(rim, 13.) * (.18 + day);
    gl_FragColor = vec4(color, 1.);
  }
`;

async function initGlobe() {
  const gl = canvas.getContext("webgl", { antialias: false, depth: false });
  if (!gl || gl.getParameter(gl.MAX_TEXTURE_SIZE) < 4096) return;
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader));
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 3,-1, -1,3]), gl.STATIC_DRAW);
  const pos = gl.getAttribLocation(program, "position");
  gl.enableVertexAttribArray(pos);
  gl.vertexAttribPointer(pos, 2, gl.FLOAT, false, 0, 0);
  const center = gl.getUniformLocation(program, "center");
  await Promise.all(["assets/earth.jpg", "assets/clouds.png"].map(async (src, i) => {
    const image = new Image();
    image.src = src;
    await image.decode();
    gl.activeTexture(gl.TEXTURE0 + i);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.uniform1i(gl.getUniformLocation(program, i ? "clouds" : "surface"), i);
  }));
  if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) return;
  render = (lon, lat) => {
    gl.uniform2f(center, lon, lat);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  planet.classList.add("ready");
  resize();
}

function resize() {
  if (!render) return;
  const side = Math.min(1536, Math.round(canvas.clientWidth * Math.min(devicePixelRatio, 2)));
  canvas.width = canvas.height = side;
  canvas.getContext("webgl").viewport(0, 0, side, side);
  draw();
}

canvas.addEventListener("webglcontextlost", ev => {
  ev.preventDefault();
  render = null;
  planet.classList.remove("ready");
  draw();
});
canvas.addEventListener("webglcontextrestored", () => initGlobe().catch(console.warn));
new ResizeObserver(resize).observe(canvas);
// Let the opening photo finish before loading the map textures.
const nearby = new IntersectionObserver(entries => {
  if (!entries[0].isIntersecting) return;
  nearby.disconnect();
  initGlobe().catch(console.warn);
}, { rootMargin: "720px 0px" });
nearby.observe(planet);
