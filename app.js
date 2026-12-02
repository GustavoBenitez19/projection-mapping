// Projection mapping casero — prototipo web.
// Cada superficie es un <div> cuadrado de TEX px que se deforma con una
// homografía (CSS matrix3d) para que sus 4 esquinas caigan donde marcamos.
// Adentro corre un shader WebGL animado o un video.
'use strict';

const TEX = 768;                 // resolución interna de cada superficie
const STORE_KEY = 'pm-proto-v1';
const MAX_SURFACES = 12;         // los navegadores limitan los contextos WebGL (~16)
const CORNER_NAMES = ['↖', '↗', '↘', '↙'];

// ---------------------------------------------------------------- shaders
const FRAG_HEAD = `precision highp float;
uniform float t; uniform float hue; uniform float face;
varying vec2 uv;
vec3 hsv(float h, float s, float v){
  vec3 k = clamp(abs(mod(h*6. + vec3(0.,4.,2.), 6.) - 3.) - 1., 0., 1.);
  return v * mix(vec3(1.), k, s);
}
void main(){ vec3 col = vec3(0.);
`;
const FRAG_TAIL = `\ngl_FragColor = vec4(col, 1.); }`;

const CONTENTS = {
  rosa: { name: 'Patrón rosado', src: `
    vec2 p = (uv - .5) * 2.;
    float a = t * .25;
    p = mat2(cos(a), -sin(a), sin(a), cos(a)) * p;
    float s = smoothstep(.42, .58, abs(fract(p.x * 3. + t * .4) - .5) * 2.);
    float dots = step(length(fract(p * 6.) - .5), .18);
    vec3 c1 = hsv(.93 + hue, .5, 1.), c2 = hsv(.96 + hue, .9, .35);
    col = mix(c1, c2, s) + dots * .15;` },
  plasma: { name: 'Plasma', src: `
    vec2 p = uv * 6.;
    float v = sin(p.x + t) + sin(p.y + t * 1.3) + sin(p.x + p.y + t * .7)
            + sin(length(p - 3.) * 1.5 - t * 2.);
    col = hsv(fract(v * .125 + hue + t * .05), .8, 1.);` },
  ondas: { name: 'Ondas', src: `
    float d = length(uv - .5);
    float r = .5 + .5 * sin(d * 40. - t * 4.);
    col = hsv(.55 + hue + d * .3, .7, r);` },
  bordes: { name: 'Bordes con luz que corre', src: `
    vec2 e = min(uv, 1. - uv);
    float d = min(e.x, e.y);
    float line = smoothstep(.035, .0, d);
    float ang = atan(uv.y - .5, uv.x - .5) / 6.2832 + .5;
    float pulse = pow(fract(ang - t * .3 + face * .25), 10.);
    col = hsv(.5 + hue, .6, 1.) * line * (.25 + 2.5 * pulse);` },
  barrido: { name: 'Barrido sincronizado', src: `
    float x = fract(t * .25 - face * .2);
    float bar = smoothstep(.1, .0, abs(uv.x - x));
    col = hsv(hue + face * .12, .7, 1.) * bar;` },
  latido: { name: 'Latido por caras', src: `
    float k = pow(.5 + .5 * sin(t * 3. - face * 2.1), 6.);
    col = hsv(.9 + hue, .45, k);` },
  grilla: { name: 'Grilla de calibración', src: `
    vec2 f = abs(fract(uv * 10.) - .5);
    float line = step(.46, max(f.x, f.y));
    float edge = step(min(min(uv.x, uv.y), min(1. - uv.x, 1. - uv.y)), .012);
    float diag = step(abs(uv.x - uv.y), .003) + step(abs(uv.x + uv.y - 1.), .003);
    float ring = step(abs(length(uv - .5) - .25), .003);
    col = vec3(.08) + vec3(.7) * clamp(line + diag + ring, 0., 1.) + vec3(edge);
    if (uv.x < .15 && uv.y > .85) col = vec3(1., .25, .25);   // ↖ rojo
    if (uv.x > .85 && uv.y > .85) col = vec3(.25, .9, .35);   // ↗ verde
    if (uv.x > .85 && uv.y < .15) col = vec3(.3, .5, 1.);     // ↘ azul
    if (uv.x < .15 && uv.y < .15) col = vec3(1., .85, 0.);    // ↙ amarillo` },
  blanco: { name: 'Blanco (luz plana)', src: `col = vec3(1.);` },
  video: { name: 'Video (archivo)…', src: null },
};
const CONTENT_KEYS = Object.keys(CONTENTS);

