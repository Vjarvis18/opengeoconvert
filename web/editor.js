/* OpenGeoConvert – in-browser editor.
 * Vector: attribute table editing, add/rename/delete fields, select / move / reshape (drag vertices, drag midpoints to
 *         add a vertex, right-click a vertex to delete it), draw new points / lines / polygons, delete features, undo.
 * Raster: crop, NoData, band selection, data type, resample, assign CRS and a band calculator – all via GDAL.
 */
(function () {
  "use strict";
  const A = window.OGCApp;
  if (!A) return;
  const { t, esc } = A;
  const $ = (s, el = document) => el.querySelector(s);
  const ed = $("#editor"), hint = $("#edit-hint"), wrap = $(".mapwrap");
  let bar = null; // floating tool palette drawn on the map itself

  const S = { mode: null, ds: null, lyr: null, fc: null, fields: [], sel: null, tool: "select", draw: [], undo: [], dirty: false, page: 0, filter: "", drag: null, nextId: 1, handlers: [] };
  const PAGE = 100;
  const IDS = { feat: "ed-feat", sel: "ed-sel", vtx: "ed-vtx", draw: "ed-draw", box: "ed-box" };
  const LAYERS = [`${IDS.feat}-fill`, `${IDS.feat}-line`, `${IDS.feat}-pt`, `${IDS.sel}-fill`, `${IDS.sel}-line`, `${IDS.sel}-pt`, `${IDS.draw}-line`, `${IDS.draw}-pt`, `${IDS.vtx}-pt`, `${IDS.box}-fill`, `${IDS.box}-line`];
  const isNum = (type) => /Integer|Real|Int64|Float|Double/i.test(type || "");
  const family = (gt) => (/Point/i.test(gt || "") ? "point" : /Line/i.test(gt || "") ? "line" : /Polygon/i.test(gt || "") ? "polygon" : null);

  // ------------------------------------------------------------------ geometry helpers
  function parts(g) {
    const out = [];
    const add = (x) => {
      if (!x) return;
      switch (x.type) {
        case "Point": out.push({ arr: [x.coordinates], closed: false, point: true }); break;
        case "MultiPoint": out.push({ arr: x.coordinates, closed: false, point: true, multi: true }); break;
        case "LineString": out.push({ arr: x.coordinates, closed: false }); break;
        case "MultiLineString": x.coordinates.forEach((a) => out.push({ arr: a, closed: false })); break;
        case "Polygon": x.coordinates.forEach((a) => out.push({ arr: a, closed: true })); break;
        case "MultiPolygon": x.coordinates.forEach((p) => p.forEach((a) => out.push({ arr: a, closed: true }))); break;
        case "GeometryCollection": x.geometries.forEach(add); break;
        default: break;
      }
    };
    add(g);
    return out;
  }
  const setPos = (p, ll) => { p[0] = ll[0]; p[1] = ll[1]; };
  function vertexFC(f) {
    const feats = [];
    if (!f || !f.geometry) return { type: "FeatureCollection", features: feats };
    const ps = parts(f.geometry);
    const total = ps.reduce((a, p) => a + p.arr.length, 0);
    ps.forEach((p, k) => {
      const n = p.closed ? p.arr.length - 1 : p.arr.length;
      for (let i = 0; i < n; i++) feats.push({ type: "Feature", properties: { k, i }, geometry: { type: "Point", coordinates: p.arr[i].slice(0, 2) } });
      if (p.point || total > 4000) return;
      const segs = p.closed ? n : n - 1;
      for (let i = 0; i < segs; i++) {
        const a = p.arr[i], b = p.arr[(i + 1) % p.arr.length];
        feats.push({ type: "Feature", properties: { k, i, mid: 1 }, geometry: { type: "Point", coordinates: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] } });
      }
    });
    return { type: "FeatureCollection", features: feats };
  }
  function translate(g, dx, dy) { for (const p of parts(g)) for (const c of p.arr) { c[0] += dx; c[1] += dy; } }

  // ------------------------------------------------------------------ state helpers
  const feature = (id) => S.fc.features.find((f) => f.id === id);
  function pushUndo() { S.undo.push(JSON.stringify(S.fc)); if (S.undo.length > 40) S.undo.shift(); S.dirty = true; }
  function undo() {
    if (!S.undo.length) return A.toast(t("edit.nothingUndo"));
    S.fc = JSON.parse(S.undo.pop());
    if (S.sel && !feature(S.sel)) S.sel = null;
    S.dirty = true; refresh(); renderTable();
  }
  function syncFields() {
    const known = new Set(S.fields.map((f) => f.name));
    for (const f of S.fc.features) for (const k of Object.keys(f.properties || {})) if (!known.has(k)) { known.add(k); S.fields.push({ name: k, type: typeof f.properties[k] === "number" ? "Real" : "String" }); }
  }

  // ------------------------------------------------------------------ map layers
  function src(id, data) { const m = A.map; if (m.getSource(id)) m.getSource(id).setData(data); else m.addSource(id, { type: "geojson", data }); }
  function addLayers() {
    const m = A.map;
    const poly = ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon"]]];
    const line = ["in", ["geometry-type"], ["literal", ["Polygon", "MultiPolygon", "LineString", "MultiLineString"]]];
    const pt = ["in", ["geometry-type"], ["literal", ["Point", "MultiPoint"]]];
    const empty = { type: "FeatureCollection", features: [] };
    [IDS.feat, IDS.sel, IDS.vtx, IDS.draw].forEach((id) => src(id, empty));
    m.addLayer({ id: `${IDS.feat}-fill`, type: "fill", source: IDS.feat, filter: poly, paint: { "fill-color": "#2563eb", "fill-opacity": 0.22 } });
    m.addLayer({ id: `${IDS.feat}-line`, type: "line", source: IDS.feat, filter: line, paint: { "line-color": "#2563eb", "line-width": 1.8 } });
    m.addLayer({ id: `${IDS.feat}-pt`, type: "circle", source: IDS.feat, filter: pt, paint: { "circle-color": "#2563eb", "circle-radius": 5, "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } });
    m.addLayer({ id: `${IDS.sel}-fill`, type: "fill", source: IDS.sel, filter: poly, paint: { "fill-color": "#f97316", "fill-opacity": 0.3 } });
    m.addLayer({ id: `${IDS.sel}-line`, type: "line", source: IDS.sel, filter: line, paint: { "line-color": "#f97316", "line-width": 3 } });
    m.addLayer({ id: `${IDS.sel}-pt`, type: "circle", source: IDS.sel, filter: pt, paint: { "circle-color": "#f97316", "circle-radius": 7, "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
    m.addLayer({ id: `${IDS.draw}-line`, type: "line", source: IDS.draw, paint: { "line-color": "#db2777", "line-width": 2.2, "line-dasharray": [2, 1.5] } });
    m.addLayer({ id: `${IDS.draw}-pt`, type: "circle", source: IDS.draw, filter: pt, paint: { "circle-color": "#db2777", "circle-radius": 4.5, "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } });
    m.addLayer({ id: `${IDS.vtx}-pt`, type: "circle", source: IDS.vtx, paint: {
      "circle-radius": ["case", ["has", "mid"], 3.5, 5.5], "circle-color": ["case", ["has", "mid"], "#ffffff", "#f97316"],
      "circle-opacity": ["case", ["has", "mid"], 0.85, 1], "circle-stroke-color": ["case", ["has", "mid"], "#f97316", "#ffffff"], "circle-stroke-width": 2 } });
  }
  function removeLayers() {
    const m = A.map; if (!m) return;
    for (const id of LAYERS) if (m.getLayer(id)) m.removeLayer(id);
    for (const id of Object.values(IDS)) if (m.getSource(id)) m.removeSource(id);
  }
  function refresh() {
    if (!A.map || !S.fc) return;
    const s = S.sel && feature(S.sel);
    src(IDS.feat, { type: "FeatureCollection", features: S.fc.features.filter((f) => f.geometry && f.id !== S.sel) });
    src(IDS.sel, { type: "FeatureCollection", features: s && s.geometry ? [s] : [] });
    src(IDS.vtx, S.tool === "select" ? vertexFC(s) : { type: "FeatureCollection", features: [] });
    const d = S.draw;
    const dl = [];
    if (d.length) {
      d.forEach((c) => dl.push({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: c } }));
      if (d.length > 1) dl.push({ type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: S.tool === "polygon" && d.length > 2 ? [...d, d[0]] : d } });
    }
    src(IDS.draw, { type: "FeatureCollection", features: dl });
    updateCounts();
  }

  // ------------------------------------------------------------------ map interaction
  function on(type, layerOrFn, fn) {
    const m = A.map;
    if (fn) { m.on(type, layerOrFn, fn); S.handlers.push(() => m.off(type, layerOrFn, fn)); } else { m.on(type, layerOrFn); S.handlers.push(() => m.off(type, layerOrFn)); }
  }
  const hitLayers = () => [`${IDS.sel}-fill`, `${IDS.sel}-line`, `${IDS.sel}-pt`, `${IDS.feat}-fill`, `${IDS.feat}-line`, `${IDS.feat}-pt`];
  function hitFeature(point) {
    const m = A.map;
    const box = [[point.x - 4, point.y - 4], [point.x + 4, point.y + 4]];
    const hits = m.queryRenderedFeatures(box, { layers: hitLayers().filter((l) => m.getLayer(l)) });
    const order = (h) => (/-pt$/.test(h.layer.id) ? 0 : /-line$/.test(h.layer.id) ? 1 : 2); // points/lines win over polygon fills
    hits.sort((a, b) => order(a) - order(b));
    return hits.length ? hits[0].id : null;
  }
  function bindMap() {
    const m = A.map;
    m.doubleClickZoom.disable();
    on("click", (e) => {
      if (S.drag) return;
      if (S.tool === "select" || S.tool === "move") { select(hitFeature(e.point), false); return; }
      const ll = [e.lngLat.lng, e.lngLat.lat];
      if (S.tool === "point") { addFeature({ type: "Point", coordinates: ll }); return; }
      S.draw.push(ll); refresh(); setHint();
    });
    on("dblclick", (e) => { if (S.tool === "line" || S.tool === "polygon") { e.preventDefault(); if (S.draw.length > 1) S.draw.pop(); finishDraw(); } });
    const startVertex = (e) => {
      if (S.tool !== "select" || !e.features || !e.features.length) return;
      e.preventDefault();
      const f = feature(S.sel); if (!f) return;
      const { k, i, mid } = e.features[0].properties;
      pushUndo();
      const p = parts(f.geometry)[k];
      let idx = i;
      if (mid) { idx = i + 1; p.arr.splice(idx, 0, [e.lngLat.lng, e.lngLat.lat]); }
      S.drag = { kind: "vertex", p, idx };
      m.dragPan.disable(); m.getCanvas().style.cursor = "grabbing";
    };
    on("mousedown", `${IDS.vtx}-pt`, startVertex);
    on("touchstart", `${IDS.vtx}-pt`, (e) => { if (e.points && e.points.length === 1) startVertex(e); });
    const startMove = (e) => {
      if (S.tool !== "move") return;
      const id = hitFeature(e.point);
      if (id == null) return;
      e.preventDefault();
      if (id !== S.sel) select(id, false);
      pushUndo();
      S.drag = { kind: "move", last: [e.lngLat.lng, e.lngLat.lat] };
      m.dragPan.disable(); m.getCanvas().style.cursor = "grabbing";
    };
    on("mousedown", startMove);
    on("touchstart", (e) => { if (e.points && e.points.length === 1) startMove(e); });
    const moveDrag = (e) => {
      if (!S.drag) return;
      const ll = [e.lngLat.lng, e.lngLat.lat];
      if (S.drag.kind === "vertex") {
        const { p, idx } = S.drag;
        setPos(p.arr[idx], ll);
        if (p.closed && idx === 0) setPos(p.arr[p.arr.length - 1], ll);
      } else {
        const f = feature(S.sel); if (f) translate(f.geometry, ll[0] - S.drag.last[0], ll[1] - S.drag.last[1]);
        S.drag.last = ll;
      }
      refresh();
    };
    on("mousemove", moveDrag); on("touchmove", moveDrag);
    const endDrag = () => {
      if (!S.drag) return;
      setTimeout(() => { S.drag = null; }, 0); // swallow the click that follows mouseup
      m.dragPan.enable(); m.getCanvas().style.cursor = "";
      renderTable();
    };
    on("mouseup", endDrag); on("touchend", endDrag);
    on("contextmenu", `${IDS.vtx}-pt`, (e) => {
      e.preventDefault();
      const f = feature(S.sel); if (!f || !e.features.length) return;
      const { k, i, mid } = e.features[0].properties; if (mid) return;
      const p = parts(f.geometry)[k];
      const n = p.closed ? p.arr.length - 1 : p.arr.length;
      const min = p.point ? (p.multi ? 2 : Infinity) : p.closed ? 4 : 3;
      if (n < min) return A.toast(t("edit.minVertices"));
      pushUndo();
      if (p.closed && i === 0) { p.arr.splice(0, 1); p.arr[p.arr.length - 1] = p.arr[0].slice(); } else p.arr.splice(i, 1);
      refresh();
    });
    on("mouseenter", `${IDS.vtx}-pt`, () => { if (!S.drag) m.getCanvas().style.cursor = "pointer"; });
    on("mouseleave", `${IDS.vtx}-pt`, () => { if (!S.drag) m.getCanvas().style.cursor = ""; });
    const keys = (e) => {
      if (!S.mode || S.mode !== "vector" || /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || "")) return;
      if (e.key === "Escape") { S.draw = []; setTool("select"); }
      else if (e.key === "Enter" && S.draw.length) finishDraw();
      else if ((e.key === "Delete" || e.key === "Backspace") && S.sel != null) { e.preventDefault(); deleteSelected(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
    };
    document.addEventListener("keydown", keys);
    S.handlers.push(() => document.removeEventListener("keydown", keys));
  }

  function addFeature(geometry) {
    pushUndo();
    const props = {}; S.fields.forEach((f) => { props[f.name] = null; });
    const f = { type: "Feature", id: S.nextId++, properties: props, geometry };
    S.fc.features.push(f);
    S.sel = f.id; S.page = Math.floor((S.fc.features.length - 1) / PAGE); S.filter = "";
    refresh(); renderTable(); A.toast(t("edit.added"));
  }
  function finishDraw() {
    const d = S.draw;
    if (S.tool === "line") { if (d.length < 2) return A.toast(t("edit.needPoints", { n: 2 })); addFeature({ type: "LineString", coordinates: d.slice() }); }
    else if (S.tool === "polygon") { if (d.length < 3) return A.toast(t("edit.needPoints", { n: 3 })); addFeature({ type: "Polygon", coordinates: [[...d, d[0].slice()]] }); }
    S.draw = []; refresh(); setHint();
  }
  function select(id, zoom) {
    S.sel = id;
    if (zoom && id != null) zoomTo(id);
    if (id != null) { const idx = visibleRows().findIndex((f) => f.id === id); if (idx >= 0) S.page = Math.floor(idx / PAGE); }
    refresh(); renderTable();
    const row = ed.querySelector(`tr[data-fid="${id}"]`); if (row) row.scrollIntoView({ block: "nearest" });
  }
  function zoomTo(id) {
    const f = feature(id); if (!f || !f.geometry || !A.map) return;
    const b = A.bboxOf({ features: [f] }); if (!b) return;
    A.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 80, maxZoom: 18, duration: 500 });
  }
  function deleteSelected() {
    if (S.sel == null) return A.toast(t("edit.selectFirst"));
    pushUndo();
    S.fc.features = S.fc.features.filter((f) => f.id !== S.sel);
    S.sel = null; refresh(); renderTable();
  }
  function setTool(tool) {
    const fam = family(S.lyr.geometryType);
    if (["point", "line", "polygon"].includes(tool) && fam && fam !== tool) return A.toast(t("edit.wrongType", { type: S.lyr.geometryType }));
    if (S.draw.length && tool !== S.tool) S.draw = [];
    S.tool = tool;
    ed.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === tool));
    if (bar) bar.querySelectorAll("[data-tool]").forEach((b) => b.classList.toggle("on", b.dataset.tool === tool));
    if (A.map) A.map.getCanvas().style.cursor = tool === "select" ? "" : tool === "move" ? "move" : "crosshair";
    refresh(); setHint();
  }
  function setHint() {
    if (S.mode === "raster") {
      if (S.tool === "cropbox") { hint.textContent = t("edit.r.hintBox"); hint.classList.remove("hidden"); } else hint.classList.add("hidden");
      return;
    }
    if (!S.mode || S.mode !== "vector") { hint.classList.add("hidden"); return; }
    const k = { select: "edit.hint.select", move: "edit.hint.move", point: "edit.hint.point", line: "edit.hint.line", polygon: "edit.hint.polygon" }[S.tool];
    hint.textContent = t(k) + (S.draw.length ? ` (${S.draw.length})` : "");
    hint.classList.remove("hidden");
  }

  // ------------------------------------------------------------------ vector panel
  function visibleRows() {
    const q = S.filter.trim().toLowerCase();
    if (!q) return S.fc.features;
    return S.fc.features.filter((f) => Object.values(f.properties || {}).some((v) => String(v ?? "").toLowerCase().includes(q)));
  }
  function updateCounts() { const c = ed.querySelector("#ed-count"); if (c) c.textContent = t("edit.count", { n: S.fc.features.length }) + (S.dirty ? " · " + t("edit.unsaved") : ""); updateBar(); }
  function renderVectorPanel() {
    const fam = family(S.lyr.geometryType);
    const tool = (id, ico, key, enabled = true) => `<button class="tool ${S.tool === id ? "on" : ""}" data-tool="${id}" ${enabled ? "" : "disabled"} title="${esc(t(key))}">${ico}<span>${esc(t(key))}</span></button>`;
    ed.innerHTML = `
      <div class="ed-head"><h3>✏️ ${esc(t("edit.title"))}: <span class="muted">${esc(S.ds.path)} · ${esc(S.lyr.name)}</span></h3><span id="ed-count" class="chip"></span></div>
      <div class="toolbar">
        <div class="group">${tool("select", "👆", "edit.tool.select")}${tool("move", "✋", "edit.tool.move")}</div>
        <div class="group">${tool("point", "📍", "edit.tool.point", !fam || fam === "point")}${tool("line", "〰️", "edit.tool.line", !fam || fam === "line")}${tool("polygon", "⬠", "edit.tool.polygon", !fam || fam === "polygon")}
          <button class="tool" data-act="finish" title="${esc(t("edit.finish"))}">✔<span>${esc(t("edit.finish"))}</span></button></div>
        <div class="group"><button class="tool" data-act="zoom">🔍<span>${esc(t("edit.zoom"))}</span></button><button class="tool danger" data-act="delete">🗑️<span>${esc(t("edit.deleteFeature"))}</span></button><button class="tool" data-act="undo">↶<span>${esc(t("edit.undo"))}</span></button></div>
        <div class="group right"><button class="btn primary" data-act="save">💾 ${esc(t("edit.save"))}</button><button class="btn ghost" data-act="close">✖ ${esc(t("edit.close"))}</button></div>
      </div>
      <div class="toolbar fields">
        <input id="ed-filter" placeholder="${esc(t("edit.filter"))}" value="${esc(S.filter)}">
        <span class="muted small">${esc(t("edit.fields"))}:</span>
        <select id="ed-field">${S.fields.map((f) => `<option>${esc(f.name)}</option>`).join("")}</select>
        <button class="btn small" data-act="addField">＋ ${esc(t("edit.addField"))}</button>
        <button class="btn small" data-act="renameField">✎ ${esc(t("edit.renameField"))}</button>
        <button class="btn small" data-act="fillField">⇣ ${esc(t("edit.fillField"))}</button>
        <button class="btn small danger" data-act="deleteField">🗑 ${esc(t("edit.deleteField"))}</button>
      </div>
      <div id="ed-table" class="ed-table"></div>
      <p class="muted small">${esc(t("edit.tips"))}</p>`;
    renderTable(); updateCounts(); setHint();
  }
  function renderTable() {
    const box = ed.querySelector("#ed-table"); if (!box || S.mode !== "vector") return;
    const rows = visibleRows();
    const pages = Math.max(1, Math.ceil(rows.length / PAGE));
    S.page = Math.min(S.page, pages - 1);
    const slice = rows.slice(S.page * PAGE, S.page * PAGE + PAGE);
    const head = `<tr><th>#</th><th>${esc(t("edit.geom"))}</th>${S.fields.map((f) => `<th>${esc(f.name)} <small class="muted">${esc(isNum(f.type) ? "123" : "abc")}</small></th>`).join("")}</tr>`;
    const body = slice.map((f) => `<tr data-fid="${f.id}" class="${f.id === S.sel ? "sel" : ""}"><td class="rid">${f.id}</td><td class="muted">${esc(f.geometry ? f.geometry.type : "–")}</td>${S.fields.map((fl) => {
      const v = f.properties ? f.properties[fl.name] : null;
      return `<td><input data-fid="${f.id}" data-field="${esc(fl.name)}" value="${esc(v ?? "")}" ${isNum(fl.type) ? 'inputmode="decimal"' : ""}></td>`;
    }).join("")}</tr>`).join("");
    box.innerHTML = `<div class="table-wrap"><table><thead>${head}</thead><tbody>${body || `<tr><td colspan="${S.fields.length + 2}" class="muted">${esc(t("edit.noRows"))}</td></tr>`}</tbody></table></div>
      <div class="pager"><button class="btn small ghost" data-act="prev" ${S.page ? "" : "disabled"}>‹</button> ${S.page + 1} / ${pages} <button class="btn small ghost" data-act="next" ${S.page < pages - 1 ? "" : "disabled"}>›</button></div>`;
  }
  function setValue(fid, field, raw) {
    const f = feature(fid); if (!f) return;
    const def = S.fields.find((x) => x.name === field);
    let v = raw === "" ? null : raw;
    if (v != null && def && isNum(def.type)) {
      const n = Number(String(v).replace(",", "."));
      if (!isFinite(n)) { A.toast(t("edit.notNumber", { field })); renderTable(); return; }
      v = /Integer|Int64/i.test(def.type) ? Math.round(n) : n;
    }
    pushUndo();
    f.properties = f.properties || {};
    f.properties[field] = v;
    updateCounts();
  }
  function fieldAction(act) {
    const cur = ed.querySelector("#ed-field")?.value;
    if (act === "addField") {
      const name = (prompt(t("edit.promptField")) || "").trim(); if (!name) return;
      if (!/^[\p{L}\p{N}_ ]{1,64}$/u.test(name)) return A.toast(t("edit.badFieldName"));
      if (S.fields.some((f) => f.name === name)) return A.toast(t("edit.fieldExists"));
      const num = confirm(t("edit.promptNumeric"));
      pushUndo();
      S.fields.push({ name, type: num ? "Real" : "String" });
      S.fc.features.forEach((f) => { f.properties = f.properties || {}; f.properties[name] = null; });
      renderVectorPanel();
    } else if (act === "renameField") {
      if (!cur) return;
      const name = (prompt(t("edit.promptRename", { field: cur }), cur) || "").trim(); if (!name || name === cur) return;
      if (!/^[\p{L}\p{N}_ ]{1,64}$/u.test(name)) return A.toast(t("edit.badFieldName"));
      if (S.fields.some((f) => f.name === name)) return A.toast(t("edit.fieldExists"));
      pushUndo();
      S.fields.find((f) => f.name === cur).name = name;
      S.fc.features.forEach((f) => { if (f.properties && cur in f.properties) { f.properties[name] = f.properties[cur]; delete f.properties[cur]; } });
      renderVectorPanel();
    } else if (act === "deleteField") {
      if (!cur || !confirm(t("edit.confirmDeleteField", { field: cur }))) return;
      pushUndo();
      S.fields = S.fields.filter((f) => f.name !== cur);
      S.fc.features.forEach((f) => { if (f.properties) delete f.properties[cur]; });
      renderVectorPanel();
    } else if (act === "fillField") {
      if (!cur) return;
      const rows = visibleRows();
      const val = prompt(t("edit.promptFill", { field: cur, n: rows.length })); if (val == null) return;
      const def = S.fields.find((f) => f.name === cur);
      let v = val === "" ? null : val;
      if (v != null && isNum(def.type)) { v = Number(v); if (!isFinite(v)) return A.toast(t("edit.notNumber", { field: cur })); }
      pushUndo();
      rows.forEach((f) => { f.properties = f.properties || {}; f.properties[cur] = v; });
      renderTable(); updateCounts();
    }
  }
  ed.addEventListener("click", async (e) => {
    const b = e.target.closest("button"); const row = e.target.closest("tr[data-fid]");
    if (!b && row && e.target.tagName !== "INPUT") { select(+row.dataset.fid, true); return; }
    if (!b) return;
    if (b.dataset.tool) return setTool(b.dataset.tool);
    const act = b.dataset.act;
    if (S.mode === "raster") return rasterAction(b.dataset.op);
    await vectorAction(act);
  });
  async function vectorAction(act) {
    switch (act) {
      case "finish": finishDraw(); break;
      case "zoom": if (S.sel == null) A.toast(t("edit.selectFirst")); else zoomTo(S.sel); break;
      case "zoomAll": { const bb = A.bboxOf(S.fc); if (bb && A.map) A.map.fitBounds([[bb[0], bb[1]], [bb[2], bb[3]]], { padding: 40, maxZoom: 17, duration: 500 }); break; }
      case "delete": deleteSelected(); break;
      case "undo": undo(); break;
      case "save": await save(); break;
      case "close": close(false); break;
      case "prev": S.page--; renderTable(); break;
      case "next": S.page++; renderTable(); break;
      default: if (act) fieldAction(act);
    }
  }

  // ------------------------------------------------------------------ on-map tool palette
  function mbtn(attrs, ico, key, cls = "") {
    const label = esc(t(key));
    return `<button type="button" class="mtool ${cls}" ${attrs} title="${label}" aria-label="${label}" data-tip="${label}">${ico}</button>`;
  }
  function renderBar() {
    if (!wrap || !S.mode) return;
    if (!bar) {
      bar = document.createElement("div");
      bar.className = "map-edit-bar";
      bar.setAttribute("role", "toolbar");
      bar.addEventListener("click", onBarClick);
      ["mousedown", "dblclick", "contextmenu", "wheel", "touchstart"].forEach((ev) => bar.addEventListener(ev, (e) => e.stopPropagation()));
      wrap.appendChild(bar);
    }
    bar.setAttribute("aria-label", t("edit.mapTools"));
    if (S.mode === "vector") {
      const fam = family(S.lyr.geometryType);
      const tool = (id, ico, key, ok = true) => mbtn(`data-tool="${id}" ${ok ? "" : "disabled"}`, ico, key, S.tool === id ? "on" : "");
      bar.innerHTML = `
        <div class="mgroup">${tool("select", "👆", "edit.tool.select")}${tool("move", "✋", "edit.tool.move")}</div>
        <div class="mgroup">${tool("point", "📍", "edit.tool.point", !fam || fam === "point")}${tool("line", "〰️", "edit.tool.line", !fam || fam === "line")}${tool("polygon", "⬠", "edit.tool.polygon", !fam || fam === "polygon")}${mbtn('data-act="finish"', "✔", "edit.finish", "ok")}</div>
        <div class="mgroup">${mbtn('data-act="undo"', "↶", "edit.undo")}${mbtn('data-act="delete"', "🗑️", "edit.deleteFeature", "danger")}${mbtn('data-act="zoom"', "🔍", "edit.zoom")}${mbtn('data-act="zoomAll"', "⤢", "edit.zoomAll")}</div>
        <div class="mgroup">${mbtn('data-act="save"', "💾", "edit.save", "primary")}${mbtn('data-act="close"', "✖", "edit.close")}</div>`;
    } else {
      bar.innerHTML = `
        <div class="mgroup">${mbtn('data-op="cropbox"', "✂️", "edit.r.drawBox", S.tool === "cropbox" ? "on" : "")}${mbtn('data-op="cropView"', "🔲", "edit.r.cropView")}</div>
        <div class="mgroup">${mbtn('data-op="undo"', "↶", "edit.undo")}${mbtn('data-op="close"', "✖", "edit.close")}</div>`;
    }
    updateBar();
  }
  /** Enable / disable the palette buttons to match the current state. */
  function updateBar() {
    if (!bar || !S.mode) return;
    const q = (sel) => bar.querySelector(sel);
    const dis = (el, off) => { if (el) el.disabled = !!off; };
    if (S.mode === "vector") {
      dis(q('[data-act="finish"]'), !S.draw.length);
      dis(q('[data-act="undo"]'), !S.undo.length);
      dis(q('[data-act="delete"]'), S.sel == null);
      dis(q('[data-act="zoom"]'), S.sel == null);
      const sv = q('[data-act="save"]'); if (sv) sv.classList.toggle("dirty", !!S.dirty);
    } else {
      dis(q('[data-op="undo"]'), !(S.ds && S.ds.canUndo));
      const cb = q('[data-op="cropbox"]'); if (cb) cb.classList.toggle("on", S.tool === "cropbox");
    }
  }
  async function onBarClick(e) {
    e.stopPropagation();
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    if (S.mode === "vector") { if (b.dataset.tool) return setTool(b.dataset.tool); return vectorAction(b.dataset.act); }
    if (S.mode === "raster") return rasterAction(b.dataset.op);
  }
  function removeBar() { if (bar) { bar.remove(); bar = null; } }
  ed.addEventListener("focusin", (e) => { const i = e.target; if (i.dataset && i.dataset.fid && S.mode === "vector" && +i.dataset.fid !== S.sel) { S.sel = +i.dataset.fid; refresh(); ed.querySelectorAll("tr.sel").forEach((r) => r.classList.remove("sel")); i.closest("tr").classList.add("sel"); } });
  ed.addEventListener("change", (e) => { const i = e.target; if (i.dataset && i.dataset.field && S.mode === "vector") setValue(+i.dataset.fid, i.dataset.field, i.value); });
  ed.addEventListener("input", (e) => { if (e.target.id === "ed-filter") { S.filter = e.target.value; S.page = 0; renderTable(); } });

  async function save() {
    A.busy(true, t("edit.saving")); await A.tick();
    try {
      const fc = { type: "FeatureCollection", features: S.fc.features.map((f) => {
        const props = {}; S.fields.forEach((fl) => { props[fl.name] = f.properties ? f.properties[fl.name] ?? null : null; });
        return { type: "Feature", properties: props, geometry: f.geometry };
      }) };
      const res = await (await A.engine()).replaceVector(S.ds.id, S.lyr.name, fc);
      S.dirty = false;
      close(true);
      A.refreshMeta(res);
      A.clearMap();
      const nds = A.findDs(res.id);
      A.busy(false);
      A.toast(t("edit.saved"), "ok");
      if (nds) await A.showVector(nds, nds.layers[0]);
    } catch (err) { alert(t("edit.saveFailed") + "\n" + A.errMsg(err)); } finally { A.busy(false); }
  }

  async function openVector(ds, lyr) {
    if (S.mode && !close(false)) return;
    A.initMap();
    A.busy(true, t("edit.loading")); await A.tick();
    try {
      const xy = A.state.xy[`${ds.id}:${lyr.name}`] || {};
      const { geojson, fields } = await (await A.engine()).editableVector(ds.id, lyr.name, { sSrs: ds.edited ? null : document.querySelector("#in-crs").value.trim() || null, x: xy.x, y: xy.y });
      A.busy(false);
      if (geojson.features.length > 50000 && !confirm(t("edit.bigLayer", { n: geojson.features.length }))) return;
      S.mode = "vector"; S.ds = ds; S.lyr = lyr; S.fc = geojson; S.fields = fields.map((f) => ({ ...f })); S.sel = null; S.undo = []; S.dirty = false; S.page = 0; S.filter = ""; S.draw = []; S.tool = "select";
      S.fc.features.forEach((f, i) => { f.id = i + 1; f.properties = f.properties || {}; });
      S.nextId = S.fc.features.length + 1;
      syncFields();
      await A.mapLoaded();
      if (A.map) { A.setDsVisible(ds.id, false); addLayers(); bindMap(); }
      document.querySelector("#attr-wrap").classList.add("hidden");
      ed.classList.remove("hidden");
      renderVectorPanel(); renderBar(); refresh();
      const b = A.bboxOf(S.fc);
      if (b && A.map) A.map.fitBounds([[b[0], b[1]], [b[2], b[3]]], { padding: 40, maxZoom: 17, duration: 500 });
      ed.scrollIntoView({ behavior: "smooth", block: "nearest" });
    } catch (err) { A.busy(false); alert(t("edit.loadFailed") + "\n" + A.errMsg(err)); }
  }

  /** Close the editor. Returns false if the user chose to keep unsaved edits. */
  function close(force) {
    if (!S.mode) return true;
    if (!force && S.mode === "vector" && S.dirty && !confirm(t("edit.discardConfirm"))) return false;
    S.handlers.forEach((off) => { try { off(); } catch (_) { /* ignore */ } });
    S.handlers = [];
    if (A.map) {
      removeLayers();
      A.map.doubleClickZoom.enable(); A.map.dragPan.enable(); A.map.boxZoom.enable(); A.map.getCanvas().style.cursor = "";
      if (S.ds) A.setDsVisible(S.ds.id, true);
    }
    S.mode = null; S.fc = null; S.dirty = false; S.drag = null; S.draw = [];
    ed.classList.add("hidden"); ed.innerHTML = ""; hint.classList.add("hidden");
    removeBar(); S.tool = "select";
    return true;
  }

  // ------------------------------------------------------------------ raster panel
  const PRESETS = [
    ["", "edit.r.preset"], ["A * 3.28084", "edit.r.p.m2ft"], ["A / 3.28084", "edit.r.p.ft2m"], ["A > 10 ? 1 : 0", "edit.r.p.threshold"],
    ["max(A, 0)", "edit.r.p.clampNeg"], ["round(A)", "edit.r.p.round"], ["(B - A) / (B + A)", "edit.r.p.ndvi"],
  ];
  const TYPES = ["Byte", "Int16", "UInt16", "Int32", "UInt32", "Float32", "Float64"];
  function renderRasterPanel() {
    const ds = S.ds;
    const nb = ds.bands.length;
    const card = (key, body, op) => `<div class="op card-lite"><h4>${esc(t(key))}</h4>${body}<button class="btn small primary" data-op="${op}">${esc(t("edit.r.apply"))}</button></div>`;
    ed.innerHTML = `
      <div class="ed-head"><h3>✏️ ${esc(t("edit.rtitle"))}: <span class="muted">${esc(ds.path)}</span></h3>
        <span class="chip r">${ds.width} × ${ds.height} px · ${esc(t("ds.bands", { n: nb }))} · ${esc(ds.bands[0]?.type || "")}${ds.bands[0]?.nodata != null ? " · NoData " + esc(ds.bands[0].nodata) : ""}</span></div>
      ${ds.lastEdit ? `<p class="muted small">${esc(t("edit.r.last"))}: <code>${esc(ds.lastEdit)}</code></p>` : ""}
      <div class="ops">
        ${card("edit.r.calc", `<label>${esc(t("edit.r.expr"))}<input id="r-expr" placeholder="A * 3.28084"></label>
          <select id="r-preset">${PRESETS.filter((p) => p[0] !== "(B - A) / (B + A)" || nb >= 2).map(([v, k]) => `<option value="${esc(v)}">${esc(t(k))}${v ? " — " + esc(v) : ""}</option>`).join("")}</select>
          <div class="row2"><label>${esc(t("edit.r.outType"))}<select id="r-calc-type">${TYPES.map((x) => `<option ${x === "Float32" ? "selected" : ""}>${x}</option>`).join("")}</select></label>
          <label>NoData<input id="r-calc-nd" value="-9999"></label></div>
          <small class="muted">${esc(t("edit.r.exprHelp", { bands: Array.from({ length: Math.min(nb, 26) }, (_, i) => String.fromCharCode(65 + i)).join(", ") }))}</small>`, "calc")}
        ${card("edit.r.crop", `<label>${esc(t("edit.r.bbox"))}<input id="r-bbox" placeholder="141.40,38.66,141.46,38.70"></label><button class="btn small ghost" data-op="view">${esc(t("opt.useView"))}</button>`, "crop")}
        ${card("edit.r.nodata", `<label>${esc(t("edit.r.nodataVal"))}<input id="r-nd" value="${esc(ds.bands[0]?.nodata ?? "")}" placeholder="-9999"></label><small class="muted">${esc(t("edit.r.nodataHelp"))}</small>`, "nodata")}
        ${card("edit.r.bands", `<label>${esc(t("edit.r.bandList", { n: nb }))}<input id="r-bands" value="${Array.from({ length: nb }, (_, i) => i + 1).join(",")}"></label>`, "bands")}
        ${card("edit.r.type", `<label>${esc(t("edit.r.dataType"))}<select id="r-type">${TYPES.map((x) => `<option ${x === ds.bands[0]?.type ? "selected" : ""}>${x}</option>`).join("")}</select></label><label class="check"><input type="checkbox" id="r-scale"> ${esc(t("edit.r.rescale"))}</label>`, "type")}
        ${card("edit.r.resample", `<div class="row2"><label>${esc(t("edit.r.pixel"))}<input id="r-px" type="number" step="any" min="0" value="${ds.pixelSize ? Math.abs(+ds.pixelSize[0]) : ""}"></label>
          <label>${esc(t("opt.resampling"))}<select id="r-method"><option>near</option><option>bilinear</option><option>cubic</option><option>average</option><option>mode</option><option>max</option><option>min</option></select></label></div>`, "resample")}
        ${card("edit.r.assign", `<label>${esc(t("edit.r.crs"))}<input id="r-crs" list="crs-list" placeholder="EPSG:6677" autocomplete="off"></label><small class="muted">${esc(t("edit.r.assignHelp"))}</small>`, "assignCrs")}
      </div>
      <div class="nav-btns"><button class="btn ghost" data-op="undo" ${ds.canUndo ? "" : "disabled"}>↶ ${esc(t("edit.undo"))}</button><button class="btn ghost" data-op="close">✖ ${esc(t("edit.close"))}</button></div>
      <p class="muted small">${esc(t("edit.r.tips"))}</p>`;
    A.bindCrs(ed.querySelector("#r-crs"));
    ed.querySelector("#r-preset").addEventListener("change", (e) => { if (e.target.value) ed.querySelector("#r-expr").value = e.target.value; });
  }
  const viewBbox = () => { const bb = A.map.getBounds(); return [Math.max(bb.getWest(), -180), Math.max(bb.getSouth(), -90), Math.min(bb.getEast(), 180), Math.min(bb.getNorth(), 90)]; };
  const fmtBbox = (b) => b.map((x) => x.toFixed(6)).join(",");
  async function rasterAction(op) {
    if (!op) return;
    const v = (id) => ed.querySelector(id).value.trim();
    if (op === "close") return close(true);
    if (op === "view") { if (!A.map) return; ed.querySelector("#r-bbox").value = fmtBbox(viewBbox()); return; }
    if (op === "cropbox") { setRasterTool(S.tool === "cropbox" ? null : "cropbox"); return; }
    if (op === "cropView") { if (!A.map) return; const bb = viewBbox(); showBox(bb); return askCrop(bb); }
    A.busy(true, op === "calc" ? t("edit.r.calculating") : t("busy.working")); await A.tick();
    try {
      const eng = await A.engine();
      let res;
      if (op === "undo") res = await eng.undo(S.ds.id);
      else {
        const spec = {
          calc: () => ({ type: "calc", expr: v("#r-expr"), outType: v("#r-calc-type"), nodata: v("#r-calc-nd") }),
          crop: () => ({ type: "crop", bbox: v("#r-bbox").split(",").map(Number) }),
          nodata: () => ({ type: "nodata", value: v("#r-nd") }),
          bands: () => ({ type: "bands", bands: v("#r-bands") }),
          type: () => ({ type: "type", dataType: v("#r-type"), scale: ed.querySelector("#r-scale").checked }),
          resample: () => ({ type: "resample", size: v("#r-px"), method: v("#r-method") }),
          assignCrs: () => ({ type: "assignCrs", crs: v("#r-crs") }),
        }[op];
        if (!spec) return;
        res = await eng.editRaster(S.ds.id, spec());
      }
      A.refreshMeta(res);
      S.ds = A.findDs(S.ds.id);
      renderRasterPanel(); clearBox(); updateBar();
      A.busy(false);
      A.toast(op === "undo" ? t("edit.undone") : t("edit.r.applied"), "ok");
      if (S.ds.georeferenced) { await A.showRaster(S.ds); raiseBox(); }
    } catch (err) { A.busy(false); alert(t("edit.r.failed") + "\n" + A.errMsg(err)); } finally { A.busy(false); }
  }
  // ---- crop box drawn on the map (WGS 84 lon/lat, which is what the crop operation expects)
  const boxGeom = (b) => ({ type: "FeatureCollection", features: [{ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]] } }] });
  function ensureBoxLayers() {
    const m = A.map; if (!m) return;
    if (!m.getSource(IDS.box)) m.addSource(IDS.box, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
    if (!m.getLayer(`${IDS.box}-fill`)) m.addLayer({ id: `${IDS.box}-fill`, type: "fill", source: IDS.box, paint: { "fill-color": "#f97316", "fill-opacity": 0.12 } });
    if (!m.getLayer(`${IDS.box}-line`)) m.addLayer({ id: `${IDS.box}-line`, type: "line", source: IDS.box, paint: { "line-color": "#f97316", "line-width": 2.5, "line-dasharray": [2, 1.5] } });
  }
  function raiseBox() { const m = A.map; if (!m) return; for (const id of [`${IDS.box}-fill`, `${IDS.box}-line`]) if (m.getLayer(id)) m.moveLayer(id); }
  function showBox(b) { if (!A.map) return; ensureBoxLayers(); raiseBox(); A.map.getSource(IDS.box).setData(boxGeom(b)); }
  function clearBox() { if (A.map && A.map.getSource(IDS.box)) A.map.getSource(IDS.box).setData({ type: "FeatureCollection", features: [] }); }
  function askCrop(b) {
    const inp = ed.querySelector("#r-bbox"); if (inp) inp.value = fmtBbox(b);
    if (confirm(t("edit.r.cropConfirm", { bbox: fmtBbox(b) }))) return rasterAction("crop");
  }
  function setRasterTool(tool) {
    S.tool = tool;
    if (A.map) A.map.getCanvas().style.cursor = tool === "cropbox" ? "crosshair" : "";
    updateBar(); setHint();
  }
  function bindRasterMap() {
    const m = A.map; if (!m) return;
    const start = (e) => {
      if (S.tool !== "cropbox") return;
      e.preventDefault();
      S.drag = { kind: "box", a: [e.lngLat.lng, e.lngLat.lat] };
      m.dragPan.disable(); m.boxZoom.disable();
    };
    const box = (a, ll) => [Math.min(a[0], ll[0]), Math.min(a[1], ll[1]), Math.max(a[0], ll[0]), Math.max(a[1], ll[1])];
    const move = (e) => { if (!S.drag || S.drag.kind !== "box") return; S.drag.b = box(S.drag.a, [e.lngLat.lng, e.lngLat.lat]); showBox(S.drag.b); };
    const end = () => {
      if (!S.drag || S.drag.kind !== "box") return;
      const b = S.drag.b; S.drag = null;
      m.dragPan.enable(); m.boxZoom.enable();
      setRasterTool(null);
      if (!b || b[2] - b[0] <= 0 || b[3] - b[1] <= 0) { clearBox(); return A.toast(t("edit.r.hintBox")); }
      askCrop(b);
    };
    on("mousedown", start); on("touchstart", (e) => { if (e.points && e.points.length === 1) start(e); });
    on("mousemove", move); on("touchmove", move);
    on("mouseup", end); on("touchend", end);
    const keys = (e) => { if (S.mode === "raster" && e.key === "Escape" && S.tool === "cropbox") { if (S.drag) { S.drag = null; m.dragPan.enable(); m.boxZoom.enable(); } clearBox(); setRasterTool(null); } };
    document.addEventListener("keydown", keys);
    S.handlers.push(() => document.removeEventListener("keydown", keys));
  }
  async function openRaster(ds) {
    if (S.mode && !close(false)) return;
    S.mode = "raster"; S.ds = ds; S.tool = null; S.drag = null;
    A.initMap();
    document.querySelector("#attr-wrap").classList.add("hidden");
    ed.classList.remove("hidden");
    renderRasterPanel();
    try { await A.mapLoaded(); } catch (_) { /* map unavailable – the panel still works */ }
    if (S.mode !== "raster" || S.ds !== ds) return;
    if (A.map) { ensureBoxLayers(); bindRasterMap(); }
    renderBar();
    ed.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }

  document.addEventListener("ogc:lang", () => { if (S.mode === "vector") renderVectorPanel(); else if (S.mode === "raster") renderRasterPanel(); if (S.mode) { renderBar(); setHint(); } });

  window.OGCEditor = { openVector, openRaster, close, active: () => S.mode === "vector", isDirty: () => S.mode === "vector" && S.dirty, _parts: parts, _vertexFC: vertexFC };
})();
