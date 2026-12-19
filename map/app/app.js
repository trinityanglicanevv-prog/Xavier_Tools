"use strict";
/* Time Layers - layer old map pictures over a modern map of Evansville.
   Plain Leaflet + one custom canvas layer that stretches (warps) each
   picture by its four corners. State autosaves to localStorage and the
   picture files themselves to IndexedDB, so work survives a restart. */

L.Icon.Default.imagePath = "vendor/images/";

// ---------------------------------------------------------------- map ----
const EVANSVILLE = [38.0406, -87.7628];
const map = L.map("map").setView(EVANSVILLE, 13);

const baseStreets = L.tileLayer(
  "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
  { maxZoom: 19, crossOrigin: true,
    attribution: "© OpenStreetMap contributors" });
const baseSatellite = L.tileLayer(
  "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
  { maxZoom: 19, crossOrigin: true,
    attribution: "Imagery © Esri, Maxar, Earthstar Geographics" });
baseStreets.addTo(map);
let currentBase = baseStreets;

document.querySelectorAll('input[name="basemap"]').forEach(radio => {
  radio.addEventListener("change", () => {
    map.removeLayer(currentBase);
    currentBase = radio.value === "satellite" ? baseSatellite : baseStreets;
    currentBase.addTo(map);
  });
});

map.createPane("warpPane");
map.getPane("warpPane").style.zIndex = 450;
map.createPane("topPane");
map.getPane("topPane").style.zIndex = 700;

// ------------------------------------------------------- warp canvas -----
/* Draws one picture stretched over a four-corner quad on a full-map
   canvas, using a grid of small affine triangles (bilinear mapping). */