const VERT = `attribute vec2 pos; varying vec2 uv;
void main(){ uv = pos * .5 + .5; gl_Position = vec4(pos, 0., 1.); }`;

// ---------------------------------------------------------------- homografía
// Resuelve A·x = b por eliminación gaussiana con pivoteo parcial.
function solve(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    if (Math.abs(d) < 1e-12) return null;
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const f = M[r][c] / d;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  return M.map((row, i) => row[n] / row[i]);
}

// Homografía que lleva el cuadrado TEX×TEX a los 4 puntos dst (px de pantalla),
// en orden ↖ ↗ ↘ ↙, expresada como CSS matrix3d (column-major).
function quadToMatrix3d(dst) {
  const src = [[0, 0], [TEX, 0], [TEX, TEX], [0, TEX]];
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const h = solve(A, b);
  if (!h) return null;
  const [a, bb, c, d, e, f, g, hh] = h;
  return `matrix3d(${a},${d},0,${g},${bb},${e},0,${hh},0,0,1,0,${c},${f},0,1)`;
}

// ---------------------------------------------------------------- estado
// Las esquinas se guardan normalizadas (0..1 del tamaño de ventana) para que
// el mapeo sobreviva a cambios de resolución / pantalla completa.
let state = load() || { surfaces: [], nextId: 1 };
let selected = state.surfaces.length ? state.surfaces[0].id : null;
let selectedCorner = null;   // 0..3 o null
let gridAll = false;
const runtime = new Map();   // id -> { el, canvas, gl, progs, video, videoURL }

function load() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)); } catch { return null; }
}
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => localStorage.setItem(STORE_KEY, JSON.stringify(state)), 150);
  broadcast();
}

// ---------------------------------------------------------------- dos ventanas
// Ventana de control (index.html) + ventana de salida (index.html?output) que
// va al proyector. Comparten el estado por BroadcastChannel: lo que cambia en
// una se ve al instante en la otra. Sin ventana de salida todo funciona en una
// sola ventana, como antes.
const MODE = new URLSearchParams(location.search).has('output') ? 'output' : 'main';
document.body.classList.toggle('output', MODE === 'output');
const viewport = document.getElementById('viewport');
const chan = 'BroadcastChannel' in window ? new BroadcastChannel('pm-sync') : null;
let applyingRemote = false;
let outputSize = null;          // (control) tamaño de la ventana del proyector
let outputWin = null;

// Las coordenadas son relativas al "viewport": la ventana entera, o en la
// ventana de control la vista previa con la forma de la pantalla del proyector.
const vw = () => viewport.clientWidth, vh = () => viewport.clientHeight;
const toPx = ([x, y]) => [x * vw(), y * vh()];
const toNorm = ([x, y]) => [x / vw(), y / vh()];
const surfaceById = id => state.surfaces.find(s => s.id === id);

function addSurface(cornersPx, content = 'rosa', hue = 0) {
  if (state.surfaces.length >= MAX_SURFACES) { alert(`Máximo ${MAX_SURFACES} superficies.`); return null; }
  const s = { id: state.nextId++, content, hue, corners: cornersPx.map(toNorm) };
  state.surfaces.push(s);
  selected = s.id; selectedCorner = null;
  buildSurface(s);
  refresh(true);
  return s;
}

