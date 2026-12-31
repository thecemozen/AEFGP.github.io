import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { FBXLoader } from './vendor/FBXLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';
import { CATEGORIES, PROCESS_SCHEMA, SLOT_COLORS, SLOT_COUNT, OLD_START_GCODE, START_GCODE, START_GCODE_V2, START_GCODE_NO_CFS, OLD_CHANGE_GCODE, CHANGE_GCODE } from './presets.js';
import { load3MF } from './threemf.js';
import { writeProject, readProject } from './project3mf.js';
import { repairMesh, repairSummary } from './meshrepair.js';
import { K1MAX_BED_STL_B64, K1MAX_BED_TEXTURE_SVG } from './bed-model.js';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'k1max-slicer-v2';
const bridge = window.AndroidBridge || null;
const clone = (o) => JSON.parse(JSON.stringify(o));

// Kalıcı depo: Android uygulamasında SharedPreferences (WebView'in yerel deposu file:// sayfada güvenilir değil),
// tarayıcıda localStorage.
const store = {
  get(k) {
    try { if (bridge && bridge.storeGet) { const v = bridge.storeGet(k); if (v !== null && v !== undefined) return v; } } catch (e) { /* yok */ }
    try { return localStorage.getItem(k); } catch (e) { return null; }
  },
  set(k, v) {
    let ok = false;
    try { if (bridge && bridge.storeSet) { bridge.storeSet(k, v); ok = true; } } catch (e) { /* yok */ }
    try { localStorage.setItem(k, v); ok = true; } catch (e) { if (!ok) throw e; }
  },
  remove(k) {
    try { if (bridge && bridge.storeRemove) bridge.storeRemove(k); } catch (e) { /* yok */ }
    try { localStorage.removeItem(k); } catch (e) { /* yok */ }
  },
};
// Büyük metni (G-code) Android'e parça parça aktar; geçici dosyanın kimliğini döndürür
function toBlob(text, id) {
  id = id || 'gcode';
  if (!bridge.blobBegin(id)) throw new Error('geçici dosya oluşturulamadı');
  const CH = 512 * 1024;
  for (let i = 0; i < text.length; i += CH) if (!bridge.blobAppend(id, text.slice(i, i + CH))) throw new Error('geçici dosyaya yazılamadı');
  return id;
}

// ================================================================= durum ve profiller
const APP_VERSION = '2.48';
const DEVICE_KEYS = ['hostIp', 'hostPort', 'apiKey', 'startLineInfo'];
const FAST_PRESET = 'Hızlı baskı (uyarlanabilir 0.10–0.28)';
let state = null;
state = loadState();
saveState();
let viewRadius = 480;
let result = null;

function presetValues(cat, name) {
  const C = CATEGORIES[cat];
  const user = state && state.user && state.user[cat] && state.user[cat][name];
  if (user) return Object.assign(clone(C.base), clone(user));
  return Object.assign(clone(C.base), clone(C.presets[name] || C.presets[C.def] || {}));
}
function presetNames(cat) {
  return { sys: Object.keys(CATEGORIES[cat].presets), user: Object.keys((state.user && state.user[cat]) || {}) };
}
function presetExists(cat, name) { return !!(CATEGORIES[cat].presets[name] || (state.user[cat] || {})[name]); }

function defaultState() {
  const s = { user: { printer: {}, filament: {}, process: {} }, cat: 'process', filSlot: 0, sec: 'Kalite', advanced: false, colorBy: 'type' };
  s.printer = { name: CATEGORIES.printer.def, values: null };
  s.process = { name: CATEGORIES.process.def, values: null };
  s.slots = [];
  for (let i = 0; i < SLOT_COUNT; i++) s.slots.push({ name: 'Genel PLA', color: SLOT_COLORS[i], values: null });
  return s;
}
function loadState() {
  let s = defaultState();
  try {
    const raw = store.get(STORE_KEY);
    if (raw) {
      const st = JSON.parse(raw);
      if (st && st.printer && st.process && Array.isArray(st.slots)) s = Object.assign(s, st);
    }
  } catch (e) { /* depolama yok */ }
  state = s; // presetValues state.user'ı okur
  const fix = (cat, w) => {
    if (!presetExists(cat, w.name)) w.name = CATEGORIES[cat].def;
    w.values = Object.assign(presetValues(cat, w.name), w.values || {});
  };
  fix('printer', s.printer); fix('process', s.process);
  while (s.slots.length < SLOT_COUNT) s.slots.push({ name: 'Genel PLA', color: SLOT_COLORS[s.slots.length], values: null });
  s.slots.forEach(sl => fix('filament', sl));
  // eski sürümlerden kalan ayarları düzelt (bir kez)
  const noCfs = /CFS yok/.test(s.printer.name);
  if ((s.migr || 0) < 1) {
    if (s.printer.values.startGcode === OLD_START_GCODE) s.printer.values.startGcode = noCfs ? START_GCODE_NO_CFS : START_GCODE; // gereksiz nozul ısıtma döngüsü
    s.slots.forEach(sl => { // yan fan hiç çalışmıyordu: sistem profillerinde yeni varsayılan
      const pre = CATEGORIES.filament.presets[sl.name];
      if (pre && pre.auxFan > 0 && !(sl.values.auxFan > 0)) sl.values.auxFan = pre.auxFan;
    });
    s.migr = 1;
  }
  if (s.migr < 2) { // Creality'nin resmi CFS G-code'u (ilk yuva seçimi, kesme konumu) ve kulede yıkama
    const pv = s.printer.values;
    if (!noCfs && pv.startGcode === START_GCODE_V2) pv.startGcode = START_GCODE;
    if (pv.changeFilamentGcode === OLD_CHANGE_GCODE) { pv.changeFilamentGcode = CHANGE_GCODE; if (pv.toolChangeLift === 2) pv.toolChangeLift = 0.4; }
    if (s.process.values.flushTarget === 'chute') s.process.values.flushTarget = 'tower';
    s.migr = 2;
  }
  if (s.migr < 3) { // K1 Max resmi profilinde nesne etiketleri açık (iptal-et ve KAMP çizgisi için)
    if (s.printer.values.labelObjects === false) s.printer.values.labelObjects = true;
    s.migr = 3;
  }
  if (!s.flush || !Array.isArray(s.flush.m)) s.flush = { on: true, auto: true, mult: 1, m: null };
  if (s.flush.auto || !s.flush.m) s.flush.m = autoFlush(s.slots);
  return s;
}
// ---------------- yıkama hacimleri (renk değişimi): yuva çifti başına mm³
// Otomatik: koyudan açığa geçiş en çok, benzer renkler en az temizleme ister (Orca/Bambu yaklaşımına benzer)
function colorLab(hex) {
  const n = parseInt(String(hex || '#ffffff').replace('#', ''), 16);
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  const r = lin((n >> 16) & 255), g = lin((n >> 8) & 255), b = lin(n & 255);
  const X = (0.4124 * r + 0.3576 * g + 0.1805 * b) / 0.95047, Y = 0.2126 * r + 0.7152 * g + 0.0722 * b, Z = (0.0193 * r + 0.1192 * g + 0.9505 * b) / 1.08883;
  const f = (t) => t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116;
  return [116 * f(Y) - 16, 500 * (f(X) - f(Y)), 200 * (f(Y) - f(Z))];
}
function flushVolume(fromHex, toHex) {
  const a = colorLab(fromHex), b = colorLab(toHex);
  const dE = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  if (dE < 2) return 100;
  const lighter = Math.max(0, b[0] - a[0]) / 100; // açığa geçiş: eski renk kolay görünür
  return Math.round(Math.min(800, 120 + 380 * lighter + 180 * Math.min(1, dE / 100)) / 5) * 5;
}
function autoFlush(slots) { return slots.map(a => slots.map(b => (a === b ? 0 : flushVolume(a.color, b.color)))); }
function renderFlushHint() {
  const F = state.flush, used = [...new Set(parts.map(p => p.slot))];
  if (!F.on) { $('flushHint').textContent = `Kapalı: sabit ${state.process.values.purgeVolume} mm³`; return; }
  const vals = []; F.m.forEach((row, i) => row.forEach((v, j) => { if (i !== j && (used.length < 2 || (used.includes(i) && used.includes(j)))) vals.push(v * F.mult); }));
  const where = state.process.values.flushTarget === 'tower' ? ' · kuleye' : ' · atık kanalına';
  $('flushHint').textContent = vals.length ? `${Math.round(Math.min(...vals))}–${Math.round(Math.max(...vals))} mm³${F.mult !== 1 ? ' (×' + F.mult + ')' : ''}${F.auto ? ' · otomatik' : ''}${where}` : '';
}
function saveState() {
  try { store.set(STORE_KEY, JSON.stringify(state)); } catch (e) { /* yok say */ }
}
function working(cat) { return cat === 'filament' ? state.slots[state.filSlot] : state[cat]; }
function isModified(cat, w) {
  w = w || working(cat);
  const p = presetValues(cat, w.name);
  // cihaza özgü (bağlantı, yazıcıdan okunan) değerler profili "değiştirilmiş" saymaz
  return Object.keys(CATEGORIES[cat].base).some(k => !DEVICE_KEYS.includes(k) && !same(p[k], w.values[k]));
}
function same(a, b) {
  if ((a === null || a === undefined || a === '') && (b === null || b === undefined || b === '')) return true;
  return String(a) === String(b);
}
function loadPreset(cat, name, w) {
  w = w || working(cat);
  w.name = name;
  w.values = presetValues(cat, name);
  saveState();
}

// ================================================================= ayarlar ekranı
function fillPresetSelect(sel, cat, cur) {
  const { sys, user } = presetNames(cat);
  sel.innerHTML = '';
  const g1 = document.createElement('optgroup'); g1.label = 'Hazır profiller';
  sys.forEach(n => { const o = document.createElement('option'); o.value = n; o.textContent = n; g1.appendChild(o); });
  sel.appendChild(g1);
  if (user.length) {
    const g2 = document.createElement('optgroup'); g2.label = 'Kendi profillerim';
    user.forEach(n => { const o = document.createElement('option'); o.value = n; o.textContent = '★ ' + n; g2.appendChild(o); });
    sel.appendChild(g2);
  }
  sel.value = cur;
}

function renderSettings() {
  const cat = state.cat;
  const C = CATEGORIES[cat];
  const w = working(cat);
  document.querySelectorAll('#cats button').forEach(b => b.classList.toggle('on', b.dataset.cat === cat));
  $('bedCard').hidden = cat !== 'printer';
  const fs = $('filSlots');
  fs.innerHTML = '';
  if (cat === 'filament') {
    state.slots.forEach((sl, i) => {
      const b = document.createElement('button');
      b.className = i === state.filSlot ? 'on' : '';
      b.innerHTML = `<span class="sw" style="background:${sl.color}"></span>Yuva ${i + 1}`;
      b.title = sl.name;
      b.onclick = () => { state.filSlot = i; saveState(); renderSettings(); };
      fs.appendChild(b);
    });
  }
  fillPresetSelect($('presetSel'), cat, w.name);
  const mod = isModified(cat, w);
  $('modBadge').hidden = !mod;
  $('pDelete').disabled = !(state.user[cat] || {})[w.name];
  $('pReset').disabled = !mod;
  $('advanced').checked = !!state.advanced;

  const q = $('search').value.trim().toLocaleLowerCase('tr');
  const secs = [...new Set(C.schema.map(g => g.sec).filter(Boolean))];
  const sc = $('secChips');
  sc.innerHTML = '';
  if (secs.length && !q) {
    if (!secs.includes(state.sec)) state.sec = secs[0];
    secs.forEach(s => {
      const b = document.createElement('button');
      b.textContent = s; b.className = s === state.sec ? 'on' : '';
      b.onclick = () => { state.sec = s; saveState(); renderSettings(); };
      sc.appendChild(b);
    });
  }
  const preset = presetValues(cat, w.name);
  const body = $('settingsBody');
  body.innerHTML = '';
  let shown = 0;
  C.schema.forEach(g => {
    if (secs.length && !q && g.sec !== state.sec) return;
    if (g.adv && !state.advanced && !q) return;
    const items = g.items.filter(it => {
      if (q) return (it.l + ' ' + (it.tip || '') + ' ' + g.g).toLocaleLowerCase('tr').includes(q);
      return state.advanced || !it.adv;
    });
    if (!items.length) return;
    const d = document.createElement('details');
    d.className = 'card'; d.open = true;
    const sm = document.createElement('summary'); sm.textContent = g.g; d.appendChild(sm);
    items.forEach(it => { d.appendChild(settingRow(cat, w, it, preset)); shown++; });
    body.appendChild(d);
  });
  if (!shown) body.innerHTML = '<p class="hint">Eşleşen ayar yok.</p>';
}

function settingRow(cat, w, it, preset) {
  const wrap = document.createElement('div');
  const row = document.createElement('div');
  row.className = 'row';
  const lab = document.createElement('span');
  lab.className = 'lbl';
  lab.textContent = it.l;
  let tipEl = null;
  if (it.tip) {
    const qb = document.createElement('button');
    qb.className = 'q'; qb.type = 'button'; qb.textContent = '?';
    qb.onclick = () => { tipEl.hidden = !tipEl.hidden; };
    lab.appendChild(qb);
    tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.textContent = it.tip; tipEl.hidden = true;
  }
  row.appendChild(lab);
  const v = w.values[it.k];
  let input;
  const markMod = () => input.classList.toggle('mod', !same(preset[it.k], w.values[it.k]));
  const commit = (val) => { w.values[it.k] = val; markMod(); settingsChanged(cat); };
  if (it.t === 'g') {
    wrap.appendChild(row);
    input = document.createElement('textarea');
    input.value = v || '';
    input.onchange = () => commit(input.value);
    wrap.appendChild(input);
    if (tipEl) wrap.appendChild(tipEl);
    markMod();
    return wrap;
  }
  if (it.t === 'b') {
    input = document.createElement('input'); input.type = 'checkbox'; input.className = 'toggle'; input.checked = !!v;
    input.onchange = () => commit(input.checked);
    row.appendChild(input);
  } else if (it.t === 's') {
    input = document.createElement('select');
    Object.entries(it.o).forEach(([val, t]) => { const o = document.createElement('option'); o.value = val; o.textContent = t; input.appendChild(o); });
    input.value = String(v);
    input.onchange = () => commit(typeof CATEGORIES[cat].base[it.k] === 'number' ? +input.value : input.value);
    row.appendChild(input);
  } else if (it.t === 'x') {
    input = document.createElement('input'); input.type = 'text'; input.className = 'txt'; input.value = v ?? '';
    input.onchange = () => commit(input.value.trim());
    row.appendChild(input);
  } else { // n, on
    const box = document.createElement('span'); box.className = 'inp';
    input = document.createElement('input'); input.type = 'number';
    input.step = it.s; input.min = it.min; input.max = it.max;
    input.value = (v === null || v === undefined) ? '' : v;
    if (it.t === 'on') input.placeholder = cat === 'filament' ? 'yazıcı' : 'varsay.';
    input.onchange = () => {
      if (it.t === 'on' && input.value === '') { commit(null); return; }
      let x = parseFloat(input.value);
      if (isNaN(x)) x = (v === null || v === undefined) ? it.min : v;
      x = Math.min(it.max, Math.max(it.min, x));
      input.value = x; commit(x);
    };
    box.appendChild(input);
    if (it.u) { const em = document.createElement('em'); em.textContent = it.u; box.appendChild(em); }
    row.appendChild(box);
  }
  wrap.appendChild(row);
  if (tipEl) wrap.appendChild(tipEl);
  markMod();
  return wrap;
}

function settingsChanged(cat) {
  saveState();
  $('modBadge').hidden = !isModified(cat);
  $('pReset').disabled = !isModified(cat);
  if (cat === 'printer') { syncDeviceFields(); buildBed(); placeAll(); if (result) { showStartLine(); buildLegend(); } }
  renderQuick();
  invalidate();
  scheduleAnalysis();
}
function invalidate() {
  if (result) $('stats').innerHTML = '<span>Ayarlar değişti — güncel G-code için tekrar <b>Dilimle</b>.</span>';
}

$('cats').addEventListener('click', e => { const b = e.target.closest('button'); if (!b) return; state.cat = b.dataset.cat; $('search').value = ''; saveState(); renderSettings(); });
$('search').addEventListener('input', renderSettings);
$('advanced').addEventListener('change', () => { state.advanced = $('advanced').checked; saveState(); renderSettings(); });
$('presetSel').addEventListener('change', async () => {
  const cat = state.cat, name = $('presetSel').value, w = working(cat);
  if (isModified(cat) && !(await confirmDlg('Kaydedilmemiş değişiklikler', `"${w.name}" profilindeki değişiklikler kaybolacak.`, 'Profili değiştir'))) {
    $('presetSel').value = w.name; return;
  }
  loadPreset(cat, name); renderSettings(); renderQuick(); invalidate();
  if (cat === 'printer') { syncDeviceFields(); buildBed(); placeAll(); }
});
$('pSave').addEventListener('click', async () => {
  const cat = state.cat, w = working(cat);
  if ((state.user[cat] || {})[w.name]) {
    state.user[cat][w.name] = clone(w.values);
    saveState(); renderSettings(); renderQuick(); toast(`"${w.name}" kaydedildi.`);
  } else saveAs();
});
$('pSaveAs').addEventListener('click', saveAs);
async function saveAs() {
  const cat = state.cat, w = working(cat);
  const name = await promptDlg('Profili farklı kaydet', 'Profil adı', (state.user[cat] || {})[w.name] ? w.name : w.name + ' (kendi)');
  if (!name) return;
  if (CATEGORIES[cat].presets[name]) { toast('Hazır profil adı kullanılamaz.', true); return; }
  state.user[cat] = state.user[cat] || {};
  state.user[cat][name] = clone(w.values);
  w.name = name;
  saveState(); renderSettings(); renderQuick(); toast(`"${name}" kaydedildi.`);
}
$('pDelete').addEventListener('click', async () => {
  const cat = state.cat, w = working(cat);
  if (!(state.user[cat] || {})[w.name]) return;
  if (!(await confirmDlg('Profili sil', `"${w.name}" silinsin mi?`, 'Sil'))) return;
  const gone = w.name;
  delete state.user[cat][gone];
  if (cat === 'filament') state.slots.forEach(sl => { if (sl.name === gone) loadPreset('filament', CATEGORIES.filament.def, sl); });
  else loadPreset(cat, CATEGORIES[cat].def);
  saveState(); renderSettings(); renderQuick();
});
$('pReset').addEventListener('click', () => {
  const cat = state.cat; loadPreset(cat, working(cat).name); renderSettings(); renderQuick(); invalidate();
  if (cat === 'printer') { syncDeviceFields(); buildBed(); placeAll(); }
});
$('exportProfile').addEventListener('click', () => {
  download(new Blob([JSON.stringify({ k1maxProfiles: 2, user: state.user, printer: state.printer, process: state.process, slots: state.slots }, null, 2)], { type: 'application/json' }), 'k1max-profiller.json');
});
$('importProfile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (!d.user) throw new Error('geçersiz');
    ['printer', 'filament', 'process'].forEach(c => { state.user[c] = Object.assign(state.user[c] || {}, d.user[c] || {}); });
    if (d.printer) state.printer = d.printer;
    if (d.process) state.process = d.process;
    if (Array.isArray(d.slots)) state.slots = d.slots;
    saveState(); state = loadState(); renderAll(); buildBed(); placeAll(); toast('Profiller içe aktarıldı.');
  } catch (err) { toast('Profil dosyası okunamadı.', true); }
});
$('resetAll').addEventListener('click', async () => {
  if (!(await confirmDlg('Fabrika ayarları', 'Kendi profilleriniz dahil tüm ayarlar silinecek.', 'Hepsini sıfırla'))) return;
  store.remove(STORE_KEY);
  state = loadState(); renderAll(); buildBed(); placeAll(); toast('Varsayılan K1 Max ayarlarına dönüldü.');
});

$('bedTexFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  const url = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f); });
  try { store.set(BED_TEX_KEY, url); buildBed(); toast('Tabla dokusu güncellendi.'); }
  catch (err) { toast('Resim çok büyük, saklanamadı. Daha küçük bir resim deneyin (en fazla ~4 MB).', true); }
});
$('bedTexReset').addEventListener('click', () => { store.remove(BED_TEX_KEY); buildBed(); });

// ================================================================= Model sekmesi: hızlı seçim ve yuvalar
function renderQuick() {
  fillPresetSelect($('qPrinter'), 'printer', state.printer.name);
  fillPresetSelect($('qProcess'), 'process', state.process.name);
  const P = state.process.values;
  $('qFast').hidden = state.process.name === FAST_PRESET && !isModified('process', state.process);
  const pat = { speed: 'hızlı', grid: 'ızgara', gyroid: 'gyroid', cubic: 'kübik', triangles: 'üçgen', rectilinear: 'doğrusal', concentric: 'eş merkezli', adaptivecubic: 'uyarlanabilir kübik', lightning: 'yıldırım', honeycomb: 'petek', '3dhoneycomb': '3B petek', crosshatch: 'çapraz tarama', tpmsd: 'TPMS-D' }[P.infillPattern] || P.infillPattern;
  $('qHint').textContent = (P.adaptiveLayers && !P.spiralVase ? `Katman ${P.adaptiveMinH}–${P.adaptiveMaxH} mm (uyarlanabilir)` : `Katman ${P.layerHeight} mm`) + ` · ${P.wallLoops} duvar · %${P.infillDensity} ${pat}` +
    (P.supportEnable ? ' · destek açık' : '') + (P.spiralVase ? ' · vazo modu' : '') +
    (isModified('process', state.process) ? ' · (değiştirildi)' : '');
  const list = $('slotList');
  list.innerHTML = '';
  state.slots.forEach((sl, i) => {
    const row = document.createElement('div'); row.className = 'slot';
    const n = document.createElement('b'); n.textContent = i + 1;
    const col = document.createElement('input'); col.type = 'color'; col.value = sl.color;
    col.oninput = () => { sl.color = col.value; if (state.flush.auto) state.flush.m = autoFlush(state.slots); saveState(); recolorParts(); renderParts(); refreshPreviewColors(); renderFlushHint(); };
    const sel = document.createElement('select');
    fillPresetSelect(sel, 'filament', sl.name);
    sel.onchange = () => { loadPreset('filament', sel.value, sl); if (state.cat === 'filament') renderSettings(); renderQuick(); invalidate(); };
    row.append(n, col, sel);
    if (isModified('filament', sl)) { const m = document.createElement('span'); m.className = 'badge'; m.textContent = '*'; m.title = 'değiştirildi'; row.appendChild(m); }
    list.appendChild(row);
  });
  renderParts();
  renderFlushHint();
}
$('flushBtn').addEventListener('click', async () => {
  const F = state.flush, n = state.slots.length;
  const sw = (i) => `<span class="sw" style="background:${state.slots[i].color}"></span>${i + 1}`;
  const toTower = state.process.values.flushTarget === 'tower';
  let html = `<p class="hint">Satır: çıkan renk, sütun: giren renk. Değer mm³. Koyudan açığa geçiş daha fazla ister. ${toTower ? 'Şu an hacmin tamamı <b>kulede</b> basılıyor.' : 'Şu an yıkamayı <b>yazıcı atık kanalından</b> yapıyor; kulede yalnızca küçük temizleme basılır. Değer G-code\'da {flush_volume} / {flush_length} olarak verilir.'} (Ayarlar → İşlem → Yıkama nereye)</p><table class="flush"><tr><th>↓ / →</th>`;
  for (let j = 0; j < n; j++) html += `<th>${sw(j)}</th>`;
  html += '</tr>';
  for (let i = 0; i < n; i++) {
    html += `<tr><th>${sw(i)}</th>`;
    for (let j = 0; j < n; j++) html += i === j ? '<td class="self">–</td>' : `<td><input type="number" min="0" max="2000" step="5" data-fi="${i}" data-fj="${j}" value="${F.m[i][j]}"></td>`;
    html += '</tr>';
  }
  html += `</table><label class="row"><span>Çarpan</span><input type="number" id="flushMult" min="0.2" max="4" step="0.1" value="${F.mult}"></label>` +
    `<label class="chk"><input type="checkbox" id="flushAuto"${F.auto ? ' checked' : ''}> Renk değişince otomatik hesapla</label>` +
    `<label class="chk"><input type="checkbox" id="flushOn"${F.on ? ' checked' : ''}> Tabloyu kullan (kapalıysa sabit hacim)</label>` +
    '<div class="btn-row"><button class="btn small" id="flushCalc" type="button">Renklere göre hesapla</button></div>';
  const ok = await dialog('Yıkama hacimleri', html, [[false, 'Vazgeç'], [true, 'Kaydet', 'primary']], () => {
    $('flushCalc').onclick = () => { const m = autoFlush(state.slots); document.querySelectorAll('[data-fi]').forEach(inp => { inp.value = m[+inp.dataset.fi][+inp.dataset.fj]; }); };
    document.querySelectorAll('[data-fi]').forEach(inp => inp.addEventListener('input', () => { $('flushAuto').checked = false; }));
  });
  if (!ok) return;
  document.querySelectorAll('[data-fi]').forEach(inp => { F.m[+inp.dataset.fi][+inp.dataset.fj] = Math.max(0, Math.min(2000, Math.round(+inp.value || 0))); });
  F.mult = Math.max(0.2, Math.min(4, +$('flushMult').value || 1));
  F.auto = $('flushAuto').checked; F.on = $('flushOn').checked;
  if (F.auto) F.m = autoFlush(state.slots);
  saveState(); renderFlushHint(); invalidate();
  toast('Yıkama hacimleri kaydedildi.');
});

$('qPrinter').addEventListener('change', async () => {
  if (isModified('printer', state.printer) && !(await confirmDlg('Kaydedilmemiş değişiklikler', 'Yazıcı profilindeki değişiklikler kaybolacak.', 'Değiştir'))) { renderQuick(); return; }
  loadPreset('printer', $('qPrinter').value, state.printer); renderAll(); buildBed(); placeAll();
});
$('qProcess').addEventListener('change', async () => {
  if (isModified('process', state.process) && !(await confirmDlg('Kaydedilmemiş değişiklikler', 'İşlem profilindeki değişiklikler kaybolacak.', 'Değiştir'))) { renderQuick(); return; }
  loadPreset('process', $('qProcess').value, state.process); renderAll(); invalidate();
});

// Tek dokunuşla hızlı baskı profili
$('qFast').addEventListener('click', async () => {
  if (isModified('process', state.process) && !(await confirmDlg('Kaydedilmemiş değişiklikler', 'İşlem profilindeki değişiklikler kaybolacak.', 'Değiştir'))) return;
  loadPreset('process', FAST_PRESET, state.process); renderAll(); invalidate(); scheduleAnalysis();
  toast('Hızlı baskı profili seçildi: 5 örnek modelde standart profile göre ortalama %16 daha kısa süre.');
});

// ================================================================= 3B sahne
const wrap = $('canvasWrap');
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
wrap.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(40, 1, 0.5, 5000);
camera.up.set(0, 0, 1);
const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(150, 150, 20);
controls.enableDamping = true;
function addLights(sc) {
  sc.add(new THREE.HemisphereLight(0xffffff, 0x445566, 1.6));
  const d1 = new THREE.DirectionalLight(0xffffff, 1.6); d1.position.set(200, -100, 400); sc.add(d1);
  const d2 = new THREE.DirectionalLight(0xffffff, 0.6); d2.position.set(-100, 400, 200); sc.add(d2);
}
addLights(scene);
const bedSize = () => ({ x: state.printer.values.bedX, y: state.printer.values.bedY, z: state.printer.values.bedZ });

function themeColors() {
  const dark = matchMedia('(prefers-color-scheme: dark)').matches;
  return dark ? { bg: 0x2a2c30, vol: 0x45484f } : { bg: 0xd7dade, vol: 0xb4b9c1 };
}
const BED_TEX_KEY = 'k1max-bed-texture';
let bedGroup, bedPlateGeom = null, gridTexture = null;