const WarpLayer = L.Layer.extend({
  initialize(img, corners, opacity) {
    this._img = img;
    this._corners = corners;           // [TL, TR, BR, BL] as L.LatLng
    this._opacity = opacity;
    this._shown = true;
    this._fine = true;                 // finer mesh when not dragging
  },
  onAdd(m) {
    this._map = m;
    const canvas = L.DomUtil.create("canvas", "warp-canvas",
                                    m.getPane("warpPane"));
    canvas.style.position = "absolute";
    canvas.style.pointerEvents = "none";
    this._canvas = canvas;
    m.on("move zoom resize viewreset", this._schedule, this);
    this._reset();
    return this;
  },
  onRemove(m) {
    m.off("move zoom resize viewreset", this._schedule, this);
    L.DomUtil.remove(this._canvas);
    this._map = null;
    return this;
  },
  setCorners(corners) { this._corners = corners; this._schedule(); },
  setOpacity(o) { this._opacity = o; this._schedule(); },
  setShown(s) { this._shown = s; this._schedule(); },
  setInteractive(on) {
    if (this._canvas) {
      this._canvas.style.pointerEvents = on ? "auto" : "none";
      this._canvas.style.cursor = on ? "move" : "";
    }
  },
  setFine(f) { this._fine = f; this._schedule(); },
  _schedule() {
    if (!this._map || this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = null; this._draw(); });
  },
  _reset() {
    const size = this._map.getSize();
    this._canvas.width = size.x;
    this._canvas.height = size.y;
    L.DomUtil.setPosition(this._canvas, L.point(0, 0));
    this._draw();
  },
  _draw() {
    const m = this._map, canvas = this._canvas;
    if (!m || !canvas) return;
    const size = m.getSize();
    if (canvas.width !== size.x || canvas.height !== size.y) {
      canvas.width = size.x; canvas.height = size.y;
    }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (!this._shown || this._opacity <= 0.003 || !this._img) return;
    const pts = this._corners.map(ll => m.latLngToContainerPoint(ll));
    // Skip if the quad is nowhere near the screen.
    const xs = pts.map(p => p.x), ys = pts.map(p => p.y);
    if (Math.max(...xs) < -50 || Math.min(...xs) > size.x + 50 ||
        Math.max(...ys) < -50 || Math.min(...ys) > size.y + 50) return;

    const [TL, TR, BR, BL] = pts;
    const lerp = (a, b, t) => L.point(a.x + (b.x - a.x) * t,
                                      a.y + (b.y - a.y) * t);
    const quadAt = (u, v) => lerp(lerp(TL, TR, u), lerp(BL, BR, u), v);

    const img = this._img, iw = img.naturalWidth, ih = img.naturalHeight;
    const G = this._fine ? 18 : 9;
    ctx.globalAlpha = this._opacity;
    for (let j = 0; j < G; j++) {
      for (let i = 0; i < G; i++) {
        const u0 = i / G, u1 = (i + 1) / G, v0 = j / G, v1 = (j + 1) / G;
        const sx = u0 * iw, sy = v0 * ih, sw = iw / G, sh = ih / G;
        const d00 = quadAt(u0, v0), d10 = quadAt(u1, v0);
        const d01 = quadAt(u0, v1), d11 = quadAt(u1, v1);
        this._tri(ctx, img, [sx, sy], [sx + sw, sy], [sx + sw, sy + sh],
                  d00, d10, d11);
        this._tri(ctx, img, [sx, sy], [sx + sw, sy + sh], [sx, sy + sh],
                  d00, d11, d01);
      }
    }
    ctx.globalAlpha = 1;
  },
  _tri(ctx, img, s0, s1, s2, d0, d1, d2) {
    // Grow the destination triangle a hair so neighbours leave no seams.
    const cx = (d0.x + d1.x + d2.x) / 3, cy = (d0.y + d1.y + d2.y) / 3;
    const grow = p => L.point(p.x + (p.x - cx) * 0.02 + Math.sign(p.x - cx) * 0.4,
                              p.y + (p.y - cy) * 0.02 + Math.sign(p.y - cy) * 0.4);
    const g0 = grow(d0), g1 = grow(d1), g2 = grow(d2);
    const dx1 = s1[0] - s0[0], dy1 = s1[1] - s0[1];
    const dx2 = s2[0] - s0[0], dy2 = s2[1] - s0[1];
    const det = dx1 * dy2 - dx2 * dy1;
    if (!det) return;
    const dX1 = d1.x - d0.x, dY1 = d1.y - d0.y;
    const dX2 = d2.x - d0.x, dY2 = d2.y - d0.y;
    const a = (dX1 * dy2 - dX2 * dy1) / det;
    const b = (dY1 * dy2 - dY2 * dy1) / det;
    const c = (dx1 * dX2 - dx2 * dX1) / det;
    const d = (dx1 * dY2 - dx2 * dY1) / det;
    const e = d0.x - a * s0[0] - c * s0[1];
    const f = d0.y - b * s0[0] - d * s0[1];
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(g0.x, g0.y); ctx.lineTo(g1.x, g1.y); ctx.lineTo(g2.x, g2.y);
    ctx.closePath();
    ctx.clip();
    ctx.setTransform(a, b, c, d, e, f);
    ctx.drawImage(img, 0, 0);
    ctx.restore();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  }
});

// ------------------------------------------------------------- state -----
let layers = [];   // {id,name,year,opacity,visible,corners,img,warp,missing}
let notes = [];    // {id,lat,lng,text,marker}
let positioningId = null;
let placingNote = false;
let uid = 1;

const $ = id => document.getElementById(id);
const hint = msg => { $("topHint").textContent = msg || ""; };

function defaultCorners() {
  const b = map.getBounds();
  const c = b.getCenter();
  const latSpan = (b.getNorth() - b.getSouth()) * 0.32;
  const lngSpan = (b.getEast() - b.getWest()) * 0.32;
  return [
    L.latLng(c.lat + latSpan, c.lng - lngSpan),
    L.latLng(c.lat + latSpan, c.lng + lngSpan),
    L.latLng(c.lat - latSpan, c.lng + lngSpan),
    L.latLng(c.lat - latSpan, c.lng - lngSpan)
  ];
}

function guessYear(name) {
  const m = String(name).match(/(1[7-9]\d\d|20[0-2]\d)/);
  return m ? parseInt(m[1], 10) : 1950;
}

function sortedLayers() {
  return [...layers].sort((a, b) => a.year - b.year);
}

// -------------------------------------------------------- persistence ----
const LS_KEY = "timelayers-state-v1";