function addDefaultSurface() {
  const n = state.surfaces.length;
  const w = Math.min(vw(), vh()) * .35, off = (n % 5) * 30;
  const x = vw() / 2 - w / 2 + off, y = vh() / 2 - w / 2 + off;
  addSurface([[x, y], [x + w, y], [x + w, y + w], [x, y + w]],
             CONTENT_KEYS[n % 6]);
}

// Cubo visto desde una arista superior: 3 caras alrededor del vértice central.
function addCube() {
  if (state.surfaces.length + 3 > MAX_SURFACES) { alert(`Máximo ${MAX_SURFACES} superficies.`); return; }
  const cx = vw() / 2, cy = vh() / 2, v = Math.min(vw(), vh()) * .3, k = .866 * v;
  const C = [cx, cy], T = [cx, cy - v], B = [cx, cy + v];
  const UL = [cx - k, cy - v / 2], UR = [cx + k, cy - v / 2];
  const LL = [cx - k, cy + v / 2], LR = [cx + k, cy + v / 2];
  addSurface([UL, T, UR, C], 'plasma', 0);      // arriba
  addSurface([UL, C, B, LL], 'rosa', 0);        // izquierda
  addSurface([C, UR, LR, B], 'rosa', .05);      // derecha
}

function destroyRuntime(id) {
  const rt = runtime.get(id);
  if (!rt) return;
  rt.gl?.getExtension('WEBGL_lose_context')?.loseContext();
  if (rt.videoURL && rt.ownURL) URL.revokeObjectURL(rt.videoURL);
  rt.el.remove();
  runtime.delete(id);
}

function removeSurface(id) {
  destroyRuntime(id);
  state.surfaces = state.surfaces.filter(s => s.id !== id);
  if (selected === id) selected = state.surfaces.at(-1)?.id ?? null;
  selectedCorner = null;
  refresh(true);
}

// ---------------------------------------------------------------- render
const stage = document.getElementById('stage');

function buildSurface(s) {
  const el = document.createElement('div');
  el.className = 'surface';
  el.style.width = el.style.height = TEX + 'px';
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = TEX;
  const video = document.createElement('video');
  video.loop = video.muted = video.playsInline = true;
  video.hidden = true;
  el.append(canvas, video);
  stage.append(el);

  const gl = canvas.getContext('webgl', { antialias: false, preserveDrawingBuffer: false });
  const rt = { el, canvas, gl, video, progs: {}, videoURL: null };
  if (gl) {
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  }
  runtime.set(s.id, rt);
  applyContent(s);
}

function program(rt, key) {
  if (rt.progs[key]) return rt.progs[key];
  const gl = rt.gl;
  const sh = (type, src) => {
    const o = gl.createShader(type);
    gl.shaderSource(o, src); gl.compileShader(o);
    if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) console.error(key, gl.getShaderInfoLog(o));
    return o;
  };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, VERT));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FRAG_HEAD + CONTENTS[key].src + FRAG_TAIL));
  gl.linkProgram(p);
  const prog = {
    p,
    pos: gl.getAttribLocation(p, 'pos'),
    t: gl.getUniformLocation(p, 't'),
    hue: gl.getUniformLocation(p, 'hue'),
    face: gl.getUniformLocation(p, 'face'),
  };
  rt.progs[key] = prog;
  return prog;
}

// Cada ventana crea su propia dirección blob: a partir del archivo. (Chrome
// no deja que una ventana use la dirección blob: creada por otra, así que
// entre ventanas se manda el archivo, no la dirección.)
function setVideoFile(rt, file) {
  const key = `${file.name}|${file.size}|${file.lastModified}`;
  if (rt.videoKey === key) return;
  if (rt.videoURL && rt.ownURL) URL.revokeObjectURL(rt.videoURL);
  rt.videoFile = file;
  rt.videoKey = key;
  rt.videoURL = URL.createObjectURL(file);
  rt.ownURL = true;
  rt.video.src = rt.videoURL;
}