// K1 Max tabla modeli (yüklediğiniz STL): merkezi orijinde, üst yüzeyi z=0
function k1PlateGeometry() {
  if (!bedPlateGeom) {
    const bin = atob(K1MAX_BED_STL_B64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    bedPlateGeom = new STLLoader().parse(u8.buffer);
    bedPlateGeom.computeVertexNormals();
  }
  return bedPlateGeom;
}
// Creality Print tarzı ızgara: 10 mm ince, 50 mm kalın çizgi, kesişimlerde nokta
function gridCanvasTexture(bx, by) {
  const ppm = 2048 / Math.max(bx, by);
  const cv = document.createElement('canvas');
  cv.width = Math.round(bx * ppm); cv.height = Math.round(by * ppm);
  const g = cv.getContext('2d');
  const X = (mm) => mm * ppm, Y = (mm) => cv.height - mm * ppm;
  const line = (x0, y0, x1, y1, w, a) => { g.strokeStyle = `rgba(255,255,255,${a})`; g.lineWidth = w; g.beginPath(); g.moveTo(X(x0), Y(y0)); g.lineTo(X(x1), Y(y1)); g.stroke(); };
  for (let x = 0; x <= bx + 0.01; x += 10) line(x, 0, x, by, x % 50 === 0 ? 2.6 : 1.4, x % 50 === 0 ? 0.24 : 0.12);
  for (let y = 0; y <= by + 0.01; y += 10) line(0, y, bx, y, y % 50 === 0 ? 2.6 : 1.4, y % 50 === 0 ? 0.24 : 0.12);
  g.fillStyle = 'rgba(255,255,255,0.55)';
  for (let x = 50; x < bx; x += 50) for (let y = 50; y < by; y += 50) { g.beginPath(); g.arc(X(x), Y(y), 4, 0, Math.PI * 2); g.fill(); }
  g.strokeStyle = 'rgba(255,255,255,0.35)'; g.lineWidth = 4; g.strokeRect(2, 2, cv.width - 4, cv.height - 4);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = renderer.capabilities.getMaxAnisotropy();
  // K1 Max'in orijinal tabla dokusu (logo, kenar işaretleri): ızgaranın üstüne
  if (bx === 300 && by === 300) {
    const img = new Image();
    img.onload = () => { g.drawImage(img, 0, 0, cv.width, cv.height); t.needsUpdate = true; wake(3); };
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(K1MAX_BED_TEXTURE_SVG);
  }
  return t;
}
function bedTexture(bx, by, cb) {
  let custom = null;
  custom = store.get(BED_TEX_KEY);
  if (custom) {
    new THREE.TextureLoader().load(custom, t => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = renderer.capabilities.getMaxAnisotropy(); cb(t, true); wake(3); },
      undefined, () => cb(gridCanvasTexture(bx, by), false));
  } else cb(gridCanvasTexture(bx, by), false);
}

function buildBed() {
  if (bedGroup) { scene.remove(bedGroup); if (gridTexture) gridTexture.dispose(); }
  const c = themeColors(), B = bedSize();
  scene.background = new THREE.Color(c.bg);
  bedGroup = new THREE.Group();
  const isK1 = B.x === 300 && B.y === 300;
  // tabla gövdesi
  const plateMat = new THREE.MeshStandardMaterial({ color: 0x3a3d43, roughness: 0.75, metalness: 0.25 });
  let plate;
  if (isK1) {
    plate = new THREE.Mesh(k1PlateGeometry(), plateMat);
    plate.position.set(B.x / 2, B.y / 2, 0);
  } else {
    plate = new THREE.Mesh(new THREE.BoxGeometry(B.x + 10, B.y + 10, 1), plateMat);
    plate.position.set(B.x / 2, B.y / 2, -0.5);
  }
  bedGroup.add(plate);
  // ızgara / doku: baskı alanının üstüne ince bir katman
  const top = new THREE.Mesh(new THREE.PlaneGeometry(B.x, B.y),
    new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
  top.position.set(B.x / 2, B.y / 2, 0.01);
  top.renderOrder = 1; top.userData.bedTop = true;
  try { top.visible = viewOpt.bedTex; } catch (e) { /* görünüm seçenekleri henüz yüklenmedi */ }
  bedGroup.add(top);
  bedTexture(B.x, B.y, (t, custom) => {
    gridTexture = t; top.material.map = t;
    if (custom) { top.material.transparent = false; top.material.color.set(0xffffff); }
    top.material.needsUpdate = true;
  });
  // eksen göstergesi (0,0 noktası)
  const ax = (x, y, z, col) => {
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.05, x, y, z + 0.05], 3));
    bedGroup.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color: col })));
  };
  ax(25, 0, 0, 0xe5484d); ax(0, 25, 0, 0x2fbf6c); ax(0, 0, 25, 0x4b82f5);
  // baskı hacmi (soluk)
  const vol = new THREE.Box3Helper(new THREE.Box3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(B.x, B.y, B.z)), c.vol);
  vol.material.transparent = true; vol.material.opacity = 0.35;
  bedGroup.add(vol);
  scene.add(bedGroup);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', buildBed);

function resize() {
  const w = wrap.clientWidth, h = wrap.clientHeight;
  if (!w || !h) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h; camera.updateProjectionMatrix();
}
new ResizeObserver(() => { resize(); wake(3); }).observe(wrap);
// Yalnızca bir şey değişince çiz: büyük modellerde ekran kartı boşuna sürekli çalışmasın (pil ve akıcılık)
let renderBudget = 3;
function wake(n = 2) { renderBudget = Math.max(renderBudget, n); }
controls.addEventListener('change', () => wake(2));
['pointerdown', 'pointermove', 'pointerup', 'wheel', 'keydown', 'input', 'change', 'click'].forEach(t => document.addEventListener(t, () => wake(3), true));
window.addEventListener('resize', () => wake(3));
setInterval(() => wake(1), 1000); // güvenlik: arka planda değişen bir şey kaçarsa saniyede bir tazele
renderer.setAnimationLoop((now) => {
  stepPlayback(now);
  if (head && head.visible) { const sc = Math.min(6, Math.max(1, camera.position.distanceTo(head.position) / 120)); head.scale.setScalar(sc); }
  if (controls.update()) wake(2);
  if (playback.on) wake(1);
  if (renderBudget <= 0) return;
  renderBudget--;
  syncOrtho();
  renderer.render(scene, activeCam());
  updateLabels();
});

function setView(v) {
  // dikey (telefon) ekranda yatay görüş daraldığı için uzaklaş
  const t = controls.target, r = viewRadius / Math.min(1, camera.aspect) * (parts.length ? 1 : 1.1);
  if (v === 'top') camera.position.set(t.x, t.y - 0.01, t.z + r);
  else if (v === 'front') camera.position.set(t.x, t.y - r, t.z + 20);
  else camera.position.set(t.x - r * 0.45, t.y - r * 0.6, t.z + r * 0.5);
  controls.update();
}
document.querySelectorAll('[data-view]').forEach(b => b.addEventListener('click', () => setView(b.dataset.view)));

// ================================================================= nesneler ve parçalar
// Her yüklenen dosya bir "nesne"dir: kendi konumu (x, y), Z dönüşü ve eksen başına ölçeği vardır.
// Parçaların geometrisi nesnenin yerel koordinatlarında tutulur (XY merkezi 0, taban z=0).
let parts = []; // { name, geom (yerel), slot, mesh, flowMul, obj }
let hintSeen = false, hintTimer = 0;
let objects = []; // { id, name, x, y, rotZ, sx, sy, sz, origin: {x,y,z} }
let objSeq = 0, selObj = null;
const partsGroup = new THREE.Group();
scene.add(partsGroup);

function partMaterial(slot) {
  return new THREE.MeshStandardMaterial({ color: state.slots[slot] ? state.slots[slot].color : '#2fa36b', roughness: 0.55, metalness: 0.05 });
}
function recolorParts() { parts.forEach(p => { if (p.mesh && p.role !== 'negative') p.mesh.material.color.set(state.slots[p.slot].color); }); }
const objParts = (o) => parts.filter(p => p.obj === o);

function bboxOfArrays(list) {
  const b = new THREE.Box3();
  list.forEach(a => { for (let i = 0; i < a.length; i += 3) b.expandByPoint(new THREE.Vector3(a[i], a[i + 1], a[i + 2])); });
  return b;
}
// nesnenin yerel geometrisini yeniden merkezle (XY merkezi 0, taban 0); kaydırmayı origin'e işle
function normalizeObject(o) {
  const b = new THREE.Box3();
  objParts(o).forEach(p => { p.geom.computeBoundingBox(); b.union(p.geom.boundingBox); });
  if (b.isEmpty()) return;
  const c = new THREE.Vector3((b.min.x + b.max.x) / 2, (b.min.y + b.max.y) / 2, b.min.z);
  if (c.lengthSq() < 1e-12) return;
  objParts(o).forEach(p => p.geom.translate(-c.x, -c.y, -c.z));
  o.origin = { x: o.origin.x + c.x, y: o.origin.y + c.y, z: o.origin.z + c.z };
}
function worldGeom(p) {
  const o = p.obj, g = p.geom.clone();
  g.scale(o.sx, o.sy, o.sz); g.rotateZ(o.rotZ); g.translate(o.x, o.y, 0);
  return g;
}
// Nesnenin şekil özeti (önbellekli): yerel XY dışbükey örtüsü ve Z aralığı. Geometri değişmedikçe yeniden hesaplanmaz;
// taşıma/döndürme/ölçekte milyonlarca üçgeni kopyalamak yerine yalnızca örtünün birkaç noktası dönüştürülür.
function hull2d(P) {
  P.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [], up = [];
  for (const p of P) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = P.length - 1; i >= 0; i--) { const p = P[i]; while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  lo.pop(); up.pop(); return lo.concat(up);
}
function objShape(o) {
  const ps = objParts(o), key = ps.map(p => p.geom.id + ':' + p.geom.attributes.position.version).join(',');
  if (o._shape && o._shape.key === key) return o._shape;
  // Akl–Toussaint: 8 yöndeki uç noktaların sekizgeninin içindekiler örtüye giremez → çoğu nokta elenir
  const ext = [[-Infinity], [-Infinity], [-Infinity], [-Infinity], [-Infinity], [-Infinity], [-Infinity], [-Infinity]];
  const dirs = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  let zmin = Infinity, zmax = -Infinity, tris = 0;
  ps.forEach(p => {
    const a = p.geom.attributes.position.array; tris += a.length / 9;
    for (let i = 0; i < a.length; i += 3) {
      const x = a[i], y = a[i + 1], z = a[i + 2];
      if (z < zmin) zmin = z; if (z > zmax) zmax = z;
      for (let k = 0; k < 8; k++) { const v = dirs[k][0] * x + dirs[k][1] * y; if (v > ext[k][0]) ext[k] = [v, x, y]; }
    }
  });
  const oct = ext.map(e => [e[1], e[2]]);
  const inside = (x, y) => { for (let k = 0; k < 8; k++) { const a = oct[k], b = oct[(k + 1) % 8]; if ((b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) <= 0) return false; } return true; };
  const cand = oct.slice(), seen = new Set();
  ps.forEach(p => {
    const a = p.geom.attributes.position.array;
    for (let i = 0; i < a.length; i += 3) {
      const x = a[i], y = a[i + 1]; if (inside(x, y)) continue;
      const k = Math.round(x * 1000) + ',' + Math.round(y * 1000); if (seen.has(k)) continue; seen.add(k); cand.push([x, y]);
    }
  });
  o._shape = { key, hull: hull2d(cand), zmin, zmax, tris };
  return o._shape;
}
// nesnenin tabladaki kaplama kutusu (ölçek ve dönüş sonrası, nesne merkezine göre)
function objFootprint(o) {
  const sh = objShape(o), c = Math.cos(o.rotZ), s = Math.sin(o.rotZ), b = new THREE.Box3();
  sh.hull.forEach(([x, y]) => { const X = x * o.sx, Y = y * o.sy; b.expandByPoint(new THREE.Vector3(X * c - Y * s, X * s + Y * c, 0)); });
  b.min.z = 0; b.max.z = (sh.zmax - sh.zmin) * o.sz;
  return b;
}
// boş bir yer bul: tabla ortasından dışa doğru tara
function placeFree(o, gap = 6) {
  const B = bedSize(), f = objFootprint(o), others = objects.filter(q => q !== o).map(q => { const fb = objFootprint(q); return { x0: q.x + fb.min.x - gap, x1: q.x + fb.max.x + gap, y0: q.y + fb.min.y - gap, y1: q.y + fb.max.y + gap }; });
  const fits = (x, y) => x + f.min.x >= 2 && x + f.max.x <= B.x - 2 && y + f.min.y >= 2 && y + f.max.y <= B.y - 2 &&
    others.every(r => x + f.max.x < r.x0 || x + f.min.x > r.x1 || y + f.max.y < r.y0 || y + f.min.y > r.y1);
  for (let r = 0; r <= Math.max(B.x, B.y); r += 4) {
    const n = Math.max(1, Math.round(r * 2 * Math.PI / 6));
    for (let k = 0; k < n; k++) { const a = k / n * Math.PI * 2, x = B.x / 2 + r * Math.cos(a), y = B.y / 2 + r * Math.sin(a); if (fits(x, y)) { o.x = x; o.y = y; return true; } }
  }
  o.x = B.x / 2; o.y = B.y / 2; return false;
}
function newObject(name, list) {
  const b = bboxOfArrays(list.map(p => p.positions));
  const B = bedSize();
  const o = { id: ++objSeq, name: name || ('Nesne ' + objSeq), x: B.x / 2, y: B.y / 2, rotZ: 0, sx: 1, sy: 1, sz: 1,
    origin: { x: (b.min.x + b.max.x) / 2, y: (b.min.y + b.max.y) / 2, z: b.min.z } };
  objects.push(o);
  return o;
}
function addParts(list, replace, keepCalib, asObject, opts = {}) {
  if (!keepCalib) setCalib(null);
  if (replace) { parts.forEach(p => { partsGroup.remove(p.mesh); p.mesh.geometry.dispose(); }); parts = []; objects = []; selObj = null; $('scale').value = 100; }
  let o;
  const fresh = replace || asObject || !objects.length;
  if (fresh) o = newObject(list[0] && list[0].name ? list[0].name.replace(/ #\d+$/, '') : null, list);
  else o = selObj || objects[objects.length - 1];
  list.forEach(p => {
    const a = p.positions;
    for (let i = 0; i < a.length; i += 3) { a[i] -= o.origin.x; a[i + 1] -= o.origin.y; a[i + 2] -= o.origin.z; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(a, 3));
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), partMaterial(p.slot || 0));
    partsGroup.add(mesh);
    parts.push({ name: p.name, geom: g, slot: p.slot || 0, mesh, flowMul: p.flowMul || 1, obj: o, role: p.role || undefined });
  });
  if (!opts.noNormalize) normalizeObject(o);
  if (fresh && !replace) placeFree(o);
  placeAll(); focusModels();
  clearPreview();
  renderParts(); renderObj();
}

function placeAll() {
  if (!parts.length) { $('modelInfo').textContent = 'Model yüklenmedi. STL, 3MF, STEP, FBX ya da OBJ açın veya buraya sürükleyin.'; $('editHint').hidden = true; $('tb').hidden = true; $('tbPanel').hidden = true; updateButtons(false); return; }
  const B = bedSize(), all = new THREE.Box3();
  let tris = 0;
  // Yerel geometri ekran kartına bir kez yüklenir; taşıma/döndürme/ölçek yalnızca nesne dönüşümünü değiştirir
  parts.forEach(p => {
    const g = p.geom, pa = g.attributes.position;
    if (g.userData.nv !== pa.version) { g.computeVertexNormals(); g.computeBoundingBox(); g.computeBoundingSphere(); g.userData.nv = pa.version; }
    if (p.mesh.geometry !== g) { const old = p.mesh.geometry; p.mesh.geometry = g; if (!parts.some(q => q.geom === old)) old.dispose(); }
    const o = p.obj;
    const neg = p.role === 'negative';
    if (!!p.mesh.userData.neg !== neg) {
      p.mesh.material = neg ? new THREE.MeshStandardMaterial({ color: '#e0453a', transparent: true, opacity: 0.45, depthWrite: false, roughness: 0.6 }) : partMaterial(p.slot);
      p.mesh.userData.neg = neg; p.mesh.renderOrder = neg ? 2 : 0;
    }
    p.mesh.position.set(o.x, o.y, 0); p.mesh.rotation.set(0, 0, o.rotZ); p.mesh.scale.set(o.sx, o.sy, o.sz);
    tris += pa.count / 3;
  });
  let fits = true;
  objects.forEach(o => {
    if (!objParts(o).length) return;
    const f = objFootprint(o);
    const b = o.box = new THREE.Box3(new THREE.Vector3(o.x + f.min.x, o.y + f.min.y, 0), new THREE.Vector3(o.x + f.max.x, o.y + f.max.y, f.max.z));
    all.union(b);
    const ok = b.min.x >= -0.01 && b.min.y >= -0.01 && b.max.x <= B.x + 0.01 && b.max.y <= B.y + 0.01 && b.max.z <= B.z;
    o.ok = ok; if (!ok) fits = false;
  });
  parts.forEach(p => p.mesh.material.emissive.set(!p.obj.ok ? 0x550000 : (p.obj === selObj ? 0x1f5f3a : 0x000000)));
  const sx = all.max.x - all.min.x, sy = all.max.y - all.min.y, sz = all.max.z - all.min.z;
  $('modelInfo').innerHTML = `${sx.toFixed(1)} × ${sy.toFixed(1)} × ${sz.toFixed(1)} mm · ${tris.toLocaleString('tr-TR')} üçgen · ${objects.length} nesne, ${parts.length} parça` +
    (fits ? '' : '<br><span class="err">Kırmızı nesne tablanın dışında ya da çok yüksek! Taşıyın veya küçültün.</span>');
  partsGroup.visible = $('showModel').checked || !result;
  // ipucu: model yüklenince birkaç saniye görünür, sonra kaybolur (bir kez okunduktan sonra bu oturumda tekrar çıkmaz)
  if (!partsGroup.visible || selObj || hintSeen) $('editHint').hidden = true;
  else if ($('editHint').hidden) {
    $('editHint').hidden = false;
    clearTimeout(hintTimer); hintTimer = setTimeout(() => { $('editHint').hidden = true; hintSeen = true; }, 4500);
  }
  $('tb').hidden = !partsGroup.visible;
  if (!partsGroup.visible && tbPanel !== 'view') showPanel(null);
  applyOverhangColors();
  renderEditTools();
  updateButtons(fits);
  scheduleAnalysis();
  wake(3);
}
function focusModels() {
  const all = new THREE.Box3();
  objects.forEach(o => { if (o.box) all.union(o.box); });
  if (all.isEmpty()) return;
  const c = all.getCenter(new THREE.Vector3()), sz = all.getSize(new THREE.Vector3());
  // hedefle birlikte kamerayı da kaydır: bakış yönü değişmesin (tepeden görünümde ters dönmesin)
  const nt = new THREE.Vector3(c.x, c.y, sz.z / 2), d = nt.clone().sub(controls.target);
  controls.target.copy(nt); camera.position.add(d);
  viewRadius = Math.min(560, Math.max(110, Math.max(sz.x, sz.y, sz.z) * 2.6));
}

function renderParts() {
  const list = $('partList');
  list.innerHTML = '';
  parts.forEach((p, i) => {
    const row = document.createElement('div'); row.className = 'part' + (p.obj === selObj ? ' on' : '');
    const sw = document.createElement('span'); sw.className = 'sw'; sw.style.background = state.slots[p.slot].color;
    const nm = document.createElement('span'); nm.className = 'name';
    nm.textContent = (objects.length > 1 ? `N${objects.indexOf(p.obj) + 1} · ` : '') + p.name; nm.title = 'Seçmek için dokunun: ' + p.name;
    nm.onclick = () => select(p.obj);
    const sel = document.createElement('select');
    state.slots.forEach((sl, k) => { const o = document.createElement('option'); o.value = k; o.textContent = `Yuva ${k + 1}`; sel.appendChild(o); });
    sel.value = p.slot;
    sel.onchange = () => { p.slot = +sel.value; p.mesh.material.color.set(state.slots[p.slot].color); sw.style.background = state.slots[p.slot].color; invalidate(); };
    const x = document.createElement('button'); x.className = 'x'; x.textContent = '✕'; x.title = 'Parçayı kaldır';
    x.onclick = () => {
      partsGroup.remove(p.mesh); parts.splice(i, 1);
      if (!objParts(p.obj).length) { objects = objects.filter(o => o !== p.obj); if (selObj === p.obj) selObj = null; }
      placeAll(); clearPreview(); renderParts(); renderObj();
    };
    const rs = document.createElement('select'); rs.className = 'role'; rs.title = 'Parça türü';
    [['', 'Model'], ['negative', 'Negatif']].forEach(([v, l]) => { const o = document.createElement('option'); o.value = v; o.textContent = l; rs.appendChild(o); });
    rs.value = p.role || '';
    rs.onchange = () => { p.role = rs.value || undefined; sw.style.background = p.role ? '#e0453a' : state.slots[p.slot].color; placeAll(); clearPreview(); invalidate(); };
    if (p.role) sw.style.background = '#e0453a';
    row.append(sw, nm, rs, sel, x);
    list.appendChild(row);
  });
}

// ---------------- birim dönüştürme (STL dosyası birim bilgisi taşımaz; sayılar mm kabul edilir)
function objDims(o) {
  const b = new THREE.Box3(); objParts(o).forEach(p => { p.geom.computeBoundingBox(); b.union(p.geom.boundingBox); });
  return { x: (b.max.x - b.min.x) * o.sx, y: (b.max.y - b.min.y) * o.sy, z: (b.max.z - b.min.z) * o.sz };
}
async function unitDialog(o, auto) {
  const d = objDims(o), f = (k) => `${(d.x * k).toFixed(1)} × ${(d.y * k).toFixed(1)} × ${(d.z * k).toFixed(1)} mm`;
  const B = bedSize(), fits = (k) => d.x * k <= B.x && d.y * k <= B.y && d.z * k <= (state.printer.values.bedZ || 300);
  const opts = [[1, 'mm (olduğu gibi)'], [10, 'cm → mm (×10)'], [25.4, 'inç → mm (×25.4)'], [1000, 'metre → mm (×1000)'], [0.1, '0.1 mm birim (÷10)']];
  const k = await dialog(auto ? 'Model boyutu şüpheli' : 'Birim dönüştür',
    `<p class="hint">${auto ? `"${escapeHtml(o.name)}" ${f(1)} boyutunda açıldı. STL, OBJ ve FBX dosyaları birimi güvenilir taşımaz; model başka bir birimle kaydedilmiş olabilir.` : `"${escapeHtml(o.name)}" şu an ${f(1)}.`} Modelin hangi birimle kaydedildiğini seçin:</p>
     <div class="dlgGrid">${opts.map(([k2, l]) => `<label class="full"><span><input type="radio" name="unitK" value="${k2}" ${k2 === 1 ? 'checked' : ''}> ${l} → <b>${f(k2)}</b>${fits(k2) ? '' : ' <span class="hint">(tablaya sığmaz)</span>'}</span></label>`).join('')}</div>`,
    [[null, 'Vazgeç'], [() => +(document.querySelector('input[name=unitK]:checked') || {}).value || 1, 'Uygula', 'primary']]);
  if (!k || k === 1) return;
  objParts(o).forEach(p => p.geom.scale(k, k, k));
  normalizeObject(o); placeFree(o);
  placeAll(); clearPreview(); renderParts(); renderObj(); focusModels();
  toast(`Birim dönüştürüldü: ${f(k)}`);
}

// ---------------- seçim ve seçili nesne kartı
function select(o) {
  selObj = o || null;
  placeAll(); renderParts(); renderObj();
}
function renderObj() {
  $('xfTarget').textContent = selObj ? '(seçili nesne)' : '(tüm nesneler)';
  $('objCard').hidden = !selObj;
  const first = selObj || objects[0];
  $('scale').value = first ? Math.round(first.sx * 100) : 100;
  if (!selObj) return;
  const o = selObj;
  $('objName').textContent = o.name;
  $('objX').value = o.x.toFixed(1); $('objY').value = o.y.toFixed(1);
  $('objRot').value = Math.round(((o.rotZ * 180 / Math.PI) % 360 + 360) % 360);
  $('objSX').value = Math.round(o.sx * 100); $('objSY').value = Math.round(o.sy * 100); $('objSZ').value = Math.round(o.sz * 100);
  const f = objFootprint(o), h = (() => { const b = new THREE.Box3(); objParts(o).forEach(p => { p.geom.computeBoundingBox(); b.union(p.geom.boundingBox); }); return (b.max.z - b.min.z) * o.sz; })();
  $('objSize').textContent = `${(f.max.x - f.min.x).toFixed(1)} × ${(f.max.y - f.min.y).toFixed(1)} × ${h.toFixed(1)} mm`;
  renderRanges();
}
const targets = () => (selObj ? [selObj] : objects.slice());
function changed3d() { placeAll(); clearPreview(); renderObj(); }
$('objX').addEventListener('change', () => { if (selObj) { selObj.x = +$('objX').value || 0; changed3d(); } });
$('objY').addEventListener('change', () => { if (selObj) { selObj.y = +$('objY').value || 0; changed3d(); } });
$('objRot').addEventListener('change', () => { if (selObj) { selObj.rotZ = (+$('objRot').value || 0) * Math.PI / 180; changed3d(); } });
['objSX', 'objSY', 'objSZ'].forEach((id, k) => $(id).addEventListener('change', () => {
  if (!selObj) return;
  const v = Math.max(1, +$(id).value || 100) / 100;
  if ($('objLock').checked) { selObj.sx = selObj.sy = selObj.sz = v; }
  else selObj[['sx', 'sy', 'sz'][k]] = v;
  changed3d();
}));
// ---------------- 3B görünüm araç çubuğu (Orca benzeri) ve panelleri
let tbPanel = null;
// düzenlenen nesne: seçili nesne; tek nesne varsa o
const editTarget = () => selObj || (objects.length === 1 ? objects[0] : null);
function showPanel(name) {
  tbPanel = tbPanel === name ? null : name;
  document.querySelectorAll('#tb [data-panel]').forEach(b => b.classList.toggle('on', b.dataset.panel === tbPanel));
  $('tbPanel').hidden = !tbPanel;
  if (tbPanel) $('tbPanel').dataset.show = tbPanel;
  renderEditTools();
  if (typeof refreshPaintOverlays === 'function') refreshPaintOverlays();
}
function renderEditTools() {
  const o = editTarget() || objects[0];
  $('etName').textContent = selObj ? selObj.name : (objects.length > 1 ? (tbPanel === 'rot' ? `Tümü (${objects.length})` : 'Önce bir nesne seçin (tümü için döndürme kullanılabilir)') : (o ? o.name : ''));
  const act = document.activeElement;
  if (act !== $('etDeg')) $('etDeg').value = o ? Math.round(((o.rotZ * 180 / Math.PI) % 360 + 360) % 360) : 0;
  const t = editTarget();
  ['pmX', 'pmY', 'psU', 'psX', 'psY', 'psZ'].forEach(id => { $(id).disabled = !t; });
  if (t) {
    if (act !== $('pmX')) $('pmX').value = t.x.toFixed(1);
    if (act !== $('pmY')) $('pmY').value = t.y.toFixed(1);
    if (act !== $('psX')) $('psX').value = Math.round(t.sx * 100);
    if (act !== $('psY')) $('psY').value = Math.round(t.sy * 100);
    if (act !== $('psZ')) $('psZ').value = Math.round(t.sz * 100);
    if (act !== $('psU')) $('psU').value = t.sx === t.sy && t.sy === t.sz ? Math.round(t.sx * 100) : '';
    if (t.box) { const z = t.box.getSize(new THREE.Vector3()); $('psSize').textContent = `${z.x.toFixed(1)} × ${z.y.toFixed(1)} × ${z.z.toFixed(1)} mm`; }
  }
  ['tbDel', 'tbCopy', 'tbCut'].forEach(id => { $(id).disabled = !editTarget(); });
}
function rotateBy(deg) { targets().forEach(o => { o.rotZ += deg * Math.PI / 180; }); changed3d(); }
// seçili nesneyi ya da tüm nesneleri (birlikte) tabla ortasına al
function centerTargets() {
  const ts = targets(); if (!ts.length) return;
  const B = bedSize(), all = new THREE.Box3();
  ts.forEach(o => { const f = objFootprint(o); all.union(new THREE.Box3(new THREE.Vector3(o.x + f.min.x, o.y + f.min.y, 0), new THREE.Vector3(o.x + f.max.x, o.y + f.max.y, 0))); });
  const dx = B.x / 2 - (all.min.x + all.max.x) / 2, dy = B.y / 2 - (all.min.y + all.max.y) / 2;
  ts.forEach(o => { o.x += dx; o.y += dy; });
  changed3d(); focusModels();
}
$('etRotL').addEventListener('click', () => rotateBy(15));
$('etRotR').addEventListener('click', () => rotateBy(-15));
$('etRot90').addEventListener('click', () => rotateBy(90));
$('etDeg').addEventListener('change', () => {
  const v = (+$('etDeg').value || 0) * Math.PI / 180;
  targets().forEach(o => { o.rotZ = v; }); changed3d();
});
$('centerAll').addEventListener('click', centerTargets);
// taşı / ölçekle panelleri
['pmX', 'pmY'].forEach((id, k) => $(id).addEventListener('change', () => { const t = editTarget(); if (!t) return; t[k ? 'y' : 'x'] = +$(id).value || 0; changed3d(); }));
$('psU').addEventListener('change', () => { const t = editTarget(); if (!t) return; const v = Math.max(1, +$('psU').value || 100) / 100; t.sx = t.sy = t.sz = v; changed3d(); });
['psX', 'psY', 'psZ'].forEach((id, k) => $(id).addEventListener('change', () => { const t = editTarget(); if (!t) return; t[['sx', 'sy', 'sz'][k]] = Math.max(1, +$(id).value || 100) / 100; changed3d(); }));
// araç düğmeleri: mevcut işlemleri çağırır
const needSel = (fn) => () => { const t = editTarget(); if (!t) { toast('Önce bir nesneye dokunarak seçin.', true); return; } if (selObj !== t) select(t); fn(); };
$('tbAdd').addEventListener('click', () => $('fileObj').click());
$('tbDel').addEventListener('click', needSel(() => $('objDel').click()));
$('tbArrange').addEventListener('click', () => $('arrange').click());
$('tbFlat').addEventListener('click', () => $('layflat').click());
$('tbCenter').addEventListener('click', centerTargets);
$('tbCopy').addEventListener('click', needSel(() => $('objCopy').click()));
$('tbCut').addEventListener('click', needSel(() => $('objCut').click()));
$('tbSplit').addEventListener('click', () => $('split').click());
document.querySelectorAll('#tb [data-panel]').forEach(b => b.addEventListener('click', () => showPanel(b.dataset.panel)));
// telefonda araçlar gizli: "Düzenle" ile açılır/kapanır
$('tbToggle').addEventListener('click', () => {
  const open = !document.body.classList.contains('tbopen');
  document.body.classList.toggle('tbopen', open);
  $('tbToggle').setAttribute('aria-expanded', open);
  $('tbToggle').textContent = open ? '✕ Kapat' : '✎ Düzenle';
  if (!open) showPanel(null);
});
// çubuktaki dokunuşlar nesne seçimini / sürüklemeyi tetiklemesin
['tb', 'tbPanel', 'tbToggle'].forEach(id => ['pointerdown', 'pointerup', 'click'].forEach(t => $(id).addEventListener(t, e => e.stopPropagation())));

