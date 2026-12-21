// Lazy-loaded Three.js orbital Earth hero (independent presentation module).
// Skips Three.js download on mobile (<768px), reduced-motion, or non-WebGL browsers.

const THREE_URL = "https://cdn.jsdelivr.net/npm/three@0.174.0/build/three.module.min.js";
const TEX_BASE = "https://raw.githubusercontent.com/mrdoob/three.js/r174/examples/textures/planets/";

function isWebGLAvailable() {
  try {
    const c = document.createElement("canvas");
    return Boolean(window.WebGLRenderingContext && (c.getContext("webgl2") || c.getContext("webgl")));
  } catch {
    return false;
  }
}

function setHeroState(patch) {
  window.__dsEarthHero = {
    ...(window.__dsEarthHero || {}),
    ...patch,
  };
}

async function initEarthHero() {
  const heroSection = document.getElementById("hero");
  const stage = heroSection ? heroSection.querySelector(".hero-earth-stage") : null;
  const container = document.getElementById("hero-earth-canvas");
  if (!heroSection || !stage || !container) return;

  const reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isNarrow = window.innerWidth < 768;

  if (reducedMotion || isNarrow || !isWebGLAvailable()) {
    setHeroState({
      active: false,
      paused: true,
      reason: reducedMotion ? "reduced-motion" : isNarrow ? "mobile-viewport" : "no-webgl",
      dispose: () => {},
    });
    return;
  }

  let THREE;
  try {
    THREE = await import(THREE_URL);
  } catch {
    setHeroState({ active: false, paused: true, reason: "import-failed", dispose: () => {} });
    return;
  }

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
  } catch {
    setHeroState({ active: false, paused: true, reason: "renderer-init-failed", dispose: () => {} });
    return;
  }

  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(
    38,
    (container.clientWidth || window.innerWidth) / Math.max(container.clientHeight || window.innerHeight, 1),
    0.1,
    100
  );
  camera.position.set(0, 0.12, 4.15);

  const earthGroup = new THREE.Group();
  const placeEarth = () => {
    const aspect = (container.clientWidth || window.innerWidth) / Math.max(container.clientHeight || window.innerHeight, 1);
    earthGroup.position.set(aspect >= 1.25 ? 1.18 : 0.72, -0.02, 0);
    const scale = aspect >= 1.25 ? 1.14 : 0.92;
    earthGroup.scale.setScalar(scale);
  };
  placeEarth();
  earthGroup.rotation.z = THREE.MathUtils.degToRad(23.4);
  scene.add(earthGroup);

  const loader = new THREE.TextureLoader();
  loader.crossOrigin = "anonymous";

  const textures = [];
  const loadTex = (file, isColor = false) => {
    const tex = loader.load(TEX_BASE + file, () => {
      stage.classList.add("webgl-active");
    });
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
    textures.push(tex);
    return tex;
  };

  const dayMap = loadTex("earth_atmos_2048.jpg", true);
  const normalMap = loadTex("earth_normal_2048.jpg", false);
  const specMap = loadTex("earth_specular_2048.jpg", false);
  const lightsMap = loadTex("earth_lights_2048.png", true);
  const cloudsMap = loadTex("earth_clouds_1024.png", true);

  const sunDir = new THREE.Vector3(-1.8, 0.55, 1.35).normalize();
  scene.add(new THREE.AmbientLight(0x1f2d36, 0.42));
  const sunLight = new THREE.DirectionalLight(0xf6f8fa, 2.35);
  sunLight.position.copy(sunDir).multiplyScalar(8);
  scene.add(sunLight);
  const rimLight = new THREE.DirectionalLight(0x2d7b6b, 0.55);
  rimLight.position.set(5, 1, -4);
  scene.add(rimLight);

  // Earth body
  const earthGeo = new THREE.SphereGeometry(1, 64, 64);
  const earthMat = new THREE.MeshPhongMaterial({
    map: dayMap,
    normalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    specularMap: specMap,
    specular: new THREE.Color(0x284354),
    shininess: 14,
  });
  const earthMesh = new THREE.Mesh(earthGeo, earthMat);
  earthMesh.rotation.y = -2.25;
  earthGroup.add(earthMesh);

  // Night lights blended cleanly onto the dark hemisphere only
  const lightsGeo = new THREE.SphereGeometry(1.002, 64, 64);
  const lightsMat = new THREE.ShaderMaterial({
    uniforms: {
      uLightsMap: { value: lightsMap },
      uSunDir: { value: sunDir.clone() },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormalWorld;
      void main() {
        vUv = uv;
        vNormalWorld = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uLightsMap;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec3 vNormalWorld;
      void main() {
        float ndl = dot(normalize(vNormalWorld), normalize(uSunDir));
        float nightMask = smoothstep(0.12, -0.25, ndl);
        vec3 col = texture2D(uLightsMap, vUv).rgb * vec3(1.0, 0.86, 0.62) * nightMask * 0.85;
        gl_FragColor = vec4(col, nightMask * 0.9);
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const lightsMesh = new THREE.Mesh(lightsGeo, lightsMat);
  lightsMesh.rotation.y = earthMesh.rotation.y;
  earthGroup.add(lightsMesh);

  // Subtle animated cloud layer (1.008 radius)
  const cloudGeo = new THREE.SphereGeometry(1.008, 48, 48);
  const cloudMat = new THREE.MeshLambertMaterial({
    map: cloudsMap,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
  });
  const cloudMesh = new THREE.Mesh(cloudGeo, cloudMat);
  cloudMesh.rotation.y = earthMesh.rotation.y;
  earthGroup.add(cloudMesh);

  // Fresnel atmospheric scattering shell (BackSide additive at 1.06 radius)
  const atmoGeo = new THREE.SphereGeometry(1.06, 64, 64);
  const atmoMat = new THREE.ShaderMaterial({
    uniforms: {
      uScanAngle: { value: 0.0 },
    },
    vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vNormal = normalize(normalMatrix * normal);
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uScanAngle;
      varying vec3 vNormal;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;
      void main() {
        float fresnel = pow(0.66 - dot(normalize(vNormal), normalize(vViewPos)), 3.2);
        fresnel = clamp(fresnel, 0.0, 1.0);
        float angle = atan(vLocalPos.z, vLocalPos.x);
        float delta = cos(angle - uScanAngle);
        float emeraldMix = smoothstep(0.55, 0.98, delta) * 0.42;
        vec3 baseBlue = vec3(0.18, 0.48, 0.78);
        vec3 scanEmerald = vec3(0.14, 0.62, 0.40);
        vec3 col = mix(baseBlue, scanEmerald, emeraldMix);
        gl_FragColor = vec4(col, fresnel * 0.72);
      }
    `,
    side: THREE.BackSide,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const atmoMesh = new THREE.Mesh(atmoGeo, atmoMat);
  earthGroup.add(atmoMesh);

  // Inclined elliptical orbital ring + geometric satellite + emerald scanning cone
  const orbitGroup = new THREE.Group();
  orbitGroup.rotation.set(THREE.MathUtils.degToRad(34), THREE.MathUtils.degToRad(-24), THREE.MathUtils.degToRad(14));
  earthGroup.add(orbitGroup);

  const rx = 1.32;
  const rz = 1.2;
  const orbitPts = [];
  for (let i = 0; i <= 128; i++) {
    const a = (i / 128) * Math.PI * 2;
    orbitPts.push(new THREE.Vector3(Math.cos(a) * rx, 0, Math.sin(a) * rz));
  }
  const orbitGeo = new THREE.BufferGeometry().setFromPoints(orbitPts);
  const orbitMat = new THREE.LineBasicMaterial({
    color: 0x9fe6b8,
    transparent: true,
    opacity: 0.24,
  });
  orbitGroup.add(new THREE.LineLoop(orbitGeo, orbitMat));

  // Minimal geometric satellite
  const satGroup = new THREE.Group();
  const busGeo = new THREE.BoxGeometry(0.032, 0.022, 0.022);
  const busMat = new THREE.MeshStandardMaterial({ color: 0xe6ece8, metalness: 0.65, roughness: 0.35 });
  const wingGeo = new THREE.BoxGeometry(0.028, 0.004, 0.095);
  const wingMat = new THREE.MeshStandardMaterial({ color: 0x249e66, metalness: 0.4, roughness: 0.4 });
  const bus = new THREE.Mesh(busGeo, busMat);
  const wings = new THREE.Mesh(wingGeo, wingMat);
  satGroup.add(bus);
  satGroup.add(wings);

  // Subtle scanning cone pointing from satellite toward Earth
  const coneGeo = new THREE.ConeGeometry(0.11, 0.30, 24, 1, true);
  const coneMat = new THREE.MeshBasicMaterial({
    color: 0x249e66,
    transparent: true,
    opacity: 0.20,
    side: THREE.DoubleSide,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const coneMesh = new THREE.Mesh(coneGeo, coneMat);
  coneMesh.rotation.x = Math.PI / 2;
  coneMesh.position.z = 0.15;
  satGroup.add(coneMesh);
  orbitGroup.add(satGroup);

  // Subtle starfield
  const starCount = 520;
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const r = 16 + Math.random() * 20;
    const theta = Math.random() * Math.PI * 2;
    const phi = Math.acos(2 * Math.random() - 1);
    starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta);
    starPos[i * 3 + 1] = r * Math.sin(phi) * Math.sin(theta);
    starPos[i * 3 + 2] = r * Math.cos(phi);
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute("position", new THREE.BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({ color: 0xc8d4cf, size: 0.045, transparent: true, opacity: 0.45 });
  scene.add(new THREE.Points(starGeo, starMat));

  // Lifecycle state + pausing
  let disposed = false;
  let rafId = null;
  let heroVisible = true;
  let tabHidden = document.hidden;
  const cancelBtn = document.getElementById("cancel-btn");
  let scanRunning = Boolean(cancelBtn && !cancelBtn.classList.contains("hidden"));

  let targetRotX = 0;
  let targetRotY = 0;
  let curRotX = 0;
  let curRotY = 0;
  let orbitAngle = 0.9;
  let lastTs = performance.now();

  const shouldPause = () => disposed || !heroVisible || tabHidden || scanRunning;
  const pauseReason = () => {
    if (disposed) return "disposed";
    if (scanRunning) return "scan-running";
    if (tabHidden) return "tab-hidden";
    if (!heroVisible) return "hero-offscreen";
    return null;
  };

  const renderFrame = (ts) => {
    if (shouldPause()) {
      rafId = null;
      setHeroState({ active: true, paused: true, reason: pauseReason() });
      return;
    }
    const dt = Math.min(0.05, (ts - lastTs) / 1000);
    lastTs = ts;

    earthMesh.rotation.y += dt * 0.045;
    lightsMesh.rotation.y = earthMesh.rotation.y;
    cloudMesh.rotation.y += dt * 0.062;

    orbitAngle += dt * 0.24;
    const sx = Math.cos(orbitAngle) * rx;
    const sz = Math.sin(orbitAngle) * rz;
    satGroup.position.set(sx, 0, sz);
    satGroup.lookAt(earthGroup.position);
    atmoMat.uniforms.uScanAngle.value = orbitAngle;

    curRotX += (targetRotX - curRotX) * 0.06;
    curRotY += (targetRotY - curRotY) * 0.06;
    earthGroup.rotation.x = curRotX;
    earthGroup.rotation.y = curRotY;

    renderer.render(scene, camera);
    rafId = requestAnimationFrame(renderFrame);
  };

  const syncLoop = () => {
    if (shouldPause()) {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      setHeroState({ active: true, paused: true, reason: pauseReason() });
    } else if (rafId === null) {
      lastTs = performance.now();
      setHeroState({ active: true, paused: false, reason: null });
      rafId = requestAnimationFrame(renderFrame);
    }
  };

  const onMouseMove = (ev) => {
    const nx = (ev.clientX / Math.max(window.innerWidth, 1)) * 2 - 1;
    const ny = (ev.clientY / Math.max(window.innerHeight, 1)) * 2 - 1;
    targetRotY = nx * THREE.MathUtils.degToRad(6);
    targetRotX = ny * THREE.MathUtils.degToRad(4);
  };

  const onResize = () => {
    const w = container.clientWidth || window.innerWidth;
    const h = container.clientHeight || window.innerHeight;
    camera.aspect = w / Math.max(h, 1);
    camera.updateProjectionMatrix();
    renderer.setSize(w, h);
    placeEarth();
  };

  const onVisibility = () => {
    tabHidden = document.hidden;
    syncLoop();
  };

  const onScanState = (ev) => {
    scanRunning = Boolean(ev.detail && ev.detail.running);
    syncLoop();
  };

  const observer = new IntersectionObserver(
    (entries) => {
      heroVisible = entries.some((e) => e.isIntersecting);
      syncLoop();
    },
    { threshold: 0.04 }
  );
  observer.observe(heroSection);

  window.addEventListener("mousemove", onMouseMove, { passive: true });
  window.addEventListener("resize", onResize, { passive: true });
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("ds:scan-state", onScanState);

  const dispose = () => {
    disposed = true;
    if (rafId !== null) cancelAnimationFrame(rafId);
    observer.disconnect();
    window.removeEventListener("mousemove", onMouseMove);
    window.removeEventListener("resize", onResize);
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("ds:scan-state", onScanState);
    [earthGeo, lightsGeo, cloudGeo, atmoGeo, orbitGeo, busGeo, wingGeo, coneGeo, starGeo].forEach((g) => g.dispose());
    [earthMat, lightsMat, cloudMat, atmoMat, orbitMat, busMat, wingMat, coneMat, starMat].forEach((m) => m.dispose());
    textures.forEach((t) => t.dispose());
    renderer.dispose();
    if (renderer.domElement.parentNode === container) {
      container.removeChild(renderer.domElement);
    }
    setHeroState({ active: false, paused: true, reason: "disposed" });
  };

  setHeroState({ active: true, paused: false, reason: null, dispose });
  // Render one crisp initial frame immediately before starting loop
  satGroup.position.set(Math.cos(orbitAngle) * rx, 0, Math.sin(orbitAngle) * rz);
  satGroup.lookAt(earthGroup.position);
  renderer.render(scene, camera);
  syncLoop();
}

initEarthHero();