function applyContent(s) {
  const rt = runtime.get(s.id);
  if (s._pendingVideo) setVideoFile(rt, s._pendingVideo);
  // Un video no sobrevive a recargar la página (es un archivo local).
  if (s.content === 'video' && !rt.videoURL) s.content = 'rosa';
  const isVideo = s.content === 'video' && !gridAll;
  rt.video.hidden = !isVideo;
  rt.canvas.hidden = isVideo;
  if (isVideo) rt.video.play().catch(() => {}); else rt.video.pause();
}

function layout() {
  for (const s of state.surfaces) {
    const rt = runtime.get(s.id);
    const m = quadToMatrix3d(s.corners.map(toPx));
    if (m) rt.el.style.transform = m;
  }
  drawEditLayer();
  broadcast();
}

// ---- sincronización
const viewState = () => ({
  edit: document.body.classList.contains('edit'),
  blackout: document.body.classList.contains('blackout'),
  gridAll, selected, selectedCorner,
});

let bcQueued = false;
function broadcast() {
  if (!chan || applyingRemote || bcQueued) return;
  bcQueued = true;
  queueMicrotask(() => {   // un solo mensaje por tanda de cambios
    bcQueued = false;
    const videos = {};
    for (const [id, rt] of runtime) if (rt.videoFile) videos[id] = rt.videoFile;
    chan.postMessage({ type: 'state', state, view: viewState(), videos });
  });
}

function applyRemote({ state: remote, view, videos }) {
  applyingRemote = true;
  try {
    const ids = new Set(remote.surfaces.map(s => s.id));
    for (const id of [...runtime.keys()]) if (!ids.has(id)) destroyRuntime(id);
    state = remote;
    for (const s of state.surfaces) {
      const file = videos[s.id];
      if (!runtime.has(s.id)) {
        if (file) s._pendingVideo = file;
        buildSurface(s);
      }
      if (file) setVideoFile(runtime.get(s.id), file);
      delete s._pendingVideo;
    }
    gridAll = view.gridAll;
    selected = view.selected; selectedCorner = view.selectedCorner;
    document.body.classList.toggle('edit', view.edit);
    document.body.classList.toggle('blackout', view.blackout);
    state.surfaces.forEach(applyContent);
    layout();
    renderPanel();
  } finally {
    applyingRemote = false;
  }
}

function postSize() {
  chan?.postMessage({ type: 'size', w: window.innerWidth, h: window.innerHeight,
                      fullscreen: !!document.fullscreenElement });
}

// Control: la vista previa toma la forma de la pantalla del proyector.
function setOutputSize(size) {
  outputSize = size;
  document.body.classList.toggle('control', !!size);
  fitViewport();
  layout();
  renderOutputStatus();
}
function fitViewport() {
  if (!outputSize) { viewport.removeAttribute('style'); return; }
  const left = document.body.classList.contains('nopanel') ? 12 : 366, pad = 12;
  const aw = window.innerWidth - left - pad, ah = window.innerHeight - 2 * pad;
  const s = Math.min(aw / outputSize.w, ah / outputSize.h);
  Object.assign(viewport.style, {
    left: left + 'px', top: pad + 'px',
    width: Math.round(outputSize.w * s) + 'px', height: Math.round(outputSize.h * s) + 'px',
  });
}
function renderOutputStatus() {
  const el = document.getElementById('output-status');
  if (!el) return;
  el.textContent = !outputSize ? 'Sin ventana de proyector: se usa esta misma ventana.'
    : outputSize.fullscreen ? `Proyector conectado (${outputSize.w}×${outputSize.h}, pantalla completa).`
    : `Proyector conectado (${outputSize.w}×${outputSize.h}). Falta pantalla completa: doble clic en esa ventana.`;
  el.classList.toggle('error', !!outputSize && !outputSize.fullscreen);
}