// ---------------- görünüm seçenekleri
const VIEW_KEY = 'k1max-view';
const viewOpt = (() => { const d = { overhang: false, persp: true, axes: false, bedTex: true, labels: false }; try { return Object.assign(d, JSON.parse(store.get(VIEW_KEY) || '{}')); } catch (e) { return d; } })();
document.querySelectorAll('[data-vo]').forEach(cb => {
  cb.checked = !!viewOpt[cb.dataset.vo];
  cb.addEventListener('change', () => { viewOpt[cb.dataset.vo] = cb.checked; try { store.set(VIEW_KEY, JSON.stringify(viewOpt)); } catch (e) { /* yok */ } applyViewOptions(); });
});
const axes = new THREE.AxesHelper(40); axes.position.set(0, 0, 0.3); axes.visible = false; scene.add(axes);
const orthoCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.5, 5000); orthoCam.up.set(0, 0, 1);
const activeCam = () => (viewOpt.persp ? camera : orthoCam);
function syncOrtho() { // dik görünüm, perspektif kamerayı izler (hedefteki görüntü boyu aynı)
  if (viewOpt.persp) return;
  const d = camera.position.distanceTo(controls.target), hh = d * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  orthoCam.left = -hh * camera.aspect; orthoCam.right = hh * camera.aspect; orthoCam.top = hh; orthoCam.bottom = -hh;
  orthoCam.position.copy(camera.position); orthoCam.quaternion.copy(camera.quaternion); orthoCam.updateProjectionMatrix();
}
function applyViewOptions() {
  axes.visible = !!viewOpt.axes;
  if (bedGroup) bedGroup.traverse(m => { if (m.userData.bedTop) m.visible = !!viewOpt.bedTex; });
  applyOverhangColors();
  $('labels').innerHTML = '';
  wake(3);
}
// çıkıntılar: destek eşiğinden yatık, aşağı bakan yüzler kırmızı (Z dönüşü yüz eğimini değiştirmez)
function applyOverhangColors() {
  const on = !!viewOpt.overhang && !result;
  const lim = Math.cos((state.process.values.supportAngle || 30) * Math.PI / 180);
  parts.forEach(p => {
    const g = p.geom, mat = p.mesh.material;
    if (on) {
      const key = g.attributes.position.version + ':' + lim + ':' + p.obj.sz;
      if (g.userData.ovKey !== key) {
        const a = g.attributes.position.array, n = a.length / 3;
        const col = g.attributes.color && g.attributes.color.count === n ? g.attributes.color : new THREE.BufferAttribute(new Float32Array(n * 3), 3);
        const c = col.array;
        for (let i = 0; i < a.length; i += 9) {
          const ux = a[i + 3] - a[i], uy = a[i + 4] - a[i + 1], uz = a[i + 5] - a[i + 2], vx = a[i + 6] - a[i], vy = a[i + 7] - a[i + 1], vz = a[i + 8] - a[i + 2];
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, L = Math.hypot(nx, ny, nz) || 1;
          const zmin = Math.min(a[i + 2], a[i + 5], a[i + 8]) * p.obj.sz;
          const ov = nz / L < 0 && -nz / L > lim && zmin > 0.3;
          for (let k = 0; k < 9; k += 3) { c[i + k] = 1; c[i + k + 1] = ov ? 0.18 : 1; c[i + k + 2] = ov ? 0.15 : 1; }
        }
        g.setAttribute('color', col); col.needsUpdate = true; g.userData.ovKey = key;
      }
    }
    if (mat.vertexColors !== on) { mat.vertexColors = on; mat.needsUpdate = true; }
  });
}
applyViewOptions();
// nesne adları: her çizimde ekran konumuna taşınır
function updateLabels() {
  const box = $('labels');
  if (!viewOpt.labels || !partsGroup.visible) { if (box.childElementCount) box.innerHTML = ''; return; }
  while (box.childElementCount < objects.length) box.appendChild(document.createElement('span'));
  while (box.childElementCount > objects.length) box.lastChild.remove();
  const w = renderer.domElement.clientWidth, h = renderer.domElement.clientHeight, v = new THREE.Vector3();
  objects.forEach((o, i) => {
    const el = box.children[i];
    if (!o.box) { el.hidden = true; return; }
    v.set((o.box.min.x + o.box.max.x) / 2, (o.box.min.y + o.box.max.y) / 2, o.box.max.z + 2).project(activeCam());
    el.hidden = v.z > 1;
    el.style.left = ((v.x + 1) / 2 * w) + 'px'; el.style.top = ((1 - v.y) / 2 * h) + 'px';
    el.textContent = o.name; el.style.outline = o === selObj ? '2px solid var(--accent)' : '';
  });
}

$('objCenter').addEventListener('click', () => { if (!selObj) return; const B = bedSize(); selObj.x = B.x / 2; selObj.y = B.y / 2; changed3d(); });
$('objDrop').addEventListener('click', () => select(null));
$('objDel').addEventListener('click', () => {
  if (!selObj) return;
  objParts(selObj).forEach(p => partsGroup.remove(p.mesh));
  parts = parts.filter(p => p.obj !== selObj); objects = objects.filter(o => o !== selObj); selObj = null;
  placeAll(); clearPreview(); renderParts(); renderObj();
});
function cloneObject(o) {
  const c = Object.assign({}, o, { id: ++objSeq, origin: Object.assign({}, o.origin), ranges: o.ranges ? JSON.parse(JSON.stringify(o.ranges)) : undefined });
  objects.push(c);
  objParts(o).forEach(p => {
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), partMaterial(p.slot));
    partsGroup.add(mesh);
    parts.push({ name: p.name, geom: p.geom.clone(), slot: p.slot, mesh, flowMul: p.flowMul, obj: c, role: p.role, paint: p.paint ? Object.fromEntries(Object.entries(p.paint).filter(([, a]) => a).map(([k, a]) => [k, a.slice()])) : undefined });
    updatePaintOverlay(parts[parts.length - 1]);
  });
  return c;
}
$('objCopy').addEventListener('click', async () => {
  if (!selObj) return;
  const n = await dialog('Kopya çoğalt', '<label class="hint">Kaç kopya eklensin?</label><input type="number" id="copyN" min="1" max="50" step="1" value="1">',
    [[null, 'Vazgeç'], [() => Math.max(1, Math.min(50, Math.round(+$('copyN').value || 1))), 'Ekle', 'primary']]);
  if (!n) return;
  let placed = 0;
  for (let i = 0; i < n; i++) { const c = cloneObject(selObj); if (placeFree(c)) placed++; c.name = selObj.name + ' (' + (i + 2) + ')'; }
  placeAll(); clearPreview(); renderParts(); renderObj(); focusModels();
  toast(placed === n ? `${n} kopya eklendi.` : `${n} kopya eklendi; ${n - placed} tanesi için boş yer bulunamadı (kırmızı).`, placed !== n);
});
$('objCut').addEventListener('click', async () => {
  if (!selObj) return;
  const b = new THREE.Box3(); objParts(selObj).forEach(p => { p.geom.computeBoundingBox(); b.union(p.geom.boundingBox); });
  const H = (b.max.z - b.min.z) * selObj.sz;
  const res = await dialog('Nesneyi kes', `<label class="hint">Tabladan kesme yüksekliği (0–${H.toFixed(1)} mm). Kesik yüzler kapatılır, üst parça kesik yüzü tablaya gelecek şekilde yanına konur.</label><input type="number" id="cutZ" step="0.5" value="${(H / 2).toFixed(1)}">
    <div class="dlgGrid" style="margin-top:10px">
      <label class="full">Bağlantı pimi (Orca: cut connectors)<select id="cutPin"><option value="0">Yok</option><option value="1">1 pim</option><option value="2" selected>2 pim</option><option value="3">3 pim</option></select></label>
      <label>Pim çapı (mm)<input type="number" id="cutPinD" step="0.5" min="2" max="20" value="5"></label>
      <label>Her parçaya derinlik (mm)<input type="number" id="cutPinH" step="0.5" min="2" max="40" value="6"></label>
      <label class="full">Delik boşluğu (mm, çap başına)<input type="number" id="cutPinTol" step="0.05" min="0" max="1" value="0.3"></label>
    </div>
    <p class="hint">Pim seçilirse iki parçanın kesik yüzüne pim delikleri açılır ve pimler ayrı nesne olarak tablaya eklenir. Pimleri dik basın; yapıştırıcıyla ya da sıkı geçme olarak takın.</p>`,
    [[null, 'Vazgeç'], [() => { const v = +$('cutZ').value; if (!(v > 0.2 && v < H - 0.2)) return null;
      return { zc: v, pin: +$('cutPin').value ? { n: +$('cutPin').value, d: Math.max(2, +$('cutPinD').value || 5), h: Math.max(2, +$('cutPinH').value || 6), tol: Math.max(0, +$('cutPinTol').value || 0) } : null }; }, 'Kes', 'primary']]);
  if (!res) return;
  cutObject(selObj, res.zc, res.pin);
});
// Nesneyi z = zc düzleminden ikiye böl (kesik yüzler kapatılır)
function cutObject(o, zc, pin) {
  const lowerList = [], upperList = [], sections = [], negSec = [];
  objParts(o).forEach(p => {
    const g = p.geom.clone(); g.scale(o.sx, o.sy, o.sz); g.rotateZ(o.rotZ);
    const r = cutMesh(g.attributes.position.array, zc);
    if (p.role !== 'negative') sections.push(...r.sections); else negSec.push(...r.sections.map(q => q.outer));
    if (r.lower.length) lowerList.push({ name: p.name, positions: r.lower, slot: p.slot, flowMul: p.flowMul, role: p.role });
    if (r.upper.length) upperList.push({ name: p.name, positions: r.upper, slot: p.slot, flowMul: p.flowMul, role: p.role });
  });
  let pins = [];
  if (pin && lowerList.length && upperList.length) {
    const rh = pin.d / 2 + pin.tol / 2;
    pins = pinSpots(sections.map(q => ({ outer: q.outer, holes: q.holes.concat(negSec) })), pin.n, rh + 1.2);
    pins.forEach((q, i) => {
      const hl = Math.min(pin.h, zc - 0.6);
      lowerList.push({ name: `Pim deliği ${i + 1}`, positions: cylPositions(q.x, q.y, rh, zc - hl, zc + 0.02), slot: 0, role: 'negative' });
      upperList.push({ name: `Pim deliği ${i + 1}`, positions: cylPositions(q.x, q.y, rh, zc - 0.02, zc + pin.h), slot: 0, role: 'negative' });
    });
    if (!pins.length) toast('Kesit pim için çok dar; pimsiz kesildi.', true);
  }
  const ox = o.x, oy = o.y, name = o.name;
  objParts(o).forEach(p => partsGroup.remove(p.mesh));
  parts = parts.filter(p => p.obj !== o); objects = objects.filter(q => q !== o); selObj = null;
  if (lowerList.length) { addParts(lowerList, false, true, true); const lo = objects[objects.length - 1]; lo.name = name + ' (alt)'; lo.x = ox; lo.y = oy; }
  if (upperList.length) {
    upperList.forEach(u => { for (let i = 2; i < u.positions.length; i += 3) u.positions[i] -= zc; });
    addParts(upperList, false, true, true); const up = objects[objects.length - 1]; up.name = name + ' (üst)'; placeFree(up);
  }
  if (pins.length) {
    const L = Math.max(2, Math.min(pin.h, zc - 0.6) + pin.h - 0.8);
    addParts(pins.map((q, i) => ({ name: 'Pim', positions: cylPositions(i * (pin.d + 4), 0, pin.d / 2, 0, L), slot: lowerList[0].slot || 0 })), false, true, true);
    const po = objects[objects.length - 1]; po.name = `Pimler (${pins.length} adet, Ø${pin.d})`; placeFree(po);
  }
  placeAll(); clearPreview(); renderParts(); renderObj(); focusModels();
  toast('Nesne ikiye kesildi.');
}
function cutMesh(a, zc) {
  const lower = [], upper = [], segs = [], sections = [];
  const P = (i) => [a[i * 3], a[i * 3 + 1], a[i * 3 + 2]];
  const lerp = (p, q) => { const t = (zc - p[2]) / (q[2] - p[2]); return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, zc]; };
  for (let t = 0; t < a.length / 9; t++) {
    const v = [P(t * 3), P(t * 3 + 1), P(t * 3 + 2)], up = v.map(p => p[2] >= zc), n = up.filter(Boolean).length;
    if (n === 3) { upper.push(...v[0], ...v[1], ...v[2]); continue; }
    if (n === 0) { lower.push(...v[0], ...v[1], ...v[2]); continue; }
    // yalnız kalan köşeyi başa al (sarım sırası korunur)
    const lone = n === 1 ? up.indexOf(true) : up.indexOf(false);
    const A = v[lone], Bv = v[(lone + 1) % 3], C = v[(lone + 2) % 3];
    const Pp = lerp(A, Bv), Q = lerp(A, C);
    const tip = [A, Pp, Q], quad = [[Pp, Bv, C], [Pp, C, Q]];
    const tipSide = n === 1 ? upper : lower, quadSide = n === 1 ? lower : upper;
    tipSide.push(...tip[0], ...tip[1], ...tip[2]);
    quad.forEach(tr => quadSide.push(...tr[0], ...tr[1], ...tr[2]));
    segs.push([Pp, Q]);
  }
  // kesit halkaları -> kapak üçgenleri
  const key = (p) => Math.round(p[0] * 1e4) + ',' + Math.round(p[1] * 1e4);
  const adj = new Map();
  segs.forEach((s2, i) => { [key(s2[0]), key(s2[1])].forEach(k => { if (!adj.has(k)) adj.set(k, []); adj.get(k).push(i); }); });
  const used = new Uint8Array(segs.length), loops = [];
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const loop = [segs[i][0], segs[i][1]];
    let cur = key(segs[i][1]); const start = key(segs[i][0]);
    for (let g = 0; g < 1e6 && cur !== start; g++) {
      const nx = (adj.get(cur) || []).find(j => !used[j]);
      if (nx === undefined) break;
      used[nx] = 1;
      const s2 = segs[nx], other = key(s2[0]) === cur ? s2[1] : s2[0];
      loop.push(other); cur = key(other);
    }
    if (loop.length >= 4) { loop.pop(); loops.push(loop.map(p => new THREE.Vector2(p[0], p[1]))); }
  }
  // iç içelik: bir halka kaç halkanın içinde? çift = dış kontur, tek = delik
  const inside = (pt, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (((poly[i].y > pt.y) !== (poly[j].y > pt.y)) && pt.x < (poly[j].x - poly[i].x) * (pt.y - poly[i].y) / (poly[j].y - poly[i].y) + poly[i].x) c = !c; return c; };
  const depth = loops.map((l, i) => loops.reduce((d, m, j) => d + (i !== j && inside(l[0], m) ? 1 : 0), 0));
  loops.forEach((outer, i) => {
    if (depth[i] % 2) return;
    const holes = loops.filter((h, j) => depth[j] === depth[i] + 1 && inside(h[0], outer));
    let o2 = outer; if (THREE.ShapeUtils.isClockWise(o2)) o2 = o2.slice().reverse();
    const hs = holes.map(h => THREE.ShapeUtils.isClockWise(h) ? h : h.slice().reverse());
    sections.push({ outer: o2, holes: hs });
    let faces = [];
    try { faces = THREE.ShapeUtils.triangulateShape(o2, hs); } catch (e) { faces = []; }
    const verts = o2.concat(...hs);
    faces.forEach(f => {
      const [p0, p1, p2] = f.map(k => verts[k]);
      lower.push(p0.x, p0.y, zc, p1.x, p1.y, zc, p2.x, p2.y, zc);       // alt parçanın üst kapağı (yukarı bakar)
      upper.push(p0.x, p0.y, zc, p2.x, p2.y, zc, p1.x, p1.y, zc);       // üst parçanın alt kapağı (aşağı bakar)
    });
  });
  return { lower: new Float32Array(lower), upper: new Float32Array(upper), sections };
}
// Kesitte pim yeri: kenarlardan en az `clear` uzaktaki noktalar arasından n tane (1: en içteki, 2+: birbirinden en uzak)
function pinSpots(sections, n, clear) {
  if (!sections.length) return [];
  const area = (pts) => Math.abs(THREE.ShapeUtils.area(pts));
  const sec = sections.slice().sort((A, B) => area(B.outer) - area(A.outer))[0];
  const polys = [sec.outer, ...sec.holes];
  const inPoly = (x, y, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (((poly[i].y > y) !== (poly[j].y > y)) && x < (poly[j].x - poly[i].x) * (y - poly[i].y) / (poly[j].y - poly[i].y) + poly[i].x) c = !c; return c; };
  const segD = (x, y, a, b) => { const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy || 1e-9; let t = ((x - a.x) * dx + (y - a.y) * dy) / L; t = Math.max(0, Math.min(1, t)); return Math.hypot(x - a.x - t * dx, y - a.y - t * dy); };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  sec.outer.forEach(p => { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); });
  const step = Math.max(0.5, Math.max(x1 - x0, y1 - y0) / 60), cand = [];
  for (let x = x0 + step / 2; x < x1; x += step) for (let y = y0 + step / 2; y < y1; y += step) {
    if (!inPoly(x, y, sec.outer) || sec.holes.some(h => inPoly(x, y, h))) continue;
    let d = Infinity; polys.forEach(pl => { for (let i = 0, j = pl.length - 1; i < pl.length; j = i++) d = Math.min(d, segD(x, y, pl[j], pl[i])); });
    if (d >= clear) cand.push({ x, y, d });
  }
  if (!cand.length) return [];
  if (n <= 1) return [cand.reduce((A, B) => (B.d > A.d ? B : A))];
  // en uzak iki nokta, sonra diğerleri seçilenlere en uzak olanlar
  let best = [cand[0], cand[0]], bd = -1;
  const smp = cand.length > 1500 ? cand.filter((_, i) => i % Math.ceil(cand.length / 1500) === 0) : cand;
  for (let i = 0; i < smp.length; i++) for (let j = i + 1; j < smp.length; j++) { const d = Math.hypot(smp[i].x - smp[j].x, smp[i].y - smp[j].y); if (d > bd) { bd = d; best = [smp[i], smp[j]]; } }
  if (bd < clear * 2) return [cand.reduce((A, B) => (B.d > A.d ? B : A))];
  // uçtan biraz içeri çek (kenara çok yakın olmasın): iki noktayı ortaya doğru %15 yaklaştır, yine de geçerli adaylara oturt
  const mx = (best[0].x + best[1].x) / 2, my = (best[0].y + best[1].y) / 2;
  const snap = (p) => { const t = { x: p.x + (mx - p.x) * 0.15, y: p.y + (my - p.y) * 0.15 }; return cand.reduce((A, B) => (Math.hypot(B.x - t.x, B.y - t.y) < Math.hypot(A.x - t.x, A.y - t.y) ? B : A)); };
  const out = [snap(best[0]), snap(best[1])];
  while (out.length < n) {
    const nx = cand.reduce((A, B) => { const da = Math.min(...out.map(q => Math.hypot(A.x - q.x, A.y - q.y))), db = Math.min(...out.map(q => Math.hypot(B.x - q.x, B.y - q.y))); return db > da ? B : A; });
    if (Math.min(...out.map(q => Math.hypot(nx.x - q.x, nx.y - q.y))) < clear * 2) break;
    out.push(nx);
  }
  return out;
}
// z0..z1 arasında silindir (üçgen dizisi)
function cylPositions(cx, cy, r, z0, z1, seg = 48) {
  const g = new THREE.CylinderGeometry(r, r, z1 - z0, seg).rotateX(Math.PI / 2).translate(cx, cy, (z0 + z1) / 2);
  return new Float32Array((g.index ? g.toNonIndexed() : g).attributes.position.array);
}
function boxPositions(cx, cy, w, d, z0, z1) {
  const g = new THREE.BoxGeometry(w, d, z1 - z0).translate(cx, cy, (z0 + z1) / 2);
  return new Float32Array((g.index ? g.toNonIndexed() : g).attributes.position.array);
}

// ---------------- tablada seçme ve sürükleme (fare ve dokunmatik)
const picker = new THREE.Raycaster(), ndc = new THREE.Vector2(), bedPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
let drag = null, tap = null;
function setNdc(e) { const r = renderer.domElement.getBoundingClientRect(); ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); }
function bedPoint(e) { setNdc(e); syncOrtho(); picker.setFromCamera(ndc, activeCam()); const p = new THREE.Vector3(); return picker.ray.intersectPlane(bedPlane, p) ? p : null; }
// Seçim: küçük modellerde üçgen üçgen kesin test, büyüklerde (gecikme olmasın) nesne kutularıyla
function pickObject() {
  const total = parts.reduce((n, p) => n + p.geom.attributes.position.count / 3, 0);
  if (total <= 400000) { const h = picker.intersectObjects(parts.map(p => p.mesh), false)[0]; return h ? parts.find(p => p.mesh === h.object).obj : null; }
  let best = null, bd = Infinity; const v = new THREE.Vector3();
  objects.forEach(o => { if (o.box && picker.ray.intersectBox(o.box, v)) { const d = v.distanceTo(picker.ray.origin); if (d < bd) { bd = d; best = o; } } });
  return best;
}
wrap.addEventListener('pointerdown', (e) => {
  if (tbPanel === 'paint') return;   // boyama kipinde sürükleme yok (aşağıdaki boyama dinleyicisi)
  if (e.target !== renderer.domElement || !parts.length || !partsGroup.visible || e.button > 0) return;
  setNdc(e); syncOrtho(); picker.setFromCamera(ndc, activeCam());
  const o = pickObject();
  if (!o) { tap = { x: e.clientX, y: e.clientY }; return; }
  const bp = bedPoint(e);
  if (selObj !== o) select(o);
  drag = { o, start: bp, ox: o.x, oy: o.y, moved: false, id: e.pointerId, ox0: () => drag.ox, oy0: () => drag.oy };
  renderer.domElement.setPointerCapture(e.pointerId);
  e.stopPropagation(); e.preventDefault(); // görünümü döndürme
}, true);
wrap.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  const bp = bedPoint(e); if (!bp || !drag.start) return;
  const dx = bp.x - drag.start.x, dy = bp.y - drag.start.y;
  if (!drag.moved && Math.hypot(dx, dy) < 0.5) return;
  drag.moved = true;
  drag.o.x = drag.ox + dx; drag.o.y = drag.oy + dy;
  objParts(drag.o).forEach(p => p.mesh.position.set(drag.o.x, drag.o.y, 0)); wake(2);
  e.stopPropagation();
}, true);
wrap.addEventListener('pointerup', (e) => {
  if (drag && e.pointerId === drag.id) {
    if (drag.moved) { clearPreview(); placeAll(); renderObj(); }
    drag = null; e.stopPropagation(); return;
  }
  if (tap && Math.hypot(e.clientX - tap.x, e.clientY - tap.y) < 6 && selObj) select(null);
  tap = null;
}, true);

// ---------------- dönüştürme (seçili nesne, yoksa hepsi)
function rotateObjects(m) {
  targets().forEach(o => { objParts(o).forEach(p => p.geom.applyMatrix4(m)); normalizeObject(o); });
  changed3d();
}
document.querySelectorAll('[data-rot]').forEach(b => b.addEventListener('click', () => {
  const a = b.dataset.rot;
  if (a === 'z') { targets().forEach(o => { o.rotZ += Math.PI / 2; }); changed3d(); return; }
  const m = new THREE.Matrix4();
  if (a === 'x') m.makeRotationX(Math.PI / 2); else m.makeRotationY(Math.PI / 2);
  rotateObjects(m);
}));
$('scale').addEventListener('change', () => {
  const v = Math.max(1, +$('scale').value || 100) / 100;
  targets().forEach(o => { o.sx = o.sy = o.sz = v; });
  changed3d();
});
$('layflat').addEventListener('click', () => {
  if (!parts.length) return;
  let ok = 0;
  targets().forEach(o => { if (layFlatObject(o)) ok++; });
  changed3d();
  toast(ok ? 'En geniş düz yüzey tablaya yatırıldı.' : 'Modelde tablaya oturabilecek düz bir yüzey bulunamadı.', !ok);
});
// En geniş yüzeye yatır (Orca/PrusaSlicer yöntemi): yalnızca modelin dış zarfının (dışbükey gövde) düzlemleri adaydır,
// çünkü model ancak bunlardan birinin üstünde durabilir. Her aday düzlemde modelin o düzleme oturan üçgenlerinin toplam
// alanı ölçülür, en büyüğü seçilir. Zarfın yüz yönleri hep dışa baktığı için model ters çevrilmez (ağın sarım yönü
// bozuk olsa bile).
function layFlatObject(o) {
  const ps = objParts(o).filter(p => p.role !== 'negative');
  if (!ps.length) return false;
  // benzersiz köşeler (çok büyük ağlarda örneklenir)
  const seen = new Set(), verts = [];
  ps.forEach(pt => { const a = pt.geom.attributes.position.array;
    for (let i = 0; i < a.length; i += 3) { const k = Math.round(a[i] * 200) + ',' + Math.round(a[i + 1] * 200) + ',' + Math.round(a[i + 2] * 200); if (!seen.has(k)) { seen.add(k); verts.push(new THREE.Vector3(a[i], a[i + 1], a[i + 2])); } } });
  if (verts.length < 4) return false;
  const hull = new ConvexHull().setFromPoints(verts.length > 300000 ? verts.filter((_, i) => i % Math.ceil(verts.length / 300000) === 0) : verts);
  // zarf yüzlerini düzleme göre birleştir
  const planes = [];
  hull.faces.forEach(f => {
    const n = f.normal.clone().normalize(), d = n.dot(f.midpoint);
    let P = planes.find(q => q.n.dot(n) > 0.9995 && Math.abs(q.d - d) < 0.05);
    if (!P) { P = { n, d, hullArea: 0, area: 0 }; planes.push(P); }
    P.hullArea += f.area;
  });
  // her düzleme oturan model üçgenlerinin alanı (düzlemde, aynı yöne bakan)
  const A = new THREE.Vector3(), B = new THREE.Vector3(), C = new THREE.Vector3(), N = new THREE.Vector3();
  const cand = planes.filter(P => P.hullArea > 1).sort((x, y) => y.hullArea - x.hullArea).slice(0, 60);
  ps.forEach(pt => { const a = pt.geom.attributes.position.array;
    for (let i = 0; i < a.length; i += 9) {
      A.set(a[i], a[i + 1], a[i + 2]); B.set(a[i + 3], a[i + 4], a[i + 5]); C.set(a[i + 6], a[i + 7], a[i + 8]);
      N.subVectors(B, A).cross(C.clone().sub(A)); const ar = N.length() / 2; if (ar < 1e-9) continue; N.normalize();
      for (const P of cand) {
        if (Math.abs(P.n.dot(A) - P.d) > 0.05 || Math.abs(P.n.dot(B) - P.d) > 0.05 || Math.abs(P.n.dot(C) - P.d) > 0.05) continue;
        if (Math.abs(N.dot(P.n)) > 0.999) { P.area += ar; break; }   // ters sarımlı ağda da sayılır (mutlak değer)
      }
    } });
  // modelin değdiği alan yoksa (ör. küre) zarf yüzü alanına göre seç
  let best = null;
  cand.forEach(P => { const score = P.area > 0.5 ? P.area : P.hullArea * 0.01; if (!best || score > best.score) best = Object.assign(P, { score }); });
  if (!best) return false;
  const q = new THREE.Quaternion().setFromUnitVectors(best.n.clone(), new THREE.Vector3(0, 0, -1));
  const m = new THREE.Matrix4().makeRotationFromQuaternion(q);
  objParts(o).forEach(p => p.geom.applyMatrix4(m)); normalizeObject(o);
  return true;
}

