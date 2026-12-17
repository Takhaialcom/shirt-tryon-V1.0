// Anchor calibration tool: load a product photo, drag 6 anchors, save to this device or export for the repo.
const $ = (id) => document.getElementById(id);
const cv = $('cv'), ctx = cv.getContext('2d');
const COLORS = { shoulderL: '#2ecc71', shoulderR: '#2ecc71', sleeveL: '#3fa9f5', sleeveR: '#3fa9f5', hipL: '#e9c46a', hipR: '#e9c46a',
  neckL: '#ff5fa2', neckR: '#ff5fa2', neck: '#ff5fa2' };
const WRAP = { ghost: 0, flat: 0.3 }; // cylindrical wrap per photo type
const MAX_SIDE = 900;

let img = null;          // processed canvas
let anchors = null;      // normalized
let drag = null;

function removeWhiteBg(c) {
  const g = c.getContext('2d'), { width: w, height: h } = c;
  const id = g.getImageData(0, 0, w, h), d = id.data;
  const near = (i) => d[i + 3] > 0 && d[i] > 224 && d[i + 1] > 224 && d[i + 2] > 224;
  const seen = new Uint8Array(w * h), stack = [];
  for (let x = 0; x < w; x++) stack.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) stack.push(y * w, y * w + w - 1);
  while (stack.length) {
    const p = stack.pop(); if (seen[p]) continue; seen[p] = 1;
    if (!near(p * 4)) continue;
    d[p * 4 + 3] = 0;
    const x = p % w, y = (p / w) | 0;
    if (x > 0) stack.push(p - 1); if (x < w - 1) stack.push(p + 1);
    if (y > 0) stack.push(p - w); if (y < h - 1) stack.push(p + w);
  }
  // De-fringe: soften light anti-aliased pixels that border the removed background
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x, i = p * 4;
    if (d[i + 3] === 0) continue;
    if (d[i - 1] && d[i + 7] && d[i - w * 4 + 3] && d[i + w * 4 + 3]) continue; // all neighbours opaque
    const m = Math.min(d[i], d[i + 1], d[i + 2]);
    if (m > 165) d[i + 3] = Math.min(d[i + 3], Math.max(0, (255 - m) * 3));
  }
  g.putImageData(id, 0, 0);
}

function bbox(c) {
  const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
  let x0 = c.width, y0 = c.height, x1 = 0, y1 = 0;
  for (let y = 0; y < c.height; y += 2) for (let x = 0; x < c.width; x += 2) {
    if (d[(y * c.width + x) * 4 + 3] > 20) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  }
  return x1 > x0 ? [x0 / c.width, y0 / c.height, x1 / c.width, y1 / c.height] : [0, 0, 1, 1];
}

function guessAnchors(c) {
  const [x0, y0, x1, y1] = bbox(c), w = x1 - x0, h = y1 - y0;
  return {
    shoulderL: [x0 + w * 0.22, y0 + h * 0.07], shoulderR: [x1 - w * 0.22, y0 + h * 0.07],
    sleeveL: [x0 + w * 0.10, y0 + h * 0.38], sleeveR: [x1 - w * 0.10, y0 + h * 0.38],
    hipL: [x0 + w * 0.21, y1 - h * 0.07], hipR: [x1 - w * 0.21, y1 - h * 0.07],
    neckL: [x0 + w * 0.41, y0 + h * 0.015], neckR: [x1 - w * 0.41, y0 + h * 0.015], neck: [x0 + w * 0.5, y0 + h * 0.07],
  };
}

async function loadFile(file) {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas'); c.width = Math.round(bmp.width * s); c.height = Math.round(bmp.height * s);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  if ($('rmbg').checked) removeWhiteBg(c);
  img = c; anchors = guessAnchors(c);
  cv.width = c.width; cv.height = c.height;
  $('name').value = file.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ');
  draw();
}