function saveState() {
  const data = {
    layers: layers.map(l => ({
      id: l.id, name: l.name, year: l.year, opacity: l.opacity,
      visible: l.visible,
      corners: l.corners.map(c => [c.lat, c.lng])
    })),
    notes: notes.map(n => ({ id: n.id, lat: n.lat, lng: n.lng, text: n.text })),
    view: { center: map.getCenter(), zoom: map.getZoom() },
    base: currentBase === baseSatellite ? "satellite" : "streets"
  };
  try { localStorage.setItem(LS_KEY, JSON.stringify(data)); } catch (e) { /* full/blocked: work still usable this session */ }
}
let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveState, 300);
}
map.on("moveend zoomend", saveSoon);

// IndexedDB: keep the picture files themselves so a restart is seamless.
const idb = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const req = indexedDB.open("timelayers", 1);
      req.onupgradeneeded = () => req.result.createObjectStore("images");
      req.onsuccess = () => { idb.db = req.result; res(); };
      req.onerror = () => rej(req.error);
    });
  },
  put(id, blob) {
    return new Promise((res, rej) => {
      const tx = idb.db.transaction("images", "readwrite");
      tx.objectStore("images").put(blob, id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  },
  get(id) {
    return new Promise((res, rej) => {
      const req = idb.db.transaction("images").objectStore("images").get(id);
      req.onsuccess = () => res(req.result || null);
      req.onerror = () => rej(req.error);
    });
  },
  del(id) {
    return new Promise((res, rej) => {
      const tx = idb.db.transaction("images", "readwrite");
      tx.objectStore("images").delete(id);
      tx.oncomplete = res; tx.onerror = () => rej(tx.error);
    });
  }
};

// --------------------------------------------------- layers: add/use ---
function attachImage(layer, blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => {
      layer.img = img;
      layer.missing = false;
      if (layer.warp) { layer.warp.remove(); }
      layer.warp = new WarpLayer(img, layer.corners, layer.opacity);
      layer.warp.addTo(map);
      applyLayerVisibility();
      resolve();
    };
    img.onerror = () => reject(new Error("could not open picture"));
    img.src = url;
  });
}

async function addImageFile(file) {
  const layer = {
    id: "L" + Date.now() + "-" + (uid++),
    name: file.name,
    year: guessYear(file.name),
    opacity: 0.75,
    visible: true,
    corners: defaultCorners(),
    img: null, warp: null, missing: false
  };
  layers.push(layer);
  try {
    await attachImage(layer, file);
    try { await idb.put(layer.id, file); } catch (e) { /* persistence optional */ }
  } catch (e) {
    layer.missing = true;
    alert(`"${file.name}" could not be opened as a picture.\n\n` +
          "If it is a TIFF file, turn it into a PNG first (the converter " +
          "program does that), then add the PNG here.");
  }
  renderLayerList();
  refreshTimeRange();
  saveSoon();
}

function removeLayer(id) {
  const i = layers.findIndex(l => l.id === id);
  if (i < 0) return;
  const [layer] = layers.splice(i, 1);
  if (layer.warp) layer.warp.remove();
  if (positioningId === id) stopPositioning();
  idb.del(id).catch(() => {});
  renderLayerList();
  refreshTimeRange();
  saveSoon();
}