// Abre la ventana de salida; si el navegador lo permite, directamente sobre
// la otra pantalla (Window Management API, Chrome pide permiso la 1.ª vez).
async function openOutput() {
  let features = 'popup,width=960,height=540';
  try {
    if ('getScreenDetails' in window) {
      const sd = await window.getScreenDetails();
      const other = sd.screens.find(s => s !== sd.currentScreen);
      if (other) features = `popup,left=${other.availLeft},top=${other.availTop},` +
        `width=${other.availWidth},height=${other.availHeight}`;
    }
  } catch { /* sin permiso: ventana normal, se arrastra a mano */ }
  outputWin = window.open('index.html?output', 'pm-output', features);
  if (!outputWin) alert('El navegador bloqueó la ventana. Volvé a apretar el botón o permití ventanas emergentes para localhost.');
  else outputWin.focus();
}

chan?.addEventListener('message', ({ data }) => {
  if (data.type === 'state') applyRemote(data);
  else if (MODE === 'main' && data.type === 'size') setOutputSize(data);
  else if (MODE === 'main' && data.type === 'bye') setOutputSize(null);
  else if (MODE === 'main' && data.type === 'hello') broadcast();
  else if (MODE === 'output' && data.type === 'ping') postSize();
});

function frame(ms) {
  const t = ms / 1000;
  state.surfaces.forEach((s, i) => {
    const rt = runtime.get(s.id);
    if (!rt?.gl || !rt.video.hidden) return;
    const gl = rt.gl, pr = program(rt, gridAll ? 'grilla' : s.content);
    gl.viewport(0, 0, TEX, TEX);
    gl.useProgram(pr.p);
    gl.enableVertexAttribArray(pr.pos);
    gl.vertexAttribPointer(pr.pos, 2, gl.FLOAT, false, 0, 0);
    gl.uniform1f(pr.t, t);
    gl.uniform1f(pr.hue, s.hue);
    gl.uniform1f(pr.face, i);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  });
  requestAnimationFrame(frame);
}

// ---------------------------------------------------------------- edición
const outlines = document.getElementById('outlines');
const handles = document.getElementById('handles');
const SVGNS = 'http://www.w3.org/2000/svg';

function drawEditLayer() {
  outlines.replaceChildren();
  handles.replaceChildren();
  state.surfaces.forEach((s, i) => {
    const pts = s.corners.map(toPx);
    const poly = document.createElementNS(SVGNS, 'polygon');
    poly.setAttribute('points', pts.map(p => p.join(',')).join(' '));
    poly.classList.toggle('selected', s.id === selected);
    poly.addEventListener('pointerdown', e => startDrag(e, s.id, null));
    outlines.append(poly);

    const cx = pts.reduce((a, p) => a + p[0], 0) / 4, cy = pts.reduce((a, p) => a + p[1], 0) / 4;
    const label = document.createElementNS(SVGNS, 'text');
    label.setAttribute('x', cx); label.setAttribute('y', cy);
    label.setAttribute('text-anchor', 'middle');
    label.textContent = String(i + 1);
    outlines.append(label);

    pts.forEach((p, c) => {
      const h = document.createElement('div');
      h.className = `handle c${c}`;
      if (s.id !== selected) h.classList.add('dim');
      if (s.id === selected && c === selectedCorner) h.classList.add('active');
      if (linkOn() && cornerTargets(s.id, c).length > 1) h.classList.add('linked');
      h.style.left = p[0] + 'px'; h.style.top = p[1] + 'px';
      h.title = `Superficie ${i + 1}, esquina ${CORNER_NAMES[c]}`;
      h.addEventListener('pointerdown', e => startDrag(e, s.id, c));
      handles.append(h);
    });
  });
}

// ---- esquinas vinculadas
// Dos esquinas (de superficies distintas) a ≤ LINK_PX se consideran el mismo
// vértice y se mueven juntas. Al soltar una esquina a ≤ SNAP_PX de otra, se
// pega exactamente encima (imán) y queda vinculada. Alt = mover suelta.
const LINK_PX = 6, SNAP_PX = 14;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Todas las esquinas en el mismo lugar que (id, c), incluida ella misma.
function cornerTargets(id, c) {
  const p = toPx(surfaceById(id).corners[c]);
  const out = [];
  for (const s of state.surfaces)
    s.corners.forEach((q, k) => { if (dist(toPx(q), p) <= LINK_PX) out.push({ s, k }); });
  return out;
}

