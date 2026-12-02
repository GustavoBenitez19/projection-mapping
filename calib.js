// Calibración automática con webcam (luz estructurada).
//
// 1. Se proyectan patrones Gray code (columnas y filas, cada uno con su inverso).
// 2. Por cada píxel de la cámara se decodifica a qué celda del proyector
//    corresponde → correspondencias cámara↔proyector.
// 3. Cada cara plana del objeto induce una homografía proyector→cámara
//    distinta (por la paralaje entre ambos). RANSAC secuencial separa las
//    caras; el fondo (pared/mesa) se descarta.
// 4. Cada cara se convierte en un cuadrilátero en coordenadas del proyector
//    y se crea como superficie. Los vértices cercanos se sueldan para que
//    queden vinculados.
//
// Con ?sim en la URL se usa una cámara simulada (pared + cubo) para probar
// todo el flujo sin hardware.
'use strict';

(() => {
  const SIM = new URLSearchParams(location.search).has('sim');
  const $ = id => document.getElementById(id);
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  // Espera a que el patrón se pinte; si la pestaña no está visible no hay
  // frames, así que como máximo 100 ms.
  const nextPaint = () => Promise.race([
    new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))),
    sleep(100),
  ]);

  // ------------------------------------------------------------ homografías
  // 3×3 fila-mayor en un array de 9.
  function mul3(A, B) {
    const C = new Array(9);
    for (let i = 0; i < 3; i++)
      for (let j = 0; j < 3; j++)
        C[i * 3 + j] = A[i * 3] * B[j] + A[i * 3 + 1] * B[3 + j] + A[i * 3 + 2] * B[6 + j];
    return C;
  }
  function applyH(H, [x, y]) {
    const w = H[6] * x + H[7] * y + H[8];
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
  }
  function normalizer(pts) {
    let mx = 0, my = 0;
    for (const [x, y] of pts) { mx += x; my += y; }
    mx /= pts.length; my /= pts.length;
    let d = 0;
    for (const [x, y] of pts) d += Math.hypot(x - mx, y - my);
    d /= pts.length;
    return { s: d > 1e-9 ? Math.SQRT2 / d : 1, mx, my };
  }
  // Homografía src→dst por mínimos cuadrados (DLT normalizado, ≥4 puntos).
  function fitH(src, dst) {
    const n = src.length;
    if (n < 4) return null;
    const a = normalizer(src), b = normalizer(dst);
    const AtA = Array.from({ length: 8 }, () => new Array(8).fill(0));
    const Atb = new Array(8).fill(0);
    const addRow = (r, v) => {
      for (let i = 0; i < 8; i++) {
        if (!r[i]) continue;
        Atb[i] += r[i] * v;
        for (let j = 0; j < 8; j++) AtA[i][j] += r[i] * r[j];
      }
    };
    for (let i = 0; i < n; i++) {
      const x = (src[i][0] - a.mx) * a.s, y = (src[i][1] - a.my) * a.s;
      const u = (dst[i][0] - b.mx) * b.s, v = (dst[i][1] - b.my) * b.s;
      addRow([x, y, 1, 0, 0, 0, -u * x, -u * y], u);
      addRow([0, 0, 0, x, y, 1, -v * x, -v * y], v);
    }
    const h = solve(AtA, Atb);   // de app.js
    if (!h || h.some(z => !Number.isFinite(z))) return null;
    const Ta = [a.s, 0, -a.s * a.mx, 0, a.s, -a.s * a.my, 0, 0, 1];
    const Tbi = [1 / b.s, 0, b.mx, 0, 1 / b.s, b.my, 0, 0, 1];
    const H = mul3(Tbi, mul3([...h, 1], Ta));
    if (Math.abs(H[8]) < 1e-12) return null;
    return H.map(z => z / H[8]);
  }

  // ------------------------------------------------------------ geometría
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

  function convexHull(points) {
    const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    if (p.length < 3) return p;
    const lower = [], upper = [];
    for (const q of p) {
      while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 0) lower.pop();
      lower.push(q);
    }
    for (let i = p.length - 1; i >= 0; i--) {
      const q = p[i];
      while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), q) <= 0) upper.pop();
      upper.push(q);
    }
    return lower.slice(0, -1).concat(upper.slice(0, -1));
  }

  function pointInConvex(poly, p) {
    let sign = 0;
    for (let i = 0; i < poly.length; i++) {
      const c = cross(poly[i], poly[(i + 1) % poly.length], p);
      if (c === 0) continue;
      if (sign === 0) sign = Math.sign(c);
      else if (Math.sign(c) !== sign) return false;
    }
    return true;
  }

  function intersect(p1, p2, p3, p4) {
    const d = (p1[0] - p2[0]) * (p3[1] - p4[1]) - (p1[1] - p2[1]) * (p3[0] - p4[0]);
    if (Math.abs(d) < 1e-9) return null;
    const a = p1[0] * p2[1] - p1[1] * p2[0], b = p3[0] * p4[1] - p3[1] * p4[0];
    return [(a * (p3[0] - p4[0]) - (p1[0] - p2[0]) * b) / d,
            (a * (p3[1] - p4[1]) - (p1[1] - p2[1]) * b) / d];
  }

  // Ordena 4 puntos como ↖ ↗ ↘ ↙ (sentido horario en pantalla).
  function orderQuad(q) {
    const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
    const s = [...q].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    let start = 0;
    s.forEach((p, i) => { if (p[0] + p[1] < s[start][0] + s[start][1]) start = i; });
    return [0, 1, 2, 3].map(i => s[(start + i) % 4]);
  }

  // Recta por mínimos cuadrados totales: punto medio + dirección principal.
  function fitLine(pts) {
    const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length;
    const my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
    let sxx = 0, sxy = 0, syy = 0;
    for (const [x, y] of pts) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
    const a = .5 * Math.atan2(2 * sxy, sxx - syy);
    return { p: [mx, my], d: [Math.cos(a), Math.sin(a)] };
  }

  // Región de celdas → cuadrilátero.
  //  1. Se descartan celdas sueltas (menos de 3 vecinas de la misma región).
  //  2. Cuadrilátero inicial: envolvente de los centros reducida a 4 vértices.
  //  3. Cada lado se reajusta con una recta por las celdas de borde de su tramo
  //     central y se corre hacia afuera `edgeOffset` celdas (los centros de las
  //     celdas de borde quedan por dentro del borde real). Las esquinas son las
  //     intersecciones de lados vecinos.
  function quadFromCells(cells, cw, ch, edgeOffset, refineSide) {
    let region = new Map(cells.map(c => [c.gx + ',' + c.gy, c]));
    const has = (gx, gy) => region.has(gx + ',' + gy);
    for (let pass = 0; pass < 2; pass++) {
      const keep = new Map();
      for (const [key, c] of region) {
        let n = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if ((dx || dy) && has(c.gx + dx, c.gy + dy)) n++;
        if (n >= 3) keep.set(key, c);
      }
      region = keep;
    }
    // Rellenar agujeros: una celda que falta pero está casi rodeada por la
    // región (≥5 de 8 vecinas) se agrega. Una cara vista muy de costado sale
    // con huecos y, sin esto, la apertura de abajo se come esa franja entera.
    // Los puentes finos (1 celda de ancho) no engordan: sus vecinas vacías
    // tienen como mucho 3 vecinas.
    for (let pass = 0; pass < 2; pass++) {
      const add = new Map();
      for (const c of region.values())
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const gx = c.gx + dx, gy = c.gy + dy, key = gx + ',' + gy;
          if (region.has(key) || add.has(key)) continue;
          let n = 0;
          for (let ey = -1; ey <= 1; ey++) for (let ex = -1; ex <= 1; ex++) if ((ex || ey) && has(gx + ex, gy + ey)) n++;
          if (n >= 5) add.set(key, { gx, gy, filled: true });
        }
      if (!add.size) break;
      region = new Map([...region, ...add]);
    }
    // Apertura morfológica: erosionar, quedarse con la mancha más grande y
    // volver a crecer dentro de la región original. Corta "puentes" finos de
    // celdas por los que una cara se filtraba hacia el piso.
    {
      const solid = [...region.values()].filter(c => {
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (!has(c.gx + dx, c.gy + dy)) return false;
        return true;
      });
      const core = largestComponent(solid.map(c => ({ ...c, i: c.gy * 100000 + c.gx })), 100000);
      if (core.length >= 4) {
        const grown = new Map();
        for (const c of core)
          for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
            const key = (c.gx + dx) + ',' + (c.gy + dy);
            if (region.has(key)) grown.set(key, region.get(key));
          }
        region = grown;
      }
    }
    if (region.size < 4) return null;
    const center = c => [(c.gx + .5) * cw, (c.gy + .5) * ch];
    const all = [...region.values()];
    const border = all.filter(c => !has(c.gx + 1, c.gy) || !has(c.gx - 1, c.gy) || !has(c.gx, c.gy + 1) || !has(c.gx, c.gy - 1)).map(center);

    const hull = convexHull(all.map(center));
    if (hull.length < 4) return null;
    const idx = hull.map((_, i) => i);
    while (idx.length > 4) {
      let min = Infinity, mi = 0;
      for (let i = 0; i < idx.length; i++) {
        const a = hull[idx[(i - 1 + idx.length) % idx.length]], b = hull[idx[i]], c = hull[idx[(i + 1) % idx.length]];
        const area = Math.abs(cross(a, b, c));
        if (area < min) { min = area; mi = i; }
      }
      idx.splice(mi, 1);
    }
    const init = idx.map(i => hull[i]);
    const qc = [init.reduce((s, p) => s + p[0], 0) / 4, init.reduce((s, p) => s + p[1], 0) / 4];
    const cellDiag = Math.hypot(cw, ch);

    const lines = init.map((a, k) => {
      const b = init[(k + 1) % 4];
      const len = dist(a, b), d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
      const near = border.filter(p => {
        const t = ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / len;
        const off = Math.abs((p[0] - a[0]) * d[1] - (p[1] - a[1]) * d[0]);
        return t > .15 && t < .85 && off < 1.5 * cellDiag;
      });
      const line = near.length >= 3 ? fitLine(near) : { p: a, d };
      // Si este lado es una arista real con otro plano, usar la recta exacta.
      const exact = refineSide?.(line, a, b);
      if (exact) { exact.exact = true; return exact; }
      let n = [-line.d[1], line.d[0]];
      if ((line.p[0] - qc[0]) * n[0] + (line.p[1] - qc[1]) * n[1] < 0) n = [-n[0], -n[1]];
      const shift = edgeOffset * (Math.abs(n[0]) * cw + Math.abs(n[1]) * ch);
      return { p: [line.p[0] + n[0] * shift, line.p[1] + n[1] * shift], d: line.d };
    });
    // Una recta exacta es más confiable que el cuadrilátero inicial: se deja
    // que la esquina se aleje más de él.
    const maxMove = k => (lines[k].exact || lines[(k + 3) % 4].exact ? 6 : 3) * cellDiag;
    const corners = init.map((c, k) => {
      const l1 = lines[(k + 3) % 4], l2 = lines[k];
      const p = intersect(l1.p, [l1.p[0] + l1.d[0], l1.p[1] + l1.d[1]], l2.p, [l2.p[0] + l2.d[0], l2.p[1] + l2.d[1]]);
      return p && dist(p, c) < maxMove(k) ? p : c;
    });
    const quad = orderQuad(corners);
    quad.exactSides = lines.filter(l => l.exact).length;
    return quad;
  }

  // Arista exacta entre la cara A y otro plano B: donde los dos planos se
  // tocan, sus homografías proyector→cámara coinciden (residuo ≈ 0). Se busca
  // ese mínimo alrededor del lado observado y se ajusta una recta. En una
  // silueta (el objeto tapa un fondo lejano) las homografías no coinciden en
  // ningún punto cercano y se descarta.
  function makeSideRefiner(HA, others, cw, ch, thr) {
    return (line, a, b) => {
      const n = [-line.d[1], line.d[0]];
      const cell = Math.abs(n[0]) * cw + Math.abs(n[1]) * ch;
      const ta = (a[0] - line.p[0]) * line.d[0] + (a[1] - line.p[1]) * line.d[1];
      const tb = (b[0] - line.p[0]) * line.d[0] + (b[1] - line.p[1]) * line.d[1];
      let best = null;
      for (const HB of others) {
        const pts = [];
        let sumR = 0;
        for (let i = 0; i <= 24; i++) {
          const t = ta + (tb - ta) * (.1 + .8 * i / 24);
          const base = [line.p[0] + line.d[0] * t, line.p[1] + line.d[1] * t];
          let minR = Infinity, minP = null;
          for (let s = -6; s <= 6; s += .1) {
            const p = [base[0] + n[0] * s * cell, base[1] + n[1] * s * cell];
            const r = dist(applyH(HA, p), applyH(HB, p));
            if (r < minR) { minR = r; minP = p; }
          }
          if (minR < thr) { pts.push(minP); sumR += minR; }
        }
        if (pts.length < 15) continue;   // tiene que valer en casi todo el lado
        const fit = fitLine(pts);
        const cos = Math.abs(fit.d[0] * line.d[0] + fit.d[1] * line.d[1]);
        const off = Math.abs((fit.p[0] - line.p[0]) * n[0] + (fit.p[1] - line.p[1]) * n[1]) / cell;
        // El lado observado puede salir torcido (borde escalonado contra el
        // piso); la protección contra siluetas es que el residuo sea ~0.
        if (cos < Math.cos(25 * Math.PI / 180) || off > 5) continue;
        const score = sumR / pts.length;
        if (!best || score < best.score) best = { score, p: fit.p, d: fit.d };
      }
      return best && { p: best.p, d: best.d };
    };
  }

  // Suelda vértices de caras distintas que quedaron cerca (aristas compartidas).
  function weld(quads, maxD) {
    const verts = [];
    quads.forEach((q, qi) => q.forEach((p, k) => verts.push({ qi, k, p })));
    const parent = verts.map((_, i) => i);
    const find = i => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < verts.length; i++)
      for (let j = i + 1; j < verts.length; j++)
        if (verts[i].qi !== verts[j].qi && dist(verts[i].p, verts[j].p) < maxD)
          parent[find(i)] = find(j);
    const groups = new Map();
    verts.forEach((v, i) => { const r = find(i); (groups.get(r) || groups.set(r, []).get(r)).push(v); });
    for (const g of groups.values()) {
      if (g.length < 2) continue;
      const m = [g.reduce((s, v) => s + v.p[0], 0) / g.length, g.reduce((s, v) => s + v.p[1], 0) / g.length];
      for (const v of g) quads[v.qi][v.k] = [...m];
    }
    return quads;
  }

  // ------------------------------------------------------------ cámara
  const ui = {
    section: $('calib'), camSelect: $('calib-cam'), camBtn: $('calib-cam-btn'),
    runBtn: $('calib-run'), video: $('calib-video'), preview: $('calib-preview'),
    status: $('calib-status'), bg: $('calib-bg'), replace: $('calib-replace'),
    stripe: $('calib-stripe'), wait: $('calib-wait'), pattern: $('calib-pattern'),
    diag: $('calib-diag'),
  };
  // Cuánto se corre cada lado hacia afuera, en celdas (ajustado con el simulador).
  const EDGE_OFFSET = .3;
  // Aristas exactas por intersección de planos (se puede apagar para comparar).
  let exactEdges = true;
  window.__calibExactEdges = on => { exactEdges = on; };
  const proc = document.createElement('canvas');
  const procCtx = proc.getContext('2d', { willReadFrequently: true });
  let stream = null, sim = null, running = false, abort = false;

  function setStatus(msg, isError) {
    ui.status.textContent = msg;
    ui.status.classList.toggle('error', !!isError);
  }

  async function listCameras(selectedId) {
    const devs = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
    ui.camSelect.replaceChildren(...devs.map((d, i) => {
      const o = document.createElement('option');
      o.value = d.deviceId; o.textContent = d.label || `Cámara ${i + 1}`;
      return o;
    }));
    if (selectedId) ui.camSelect.value = selectedId;
  }

  async function startCamera() {
    if (SIM) {
      sim = makeSim(window.innerWidth, window.innerHeight);
      proc.width = sim.w; proc.height = sim.h;
      ui.preview.hidden = false;
      drawGray(sim.renderUniform(255), sim.w, sim.h);
      ui.runBtn.disabled = false;
      setStatus('Cámara simulada lista: pared + cubo visto desde un costado.');
      return;
    }
    try {
      stream?.getTracks().forEach(t => t.stop());
      const deviceId = ui.camSelect.value;
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { deviceId: deviceId ? { exact: deviceId } : undefined, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
      ui.video.srcObject = stream;
      ui.video.hidden = false;
      await ui.video.play();
      const track = stream.getVideoTracks()[0];
      await listCameras(track.getSettings().deviceId);
      const w = Math.min(ui.video.videoWidth, 960);
      proc.width = w; proc.height = Math.round(w * ui.video.videoHeight / ui.video.videoWidth);
      ui.runBtn.disabled = false;
      setStatus(`Cámara activa (${ui.video.videoWidth}×${ui.video.videoHeight}). Encuadrá todo el objeto y apretá Calibrar.`);
    } catch (err) {
      setStatus('No se pudo abrir la cámara: ' + err.message, true);
    }
  }

  function waitVideoFrames(n) {
    const v = ui.video;
    if (SIM || !v.requestVideoFrameCallback) return sleep(70 * n);
    return new Promise(res => {
      let k = 0;
      const cb = () => (++k >= n ? res() : v.requestVideoFrameCallback(cb));
      v.requestVideoFrameCallback(cb);
    });
  }

  function grab() {
    if (SIM) return sim.render(ui.pattern);
    procCtx.drawImage(ui.video, 0, 0, proc.width, proc.height);
    const d = procCtx.getImageData(0, 0, proc.width, proc.height).data;
    const g = new Uint8Array(proc.width * proc.height);
    for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] * 77 + d[i * 4 + 1] * 150 + d[i * 4 + 2] * 29) >> 8;
    return g;
  }

  function drawGray(gray, w, h) {
    ui.preview.width = w; ui.preview.height = h;
    const ctx = ui.preview.getContext('2d');
    const img = ctx.createImageData(w, h);
    for (let i = 0; i < gray.length; i++) {
      img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = gray[i];
      img.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    return ctx;
  }

  // ------------------------------------------------------------ patrones
  function drawPattern(ctx, W, H, axis, bit, inv, n) {
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#fff';
    const size = (axis === 'x' ? W : H) / n;
    for (let i = 0; i < n; i++) {
      const g = i ^ (i >> 1);
      if ((((g >> bit) & 1) === 1) === inv) continue;
      const a = Math.round(i * size), b = Math.round((i + 1) * size);
      if (axis === 'x') ctx.fillRect(a, 0, b - a, H); else ctx.fillRect(0, a, W, b - a);
    }
  }

  // Pide a la ventana del proyector que muestre un patrón y espera su "listo".
  let patternSeq = 0;
  function showRemotePattern(msg) {
    const seq = ++patternSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        chan.removeEventListener('message', onMsg);
        reject(new Error('La ventana del proyector no responde. ¿Está abierta?'));
      }, 3000);
      const onMsg = ({ data }) => {
        if (data.type !== 'pattern-ok' || data.seq !== seq) return;
        clearTimeout(timer);
        chan.removeEventListener('message', onMsg);
        resolve();
      };
      chan.addEventListener('message', onMsg);
      chan.postMessage({ ...msg, type: 'pattern', seq });
    });
  }

  // Lado proyector: dibujar el patrón pedido y avisar cuando ya se pintó.
  if (MODE === 'output' && chan) {
    chan.addEventListener('message', async ({ data }) => {
      if (data.type === 'pattern') {
        document.body.classList.add('calibrating');
        const W = window.innerWidth, H = window.innerHeight;
        if (ui.pattern.width !== W || ui.pattern.height !== H) { ui.pattern.width = W; ui.pattern.height = H; }
        drawPattern(ui.pattern.getContext('2d'), W, H, data.axis, data.bit, data.inv, data.n);
        await nextPaint();
        chan.postMessage({ type: 'pattern-ok', seq: data.seq });
      } else if (data.type === 'pattern-end') {
        document.body.classList.remove('calibrating');
      }
    });
  }

  async function capture(W, H, [bitsX, nX], [bitsY, nY], settle, remote) {
    const ctx = ui.pattern.getContext('2d', { willReadFrequently: true });
    const frames = { x: [], y: [] };
    const total = 2 * (bitsX + bitsY);
    let done = 0;
    for (const [axis, bits, n] of [['x', bitsX, nX], ['y', bitsY, nY]]) {
      for (let bit = bits - 1; bit >= 0; bit--) {
        const pair = [];
        for (const inv of [false, true]) {
          if (abort) throw new Error('Calibración cancelada.');
          drawPattern(ctx, W, H, axis, bit, inv, n);   // local: lo usa el simulador
          if (remote) await showRemotePattern({ axis, bit, inv, n });
          else await nextPaint();
          await sleep(settle);
          await waitVideoFrames(2);
          pair.push(grab());
          document.title = `Calibrando… ${++done}/${total}`;
        }
        frames[axis].push(pair);   // de MSB a LSB
      }
    }
    return frames;
  }

  // ------------------------------------------------------------ decodificación
  function decode(frames, w, h, nX, nY, minContrast) {
    const N = w * h;
    const valid = new Uint8Array(N).fill(1);
    const idx = {};
    for (const axis of ['x', 'y']) {
      const g = new Int32Array(N);
      for (const [pos, neg] of frames[axis]) {
        for (let i = 0; i < N; i++) {
          const d = pos[i] - neg[i];
          if (d > -minContrast && d < minContrast) valid[i] = 0;
          g[i] = (g[i] << 1) | (d > 0 ? 1 : 0);
        }
      }
      for (let i = 0; i < N; i++) {   // Gray → binario
        let b = g[i];
        for (let s = b >> 1; s; s >>= 1) b ^= s;
        g[i] = b;
      }
      idx[axis] = g;
    }
    // Centroide en la cámara de cada celda del proyector.
    const su = new Float64Array(nX * nY), sv = new Float64Array(nX * nY), cnt = new Uint32Array(nX * nY);
    for (let y = 0, i = 0; y < h; y++)
      for (let x = 0; x < w; x++, i++) {
        if (!valid[i]) continue;
        const gx = idx.x[i], gy = idx.y[i];
        if (gx >= nX || gy >= nY) continue;
        const k = gy * nX + gx;
        su[k] += x + .5; sv[k] += y + .5; cnt[k]++;
      }
    return { su, sv, cnt, valid };
  }

  // ------------------------------------------------------------ planos (RANSAC)
  function largestComponent(cells, nX) {
    const byIdx = new Map(cells.map(c => [c.i, c]));
    const seen = new Set();
    let best = [];
    for (const c of cells) {
      if (seen.has(c.i)) continue;
      const comp = [], stack = [c];
      seen.add(c.i);
      while (stack.length) {
        const cur = stack.pop();
        comp.push(cur);
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            const gx = cur.gx + dx, gy = cur.gy + dy;
            if (gx < 0 || gx >= nX) continue;
            const nb = byIdx.get(gy * nX + gx);
            if (nb && !seen.has(nb.i)) { seen.add(nb.i); stack.push(nb); }
          }
      }
      if (comp.length > best.length) best = comp;
    }
    return best;
  }

  function findPlanes(pool, nX, nY, o) {
    const planes = [];
    let remaining = pool.slice();
    const grid = new Int32Array(nX * nY);
    const isIn = H => c => dist(applyH(H, c.p), c.c) < o.thr;
    let failures = 0;
    while (remaining.length >= o.minCells && planes.length < o.maxPlanes && failures < 3) {
      grid.fill(-1);
      remaining.forEach((c, j) => { grid[c.i] = j; });
      let best = null, bestN = 0, bestScore = 0;
      for (let it = 0; it < o.iters; it++) {
        const a = remaining[(Math.random() * remaining.length) | 0];
        const sample = [a];
        for (let t = 0; t < 60 && sample.length < 4; t++) {
          const gx = a.gx + Math.round((Math.random() * 2 - 1) * o.radius);
          const gy = a.gy + Math.round((Math.random() * 2 - 1) * o.radius);
          if (gx < 0 || gy < 0 || gx >= nX || gy >= nY) continue;
          const j = grid[gy * nX + gx];
          if (j >= 0 && !sample.includes(remaining[j])) sample.push(remaining[j]);
        }
        if (sample.length < 4) continue;
        // Evitar muestras casi colineales (en unidades de celda).
        const g = sample.map(s => [s.gx, s.gy]);
        if (Math.min(Math.abs(cross(g[0], g[1], g[2])), Math.abs(cross(g[0], g[1], g[3])),
                     Math.abs(cross(g[0], g[2], g[3])), Math.abs(cross(g[1], g[2], g[3]))) < 2) continue;
        const H = fitH(sample.map(s => s.p), sample.map(s => s.c));
        if (!H) continue;
        // MSAC: cada inlier suma más cuanto menor es su error, así entre dos
        // modelos con similar cantidad de puntos gana el que ajusta mejor (y
        // no uno "promedio" que agarra dos caras a medias).
        let n = 0, score = 0;
        const t2 = o.thr * o.thr;
        for (const c of remaining) {
          const e = dist(applyH(H, c.p), c.c);
          if (e < o.thr) { n++; score += 1 - (e * e) / t2; }
        }
        if (score > bestScore) { bestScore = score; bestN = n; best = H; }
      }
      if (!best || bestN < o.minCells) break;
      let inl = remaining.filter(isIn(best));
      for (let r = 0; r < 2; r++) {
        const H2 = fitH(inl.map(c => c.p), inl.map(c => c.c));
        if (!H2) break;
        best = H2; inl = remaining.filter(isIn(best));
      }
      const comp = largestComponent(inl, nX);
      if (comp.length < o.minCells) { failures++; continue; }
      failures = 0;
      planes.push({ H: best, cells: comp });
      const used = new Set(comp.map(c => c.i));
      remaining = remaining.filter(c => !used.has(c.i));
    }
    return planes;
  }

  // RANSAC es codicioso: el primer plano se queda con celdas vecinas que también
  // le "entran" cerca de las aristas. Acá cada celda va al plano con menor error
  // y se reajusta cada homografía (al estilo k-means), varias rondas.
  function refinePlanes(pool, planes, nX, o) {
    let cur = planes;
    for (let round = 0; round < 4; round++) {
      const buckets = cur.map(() => []);
      for (const c of pool) {
        let best = -1, bestE = o.thr * 1.5;
        cur.forEach((pl, j) => {
          const e = dist(applyH(pl.H, c.p), c.c);
          if (e < bestE) { bestE = e; best = j; }
        });
        if (best >= 0) buckets[best].push(c);
      }
      const next = [];
      buckets.forEach((cells, j) => {
        const comp = largestComponent(cells, nX);
        if (comp.length < o.minCells) return;
        const H = fitH(comp.map(c => c.p), comp.map(c => c.c)) || cur[j].H;
        next.push({ H, cells: comp });
      });
      cur = next;
    }
    return cur;
  }

  // RANSAC a veces parte una misma superficie (piso, pared) en varios planos;
  // un pedazo que no toca los bordes parecería una cara. Se unen los planos
  // cuyas homografías coinciden en sus celdas (mediana del desvío < maxR).
  function mergeCoplanar(planes, maxR) {
    const median = (A, B) => {
      const cells = [...A.cells, ...B.cells];
      const step = Math.max(1, Math.floor(cells.length / 400));
      const rs = [];
      for (let i = 0; i < cells.length; i += step) rs.push(dist(applyH(A.H, cells[i].p), applyH(B.H, cells[i].p)));
      rs.sort((a, b) => a - b);
      return rs[rs.length >> 1];
    };
    let cur = planes.slice();
    for (;;) {
      let best = null;
      for (let i = 0; i < cur.length; i++)
        for (let j = i + 1; j < cur.length; j++) {
          const m = median(cur[i], cur[j]);
          if (m < maxR && (!best || m < best.m)) best = { i, j, m };
        }
      if (!best) return cur;
      const cells = [...cur[best.i].cells, ...cur[best.j].cells];
      const H = fitH(cells.map(c => c.p), cells.map(c => c.c)) || cur[best.i].H;
      cur = cur.filter((_, k) => k !== best.i && k !== best.j).concat([{ H, cells }]);
    }
  }

  // ------------------------------------------------------------ flujo completo
  async function run() {
    if (running) return;
    running = true; abort = false;
    // Con ventana de proyector, los patrones se muestran allá y esta ventana
    // sigue mostrando la cámara y el progreso.
    const remote = !!outputSize;
    // Calibrar siempre en pantalla completa: las esquinas se guardan relativas
    // a la ventana, así que si después cambia de tamaño el mapeo se corre.
    if (!remote && !SIM && !document.fullscreenElement) {
      try {
        await document.documentElement.requestFullscreen();
        await sleep(700);   // dejar que la ventana termine de cambiar de tamaño
      } catch { /* sigue igual; se avisa al final */ }
    }
    const W = remote ? outputSize.w : window.innerWidth, H = remote ? outputSize.h : window.innerHeight;
    const stripe = +ui.stripe.value;
    // Celdas del tamaño de la franja; el Gray code admite cualquier cantidad.
    const nX = Math.max(8, Math.ceil(W / stripe)), nY = Math.max(8, Math.ceil(H / stripe));
    const bitsX = Math.ceil(Math.log2(nX)), bitsY = Math.ceil(Math.log2(nY));
    const cw = W / nX, ch = H / nY;
    if (SIM) { sim = makeSim(W, H); proc.width = sim.w; proc.height = sim.h; }
    ui.pattern.width = W; ui.pattern.height = H;
    const prevTitle = document.title;
    if (!remote) document.body.classList.add('calibrating');
    let frames;
    try {
      if (remote) setStatus('Proyectando patrones en la ventana del proyector… (Esc cancela)');
      frames = await capture(W, H, [bitsX, nX], [bitsY, nY], +ui.wait.value || 0, remote);
    } catch (err) {
      setStatus(err.message, true);
      return;
    } finally {
      if (remote) chan.postMessage({ type: 'pattern-end' });
      document.body.classList.remove('calibrating');
      document.title = prevTitle;
      running = false;
    }

    const cap = { frames, w: proc.width, h: proc.height, nX, nY, cw, ch, W, H };
    lastCap = cap;
    ui.diag.disabled = false;
    setStatus('Analizando la captura…');
    await sleep(30);   // dejar que se vea el mensaje antes del cálculo (~2 s)
    finish(cap, remote);
  }

  // Análisis de una captura (recién hecha o cargada de un diagnóstico).
  function finish(cap, remote) {
    const { W, H, cw, ch } = cap;
    const { seg, quads } = robustAnalysis(cap);
    if (seg.pool.length < 30) {
      setStatus(`Se decodificaron muy pocos puntos (${seg.pool.length}). ¿La cámara ve la proyección? Bajá la luz ambiente o aumentá la franja mínima.`, true);
      showDebug(cap, [], [], []);
      return;
    }
    const { planes, faces, background, pool } = seg;
    showDebug(cap, faces, background, quads);
    window.__calib = { quads: quads.filter(Boolean), planes: planes.length, faces: faces.length, points: pool.length, cell: [cw, ch], truth: sim?.truth,
                       debug: { seg, cap, quads, applyH, fitH, quadFromCells, buildQuads, segment, makeSideRefiner, robustAnalysis } };
    if (SIM) window.__calibTune = off => buildQuads(seg, cap, off).filter(Boolean);
    const found = quads.filter(Boolean);

    if (!found.length) {
      setStatus(`Solo encontré el fondo (${planes.length} plano(s) de pared/mesa), ningún objeto delante. ` +
        'La calibración detecta objetos físicos (p. ej. una caja) entre el proyector y la pared; ' +
        'sobre una pared lisa no hay caras que detectar: armá los paneles a mano. ' +
        'Si sí hay un objeto: acercá la cámara para que la proyección ocupe casi toda la imagen ' +
        'y separala más del proyector.', true);
      return;
    }
    if (ui.replace.checked) for (const s of [...state.surfaces]) removeSurface(s.id);
    const room = MAX_SURFACES - state.surfaces.length;
    // Los cuadriláteros están en px del proyector; addSurface espera px del viewport.
    found.slice(0, room).forEach((q, i) =>
      addSurface(q.map(([x, y]) => [x / W * vw(), y / H * vh()]), 'rosa', i * .04));
    setGrid(true);   // para comprobar el calce a simple vista
    const notFull = remote ? !outputSize.fullscreen : !SIM && !document.fullscreenElement;
    setStatus(`Listo: ${found.length} cara(s) detectada(s) a partir de ${pool.length} puntos ` +
      `(${background.length} plano(s) de fondo). Grilla activada para verificar: G para apagarla.` +
      (notFull ? ' Ojo: el proyector no estaba en pantalla completa; si la activás ahora el mapeo se corre.' : ''));
  }

  // ---- diagnóstico: guardar/cargar los cuadros capturados para analizarlos
  // fuera de línea. Formato: uint32 largo del encabezado JSON, el JSON, y los
  // cuadros en escala de grises (x: MSB→LSB, cada uno positivo+inverso; luego y).
  let lastCap = null;
  function exportDiag() {
    if (!lastCap) return;
    const { frames, w, h, nX, nY, cw, ch, W, H } = lastCap;
    const head = new TextEncoder().encode(JSON.stringify({
      v: 1, w, h, nX, nY, cw, ch, W, H, nx: frames.x.length, ny: frames.y.length,
      stripe: +ui.stripe.value, wait: +ui.wait.value, date: new Date().toISOString(),
    }));
    const parts = [new Uint32Array([head.length]), head];
    for (const axis of ['x', 'y']) for (const [pos, neg] of frames[axis]) parts.push(pos, neg);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }));
    a.download = 'calibracion-diagnostico.bin';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function parseDiag(buf) {
    const hl = new DataView(buf).getUint32(0, true);
    const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, hl)));
    const N = head.w * head.h;
    let off = 4 + hl;
    const take = () => { const a = new Uint8Array(buf, off, N); off += N; return a; };
    const frames = { x: [], y: [] };
    for (let i = 0; i < head.nx; i++) frames.x.push([take(), take()]);
    for (let i = 0; i < head.ny; i++) frames.y.push([take(), take()]);
    return { ...head, frames };
  }
  // Para depurar: __calibLoadDiag('archivo.bin') analiza una captura guardada.
  window.__calibLoadDiag = async url => {
    const cap = parseDiag(await (await fetch(url)).arrayBuffer());
    lastCap = cap;
    ui.preview.hidden = false;
    finish(cap, false);
    return { w: cap.w, h: cap.h, nX: cap.nX, nY: cap.nY, W: cap.W, H: cap.H, calib: window.__calib };
  };
  window.__calibReanalyze = () => lastCap && finish(lastCap, false);

  // RANSAC es aleatorio: se analiza varias veces la misma captura y se queda
  // con el resultado "medoide" (el que más se parece a los demás). Mientras la
  // mayoría de las corridas salga bien, el resultado es estable.
  function robustAnalysis(cap, trials = 7) {
    const runs = [];
    for (let k = 0; k < trials; k++) {
      const seg = segment(cap);
      if (seg.pool.length < 30) return { seg, quads: [] };
      runs.push({ seg, quads: buildQuads(seg, cap, EDGE_OFFSET) });
    }
    const qd = (a, b) => a.reduce((s, p) => s + Math.min(...b.map(q => dist(p, q))), 0) / 4;
    const setDist = (A, B) => {
      const a = A.filter(Boolean), b = B.filter(Boolean);
      if (!a.length || !b.length) return a.length === b.length ? 0 : 1e4;
      const one = (X, Y) => X.reduce((s, q) => s + Math.min(...Y.map(r => qd(q, r))), 0);
      return one(a, b) + one(b, a) + 500 * Math.abs(a.length - b.length);
    };
    let best = runs[0], bestCost = Infinity;
    for (const r of runs) {
      const cost = runs.reduce((s, o) => s + setDist(r.quads, o.quads), 0);
      if (cost < bestCost) { bestCost = cost; best = r; }
    }
    return best;
  }

  // Correspondencias → planos → caras / fondo.
  function segment(cap) {
    const { frames, w, h, nX, nY, cw, ch } = cap;
    const { su, sv, cnt } = decode(frames, w, h, nX, nY, 10);
    const pool = [];
    for (let k = 0; k < nX * nY; k++) {
      if (cnt[k] < 2) continue;
      const gx = k % nX, gy = (k / nX) | 0;
      pool.push({ i: k, gx, gy, p: [(gx + .5) * cw, (gy + .5) * ch], c: [su[k] / cnt[k], sv[k] / cnt[k]] });
    }
    if (pool.length < 30) return { pool, planes: [], faces: [], background: [] };
    const opts = { thr: 2 * w / 640, minCells: 20, maxPlanes: 10, iters: 700, radius: 3 };
    const planes = mergeCoplanar(refinePlanes(pool, findPlanes(pool, nX, nY, opts), nX, opts), .75 * opts.thr);
    // Fondo: toca 2+ bordes de la proyección o es enorme.
    const faces = [], background = [];
    for (const pl of planes) {
      const sides = new Set();
      for (const c of pl.cells) {
        if (c.gx === 0) sides.add('l');
        if (c.gy === 0) sides.add('t');
        if (c.gx === nX - 1) sides.add('r');
        if (c.gy === nY - 1) sides.add('b');
      }
      // Fondo: toca el borde de la proyección o es enorme. (Un objeto se pone
      // dentro de la zona proyectada, no cortado por el borde.)
      const isBg = sides.size >= 1 || pl.cells.length > .35 * pool.length;
      (isBg && ui.bg.checked ? background : faces).push(pl);
    }
    return { pool, planes, faces, background };
  }

  // Un cuadrilátero por cara (null si no se pudo), con vértices soldados.
  function buildQuads(seg, cap, edgeOffset) {
    const all = [...seg.faces, ...seg.background];
    const thr = .6 * cap.w / 640;   // px de cámara
    const quads = seg.faces.map(pl => quadFromCells(pl.cells, cap.cw, cap.ch, edgeOffset,
      exactEdges ? makeSideRefiner(pl.H, all.filter(o => o !== pl).map(o => o.H), cap.cw, cap.ch, thr) : null));
    // Una cara real comparte al menos una arista exacta con otro plano (apoya
    // en el piso, toca otra cara). Manchas sueltas sin ninguna se descartan.
    quads.forEach((q, i) => { if (q && exactEdges && !q.exactSides) quads[i] = null; });
    const ok = quads.filter(Boolean);
    weld(ok, 2.5 * Math.max(cap.cw, cap.ch));   // hasta 2,5 celdas: una cara partida deja la esquina algo corrida
    return quads;
  }

  // Imagen de la cámara + puntos coloreados por plano + caras detectadas.
  function showDebug(cap, faces, background, quads) {
    const { frames, w, h } = cap;
    const [pos, neg] = frames.x[0];
    const avg = new Uint8Array(pos.length);
    for (let i = 0; i < avg.length; i++) avg[i] = (pos[i] + neg[i]) >> 1;
    ui.preview.hidden = false;
    const ctx = drawGray(avg, w, h);
    const colors = ['#ff4d8d', '#3ddc84', '#4d9fff', '#ffc400', '#c77dff', '#00e5ff', '#ff8a3d', '#a0ff3d'];
    const r = Math.max(1.5, w / 400);
    ctx.fillStyle = 'rgba(160,160,190,.5)';
    for (const pl of background) for (const c of pl.cells) ctx.fillRect(c.c[0] - r / 2, c.c[1] - r / 2, r, r);
    faces.forEach((pl, i) => {
      ctx.fillStyle = colors[i % colors.length];
      for (const c of pl.cells) ctx.fillRect(c.c[0] - r / 2, c.c[1] - r / 2, r, r);
    });
    // Contorno de cada cara llevado a la imagen de la cámara con su homografía.
    ctx.lineWidth = Math.max(1, w / 320);
    faces.forEach((pl, i) => {
      if (!quads[i]) return;
      ctx.strokeStyle = colors[i % colors.length];
      ctx.beginPath();
      quads[i].map(p => applyH(pl.H, p)).forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath(); ctx.stroke();
    });
  }

  // ------------------------------------------------------------ simulador
  // Cámara virtual de 640×360 mirando una pared con un cubo delante, desde un
  // costado (paralaje horizontal proporcional a la cercanía de cada vértice).
  function makeSim(W, H) {
    const w = 640, h = 360;
    const wallP = [[0, 0], [W, 0], [W, H], [0, H]];
    const wallC = [[70, 28], [600, 46], [586, 334], [80, 348]];
    const Hwall = fitH(wallP, wallC);
    const cx = W * .55, cy = H * .5, v = Math.min(W, H) * .22, k = .866 * v;
    const P = {
      C: [cx, cy], T: [cx, cy - v], B: [cx, cy + v],
      UL: [cx - k, cy - v / 2], UR: [cx + k, cy - v / 2],
      LL: [cx - k, cy + v / 2], LR: [cx + k, cy + v / 2],
    };
    const disp = { C: 24, UL: 16, UR: 16, B: 16, T: 8, LL: 8, LR: 8 };   // px de cámara
    const cam = key => { const [x, y] = applyH(Hwall, P[key]); return [x + disp[key], y]; };
    const faceKeys = [['UL', 'T', 'UR', 'C'], ['UL', 'C', 'B', 'LL'], ['C', 'UR', 'LR', 'B']];
    const faces = faceKeys.map((ks, i) => {
      const pq = ks.map(key => P[key]), cq = ks.map(cam);
      return { pq, cq, c2p: fitH(cq, pq), refl: [.92, .85, .7][i] };
    });
    const wallC2P = fitH(wallC, wallP);
    const lookup = new Int32Array(w * h).fill(-1);
    const refl = new Float32Array(w * h);
    for (let y = 0, i = 0; y < h; y++)
      for (let x = 0; x < w; x++, i++) {
        const q = [x + .5, y + .5];
        const f = faces.find(f => pointInConvex(f.cq, q));
        let p, r;
        if (f) { p = applyH(f.c2p, q); r = f.refl; }
        else {
          p = applyH(wallC2P, q); r = .6;
          if (faces.some(f => pointInConvex(f.pq, p))) continue;   // sombra del cubo
        }
        if (p[0] < 0 || p[1] < 0 || p[0] >= W || p[1] >= H) continue;
        lookup[i] = Math.floor(p[1]) * W + Math.floor(p[0]);
        refl[i] = r;
      }
    const shade = (i, val) => {
      const base = lookup[i] < 0 ? 12 : 12 + refl[i] * val * .85;
      return Math.max(0, Math.min(255, base + (Math.random() - .5) * 12));
    };
    return {
      w, h,
      truth: faces.map(f => f.pq),
      render(canvas) {
        const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data;
        const out = new Uint8Array(w * h);
        for (let i = 0; i < out.length; i++) out[i] = shade(i, lookup[i] < 0 ? 0 : d[lookup[i] * 4]);
        return out;
      },
      renderUniform(val) {
        const out = new Uint8Array(w * h);
        for (let i = 0; i < out.length; i++) out[i] = shade(i, val);
        return out;
      },
    };
  }

  // ------------------------------------------------------------ eventos
  if (SIM) {
    ui.camSelect.replaceChildren(new Option('Cámara simulada', 'sim'));
    ui.camBtn.textContent = 'Activar cámara simulada';
  } else if (!navigator.mediaDevices?.getUserMedia) {
    setStatus('Este navegador no da acceso a la cámara (abrí la página desde http://localhost).', true);
    ui.camBtn.disabled = true;
  }
  ui.camBtn.onclick = () => { ui.camBtn.blur(); startCamera(); };
  ui.camSelect.onchange = () => { if (stream) startCamera(); };
  ui.runBtn.onclick = () => { ui.runBtn.blur(); run(); };
  ui.diag.onclick = () => { ui.diag.blur(); exportDiag(); };
  window.addEventListener('keydown', e => { if (e.key === 'Escape' && running) abort = true; });
})();