// ------------------------------------------------- layers: the list ----
function renderLayerList() {
  const list = $("layerList");
  list.innerHTML = "";
  $("noLayers").style.display = layers.length ? "none" : "";
  for (const layer of sortedLayers()) {
    const card = document.createElement("div");
    card.className = "layer-card" + (layer.id === positioningId ? " selected" : "");

    const row1 = document.createElement("div");
    row1.className = "row";
    const eye = document.createElement("input");
    eye.type = "checkbox"; eye.checked = layer.visible;
    eye.title = "Show or hide this map";
    eye.addEventListener("change", () => {
      layer.visible = eye.checked; applyLayerVisibility(); saveSoon();
    });
    const name = document.createElement("span");
    name.className = "name"; name.textContent = layer.name; name.title = layer.name;
    row1.append(eye, name);
    card.append(row1);

    const row2 = document.createElement("div");
    row2.className = "row";
    const yLab = document.createElement("span"); yLab.textContent = "Year made:";
    const yIn = document.createElement("input");
    yIn.type = "number"; yIn.min = 1500; yIn.max = 2100; yIn.value = layer.year;
    yIn.addEventListener("change", () => {
      const y = parseInt(yIn.value, 10);
      if (!isNaN(y)) { layer.year = y; restack(); refreshTimeRange(); saveSoon(); }
    });
    row2.append(yLab, yIn);
    card.append(row2);

    const row3 = document.createElement("div");
    row3.className = "row";
    const fLab = document.createElement("span"); fLab.textContent = "Fade:";
    const fade = document.createElement("input");
    fade.type = "range"; fade.min = 0; fade.max = 100;
    fade.value = Math.round(layer.opacity * 100);
    fade.title = "Slide left to see through the old map, right to make it solid";
    fade.addEventListener("input", () => {
      layer.opacity = fade.value / 100; applyLayerVisibility();
    });
    fade.addEventListener("change", saveSoon);
    const fHint = document.createElement("span");
    fHint.className = "small"; fHint.textContent = "see-through → solid";
    row3.append(fLab, fade, fHint);
    card.append(row3);

    const row4 = document.createElement("div");
    row4.className = "row";
    const posBtn = document.createElement("button");
    const positioning = layer.id === positioningId;
    posBtn.textContent = positioning ? "✔ Done positioning" : "🎯 Position this map";
    posBtn.className = positioning ? "positioning" : "";
    posBtn.addEventListener("click", () =>
      positioning ? stopPositioning() : startPositioning(layer.id));
    const delBtn = document.createElement("button");
    delBtn.textContent = "🗑 Remove";
    delBtn.addEventListener("click", () => removeLayer(layer.id));
    row4.append(posBtn, delBtn);
    card.append(row4);

    if (layer.missing) {
      const row5 = document.createElement("div");
      row5.className = "row";
      const warn = document.createElement("span");
      warn.className = "missing";
      warn.textContent = "⚠ Picture file needed:";
      const findBtn = document.createElement("button");
      findBtn.textContent = "Find this picture...";
      findBtn.addEventListener("click", () => {
        reattachTarget = layer.id;
        $("fileReattach").click();
      });
      row5.append(warn, findBtn);
      card.append(row5);
    }
    list.append(card);
  }
  restack();
}

function restack() {
  sortedLayers().forEach((layer, i) => {
    if (layer.warp && layer.warp._canvas) {
      layer.warp._canvas.style.zIndex = 10 + i;
    }
  });
}

// ------------------------------------------- time travel + visibility --
function timeFactor(layer) {
  if ($("timeMode").value !== "era") return 1;
  const Y = parseInt($("timeSlider").value, 10);
  if (layer.year > Y) return 0;
  const newer = layers.some(l => l.year > layer.year && l.year <= Y);
  return newer ? 0 : 1;   // only the newest map at or before year Y shows
}

function applyLayerVisibility() {
  for (const layer of layers) {
    if (!layer.warp) continue;
    const f = layer.visible ? timeFactor(layer) : 0;
    layer.warp.setOpacity(layer.opacity * f);
    layer.warp.setShown(f > 0);
  }
  updateTimeLabel();
}

function refreshTimeRange() {
  const slider = $("timeSlider");
  if (!layers.length) { slider.disabled = true; updateTimeLabel(); return; }
  const years = layers.map(l => l.year);
  slider.min = Math.min(...years);
  slider.max = Math.max(2026, ...years);
  if (+slider.value < +slider.min) slider.value = slider.min;
  slider.disabled = $("timeMode").value !== "era";
  updateTimeLabel();
}

function updateTimeLabel() {
  const label = $("timeYear");
  if ($("timeMode").value !== "era" || !layers.length) {
    label.textContent = "All years";
    return;
  }
  const Y = parseInt($("timeSlider").value, 10);
  const shown = sortedLayers().filter(l => timeFactor(l) > 0 && l.visible);
  label.textContent = shown.length
    ? `${Y} — showing the ${shown[shown.length - 1].year} map`
    : `${Y} — no map from this year or earlier`;
}

$("timeMode").addEventListener("change", () => {
  $("timeSlider").disabled = $("timeMode").value !== "era";
  applyLayerVisibility();
});
$("timeSlider").addEventListener("input", applyLayerVisibility);

// ------------------------------------------------------ positioning ----
let handles = [];       // corner markers + rotate marker
let outline = null;
let dragState = null;