// Birbirine değmeyen gövdeleri aynı nesne içinde ayrı parçalara böl (çok renk için)
$('split').addEventListener('click', () => {
  if (!parts.length) return;
  let made = 0;
  const keep = [];
  parts.forEach(p => {
    if (selObj && p.obj !== selObj) { keep.push(p); return; }
    const pos = p.geom.attributes.position.array;
    const nT = pos.length / 9;
    const key = (i) => `${Math.round(pos[i * 3] * 1e4)},${Math.round(pos[i * 3 + 1] * 1e4)},${Math.round(pos[i * 3 + 2] * 1e4)}`;
    const vid = new Map(); const idx = new Uint32Array(nT * 3);
    for (let i = 0; i < nT * 3; i++) { const k = key(i); let id = vid.get(k); if (id === undefined) { id = vid.size; vid.set(k, id); } idx[i] = id; }
    const parent = new Int32Array(vid.size).map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (let t = 0; t < nT; t++) { const r0 = find(idx[t * 3]); parent[find(idx[t * 3 + 1])] = r0; parent[find(idx[t * 3 + 2])] = find(idx[t * 3]); }
    const groups = new Map();
    for (let t = 0; t < nT; t++) { const r = find(idx[t * 3]); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(t); }
    if (groups.size === 1) { keep.push(p); return; }
    partsGroup.remove(p.mesh);
    let k = 1;
    [...groups.values()].sort((A, B) => B.length - A.length).forEach(ts => {
      const arr = new Float32Array(ts.length * 9);
      ts.forEach((t, j) => arr.set(pos.subarray(t * 9, t * 9 + 9), j * 9));
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), partMaterial(p.slot)); partsGroup.add(mesh);
      keep.push({ name: `${p.name} #${k++}`, geom: g, slot: p.slot, mesh, flowMul: p.flowMul, obj: p.obj, role: p.role });
      made++;
    });
  });
  const before = parts.length; parts = keep;
  placeAll(); clearPreview(); renderParts();
  toast(parts.length > before ? `${parts.length} parçaya ayrıldı. Her parçaya yuva atayabilirsiniz.` : 'Ayrılacak ayrı gövde bulunamadı.');
});

// Nesneleri tablaya yan yana diz
$('arrange').addEventListener('click', () => {
  if (!objects.length) return;
  const B = bedSize(), gap = 6;
  const items = objects.map(o => ({ o, f: objFootprint(o) })).sort((a, b) => (b.f.max.y - b.f.min.y) - (a.f.max.y - a.f.min.y));
  let x = 0, y = 0, rowH = 0, maxX = 0;
  items.forEach(it => {
    const w = it.f.max.x - it.f.min.x, h = it.f.max.y - it.f.min.y;
    if (x > 0 && x + w > B.x - 10) { x = 0; y += rowH + gap; rowH = 0; }
    it.o.x = x - it.f.min.x; it.o.y = y - it.f.min.y;
    x += w + gap; rowH = Math.max(rowH, h); maxX = Math.max(maxX, x - gap);
  });
  const totalH = y + rowH, dx = (B.x - maxX) / 2, dy = (B.y - totalH) / 2;
  objects.forEach(o => { o.x += dx; o.y += dy; });
  changed3d(); focusModels();
});

// ================================================================= model analizi ve öneriler
let anaTimer = null;
function scheduleAnalysis() { clearTimeout(anaTimer); anaTimer = setTimeout(() => { try { analyzeModels(); } catch (e) { $('anaCard').hidden = true; } }, 350); }
// nesnenin dünya koordinatlarındaki üçgenlerinden ölçüler
function objMetrics(o, supAngle) {
  const m = { contact: 0, over: 0, overMaxZ: 0, vert: 0, slope: 0, flat: 0, box: new THREE.Box3(), faces: new Map() };
  const cosLim = Math.cos(supAngle * Math.PI / 180); // aşağı bakan yüzün yataya açısı < eşik → destek ister
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3(), t = new THREE.Vector3();
  if (o.box) m.box.copy(o.box);
  // çok büyük modellerde (milyonlarca üçgen) eşit aralıklı örneklem yeter: alanlar örneklem oranıyla ölçeklenir
  const total = objParts(o).reduce((n2, pt) => n2 + pt.geom.attributes.position.count / 3, 0);
  const stride = Math.max(1, Math.ceil(total / 300000));
  const cz = Math.cos(o.rotZ), sz = Math.sin(o.rotZ);
  const W = (v, x, y, z) => { const X = x * o.sx, Y = y * o.sy; v.set(X * cz - Y * sz + o.x, X * sz + Y * cz + o.y, z * o.sz); };
  objParts(o).forEach(pt => {
    const p = pt.geom.attributes.position.array;
    for (let i = 0; i < p.length; i += 9 * stride) {
      W(a, p[i], p[i + 1], p[i + 2]); W(b, p[i + 3], p[i + 4], p[i + 5]); W(c, p[i + 6], p[i + 7], p[i + 8]);
      n.subVectors(b, a).cross(t.subVectors(c, a));
      const area = n.length() / 2 * stride; if (area < 1e-9) continue;
      n.normalize();
      const zmin = Math.min(a.z, b.z, c.z), az = Math.abs(n.z);
      if (n.z < -0.985 && zmin < 0.05 && Math.max(a.z, b.z, c.z) < 0.05) m.contact += area;
      else if (n.z < 0 && -n.z > cosLim && zmin > 0.3) { m.over += area; m.overMaxZ = Math.max(m.overMaxZ, zmin); }
      if (az < 0.05) m.vert += area; else if (az > 0.995) m.flat += area; else m.slope += area;
      const key = `${Math.round(n.x * 40)},${Math.round(n.y * 40)},${Math.round(n.z * 40)}`;
      const e = m.faces.get(key) || { area: 0, nz: 0 }; e.area += area; e.nz += n.z * area; m.faces.set(key, e);
    }
  });
  let best = null; m.faces.forEach(e => { if (!best || e.area > best.area) best = e; });
  m.bestFace = best ? { area: best.area, nz: best.nz / best.area } : null;
  return m;
}
function analyzeModels() {
  if (!parts.length) { $('anaCard').hidden = true; return; }
  const P = state.process.values, used = [...new Set(parts.map(p => p.slot))];
  const types = used.map(k => ((state.slots[k] || {}).values || {}).filamentType || '').map(x => String(x).toUpperCase());
  const warpy = types.some(t => /ABS|ASA|PC|PA|NYLON/.test(t));
  const items = [];
  let overTot = 0, contactTot = 0, vert = 0, slope = 0;
  const setP = (k, v) => { state.process.values[k] = v; settingsChanged('process'); if (state.cat === 'process') renderSettings(); };
  objects.forEach(o => {
    if (!objParts(o).length) return;
    const m = objMetrics(o, P.supportAngle || 30);
    overTot += m.over; contactTot += m.contact; vert += m.vert; slope += m.slope;
    const sz = m.box.getSize(new THREE.Vector3()), H = sz.z, minXY = Math.max(0.1, Math.min(sz.x, sz.y));
    const nm = objects.length > 1 ? `“${o.name}”: ` : '';
    // tabla teması küçük, model uzun → devrilme / kalkma riski
    if (H > 15 && (m.contact < 80 || H / minXY > 2.5) && !(P.brimWidth > 0))
      items.push({ k: 'brim', lvl: 'warn', text: `${nm}Tablaya değen alan küçük (${(m.contact / 100).toFixed(1)} cm²) ve model ${H.toFixed(0)} mm yüksek: baskı sırasında kalkabilir ya da devrilebilir. 5 mm kenarlık (brim) önerilir.`, btn: 'Kenarlık ekle', apply: () => setP('brimWidth', 5) });
    // daha büyük düz bir yüz tablaya bakmıyor → yatır
    if (m.bestFace && m.bestFace.nz > -0.97 && m.bestFace.area > Math.max(150, m.contact * 2) && m.over > 50)
      items.push({ k: 'flat' + o.id, lvl: 'tip', text: `${nm}En geniş düz yüzü (${(m.bestFace.area / 100).toFixed(1)} cm²) tablaya yatırılırsa tabla teması artar, destek azalabilir.`, btn: 'Yüzeye yatır', apply: () => { select(o); $('layflat').click(); } });
  });
  if (warpy && !(P.brimWidth > 0)) {
    const big = objects.some(o => { const f = objFootprint(o); return Math.max(f.max.x - f.min.x, f.max.y - f.min.y) > 60; });
    if (big && !items.some(i => i.k === 'brim'))
      items.push({ k: 'brim', lvl: 'warn', text: `${types.find(t => /ABS|ASA|PC|PA|NYLON/.test(t))} çekmeye (köşe kalkmasına) yatkın ve model geniş. 5 mm kenarlık önerilir; kapağı kapalı basın, kasa fanını kapalı tutun.`, btn: 'Kenarlık ekle', apply: () => setP('brimWidth', 5) });
  }
  // destek
  if (overTot > 40 && !P.supportEnable)
    items.push({ k: 'sup', lvl: 'warn', text: `Desteksiz kalacak ${(overTot / 100).toFixed(1)} cm² çıkıntı var (yataya ${P.supportAngle || 30}°'den yatık aşağı bakan yüzeyler). Kısa köprüler destek istemez; uzun çıkıntılar sarkar.`, btn: 'Desteği aç', apply: () => setP('supportEnable', true) });
  else if (P.supportEnable && overTot < 5)
    items.push({ k: 'nosup', lvl: 'tip', text: 'Destek açık ama modelde desteğe ihtiyaç duyan çıkıntı bulunmadı. Kapatırsanız baskı süresi ve filament azalır.', btn: 'Desteği kapat', apply: () => setP('supportEnable', false) });
  // uyarlanabilir katman: dik duvar ağırlıklı modellerde hız kazancı
  if (!P.adaptiveLayers && !P.spiralVase && vert + slope > 0) {
    const share = vert / (vert + slope);
    if (share > 0.6)
      items.push({ k: 'adapt', lvl: 'tip', text: `Yüzeyin %${Math.round(share * 100)}'i dik duvar: uyarlanabilir katman bu kısımları 0.28 mm basar, eğimli yerlerde inceltir. Benzer modellerde süre %10–30 kısaldı.`, btn: 'Uyarlanabilir katmanı aç', apply: () => setP('adaptiveLayers', true) });
  }
  if (!items.length) items.push({ k: 'ok', lvl: 'ok', text: 'Belirgin bir sorun görünmüyor. Ayarlar bu model için uygun.' });
  $('anaSum').textContent = `Tabla teması ${(contactTot / 100).toFixed(1)} cm² · desteğe ihtiyaç duyan çıkıntı ${(overTot / 100).toFixed(1)} cm²`;
  const list = $('anaList'); list.innerHTML = '';
  items.forEach(it => {
    const row = document.createElement('div'); row.className = 'it ' + it.lvl;
    row.innerHTML = `<span class="ic">${it.lvl === 'warn' ? '⚠' : it.lvl === 'tip' ? '💡' : '✓'}</span><span class="tx"></span>`;
    row.querySelector('.tx').textContent = it.text;
    if (it.apply) { const b = document.createElement('button'); b.className = 'btn small'; b.textContent = it.btn; b.dataset.ana = it.k; b.onclick = () => { it.apply(); toast(it.btn + ': uygulandı.'); }; row.appendChild(b); }
    list.appendChild(row);
  });
  $('anaCard').hidden = false;
}

// ================================================================= dosya yükleme
const stlLoader = new STLLoader();
// ---- diğer biçimler: FBX, OBJ (Y yukarı → Z yukarı), STEP/STP (OpenCascade, ilk kullanımda yüklenir)
const MODEL_EXT = /\.(stl|3mf|step|stp|fbx|obj)$/i;
function meshesToParts(root, name, yUp) {
  root.updateMatrixWorld(true);
  const out = [];
  root.traverse(o => {
    if (!o.isMesh || !o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return;
    const g = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry.clone();
    g.applyMatrix4(o.matrixWorld);
    if (yUp) g.rotateX(Math.PI / 2);
    if (g.attributes.position.count >= 3) out.push({ name: o.name || `${name} #${out.length + 1}`, positions: new Float32Array(g.attributes.position.array), slot: 0 });
  });
  if (!out.length) throw new Error('dosyada üçgen ağ bulunamadı');
  if (out.length === 1) out[0].name = name;
  return out;
}
let occtPromise = null;
function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => { s.remove(); rej(new Error('yüklenemedi: ' + src)); }; document.head.appendChild(s); }); }
function loadOcct() {
  if (occtPromise) return occtPromise;
  // önce uygulamanın yanındaki kopya (bilgisayar sürümü, web sitesi), yoksa internetten
  const bases = ['occt/', 'https://cdn.jsdelivr.net/npm/occt-import-js@0.0.23/dist/'];
  occtPromise = (async () => {
    let last = null;
    for (const base of bases) {
      try {
        if (!window.occtimportjs) await loadScript(base + 'occt-import-js.js');
        // WASM'ı kendimiz okuyup veriyoruz: file:// adresinde (bilgisayar sürümü) fetch çalışmaz, XHR çalışır
        const wasmBinary = await new Promise((res, rej) => {
          const x = new XMLHttpRequest(); x.open('GET', base + 'occt-import-js.wasm', true); x.responseType = 'arraybuffer';
          x.onload = () => (x.status === 200 || (x.status === 0 && x.response && x.response.byteLength)) ? res(x.response) : rej(new Error('wasm ' + x.status));
          x.onerror = () => rej(new Error('wasm okunamadı')); x.send();
        });
        return await window.occtimportjs({ wasmBinary, locateFile: (f) => base + f });
      } catch (e) { last = e; try { delete window.occtimportjs; } catch (e2) { window.occtimportjs = undefined; } }
    }
    throw new Error('STEP okuyucu yüklenemedi; internet bağlantısı gerekiyor (' + (last && last.message) + ')');
  })();
  occtPromise.catch(() => { occtPromise = null; });
  return occtPromise;
}
async function readStep(buf, name) {
  $('busy').hidden = false; $('busyText').textContent = 'STEP okuyucu hazırlanıyor…'; $('busyBar').style.width = '20%';
  await new Promise(r => setTimeout(r, 30));
  try {
    const occt = await loadOcct();
    $('busyText').textContent = 'STEP dosyası üçgenlere çevriliyor…'; $('busyBar').style.width = '60%';
    await new Promise(r => setTimeout(r, 30));
    // baskı için ince ağ: kavis sapması kutunun binde biri (100 mm'de 0.05 mm), açı ~6°
    const r = occt.ReadStepFile(new Uint8Array(buf), { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0005, angularDeflection: 0.1 });
    if (!r || !r.success || !r.meshes || !r.meshes.length) throw new Error('STEP dosyası okunamadı (katı gövde bulunamadı)');
    return r.meshes.map((m, i) => {
      const p = m.attributes.position.array, idx = m.index.array, a = new Float32Array(idx.length * 3);
      for (let k = 0; k < idx.length; k++) { a[k * 3] = p[idx[k] * 3]; a[k * 3 + 1] = p[idx[k] * 3 + 1]; a[k * 3 + 2] = p[idx[k] * 3 + 2]; }
      return { name: r.meshes.length > 1 ? (m.name || `${name} #${i + 1}`) : name, positions: a, slot: 0 };
    }).filter(q => q.positions.length >= 9);
  } finally { $('busy').hidden = true; }
}
async function readModel(file) {
  const buf = await file.arrayBuffer();
  const name = (file.name || 'model').replace(MODEL_EXT, '');
  if (/\.(step|stp)$/i.test(file.name)) { const r = await readStep(buf, name); r.unitKnown = true; return r; }
  if (/\.fbx$/i.test(file.name)) return meshesToParts(new FBXLoader().parse(buf, ''), name, true);
  if (/\.obj$/i.test(file.name)) return meshesToParts(new OBJLoader().parse(new TextDecoder().decode(buf)), name, true);
  const head = new Uint8Array(buf, 0, Math.min(4, buf.byteLength));
  const isZip = head[0] === 0x50 && head[1] === 0x4b;
  if (/\.3mf$/i.test(file.name) || isZip) {
    const proj = await readProject(buf).catch(() => null);
    if (proj) return { project: proj, name };
    const r = await load3MF(buf);
    r.warnings.forEach(w => toast(w, true));
    return r.parts;
  }
  const geom = stlLoader.parse(buf);
  const g = geom.index ? geom.toNonIndexed() : geom;
  if (!g.attributes.position || g.attributes.position.count < 3) throw new Error('boş model');
  return [{ name, positions: new Float32Array(g.attributes.position.array), slot: 0 }];
}
async function loadFiles(files, replace, asObject) {
  files = [...files].filter(Boolean);
  if (!files.length) return;
  try {
    // her dosya ayrı bir grup: "Aç" ve "Nesne ekle"de her dosya ayrı nesne olur;
    // "Parça ekle"de (çok renkli model) hepsi seçili nesneye parça olarak eklenir
    const groups = [];
    for (const f of files) {
      if (/\.[a-z0-9]{2,5}$/i.test(f.name) && !MODEL_EXT.test(f.name)) { toast('Desteklenmeyen dosya atlandı: ' + f.name + ' (STL, 3MF, STEP/STP, FBX, OBJ).', true); continue; }
      if (files.length > 1) { $('busy').hidden = false; $('busyText').textContent = `Dosyalar okunuyor ${groups.length + 1}/${files.length}: ${f.name}`; $('busyBar').style.width = (groups.length / files.length * 100).toFixed(0) + '%'; await new Promise(r => setTimeout(r, 0)); }
      const r = await readModel(f);
      if (r.project) { $('busy').hidden = true; await loadProject(r.project, r.name, replace || !parts.length); return; }
      if (r.length) groups.push(r);
    }
    $('busy').hidden = true;
    if (!groups.length) return;
    const merge = !replace && !asObject && parts.length;
    const all = groups.flat();
    // eklenen STL parçaları boş yuvalara dağıt
    if (merge) {
      const usedSlots = new Set(parts.map(p => p.slot));
      all.forEach(p => { if (p.slot === 0) { for (let k = 0; k < SLOT_COUNT; k++) if (!usedSlots.has(k)) { p.slot = k; usedSlots.add(k); break; } } });
    }
    // bozuk modelleri onar
    const fixes = [];
    all.forEach(p => {
      if (p.positions.length > 9 * 3e6) return; // çok büyük: atla
      const r = repairMesh(p.positions);
      if (r.report.changed) { p.positions = r.positions; fixes.push(repairSummary(r.report)); }
      else if (r.report.nonManifold) fixes.push(repairSummary(r.report));
    });
    const before = new Set(objects);
    if (merge) addParts(all, false, false, false);
    else groups.forEach((g, i) => addParts(g, replace && i === 0, false, asObject || i > 0));
    // STL birim taşımaz: çok küçük/büyük model büyük ihtimalle cm, inç ya da metre ile kaydedilmiştir (Orca da sorar)
    if (!merge) {
      const fresh = objects.filter(o => !before.has(o) && objParts(o).length);
      for (const [gi, o] of fresh.entries()) {
        if (groups[gi] && groups[gi].unitKnown) continue;   // STEP birimini kendisi taşır
        const d = objDims(o), mx = Math.max(d.x, d.y, d.z);
        if (mx < 20 || mx > 1500) await unitDialog(o, true);
      }
    }
    setView('iso');
    setTab('view');
    if (fixes.length) toast('Model onarıldı: ' + fixes.join('; '));
    if (groups.length > 1 && !merge) toast(`${groups.length} dosya ${groups.length} ayrı nesne olarak tablaya yerleştirildi.`);
    else if (parts.length > 1) toast(`${parts.length} parça yüklendi. Model sekmesinden her parçanın yuvasını seçebilirsiniz.`);
  } catch (e) { $('busy').hidden = true; toast('Dosya okunamadı: ' + e.message, true); }
}
$('file').addEventListener('change', e => { loadFiles(e.target.files, true); e.target.value = ''; });
$('fileAdd').addEventListener('change', e => { loadFiles(e.target.files, !parts.length); e.target.value = ''; });
$('fileObj').addEventListener('change', e => { loadFiles(e.target.files, !parts.length, true); e.target.value = ''; });
['dragenter', 'dragover'].forEach(t => window.addEventListener(t, e => { e.preventDefault(); $('drop').classList.add('on'); }));
window.addEventListener('dragleave', e => { if (!e.relatedTarget) $('drop').classList.remove('on'); });
window.addEventListener('drop', e => { e.preventDefault(); $('drop').classList.remove('on'); loadFiles(e.dataTransfer.files, true); });

// ================================================================= proje (3MF)
async function saveProject() {
  if (!parts.length) { toast('Kaydedilecek model yok.', true); return; }
  const live = objects.filter(o => objParts(o).length);
  const blob = await writeProject({
    objects: live,
    parts: parts.map(p => ({ name: p.name, positions: p.geom.attributes.position.array, slot: p.slot, flowMul: p.flowMul, obj: live.indexOf(p.obj), role: p.role, paint: jobPaint(p) })),
    settings: { printer: state.printer, process: state.process, slots: state.slots, flush: state.flush },
    app: { name: 'K1MaxDilimleyici', version: APP_VERSION },
  });
  const base = (live[0].name || 'proje').replace(/[^\w\-çğıöşüÇĞİÖŞÜ ]/g, '_').trim() || 'proje';
  download(blob, `${base}${live.length > 1 ? '_' + live.length + 'nesne' : ''}_proje.3mf`);
}
$('saveProject').addEventListener('click', () => saveProject().catch(e => toast('Proje kaydedilemedi: ' + e.message, true)));

async function loadProject(proj, fileName, replace) {
  setCalib(null);
  if (replace) { parts.forEach(p => { partsGroup.remove(p.mesh); p.mesh.geometry.dispose(); }); parts = []; objects = []; selObj = null; }
  const objs = proj.objects.map(m => {
    const o = { id: ++objSeq, name: m.name || ('Nesne ' + objSeq), x: +m.x || 0, y: +m.y || 0, rotZ: +m.rotZ || 0, sx: +m.sx || 1, sy: +m.sy || 1, sz: +m.sz || 1,
      origin: Object.assign({ x: 0, y: 0, z: 0 }, m.origin), ranges: Array.isArray(m.ranges) ? m.ranges : undefined };
    objects.push(o); return o;
  });
  proj.parts.forEach(p => {
    const o = objs[p.obj]; if (!o) return;
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p.positions, 3));
    const slot = Math.min(SLOT_COUNT - 1, Math.max(0, p.slot));
    const mesh = new THREE.Mesh(new THREE.BufferGeometry(), partMaterial(slot)); partsGroup.add(mesh);
    parts.push({ name: p.name, geom: g, slot, mesh, flowMul: p.flowMul, obj: o, role: p.role === 'negative' ? 'negative' : undefined, paint: p.paint || undefined });
    if (p.paint) updatePaintOverlay(parts[parts.length - 1]);
  });
  objects = objects.filter(o => objParts(o).length);
  if (!replace) objs.forEach(o => placeFree(o));
  let msg = `Proje açıldı: ${objs.length} nesne, ${proj.parts.length} parça.`;
  const S = proj.settings;
  if (S && S.printer && S.process && Array.isArray(S.slots)) {
    const take = await dialog('Proje ayarları', `<p>Bu proje kendi ayarlarıyla kaydedilmiş:</p><p class="hint">Yazıcı: ${escapeHtml(S.printer.name)}<br>İşlem: ${escapeHtml(S.process.name)}<br>Filament: ${S.slots.map(s => escapeHtml(s.name)).filter((v, i, a) => a.indexOf(v) === i).join(', ')}</p><p>Bu ayarlar da yüklensin mi?</p>`,
      [[false, 'Yalnızca model'], [true, 'Model + ayarlar', 'primary']]);
    if (take) {
      const keep = { hostIp: state.printer.values.hostIp, hostPort: state.printer.values.hostPort };
      state.printer = JSON.parse(JSON.stringify(S.printer)); state.process = JSON.parse(JSON.stringify(S.process));
      state.slots = JSON.parse(JSON.stringify(S.slots)).slice(0, SLOT_COUNT);
      while (state.slots.length < SLOT_COUNT) state.slots.push({ name: 'Genel PLA', color: SLOT_COLORS[state.slots.length], values: null });
      if (S.flush && Array.isArray(S.flush.m)) state.flush = JSON.parse(JSON.stringify(S.flush));
      saveState(); state = loadState();
      if (keep.hostIp) { state.printer.values.hostIp = keep.hostIp; state.printer.values.hostPort = keep.hostPort; saveState(); }
      renderAll(); buildBed(); recolorParts();
      msg += ' Ayarlar da yüklendi.';
    }
  }
  placeAll(); focusModels(); clearPreview(); renderParts(); renderObj();
  setView('iso'); setTab('view');
  toast(msg);
}

// Örnek modeller
function demoParts(multi) {
  const shape = new THREE.Shape(); const r = 3, W = 30;
  shape.moveTo(r, 0); shape.lineTo(W - r, 0); shape.quadraticCurveTo(W, 0, W, r); shape.lineTo(W, W - r);
  shape.quadraticCurveTo(W, W, W - r, W); shape.lineTo(r, W); shape.quadraticCurveTo(0, W, 0, W - r);
  shape.lineTo(0, r); shape.quadraticCurveTo(0, 0, r, 0);
  const pos = (g) => new Float32Array((g.index ? g.toNonIndexed() : g).attributes.position.array);
  if (!multi) {
    const hole = new THREE.Path(); hole.absarc(W / 2, W / 2, 7, 0, Math.PI * 2, true); shape.holes.push(hole);
    const base = new THREE.ExtrudeGeometry(shape, { depth: 15, bevelEnabled: false, curveSegments: 24 });
    const cyl = new THREE.CylinderGeometry(5, 5, 20, 48); cyl.rotateX(Math.PI / 2); cyl.translate(W / 2, W + 12, 10);
    const sph = new THREE.SphereGeometry(9, 48, 32); sph.translate(W + 16, W / 2, 9);
    const merged = [pos(base), pos(cyl), pos(sph)];
    const arr = new Float32Array(merged.reduce((n, a) => n + a.length, 0)); let o = 0;
    merged.forEach(a => { arr.set(a, o); o += a.length; });
    return [{ name: 'ornek-model', positions: arr, slot: 0 }];
  }
  // iki renkli rozet: taban (yuva 1) + kabartma yıldız (yuva 2)
  const base = new THREE.ExtrudeGeometry(shape, { depth: 3, bevelEnabled: false, curveSegments: 16 });
  const star = new THREE.Shape();
  for (let i = 0; i < 10; i++) {
    const a = Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? 4.5 : 11;
    const x = W / 2 + Math.cos(a) * rr, y = W / 2 + Math.sin(a) * rr;
    if (i) star.lineTo(x, y); else star.moveTo(x, y);
  }
  const top = new THREE.ExtrudeGeometry(star, { depth: 2, bevelEnabled: false }); top.translate(0, 0, 3);
  return [{ name: 'taban', positions: pos(base), slot: 0 }, { name: 'yildiz', positions: pos(top), slot: 1 }];
}
$('demo').addEventListener('click', () => { addParts(demoParts(false), true); setView('iso'); setTab('view'); });
$('demo2').addEventListener('click', () => $('demo').click());
$('demoMulti').addEventListener('click', () => { addParts(demoParts(true), true); setView('iso'); setTab('view'); toast('İki renkli örnek: taban Yuva 1, yıldız Yuva 2.'); });

