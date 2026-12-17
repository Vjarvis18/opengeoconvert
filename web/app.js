/* OpenGeoConvert – browser edition UI. Everything runs client-side (gdal3.js + fflate + MapLibre). */
"use strict";

const GDAL3_VERSION = "2.8.1";
const FFLATE_VERSION = "0.8.2";
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const t = (k, v) => window.I18N.t(k, v);
const state = { engine: null, meta: null, xy: {}, sel: new Set(), mapLayers: [], lastUrl: null, result: null, loading: false, step: 1 };

// ------------------------------------------------------------------ language & theme
I18N.init($("#lang-select"));
function setTheme(th) { document.documentElement.dataset.theme = th; $("#theme-btn").textContent = th === "dark" ? "☀️" : "🌙"; try { localStorage.setItem("ogc_theme", th); } catch (_) { /* ignore */ } }
setTheme((() => { try { return localStorage.getItem("ogc_theme") || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"); } catch (_) { return "light"; } })());
$("#theme-btn").addEventListener("click", () => setTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark"));
document.addEventListener("ogc:lang", () => {
  if (state.meta) renderDatasets();
  renderRecent(); updateFmtNote(); updateStepLocks();
  if (state.result) renderResult(state.result);
  if ($("#engine-bar").dataset.key) setBar($("#engine-bar").dataset.key, JSON.parse($("#engine-bar").dataset.vars || "{}"));
});

// ------------------------------------------------------------------ boot: load GDAL (local vendor copy → worker; else CDN)
function loadScript(src) {
  return new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("Failed to load " + src)); document.head.appendChild(s); });
}
async function exists(url) { try { const r = await fetch(url, { method: "HEAD" }); return r.ok; } catch (_) { return false; } }

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out after ${ms / 1000}s`)), ms))]);
const abs = (rel) => new URL(rel, document.baseURI).href.replace(/\/$/, ""); // absolute URL – relative paths break inside the Web Worker
function setBar(key, vars = {}) { const bar = $("#engine-bar"); bar.dataset.key = key; bar.dataset.vars = JSON.stringify(vars); bar.textContent = t(key, vars); }

async function boot() {
  const bar = $("#engine-bar");
  const errors = [];
  try {
    if (!window.fflate) await loadScript((await exists("vendor/fflate/index.js")) ? "vendor/fflate/index.js" : `https://cdn.jsdelivr.net/npm/fflate@${FFLATE_VERSION}/umd/index.js`);
    const CDN = `https://cdn.jsdelivr.net/npm/gdal3.js@${GDAL3_VERSION}/dist/package`;
    const local = (await exists("vendor/gdal3/gdal3.js")) && (await exists("vendor/gdal3/gdal3WebAssembly.wasm")) ? abs("vendor/gdal3") : null;
    // Try in order: same-origin copy in a Web Worker → same-origin copy on main thread → CDN on main thread.
    const attempts = [];
    if (local) attempts.push({ label: "web worker", script: `${local}/gdal3.js`, cfg: { paths: { wasm: `${local}/gdal3WebAssembly.wasm`, data: `${local}/gdal3WebAssembly.data`, js: `${local}/gdal3.js` }, useWorker: true } });
    if (local) attempts.push({ label: "main thread", script: `${local}/gdal3.js`, cfg: { path: local, useWorker: false } });
    attempts.push({ label: "CDN, main thread", script: `${CDN}/gdal3.js`, cfg: { path: CDN, useWorker: false } });
    // gdal3.js keeps its first init promise, so a failed mode can't be retried in the same page.
    // Fallback = remember the next mode in sessionStorage and reload once.
    const KEY = "ogc_gdal_mode";
    let idx = Math.min(+(sessionStorage.getItem(KEY) || 0), attempts.length - 1);
    const forced = new URLSearchParams(location.search).get("engine"); // ?engine=worker|main|cdn for debugging
    if (forced) idx = Math.max(0, attempts.findIndex((a) => a.label.startsWith({ worker: "web", main: "main", cdn: "CDN" }[forced] || "x")));
    const a = attempts[idx];
    let Gdal = null;
    try {
      setBar("engine.loadingMode", { mode: a.label });
      await loadScript(a.script);
      // NOTE: no functions in the config – it is posted to the Web Worker and functions can't be cloned.
      Gdal = await withTimeout(window.initGdalJs(a.cfg), 120000, "GDAL start-up");
      if (!Gdal || !Gdal.ogr2ogr) throw new Error("initGdalJs returned no GDAL object");
    } catch (e) {
      console.warn("GDAL init failed:", a.label, e);
      errors.push(`${a.label}: ${e.message}`);
      if (!forced && idx + 1 < attempts.length) {
        sessionStorage.setItem(KEY, String(idx + 1));
        setBar("engine.retry", { mode: a.label, err: e.message, next: attempts[idx + 1].label });
        setTimeout(() => location.reload(), 800);
        await new Promise(() => {}); // wait for the reload
      }
      sessionStorage.removeItem(KEY); // a manual reload starts again from the first mode
      throw new Error(errors.join(" | ") + " (tried all modes; reload the page to start again)");
    }
    if (!forced) sessionStorage.setItem(KEY, String(idx)); // keep the working mode for this browser session
    state.engine = new OGC.Engine(Gdal, { zipSync: (o) => fflate.zipSync(o, { level: 6 }), unzipSync: (u8, o) => fflate.unzipSync(u8, o), kml: window.OGCKML });
    setBar("engine.ready", { info: state.engine.version(), mode: a.label });
    bar.classList.remove("err"); bar.classList.add("ok");
    setTimeout(() => bar.classList.add("hidden"), 6000);
    $("#gdal-ver").textContent = `gdal3.js ${GDAL3_VERSION} (${a.label})`;
  } catch (e) {
    setBar("engine.fail", { err: e.message });
    bar.classList.add("err");
  }
}
const ready = boot();