function draw() {
  ctx.clearRect(0, 0, cv.width, cv.height);
  if (!img) { ctx.fillStyle = '#666'; ctx.font = '18px system-ui'; ctx.fillText('Load a product photo →', 20, 40); return; }
  ctx.drawImage(img, 0, 0);
  const P = (k) => [anchors[k][0] * cv.width, anchors[k][1] * cv.height];
  const line = (a, b, c, dash = []) => { ctx.setLineDash(dash); ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke(); ctx.setLineDash([]); };
  line(P('shoulderL'), P('shoulderR'), '#2ecc71'); line(P('hipL'), P('hipR'), '#e9c46a');
  line(P('shoulderL'), P('hipL'), '#fff', [6, 4]); line(P('shoulderR'), P('hipR'), '#fff', [6, 4]);
  line(P('shoulderL'), P('sleeveL'), '#3fa9f5'); line(P('shoulderR'), P('sleeveR'), '#3fa9f5');
  // neckline preview: the area inside this U shows the real neck in the try-on
  { const L = P('neckL'), R = P('neckR'), C = P('neck'), m = [(L[0] + R[0]) / 2, (L[1] + R[1]) / 2];
    const rx = Math.hypot(R[0] - L[0], R[1] - L[1]) / 2, ry = Math.max(2, C[1] - m[1]), ang = Math.atan2(R[1] - L[1], R[0] - L[0]);
    ctx.save(); ctx.translate(m[0], m[1]); ctx.rotate(ang);
    ctx.beginPath(); ctx.moveTo(-rx, -rx * 0.8); ctx.lineTo(-rx, 0); ctx.ellipse(0, 0, rx, ry, 0, Math.PI, 0, true); ctx.lineTo(rx, -rx * 0.8);
    ctx.fillStyle = 'rgba(255,95,162,0.25)'; ctx.fill(); ctx.strokeStyle = '#ff5fa2'; ctx.setLineDash([4, 3]); ctx.stroke(); ctx.setLineDash([]); ctx.restore(); }
  // armpit line
  const v = +$('pit').value, lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  line(lerp(P('shoulderL'), P('hipL'), v), lerp(P('shoulderR'), P('hipR'), v), '#ff6b6b', [4, 4]);
  for (const k in anchors) {
    const [x, y] = P(k);
    ctx.fillStyle = COLORS[k]; ctx.strokeStyle = '#000'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(x, y, 9, 0, 7); ctx.fill(); ctx.stroke();
  }
  $('o_pit').textContent = v.toFixed(2);
  $('json').textContent = JSON.stringify(entry('garments/' + slug() + '.png'), null, 1);
}

const slug = () => ($('name').value || 'shirt').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'shirt';
const round = (a) => a.map(v => Math.round(v * 10000) / 10000);
const entry = (image) => ({
  id: slug(), name: $('name').value || 'Shirt', image,
  anchors: Object.fromEntries(Object.entries(anchors).map(([k, v]) => [k, round(v)])),
  armpit: +$('pit').value,
  wrap: WRAP[$('ptype').value] ?? 0,
  photoType: $('ptype').value,
});

function toCanvasPt(e) {
  const r = cv.getBoundingClientRect();
  return [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
}
cv.addEventListener('pointerdown', (e) => {
  if (!anchors) return;
  const p = toCanvasPt(e), r = cv.getBoundingClientRect();
  let best = null, bd = 1e9;
  for (const k in anchors) {
    const d = Math.hypot((anchors[k][0] - p[0]) * r.width, (anchors[k][1] - p[1]) * r.height);
    if (d < bd) { bd = d; best = k; }
  }
  if (bd < 40) { drag = best; cv.setPointerCapture(e.pointerId); }
});
cv.addEventListener('pointermove', (e) => { if (!drag) return; const p = toCanvasPt(e); anchors[drag] = [Math.min(1, Math.max(0, p[0])), Math.min(1, Math.max(0, p[1]))]; draw(); });
cv.addEventListener('pointerup', () => (drag = null));

$('file').onchange = (e) => e.target.files[0] && loadFile(e.target.files[0]);
$('rmbg').onchange = () => $('file').files[0] && loadFile($('file').files[0]);
$('pit').oninput = draw; $('name').oninput = draw; $('ptype').onchange = draw;

$('save').onclick = () => {
  if (!img) return alert('Load a photo first.');
  const e = entry(img.toDataURL('image/png'));
  e.id = 'custom-' + e.id;
  try {
    const list = JSON.parse(localStorage.getItem('tryon.customGarments') || '[]').filter(g => g.id !== e.id);
    list.push(e);
    localStorage.setItem('tryon.customGarments', JSON.stringify(list));
    location.href = 'index.html?garment=' + encodeURIComponent(e.id);
  } catch (err) {
    alert('Could not save on this device (storage full or blocked). Use "Download" and add it to the repo instead.');
  }
};

$('export').onclick = () => {
  if (!img) return alert('Load a photo first.');
  img.toBlob((b) => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(b); a.download = slug() + '.png'; a.click();
    const j = new Blob([JSON.stringify(entry('garments/' + slug() + '.png'), null, 2)], { type: 'application/json' });
    const a2 = document.createElement('a'); a2.href = URL.createObjectURL(j); a2.download = slug() + '.json'; a2.click();
  }, 'image/png');
};

$('clear').onclick = () => { try { localStorage.removeItem('tryon.customGarments'); alert('Removed.'); } catch { /* ignore */ } };

draw();