// Superficies conectadas por algún vértice compartido (p.ej. las caras de un cubo).
function surfaceGroup(id) {
  const seen = new Set([id]), queue = [id];
  while (queue.length) {
    const cur = surfaceById(queue.shift());
    cur.corners.forEach((_, k) => {
      for (const { s } of cornerTargets(cur.id, k))
        if (!seen.has(s.id)) { seen.add(s.id); queue.push(s.id); }
    });
  }
  return [...seen].map(surfaceById);
}

// Qué esquinas se mueven: una esquina (+ vinculadas) o una superficie (+ su grupo).
// Interruptor global (botón "Unir esquinas" / tecla U). Apagado: cada
// esquina y cada superficie se mueven solas y no hay imán.
const linkOn = () => state.linkCorners !== false;
function setLink(on) {
  state.linkCorners = on;
  refresh(true);
}

function moveTargets(id, corner, alone) {
  alone = alone || !linkOn();
  if (corner !== null)
    return alone ? [{ s: surfaceById(id), k: corner }] : cornerTargets(id, corner);
  const surfs = alone ? [surfaceById(id)] : surfaceGroup(id);
  return surfs.flatMap(s => s.corners.map((_, k) => ({ s, k })));
}

function shiftTargets(targets, starts, dx, dy) {
  targets.forEach(({ s, k }, i) => { s.corners[k] = toNorm([starts[i][0] + dx, starts[i][1] + dy]); });
}

// Imán: si la esquina soltada quedó cerca de otra esquina libre, se pega a ella.
function snapTargets(targets) {
  const p = toPx(targets[0].s.corners[targets[0].k]);
  const moving = new Set(targets.map(({ s, k }) => s.id + ':' + k));
  let best = null, bestD = SNAP_PX;
  for (const s of state.surfaces)
    s.corners.forEach((q, k) => {
      if (moving.has(s.id + ':' + k)) return;
      const d = dist(toPx(q), p);
      if (d <= bestD) { bestD = d; best = q; }
    });
  if (best) targets.forEach(({ s, k }) => { s.corners[k] = [...best]; });
}

let drag = null;
function startDrag(e, id, corner) {
  if (e.button !== 0) return;
  e.preventDefault();
  const changedSel = selected !== id;
  selected = id; selectedCorner = corner;
  const targets = moveTargets(id, corner, e.altKey);
  drag = { corner, x0: e.clientX, y0: e.clientY, targets,
           starts: targets.map(({ s, k }) => toPx(s.corners[k])) };
  e.target.setPointerCapture?.(e.pointerId);
  if (changedSel) renderPanel();
  drawEditLayer();
}
window.addEventListener('pointermove', e => {
  if (!drag) return;
  shiftTargets(drag.targets, drag.starts, e.clientX - drag.x0, e.clientY - drag.y0);
  layout();
});
window.addEventListener('pointerup', () => {
  if (!drag) return;
  if (drag.corner !== null && linkOn()) { snapTargets(drag.targets); layout(); }
  drag = null; save(); drawEditLayer();
});

function nudge(dx, dy, alone) {
  if (!surfaceById(selected)) return;
  const targets = moveTargets(selected, selectedCorner, alone);
  shiftTargets(targets, targets.map(({ s, k }) => toPx(s.corners[k])), dx, dy);
  layout(); save();
}

function cycleContent(s, dir) {
  const keys = CONTENT_KEYS.filter(k => k !== 'video' || runtime.get(s.id).videoURL);
  const i = keys.indexOf(s.content);
  s.content = keys[(i + dir + keys.length) % keys.length];
  applyContent(s); refresh(true);
}