function startPositioning(id) {
  stopPositioning();
  positioningId = id;
  const layer = layers.find(l => l.id === id);
  if (!layer || !layer.warp) return;
  layer.warp.setInteractive(true);
  layer.warp.setFine(false);
  hint("Drag the map picture to move it. Drag the ORANGE dots to stretch a " +
       "corner. Drag the BLUE dot to turn it. Line the old streets up with " +
       "today's streets, then click \u201cDone positioning\u201d.");

  outline = L.polyline([...layer.corners, layer.corners[0]],
    { pane: "topPane", color: "#ff8c1a", weight: 2, dashArray: "6 4" }).addTo(map);

  layer.corners.forEach((ll, i) => {
    const mk = L.marker(ll, {
      pane: "topPane", draggable: true, autoPan: false,
      icon: L.divIcon({ className: "", html: '<div class="corner-handle"></div>',
                        iconSize: [18, 18] })
    }).addTo(map);
    mk.on("drag", () => {
      layer.corners[i] = mk.getLatLng();
      layer.warp.setCorners(layer.corners);
      outline.setLatLngs([...layer.corners, layer.corners[0]]);
      moveRotateHandle(layer);
    });
    mk.on("dragend", saveSoon);
    handles.push(mk);
  });

  const rot = L.marker(rotateHandlePos(layer), {
    pane: "topPane", draggable: true, autoPan: false,
    icon: L.divIcon({ className: "", html: '<div class="rotate-handle"></div>',
                      iconSize: [16, 16] })
  }).addTo(map);
  rot.on("dragstart", () => {
    const c = centerOf(layer);
    dragState = { startAngle: angleTo(c, rot.getLatLng()),
                  corners: layer.corners.map(x => L.latLng(x.lat, x.lng)) };
  });
  rot.on("drag", () => {
    if (!dragState) return;
    const c = centerOf(layer);
    const dA = angleTo(c, rot.getLatLng()) - dragState.startAngle;
    layer.corners = dragState.corners.map(ll => rotateAround(ll, c, dA));
    layer.warp.setCorners(layer.corners);
    outline.setLatLngs([...layer.corners, layer.corners[0]]);
    handles.slice(0, 4).forEach((h, i) => h.setLatLng(layer.corners[i]));
  });
  rot.on("dragend", () => { dragState = null; moveRotateHandle(layer); saveSoon(); });
  handles.push(rot);

  // Dragging the picture itself moves the whole thing.
  const canvas = layer.warp._canvas;
  canvas.onmousedown = ev => {
    ev.preventDefault();
    map.dragging.disable();
    const startPt = L.point(ev.clientX, ev.clientY);
    const startCorners = layer.corners.map(x => L.latLng(x.lat, x.lng));
    const onMove = mv => {
      const d = L.point(mv.clientX, mv.clientY).subtract(startPt);
      const rect = map.getContainer().getBoundingClientRect();
      layer.corners = startCorners.map(ll => {
        const p = map.latLngToContainerPoint(ll).add(d);
        return map.containerPointToLatLng(p);
      });
      layer.warp.setCorners(layer.corners);
      outline.setLatLngs([...layer.corners, layer.corners[0]]);
      handles.slice(0, 4).forEach((h, i) => h.setLatLng(layer.corners[i]));
      moveRotateHandle(layer);
    };
    const onUp = () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      map.dragging.enable();
      saveSoon();
    };
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
  };
  renderLayerList();
}

function stopPositioning() {
  if (positioningId) {
    const layer = layers.find(l => l.id === positioningId);
    if (layer && layer.warp) {
      layer.warp.setInteractive(false);
      layer.warp.setFine(true);
      if (layer.warp._canvas) layer.warp._canvas.onmousedown = null;
    }
  }
  positioningId = null;
  handles.forEach(h => h.remove());
  handles = [];
  if (outline) { outline.remove(); outline = null; }
  hint("");
  renderLayerList();
}