// ================================================================= kalibrasyon testleri
let calibMode = null;
const geoPos = (g) => new Float32Array((g.index ? g.toNonIndexed() : g).attributes.position.array);
const boxAt = (x, y, z, w, d, h) => { const g = new THREE.BoxGeometry(w, d, h); g.translate(x + w / 2, y + d / 2, z + h / 2); return geoPos(g); };
const cylAt = (x, y, z, r, h, seg = 64) => { const g = new THREE.CylinderGeometry(r, r, h, seg); g.rotateX(Math.PI / 2); g.translate(x, y, z + h / 2); return geoPos(g); };
const merge = (arrs) => { const o = new Float32Array(arrs.reduce((a, b) => a + b.length, 0)); let k = 0; arrs.forEach(a => { o.set(a, k); k += a.length; }); return o; };
const FLOW_STEPS = [-8, -6, -4, -2, 0, 2, 4, 6, 8];
const CALIBS = {
  flow: {
    name: 'Akış oranı', unit: 'kare no (1–9)', min: 1, max: 9, step: 1,
    parts() {
      const out = [];
      FLOW_STEPS.forEach((pc, i) => {
        const cx = (i % 3) * 26, cy = Math.floor(i / 3) * 26;
        out.push({ name: `Akış ${pc >= 0 ? '+' : ''}${pc}% (kare ${i + 1})`, positions: boxAt(cx, cy, 0, 22, 22, 3), slot: 0, flowMul: 1 + pc / 100 });
      });
      out.push({ name: 'İşaret (kare 1)', positions: cylAt(2.5, 2.5, 3, 1.5, 1.2, 24), slot: 0, flowMul: 1 + FLOW_STEPS[0] / 100 });
      return out;
    },
    S: { topLayers: 5, bottomLayers: 3, infillDensity: 15, topPattern: 'monotonic', ironing: 'none', topAngleMode: 'fixed', topAngle: 45 },
    help: 'Dokuz kare farklı akışla basılır. Kare 1 ön-sol köşedekidir (üstünde küçük bir pim var); numaralar soldan sağa, önden arkaya artar: 1–3 ön sıra, 7–9 arka sıra. Akışlar: ' +
      FLOW_STEPS.map((p, i) => `${i + 1}: ${p >= 0 ? '+' : ''}${p}%`).join(', ') + '. Baskıdan sonra üst yüzeyi en pürüzsüz, çizgileri ne oluklu ne kabarık olan kareyi seçin.',
    apply(v, F) { const pc = FLOW_STEPS[Math.round(v) - 1] || 0; F.flowRatio = Math.round(F.flowRatio * (1 + pc / 100) * 1000) / 1000; return `Akış oranı ${F.flowRatio}`; },
  },
  pa: {
    name: 'Pressure advance', unit: 'yükseklik (mm)', min: 0, max: 30, step: 0.5,
    parts: () => [{ name: 'PA kulesi', positions: boxAt(0, 0, 0, 40, 40, 30), slot: 0 }],
    S: { infillDensity: 0, topLayers: 0, bottomLayers: 3, wallLoops: 2, outerWallSpeed: 120, innerWallSpeed: 120, accelOuterWall: 1000, accelInnerWall: 1000, squareCornerVelocity: 1, seam: 'rear', scarfSeam: 'none' },
    calib: { type: 'pa', start: 0, perMm: 0.002 },
    help: 'Kare kule basılır; pressure advance her mm\'de 0,002 artar (0 → 0,06). Köşeleri inceleyin: altta köşeler şişkin, üstte köşelerden sonra boşluk/incelme olur. Köşelerin en keskin ve düzgün olduğu yüksekliği kumpasla ölçün (mm).',
    apply(v, F) { F.pressureAdvance = Math.round(v * 0.002 * 1000) / 1000; return `Pressure advance ${F.pressureAdvance}`; },
  },
  temp: {
    name: 'Sıcaklık kulesi', unit: 'blok no (1 = en alt)', min: 1, max: 6, step: 1,
    parts() {
      const prof = new THREE.Shape([[0, 0], [20, 0], [28, 8], [0, 8]].map(p => new THREE.Vector2(...p)));
      const out = [];
      for (let b = 0; b < 6; b++) { const g = new THREE.ExtrudeGeometry(prof, { depth: 12, bevelEnabled: false }); g.rotateX(Math.PI / 2); g.translate(0, 12, b * 8); out.push(geoPos(g)); }
      return [{ name: 'Sıcaklık kulesi', positions: merge(out), slot: 0 }];
    },
    S: { infillDensity: 15, wallLoops: 2 },
    calib(F) { return { type: 'temp', start: Math.min(300, F.nozzleTemp + 15), step: 5, blockH: 8 }; },
    F(F) { const t = Math.min(300, F.nozzleTemp + 15); return { nozzleTemp: t, nozzleTempFirst: t }; },
    help: 'Altı blok basılır; en alttaki blok profildeki sıcaklığın 15°C üstünde başlar, her blokta 5°C düşer. Her bloğun sağında 45° çıkıntı vardır. Çıkıntısı sarkmayan, yüzeyi parlak ama ipliksiz, katmanları sağlam bloğu seçin (1 = en alt).',
    apply(v, F) { const t = Math.min(300, F.nozzleTemp + 15) - (Math.round(v) - 1) * 5; F.nozzleTemp = t; F.nozzleTempFirst = Math.max(t, F.nozzleTempFirst); return `Nozul sıcaklığı ${t}°C`; },
  },
  retract: {
    name: 'Geri çekme', unit: 'yükseklik (mm)', min: 0, max: 30, step: 0.5,
    parts: () => [{ name: 'Geri çekme kuleleri', positions: merge([cylAt(0, 0, 0, 4, 30), cylAt(40, 0, 0, 4, 30)]), slot: 0 }],
    S: { wipe: false, infillDensity: 15 },
    calib: { type: 'retract', start: 0.2, step: 0.2, stepH: 3 },
    help: 'İki kule basılır; geri çekme her 3 mm\'de 0,2 mm artar (alt 0,2 mm → üst 2,0 mm). Kuleler arasında ip çekmenin bittiği ilk yüksekliği ölçün (mm). Çok yüksek geri çekme tıkanmaya yol açabilir; gereğinden fazlasını seçmeyin.',
    apply(v, F) { F.retractLength = Math.round((0.2 + Math.floor(v / 3) * 0.2) * 100) / 100; return `Geri çekme ${F.retractLength} mm`; },
  },
  vol: {
    name: 'Maks. akış', unit: 'yükseklik (mm)', min: 0, max: 30, step: 0.5,
    parts: () => [{ name: 'Maks. akış vazosu', positions: cylAt(0, 0, 0, 15, 30, 96), slot: 0 }],
    S: { spiralVase: true, wallLoops: 1, topLayers: 0, bottomLayers: 2, infillDensity: 0, layerHeight: 0.2, firstLayerHeight: 0.2, outerWallLineWidth: 0.45, scarfSeam: 'none' },
    F: () => ({ maxVolumetric: 100 }),
    calib: { type: 'vol', start: 5, perMm: 1 },
    help: 'Vazo modunda tek duvarlı silindir basılır; akış her mm\'de 1 mm³/s artar (5 → 35 mm³/s). Yüzeyde ilk pürüz, parlaklık kaybı ya da eksik ekstrüzyon görülen yüksekliği ölçün (mm). Güvenli değer bunun %90\'ı olarak kaydedilir.',
    apply(v, F) { F.maxVolumetric = Math.round((5 + v) * 0.9 * 2) / 2; return `Maks. hacimsel akış ${F.maxVolumetric} mm³/s`; },
  },
  cfs: {
    name: 'CFS testi', parts: () => [
      { name: 'Alt (yuva 1)', positions: boxAt(0, 0, 0, 20, 20, 6), slot: 0 },
      { name: 'Üst (yuva 2)', positions: boxAt(0, 0, 6, 20, 20, 6), slot: 1 },
    ],
    help: 'Alt yarısı yuva 1, üst yarısı yuva 2 ile basılan küçük bir küp. Yazıcının renk değiştirmeyi (kesme, boşaltma, yükleme) doğru yaptığını ve kulede temizlemenin yeterli olduğunu kontrol edin. Sorun olursa Creality Print\'teki K1 Max (CFS) profilinin filament değiştirme G-code\'unu Ayarlar → Yazıcı → CFS bölümüne yapıştırın.',
  },
};
function setCalib(key) {
  if (!key) { calibMode = null; $('calibResult').hidden = true; $('calibHint').textContent = "Testler yuva 1'deki filamentle, profilinizi değiştirmeden basılır. Sonucu girince değer filament profiline yazılır."; return; }
  const C = CALIBS[key], F = state.slots[0].values;
  calibMode = { key, S: C.S, F: C.F, calib: typeof C.calib === 'function' ? C.calib(F) : C.calib };
  $('calibResult').hidden = !C.apply;
  $('calibHint').textContent = `${C.name} testi yüklü. Dilimleyip basın, sonra "Sonucu gir"e dokunun.`;
}
document.querySelectorAll('[data-calib]').forEach(b => b.addEventListener('click', () => {
  const key = b.dataset.calib, C = CALIBS[key];
  addParts(C.parts(), true, true);
  setCalib(key);
  setView('iso');
  dialog(C.name + ' testi', `<p>${escapeHtml(C.help)}</p>`, [[null, 'Tamam', 'primary']]);
}));
$('calibResult').addEventListener('click', async () => {
  if (!calibMode) return;
  const C = CALIBS[calibMode.key];
  const v = await dialog(C.name + ' sonucu', `<label class="hint">${escapeHtml(C.unit)}</label><input type="number" id="calibVal" min="${C.min}" max="${C.max}" step="${C.step}">`,
    [[null, 'Vazgeç'], [() => { const x = parseFloat($('calibVal').value); return isNaN(x) ? null : Math.min(C.max, Math.max(C.min, x)); }, 'Kaydet', 'primary']]);
  if (v === null || v === undefined) return;
  const sl = state.slots[0];
  const msg = C.apply(v, sl.values);
  saveState(); renderQuick(); if (state.cat === 'filament') renderSettings();
  toast(`${msg} → yuva 1 (${sl.name}) profiline yazıldı. Kalıcı olması için Ayarlar → Filament'ten "Farklı kaydet" ile kaydedin.`);
});

// Android: dosya yöneticisinden "Birlikte aç"
// Masaüstü: birden çok dosya ("Birlikte aç" ile seçilenler) — ilki tablayı değiştirir, diğerleri ayrı nesne olur
window.k1LoadMany = (list) => {
  const files = list.map(({ name, b64 }) => { const bin = atob(b64); const u8 = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i); return new File([u8], name || 'model.stl'); });
  loadFiles(files, true);
};
window.k1LoadBase64 = (name, b64) => {
  const bin = atob(b64); const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  loadFiles([new File([u8], name || 'model.stl')], true);
};

// ================================================================= dilimleme
let worker = null;
let preview = null;
const TYPE_INFO = [
  ['Dış duvar', 0xff8a3d], ['İç duvar', 0xffd23f], ['Katı dolgu', 0xb34ddb], ['Seyrek dolgu', 0xd9534f],
  ['Etek / kenarlık', 0x3fb8af], ['Boş hareket', 0x7aa7ff], ['Üst yüzey', 0xff4f8b], ['Destek', 0x46a35e],
  ['Destek arayüzü', 0x2e7d4a], ['Köprü', 0x4f8bd6], ['Ütüleme', 0xffb3c7], ['Temizleme kulesi', 0x9aa3ad], ['Boşluk doldurma', 0xf0f0f0],
];
const PV = 11;

function jobPaint(p) {
  if (!p.paint || p.role === 'negative') return undefined;
  const out = {}; let any = false;
  ['seam', 'support', 'color'].forEach(m => { const a = paintArr(p, m, false); if (a && a.some(v => v)) { out[m] = a.slice(); any = true; } });
  return any ? out : undefined;
}
function buildJob() {
  const S = Object.assign({}, state.printer.values, state.process.values);
  const fils = state.slots.map(sl => Object.assign({}, sl.values, { color: sl.color, name: sl.name }));
  const jobParts = parts.map(p => ({ name: p.name, slot: p.slot, flowMul: p.flowMul || 1, positions: worldGeom(p).attributes.position.array, role: p.role, paint: jobPaint(p),
    ranges: p.obj && p.obj.ranges && p.obj.ranges.length ? p.obj.ranges.map(r => ({ z0: r.z0, z1: r.z1, S: r.S })) : undefined }));
  const F = state.flush;
  // temizleme (purge) çizgisinin bittiği nokta: ilk katman oradan başlar
  try { const sl = startLineSegments().segs; if (sl.length) { const e = sl[sl.length - 1]; S.purgeEnd = [e[2], e[3]]; } } catch (e) { /* yok */ }
  // yazıcıda ADAPT_PURGE_MOD varsa: T yuvası yüklenip sıcaklık beklendikten sonra temizleme çizgisini çek
  try { const si = JSON.parse(S.startLineInfo || 'null'); if (si && si.adaptPurge && !/ADAPT_PURGE_MOD/i.test(S.startGcode || '')) S.startGcode = String(S.startGcode || '').replace(/\s+$/, '') + '\nADAPT_PURGE_MOD'; } catch (e) { /* yok */ }
  const job = { parts: jobParts, S, fils, flush: F && F.on ? F.m.map(row => row.map(v => Math.max(0, v * F.mult))) : null };
  if (calibMode) {
    Object.assign(S, calibMode.S || {});
    if (calibMode.F) Object.assign(fils[0], calibMode.F(fils[0]));
    job.calib = calibMode.calib || null;
  }
  return job;
}

function slice() {
  if (!parts.length || $('slice').disabled) return;
  const job = buildJob();
  if (job.S.thumbnail) {
    try { job.thumbnails = makeThumbnails([96, +job.S.thumbnailSize || 300]); }
    catch (e) { job.thumbnails = null; toast('Önizleme resmi oluşturulamadı: ' + e.message, true); }
  }
  if (worker) worker.terminate();
  $('busy').hidden = false; $('busyBar').style.width = '0%'; $('busyText').textContent = 'Hazırlanıyor…';
  updateButtons();
  startWorker(makeWorker(), job);
}
$('slice').addEventListener('click', slice);

function makeWorker() {
  if (window.K1_WORKER_SRC) {
    try { return new Worker(URL.createObjectURL(new Blob([window.K1_WORKER_SRC], { type: 'text/javascript' }))); }
    catch (e) { return mainThreadWorker(); }
  }
  return new Worker('slicer-worker.js');
}
// Çok çekirdek: yardımcı iş parçacıklarını sayfa açar (yerel dosyadan açılan sayfada iş parçacığı başka
// iş parçacığı açamıyor) ve her dilimlemede dilimleme iş parçacığına her yardımcı için doğrudan bir kanal verir.
let helpers = null;
function getHelpers() {
  if (helpers !== null) return helpers;
  helpers = [];
  try {
    const n = Math.min(8, (navigator.hardwareConcurrency || 2) - 1);
    if (n < 2 || typeof MessageChannel === 'undefined') return helpers;
    const url = window.K1_WORKER_SRC ? URL.createObjectURL(new Blob([window.K1_WORKER_SRC], { type: 'text/javascript' })) : 'slicer-worker.js';
    for (let i = 0; i < n; i++) helpers.push(new Worker(url));
  } catch (e) { helpers.forEach(h => h.terminate()); helpers = []; }
  return helpers;
}
function helperPorts() {
  return getHelpers().map(h => { const ch = new MessageChannel(); h.postMessage({ type: 'port' }, [ch.port2]); return ch.port1; });
}
function mainThreadWorker() {
  const w = { onmessage: null, onerror: null, terminate() { w.dead = true; } };
  w.postMessage = (msg) => setTimeout(() => {
    const send = (data) => { if (!w.dead && w.onmessage) w.onmessage({ data }); };
    try {
      const res = window.K1Slicer.slice(msg.job, (p, text) => send({ type: 'progress', p, text }));
      res.stats.ms = 0;
      send({ type: 'done', result: res });
    } catch (e) { send({ type: 'error', message: e && e.message ? e.message : String(e) }); }
  }, 50);
  return w;
}
function startWorker(w, job) {
  worker = w;
  let heard = false;
  const backup = window.K1Slicer ? { ...job, parts: job.parts.map(p => ({ ...p, positions: p.positions.slice() })) } : null;
  const done = () => { $('busy').hidden = true; updateButtons(); };
  worker.onmessage = (ev) => {
    heard = true;
    const m = ev.data;
    if (m.type === 'progress') { $('busyBar').style.width = (m.p * 100).toFixed(0) + '%'; $('busyText').textContent = m.text; }
    else if (m.type === 'done') { $('busy').hidden = true; onResult(m.result); worker.terminate(); worker = null; }
    else if (m.type === 'error') { done(); toast('Dilimleme hatası: ' + m.message, true); worker.terminate(); worker = null; }
  };
  worker.onerror = (e) => {
    if (!heard && backup) {
      worker.terminate();
      $('busyText').textContent = 'Dilimleniyor… (bu biraz sürebilir)';
      startWorker(mainThreadWorker(), backup);
      return;
    }
    done(); toast('Dilimleme hatası: ' + (e.message || 'bilinmeyen'), true);
  };
  const transfer = worker instanceof Worker ? job.parts.map(p => p.positions.buffer) : [];
  let ports = [];
  if (worker instanceof Worker) { try { ports = helperPorts(); } catch (e) { ports = []; } }
  worker.postMessage({ type: 'slice', job, ports }, transfer.concat(ports));
}

// Önizleme: her ekstrüzyon hareketi, gerçek genişlik ve yükseklikte, kesiti baklava biçimli bir prizma.
// Köşe normalleri sayesinde ışıkla yuvarlak bir ekstrüzyon gibi görünür. Çok büyük işlerde çizgiye düşer.
const RIBBON_LIMIT = 600000;
function buildPreview(res) {
  const pv = res.preview, nSeg = pv.length / PV;
  const isTravel = (i) => pv[i * PV + 6] === 5 || pv[i * PV + 8] <= 0;
  let nEx = 0;
  for (let i = 0; i < nSeg; i++) if (!isTravel(i)) nEx++;
  const group = new THREE.Group();
  // katman başına çizim aralıkları (segment indeksleri -> şerit ve boş hareket sayaçları)
  const exAt = new Uint32Array(nSeg + 1), trAt = new Uint32Array(nSeg + 1);
  for (let i = 0; i < nSeg; i++) { exAt[i + 1] = exAt[i] + (isTravel(i) ? 0 : 1); trAt[i + 1] = trAt[i] + (isTravel(i) ? 1 : 0); }
  const solid = nEx <= RIBBON_LIMIT;
  let exMesh = null;
  if (solid) {
    const V = 8, pos = new Float32Array(nEx * V * 3), nrm = new Int8Array(nEx * V * 3), col = new Uint8Array(nEx * V * 3);
    const idx = new Uint32Array(nEx * 24);
    let k = 0;
    // kesit: 0 sol, 1 üst, 2 sağ, 3 alt (başta), 4-7 aynı (sonda)
    const quads = [[0, 1], [1, 2], [2, 3], [3, 0]];
    for (let i = 0; i < nSeg; i++) {
      if (isTravel(i)) continue;
      const o = i * PV;
      let x1 = pv[o], y1 = pv[o + 1], z1 = pv[o + 2], x2 = pv[o + 3], y2 = pv[o + 4], z2 = pv[o + 5];
      const w = pv[o + 8], h = pv[o + 9];
      let dx = x2 - x1, dy = y2 - y1;
      const L = Math.hypot(dx, dy) || 1e-6; dx /= L; dy /= L;
      const ext = w * 0.45; // uçları uzat: köşelerde boşluk kalmasın
      x1 -= dx * ext; y1 -= dy * ext; x2 += dx * ext; y2 += dy * ext;
      const nx = -dy * w / 2, ny = dx * w / 2;
      const ends = [[x1, y1, z1], [x2, y2, z2]];
      const vb = k * V;
      ends.forEach(([x, y, z], e) => {
        const zc = z - h / 2;
        const vs = [[x + nx, y + ny, zc], [x, y, z], [x - nx, y - ny, zc], [x, y, z - h]];
        const ns = [[-dy, dx, 0], [0, 0, 1], [dy, -dx, 0], [0, 0, -1]];
        for (let j = 0; j < 4; j++) {
          const vi = (vb + e * 4 + j) * 3;
          pos[vi] = vs[j][0]; pos[vi + 1] = vs[j][1]; pos[vi + 2] = vs[j][2];
          nrm[vi] = Math.round(ns[j][0] * 127); nrm[vi + 1] = Math.round(ns[j][1] * 127); nrm[vi + 2] = Math.round(ns[j][2] * 127);
        }
      });
      const ib = k * 24;
      quads.forEach(([a, b2], q) => {
        const A = vb + a, B = vb + b2, C = vb + 4 + b2, D = vb + 4 + a;
        idx.set([A, B, C, A, C, D], ib + q * 6);
      });
      k++;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3, true));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3, true));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    exMesh = new THREE.Mesh(g, new THREE.MeshLambertMaterial({ vertexColors: true }));
  } else {
    const pos = new Float32Array(nEx * 6), col = new Uint8Array(nEx * 6);
    let k = 0;
    for (let i = 0; i < nSeg; i++) { if (isTravel(i)) continue; pos.set(pv.subarray(i * PV, i * PV + 6), k * 6); k++; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3, true));
    exMesh = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ vertexColors: true }));
  }
  group.add(exMesh);
  let trMesh = null;
  const nTr = nSeg - nEx;
  if (nTr) {
    const pos = new Float32Array(nTr * 6); let k = 0;
    for (let i = 0; i < nSeg; i++) if (isTravel(i)) { pos.set(pv.subarray(i * PV, i * PV + 6), k * 6); k++; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    trMesh = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x7aa7ff, transparent: true, opacity: 0.6 }));
    group.add(trMesh);
  }
  group.userData = { solid, exMesh, trMesh, exAt, trAt, layerIndex: res.layerIndex.concat([nSeg]), perEx: solid ? 24 : 2, perVert: solid ? 8 : 2 };
  return group;
}

function onResult(res) {
  wake(10);
  // düşük çözünürlüklü kavis uyarısı (bir kez)
  if (res.stats && res.stats.facets >= 6 && !state.process.values.smoothCurves && !onResult.facetTold) {
    onResult.facetTold = true;
    setTimeout(() => toast('Modelin kavisleri düşük çözünürlüklü: baskıda köşeli görünebilir. Ayarlar → Kalite → "Köşeli kavisleri yumuşat"ı açabilirsiniz.'), 1200);
  }
  result = res;
  result.name = gcodeName();
  clearPreviewObj();
  preview = buildPreview(res);
  scene.add(preview);
  showStartLine();
  if (!preview.userData.solid) toast('Model çok büyük; önizleme hafıza için çizgi olarak gösteriliyor.');
  const multi = res.stats.usedSlots && res.stats.usedSlots.length > 1;
  if (multi && state.colorBy !== 'slot') { state.colorBy = 'slot'; saveState(); }
  refreshPreviewColors();
  $('showModel').checked = false; partsGroup.visible = false;
  const L = res.layerZ.length;
  $('layer').max = L - 1; $('layer').value = L - 1; $('layerMax').textContent = L;
  $('layerbar').hidden = false;
  $('colorBy').hidden = false; $('colorBy').value = state.colorBy;
  updateLayer();
  updateButtons();
  setTab('view');
  const st = res.stats;
  const per = multi ? ' · ' + st.perSlot.filter(p => p.mm > 0).map(p => `<span class="sw" style="background:${state.slots[p.slot].color}"></span> ${p.grams.toFixed(1)} g`).join(' ') : '';
  $('stats').innerHTML = `Süre: <b>${fmtTime(st.time)}</b> · Filament: <b>${(st.filamentMm / 1000).toFixed(2)} m</b> (<b>${st.grams.toFixed(1)} g</b>)` +
    (st.cost > 0 ? ` · Maliyet: <b>${st.cost.toFixed(2)} ₺</b>` : '') +
    (multi ? ` · Renk değişimi: <b>${st.toolChanges}</b>` : '') + per +
    ` · Katman: <b>${st.layers}</b>` + (res.adaptive && res.layerH ? ` (uyarlanabilir ${Math.min(...res.layerH.slice(1)).toFixed(2)}–${Math.max(...res.layerH.slice(1)).toFixed(2)} mm)` : '') + (st.ms ? ` · ${(st.ms / 1000).toFixed(1)} sn${st.threads > 1 ? ` (${st.threads + 1} çekirdek)` : ''}` : '');
  $('sendHint').textContent = `${result.name} hazır (${fmtTime(st.time)}).`;
}

function refreshPreviewColors() {
  if (!preview || !result) return;
  const pv = result.preview, nSeg = pv.length / PV, U = preview.userData;
  const col = U.exMesh.geometry.attributes.color.array, per = U.perVert;
  const bySlot = state.colorBy === 'slot';
  const tcols = TYPE_INFO.map(t => new THREE.Color(t[1]));
  const scols = state.slots.map(s => new THREE.Color(s.color));
  let k = 0;
  for (let i = 0; i < nSeg; i++) {
    const t = pv[i * PV + 6];
    if (t === 5 || pv[i * PV + 8] <= 0) continue;
    const c = bySlot ? (scols[pv[i * PV + 7]] || scols[0]) : (tcols[t] || tcols[0]);
    const r = Math.round(c.r * 255), g = Math.round(c.g * 255), b = Math.round(c.b * 255);
    for (let v = 0; v < per; v++) { const o = (k * per + v) * 3; col[o] = r; col[o + 1] = g; col[o + 2] = b; }
    k++;
  }
  U.exMesh.geometry.attributes.color.needsUpdate = true;
  buildLegend();
}
function buildLegend() {
  const lg = $('legend');
  if (!result) { lg.hidden = true; return; }
  const pv = result.preview, present = new Set(), slots = new Set();
  for (let i = 6; i < pv.length; i += PV) { present.add(pv[i]); if (pv[i] !== 5) slots.add(pv[i + 1]); }
  const hex = (n) => '#' + n.toString(16).padStart(6, '0');
  lg.innerHTML = state.colorBy === 'slot'
    ? [...slots].sort().map(s => `<div><i style="background:${state.slots[s].color}"></i>Yuva ${s + 1}: ${escapeHtml(state.slots[s].name)}</div>`).join('')
    : TYPE_INFO.map((t, i) => present.has(i) && (i !== 5 || state.process.values.previewTravel) ? `<div><i style="background:${hex(t[1])}"></i>${t[0]}</div>` : '').join('');
  const sl = startLineSegments();
  if (sl.segs.length) lg.innerHTML += `<div><i style="background:${hex(START_LINE_COLOR)}"></i>Başlangıç çizgisi (yazıcı${sl.note === 'KAMP' ? ', KAMP' : ''})</div>`;
  if (sl.note === 'KAMP' && !state.printer.values.labelObjects) lg.innerHTML += '<div class="hint" style="max-width:200px">KAMP çizgiyi baskının hemen önüne çeksin istiyorsanız Ayarlar → Yazıcı → Nesne etiketle\'yi açın (yoksa sol alt köşeye çizer).</div>';
  else if (sl.note === 'creality') lg.innerHTML += '<div class="hint" style="max-width:190px">Başlangıç çizgisini yazıcı çiziyor, yeri okunamadı. Ayarlar → Yazıcı → Başlangıç çizgisi → Elle gir.</div>';
  lg.hidden = false;
}
$('colorBy').addEventListener('change', () => { state.colorBy = $('colorBy').value; saveState(); refreshPreviewColors(); });