// ---------------------------------------------------------------- panel
const list = document.getElementById('list');
const videoInput = document.getElementById('video-input');
const importInput = document.getElementById('import-input');
let videoTarget = null;

function renderPanel() {
  document.getElementById('btn-grid').classList.toggle('on', gridAll);
  const linkBtn = document.getElementById('btn-link');
  linkBtn.classList.toggle('on', linkOn());
  linkBtn.textContent = linkOn() ? 'Unir esquinas: Sí' : 'Unir esquinas: No';
  list.replaceChildren();
  state.surfaces.forEach((s, i) => {
    const li = document.createElement('li');
    li.classList.toggle('selected', s.id === selected);

    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = `#${i + 1}`;
    name.onclick = () => { selected = s.id; selectedCorner = null; refresh(false); };

    const sel = document.createElement('select');
    for (const k of CONTENT_KEYS) {
      const o = document.createElement('option');
      o.value = k; o.textContent = CONTENTS[k].name;
      sel.append(o);
    }
    sel.value = s.content;
    sel.onchange = () => {
      if (sel.value === 'video') { videoTarget = s.id; videoInput.click(); sel.value = s.content; return; }
      s.content = sel.value; applyContent(s); refresh(true);
    };

    const del = document.createElement('button');
    del.textContent = '✕'; del.title = 'Borrar superficie';
    del.onclick = () => removeSurface(s.id);

    const sub = document.createElement('div');
    sub.className = 'sub';
    const hueLabel = document.createElement('span');
    hueLabel.className = 'hint'; hueLabel.textContent = 'Tono';
    const hue = document.createElement('input');
    hue.type = 'range'; hue.min = -0.5; hue.max = 0.5; hue.step = 0.01; hue.value = s.hue;
    hue.oninput = () => { s.hue = +hue.value; save(); };
    const vid = document.createElement('button');
    vid.textContent = '🎞 Video';
    vid.title = 'Cargar un video local en esta superficie';
    vid.onclick = () => { videoTarget = s.id; videoInput.click(); };
    sub.append(hueLabel, hue, vid);

    li.append(name, sel, del, sub);
    list.append(li);
  });
}

videoInput.onchange = () => {
  const file = videoInput.files[0];
  const s = surfaceById(videoTarget);
  videoInput.value = '';
  if (!file || !s) return;
  const rt = runtime.get(s.id);
  setVideoFile(rt, file);
  s.content = 'video';
  applyContent(s); refresh(true);
};

importInput.onchange = async () => {
  const file = importInput.files[0];
  importInput.value = '';
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (!Array.isArray(data.surfaces)) throw new Error('formato inválido');
    for (const s of [...state.surfaces]) removeSurface(s.id);
    state = { surfaces: data.surfaces.slice(0, MAX_SURFACES), nextId: data.nextId || 1 };
    state.nextId = Math.max(state.nextId, ...state.surfaces.map(s => s.id + 1));
    state.surfaces.forEach(buildSurface);
    selected = state.surfaces[0]?.id ?? null;
    refresh(true);
  } catch (err) { alert('No se pudo importar: ' + err.message); }
};

function exportJSON() {
  const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'mapeo.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen().catch(() => {});
}

function setGrid(on) {
  gridAll = on;
  state.surfaces.forEach(applyContent);
  renderPanel();
  broadcast();
}

document.getElementById('panel').addEventListener('click', e => {
  const act = e.target.closest('button')?.dataset.act;
  if (!act) return;
  ({
    add: addDefaultSurface,
    cube: addCube,
    grid: () => setGrid(!gridAll),
    link: () => setLink(!linkOn()),
    output: openOutput,
    fullscreen: toggleFullscreen,
    export: exportJSON,
    import: () => importInput.click(),
    reset: () => {
      if (!confirm('¿Borrar todas las superficies?')) return;
      for (const s of [...state.surfaces]) removeSurface(s.id);
    },
  })[act]?.();
  e.target.blur();   // que las teclas no vuelvan a "clickear" el botón
});