// ------------------------------------------------------------------ helpers
function busy(on, msg) { $("#busy").classList.toggle("hidden", !on); $("#busy-msg").textContent = msg || t("busy.working"); }
const tick = () => new Promise((r) => setTimeout(r, 30)); // let the spinner paint before heavy main-thread work
function fmtBytes(n) { const u = ["B", "KB", "MB", "GB"]; let i = 0; while (n >= 1024 && i < 3) { n /= 1024; i++; } return `${n.toFixed(i ? 1 : 0)} ${u[i]}`; }
function store(k, v) { try { localStorage.setItem("ogc_" + k, JSON.stringify(v)); } catch (_) { /* ignore */ } }
function load(k, d) { try { return JSON.parse(localStorage.getItem("ogc_" + k)) ?? d; } catch (_) { return d; } }
async function engine() {
  if (!state.engine) busy(true, t("busy.waitEngine"));
  await ready;
  if (!state.engine) throw new Error(t("err.noEngine"));
  return state.engine;
}
const errMsg = (e) => OGC.errText(e);
let toastTimer = null;
function toast(msg, kind = "") {
  let el = $("#toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; document.body.appendChild(el); }
  el.className = "toast show " + kind; el.textContent = msg;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
}

// ------------------------------------------------------------------ tabs & steps (every step is clickable)
$$(".tab[data-tab]").forEach((b) => b.addEventListener("click", () => {
  $$(".tab").forEach((x) => x.classList.toggle("active", x === b));
  $$(".panel").forEach((p) => p.classList.toggle("active", p.id === "tab-" + b.dataset.tab));
  if (b.dataset.tab === "formats") renderFormatsTab();
  if (b.dataset.tab === "convert" && state.step === 2) setTimeout(() => map && map.resize(), 50);
}));
const canGo = (n) => n === 1 || (n <= 3 && !!state.meta) || (n === 4 && !!state.result);
function updateStepLocks() {
  $$(".steps li").forEach((li) => {
    const n = +li.dataset.step, ok = canGo(n);
    li.classList.toggle("locked", !ok);
    li.setAttribute("aria-disabled", String(!ok));
    li.title = ok ? "" : t(n === 4 ? "step.lockedResult" : "step.lockedData");
  });
}
function goto(n) {
  if (!canGo(n)) { toast(t(n === 4 ? "step.lockedResult" : "step.lockedData")); return; }
  if (state.step === 2 && n !== 2 && window.OGCEditor && OGCEditor.isDirty() && !confirm(t("edit.leaveConfirm"))) return;
  if (n !== 2 && window.OGCEditor) OGCEditor.close(true);
  state.step = n;
  $$(".step").forEach((s) => s.classList.toggle("hidden", s.id !== "step-" + n));
  $$(".steps li").forEach((li) => { const k = +li.dataset.step; li.classList.toggle("current", k === n); li.classList.toggle("done", k < n && canGo(k)); li.setAttribute("aria-selected", String(k === n)); });
  updateStepLocks();
  if (n === 2) setTimeout(() => map && map.resize(), 50);
  if (n === 3) updateFmtNote();
}
$$("[data-goto]").forEach((b) => b.addEventListener("click", () => goto(+b.dataset.goto)));
$$(".steps li").forEach((li) => {
  li.addEventListener("click", () => goto(+li.dataset.step));
  li.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goto(+li.dataset.step); } });
});
updateStepLocks();

