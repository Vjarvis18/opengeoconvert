/* OpenGeoConvert – built-in KML → GeoJSON reader (no dependencies, works in browsers, Web Workers and Node).
 * Used because GDAL's KML driver inside gdal3.js failed on real-world files. Handles Document/Folder nesting,
 * Placemark name/description/ExtendedData/SchemaData/TimeStamp, Point, LineString, LinearRing, Polygon (with holes),
 * MultiGeometry and gx:Track / gx:MultiTrack. Styles, overlays and NetworkLinks are ignored.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OGCKML = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
  const decode = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return isFinite(n) ? String.fromCodePoint(n) : m; }
    return ENT[e] ?? m;
  });
  const local = (n) => n.slice(n.indexOf(":") + 1);

  /** Tiny non-validating XML parser → {name, attrs, children, text}. Names are namespace-free (kml:Point → Point). */
  function parseXml(src) {
    const root = { name: "#root", attrs: {}, children: [], text: "" };
    const stack = [root];
    let i = 0;
    const n = src.length;
    while (i < n) {
      const lt = src.indexOf("<", i);
      const top = stack[stack.length - 1];
      if (lt < 0) { top.text += decode(src.slice(i)); break; }
      if (lt > i) top.text += decode(src.slice(i, lt));
      if (src.startsWith("<!--", lt)) { const e = src.indexOf("-->", lt + 4); i = e < 0 ? n : e + 3; continue; }
      if (src.startsWith("<![CDATA[", lt)) { const e = src.indexOf("]]>", lt + 9); top.text += src.slice(lt + 9, e < 0 ? n : e); i = e < 0 ? n : e + 3; continue; }
      if (src.startsWith("<?", lt)) { const e = src.indexOf("?>", lt + 2); i = e < 0 ? n : e + 2; continue; }
      if (src.startsWith("<!", lt)) { // DOCTYPE (may contain [ ... ])
        let depth = 0, j = lt + 2;
        for (; j < n; j++) { const c = src[j]; if (c === "[") depth++; else if (c === "]") depth--; else if (c === ">" && depth <= 0) break; }
        i = j + 1; continue;
      }
      // find end of tag, respecting quoted attribute values
      let j = lt + 1, q = null;
      for (; j < n; j++) { const c = src[j]; if (q) { if (c === q) q = null; } else if (c === '"' || c === "'") q = c; else if (c === ">") break; }
      const raw = src.slice(lt + 1, j);
      i = j + 1;
      if (raw[0] === "/") { // closing tag: pop to the matching element (tolerates sloppy nesting)
        const name = local(raw.slice(1).trim());
        for (let k = stack.length - 1; k > 0; k--) if (stack[k].name === name) { stack.length = k; break; }
        continue;
      }
      const selfClose = raw.endsWith("/");
      const body = selfClose ? raw.slice(0, -1) : raw;
      const m = body.match(/^\s*([^\s/>]+)/);
      if (!m) continue;
      const el = { name: local(m[1]), attrs: {}, children: [], text: "" };
      body.slice(m[0].length).replace(/([^\s=]+)\s*=\s*("([^"]*)"|'([^']*)')/g, (_, k, __, a, b) => { el.attrs[local(k)] = decode(a ?? b ?? ""); return ""; });
      top.children.push(el);
      if (!selfClose) stack.push(el);
    }
    return root;
  }

  const kids = (el, name) => el.children.filter((c) => c.name === name);
  const kid = (el, name) => el.children.find((c) => c.name === name);
  const txt = (el) => (el ? (el.text + el.children.map(txt).join("")).trim() : "");
  function findAll(el, name, out = []) { for (const c of el.children) { if (c.name === name) out.push(c); findAll(c, name, out); } return out; }
  function find(el, name) { for (const c of el.children) { if (c.name === name) return c; const r = find(c, name); if (r) return r; } return null; }

  let anyZ = false;
  function parseCoords(s) {
    const out = [];
    for (const tok of String(s || "").replace(/\s*,\s*/g, ",").trim().split(/\s+/)) {
      if (!tok) continue;
      const p = tok.split(",").map(Number);
      if (p.length < 2 || !isFinite(p[0]) || !isFinite(p[1])) continue;
      if (p.length > 2 && isFinite(p[2]) && p[2] !== 0) anyZ = true;
      out.push(p.length > 2 && isFinite(p[2]) ? [p[0], p[1], p[2]] : [p[0], p[1]]);
    }
    return out;
  }
  const closeRing = (r) => { if (r.length && (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1])) r.push(r[0].slice()); return r; };

  function geom(el) {
    switch (el.name) {
      case "Point": { const c = parseCoords(txt(kid(el, "coordinates"))); return c.length ? { type: "Point", coordinates: c[0] } : null; }
      case "LineString": { const c = parseCoords(txt(kid(el, "coordinates"))); return c.length >= 2 ? { type: "LineString", coordinates: c } : null; }
      case "LinearRing": { const c = closeRing(parseCoords(txt(kid(el, "coordinates")))); return c.length >= 4 ? { type: "Polygon", coordinates: [c] } : null; }
      case "Polygon": {
        const ring = (b) => { const r = b && find(b, "LinearRing"); return r ? closeRing(parseCoords(txt(kid(r, "coordinates")))) : []; };
        const outer = ring(kid(el, "outerBoundaryIs"));
        if (outer.length < 4) return null;
        const holes = kids(el, "innerBoundaryIs").map(ring).filter((r) => r.length >= 4);
        return { type: "Polygon", coordinates: [outer, ...holes] };
      }
      case "Track": {
        const c = kids(el, "coord").map((x) => txt(x).split(/\s+/).map(Number)).filter((p) => p.length >= 2 && isFinite(p[0]) && isFinite(p[1]));
        c.forEach((p) => { if (p.length > 2 && p[2]) anyZ = true; });
        return c.length >= 2 ? { type: "LineString", coordinates: c.map((p) => p.slice(0, 3)) } : c.length ? { type: "Point", coordinates: c[0].slice(0, 3) } : null;
      }
      case "MultiTrack":
      case "MultiGeometry": {
        const parts = el.children.map(geom).filter(Boolean);
        if (!parts.length) return null;
        if (parts.length === 1) return parts[0];
        const base = (g) => g.type.replace(/^Multi/, "");
        const b = base(parts[0]);
        if (parts.every((g) => base(g) === b) && b !== "GeometryCollection") {
          const flat = parts.flatMap((g) => (g.type.startsWith("Multi") ? g.coordinates : [g.coordinates]));
          return { type: "Multi" + b, coordinates: flat };
        }
        return { type: "GeometryCollection", geometries: parts };
      }
      default: return null;
    }
  }
  const GEOM_TAGS = new Set(["Point", "LineString", "LinearRing", "Polygon", "MultiGeometry", "Track", "MultiTrack"]);

  function placemark(pm, folder) {
    const props = {};
    const name = kid(pm, "name"); if (name) props.name = txt(name);
    const desc = kid(pm, "description"); if (desc) props.description = txt(desc);
    if (folder) props.folder = folder;
    const ts = kid(pm, "TimeStamp"); if (ts) props.timestamp = txt(kid(ts, "when"));
    const span = kid(pm, "TimeSpan"); if (span) { props.begin = txt(kid(span, "begin")) || null; props.end = txt(kid(span, "end")) || null; }
    const ed = kid(pm, "ExtendedData");
    if (ed) {
      for (const d of kids(ed, "Data")) if (d.attrs.name) props[d.attrs.name] = txt(kid(d, "value"));
      for (const sd of kids(ed, "SchemaData")) for (const s of kids(sd, "SimpleData")) if (s.attrs.name) props[s.attrs.name] = txt(s);
    }
    for (const k of Object.keys(props)) { if (k === "name" || k === "description" || k === "folder") continue; const v = props[k]; if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v) && v.length < 16 && !/^0\d/.test(v)) props[k] = Number(v); }
    const g = pm.children.find((c) => GEOM_TAGS.has(c.name));
    return { type: "Feature", properties: props, geometry: g ? geom(g) : null };
  }

  function walk(el, path, out) {
    for (const c of el.children) {
      if (c.name === "Placemark") out.push(placemark(c, path.join(" / ")));
      else if (c.name === "Folder") walk(c, [...path, txt(kid(c, "name")) || "Folder"], out);
      else if (c.name === "Document" || c.name === "kml" || c.name === "Update" || c.name === "Create") walk(c, path, out);
    }
  }

  const family = (g) => (!g ? null : /Point/.test(g.type) ? "points" : /Line/.test(g.type) ? "lines" : /Polygon/.test(g.type) ? "polygons" : "mixed");
  const stripZ = (g) => {
    if (!g) return g;
    if (g.type === "GeometryCollection") return { ...g, geometries: g.geometries.map(stripZ) };
    const s = (c) => (typeof c[0] === "number" ? c.slice(0, 2) : c.map(s));
    return { ...g, coordinates: s(g.coordinates) };
  };

  /** Parse KML text. Returns {features, groups:[{key, featureCollection}], name}. A file with mixed geometry
   *  types is split into points / lines / polygons groups so it can be written to single-geometry formats (SHP). */
  function kmlToGeoJSON(text) {
    if (typeof text !== "string") text = new TextDecoder().decode(text);
    anyZ = false;
    const doc = parseXml(text.replace(/^\uFEFF/, ""));
    const kmlEl = find(doc, "kml") || doc;
    const docEl = find(kmlEl, "Document");
    const features = [];
    walk(kmlEl, [], features);
    if (!features.length) {
      const links = findAll(doc, "NetworkLink").map((n) => { const l = kid(n, "Link") || kid(n, "Url"); return l ? txt(kid(l, "href")) : ""; }).filter(Boolean);
      const err = new Error(links.length
        ? "This KML contains no data – only a NetworkLink to an online map (" + links[0].slice(0, 120) + "). Download the real data instead: in Google My Maps use ⋮ → “Download KML”, untick “Keep data up to date with network link KML”, and upload that file."
        : "No <Placemark> elements found – is this a KML file?");
      err.networkLinks = links;
      throw err;
    }
    if (!anyZ) features.forEach((f) => { f.geometry = stripZ(f.geometry); });
    const by = new Map();
    for (const f of features) { const k = family(f.geometry); if (k) { if (!by.has(k)) by.set(k, []); by.get(k).push(f); } }
    const empty = features.filter((f) => !f.geometry);
    const fc = (fs) => ({ type: "FeatureCollection", features: fs });
    let groups;
    if (by.size <= 1) groups = [{ key: "", featureCollection: fc(features) }];
    else {
      groups = [...by.entries()].map(([key, fs]) => ({ key, featureCollection: fc(fs) }));
      if (empty.length) groups.push({ key: "no_geometry", featureCollection: fc(empty) });
    }
    return { name: docEl ? txt(kid(docEl, "name")) : "", features, groups };
  }

  return { parseXml, kmlToGeoJSON, parseCoords };
});
