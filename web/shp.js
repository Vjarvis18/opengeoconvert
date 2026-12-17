/* OpenGeoConvert – minimal GeoJSON → ESRI Shapefile writer (.shp .shx .dbf .prj .cpg), no dependencies.
 * Used as a fallback: gdal3.js in the browser reliably opens Shapefiles, so data produced in JavaScript
 * (KML reader, editor) is handed to GDAL as a Shapefile if it refuses the GeoJSON.
 * 2D only; one geometry type per file (points / multipoints / lines / polygons); coordinates are WGS 84.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OGCSHP = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const WGS84_PRJ = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
  const T = { NULL: 0, POINT: 1, POLYLINE: 3, POLYGON: 5, MULTIPOINT: 8 };

  /** Flatten a GeoJSON geometry into the parts a shapefile record of `kind` needs. */
  function partsOf(g, kind) {
    if (!g) return null;
    const out = [];
    const add = (x) => {
      if (!x) return;
      const c = x.coordinates;
      switch (x.type) {
        case "Point": if (kind === "point") out.push([c]); break;
        case "MultiPoint": if (kind === "point") c.forEach((p) => out.push([p])); break;
        case "LineString": if (kind === "line") out.push(c); break;
        case "MultiLineString": if (kind === "line") c.forEach((l) => out.push(l)); break;
        case "Polygon": if (kind === "polygon") c.forEach((r, i) => out.push(orient(r, i === 0))); break;
        case "MultiPolygon": if (kind === "polygon") c.forEach((p) => p.forEach((r, i) => out.push(orient(r, i === 0)))); break;
        case "GeometryCollection": x.geometries.forEach(add); break;
        default: break;
      }
    };
    add(g);
    return out.length ? out : null;
  }
  const kindOf = (g) => {
    if (!g) return null;
    if (g.type === "GeometryCollection") { for (const x of g.geometries) { const k = kindOf(x); if (k) return k; } return null; }
    return /Point/.test(g.type) ? "point" : /Line/.test(g.type) ? "line" : /Polygon/.test(g.type) ? "polygon" : null;
  };
  /** Shapefile rings: outer = clockwise, holes = counter-clockwise. */
  function orient(ring, outer) {
    let a = 0;
    for (let i = 0; i < ring.length - 1; i++) a += ring[i][0] * ring[i + 1][1] - ring[i + 1][0] * ring[i][1];
    const ccw = a > 0;
    return (outer ? ccw : !ccw) ? ring.slice().reverse() : ring;
  }

  function bbox(pts) {
    let b = [Infinity, Infinity, -Infinity, -Infinity];
    for (const p of pts) b = [Math.min(b[0], p[0]), Math.min(b[1], p[1]), Math.max(b[2], p[0]), Math.max(b[3], p[1])];
    return b;
  }

  // ------------------------------------------------------------------ .dbf
  const enc = new TextEncoder();
  function utf8Cut(s, max) { let b = enc.encode(s); if (b.length <= max) return b; let n = max; while (n > 0 && (b[n] & 0xc0) === 0x80) n--; return b.slice(0, n); }

  function fieldDefs(features) {
    const keys = [];
    const seen = new Set();
    for (const f of features) for (const k of Object.keys(f.properties || {})) if (!seen.has(k)) { seen.add(k); keys.push(k); }
    const used = new Set();
    return keys.map((k, i) => {
      let base = String(k).normalize("NFKD").replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "").slice(0, 10) || `FIELD_${i + 1}`;
      let n = base, j = 1;
      while (used.has(n.toUpperCase())) n = base.slice(0, 10 - String(++j).length - 1) + "_" + j;
      used.add(n.toUpperCase());
      const vals = features.map((f) => (f.properties || {})[k]).filter((v) => v != null && v !== "");
      const numeric = vals.length > 0 && vals.every((v) => typeof v === "number" && isFinite(v));
      if (numeric) {
        const dec = vals.some((v) => !Number.isInteger(v)) ? 8 : 0;
        return { key: k, name: n, type: "N", len: dec ? 24 : 18, dec };
      }
      const len = Math.min(254, Math.max(1, ...vals.map((v) => utf8Cut(typeof v === "object" ? JSON.stringify(v) : String(v), 254).length)));
      return { key: k, name: n, type: "C", len, dec: 0 };
    });
  }

  function writeDbf(features, fields) {
    if (!fields.length) fields = [{ key: null, name: "ID", type: "N", len: 10, dec: 0 }];
    const recLen = 1 + fields.reduce((a, f) => a + f.len, 0);
    const hdrLen = 32 + 32 * fields.length + 1;
    const buf = new Uint8Array(hdrLen + recLen * features.length + 1);
    const dv = new DataView(buf.buffer);
    const d = new Date();
    buf[0] = 0x03; buf[1] = d.getFullYear() - 1900; buf[2] = d.getMonth() + 1; buf[3] = d.getDate();
    dv.setUint32(4, features.length, true); dv.setUint16(8, hdrLen, true); dv.setUint16(10, recLen, true);
    buf[29] = 0x00; // language driver: none (encoding comes from .cpg)
    fields.forEach((f, i) => {
      const o = 32 + 32 * i;
      for (let j = 0; j < f.name.length; j++) buf[o + j] = f.name.charCodeAt(j);
      buf[o + 11] = f.type.charCodeAt(0); buf[o + 16] = f.len; buf[o + 17] = f.dec;
    });
    buf[hdrLen - 1] = 0x0d;
    buf.fill(0x20, hdrLen, buf.length - 1);
    features.forEach((ft, r) => {
      let o = hdrLen + r * recLen + 1;
      for (const f of fields) {
        let v = f.key == null ? r + 1 : (ft.properties || {})[f.key];
        let bytes;
        if (v == null || v === "") bytes = new Uint8Array(0);
        else if (f.type === "N") { const s = f.dec ? Number(v).toFixed(f.dec) : String(Math.round(Number(v))); bytes = enc.encode(s.length > f.len ? Number(v).toExponential(8) : s); bytes = bytes.slice(0, f.len); }
        else bytes = utf8Cut(typeof v === "object" ? JSON.stringify(v) : String(v), f.len);
        const start = f.type === "N" ? o + f.len - bytes.length : o; // numbers right-aligned
        buf.set(bytes, start);
        o += f.len;
      }
    });
    buf[buf.length - 1] = 0x1a;
    return buf;
  }

  // ------------------------------------------------------------------ .shp / .shx
  function writeShp(features, kind) {
    const type = { point: features.some((f) => { const p = partsOf(f.geometry, "point"); return p && p.length > 1; }) ? T.MULTIPOINT : T.POINT, line: T.POLYLINE, polygon: T.POLYGON }[kind];
    const recs = features.map((f) => {
      const parts = partsOf(f.geometry, kind);
      if (!parts) return { len: 4, write: (dv, o) => dv.setInt32(o, T.NULL, true), pts: [] };
      const pts = parts.flat();
      if (type === T.POINT) return { len: 20, pts, write: (dv, o) => { dv.setInt32(o, T.POINT, true); dv.setFloat64(o + 4, pts[0][0], true); dv.setFloat64(o + 12, pts[0][1], true); } };
      const b = bbox(pts);
      if (type === T.MULTIPOINT) {
        return { len: 40 + 16 * pts.length, pts, write: (dv, o) => {
          dv.setInt32(o, type, true); b.forEach((v, i) => dv.setFloat64(o + 4 + 8 * i, v, true)); dv.setInt32(o + 36, pts.length, true);
          pts.forEach((p, i) => { dv.setFloat64(o + 40 + 16 * i, p[0], true); dv.setFloat64(o + 48 + 16 * i, p[1], true); });
        } };
      }
      return { len: 44 + 4 * parts.length + 16 * pts.length, pts, write: (dv, o) => {
        dv.setInt32(o, type, true); b.forEach((v, i) => dv.setFloat64(o + 4 + 8 * i, v, true));
        dv.setInt32(o + 36, parts.length, true); dv.setInt32(o + 40, pts.length, true);
        let k = 0; parts.forEach((p, i) => { dv.setInt32(o + 44 + 4 * i, k, true); k += p.length; });
        const po = o + 44 + 4 * parts.length;
        pts.forEach((p, i) => { dv.setFloat64(po + 16 * i, p[0], true); dv.setFloat64(po + 8 + 16 * i, p[1], true); });
      } };
    });
    const shpLen = 100 + recs.reduce((a, r) => a + 8 + r.len, 0), shxLen = 100 + 8 * recs.length;
    const shp = new Uint8Array(shpLen), shx = new Uint8Array(shxLen);
    const sd = new DataView(shp.buffer), xd = new DataView(shx.buffer);
    const all = recs.flatMap((r) => r.pts);
    const b = all.length ? bbox(all) : [0, 0, 0, 0];
    for (const [dv, len] of [[sd, shpLen], [xd, shxLen]]) {
      dv.setInt32(0, 9994, false); dv.setInt32(24, len / 2, false); dv.setInt32(28, 1000, true); dv.setInt32(32, type, true);
      b.forEach((v, i) => dv.setFloat64(36 + 8 * i, v, true));
    }
    let o = 100;
    recs.forEach((r, i) => {
      xd.setInt32(100 + 8 * i, o / 2, false); xd.setInt32(104 + 8 * i, r.len / 2, false);
      sd.setInt32(o, i + 1, false); sd.setInt32(o + 4, r.len / 2, false);
      r.write(sd, o + 8);
      o += 8 + r.len;
    });
    return { shp, shx };
  }

  /** GeoJSON FeatureCollection (WGS 84) → [{name, data}] for one shapefile per geometry kind.
   *  Returns {files, layers:[{stem, kind, count}], renamed:{original: dbfName}} */
  function geojsonToShapefile(fc, stem) {
    const feats = (fc && fc.features) || [];
    const groups = new Map();
    for (const f of feats) { const k = kindOf(f.geometry) || "none"; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(f); }
    const nulls = groups.get("none") || [];
    groups.delete("none");
    if (!groups.size) groups.set("point", []);
    if (nulls.length) groups.values().next().value.push(...nulls); // null geometries go with the first group
    const files = [], layers = [], renamed = {};
    const multi = groups.size > 1;
    for (const [kind, list] of groups) {
      const s = multi ? `${stem}_${kind}s` : stem;
      const fields = fieldDefs(list);
      fields.forEach((f) => { if (f.name !== f.key) renamed[f.key] = f.name; });
      const { shp, shx } = writeShp(list, kind);
      files.push({ name: `${s}.shp`, data: shp }, { name: `${s}.shx`, data: shx }, { name: `${s}.dbf`, data: writeDbf(list, fields) },
        { name: `${s}.prj`, data: enc.encode(WGS84_PRJ) }, { name: `${s}.cpg`, data: enc.encode("UTF-8") });
      layers.push({ stem: s, kind, count: list.length });
    }
    return { files, layers, renamed };
  }

  return { geojsonToShapefile, orient, fieldDefs, writeDbf, writeShp };
});