// ------------------------------------------------------------------ map
let map = null;
const PALETTE = ["#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#008080", "#f032e6", "#9a6324"];
function initMap() {
  if (map || !window.maplibregl) return;
  map = new maplibregl.Map({
    container: "map",
    style: { version: 8, sources: { osm: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, attribution: "© OpenStreetMap contributors" } }, layers: [{ id: "osm", type: "raster", source: "osm" }] },
    center: [0, 20], zoom: 1.3,
  });
  map.addControl(new maplibregl.NavigationControl(), "top-right");
  map.addControl(new maplibregl.ScaleControl(), "bottom-left");
  map.on("click", (e) => {
    if (window.OGCEditor && OGCEditor.active()) return; // the editor handles clicks itself
    const f = map.queryRenderedFeatures(e.point).find((x) => x.source.startsWith("v-"));
    if (!f) return;
    const rows = Object.entries(f.properties).slice(0, 30).map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("");
    new maplibregl.Popup({ maxWidth: "360px" }).setLngLat(e.lngLat).setHTML(`<table>${rows || `<tr><td>${esc(t("attr.none"))}</td></tr>`}</table>`).addTo(map);
  });
}
// NOTE: map.loaded() is false whenever tiles are still loading, and the "load" event fires only once – waiting for it
// a second time hung every later upload. Wait for the style instead, with a safety timeout.
let mapReady = false;
const mapLoaded = () => new Promise((r) => {
  if (!map || mapReady || map.isStyleLoaded()) { mapReady = !!map; r(); return; }
  const done = () => { clearTimeout(tm); mapReady = true; r(); };
  const tm = setTimeout(done, 8000);
  map.once("load", done);
});
const isCurrent = (ds) => !!(ds && state.meta && state.meta.datasets.some((d) => d.id === ds.id)); // ignore previews of an older upload
function clearMap() {
  if (!map) return;
  for (const id of state.mapLayers) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of new Set(state.mapLayers.map((l) => l.replace(/-(fill|line|pt|img)$/, "")))) if (map.getSource(id)) map.removeSource(id);
  state.mapLayers = [];
}
/** Hide / show the normal preview layers of one dataset (used while the editor is open). */
function setDsVisible(dsId, on) {
  if (!map) return;
  for (const id of state.mapLayers) if (id.startsWith(`v-${dsId}-`) && map.getLayer(id)) map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
}
function mapMsg(text) { if (!map && text) text = t("map.unavailable"); const m = $("#map-msg"); m.textContent = text || ""; m.classList.toggle("hidden", !text); }
function bboxOf(gj) {
  let b = [Infinity, Infinity, -Infinity, -Infinity];
  const walk = (c) => { if (typeof c[0] === "number") b = [Math.min(b[0], c[0]), Math.min(b[1], c[1]), Math.max(b[2], c[0]), Math.max(b[3], c[1])]; else c.forEach(walk); };
  for (const f of gj.features || []) if (f.geometry) { if (f.geometry.type === "GeometryCollection") f.geometry.geometries.forEach((g) => walk(g.coordinates)); else walk(f.geometry.coordinates); }
  return isFinite(b[0]) ? b : null;
}
const layerIndex = (ds, lyr) => ds.layers.indexOf(lyr) + state.meta.datasets.indexOf(ds) * 10;

async function showVector(ds, lyr, idx = layerIndex(ds, lyr)) {
  initMap(); await mapLoaded();
  const sid = `v-${ds.id}-${idx}`;
  const xy = state.xy[`${ds.id}:${lyr.name}`] || {};
  mapMsg(t("map.loading"));
  try {
    const gj = await (await engine()).previewVector(ds.id, lyr.name, { sSrs: ds.edited ? null : $("#in-crs").value.trim() || null, x: xy.x, y: xy.y, limit: 5000 });
    if (!isCurrent(ds)) return;
    if (!map) { renderAttrTable(gj, lyr); return; } // map library unavailable (offline)
    if (map.getSource(sid)) map.getSource(sid).setData(gj);
    else {
      const color = PALETTE[idx % PALETTE.length];
      map.addSource(sid, { type: "geojson", data: gj });
      map.addLayer({ id: sid + "-fill", type: "fill", source: sid, filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]], paint: { "fill-color": color, "fill-opacity": 0.3 } });
      map.addLayer({ id: sid + "-line", type: "line", source: sid, filter: ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon", "LineString", "MultiLineString"]]], paint: { "line-color": color, "line-width": 1.6 } });
      map.addLayer({ id: sid + "-pt", type: "circle", source: sid, filter: ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]], paint: { "circle-color": color, "circle-radius": 4, "circle-stroke-color": "#fff", "circle-stroke-width": 1 } });
      state.mapLayers.push(sid + "-fill", sid + "-line", sid + "-pt");
    }
    const b = bboxOf(gj);
    if (b) map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, maxZoom: 17, duration: 600 });
    mapMsg(lyr.featureCount > gj.features.length ? t("map.partial", { n: gj.features.length, total: lyr.featureCount }) : "");
    if (!(window.OGCEditor && OGCEditor.active())) renderAttrTable(gj, lyr);
  } catch (e) { if (isCurrent(ds)) mapMsg(t("map.previewErr") + " " + errMsg(e)); }
}