// ---------------- kafa hareketi önizlemesi
let head = null;
function makeHead() {
  const g = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: 0x2fbf6c, roughness: 0.35, metalness: 0.4 });
  mat.depthTest = false; // nozul ucu basılan duvarların arasında kaybolmasın
  const tip = new THREE.Mesh(new THREE.ConeGeometry(2, 4, 28), mat);
  tip.rotation.x = -Math.PI / 2; tip.position.z = 2;            // sivri uç aşağıda, z=0'da
  tip.renderOrder = 10;
  const body = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.2, 7, 28),
    new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.3, metalness: 0.7, transparent: true, opacity: 0.55 }));
  body.rotation.x = Math.PI / 2; body.position.z = 4 + 3.5;
  g.add(tip, body);
  g.visible = false;
  scene.add(g);
  return g;
}
const MOVE_NAMES = TYPE_INFO.map(t => t[0]);
const playback = { on: false, acc: 0, last: 0 };
function moveCount(li) { const idx = preview.userData.layerIndex; return idx[li + 1] - idx[li]; }
function updateLayer(keepMove) {
  if (!preview) return;
  const li = parseInt($('layer').value, 10);
  const U = preview.userData, idx = U.layerIndex;
  const n = moveCount(li);
  $('move').max = n; $('moveMax').textContent = n;
  if (keepMove !== true) $('move').value = n;
  const m = Math.min(n, parseInt($('move').value, 10));
  const s0 = $('onlyLayer').checked ? idx[li] : 0, cur = idx[li] + m;
  const e0 = U.exAt[s0], e1 = U.exAt[cur];
  U.exMesh.geometry.setDrawRange(e0 * U.perEx, (e1 - e0) * U.perEx);
  const inMove = m < n || playback.on;
  if (U.trMesh) {
    const showAll = !!state.process.values.previewTravel;
    const t0 = showAll ? U.trAt[s0] : U.trAt[idx[li]], t1 = (showAll || inMove) ? U.trAt[cur] : t0;
    U.trMesh.geometry.setDrawRange(t0 * 2, (t1 - t0) * 2);
  }
  $('layerNum').textContent = li + 1;
  $('layerZ').textContent = result.layerZ[li].toFixed(2) + (result.adaptive && result.layerH ? ` (${result.layerH[li].toFixed(2)})` : '');
  $('moveNum').textContent = m;
  // kafa konumu ve hareket bilgisi
  if (!head) head = makeHead();
  head.visible = inMove;
  const pv = result.preview;
  const si = m > 0 ? cur - 1 : idx[li];
  if (si < pv.length / PV) {
    const o = si * PV, end = m > 0;
    head.position.set(pv[o + (end ? 3 : 0)], pv[o + (end ? 4 : 1)], pv[o + (end ? 5 : 2)]);
    const t = pv[o + 6];
    $('moveInfo').textContent = inMove
      ? `${MOVE_NAMES[t] || ''} · ${Math.round(pv[o + 10])} mm/s · X${head.position.x.toFixed(1)} Y${head.position.y.toFixed(1)} Z${head.position.z.toFixed(2)}`
      : '';
  }
}
function setMove(m) { $('move').value = Math.max(0, Math.min(+$('move').max, m)); updateLayer(true); }
$('move').addEventListener('input', () => { stopPlayback(); updateLayer(true); });
function stopPlayback() { playback.on = false; $('movePlay').classList.remove('on'); $('movePlay').textContent = '▶'; }
$('movePlay').addEventListener('click', () => {
  if (!preview) return;
  if (playback.on) { stopPlayback(); updateLayer(true); return; }
  // katmanın sonundaysak bu katmanın başından başla
  if (+$('move').value >= +$('move').max) $('move').value = 0;
  playback.on = true; playback.acc = 0; playback.last = performance.now();
  $('movePlay').classList.add('on'); $('movePlay').textContent = '❚❚';
  updateLayer(true);
});
// her karede: gerçek hareket sürelerine göre ilerle (uzunluk / hız × oynatma çarpanı)
function stepPlayback(now) {
  if (!playback.on || !preview) return;
  const dt = Math.min(0.1, (now - playback.last) / 1000); playback.last = now;
  playback.acc += dt * +$('moveSpeed').value;
  const pv = result.preview, idx = preview.userData.layerIndex;
  let li = +$('layer').value, m = +$('move').value, guard = 0;
  while (guard++ < 5000) {
    const n = moveCount(li);
    if (m >= n) {
      if (li >= +$('layer').max) { stopPlayback(); break; }
      li++; m = 0; $('layer').value = li; continue;
    }
    const o = (idx[li] + m) * PV;
    const d = Math.hypot(pv[o + 3] - pv[o], pv[o + 4] - pv[o + 1]);
    const dur = d / Math.max(1, pv[o + 10]);
    if (playback.acc < dur) break;
    playback.acc -= dur; m++;
  }
  $('move').value = m;
  updateLayer(true);
}
$('layer').addEventListener('input', () => { stopPlayback(); updateLayer(); });
$('onlyLayer').addEventListener('change', () => updateLayer(true));
$('layerUp').addEventListener('click', () => { stopPlayback(); const r = $('layer'); r.value = Math.min(+r.max, +r.value + 1); updateLayer(); });
$('layerDown').addEventListener('click', () => { stopPlayback(); const r = $('layer'); r.value = Math.max(0, +r.value - 1); updateLayer(); });
$('showModel').addEventListener('change', () => { partsGroup.visible = $('showModel').checked; });
window.addEventListener('keydown', e => {
  if (!preview || (e.target.tagName === 'INPUT' && e.target.type !== 'range') || e.target.tagName === 'TEXTAREA') return;
  const r = $('layer');
  if (e.key === 'ArrowUp') { r.value = Math.min(+r.max, +r.value + 1); updateLayer(); e.preventDefault(); }
  if (e.key === 'ArrowDown') { r.value = Math.max(0, +r.value - 1); updateLayer(); e.preventDefault(); }
  if (e.key === 'ArrowRight') { stopPlayback(); setMove(+$('move').value + 1); e.preventDefault(); }
  if (e.key === 'ArrowLeft') { stopPlayback(); setMove(+$('move').value - 1); e.preventDefault(); }
});

function clearPreviewObj() { stopPlayback(); if (head) head.visible = false; if (startLineObj) { scene.remove(startLineObj); startLineObj = null; } if (preview) { scene.remove(preview); preview.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); preview = null; } }
function clearPreview() {
  clearPreviewObj();
  result = null;
  $('layerbar').hidden = true; $('legend').hidden = true; $('colorBy').hidden = true;
  $('stats').textContent = '';
  $('sendHint').textContent = 'Önce modeli dilimleyin.';
  partsGroup.visible = true; $('showModel').checked = true;
  updateButtons();
}

// G-code önizleme resimleri (K1 ekranı ve Fluidd/Mainsail): OrcaSlicer'ın K1 Max profili gibi 96x96 ve 300x300 PNG.
// Ana çizicide, ekran dışı bir hedefe çizilir (ikinci bir WebGL bağlamı açmaz; Android WebView'de daha güvenilir).
function makeThumbnails(sizes) {
  const sc = new THREE.Scene();
  addLights(sc);
  const bb = new THREE.Box3();
  parts.forEach(p => { const m = new THREE.Mesh(p.geom, p.mesh.material); m.position.copy(p.mesh.position); m.rotation.copy(p.mesh.rotation); m.scale.copy(p.mesh.scale); sc.add(m); });
  objects.forEach(o => { if (o.box) bb.union(o.box); });
  const c = bb.getCenter(new THREE.Vector3()), r = Math.max(1, bb.getSize(new THREE.Vector3()).length() / 2);
  const cam = new THREE.PerspectiveCamera(35, 1, 0.1, 5000); cam.up.set(0, 0, 1);
  const d = r / Math.sin(THREE.MathUtils.degToRad(17.5)) * 1.05;
  cam.position.set(c.x - d * 0.5, c.y - d * 0.7, c.z + d * 0.5); cam.lookAt(c);
  const prevColor = renderer.getClearColor(new THREE.Color()), prevAlpha = renderer.getClearAlpha();
  const out = [];
  // doğrusal -> sRGB dönüşüm tablosu (çizim hedefi doğrusal renk uzayında)
  const lut = new Uint8ClampedArray(256);
  for (let i = 0; i < 256; i++) { const v = i / 255; lut[i] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055)); }
  try {
    renderer.setClearColor(0x000000, 0);
    sizes.forEach(size => {
      const R = Math.min(1024, size * 2); // 2x çizip küçült: kenar yumuşatma
      const rt = new THREE.WebGLRenderTarget(R, R);
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(sc, cam);
      const px = new Uint8Array(R * R * 4);
      renderer.readRenderTargetPixels(rt, 0, 0, R, R, px);
      renderer.setRenderTarget(null);
      rt.dispose();
      const big = document.createElement('canvas'); big.width = big.height = R;
      const bctx = big.getContext('2d'), img = bctx.createImageData(R, R);
      for (let y = 0; y < R; y++) for (let x = 0; x < R; x++) {
        const si = ((R - 1 - y) * R + x) * 4, di = (y * R + x) * 4; // dikey çevir
        img.data[di] = lut[px[si]]; img.data[di + 1] = lut[px[si + 1]]; img.data[di + 2] = lut[px[si + 2]]; img.data[di + 3] = px[si + 3];
      }
      bctx.putImageData(img, 0, 0);
      const cv = document.createElement('canvas'); cv.width = cv.height = size;
      const ctx = cv.getContext('2d'); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(big, 0, 0, size, size);
      out.push({ w: size, h: size, b64: cv.toDataURL('image/png').split(',')[1] });
    });
  } finally {
    renderer.setRenderTarget(null);
    renderer.setClearColor(prevColor, prevAlpha);
  }
  return out;
}

// ================================================================= dosya çıktısı
function gcodeName() {
  const F = state.slots[parts[0] ? parts[0].slot : 0].values;
  const nm = parts.length ? parts[0].name.replace(/ #\d+$/, '') : 'model';
  const used = new Set(parts.map(p => p.slot));
  const t = result ? fmtTime(result.stats.time).replace(/\s/g, '') : '';
  return `${nm}_K1Max_${used.size > 1 ? used.size + 'renk' : F.filamentType}_${state.process.values.layerHeight}mm_${t}.gcode`.replace(/[^\w.\-çğıöşüÇĞİÖŞÜ]/g, '_');
}
$('download').addEventListener('click', () => { if (result) download(new Blob([result.gcode], { type: 'text/plain' }), result.name); });

function download(blob, name) {
  if (bridge && !/^(text|application\/json)/.test(blob.type || 'text/plain')) {
    // ikili dosya (3MF): base64 parçalarıyla aktar
    if (!bridge.blobAppend64) { toast('Bu uygulama sürümü ikili dosya kaydedemiyor; uygulamayı güncelleyin.', true); return; }
    blob.arrayBuffer().then(buf => {
      const u8 = new Uint8Array(buf), CH = 384 * 1024;
      if (!bridge.blobBegin('bin')) throw new Error('geçici dosya oluşturulamadı');
      for (let i = 0; i < u8.length; i += CH) {
        const part = u8.subarray(i, i + CH); let bin = '';
        for (let j = 0; j < part.length; j += 8192) bin += String.fromCharCode.apply(null, part.subarray(j, j + 8192));
        if (!bridge.blobAppend64('bin', btoa(bin))) throw new Error('geçici dosyaya yazılamadı');
      }
      toast(bridge.saveBlob(name, 'bin'));
    }).catch(e => toast('Kaydedilemedi: ' + e.message, true));
    return;
  }
  if (bridge) {
    blob.text().then(t => {
      try { toast(bridge.blobBegin ? bridge.saveBlob(name, toBlob(t)) : bridge.saveFile(name, t)); }
      catch (e) { toast('Kaydedilemedi: ' + e.message, true); }
    });
    return;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ================================================================= cihaz (Moonraker)
const dev = { connected: false, base: '', timer: null, state: null };
function syncDeviceFields() {
  $('devIp').value = state.printer.values.hostIp || '';
  $('devPort').value = state.printer.values.hostPort || 7125;
}
function saveDeviceFields() {
  state.printer.values.hostIp = $('devIp').value.trim();
  state.printer.values.hostPort = +$('devPort').value || 7125;
  saveState();
}
$('devIp').addEventListener('change', () => { saveDeviceFields(); disconnect(); });
$('devPort').addEventListener('change', () => { saveDeviceFields(); disconnect(); });

let httpSeq = 0;
const httpPending = new Map();
window.k1HttpCb = (id, status, text) => {
  const p = httpPending.get(id); if (!p) return;
  httpPending.delete(id);
  if (status < 0) p.reject(new Error(text || 'bağlantı hatası')); else p.resolve({ status, text });
};
window.k1HttpProgress = (id, f) => { const p = httpPending.get(id); if (p && p.onProgress) p.onProgress(f); };

function http(method, url, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  const key = state.printer.values.apiKey;
  if (key) headers['X-Api-Key'] = key;
  if (bridge && bridge.http) {
    return new Promise((resolve, reject) => {
      const id = 'h' + (++httpSeq);
      httpPending.set(id, { resolve, reject, onProgress: opts.onProgress });
      const meta = { method, url, headers, timeout: opts.timeout || 8000,
        upload: opts.upload ? { field: 'file', filename: opts.upload.name, fields: opts.upload.fields || {} } : null };
      let body = opts.body || '';
      if (opts.upload) {
        // büyük G-code'u köprüden tek parça geçirmek yerine geçici dosyaya parça parça yaz
        if (bridge.blobBegin) {
          try { meta.upload.blob = toBlob(opts.upload.content, 'upload'); }
          catch (e) { httpPending.delete(id); reject(e); return; }
        } else body = opts.upload.content;
      }
      bridge.http(id, JSON.stringify(meta), body);
    });
  }
  return new Promise((resolve, reject) => {
    const x = new XMLHttpRequest();
    x.open(method, url);
    x.timeout = opts.timeout || 8000;
    Object.entries(headers).forEach(([k, v]) => x.setRequestHeader(k, v));
    x.onload = () => resolve({ status: x.status, text: x.responseText });
    x.onerror = () => reject(new Error('cors'));
    x.ontimeout = () => reject(new Error('zaman aşımı'));
    if (opts.onProgress && x.upload) x.upload.onprogress = (e) => { if (e.lengthComputable) opts.onProgress(e.loaded / e.total); };
    if (opts.upload) {
      const fd = new FormData();
      Object.entries(opts.upload.fields || {}).forEach(([k, v]) => fd.append(k, v));
      fd.append('file', new Blob([opts.upload.content], { type: 'text/plain' }), opts.upload.name);
      x.send(fd);
    } else x.send(opts.body || null);
  });
}
const json = (r) => { try { return JSON.parse(r.text); } catch (e) { return null; } };

async function tryConnect(ip, port) {
  const base = `http://${ip}:${port}`;
  const r = await http('GET', base + '/server/info', { timeout: 4000 });
  const j = json(r);
  if (r.status !== 200 || !j || !j.result) throw new Error('Moonraker yanıt vermedi (HTTP ' + r.status + ')');
  return { base, info: j.result };
}
async function connect(silent) {
  saveDeviceFields();
  const ip = state.printer.values.hostIp;
  if (!ip) { if (!silent) toast('Önce yazıcının IP adresini girin ya da "Ağda ara"ya dokunun.', true); return false; }
  $('devHint').textContent = 'Bağlanılıyor…';
  const ports = [state.printer.values.hostPort || 7125, 7125, 4408, 4409, 80].filter((v, i, a) => a.indexOf(v) === i);
  let lastErr = null;
  for (const port of ports) {
    try {
      const { base, info } = await tryConnect(ip, port);
      dev.connected = true; dev.base = base;
      if (port !== state.printer.values.hostPort) { state.printer.values.hostPort = port; $('devPort').value = port; saveState(); }
      $('devHint').innerHTML = `Bağlandı: <b>${escapeHtml(ip)}:${port}</b> · Klipper: ${escapeHtml(info.klippy_state || '?')}`;
      $('devStatusCard').hidden = false; $('camCard').hidden = false;
      pollStatus(); startPolling();
      learnFromHistory();
      detectStartLine();
      updateButtons();
      return true;
    } catch (e) {
      lastErr = e;
      if (e.message === 'cors') break; // tarayıcı engeli: diğer portları denemek anlamsız
    }
  }
  dev.connected = false;
  $('devStatusCard').hidden = true;
  if (lastErr && lastErr.message === 'cors' && !bridge && !window.k1Desktop) {
    $('devHint').innerHTML = 'Yazıcıya ulaşılamadı ya da tarayıcı güvenliği yanıtı okumayı engelledi. Durum bilgisi için Android uygulamasını kullanın. ' +
      'Dosya göndermeyi yine de deneyebilirsiniz (sonucu Fluidd\'den kontrol edin).';
  } else {
    $('devHint').textContent = `Bağlanılamadı (${lastErr ? lastErr.message : 'bilinmeyen'}). IP adresini, telefonun yazıcıyla aynı Wi-Fi ağında olduğunu ve Moonraker'ın çalıştığını kontrol edin.`;
  }
  updateButtons();
  return false;
}
// CFS yuvaları: uygulamadaki yuva ayarları (renk + filament), son dilimlemede kullanılanlar vurgulanır
function renderLiveSlots(active) {
  const used = parts.length ? new Set(parts.map(p => p.slot)) : null;
  $('stSlots').innerHTML = state.slots.map((sl, i) => `<span class="${active && used && used.has(i) ? 'on' : ''}" title="Yuva ${i + 1}"><i style="background:${sl.color}"></i>${i + 1} · ${(sl.name || '').replace(/[<>&]/g, '')}</span>`).join('');
}
function disconnect() { dev.objs = null; dev.connected = false; stopPolling(); camStop(); $('devStatusCard').hidden = true; $('camCard').hidden = true; updateButtons(); }
$('devConnect').addEventListener('click', () => connect(false));

const STATE_TR = { standby: 'Hazır', printing: 'Basıyor', paused: 'Duraklatıldı', complete: 'Tamamlandı', cancelled: 'İptal edildi', error: 'Hata' };
async function pollStatus() {
  if (!dev.connected) return;
  try {
    if (!dev.objs) {   // yazıcının nesneleri (hazne sensörü, ışık) bağlantı başına bir kez
      try { dev.objs = (json(await http('GET', dev.base + '/printer/objects/list', { timeout: 4000 })).result || {}).objects || []; } catch (e) { dev.objs = []; }
      dev.chamberObj = dev.objs.find(o => /^temperature_sensor .*chamber/i.test(o)) || dev.objs.find(o => /^(heater_generic|temperature_sensor) .*(box|hazne|enclosure)/i.test(o)) || null;
      dev.lightObj = dev.objs.find(o => /^output_pin (led|light|caselight|case_light)$/i.test(o)) || null;
      // K1: parça fanı [fan] değil, output_pin fan0 (0–255 PWM değeri 0–1 olarak raporlanır)
      dev.fanObj = dev.objs.includes('fan') ? 'fan' : (dev.objs.find(o => /^output_pin fan0$/i.test(o)) || null);
      $('devLight').hidden = !dev.lightObj;
    }
    const extra = [dev.chamberObj, dev.lightObj, dev.fanObj].filter(o => o && dev.objs.includes(o)).map(encodeURIComponent);
    const r = await http('GET', dev.base + '/printer/objects/query?print_stats&display_status&extruder&heater_bed' + (extra.length ? '&' + extra.join('&') : ''), { timeout: 4000 });
    const st = json(r).result.status;
    dev.state = st.print_stats.state;
    $('stState').textContent = STATE_TR[dev.state] || dev.state;
    $('stNozzle').textContent = `${Math.round(st.extruder.temperature)}/${Math.round(st.extruder.target)}°`;
    $('stBed').textContent = `${Math.round(st.heater_bed.temperature)}/${Math.round(st.heater_bed.target)}°`;
    const prog = st.display_status ? st.display_status.progress : 0;
    $('stProg').textContent = Math.round(prog * 100) + '%';
    $('stBar').style.width = (prog * 100).toFixed(1) + '%';
    const ps = st.print_stats, info = ps.info || {}, active = dev.state === 'printing' || dev.state === 'paused';
    const left = active && prog > 0.02 && ps.print_duration > 60 ? ps.print_duration / prog - ps.print_duration : 0;
    $('stFile').textContent = (ps.filename ? 'Dosya: ' + ps.filename : '') +
      (left ? (ps.filename ? ' · ' : '') + `Kalan ~${fmtTime(left)}` : '') + (dev.state === 'complete' && ps.print_duration ? ` · Süre ${fmtTime(ps.print_duration)}` : '');
    $('stLayer').textContent = info.total_layer ? `${info.current_layer || 0}/${info.total_layer}` : '–';
    $('stEnd').textContent = left ? new Date(Date.now() + left * 1000).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' }) : '–';
    const ch = dev.chamberObj && st[dev.chamberObj];
    $('stChamber').textContent = ch && ch.temperature != null ? Math.round(ch.temperature) + '°' : '–';
    const fo = dev.fanObj && st[dev.fanObj], fv = fo ? (fo.speed != null ? fo.speed : fo.value) : null;
    $('stFan').textContent = fv != null ? Math.round(fv * 100) + '%' : '–';
    if (dev.lightObj && st[dev.lightObj]) { dev.lightOn = st[dev.lightObj].value > 0; $('devLight').textContent = dev.lightOn ? 'Işığı kapat' : 'Işığı aç'; }
    renderLiveSlots(active);
    printEvent(dev.state, ps);
    $('devPause').disabled = dev.state !== 'printing';
    $('devResume').disabled = dev.state !== 'paused';
    $('devCancel').disabled = !(dev.state === 'printing' || dev.state === 'paused');
    dev.fail = 0;
  } catch (e) {
    $('stState').textContent = 'Bağlantı yok';
    dev.fail = (dev.fail || 0) + 1;
    if (dev.fail >= 2) { dev.fail = 0; dev.connected = false; connect(true); } // kopan bağlantıyı sessizce yeniden kur
  }
}
// Uygulamaya/sekmeye geri dönünce bağlantıyı tazele
document.addEventListener('visibilitychange', () => {
  if (document.hidden || !state.printer.values.hostIp) return;
  if (dev.connected) pollStatus(); else connect(true);
});
function startPolling() {
  stopPolling(); let tick = 0;
  dev.timer = setInterval(() => {
    tick++;
    // masaüstü programı simge durumundayken de (30 sn'de bir) yokla: baskı bitince bildirim gelsin
    if (document.hidden) { if (window.k1Desktop && tick % 10 === 0) pollStatus(); return; }
    if (document.body.dataset.tab === 'device' || window.innerWidth > 820) pollStatus();
  }, 3000);
}
function stopPolling() { if (dev.timer) clearInterval(dev.timer); dev.timer = null; }
// ---------------- baskı bildirimleri
const NOTIFY_KEY = 'k1max-notify';
const notifyOn = () => store.get(NOTIFY_KEY) !== '0';
function printEvent(stateNow, ps) {
  const prev = dev.lastState; dev.lastState = stateNow;
  if (!notifyOn()) return;
  const active = stateNow === 'printing' || stateNow === 'paused';
  // Android: uygulama kapalıyken de yazıcıyı izleyen yerel takipçi
  if (bridge && bridge.watchPrint) { if (active && prev !== stateNow) bridge.watchPrint(dev.base, true); return; }
  // tarayıcı: sayfa açıkken durum değişince bildirim
  if (!(prev === 'printing' || prev === 'paused') || active || !prev) return;
  const name = (ps.filename || '').replace(/\.gcode$/i, '');
  const msg = { complete: ['Baskı tamamlandı ✓', name + ' · ' + fmtTime(ps.print_duration || 0)], cancelled: ['Baskı iptal edildi', name], error: ['Baskı hatası!', name + ' ' + (ps.message || '')] }[stateNow];
  if (!msg) return;
  toast(msg[0] + ' — ' + msg[1], stateNow === 'error');
  try { if (window.Notification && Notification.permission === 'granted') new Notification(msg[0], { body: msg[1], icon: 'icons/icon-192.png' }); } catch (e) { /* desteklenmiyor */ }
}
function renderNotify() {
  $('notifyOn').checked = notifyOn();
  $('notifyHint').textContent = bridge
    ? (bridge.watchPrint ? 'Baskı başlayınca telefon yazıcıyı dakikada bir yoklar; uygulama kapalı olsa da ilerleme ve sonuç bildirimi gelir (telefon uykudayken aralık uzayabilir).' : 'Bu uygulama sürümü arka plan bildirimini desteklemiyor; uygulamayı güncelleyin.')
    : window.k1Desktop ? 'Program açıkken (simge durumuna küçültülmüş olsa da) Windows bildirimi gelir. Program kapalıyken bildirim için Android uygulamasını kullanın.'
    : 'Tarayıcıda bildirim yalnızca bu sayfa açıkken gelir. Uygulama kapalıyken bildirim için Android uygulamasını kullanın.';
}
$('notifyOn').addEventListener('change', async () => {
  const on = $('notifyOn').checked;
  store.set(NOTIFY_KEY, on ? '1' : '0');
  if (!on && bridge && bridge.watchPrint) bridge.watchPrint('', false);
  if (on && bridge && bridge.watchPrint && (dev.state === 'printing' || dev.state === 'paused')) bridge.watchPrint(dev.base, true);
  if (on && !bridge && window.Notification && Notification.permission === 'default') { try { await Notification.requestPermission(); } catch (e) { /* yok */ } }
});
renderNotify();
// bildirime dokununca Cihaz sekmesini aç
window.k1OpenTab = (t) => { setTab(t); if (state.printer.values.hostIp && !dev.connected) connect(true); };

// ---------------- kamera
const cam = { on: false, url: '', snap: '', timer: null };
function camStop() {
  cam.on = false; if (cam.timer) clearInterval(cam.timer); cam.timer = null;
  const img = $('camImg'); img.onload = img.onerror = null; img.removeAttribute('src');
  $('camBox').hidden = true; $('camBox').classList.remove('full'); $('camFull').hidden = true; $('camToggle').textContent = 'Kamerayı aç';
}
// Moonraker'ın kamera listesinden ve K1'in bilinen adreslerinden aday URL'ler
async function camCandidates() {
  const host = state.printer.values.hostIp, list = [];
  const abs = (u, port) => /^https?:\/\//i.test(u) ? u : `http://${host}${port ? ':' + port : ''}${u.startsWith('/') ? '' : '/'}${u}`;
  try {
    const r = await http('GET', dev.base + '/server/webcams/list', { timeout: 4000 });
    const cams = (((json(r) || {}).result || {}).webcams || []).filter(c => c.enabled !== false);
    cams.forEach(c => {
      const ports = /^https?:/i.test(c.stream_url || '') ? [0] : [4408, 0, 4409];
      ports.forEach(pt => {
        if (c.stream_url) list.push({ kind: 'stream', url: abs(c.stream_url, pt), name: c.name });
        if (c.snapshot_url) list.push({ kind: 'snap', url: abs(c.snapshot_url, pt), name: c.name });
      });
    });
  } catch (e) { /* liste yok */ }
  list.push({ kind: 'stream', url: `http://${host}:8080/?action=stream` }, { kind: 'snap', url: `http://${host}:8080/?action=snapshot` },
    { kind: 'stream', url: `http://${host}:4408/webcam/?action=stream` }, { kind: 'snap', url: `http://${host}:4408/webcam/?action=snapshot` });
  return list.filter((c, i, a) => a.findIndex(d => d.url === c.url) === i);
}
function tryImg(url, ms) {
  return new Promise(res => {
    const im = new Image(); let done = false;
    const fin = (ok) => { if (done) return; done = true; im.onload = im.onerror = null; if (!ok) im.src = ''; res(ok ? im : null); };
    im.onload = () => fin(im.naturalWidth > 0); im.onerror = () => fin(false);
    setTimeout(() => fin(false), ms);
    im.src = url + (url.includes('?') ? '&' : '?') + '_t=' + Date.now();
  });
}
$('camToggle').addEventListener('click', async () => {
  if (cam.on) { camStop(); return; }
  cam.on = true; $('camToggle').textContent = 'Kamerayı kapat'; $('camHint').textContent = 'Kamera aranıyor…';
  const cands = await camCandidates();
  // önce akış (MJPEG), olmazsa saniyede bir anlık görüntü
  for (const kind of ['stream', 'snap']) {
    for (const c of cands.filter(x => x.kind === kind)) {
      if (!cam.on) return;
      const ok = await tryImg(c.url, kind === 'stream' ? 5000 : 4000);
      if (ok) { ok.src = ''; return camShow(c); }
    }
  }
  camStop();
  $('camHint').textContent = 'Kamera bulunamadı. Fluidd → Ayarlar → Kameralar bölümünde bir kamera tanımlı olduğundan emin olun.' + (location.protocol === 'https:' && !bridge ? ' (HTTPS sayfası yerel http kamerasını engelliyor olabilir; Android uygulamasını ya da çevrimdışı HTML dosyasını deneyin.)' : '');
});
function camShow(c) {
  const img = $('camImg');
  $('camBox').hidden = false; $('camFull').hidden = false;
  $('camHint').textContent = (c.name ? c.name + ' · ' : '') + (c.kind === 'stream' ? 'canlı akış' : 'anlık görüntü (saniyede bir)');
  const bust = () => c.url + (c.url.includes('?') ? '&' : '?') + '_t=' + Date.now();
  img.onerror = () => { if (cam.on && c.kind === 'stream') setTimeout(() => { if (cam.on) img.src = bust(); }, 2000); };
  img.src = bust();
  if (c.kind === 'snap') cam.timer = setInterval(() => { if (!document.hidden) img.src = bust(); }, 1000);
}
$('camFull').addEventListener('click', () => $('camBox').classList.toggle('full'));
$('camBox').addEventListener('click', () => $('camBox').classList.remove('full'));
document.addEventListener('visibilitychange', () => { if (document.hidden && cam.on) camStop(); });

async function printerCmd(path, okMsg) {
  try {
    const r = await http('POST', dev.base + path, { timeout: 6000 });
    if (r.status === 200) toast(okMsg); else toast('Yazıcı komutu reddetti (HTTP ' + r.status + ').', true);
  } catch (e) { toast('Komut gönderilemedi: ' + e.message, true); }
  setTimeout(pollStatus, 800);
}
// ---------------- yazıcının başlangıç (temizleme) çizgisi: START_PRINT makrosundan bul
// Sonuç yazıcı ayarlarına kaydedilir (bağlantı yokken de önizlemede görünsün).
async function detectStartLine() {
  try {
    const r = await http('GET', dev.base + '/printer/objects/query?configfile=config', { timeout: 8000 });
    const cfg = ((((json(r) || {}).result || {}).status || {}).configfile || {}).config || {};
    const macros = {};
    Object.keys(cfg).forEach(k => { const m = k.match(/^gcode_macro\s+(\S+)$/i); if (m) macros[m[1].toLowerCase()] = cfg[k]; });
    dev.timelapseMacro = !!macros.timelapse_take_frame;
    const start = macros.start_print;
    if (!start || !start.gcode) return;
    let info = null;
    const segs = [], pos = { x: null, y: null, z: 0.3, rel: false };
    const walk = (name, depth) => {
      const mac = macros[name]; if (!mac || depth > 4 || info) return;
      String(mac.gcode || '').split('\n').forEach(line => {
        if (info) return;
        const l = line.replace(/;.*$/, '').trim(); if (!l || l.startsWith('{')) return;
        const cmd = l.split(/\s+/)[0].toUpperCase();
        if (cmd === 'LINE_PURGE' && macros.line_purge) {
          const k = macros._kamp_settings || {};
          const num2 = (v, d) => { const x = parseFloat(v); return isNaN(x) ? d : x; };
          info = { kind: 'kamp', margin: num2(k.variable_purge_margin, 10), amount: num2(k.variable_purge_amount, 30), height: num2(k.variable_purge_height, 0.8) };
          return;
        }
        if (cmd === 'CX_PRINT_DRAW_ONE_LINE') { if (!segs.length) info = { kind: 'creality' }; return; }
        if (cmd === 'G90') pos.rel = false; else if (cmd === 'G91') pos.rel = true;
        if ((cmd === 'G1' || cmd === 'G0') && !/\{/.test(l)) {
          const g = (c) => { const m = l.match(new RegExp('\\b' + c + '(-?[\\d.]+)', 'i')); return m ? +m[1] : null; };
          const X = g('X'), Y = g('Y'), Z = g('Z'), E = g('E');
          const nx = X === null ? pos.x : (pos.rel ? (pos.x || 0) + X : X), ny = Y === null ? pos.y : (pos.rel ? (pos.y || 0) + Y : Y);
          if (Z !== null) pos.z = pos.rel ? pos.z + Z : Z;
          if (E !== null && E > 0 && pos.x !== null && nx !== null && (nx !== pos.x || ny !== pos.y)) segs.push([pos.x, pos.y, nx, ny, pos.z]);
          pos.x = nx; pos.y = ny;
        }
        if (/^[A-Z_][A-Z0-9_]*$/.test(cmd) && macros[cmd.toLowerCase()] && cmd !== 'START_PRINT') walk(cmd.toLowerCase(), depth + 1);
      });
    };
    walk('start_print', 0);
    // CFS'li Helper Script çatalı: temizleme çizgisi START_PRINT'ten ayrılıp ADAPT_PURGE_MOD'a taşınmış (filament yüklendikten sonra çağrılır)
    const adaptPurge = !!macros.adapt_purge_mod;
    if (adaptPurge && !info && !segs.length) walk('adapt_purge_mod', 1);
    if (!info && segs.length) info = { kind: 'gcode', segs };
    if (!info) info = { kind: 'none' };
    if (adaptPurge) info.adaptPurge = true;
    const txt = JSON.stringify(info);
    if (adaptPurge && !/"adaptPurge"/.test(state.printer.values.startLineInfo || '')) toast('Yazıcıda ADAPT_PURGE_MOD bulundu: temizleme çizgisi filament yüklendikten sonra çekilecek.');
    if (state.printer.values.startLineInfo !== txt) { state.printer.values.startLineInfo = txt; saveState(); if (result) showStartLine(); }
  } catch (e) { /* yapılandırma okunamadı: kayıtlı bilgi kullanılır */ }
}
// önizlemede gösterilecek çizgi parçaları [[x1,y1,x2,y2,z], ...] ve açıklaması
function startLineSegments() {
  const v = state.printer.values, mode = v.startLineMode || 'auto';
  if (mode === 'none') return { segs: [], note: '' };
  if (mode === 'manual') {
    const n = String(v.startLineManual || '').split(/[,;\s]+/).map(parseFloat).filter(x => !isNaN(x));
    return n.length >= 4 ? { segs: [[n[0], n[1], n[2], n[3], 0.3]], note: 'elle' } : { segs: [], note: '' };
  }
  let info = null; try { info = JSON.parse(v.startLineInfo || 'null'); } catch (e) { info = null; }
  if (!info) return { segs: [], note: 'bilinmiyor' };
  if (info.kind === 'gcode') return { segs: info.segs, note: 'makro' };
  if (info.kind === 'kamp') {
    // KAMP Line_Purge: nesnelerin (EXCLUDE_OBJECT) kapladığı alanın önüne, yoksa sol kenara
    let xmin = 0, xmax = 0, ymin = 0, ymax = 0;
    if (state.printer.values.labelObjects && objects.some(o => o.box)) {
      xmin = Infinity; ymin = Infinity; xmax = -Infinity; ymax = -Infinity;
      objects.forEach(o => { if (!o.box) return; xmin = Math.min(xmin, o.box.min.x); ymin = Math.min(ymin, o.box.min.y); xmax = Math.max(xmax, o.box.max.x); ymax = Math.max(ymax, o.box.max.y); });
    }
    const A = info.amount, detect = xmin + xmax + ymin + ymax;
    let xc = Math.max((xmax + xmin) / 2 - A / 2, 0), yc = Math.max((ymax + ymin) / 2 - A / 2, 0);
    if ((xc === 0 && yc === 0) || detect === 0) { xc = 10; yc = 10; }
    const xo = Math.max(xmin - info.margin, 0), yo = Math.max(ymin - info.margin, 0);
    const seg = yo > 0 ? [xc, yo, xc + A, yo, info.height] : [xo, yc, xo, yc + A, info.height];
    return { segs: [seg], note: 'KAMP' };
  }
  return { segs: [], note: info.kind === 'creality' ? 'creality' : 'bilinmiyor' };
}
let startLineObj = null;
function showStartLine() {
  if (startLineObj) { scene.remove(startLineObj); startLineObj.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); }); startLineObj = null; }
  if (!result) return;
  const { segs } = startLineSegments();
  if (!segs.length) return;
  startLineObj = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ color: START_LINE_COLOR, roughness: 0.5 });
  segs.forEach(([x1, y1, x2, y2, z]) => {
    const len = Math.hypot(x2 - x1, y2 - y1); if (len < 0.1) return;
    const m = new THREE.Mesh(new THREE.BoxGeometry(len, 0.8, Math.max(0.2, z || 0.3)), mat);
    m.position.set((x1 + x2) / 2, (y1 + y2) / 2, Math.max(0.2, z || 0.3) / 2);
    m.rotation.z = Math.atan2(y2 - y1, x2 - x1);
    startLineObj.add(m);
  });
  scene.add(startLineObj); wake(3);
}
const START_LINE_COLOR = 0xff3df0;

