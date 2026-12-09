/*
 * Lumen — a portrait in particles.
 *
 * Every particle is a small textured tile of the original photo. At rest the
 * tiles sit edge to edge and sample the texture at exactly the image's own
 * scale, so the portrait is shown at full quality. When something disturbs a
 * particle (pointer, ripple, dissolve, intro) it rounds off into a glowing dot
 * that still carries its own piece of the picture.
 *
 * All motion is computed on the GPU from a handful of uniforms, so it scales to
 * hundreds of thousands of particles on desktop and stays smooth on phones.
 */
(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const root = document.documentElement;
  const canvas = $('#gl');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const coarse = matchMedia('(pointer: coarse)').matches;
  if (coarse) document.body.classList.add('touch');

  const img = new Image();
  img.src = window.PORTRAIT_SRC || 'portrait.jpg';

  let gl = null;
  try {
    gl = canvas.getContext('webgl', {
      antialias: false,
      alpha: true,
      premultipliedAlpha: true,
      powerPreference: 'high-performance',
    }) || canvas.getContext('experimental-webgl');
  } catch (e) { gl = null; }

  function fallback() {
    canvas.remove();
    img.className = 'fallback';
    img.alt = 'Portrait';
    document.body.appendChild(img);
    document.body.classList.add('ready');
  }
  if (!gl) { img.complete ? fallback() : img.addEventListener('load', fallback); return; }

  /* ------------------------------------------------------------------ */
  /* Shaders                                                              */
  /* ------------------------------------------------------------------ */
  const TRAIL = 12;
  const WAVES = 5;

  const PORTRAIT_VS = `
  precision highp float;
  #define TRAIL ${TRAIL}
  #define WAVES ${WAVES}
  attribute vec2 aUv;
  attribute vec4 aRand;
  attribute float aGlyph;
  uniform vec2 uRes;
  uniform vec4 uRect;
  uniform float uDpr;
  uniform float uCell;
  uniform float uTime;
  uniform float uIntro;
  uniform float uScatter;
  uniform float uRadius;
  uniform float uEdge;
  uniform float uSweep;
  uniform vec3 uTrail[TRAIL];
  uniform vec4 uWaves[WAVES];
  uniform vec2 uTilt;
  uniform sampler2D uTex;
  varying vec2 vUv;
  varying float vActive;
  varying float vAlpha;
  varying float vSize;
  varying float vSheen;
  varying float vTw;
  varying float vGlyph;

  vec2 flow(vec2 p, float t) {
    return vec2(sin(p.y * 0.012 + t * 0.70) + sin(p.x * 0.019 - t * 0.43),
                cos(p.x * 0.011 - t * 0.61) + cos(p.y * 0.016 + t * 0.52));
  }

  void main() {
    vec2 home = uRect.xy + aUv * uRect.zw;
    vec2 center = uRect.xy + uRect.zw * 0.5;
    vec2 rel = home - center;
    float hr = length(rel);
    float maxR = length(uRect.zw) * 0.5;
    float far = max(uRes.x, uRes.y);

    // --- intro: particles spiral in from a wide galaxy, face first
    float delay = (hr / maxR) * 1.25 + aRand.x * 0.55;
    float p = clamp((uIntro - delay) / 1.7, 0.0, 1.0);
    float e = 1.0 - pow(1.0 - p, 3.0);
    vec2 base = home;
    if (p < 1.0) {
      float ha = atan(rel.y + 1e-4, rel.x + 1e-4);
      float sr = hr * 0.3 + far * (0.32 + aRand.w * 0.55);
      float sa = ha + 2.4 + aRand.z * 1.6;
      float r = mix(sr, hr, e);
      float a = mix(sa, ha, e);
      base = center + vec2(cos(a), sin(a)) * r;
    }

    // --- pointer + its fading wake
    vec2 acc = vec2(0.0);
    float wsum = 0.0;
    for (int i = 0; i < TRAIL; i++) {
      vec3 tr = uTrail[i];
      if (tr.z < 0.002) continue;
      vec2 d = home - tr.xy;
      float dist = length(d) + 1e-4;
      float rad = uRadius * (i == 0 ? 1.0 : 0.75);
      float f = 1.0 - smoothstep(0.0, rad, dist);
      f = f * f * tr.z;
      vec2 dir = d / dist;
      vec2 tang = vec2(-dir.y, dir.x);
      acc += (dir * (0.75 + aRand.x * 0.5) + tang * (aRand.y - 0.5) * 0.9) * f;
      wsum += f;
    }
    vec2 disp = acc / max(wsum, 1.0) * uRadius * 0.5;

    // --- ripples from taps / clicks
    for (int i = 0; i < WAVES; i++) {
      vec4 w = uWaves[i];
      float age = uTime - w.z;
      if (w.w <= 0.0 || age < 0.0 || age > 2.2) continue;
      vec2 d = home - w.xy;
      float dist = length(d) + 1e-4;
      float front = age * uRect.z * 0.8;
      float x = (dist - front) / (uRect.z * 0.06);
      float ring = exp(-x * x) * pow(1.0 - age / 2.2, 2.0);
      disp += (d / dist + vec2(aRand.y - 0.5, aRand.z - 0.5) * 0.6) * ring * w.w * uRect.z * 0.05;
    }

    // --- dissolve: drift away like dust caught in the wind
    float s = smoothstep(aRand.y * 0.55, aRand.y * 0.55 + 0.45, uScatter);
    if (s > 0.0) {
      vec2 wind = normalize(rel + vec2(1e-3)) * (0.2 + aRand.w) * far * 0.42;
      wind += flow(home * 0.8 + aRand.zw * 300.0, uTime * 0.45) * far * 0.07;
      wind += vec2(0.65, -0.4) * far * 0.3 * aRand.x;
      disp += wind * s;
    }

    // --- soft dissolving border
    float edge = min(min(aUv.x, 1.0 - aUv.x), min(aUv.y, 1.0 - aUv.y));
    float ed = 1.0 - smoothstep(0.0, uEdge, edge);
    ed *= ed;
    disp += (flow(home * 1.3, uTime * 0.8 + aRand.z * 6.2831) * 6.0
            + (aRand.zw - 0.5) * 36.0
            + normalize(rel + vec2(1e-3)) * 14.0) * ed;

    vec2 pos = base + disp * (0.35 + 0.65 * e);
    float moved = length(pos - home);
    vActive = smoothstep(0.8, 7.0, moved);

    // luminance of this particle drives a gentle 3D relief + bead size
    #ifdef VTF
    float lum = dot(texture2D(uTex, aUv).rgb, vec3(0.299, 0.587, 0.114));
    #else
    float lum = 0.5;
    #endif
    pos += uTilt * (lum - 0.45) * 2.0 * e;
    // living shimmer: every particle breathes on its own
    float ph = aRand.z * 6.2831;
    pos += vec2(sin(uTime * 1.3 + ph), cos(uTime * 1.1 + aRand.y * 6.2831)) * 0.18 * e;
    vTw = 0.96 + 0.04 * sin(uTime * (1.4 + aRand.w * 1.8) + ph);

    float alpha = 1.0 - ed * 0.85;
    if (aRand.x < ed * 0.6) alpha = 0.0;
    alpha *= 1.0 - s * 0.35 * aRand.w;
    alpha *= 0.15 + 0.85 * smoothstep(0.0, 0.5, p);
    vAlpha = alpha;

    // brighter areas get slightly bigger letters, like a typographic halftone
    float size = uCell * uDpr * (0.86 + 0.2 * lum);
    size *= mix(1.0, 0.8 + aRand.w * 0.6, vActive);
    vGlyph = aGlyph;
    gl_PointSize = size;
    vSize = size;
    vUv = aUv;

    float diag = aUv.x * 0.6 + aUv.y * 0.4;
    float band = fract(uTime / 9.0) * 2.4 - 0.7;
    float sx = (diag - band) / 0.07;
    vSheen = exp(-sx * sx) * uSweep;

    gl_Position = vec4(pos.x / uRes.x * 2.0 - 1.0, 1.0 - pos.y / uRes.y * 2.0, 0.0, 1.0);
  }`;

  const PORTRAIT_FS = `
  #ifdef GL_FRAGMENT_PRECISION_HIGH
  precision highp float;
  #else
  precision mediump float;
  #endif
  uniform sampler2D uTex;
  uniform sampler2D uGlyph;
  uniform vec4 uRect;
  uniform float uDpr;
  varying vec2 vUv;
  varying float vActive;
  varying float vAlpha;
  varying float vSize;
  varying float vSheen;
  varying float vTw;
  varying float vGlyph;

  void main() {
    // the particle's shape is its letter: R (glyph 0) or S (glyph 1)
    vec2 gc = vec2((gl_PointCoord.x + vGlyph) * 0.5, gl_PointCoord.y);
    float g = texture2D(uGlyph, gc).a;
    float alpha = g * vAlpha;
    if (alpha < 0.01) discard;

    // each letter is painted with its own piece of the photo at native scale
    vec2 pc = gl_PointCoord - 0.5;
    vec2 uv = clamp(vUv + pc * vSize / (uRect.zw * uDpr), 0.0, 1.0);
    vec3 c = texture2D(uTex, uv).rgb;

    c = c * 1.14 * vTw + 0.02;                      // letters cover less area: lift exposure
    c += vec3(1.0, 0.78, 0.55) * vActive * 0.22;    // moving letters glow warm
    c += c * vSheen;
    gl_FragColor = vec4(c * alpha, alpha);
  }`;

  // a faint copy of the photo behind the letters so the picture reads clearly
  const UNDER_VS = `
  precision highp float;
  attribute vec2 aPos;
  uniform vec2 uRes;
  uniform vec4 uRect;
  varying vec2 vUv;
  void main() {
    vUv = aPos;
    vec2 p = uRect.xy + aPos * uRect.zw;
    gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
  }`;
  const UNDER_FS = `
  precision mediump float;
  uniform sampler2D uTex;
  uniform float uA;
  varying vec2 vUv;
  void main() {
    float edge = min(min(vUv.x, 1.0 - vUv.x), min(vUv.y, 1.0 - vUv.y));
    float a = uA * smoothstep(0.0, 0.07, edge);
    gl_FragColor = vec4(texture2D(uTex, vUv).rgb * a, a);
  }`;

  const DUST_VS = `
  precision highp float;
  attribute vec4 aSeed;
  uniform vec2 uRes;
  uniform float uTime;
  uniform float uDpr;
  uniform float uFade;
  uniform vec3 uMouse;
  varying float vA;
  void main() {
    float speed = 0.008 + aSeed.z * 0.018;
    float y = fract(aSeed.y - uTime * speed);
    float x = fract(aSeed.x + sin(uTime * 0.25 + aSeed.w * 6.2831) * 0.03);
    vec2 p = vec2(x, y) * uRes;
    vec2 d = p - uMouse.xy;
    float dist = length(d) + 1e-3;
    p += d / dist * (1.0 - smoothstep(0.0, 170.0, dist)) * 46.0 * uMouse.z;
    float tw = 0.55 + 0.45 * sin(uTime * (0.8 + aSeed.w * 2.2) + aSeed.x * 40.0);
    vA = (0.12 + 0.55 * aSeed.w) * tw * smoothstep(0.0, 0.12, y) * smoothstep(1.0, 0.85, y) * uFade;
    gl_PointSize = (2.0 + aSeed.w * aSeed.w * 7.0) * uDpr;
    gl_Position = vec4(p.x / uRes.x * 2.0 - 1.0, 1.0 - p.y / uRes.y * 2.0, 0.0, 1.0);
  }`;

  const DUST_FS = `
  precision mediump float;
  varying float vA;
  void main() {
    vec2 pc = gl_PointCoord - 0.5;
    float g = exp(-dot(pc, pc) * 22.0);
    float a = g * vA;
    gl_FragColor = vec4(vec3(1.0, 0.8, 0.55) * a, a);
  }`;

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  function makeProgram(vs, fs, attribs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    attribs.forEach((name, i) => gl.bindAttribLocation(p, i, name));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    return p;
  }
  function locate(p, names) {
    const u = {};
    for (const n of names) u[n] = gl.getUniformLocation(p, n === 'uTrail' || n === 'uWaves' ? n + '[0]' : n);
    return u;
  }

  let portraitProg, dustProg, underProg, U, DU, UU;
  try {
    // vertex texture fetch lets each particle read its own brightness
    const vtf = gl.getParameter(gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS) > 0;
    const vs = vtf ? PORTRAIT_VS.replace('precision highp float;', 'precision highp float;\n  #define VTF 1') : PORTRAIT_VS;
    portraitProg = makeProgram(vs, PORTRAIT_FS, ['aUv', 'aRand', 'aGlyph']);
    underProg = makeProgram(UNDER_VS, UNDER_FS, ['aPos']);
    dustProg = makeProgram(DUST_VS, DUST_FS, ['aSeed']);
  } catch (err) {
    console.error(err);
    img.complete ? fallback() : img.addEventListener('load', fallback);
    return;
  }
  U = locate(portraitProg, ['uRes', 'uRect', 'uDpr', 'uCell', 'uTime', 'uIntro', 'uScatter',
    'uRadius', 'uEdge', 'uSweep', 'uTrail', 'uWaves', 'uTex', 'uGlyph', 'uTilt']);
  UU = locate(underProg, ['uRes', 'uRect', 'uTex', 'uA']);
  DU = locate(dustProg, ['uRes', 'uTime', 'uDpr', 'uFade', 'uMouse']);

  /* ------------------------------------------------------------------ */
  /* Geometry                                                             */
  /* ------------------------------------------------------------------ */
  const gridBuf = gl.createBuffer();
  const dustBuf = gl.createBuffer();
  let gridCount = 0;
  let gridKey = '';
  let dustCount = 0;

  // Letters sit in straight typographic rows; R and S alternate like a
  // checkerboard so the texture reads "RSRS" in every direction.
  function buildGrid(nx, ny) {
    const key = nx + 'x' + ny;
    if (key === gridKey) return;
    gridKey = key;
    const data = new Float32Array(nx * ny * 7);
    let k = 0;
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        data[k++] = (i + 0.5) / nx;
        data[k++] = (j + 0.5) / ny;
        data[k++] = Math.random();
        data[k++] = Math.random();
        data[k++] = Math.random();
        data[k++] = Math.random();
        data[k++] = (i + j) & 1;
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gridCount = nx * ny;
  }

  const quadBuf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);

  function buildDust(n) {
    const data = new Float32Array(n * 4);
    for (let i = 0; i < data.length; i++) data[i] = Math.random();
    gl.bindBuffer(gl.ARRAY_BUFFER, dustBuf);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    dustCount = n;
  }

  /* ------------------------------------------------------------------ */
  /* Layout                                                               */
  /* ------------------------------------------------------------------ */
  let W = 0, H = 0, dpr = 1, mobile = false;
  const rect = { x: 0, y: 0, w: 1, h: 1 };
  let cell = 2;

  function layout() {
    W = window.innerWidth;
    H = window.innerHeight;
    dpr = Math.min(window.devicePixelRatio || 1, 3); // full sharpness on high-density phones
    mobile = W < 760;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);

    const aspect = img.naturalWidth / img.naturalHeight || 1;
    let w;
    let cy;
    if (mobile) {
      w = Math.min(W * 0.9, H * 0.58 * aspect);
      cy = H * 0.44;
    } else {
      w = Math.min(H * 0.66 * aspect, W * 0.5, 900);
      cy = H * 0.44;
    }
    const h = w / aspect;
    // snap to the device pixel grid for a crisp resting image
    const snap = (v) => Math.round(v * dpr) / dpr;
    rect.w = snap(w);
    rect.h = snap(h);
    rect.x = snap((W - rect.w) / 2);
    rect.y = snap(cy - rect.h / 2);

    // particle pitch: small enough to keep every detail, large enough
    // that each bead reads as its own particle
    // dense enough for a clear photo; never below ~2.4 device px per bead
    // letter height: as small as possible while R and S stay readable (~6.5 device px)
    const target = Math.max(mobile ? 2.6 : 2.8, 5.6 / dpr);
    const ny = Math.max(60, Math.min(320, Math.round(rect.h / (target * 0.92))));
    const nx = Math.max(60, Math.round(rect.w / (target * 0.66)));
    cell = target;
    buildGrid(nx, ny);
    if (!dustCount || (mobile ? dustCount !== 90 : dustCount !== 170)) buildDust(mobile ? 90 : 170);

    root.style.setProperty('--img-w', rect.w + 'px');
    root.style.setProperty('--img-cx', rect.x + rect.w / 2 + 'px');
    root.style.setProperty('--img-cy', rect.y + rect.h / 2 + 'px');
    root.style.setProperty('--img-bottom', rect.y + rect.h + 'px');
  }

  /* ------------------------------------------------------------------ */
  /* Texture                                                              */
  /* ------------------------------------------------------------------ */
  const tex = gl.createTexture();
  const glyphTex = gl.createTexture();
  function buildGlyphs() {
    const S = 64;
    const cv = document.createElement('canvas');
    cv.width = S * 2;
    cv.height = S;
    const g = cv.getContext('2d');
    g.fillStyle = '#fff';
    g.textAlign = 'center';
    g.textBaseline = 'alphabetic';
    g.font = `800 ${Math.round(S * 0.9)}px Inter, "Segoe UI", Arial, sans-serif`;
    ['R', 'S'].forEach((ch, i) => {
      const m = g.measureText(ch);
      const y = S / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
      g.fillText(ch, S * i + S / 2, y);
    });
    gl.bindTexture(gl.TEXTURE_2D, glyphTex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  function uploadTexture() {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    // resample to a power-of-two size so WebGL can build mipmaps: smoother,
    // alias-free colour when the photo is drawn smaller than its native size
    const pot = (n) => Math.pow(2, Math.ceil(Math.log2(n)));
    const cv = document.createElement('canvas');
    cv.width = Math.min(2048, pot(img.naturalWidth));
    cv.height = Math.min(2048, pot(img.naturalHeight));
    const g = cv.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, cv.width, cv.height);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, cv);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  /* ------------------------------------------------------------------ */
  /* Interaction state                                                    */
  /* ------------------------------------------------------------------ */
  const ptr = {
    x: -1e4, y: -1e4, sx: -1e4, sy: -1e4,
    inside: false, down: false, downAt: 0, downX: 0, downY: 0, moved: 0,
  };
  let strength = 0;
  let lastInteract = 0;
  const trail = [];           // wake points: {x, y, t}
  const trailData = new Float32Array(TRAIL * 3);
  const waves = new Float32Array(WAVES * 4);
  let waveIdx = 0;

  let scatter = 0;
  let holdScatter = false;
  let toggleScatter = false;


  let t0 = performance.now() / 1000;
  let t = 0;
  let last = t0;
  let introStart = 1e9;
  let started = false;

  const hintEl = $('.hint');
  const hintsUsed = new Set();
  // the hint line bows out once the visitor has found two gestures
  const markHint = (k) => {
    hintsUsed.add(k);
    if (hintsUsed.size >= 2) hintEl.classList.add('gone');
  };

  function addWave(x, y, amp) {
    const i = waveIdx * 4;
    waves[i] = x; waves[i + 1] = y; waves[i + 2] = t; waves[i + 3] = amp;
    waveIdx = (waveIdx + 1) % WAVES;
  }

  function nowT() { return performance.now() / 1000 - t0; }

  window.addEventListener('pointermove', (e) => {
    ptr.x = e.clientX;
    ptr.y = e.clientY;
    if (e.pointerType === 'mouse') ptr.inside = true;
    if (ptr.sx < -9000) { ptr.sx = ptr.x; ptr.sy = ptr.y; }
    if (ptr.down) ptr.moved = Math.max(ptr.moved, Math.hypot(ptr.x - ptr.downX, ptr.y - ptr.downY));
    if (ptr.inside || ptr.down) {
      lastInteract = nowT();
    }
  }, { passive: true });

  canvas.addEventListener('pointerdown', (e) => {
    ptr.down = true;
    ptr.inside = true;
    ptr.downAt = nowT();
    ptr.downX = ptr.x = e.clientX;
    ptr.downY = ptr.y = e.clientY;
    ptr.moved = 0;
    if (e.pointerType !== 'mouse') { ptr.sx = ptr.x; ptr.sy = ptr.y; }
    lastInteract = ptr.downAt;
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
  });

  function endPointer(e) {
    if (ptr.down && toggleScatter) {
      // dissolved: any tap (or drag) on the dust gathers the portrait
      setScatter(false);
      addWave(ptr.x, ptr.y, 0.7);
      ptr.down = false;
      holdScatter = false;
    } else if (ptr.down) {
      const held = nowT() - ptr.downAt;
      if (held < 0.3 && ptr.moved < 14) {
        addWave(ptr.x, ptr.y, 1);
        markHint('tap');
      }
      ptr.down = false;
      holdScatter = false;
    }
    if (!e || e.pointerType !== 'mouse') ptr.inside = false;
  }
  window.addEventListener('pointerup', endPointer);
  window.addEventListener('pointercancel', endPointer);
  document.documentElement.addEventListener('mouseleave', () => { ptr.inside = false; });
  window.addEventListener('blur', () => { ptr.inside = false; ptr.down = false; holdScatter = false; });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());

  function overImage(x, y) {
    return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
  }

  /* ------------------------------------------------------------------ */
  /* Controls                                                             */
  /* ------------------------------------------------------------------ */
  const scatterBtn = $('#scatterBtn');

  // toggleScatter is the "dissolved" state: the page opens in it and a tap ends it
  function setScatter(on) {
    toggleScatter = on;
    scatterBtn.setAttribute('aria-pressed', String(on));
    scatterBtn.setAttribute('aria-label', on ? 'Gather portrait' : 'Dissolve portrait');
    document.body.classList.toggle('dissolved', on);
  }
  scatterBtn.addEventListener('click', () => {
    const on = !toggleScatter;
    setScatter(on);
    if (!on) addWave(rect.x + rect.w / 2, rect.y + rect.h / 2, 0.6);
    markHint('hold');
  });
  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 's') scatterBtn.click();
    else if ((k === 'enter' || k === ' ') && toggleScatter && document.activeElement === document.body) {
      setScatter(false);
      addWave(rect.x + rect.w / 2, rect.y + rect.h / 2, 0.6);
    }
  });

  /* ------------------------------------------------------------------ */
  /* Frame                                                                */
  /* ------------------------------------------------------------------ */
  const ease = (dt, rate) => 1 - Math.exp(-dt * rate);

  function update(dt) {
    // no hover/drag push: the particles react only to taps, clicks and holds
    const tx = ptr.x, ty = ptr.y, target = 0;

    const px = ptr.sx, py = ptr.sy;
    const k = ease(dt, 16);
    ptr.sx += (tx - ptr.sx) * k;
    ptr.sy += (ty - ptr.sy) * k;
    const speed = Math.hypot(ptr.sx - px, ptr.sy - py) / Math.max(dt, 1e-3);
    strength += (target - strength) * ease(dt, target > strength ? 6 : 2.5);

    // hold to dissolve
    if (ptr.down && !toggleScatter && !holdScatter && t - ptr.downAt > 0.32 && ptr.moved < 14) {
      holdScatter = true;
      markHint('hold');
    }
    const scatterTarget = holdScatter || toggleScatter ? 1 : 0;
    scatter += (scatterTarget - scatter) * ease(dt, scatterTarget ? 1.4 : 1.8);

    // wake trail
    if (strength > 0.02) {
      const head = trail[0];
      if (!head || Math.hypot(ptr.sx - head.x, ptr.sy - head.y) > 9) {
        trail.unshift({ x: ptr.sx, y: ptr.sy, t });
      }
    }
    while (trail.length > TRAIL - 1 || (trail.length && t - trail[trail.length - 1].t > 1.1)) trail.pop();

    trailData[0] = ptr.sx;
    trailData[1] = ptr.sy;
    trailData[2] = strength;
    for (let i = 1; i < TRAIL; i++) {
      const p = trail[i - 1];
      const o = i * 3;
      if (p) {
        const age = (t - p.t) / 1.1;
        trailData[o] = p.x;
        trailData[o + 1] = p.y;
        trailData[o + 2] = Math.max(0, Math.pow(1 - age, 2) * 0.75);
      } else {
        trailData[o + 2] = 0;
      }
    }


    // interaction radius swells with pointer speed
    const baseR = rect.w * (mobile ? 0.16 : 0.13);
    radius += (baseR * (1 + Math.min(speed / 2600, 0.55)) - radius) * ease(dt, 5);

    // 3D relief: the portrait sways slowly on its own (it no longer follows the mouse)
    let tgx, tgy;
    {
      tgx = Math.sin(t * 0.31) * 0.6;
      tgy = Math.cos(t * 0.23) * 0.45;
    }
    tgx = Math.max(-1, Math.min(1, tgx));
    tgy = Math.max(-1, Math.min(1, tgy));
    const amp = reduceMotion ? 0 : (mobile ? 2 : 3);
    tiltX += (tgx * amp - tiltX) * ease(dt, 2.2);
    tiltY += (tgy * amp - tiltY) * ease(dt, 2.2);
  }
  let radius = 80;
  let tiltX = 0, tiltY = 0;

  function drawDust(first, count, fade) {
    if (count <= 0) return;
    gl.useProgram(dustProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, dustBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.uniform2f(DU.uRes, W, H);
    gl.uniform1f(DU.uTime, t);
    gl.uniform1f(DU.uDpr, dpr);
    gl.uniform1f(DU.uFade, fade);
    gl.uniform3f(DU.uMouse, 0, 0, 0);
    gl.drawArrays(gl.POINTS, first, count);
  }

  function drawUnderlay() {
    const a = 0.3 * (1 - scatter);
    if (a < 0.003) return;
    gl.useProgram(underProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 8, 0);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(UU.uTex, 0);
    gl.uniform2f(UU.uRes, W, H);
    gl.uniform4f(UU.uRect, rect.x, rect.y, rect.w, rect.h);
    gl.uniform1f(UU.uA, a);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function drawPortrait() {
    gl.useProgram(portraitProg);
    gl.bindBuffer(gl.ARRAY_BUFFER, gridBuf);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 28, 8);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(U.uTex, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, glyphTex);
    gl.uniform1i(U.uGlyph, 1);
    gl.uniform2f(U.uRes, W, H);
    gl.uniform4f(U.uRect, rect.x, rect.y, rect.w, rect.h);
    gl.uniform1f(U.uDpr, dpr);
    gl.uniform1f(U.uCell, cell);
    gl.uniform1f(U.uTime, t);
    gl.uniform1f(U.uIntro, 100); // spiral intro off: the opening is the dissolve
    gl.uniform1f(U.uScatter, scatter);
    gl.uniform1f(U.uRadius, radius);
    gl.uniform1f(U.uEdge, 0.045);
    gl.uniform1f(U.uSweep, reduceMotion ? 0 : 0.09);
    gl.uniform3fv(U.uTrail, trailData);
    gl.uniform4fv(U.uWaves, waves);
    gl.uniform2f(U.uTilt, tiltX, tiltY);
    gl.drawArrays(gl.POINTS, 0, gridCount);
  }

  let dustFade = 0;
  function frame(ms) {
    requestAnimationFrame(frame);
    const now = ms / 1000;
    const dt = Math.min(0.05, Math.max(0, now - last));
    last = now;
    t = now - t0;

    update(dt);
    dustFade += ((started ? 1 : 0) - dustFade) * ease(dt, 0.8);

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    const back = Math.floor(dustCount * 0.7);
    drawDust(0, back, dustFade);
    if (started) { drawUnderlay(); drawPortrait(); }
    drawDust(back, dustCount - back, dustFade * 0.8);
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                 */
  /* ------------------------------------------------------------------ */
  let resizeQueued = false;
  window.addEventListener('resize', () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => { resizeQueued = false; layout(); });
  });

  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); });
  canvas.addEventListener('webglcontextrestored', () => location.reload());

  function start() {
    uploadTexture();
    buildGlyphs();
    // redraw the letters once the web font has arrived
    if (document.fonts && document.fonts.load) {
      document.fonts.load('800 58px Inter').then(buildGlyphs).catch(() => {});
    }
    layout();
    last = performance.now() / 1000;
    requestAnimationFrame(frame);
    setTimeout(() => {
      document.body.classList.add('ready');
      started = true;
      // open as drifting dust; the visitor's tap gathers it
      setScatter(true);
      scatter = 1;
    }, 450);
  }

  if (img.complete && img.naturalWidth) start();
  else {
    img.addEventListener('load', start, { once: true });
    img.addEventListener('error', () => {
      document.querySelector('.loader-text').textContent = 'The portrait could not be loaded';
    }, { once: true });
  }
})();