async function showRaster(ds) {
  initMap(); await mapLoaded();
  const sid = `r-${ds.id}`;
  mapMsg(t("map.rendering"));
  try {
    const { png, bounds } = await (await engine()).previewRaster(ds.id, { sSrs: $("#in-crs").value.trim() || null });
    if (!map || !isCurrent(ds)) return;
    const [w, s, e, n] = bounds;
    const url = URL.createObjectURL(new Blob([png], { type: "image/png" }));
    const coords = [[w, Math.min(n, 85)], [e, Math.min(n, 85)], [e, Math.max(s, -85)], [w, Math.max(s, -85)]];
    if (map.getSource(sid)) map.getSource(sid).updateImage({ url, coordinates: coords });
    else { map.addSource(sid, { type: "image", url, coordinates: coords }); map.addLayer({ id: sid + "-img", type: "raster", source: sid, paint: { "raster-opacity": 0.85 } }); state.mapLayers.push(sid + "-img"); }
    map.fitBounds([[w, Math.max(s, -85)], [e, Math.min(n, 85)]], { padding: 30, duration: 600 });
    mapMsg("");
  } catch (err) { if (isCurrent(ds)) mapMsg(t("map.previewErr") + " " + errMsg(err)); }
}

function renderAttrTable(gj, lyr) {
  const feats = gj.features.slice(0, 200);
  const cols = [...new Set(feats.flatMap((f) => Object.keys(f.properties || {})))];
  $("#attr-wrap").classList.toggle("hidden", !cols.length);
  $("#attr-info").textContent = t("attr.info", { name: lyr.name, n: feats.length });
  $("#attr-table").innerHTML = `<table><thead><tr>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}</tr></thead><tbody>${feats.map((f) => `<tr>${cols.map((c) => `<td>${esc(f.properties?.[c])}</td>`).join("")}</tr>`).join("")}</tbody></table>`;
}

// ------------------------------------------------------------------ upload
const dz = $("#dropzone");
["dragenter", "dragover"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add("drag"); }));
["dragleave", "drop"].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove("drag"); }));
dz.addEventListener("drop", (e) => { e.stopPropagation(); handleFiles([...e.dataTransfer.files]); });
$("#file-input").addEventListener("change", (e) => { const files = [...e.target.files]; e.target.value = ""; handleFiles(files); });
$("#url-btn").addEventListener("click", async () => {
  const u = $("#src-url").value.trim(); if (!u) return;
  busy(true, t("busy.download"));
  try {
    const r = await fetch(u); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const name = decodeURIComponent(new URL(u).pathname.split("/").pop() || "download");
    busy(false);
    await handleFiles([new File([await r.blob()], name)]);
  } catch (e) { busy(false); alert(t("err.download") + "\n" + errMsg(e)); }
});

/** Same file picked twice (or via two events) → keep it once. */
function uniqueFiles(files) {
  const seen = new Set();
  return files.filter((f) => { const k = `${f.name}|${f.size}|${f.lastModified || 0}`; if (seen.has(k)) return false; seen.add(k); return true; });
}

async function handleFiles(files) {
  files = uniqueFiles(files || []);
  if (!files.length || state.loading) return; // ignore a second event while the first upload is still being read
  const total = files.reduce((a, f) => a + f.size, 0);
  if (total > 1.2 * 1024 ** 3 && !confirm(t("upload.big", { size: fmtBytes(total) }))) return;
  if (window.OGCEditor && OGCEditor.isDirty() && !confirm(t("edit.leaveConfirm"))) return;
  if (window.OGCEditor) OGCEditor.close(true);
  state.loading = true;
  busy(true, t("busy.reading", { size: fmtBytes(total) })); await tick();
  try {
    const eng = await engine();
    const inputs = await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
    busy(true, t("busy.analysing")); await tick();
    const meta = await eng.load(inputs);
    if (!meta.datasets.length) throw new Error(t("err.noData") + "\n" + meta.skipped.slice(0, 8).join("\n"));
    // fresh start for the new data: old map layers, popups, attribute table, result and input CRS are cleared
    state.meta = meta; state.xy = {}; state.sel = new Set(meta.datasets.map((d) => d.id)); state.result = null;
    $("#in-crs").value = ""; $("#attr-wrap").classList.add("hidden"); $("#attr-table").innerHTML = ""; mapMsg("");
    document.querySelectorAll(".maplibregl-popup").forEach((p) => p.remove());
    clearMap();
    renderDatasets(); goto(2);
    toast(t("upload.loaded", { n: meta.datasets.length }), "ok");
  } catch (e) { alert(t("err.open") + "\n" + errMsg(e)); state.loading = false; busy(false); return; }
  finally { busy(false); state.loading = false; } // the next upload is possible right away – previews below run in the background
  initMap(); await mapLoaded();
  const meta = state.meta;
  for (const ds of meta.datasets.slice(0, 5)) {
    if (state.meta !== meta) break; // a newer upload started
    if (ds.kind === "raster") { if (ds.georeferenced) await showRaster(ds); } else await showVector(ds, ds.layers[0]);
  }
}