function refresh(persist) {
  layout();
  renderPanel();
  if (persist) save();
}

// ---------------------------------------------------------------- teclado
const help = document.getElementById('help');
window.addEventListener('keydown', e => {
  if (e.target.matches('input, select')) return;
  const body = document.body;
  const s = surfaceById(selected);
  const step = e.shiftKey ? 10 : 1;
  switch (e.key) {
    case 'e': case 'E': body.classList.toggle('edit'); broadcast(); break;
    case 'h': case 'H': body.classList.toggle('nopanel'); fitViewport(); layout(); break;
    case 'f': case 'F': toggleFullscreen(); break;
    case 'n': case 'N': addDefaultSurface(); break;
    case 'k': case 'K': addCube(); break;
    case 'g': case 'G': setGrid(!gridAll); break;
    case 'u': case 'U': setLink(!linkOn()); break;
    case 'b': case 'B': body.classList.toggle('blackout'); broadcast(); break;
    case '?': help.hidden = !help.hidden; break;
    case 'Escape': help.hidden = true; selectedCorner = null; drawEditLayer(); broadcast(); break;
    case 'c': case 'C': if (s) cycleContent(s, e.shiftKey ? -1 : 1); break;
    case 'Delete': case 'Backspace': if (s) removeSurface(s.id); break;
    case 'Tab': {
      e.preventDefault();
      if (!state.surfaces.length) break;
      const i = state.surfaces.findIndex(x => x.id === selected);
      selected = state.surfaces[(i + (e.shiftKey ? -1 : 1) + state.surfaces.length) % state.surfaces.length].id;
      selectedCorner = null;
      refresh(false);
      break;
    }
    case '1': case '2': case '3': case '4': {
      const c = +e.key - 1;
      selectedCorner = selectedCorner === c ? null : c;
      drawEditLayer();
      broadcast();
      break;
    }
    case 'ArrowLeft': e.preventDefault(); nudge(-step, 0, e.altKey); break;
    case 'ArrowRight': e.preventDefault(); nudge(step, 0, e.altKey); break;
    case 'ArrowUp': e.preventDefault(); nudge(0, -step, e.altKey); break;
    case 'ArrowDown': e.preventDefault(); nudge(0, step, e.altKey); break;
    default: return;
  }
});

window.addEventListener('resize', () => {
  fitViewport();
  if (vw() && vh()) layout();
  if (MODE === 'output') postSize();
});
document.addEventListener('fullscreenchange', () => {
  document.body.classList.toggle('fullscreen', !!document.fullscreenElement);
  if (MODE === 'output') postSize();
});

// ---------------------------------------------------------------- inicio
// Descarta superficies con esquinas inválidas (p.ej. guardadas con ventana 0×0).
state.surfaces = state.surfaces.filter(s =>
  Array.isArray(s.corners) && s.corners.length === 4 &&
  s.corners.every(p => p.every(Number.isFinite)));
if (!surfaceById(selected)) selected = state.surfaces[0]?.id ?? null;

function start() {
  // Si la ventana todavía no tiene tamaño (pestaña oculta), esperar.
  if (!vw() || !vh()) { setTimeout(start, 50); return; }
  state.surfaces.forEach(buildSurface);
  if (!state.surfaces.length && MODE === 'main') addCube();
  refresh(false);
  requestAnimationFrame(frame);
  if (MODE === 'output') {
    // Pedir el estado actual a la ventana de control y avisar el tamaño.
    chan?.postMessage({ type: 'hello' });
    postSize();
    window.addEventListener('pagehide', () => chan?.postMessage({ type: 'bye' }));
    document.addEventListener('dblclick', e => {
      if (!e.target.closest('.handle')) toggleFullscreen();
    });
  } else {
    chan?.postMessage({ type: 'ping' });   // ¿ya hay una ventana de proyector abierta?
    renderOutputStatus();
  }
}
start();