// ---------------- süre tahminini yazıcının baskı geçmişinden öğren
let learned = null;
async function learnFromHistory() {
  try {
    const r = await http('GET', dev.base + '/server/history/list?limit=100&order=desc', { timeout: 6000 });
    const jobs = ((json(r) || {}).result || {}).jobs || [];
    const pv = state.printer.values, curScale = +pv.timeScale || 1, curStart = +pv.startupTime || 0;
    // yalnızca bu dilimleyiciyle dilimlenmiş, tamamlanmış baskılar
    const pts = jobs.filter(j => j.status === 'completed' && j.metadata && /K1MaxDilimleyici/i.test(j.metadata.slicer || '') &&
      j.metadata.estimated_time > 60 && j.print_duration > 60)
      .map(j => ({ est: (j.metadata.estimated_time - curStart) / curScale, act: j.print_duration, name: j.filename }));
    $('learnCard').hidden = false;
    if (pts.length < 2) {
      $('learnHint').textContent = pts.length ? '1 baskı bulundu; öğrenmek için en az 2 tamamlanmış baskı gerekiyor.' : 'Bu dilimleyiciyle basılmış tamamlanmış baskı henüz yok. Birkaç baskıdan sonra tahmin kendini düzeltebilecek.';
      $('learnApply').hidden = true; learned = null; return;
    }
    // gerçek = a × ham tahmin + b (en küçük kareler); az veri ya da tutarsızlıkta yalnızca oran
    let a, b = 0;
    const n = pts.length, mx = pts.reduce((s2, p) => s2 + p.est, 0) / n, my = pts.reduce((s2, p) => s2 + p.act, 0) / n;
    const sxx = pts.reduce((s2, p) => s2 + (p.est - mx) ** 2, 0), sxy = pts.reduce((s2, p) => s2 + (p.est - mx) * (p.act - my), 0);
    if (n >= 3 && sxx > 1e-6) { a = sxy / sxx; b = my - a * mx; }
    if (!(n >= 3) || !(a > 0.4 && a < 3) || b < 0 || b > 1200) {
      const ratios = pts.map(p => p.act / p.est).sort((x, y) => x - y); a = ratios[Math.floor(n / 2)]; b = 0;
    }
    a = Math.min(3, Math.max(0.3, a)); b = Math.min(1200, Math.max(0, b));
    const errNow = pts.reduce((s2, p) => s2 + ((p.est * curScale + curStart) / p.act - 1), 0) / n * 100;
    const errNew = pts.reduce((s2, p) => s2 + (Math.abs((p.est * a + b) / p.act - 1)), 0) / n * 100;
    learned = { a: Math.round(a * 1000) / 1000, b: Math.round(b) };
    $('learnHint').innerHTML = `${n} tamamlanmış baskıya göre şu anki tahmin ortalama <b>%${Math.abs(errNow).toFixed(0)} ${errNow < 0 ? 'kısa' : 'uzun'}</b> kalıyor. ` +
      `Düzeltmeyle ortalama hata yaklaşık %${errNew.toFixed(0)} olur (oran ×${learned.a}, sabit ek ${Math.round(learned.b / 60)} dk).`;
    $('learnApply').hidden = Math.abs(learned.a - curScale) < 0.01 && Math.abs(learned.b - curStart) < 30;
  } catch (e) { $('learnCard').hidden = true; }
}
$('learnApply').addEventListener('click', () => {
  if (!learned) return;
  state.printer.values.timeScale = learned.a; state.printer.values.startupTime = learned.b;
  saveState(); renderSettings(); invalidate(); $('learnApply').hidden = true;
  toast('Süre tahmini düzeltildi. Yeni dilimlemelerde geçerli.');
});
$('learnReset').addEventListener('click', () => {
  state.printer.values.timeScale = 1; state.printer.values.startupTime = 0;
  saveState(); renderSettings(); invalidate(); learnFromHistory(); toast('Süre tahmini düzeltmesi sıfırlandı.');
});

$('devPause').addEventListener('click', () => printerCmd('/printer/print/pause', 'Duraklatılıyor…'));
$('devResume').addEventListener('click', () => printerCmd('/printer/print/resume', 'Devam ediliyor…'));
$('devCancel').addEventListener('click', async () => {
  if (await confirmDlg('Baskıyı iptal et', 'Devam eden baskı iptal edilsin mi?', 'İptal et')) printerCmd('/printer/print/cancel', 'İptal ediliyor…');
});
$('devLight').addEventListener('click', async () => {
  if (!dev.lightObj) return;
  const pin = dev.lightObj.replace(/^output_pin /, '');
  try { await http('POST', dev.base + '/printer/gcode/script?script=' + encodeURIComponent(`SET_PIN PIN=${pin} VALUE=${dev.lightOn ? 0 : 1}`), { timeout: 6000 }); } catch (e) { toast('Komut gönderilemedi: ' + e.message, true); }
  setTimeout(pollStatus, 500);
});
// Tanılama paketi: makrolar, ayar dosyaları, yazıcı durumu ve kaydın son kısmı tek metin dosyasında
$('devDiag').addEventListener('click', async () => {
  if (!dev.connected) { toast('Önce yazıcıya bağlanın.', true); return; }
  const out = [], add = (t, b) => out.push(`===== ${t} =====\n${b}\n`);
  const mask = (t) => t.replace(/^(\s*[\w.-]*(key|token|password|passwd|secret|pass)[\w.-]*\s*[:=]).*$/gim, '$1 ***');
  const get = async (path, ms) => { const r = await http('GET', dev.base + path, { timeout: ms || 8000 }); if (r.status !== 200) throw new Error('HTTP ' + r.status); return r.text; };
  toast('Tanılama paketi hazırlanıyor…');
  add('uygulama', `K1 Max Dilimleyici ${APP_VERSION} · ${new Date().toISOString()}`);
  try { add('printer/info', await get('/printer/info')); } catch (e) { add('printer/info', 'alınamadı: ' + e.message); }
  try {
    const objs = (json({ text: await get('/printer/objects/list') }).result || {}).objects || [];
    add('nesneler', objs.join('\n'));
    add('durum', await get('/printer/objects/query?' + objs.map(encodeURIComponent).join('&'), 15000));
  } catch (e) { add('durum', 'alınamadı: ' + e.message); }
  try {
    const files = (json({ text: await get('/server/files/list?root=config') }).result || []).filter(f => /\.(cfg|conf|ini)$/i.test(f.path) && f.size < 400000);
    for (const f of files.slice(0, 60)) {
      try { add('config/' + f.path, mask(await get('/server/files/config/' + f.path.split('/').map(encodeURIComponent).join('/')))); } catch (e) { add('config/' + f.path, 'alınamadı: ' + e.message); }
    }
  } catch (e) { add('config', 'liste alınamadı: ' + e.message); }
  let log = null;
  for (const pth of ['/server/files/klippy.log', '/server/files/logs/klippy.log']) { try { log = await get(pth, 20000); break; } catch (e) { /* diğerini dene */ } }
  add('klippy.log (son kısım)', log ? mask(log.slice(-400000)) : 'alınamadı');
  download(new Blob([out.join('\n')], { type: 'text/plain' }), 'k1max-tanilama-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.txt');
});
$('devWeb').addEventListener('click', () => {
  const ip = $('devIp').value.trim();
  if (!ip) { toast('Önce IP adresini girin.', true); return; }
  window.open(`http://${ip}:4408`, '_blank');
});

// Ağda yazıcı arama (yalnızca Android uygulamasında)
let scanSeq = 0;
const scanPending = new Map();
window.k1ScanCb = (id, list) => { const f = scanPending.get(id); if (f) { scanPending.delete(id); f(JSON.parse(list || '[]')); } };
window.k1ScanProgress = (id, f) => { $('devHint').textContent = `Ağ taranıyor… %${Math.round(f * 100)}`; };
$('devScan').addEventListener('click', async () => {
  if (!bridge || !bridge.scan) {
    toast('Ağ taraması yalnızca Android uygulamasında çalışır. IP adresini yazıcının ekranından (Ayarlar → Ağ) öğrenebilirsiniz.', true);
    return;
  }
  $('scanList').innerHTML = '';
  $('devHint').textContent = 'Ağ taranıyor…';
  const id = 's' + (++scanSeq);
  const hosts = await new Promise(res => { scanPending.set(id, res); bridge.scan(id, 7125); });
  const found = [];
  for (const ip of hosts) {
    try { const { info } = await tryConnect(ip, 7125); found.push({ ip, host: info.hostname || '' }); } catch (e) { /* Moonraker değil */ }
  }
  if (!found.length) { $('devHint').textContent = 'Ağda Moonraker çalışan yazıcı bulunamadı. Telefonun yazıcıyla aynı Wi-Fi ağında olduğundan emin olun.'; return; }
  $('devHint').textContent = `${found.length} yazıcı bulundu. Seçmek için dokunun.`;
  found.forEach(f => {
    const row = document.createElement('div'); row.className = 'part';
    const nm = document.createElement('span'); nm.className = 'name'; nm.textContent = `${f.ip}${f.host ? ' · ' + f.host : ''}`;
    const b = document.createElement('button'); b.className = 'btn small'; b.textContent = 'Seç';
    b.onclick = () => { $('devIp').value = f.ip; $('devPort').value = 7125; saveDeviceFields(); $('scanList').innerHTML = ''; connect(false); };
    row.append(nm, b); $('scanList').appendChild(row);
  });
});

// file: { name, content } verilirse dilimlenen yerine bu hazır G-code gönderilir
async function upload(start, file) {
  const job = file || (result ? { name: result.name, content: result.gcode } : null);
  if (!job) { toast('Önce dilimleyin.', true); return; }
  saveDeviceFields();
  const ip = state.printer.values.hostIp;
  if (!ip) { setTab('device'); toast('Yazıcının IP adresini girin.', true); return; }
  if (!dev.connected) await connect(true);
  const base = dev.base || `http://${ip}:${state.printer.values.hostPort || 7125}`;
  if (start && dev.connected) {
    await pollStatus();
    if (dev.state === 'printing' || dev.state === 'paused') { toast('Yazıcı şu an başka bir baskıda. Dosya yalnızca yüklenecek.', true); start = false; }
  }
  if (!file && (state.printer.values.timelapse || 'none') !== 'none' && dev.timelapseMacro === false)
    toast('Uyarı: yazıcıda TIMELAPSE_TAKE_FRAME makrosu bulunamadı. moonraker-timelapse kurulu değilse kare alınmaz (Klipper komutu tanımaz). Eklentiyi kurun ya da timelapse ayarını kapatın.', true);
  const fields = { root: 'gcodes' };
  if (state.printer.values.uploadFolder) fields.path = state.printer.values.uploadFolder;
  if (start) fields.print = 'true';
  $('upBarWrap').hidden = false; $('upBar').style.width = '0%';
  try {
    const r = await http('POST', base + '/server/files/upload', {
      timeout: 600000, upload: { name: job.name, content: job.content, fields },
      onProgress: (f) => { $('upBar').style.width = (f * 100).toFixed(0) + '%'; },
    });
    $('upBar').style.width = '100%';
    if (r.status === 200 || r.status === 201) {
      toast(start ? 'Gönderildi, baskı başlıyor.' : 'Dosya yazıcıya yüklendi.');
      setTimeout(pollStatus, 1500);
    } else toast('Yükleme başarısız (HTTP ' + r.status + '): ' + (r.text || '').slice(0, 120), true);
  } catch (e) {
    if (e.message === 'cors' && !bridge) {
      // tarayıcı yanıtı okuyamıyor: isteği yine de gönder (yanıt alınamaz)
      const fd = new FormData();
      Object.entries(fields).forEach(([k, v]) => fd.append(k, v));
      fd.append('file', new Blob([job.content], { type: 'text/plain' }), job.name);
      try { await fetch(base + '/server/files/upload', { method: 'POST', body: fd, mode: 'no-cors' }); toast('Gönderildi (yanıt okunamadı). Fluidd\'den kontrol edin.'); }
      catch (e2) { toast('Gönderilemedi: yazıcıya ulaşılamıyor.', true); }
    } else toast('Gönderilemedi: ' + e.message, true);
  }
  setTimeout(() => { $('upBarWrap').hidden = true; }, 1500);
}
$('devUpload').addEventListener('click', () => upload(false));
// Hazır G-code yükle (başka dilimleyicide hazırlanmış ya da önceden kaydedilmiş dosya)
$('devUploadFile').addEventListener('click', () => { $('gcodeFile').value = ''; $('gcodeFile').click(); });
$('gcodeFile').addEventListener('change', async () => {
  const f = $('gcodeFile').files && $('gcodeFile').files[0];
  if (!f) return;
  if (!/\.(gcode|gco|g|bgcode)$/i.test(f.name) && !(await confirmDlg('G-code yükle', `"${f.name}" bir G-code dosyasına benzemiyor. Yine de gönderilsin mi?`, 'Gönder'))) return;
  if (!state.printer.values.hostIp) { setTab('device'); toast('Önce yazıcının IP adresini girin ya da ağda arayın.', true); return; }
  let content;
  try { content = await f.text(); } catch (e) { toast('Dosya okunamadı: ' + e.message, true); return; }
  const c = await choiceDlg('Hazır G-code gönder', `${escapeHtml(f.name)} · ${(f.size / 1048576).toFixed(1)} MB<br><span class="hint">${escapeHtml(state.printer.values.hostIp)}</span>`,
    [['cancel', 'Vazgeç'], ['up', 'Yalnızca yükle'], ['start', 'Yükle ve başlat']]);
  if (c === 'up' || c === 'start') upload(c === 'start', { name: f.name.replace(/[^\w.\-çğıöşüÇĞİÖŞÜ ]/g, '_'), content });
});
$('devUploadStart').addEventListener('click', () => upload(true));
async function sendDialog() {
  if (!result) return;
  if (!state.printer.values.hostIp) { setTab('device'); toast('Önce yazıcının IP adresini girin ya da ağda arayın.', true); return; }
  const c = await choiceDlg('Yazıcıya gönder', `${escapeHtml(result.name)}<br><span class="hint">${escapeHtml(state.printer.values.hostIp)}</span>`,
    [['cancel', 'Vazgeç'], ['up', 'Yalnızca yükle'], ['start', 'Yükle ve başlat']]);
  if (c === 'up') upload(false); else if (c === 'start') upload(true);
}
$('send').addEventListener('click', sendDialog);

// ================================================================= düğmeler, sekmeler, mobil
function updateButtons(fits) {
  if (fits === undefined) fits = parts.length > 0 && !$('modelInfo').querySelector('.err');
  const busy = !$('busy').hidden;
  $('slice').disabled = !parts.length || !fits || busy;
  $('download').disabled = !result;
  $('send').disabled = !result;
  $('devUpload').disabled = !result;
  $('devUploadStart').disabled = !result;
  mirror();
}
function mirror() {
  $('mSlice').disabled = $('slice').disabled;
  $('mDownload').disabled = $('download').disabled;
  $('mSend').disabled = $('send').disabled;
  $('mShare').disabled = $('download').disabled;
}
const isDesktop = () => window.innerWidth > 820;
function setTab(tab) {
  if (tab === 'view' && isDesktop()) return; // masaüstünde görünüm hep açık
  document.body.dataset.tab = tab;
  document.querySelectorAll('.tabs button, .ptabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  if (tab === 'view') requestAnimationFrame(() => { resize(); if (!parts.length) setView('iso'); });
  if (tab === 'device' && dev.connected) pollStatus();
  if (tab !== 'device' && !isDesktop() && cam.on) camStop();
  if (tab === 'device' && !dev.connected && state.printer.values.hostIp) connect(true);
}
document.querySelectorAll('.tabs button, .ptabs button').forEach(b => b.addEventListener('click', () => setTab(b.dataset.tab)));
$('mSlice').addEventListener('click', slice);
$('mDownload').addEventListener('click', () => $('download').click());
$('mSend').addEventListener('click', sendDialog);

const canShareFiles = (() => {
  try { return !!(navigator.canShare && navigator.canShare({ files: [new File(['x'], 'a.gcode', { type: 'text/plain' })] })); }
  catch (e) { return false; }
})();
if (canShareFiles || bridge) $('mShare').hidden = false;
$('mShare').addEventListener('click', async () => {
  if (!result) return;
  if (bridge) {
    try { if (bridge.blobBegin) bridge.shareBlob(result.name, toBlob(result.gcode)); else bridge.shareFile(result.name, result.gcode); }
    catch (e) { toast('Paylaşılamadı: ' + e.message, true); }
    return;
  }
  try { await navigator.share({ files: [new File([result.gcode], result.name, { type: 'text/plain' })], title: result.name }); }
  catch (e) { if (e.name !== 'AbortError') toast('Paylaşılamadı, İndir düğmesini kullanın.', true); }
});

let installEvt = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('install').hidden = false; });
$('install').addEventListener('click', async () => {
  if (!installEvt) return;
  installEvt.prompt(); await installEvt.userChoice.catch(() => {});
  installEvt = null; $('install').hidden = true;
});
window.addEventListener('appinstalled', () => { $('install').hidden = true; toast('Uygulama yüklendi.'); });
if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol) && !window.K1_STANDALONE) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
}
if ('launchQueue' in window) {
  window.launchQueue.setConsumer(async params => {
    if (params.files && params.files.length) loadFiles(await Promise.all(params.files.map(f => f.getFile())), true);
  });
}

// ================================================================= diyaloglar ve yardımcılar
function dialog(title, bodyHtml, buttons, onOpen) {
  return new Promise(res => {
    $('mTitle').textContent = title;
    $('mBody').innerHTML = bodyHtml;
    const bb = $('mBtns'); bb.innerHTML = '';
    const close = (v) => { $('modal').hidden = true; res(v); };
    buttons.forEach(([v, label, cls]) => {
      const b = document.createElement('button'); b.className = 'btn small ' + (cls || ''); b.textContent = label;
      b.onclick = () => close(typeof v === 'function' ? v() : v);
      bb.appendChild(b);
    });
    $('modal').onclick = (e) => { if (e.target === $('modal')) close(null); };
    $('modal').hidden = false;
    if (onOpen) onOpen();
  });
}
const confirmDlg = (t, msg, okLabel) => dialog(t, `<p>${escapeHtml(msg)}</p>`, [[false, 'Vazgeç'], [true, okLabel || 'Tamam', 'primary']]);
const choiceDlg = (t, html, opts) => dialog(t, `<p>${html}</p>`, opts.map(([v, l], i) => [v === 'cancel' ? null : v, l, i === opts.length - 1 ? 'accent' : '']));
function promptDlg(t, label, def) {
  return dialog(t, `<label class="hint">${escapeHtml(label)}</label><input type="text" id="dlgInput">`,
    [[null, 'Vazgeç'], [() => ($('dlgInput').value || '').trim() || null, 'Kaydet', 'primary']],
    () => { const i = $('dlgInput'); i.value = def || ''; i.focus(); i.select(); });
}