function centerOf(layer) {
  const lats = layer.corners.map(c => c.lat), lngs = layer.corners.map(c => c.lng);
  return L.latLng((Math.min(...lats) + Math.max(...lats)) / 2,
                  (Math.min(...lngs) + Math.max(...lngs)) / 2);
}
function angleTo(center, ll) {
  const a = map.latLngToContainerPoint(center);
  const b = map.latLngToContainerPoint(ll);
  return Math.atan2(b.y - a.y, b.x - a.x);
}
function rotateAround(ll, center, dA) {
  const p = map.latLngToContainerPoint(ll);
  const c = map.latLngToContainerPoint(center);
  const cos = Math.cos(dA), sin = Math.sin(dA);
  const dx = p.x - c.x, dy = p.y - c.y;
  return map.containerPointToLatLng(
    L.point(c.x + dx * cos - dy * sin, c.y + dx * sin + dy * cos));
}
function rotateHandlePos(layer) {
  const [TL, TR] = layer.corners;
  const mid = L.latLng((TL.lat + TR.lat) / 2, (TL.lng + TR.lng) / 2);
  const a = map.latLngToContainerPoint(TL), b = map.latLngToContainerPoint(TR);
  const m = map.latLngToContainerPoint(mid), c = map.latLngToContainerPoint(centerOf(layer));
  let nx = -(b.y - a.y), ny = (b.x - a.x);
  const len = Math.hypot(nx, ny) || 1; nx /= len; ny /= len;
  if ((m.x - c.x) * nx + (m.y - c.y) * ny < 0) { nx = -nx; ny = -ny; }
  return map.containerPointToLatLng(L.point(m.x + nx * 38, m.y + ny * 38));
}
function moveRotateHandle(layer) {
  const rot = handles[4];
  if (rot) rot.setLatLng(rotateHandlePos(layer));
}

// ------------------------------------------------------------- notes ---
function addNote(latlng, text) {
  const note = { id: "N" + Date.now() + "-" + (uid++),
                 lat: latlng.lat, lng: latlng.lng, text: text || "" };
  note.marker = L.marker(latlng).addTo(map);
  note.marker.on("click", () => openNoteEditor(note));
  notes.push(note);
  return note;
}

function openNoteEditor(note) {
  const div = document.createElement("div");
  div.className = "note-popup";
  const ta = document.createElement("textarea");
  ta.value = note.text;
  ta.placeholder = "Write what this place is or was...";
  const save = document.createElement("button");
  save.textContent = "Save note";
  save.addEventListener("click", () => {
    note.text = ta.value; note.marker.closePopup(); saveSoon();
  });
  const del = document.createElement("button");
  del.textContent = "Delete note";
  del.addEventListener("click", () => {
    note.marker.remove();
    notes = notes.filter(n => n !== note);
    saveSoon();
  });
  div.append(ta, document.createElement("br"), save, del);
  note.marker.bindPopup(div, { minWidth: 220 }).openPopup();
  setTimeout(() => ta.focus(), 50);
}

$("btnAddNote").addEventListener("click", () => {
  placingNote = !placingNote;
  $("btnAddNote").classList.toggle("active", placingNote);
  document.body.classList.toggle("placing-note", placingNote);
  hint(placingNote ? "Click anywhere on the map to drop your note there." : "");
});
map.on("click", e => {
  if (!placingNote) return;
  placingNote = false;
  $("btnAddNote").classList.remove("active");
  document.body.classList.remove("placing-note");
  hint("");
  openNoteEditor(addNote(e.latlng, ""));
  saveSoon();
});

// ---------------------------------------------- project save / open ----
function projectData() {
  return {
    app: "timelayers", version: 1,
    layers: layers.map(l => ({
      id: l.id, name: l.name, year: l.year, opacity: l.opacity,
      visible: l.visible, corners: l.corners.map(c => [c.lat, c.lng])
    })),
    notes: notes.map(n => ({ id: n.id, lat: n.lat, lng: n.lng, text: n.text })),
    view: { center: [map.getCenter().lat, map.getCenter().lng],
            zoom: map.getZoom() }
  };
}

$("btnSaveProject").addEventListener("click", () => {
  const blob = new Blob([JSON.stringify(projectData(), null, 2)],
                        { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "map-project.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  hint("Project saved. It remembers every map's year, place and fade. " +
       "Whoever opens it picks the same picture files once, and everything " +
       "lands back where it belongs.");
});

$("btnOpenProject").addEventListener("click", () => $("fileProject").click());
$("fileProject").addEventListener("change", async ev => {
  const file = ev.target.files[0];
  ev.target.value = "";
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    if (data.app !== "timelayers") throw new Error("not a Time Layers project");
    await loadProjectData(data);
    hint("Project opened. Any map whose picture is missing asks for its " +
         "file in the list on the left.");
  } catch (e) {
    alert("That file could not be opened as a Time Layers project.");
  }
});