// "Upload new data" from anywhere: button in step 2, and dropping files anywhere on the page
$("#reupload-btn").addEventListener("click", () => $("#file-input").click());
const setDropMsg = () => document.body.setAttribute("data-drop-msg", t("upload.dropAny"));
setDropMsg(); document.addEventListener("ogc:lang", setDropMsg);
document.addEventListener("dragover", (e) => { if ([...(e.dataTransfer?.types || [])].includes("Files")) { e.preventDefault(); document.body.classList.add("drag-any"); } });
document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) document.body.classList.remove("drag-any"); });
document.addEventListener("drop", (e) => {
  document.body.classList.remove("drag-any");
  if (!e.dataTransfer || !e.dataTransfer.files.length) return;
  e.preventDefault();
  if (e.target.closest && e.target.closest("#dropzone")) return; // handled by the drop zone itself
  handleFiles([...e.dataTransfer.files]);
});

function renderDatasets() {
  const m = state.meta;
  const crs = (c, fallback) => (c ? `<b>${esc(c.code || "")}</b> ${esc(c.name || "")}` : fallback);
  $("#ds-list").innerHTML = m.datasets.map((ds) => {
    const edited = ds.edited ? ` <span class="chip e">✏️ ${esc(t("ds.edited"))}</span>` : "";
    const undo = ds.canUndo ? `<button class="btn small ghost" data-undo="${esc(ds.id)}" title="${esc(t("edit.undo"))}">↶ ${esc(t("edit.undo"))}</button>` : "";
    const head = `<h4><input type="checkbox" data-ds="${esc(ds.id)}" ${state.sel.has(ds.id) ? "checked" : ""}> <span class="ds-name">${esc(ds.path)}</span> <span class="chip ${ds.kind === "raster" ? "r" : ""}">${esc(t("kind." + ds.kind))}</span>${edited}</h4><div class="meta">${esc(t("ds.driver"))}: <b>${esc(ds.driver)}</b></div>`;
    if (ds.kind === "raster") {
      return `<div class="ds">${head}<div class="meta">${ds.width} × ${ds.height} px · ${t("ds.bands", { n: ds.bands.length })}${ds.bands[0]?.type ? " · " + esc(ds.bands[0].type) : ""}${ds.pixelSize ? ` · ${esc(t("ds.pixel"))} ${(+ds.pixelSize[0]).toPrecision(5)}` : ""}${ds.bands[0]?.nodata != null ? ` · NoData ${esc(ds.bands[0].nodata)}` : ""}<br>
        CRS: ${crs(ds.crs, `<span class="chip w">${esc(t("ds.crsUnknownAssign"))}</span>`)}</div>
        <div class="lyr btn-row"><button class="btn small" data-show-r="${esc(ds.id)}">🗺️ ${esc(t("ds.show"))}</button><button class="btn small accent" data-edit-r="${esc(ds.id)}">✏️ ${esc(t("ds.edit"))}</button>${undo}</div></div>`;
    }
    const lyrs = ds.layers.map((l, i) => {
      const opt = (sel) => `<option value="">–</option>` + l.fields.map((f) => `<option ${f.name === sel ? "selected" : ""}>${esc(f.name)}</option>`).join("");
      const xy = l.tabular ? `<div class="xy">X/lon <select data-xy="${esc(ds.id)}|${esc(l.name)}|x">${opt(l.xyGuess?.x)}</select> Y/lat <select data-xy="${esc(ds.id)}|${esc(l.name)}|y">${opt(l.xyGuess?.y)}</select></div>` : "";
      return `<div class="lyr"><label><input type="checkbox" data-lyr="${esc(ds.id)}|${esc(l.name)}" checked style="width:auto"> <span class="name">${esc(l.name)}</span></label>
        <span class="chip">${esc(l.geometryType || (l.tabular ? t("ds.table") : "?"))}</span> <span class="muted">${esc(t("ds.features", { n: l.featureCount ?? "?", f: l.fields.length }))}</span><br>
        CRS: ${crs(l.crs, l.tabular ? `<span class='muted'>${esc(t("ds.crsFromXY"))}</span>` : `<span class="chip w">${esc(t("ds.crsUnknown"))}</span>`)}
        ${xy}<div class="btn-row"><button class="btn small" data-show-v="${esc(ds.id)}|${i}">🗺️ ${esc(t("ds.show"))}</button><button class="btn small accent" data-edit-v="${esc(ds.id)}|${i}">✏️ ${esc(t("ds.edit"))}</button>${i === 0 ? undo : ""}</div></div>`;
    }).join("");
    return `<div class="ds">${head}${lyrs}</div>`;
  }).join("");
  $("#skipped").textContent = m.skipped.length ? t("ds.skipped") + " " + m.skipped.join(", ") : "";
  for (const ds of m.datasets) for (const l of ds.layers || []) if (l.tabular && l.xyGuess && !state.xy[`${ds.id}:${l.name}`]) state.xy[`${ds.id}:${l.name}`] = { ...l.xyGuess };
}
/** After an edit / undo: take the engine's new summary, keep selections, redraw the list. */
function refreshMeta(summary) {
  const old = new Set(state.meta.datasets.map((d) => d.id));
  state.meta = { datasets: summary.datasets, skipped: state.meta.skipped };
  for (const d of summary.datasets) if (!old.has(d.id)) state.sel.add(d.id);
  for (const id of [...state.sel]) if (!summary.datasets.some((d) => d.id === id)) state.sel.delete(id);
  state.result = null;
  renderDatasets(); updateStepLocks();
}
const findDs = (id) => state.meta.datasets.find((d) => d.id === id);
$("#ds-list").addEventListener("change", (e) => {
  const el = e.target;
  if (el.dataset.ds) el.checked ? state.sel.add(el.dataset.ds) : state.sel.delete(el.dataset.ds);
  if (el.dataset.xy) { const [ds, l, axis] = el.dataset.xy.split("|"); const k = `${ds}:${l}`; state.xy[k] = state.xy[k] || {}; state.xy[k][axis] = el.value; }
});
$("#ds-list").addEventListener("click", async (e) => {
  const el = e.target.closest("button"); if (!el) return;
  if (el.dataset.showR) showRaster(findDs(el.dataset.showR));
  if (el.dataset.showV) { const [id, i] = el.dataset.showV.split("|"); const ds = findDs(id); showVector(ds, ds.layers[+i]); }
  if (el.dataset.editV) { const [id, i] = el.dataset.editV.split("|"); const ds = findDs(id); window.OGCEditor && OGCEditor.openVector(ds, ds.layers[+i]); }
  if (el.dataset.editR) window.OGCEditor && OGCEditor.openRaster(findDs(el.dataset.editR));
  if (el.dataset.undo) {
    if (window.OGCEditor) OGCEditor.close(true);
    busy(true, t("busy.working")); await tick();
    try {
      const res = await (await engine()).undo(el.dataset.undo);
      const removed = !res.datasets.some((d) => d.id === el.dataset.undo);
      if (removed) { clearMap(); }
      refreshMeta(res);
      const ds = res.id && findDs(res.id);
      busy(false);
      if (ds) { if (ds.kind === "raster") await showRaster(ds); else await showVector(ds, ds.layers[0]); }
      toast(t("edit.undone"));
    } catch (err) { alert(errMsg(err)); } finally { busy(false); }
  }
});