function fmtTime(s) {
  s = Math.round(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} sa ${m} dk` : `${m} dk ${s % 60} sn`;
}
function escapeHtml(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
let toastTimer;
window.k1Toast = (m) => toast(m);
function toast(msg, err) {
  let t = document.querySelector('.toast');
  if (!t) {
    t = document.createElement('div'); t.className = 'toast';
    Object.assign(t.style, { position: 'fixed', left: '50%', bottom: '24px', transform: 'translateX(-50%)', zIndex: 30,
      padding: '10px 16px', borderRadius: '10px', background: 'var(--card)', border: '1px solid var(--line)',
      boxShadow: '0 8px 24px rgba(0,0,0,.25)', maxWidth: 'calc(100vw - 32px)' });
    document.body.appendChild(t);
  }
  t.style.bottom = isDesktop() ? '24px' : '150px';
  t.textContent = msg; t.style.color = err ? 'var(--danger)' : 'var(--text)'; t.style.display = 'block';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.style.display = 'none'; }, err ? 6000 : 3500);
}

// ================================================================= başlat
function renderAll() { renderQuick(); renderSettings(); syncDeviceFields(); }
buildBed();
resize();
setView('iso');
renderAll();
setTab('model');
updateButtons(false);
if (state.printer.values.hostIp) connect(true);

// Hata görünürlüğü: beklenmeyen JS hataları ekranda gösterilir; Android'de önceki çökme kaydı açılışta gösterilir
window.addEventListener('error', (e) => toast('Hata: ' + (e.message || 'bilinmeyen'), true));
window.addEventListener('unhandledrejection', (e) => toast('Hata: ' + ((e.reason && e.reason.message) || e.reason || 'bilinmeyen'), true));
try {
  const crash = bridge && bridge.lastCrash ? bridge.lastCrash() : null;
  if (crash) {
    dialog('Önceki açılışta bir sorun oldu', '<p class="hint">Bu metnin ekran görüntüsünü gönderirseniz sorunu bulabiliriz.</p><textarea id="crashText" readonly style="min-height:180px"></textarea>',
      [[null, 'Kapat', 'primary']], () => { $('crashText').value = crash; });
  }
} catch (e) { /* yok */ }

// ================================================================= nesneye özel: yükseklik aralığı, negatif şekil, yazı
// Nesnenin yerel geometri kutusu (ölçeksiz). Pozitif parçalar esas alınır.
function objLocalBox(o) {
  const b = new THREE.Box3();
  objParts(o).filter(p => p.role !== 'negative').forEach(p => { p.geom.computeBoundingBox(); b.union(p.geom.boundingBox); });
  if (b.isEmpty()) objParts(o).forEach(p => { p.geom.computeBoundingBox(); b.union(p.geom.boundingBox); });
  return b;
}
// Dünya ölçüsünde (mm) üretilmiş, nesne merkezine göre konumlu üçgenleri nesnenin yerel koordinatına çevirip ekle
function addLocalPart(o, name, worldPos, role, slot) {
  const c = Math.cos(-o.rotZ), s = Math.sin(-o.rotZ), a = worldPos;
  for (let i = 0; i < a.length; i += 3) {
    const x = a[i], y = a[i + 1];
    a[i] = (x * c - y * s) / o.sx + o.origin.x; a[i + 1] = (x * s + y * c) / o.sy + o.origin.y; a[i + 2] = a[i + 2] / o.sz + o.origin.z;
  }
  const sel = selObj; selObj = o;
  addParts([{ name, positions: a, slot: slot || 0, role }], false, true, false, { noNormalize: true });
  selObj = sel;
}

// ---- yükseklik aralıkları (Orca: height range modifier)
function rangePatterns() { return (() => { const it = PROCESS_SCHEMA.flatMap(g => g.items).find(i => i.k === 'infillPattern'); const o = Object.assign({}, it ? it.o : { grid: 'Izgara' }); delete o.lightning; delete o.adaptivecubic; return o; })(); }
function renderRanges() {
  const box = $('rangeBox'); if (!box) return;
  box.innerHTML = '';
  const o = selObj; if (!o || !o.ranges || !o.ranges.length) return;
  const P = state.process.values;
  o.ranges.forEach((r, i) => {
    const d = document.createElement('div'); d.className = 'rng';
    const pat = Object.entries(rangePatterns()).map(([k, l]) => `<option value="${k}">${escapeHtml(l)}</option>`).join('');
    d.innerHTML = `<div class="rngHead"><b>Aralık ${i + 1}</b><button class="btn small danger" data-k="del">Kaldır</button></div>
      <label>Başlangıç Z (mm)<input type="number" step="0.2" data-k="z0"></label>
      <label>Bitiş Z (mm)<input type="number" step="0.2" data-k="z1"></label>
      <label>Duvar sayısı<input type="number" step="1" min="1" max="20" data-k="wallLoops" placeholder="${P.wallLoops}"></label>
      <label>Dolgu yoğunluğu (%)<input type="number" step="1" min="0" max="100" data-k="infillDensity" placeholder="${P.infillDensity}"></label>
      <label>Dolgu deseni<select data-k="infillPattern"><option value="">(genel ayar)</option>${pat}</select></label>
      <label>Dolgu hızı (mm/s)<input type="number" step="5" min="5" max="600" data-k="sparseInfillSpeed" placeholder="${P.sparseInfillSpeed}"></label>`;
    d.querySelectorAll('[data-k]').forEach(el => {
      const k = el.dataset.k;
      if (k === 'del') { el.onclick = () => { o.ranges.splice(i, 1); renderRanges(); clearPreview(); }; return; }
      el.value = k === 'z0' || k === 'z1' ? r[k] : (r.S[k] !== undefined ? r.S[k] : '');
      el.onchange = () => {
        const v = el.value;
        if (k === 'z0' || k === 'z1') r[k] = Math.max(0, +v || 0);
        else if (v === '') delete r.S[k];
        else r.S[k] = k === 'infillPattern' ? v : +v;
        if (r.z1 < r.z0) { const t = r.z0; r.z0 = r.z1; r.z1 = t; }
        clearPreview(); renderRanges();
      };
    });
    box.appendChild(d);
  });
  const h = document.createElement('p'); h.className = 'hint';
  h.textContent = 'Z değerleri tabladan yüksekliktir. Boş bırakılan alanlarda genel ayar kullanılır. Ör. vida dişi olan kısmı 6 duvar, gövdeyi %10 dolgu ile basmak için.';
  box.appendChild(h);
}
$('objRange').addEventListener('click', () => {
  const o = selObj; if (!o) return;
  const H = (objLocalBox(o).max.z - objLocalBox(o).min.z) * o.sz;
  o.ranges = o.ranges || [];
  const last = o.ranges.length ? o.ranges[o.ranges.length - 1].z1 : 0;
  o.ranges.push({ z0: +Math.min(last, H).toFixed(1), z1: +Math.min(H, last + Math.max(2, H / 3)).toFixed(1), S: { wallLoops: Math.max(4, (state.process.values.wallLoops | 0) + 2), infillDensity: 40 } });
  renderRanges(); clearPreview();
});

// ---- negatif şekil (delik / oyuk)
$('objNeg').addEventListener('click', async () => {
  const o = selObj; if (!o) return;
  const b = objLocalBox(o), H = (b.max.z - b.min.z) * o.sz;
  const r = await dialog('Negatif şekil ekle', `<div class="dlgGrid">
      <label class="full">Şekil<select id="ngShape"><option value="cyl">Silindir (delik)</option><option value="box">Kutu (oyuk/yuva)</option></select></label>
      <label>Çap / genişlik X (mm)<input type="number" id="ngW" step="0.1" value="5"></label>
      <label>Derinlik Y (kutu, mm)<input type="number" id="ngD" step="0.1" value="5"></label>
      <label>Kaydır X (mm)<input type="number" id="ngX" step="0.5" value="0"></label>
      <label>Kaydır Y (mm)<input type="number" id="ngY" step="0.5" value="0"></label>
      <label>Alt Z (mm)<input type="number" id="ngZ0" step="0.2" value="-1"></label>
      <label>Üst Z (mm)<input type="number" id="ngZ1" step="0.2" value="${(H + 1).toFixed(1)}"></label>
    </div><p class="hint">Kaydırma nesnenin ortasına göredir (nesnenin dönüşü hesaba katılmaz: tabla eksenleri). Varsayılan: baştan sona geçen delik. Şekil kırmızı yarı saydam görünür; parça listesinden türü "Model" yapılarak normal parçaya da çevrilebilir.</p>`,
    [[null, 'Vazgeç'], [() => ({ shape: $('ngShape').value, w: Math.max(0.2, +$('ngW').value || 5), d: Math.max(0.2, +$('ngD').value || 5), x: +$('ngX').value || 0, y: +$('ngY').value || 0, z0: +$('ngZ0').value, z1: +$('ngZ1').value }), 'Ekle', 'primary']]);
  if (!r || !(r.z1 > r.z0)) return;
  const pos = r.shape === 'cyl' ? cylPositions(r.x, r.y, r.w / 2, r.z0, r.z1, 64) : boxPositions(r.x, r.y, r.w, r.d, r.z0, r.z1);
  addLocalPart(o, r.shape === 'cyl' ? `Delik Ø${r.w}` : `Oyuk ${r.w}×${r.d}`, pos, 'negative');
  placeAll(); clearPreview(); renderParts(); renderObj();
  toast('Negatif şekil eklendi.');
});

// ---- yazı (kabartma / oyma / ayrı nesne)
// Metni tuvale çizip kenar çizgilerini (kare yürütme) çıkarır; THREE.Shape listesi döner (mm, merkez 0)
function textShapes(text, sizeMm, bold) {
  const px = 140, font = `${bold ? '700' : '500'} ${px}px "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
  const cv = document.createElement('canvas'), ctx = cv.getContext('2d');
  ctx.font = font;
  const lines = text.split('\n'), lh = px * 1.2;
  const W = Math.ceil(Math.max(...lines.map(l => ctx.measureText(l).width))) + 24, Hh = Math.ceil(lh * lines.length) + 24;
  if (W * Hh > 2.5e7) throw new Error('Yazı çok uzun');
  cv.width = W; cv.height = Hh;
  ctx.font = font; ctx.fillStyle = '#000'; ctx.textBaseline = 'top'; ctx.textAlign = 'center';
  lines.forEach((l, i) => ctx.fillText(l, W / 2, 12 + i * lh));
  const img = ctx.getImageData(0, 0, W, Hh).data, val = (x, y) => (x < 0 || y < 0 || x >= W || y >= Hh) ? -0.5 : img[(y * W + x) * 4 + 3] / 255 - 0.5;
  const segs = [], P = (x1, y1, x2, y2) => { const a = val(x1, y1), b = val(x2, y2), t = a / (a - b); return [x1 + (x2 - x1) * t, y1 + (y2 - y1) * t]; };
  for (let y = -1; y < Hh; y++) for (let x = -1; x < W; x++) {
    const b0 = val(x, y) > 0, b1 = val(x + 1, y) > 0, b2 = val(x + 1, y + 1) > 0, b3 = val(x, y + 1) > 0;
    if (b0 === b1 && b1 === b2 && b2 === b3) continue;
    const e = [];
    if (b0 !== b1) e.push(P(x, y, x + 1, y)); if (b1 !== b2) e.push(P(x + 1, y, x + 1, y + 1));
    if (b2 !== b3) e.push(P(x, y + 1, x + 1, y + 1)); if (b3 !== b0) e.push(P(x, y, x, y + 1));
    if (e.length === 2) segs.push(e); else if (e.length === 4) { segs.push([e[0], e[1]], [e[2], e[3]]); }
  }
  // parçaları halkalara zincirle
  const key = p => Math.round(p[0] * 64) + ',' + Math.round(p[1] * 64), ends = new Map(), used = new Uint8Array(segs.length), loops = [];
  segs.forEach((s2, i) => s2.forEach(p => { const k = key(p); if (!ends.has(k)) ends.set(k, []); ends.get(k).push(i); }));
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue; used[i] = 1;
    const loop = [segs[i][0], segs[i][1]];
    for (let g = 0; g < 1e6; g++) {
      const k = key(loop[loop.length - 1]), nx = (ends.get(k) || []).find(j => !used[j]);
      if (nx === undefined) break;
      used[nx] = 1; const s2 = segs[nx]; loop.push(key(s2[0]) === k ? s2[1] : s2[0]);
    }
    if (loop.length > 4) loops.push(loop);
  }
  // sadeleştir (Douglas–Peucker, 0.35 piksel) ve mm'ye çevir (y yukarı)
  const k = sizeMm / px;
  const dp = (l, tol) => { const keep = new Uint8Array(l.length); keep[0] = keep[l.length - 1] = 1; const st = [[0, l.length - 1]];
    while (st.length) { const [a, b] = st.pop(); let mx = -1, mi = -1; const dx = l[b][0] - l[a][0], dy = l[b][1] - l[a][1], L = Math.hypot(dx, dy) || 1e-9;
      for (let i = a + 1; i < b; i++) { const d = Math.abs((l[i][0] - l[a][0]) * dy - (l[i][1] - l[a][1]) * dx) / L; if (d > mx) { mx = d; mi = i; } }
      if (mx > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); } }
    return l.filter((_, i) => keep[i]); };
  // kapalı halka: başı ve sonu aynı nokta; başa en uzak noktadan ikiye bölüp ayrı ayrı sadeleştir
  const dpClosed = (l, tol) => { if (key(l[0]) === key(l[l.length - 1])) l = l.slice(0, -1);
    let m = 0, md = -1; l.forEach((q, i) => { const d = Math.hypot(q[0] - l[0][0], q[1] - l[0][1]); if (d > md) { md = d; m = i; } });
    return dp(l.slice(0, m + 1), tol).concat(dp(l.slice(m).concat([l[0]]), tol).slice(1, -1)); };
  const polys = loops.map(l => dpClosed(l, 0.35).map(p => new THREE.Vector2((p[0] - W / 2) * k, (Hh / 2 - p[1]) * k))).filter(l => l.length >= 3 && Math.abs(THREE.ShapeUtils.area(l)) > 1e-4);
  const inside = (pt, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (((poly[i].y > pt.y) !== (poly[j].y > pt.y)) && pt.x < (poly[j].x - poly[i].x) * (pt.y - poly[i].y) / (poly[j].y - poly[i].y) + poly[i].x) c = !c; return c; };
  const depth = polys.map((l, i) => polys.reduce((d, m, j) => d + (i !== j && inside(l[0], m) ? 1 : 0), 0));
  const shapes = [];
  polys.forEach((outer, i) => {
    if (depth[i] % 2) return;
    const o2 = THREE.ShapeUtils.isClockWise(outer) ? outer.slice().reverse() : outer;
    const sh = new THREE.Shape(o2);
    polys.forEach((h, j) => { if (depth[j] === depth[i] + 1 && inside(h[0], outer)) sh.holes.push(new THREE.Path(THREE.ShapeUtils.isClockWise(h) ? h : h.slice().reverse())); });
    shapes.push(sh);
  });
  return shapes;
}
function textPositions(shapes, z0, z1, angleDeg, ox, oy) {
  const g = new THREE.ExtrudeGeometry(shapes, { depth: z1 - z0, bevelEnabled: false, curveSegments: 1 });
  g.rotateZ((angleDeg || 0) * Math.PI / 180); g.translate(ox || 0, oy || 0, z0);
  return new Float32Array((g.index ? g.toNonIndexed() : g).attributes.position.array);
}
$('objText').addEventListener('click', async () => {
  const o = selObj; if (!o) return;
  const b = objLocalBox(o), sw = (b.max.x - b.min.x) * o.sx, top = (b.max.z - b.min.z) * o.sz;
  const r = await dialog('Yazı ekle', `<div class="dlgGrid">
      <label class="full">Metin<textarea id="txT" rows="2" style="min-height:52px">K1 Max</textarea></label>
      <label class="full">Tür<select id="txMode"><option value="emboss">Kabartma (üst yüzeyde, nesneyle aynı renk)</option><option value="color">Kabartma, başka renk (CFS yuvası)</option><option value="engrave">Oyma (negatif)</option><option value="object">Ayrı nesne</option></select></label>
      <label>Harf boyu (mm)<input type="number" id="txS" step="0.5" min="2" value="${Math.max(4, Math.min(20, sw / 6)).toFixed(1)}"></label>
      <label>Kalınlık / derinlik (mm)<input type="number" id="txD" step="0.2" min="0.2" value="1"></label>
      <label>Açı (°)<input type="number" id="txA" step="5" value="0"></label>
      <label>Yuva (renkli kabartma)<select id="txSlot">${state.slots.map((s2, i) => `<option value="${i}">Yuva ${i + 1}</option>`).join('')}</select></label>
      <label>Kaydır X (mm)<input type="number" id="txX" step="0.5" value="0"></label>
      <label>Kaydır Y (mm)<input type="number" id="txY" step="0.5" value="0"></label>
      <label class="full"><span><input type="checkbox" id="txB" checked> Kalın yazı</span></label>
    </div><p class="hint">Yazı, altındaki yüzeyin en yüksek noktasına oturur; eğimli yüzeyde düz bir yere kaydırın. İnce harfler için harf boyunu en az 5 mm, kabartmayı 0.6 mm ve üzeri seçin.</p>`,
    [[null, 'Vazgeç'], [() => ({ t: $('txT').value.trim(), mode: $('txMode').value, s: Math.max(2, +$('txS').value || 8), d: Math.max(0.2, +$('txD').value || 1), a: +$('txA').value || 0,
      slot: +$('txSlot').value || 0, x: +$('txX').value || 0, y: +$('txY').value || 0, bold: $('txB').checked }), 'Ekle', 'primary']],
    () => { const t = $('txT'); t.focus(); t.select(); });
  if (!r || !r.t) return;
  let shapes;
  try { shapes = textShapes(r.t, r.s, r.bold); } catch (e) { toast('Yazı oluşturulamadı: ' + e.message, true); return; }
  if (!shapes.length) { toast('Yazıdan şekil çıkmadı.', true); return; }
  // yazının altındaki yüzey: yazı alanında birkaç noktadan aşağı ışın gönder, en yüksek değeni al (kabartma oturur)
  let surf = top;
  if (r.mode !== 'object') {
    placeAll();
    const bb = new THREE.Box2(); shapes.forEach(sh => sh.getPoints().forEach(q => bb.expandByPoint(q)));
    const ca = Math.cos(r.a * Math.PI / 180), sa = Math.sin(r.a * Math.PI / 180);
    const meshes = objParts(o).filter(p => p.role !== 'negative').map(p => { p.mesh.updateMatrixWorld(true); return p.mesh; });
    const rc = new THREE.Raycaster(); let hz = -Infinity, hits = 0;
    for (let i = 0; i <= 4; i++) for (let j = 0; j <= 2; j++) {
      const lx = bb.min.x + (bb.max.x - bb.min.x) * i / 4, ly = bb.min.y + (bb.max.y - bb.min.y) * j / 2;
      const tx = lx * ca - ly * sa + r.x, ty = lx * sa + ly * ca + r.y;          // nesne merkezine göre (tabla eksenleri)
      rc.set(new THREE.Vector3(o.x + tx, o.y + ty, top + 50), new THREE.Vector3(0, 0, -1));
      const h = rc.intersectObjects(meshes, false)[0];
      if (h) { hz = Math.max(hz, h.point.z); hits++; }
    }
    if (hits) surf = hz;
    if (hits && hits < 15) toast('Yazının bir kısmı nesnenin dışına taşıyor; kaydırma ya da harf boyunu değiştirin.', true);
  }
  const name = 'Yazı: ' + r.t.replace(/\s+/g, ' ').slice(0, 20);
  if (r.mode === 'object') {
    addParts([{ name, positions: textPositions(shapes, 0, r.d, r.a), slot: r.slot }], false, true, true);
    const no = objects[objects.length - 1]; no.name = name; placeFree(no);
  } else if (r.mode === 'engrave') {
    addLocalPart(o, name, textPositions(shapes, surf - r.d, surf + 1, r.a, r.x, r.y), 'negative');
  } else {
    // kabartma: alttan 0.05 mm gömülü (yüzeyle kaynaşsın); renkli kabartmada ayrı yuva
    const own = objParts(o).find(p => p.role !== 'negative');
    addLocalPart(o, name, textPositions(shapes, surf - 0.05, surf + r.d, r.a, r.x, r.y), undefined, r.mode === 'color' ? r.slot : (own ? own.slot : 0));
  }
  placeAll(); clearPreview(); renderParts(); renderObj(); focusModels();
  toast('Yazı eklendi.');
});

// ================================================================= boyama: dikiş, destek, renk (Orca: seam / support / color painting)
// Boya, parça geometrisinin üçgen sırasına göre tutulur: p.paint = { seam, support, color } (Uint8Array, üçgen başına).
// dikiş/destek: 1 = zorunlu, 2 = engelle; renk: yuva + 1. 0 = boyasız.
const PAINT = { mode: 'color', val: 2, size: 3, fill: false };
const PAINT_COLORS = { seam: { 1: '#ffd400', 2: '#7a3cff' }, support: { 1: '#18c964', 2: '#e5484d' } };
function paintArr(p, mode, create) {
  const nT = p.geom.attributes.position.count / 3;
  p.paint = p.paint || {};
  let a = p.paint[mode];
  if (a && a.length !== nT) a = p.paint[mode] = null;   // geometri değişti: boya geçersiz
  if (!a && create) a = p.paint[mode] = new Uint8Array(nT);
  return a;
}
function paintColor(mode, v) { return mode === 'color' ? (state.slots[v - 1] ? state.slots[v - 1].color : '#ff00ff') : PAINT_COLORS[mode][v]; }
function updatePaintOverlay(p) {
  if (p.paintMesh) { p.mesh.remove(p.paintMesh); p.paintMesh.geometry.dispose(); p.paintMesh = null; }
  if (p.role === 'negative' || !p.paint) return;
  const modes = ['color']; if (tbPanel === 'paint' && PAINT.mode !== 'color') modes.push(PAINT.mode);
  const pos = p.geom.attributes.position.array, nT = pos.length / 9, val = new Uint8Array(nT), md = new Uint8Array(nT);
  let n = 0;
  modes.forEach((m, mi) => { const a = paintArr(p, m, false); if (!a) return; for (let t = 0; t < nT; t++) if (a[t]) { if (!val[t]) n++; val[t] = a[t]; md[t] = mi; } });
  if (!n) return;
  const P = new Float32Array(n * 9), C = new Float32Array(n * 9), col = new THREE.Color();
  let k = 0;
  for (let t = 0; t < nT; t++) {
    if (!val[t]) continue;
    col.set(paintColor(modes[md[t]], val[t]));
    for (let j = 0; j < 9; j++) P[k * 9 + j] = pos[t * 9 + j];
    for (let j = 0; j < 3; j++) { C[k * 9 + j * 3] = col.r; C[k * 9 + j * 3 + 1] = col.g; C[k * 9 + j * 3 + 2] = col.b; }
    k++;
  }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(P, 3)); g.setAttribute('color', new THREE.BufferAttribute(C, 3)); g.computeVertexNormals();
  p.paintMesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  p.mesh.add(p.paintMesh);
}
function refreshPaintOverlays() { parts.forEach(updatePaintOverlay); wake(2); }
function renderPaintVals() {
  const box = $('ptVals'); box.innerHTML = '';
  const opts = PAINT.mode === 'color' ? state.slots.map((s2, i) => [i + 1, `<span class="sw" style="background:${s2.color}"></span>${i + 1}`]) : [[1, `<span class="sw" style="background:${PAINT_COLORS[PAINT.mode][1]}"></span>Zorunlu`], [2, `<span class="sw" style="background:${PAINT_COLORS[PAINT.mode][2]}"></span>Engelle`]];
  opts.push([0, 'Sil']);
  if (!opts.some(o => o[0] === PAINT.val)) PAINT.val = opts[0][0];
  opts.forEach(([v, html]) => { const b = document.createElement('button'); b.innerHTML = html; b.className = PAINT.val === v ? 'on' : ''; b.onclick = () => { PAINT.val = v; renderPaintVals(); }; box.appendChild(b); });
  $('ptHint').textContent = (PAINT.mode === 'color' ? 'Boyanan yüzey seçilen CFS yuvasıyla basılır (renk derinliği: İşlem > Boyama). ' : PAINT.mode === 'seam' ? 'Zorunlu: dikiş buraya gelir. Engelle: dikiş buraya gelmez. ' : 'Zorunlu: destek ayarı kapalı olsa da burada destek oluşur. Engelle: burada destek oluşmaz. ') +
    'Sürükleyerek boyayın; döndürmek için sağ tık (dokunmatikte iki parmak).';
}
$('ptMode').addEventListener('change', () => { PAINT.mode = $('ptMode').value; PAINT.val = PAINT.mode === 'color' ? 2 : 1; renderPaintVals(); refreshPaintOverlays(); });
$('ptSize').addEventListener('input', () => { PAINT.size = +$('ptSize').value; $('ptSizeV').textContent = PAINT.size; });
$('ptFill').addEventListener('change', () => { PAINT.fill = $('ptFill').checked; });
$('ptClear').addEventListener('click', () => {
  const list = selObj ? objParts(selObj) : parts;
  list.forEach(p => { if (p.paint) p.paint[PAINT.mode] = null; });
  refreshPaintOverlays(); clearPreview();
});
renderPaintVals();
// düz yüzeyi doldurma için komşuluk (aynı köşeyi paylaşan üçgenler)
function triAdjacency(p) {
  const pos = p.geom.attributes.position.array, key = (i) => Math.round(pos[i] * 1e3) + ',' + Math.round(pos[i + 1] * 1e3) + ',' + Math.round(pos[i + 2] * 1e3);
  if (p._adj && p._adj.v === p.geom.attributes.position.version) return p._adj;
  const byV = new Map(), nT = pos.length / 9;
  for (let t = 0; t < nT; t++) for (let j = 0; j < 3; j++) { const k = key(t * 9 + j * 3); let l = byV.get(k); if (!l) byV.set(k, l = []); l.push(t); }
  const vk = (t, j) => key(t * 9 + j * 3);
  p._adj = { v: p.geom.attributes.position.version, byV, vk };
  return p._adj;
}
function triNormal(pos, t, out) {
  const o = t * 9, ux = pos[o + 3] - pos[o], uy = pos[o + 4] - pos[o + 1], uz = pos[o + 5] - pos[o + 2], vx = pos[o + 6] - pos[o], vy = pos[o + 7] - pos[o + 1], vz = pos[o + 8] - pos[o + 2];
  out.set(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx).normalize(); return out;
}
let painting = null;
function paintAt(e) {
  setNdc(e); syncOrtho(); picker.setFromCamera(ndc, activeCam());
  const meshes = parts.filter(p => p.role !== 'negative').map(p => p.mesh);
  const h = picker.intersectObjects(meshes, false)[0];
  if (!h) return false;
  const p = parts.find(q => q.mesh === h.object); if (!p) return false;
  const a = paintArr(p, PAINT.mode, true), pos = p.geom.attributes.position.array, nT = pos.length / 9, v = PAINT.val;
  if (PAINT.fill) {
    const adj = triAdjacency(p), n0 = triNormal(pos, h.faceIndex, new THREE.Vector3()), n1 = new THREE.Vector3(), seen = new Uint8Array(nT), st = [h.faceIndex];
    seen[h.faceIndex] = 1;
    while (st.length) {
      const t = st.pop(); a[t] = v;
      for (let j = 0; j < 3; j++) (adj.byV.get(adj.vk(t, j)) || []).forEach(u => { if (!seen[u]) { seen[u] = 1; if (triNormal(pos, u, n1).dot(n0) > 0.985) st.push(u); } });
    }
  } else {
    const loc = p.mesh.worldToLocal(h.point.clone()), o = p.obj;
    const sx = 1 / (o.sx * o.sx), sy = 1 / (o.sy * o.sy), sz = 1 / (o.sz * o.sz), r2 = PAINT.size * PAINT.size;
    // ölçekli uzaklık: yerel farkı dünya ölçüsüne çevir
    const d2 = (x, y, z) => { const dx = (x - loc.x) * o.sx, dy = (y - loc.y) * o.sy, dz = (z - loc.z) * o.sz; return dx * dx + dy * dy + dz * dz; };
    void sx; void sy; void sz;
    for (let t = 0; t < nT; t++) {
      const k = t * 9;
      const cx = (pos[k] + pos[k + 3] + pos[k + 6]) / 3, cy = (pos[k + 1] + pos[k + 4] + pos[k + 7]) / 3, cz = (pos[k + 2] + pos[k + 5] + pos[k + 8]) / 3;
      if (d2(cx, cy, cz) <= r2 || d2(pos[k], pos[k + 1], pos[k + 2]) <= r2 || d2(pos[k + 3], pos[k + 4], pos[k + 5]) <= r2 || d2(pos[k + 6], pos[k + 7], pos[k + 8]) <= r2) a[t] = v;
    }
    a[h.faceIndex] = v;
  }
  if (painting) painting.parts.add(p);
  updatePaintOverlay(p); wake(2);
  return true;
}
wrap.addEventListener('pointerdown', (e) => {
  if (tbPanel !== 'paint') return;
  if (painting) { painting = null; return; }        // ikinci parmak: boyamayı bırak, görünüm hareketi olsun
  if (e.target !== renderer.domElement || !parts.length || !partsGroup.visible || e.button > 0) return;
  painting = { id: e.pointerId, parts: new Set() };
  if (!paintAt(e)) { painting = null; return; }
  renderer.domElement.setPointerCapture(e.pointerId);
  e.stopImmediatePropagation(); e.preventDefault();
}, true);
wrap.addEventListener('pointermove', (e) => {
  if (!painting || e.pointerId !== painting.id) return;
  paintAt(e); e.stopImmediatePropagation();
}, true);
wrap.addEventListener('pointerup', (e) => {
  if (!painting || e.pointerId !== painting.id) return;
  painting = null; clearPreview(); e.stopImmediatePropagation();
}, true);
$('objUnit').addEventListener('click', () => { if (selObj) unitDialog(selObj, false); });