async function loadProjectData(data) {
  stopPositioning();
  for (const l of layers) if (l.warp) l.warp.remove();
  for (const n of notes) n.marker.remove();
  layers = []; notes = [];
  if (data.view) map.setView(data.view.center, data.view.zoom);
  for (const ld of data.layers || []) {
    const layer = {
      id: ld.id, name: ld.name, year: ld.year, opacity: ld.opacity,
      visible: ld.visible !== false,
      corners: ld.corners.map(c => L.latLng(c[0], c[1])),
      img: null, warp: null, missing: true
    };
    layers.push(layer);
    const blob = await idb.get(layer.id).catch(() => null);
    if (blob) { try { await attachImage(layer, blob); } catch (e) { /* stays missing */ } }
  }
  for (const nd of data.notes || []) addNote(L.latLng(nd.lat, nd.lng), nd.text);
  renderLayerList();
  refreshTimeRange();
  applyLayerVisibility();
  saveSoon();
}

// --------------------------------------------- picture of the view -----
$("btnSavePicture").addEventListener("click", () => {
  const size = map.getSize();
  const out = document.createElement("canvas");
  out.width = size.x; out.height = size.y;
  const ctx = out.getContext("2d");
  ctx.fillStyle = "#ddd"; ctx.fillRect(0, 0, size.x, size.y);
  const mapRect = map.getContainer().getBoundingClientRect();
  try {
    // Today's base map tiles, where the browser allows copying them.
    map.getContainer().querySelectorAll(".leaflet-tile-pane img").forEach(img => {
      if (!img.complete || !img.naturalWidth) return;
      const r = img.getBoundingClientRect();
      ctx.drawImage(img, r.left - mapRect.left, r.top - mapRect.top, r.width, r.height);
    });
    // The old-map layers, oldest first.
    for (const layer of sortedLayers()) {
      if (layer.warp && layer.warp._canvas && layer.visible &&
          timeFactor(layer) > 0) {
        ctx.drawImage(layer.warp._canvas, 0, 0);
      }
    }
    out.toBlob(blob => {
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "map-view.png";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    });
  } catch (e) {
    alert("The browser would not let the base map be copied into a picture. " +
          "Your old-map layers are fine - try the Streets base map, or take " +
          "a screenshot of the window instead.");
  }
});

// ------------------------------------------------------------ wiring ---
$("btnAddImages").addEventListener("click", () => $("fileImages").click());
$("fileImages").addEventListener("change", async ev => {
  const files = [...ev.target.files];
  ev.target.value = "";
  for (const f of files) await addImageFile(f);
});

let reattachTarget = null;
$("fileReattach").addEventListener("change", async ev => {
  const files = [...ev.target.files];
  ev.target.value = "";
  // One target: attach the first file to it. Otherwise match by file name.
  if (reattachTarget) {
    const layer = layers.find(l => l.id === reattachTarget);
    reattachTarget = null;
    if (layer && files.length) {
      layer.name = files[0].name;
      try {
        await attachImage(layer, files[0]);
        await idb.put(layer.id, files[0]).catch(() => {});
      } catch (e) { alert("That picture could not be opened either."); }
    }
  } else {
    for (const f of files) {
      const layer = layers.find(l => l.missing && l.name === f.name);
      if (layer) {
        try {
          await attachImage(layer, f);
          await idb.put(layer.id, f).catch(() => {});
        } catch (e) { /* leave missing */ }
      }
    }
  }
  renderLayerList();
  saveSoon();
});

// ------------------------------------------------------------ startup --
(async function start() {
  await idb.open().catch(() => null);
  let data = null;
  try { data = JSON.parse(localStorage.getItem(LS_KEY) || "null"); } catch (e) {}
  if (data && (data.layers?.length || data.notes?.length)) {
    if (data.base === "satellite") {
      document.querySelector('input[name="basemap"][value="satellite"]').checked = true;
      map.removeLayer(currentBase);
      currentBase = baseSatellite; currentBase.addTo(map);
    }
    await loadProjectData({
      app: "timelayers", version: 1,
      layers: data.layers, notes: data.notes,
      view: data.view ? { center: [data.view.center.lat, data.view.center.lng],
                          zoom: data.view.zoom } : null
    });
  }
  refreshTimeRange();
  applyLayerVisibility();
})();