// ------------------------------------------------------------------ formats & CRS
function fillFormats() {
  const pref = new URLSearchParams(location.search).get("to");
  const lastV = pref || load("fmt_v", "GeoJSON"), lastR = load("fmt_r", "GTiff");
  $("#fmt-vector").innerHTML = OGC.VECTOR_FORMATS.map((f) => `<option value="${f.code}" ${f.code.toLowerCase() === String(lastV).toLowerCase() ? "selected" : ""}>${esc(f.name)}${f.ext ? ` (.${f.ext})` : ""}</option>`).join("");
  $("#fmt-raster").innerHTML = OGC.RASTER_FORMATS.map((f) => `<option value="${f.code}" ${f.code === lastR ? "selected" : ""}>${esc(f.name)} (.${f.ext})</option>`).join("");
  renderRecent();
}
function updateFmtNote() {
  const kinds = new Set((state.meta?.datasets || []).filter((d) => state.sel.has(d.id)).map((d) => d.kind));
  $("#fmt-vector").closest("label").classList.toggle("hidden", !kinds.has("vector"));
  $("#fmt-raster").closest("label").classList.toggle("hidden", !kinds.has("raster"));
  const notes = [];
  for (const k of kinds) {
    const f = OGC.findFormat($(k === "vector" ? "#fmt-vector" : "#fmt-raster").value, k); if (!f) continue;
    if (f.fixedCrs) notes.push(t("note.fixedCrs", { name: f.name, crs: f.fixedCrs }));
    if (f.note) notes.push(f.note);
    if (f.byteOnly) notes.push(t("note.byteOnly", { name: f.name }));
  }
  if ((state.meta?.datasets || []).some((d) => d.edited && d.kind === "vector" && state.sel.has(d.id))) notes.push(t("note.edited"));
  $("#fmt-note").textContent = notes.join(" ");
}
["#fmt-vector", "#fmt-raster"].forEach((s) => $(s).addEventListener("change", updateFmtNote));
function crsSearch(e) { $("#crs-list").innerHTML = OGC.searchCrs(e.target.value, 40).map((c) => `<option value="${esc(c.code)}">${esc(c.name)}</option>`).join(""); }
function bindCrs(el) { el.addEventListener("input", crsSearch); el.addEventListener("focus", crsSearch); }
["#out-crs", "#in-crs", "#c-src", "#c-dst"].forEach((s) => bindCrs($(s)));
$("#in-crs").addEventListener("change", () => { if (!state.meta) return; clearMap(); state.meta.datasets.slice(0, 5).forEach((ds) => (ds.kind === "raster" ? showRaster(ds) : showVector(ds, ds.layers[0]))); });
$("#clip-view").addEventListener("click", () => { if (!map) return; const b = map.getBounds(); $("#clip").value = [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((v) => v.toFixed(6)).join(","); });
function renderRecent() {
  const rec = load("recent", []);
  $("#recent").innerHTML = rec.length ? esc(t("recent")) + " " + rec.map((r) => `<span class="chip" data-recent="${esc(r.f)}|${esc(r.crs || "")}">${esc(r.f)}${r.crs ? " · " + esc(r.crs) : ""}</span>`).join("") : "";
}
$("#recent").addEventListener("click", (e) => {
  const v = e.target.dataset.recent; if (!v) return;
  const [f, crs] = v.split("|");
  if (OGC.findFormat(f, "vector")) $("#fmt-vector").value = f; else $("#fmt-raster").value = f;
  $("#out-crs").value = crs; $("#file-input").click();
});

// ------------------------------------------------------------------ convert
const lines = (s) => s.split(/\n/).map((x) => x.trim()).filter(Boolean);
$("#convert-btn").addEventListener("click", async () => {
  const layers = {};
  $$("[data-lyr]").forEach((c) => { const [ds, l] = c.dataset.lyr.split("|"); layers[ds] = layers[ds] || []; if (c.checked) layers[ds].push(l); });
  const clip = $("#clip").value.trim() ? $("#clip").value.split(",").map(Number) : null;
  if (clip && (clip.length !== 4 || clip.some(isNaN))) return alert(t("err.clip"));
  const opts = {
    format: $("#fmt-vector").value, rasterFormat: $("#fmt-raster").value,
    outCrs: $("#out-crs").value.trim() || null, inCrs: $("#in-crs").value.trim() || null,
    datasets: [...state.sel], layers, xy: state.xy, clipBbox: clip,
    simplify: $("#simplify").value ? +$("#simplify").value : null, resampling: $("#resampling").value,
    lco: lines($("#lco").value), dsco: lines($("#dsco").value),
  };
  if (!opts.datasets.length) return alert(t("err.selectOne"));
  busy(true, t("busy.converting")); await tick();
  try {
    const res = await (await engine()).convert(opts);
    store("fmt_v", opts.format); store("fmt_r", opts.rasterFormat);
    const kinds = new Set(state.meta.datasets.filter((d) => state.sel.has(d.id)).map((d) => d.kind));
    const f = kinds.has("vector") ? opts.format : opts.rasterFormat;
    store("recent", [{ f, crs: opts.outCrs }, ...load("recent", []).filter((r) => !(r.f === f && r.crs === opts.outCrs))].slice(0, 6)); renderRecent();
    state.result = res;
    renderResult(res); goto(4);
  } catch (e) { alert(t("err.convert") + "\n" + errMsg(e)); } finally { busy(false); }
});
function renderResult(res) {
  if (state.lastUrl) URL.revokeObjectURL(state.lastUrl);
  state.lastUrl = URL.createObjectURL(new Blob([res.zip], { type: "application/zip" }));
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  const items = res.results.map((r) => (r.ok ? `<li>✅ <b>${esc(r.name)}</b> → ${r.files.map(esc).join(", ")}</li>` : `<li>❌ <b>${esc(r.name)}</b>: <span class="error">${esc(r.error)}</span></li>`)).join("");
  $("#result").innerHTML = `<div class="result-ok">
    ${res.ok ? `<a class="btn primary big" href="${state.lastUrl}" download="opengeoconvert_${stamp}.zip">⬇ ${esc(t("res.download"))} (${fmtBytes(res.zip.length)})</a>` : `<p class='error'>${esc(t("res.nothing"))}</p>`}
    <ul>${items}</ul>
    <details><summary>${esc(t("res.log"))}</summary><pre class="log">${esc(res.log.join("\n"))}</pre></details>
    <p class="muted small">${esc(t("res.local"))}</p></div>`;
}

// ------------------------------------------------------------------ coordinates
$("#c-swap").addEventListener("click", () => { const a = $("#c-src").value; $("#c-src").value = $("#c-dst").value; $("#c-dst").value = a; });
$("#c-go").addEventListener("click", async () => {
  $("#c-err").textContent = "";
  const pts = lines($("#c-in").value).map((l) => l.split(/[\s,;]+/).map(Number));
  if (pts.some((p) => p.length < 2 || p.some(isNaN))) { $("#c-err").textContent = t("err.twoNumbers"); return; }
  try {
    const out = await (await engine()).transform(pts.map((p) => p.slice(0, 2)), $("#c-src").value, $("#c-dst").value);
    $("#c-out").value = out.map((c) => c.map((v) => +(+v).toFixed(8)).join(" ")).join("\n");
  } catch (e) { $("#c-err").textContent = errMsg(e); } finally { busy(false); }
});

// ------------------------------------------------------------------ formats tab
async function renderFormatsTab() {
  const tbl = (arr) => `<div class="table-wrap"><table class="fmt-table"><thead><tr><th>${esc(t("fmt.code"))}</th><th>${esc(t("fmt.name"))}</th><th>${esc(t("fmt.ext"))}</th><th>${esc(t("fmt.driver"))}</th><th>${esc(t("fmt.notes"))}</th></tr></thead><tbody>${arr.map((f) => `<tr><td>${esc(f.code)}</td><td>${esc(f.name)}</td><td>${esc(f.ext)}</td><td>${esc(f.driver)}</td><td>${esc([f.fixedCrs && "CRS " + f.fixedCrs, f.multiLayer && "multi-layer", f.note].filter(Boolean).join(" · "))}</td></tr>`).join("")}</tbody></table></div>`;
  $("#formats-out").innerHTML = `<h2>${esc(t("fmt.vectorOut"))}</h2>${tbl(OGC.VECTOR_FORMATS)}<h2>${esc(t("fmt.rasterOut"))}</h2>${tbl(OGC.RASTER_FORMATS)}`;
  try { await ready; renderDrivers(); } catch (_) { /* ignore */ }
}
function renderDrivers() {
  const d = state.engine?.Gdal?.drivers; if (!d) { $("#drivers").innerHTML = `<p>${esc(t("err.noEngine"))}</p>`; return; }
  const q = $("#drv-filter").value.toLowerCase();
  const all = [...Object.entries(d.vector || {}).map(([k, v]) => ({ k: "vector", n: k, l: v.longName || "" })), ...Object.entries(d.raster || {}).map(([k, v]) => ({ k: "raster", n: k, l: v.longName || "" }))]
    .filter((x) => !q || (x.n + x.l).toLowerCase().includes(q));
  $("#drivers").innerHTML = all.map((x) => `<div><span class="chip ${x.k === "raster" ? "r" : ""}">${x.k[0]}</span> <b>${esc(x.n)}</b> – ${esc(x.l)}</div>`).join("");
}
$("#drv-filter").addEventListener("input", renderDrivers);
document.addEventListener("ogc:lang", () => { if ($("#tab-formats").classList.contains("active")) renderFormatsTab(); });

$("#selftest-btn").addEventListener("click", async () => {
  const out = $("#selftest-out"); out.classList.remove("hidden"); out.textContent = t("busy.working");
  try {
    const steps = await (await engine()).selfTest();
    out.textContent = [`Browser: ${navigator.userAgent}`, `Engine: ${$("#engine-mode").textContent}`, ...steps].join("\n");
  } catch (e) { out.textContent = "❌ " + errMsg(e); } finally { busy(false); }
});
ready.then(() => { $("#engine-mode").textContent = $("#gdal-ver").textContent || "not loaded"; });

fillFormats();

// shared with editor.js
window.OGCApp = {
  state, t, esc, busy, tick, toast, errMsg, engine, initMap, mapLoaded, showVector, showRaster, renderAttrTable, refreshMeta, findDs, setDsVisible, clearMap, bindCrs, bboxOf, updateStepLocks,
  get map() { return map; },
};
