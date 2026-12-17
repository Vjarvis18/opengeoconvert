/* OpenGeoConvert – browser engine (no server).
 * Wraps gdal3.js (GDAL compiled to WebAssembly) to inspect, preview and convert GIS data
 * entirely on the user's machine. UI-independent so it can be unit-tested in Node with a mock Gdal.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.OGC = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const SHP = (typeof self !== "undefined" && self.OGCSHP) || (typeof module === "object" && typeof require === "function" ? (() => { try { return require("./shp.js"); } catch (_) { return null; } })() : null);
  const KML = (typeof self !== "undefined" && self.OGCKML) || (typeof module === "object" && typeof require === "function" ? (() => { try { return require("./kml.js"); } catch (_) { return null; } })() : null);

  // ------------------------------------------------------------------ format catalogue
  // Only drivers that gdal3.js 2.8.x can WRITE are listed.
  const V = (code, driver, name, ext, o = {}) => ({ code, driver, name, ext, kind: "vector", multiLayer: false, fixedCrs: null, dsco: [], lco: [], note: "", ...o });
  const R = (code, driver, name, ext, o = {}) => ({ code, driver, name, ext, kind: "raster", byteOnly: false, maxBands: null, fixedCrs: null, co: [], note: "", ...o });

  const VECTOR_FORMATS = [
    V("SHP", "ESRI Shapefile", "ESRI Shapefile", "shp", { lco: ["ENCODING=UTF-8"], note: "One geometry type per layer; 10-char field names." }),
    V("GeoJSON", "GeoJSON", "GeoJSON", "geojson", { fixedCrs: "EPSG:4326", lco: ["RFC7946=YES"] }),
    V("GeoJSONSeq", "GeoJSONSeq", "GeoJSON Sequence", "geojsonl", { fixedCrs: "EPSG:4326" }),
    V("KML", "KML", "Keyhole Markup Language", "kml", { multiLayer: true, fixedCrs: "EPSG:4326" }),
    V("KMZ", "KML", "KMZ (zipped KML)", "kmz", { multiLayer: true, fixedCrs: "EPSG:4326", zipAs: "kmz" }),
    V("GPKG", "GPKG", "OGC GeoPackage", "gpkg", { multiLayer: true }),
    V("CSV", "CSV", "CSV (geometry as WKT)", "csv", { lco: ["GEOMETRY=AS_WKT"] }),
    V("XLSX", "XLSX", "MS Excel", "xlsx", { multiLayer: true }),
    V("ODS", "ODS", "OpenDocument Spreadsheet", "ods", { multiLayer: true }),
    V("GML", "GML", "Geography Markup Language", "gml", { multiLayer: true }),
    V("GPX", "GPX", "GPS Exchange Format", "gpx", { multiLayer: true, fixedCrs: "EPSG:4326", dsco: ["GPX_USE_EXTENSIONS=YES"], note: "Points and lines only." }),
    V("DXF", "DXF", "AutoCAD DXF", "dxf", { multiLayer: true }),
    V("DGN", "DGN", "Microstation DGN (v7)", "dgn", { multiLayer: true }),
    V("TAB", "MapInfo File", "MapInfo TAB", "tab"),
    V("MIF", "MapInfo File", "MapInfo MIF/MID", "mif", { dsco: ["FORMAT=MIF"] }),
    V("SQLite", "SQLite", "SQLite / SpatiaLite", "sqlite", { multiLayer: true, dsco: ["SPATIALITE=YES"] }),
    V("FGB", "FlatGeobuf", "FlatGeobuf", "fgb"),
    V("OpenFileGDB", "OpenFileGDB", "ESRI File Geodatabase", "gdb", { multiLayer: true }),
    V("GMT", "OGR_GMT", "GMT ASCII Vectors", "gmt"),
    V("PDF", "PDF", "Geospatial PDF", "pdf", { multiLayer: true }),
    V("MVT", "MVT", "Mapbox Vector Tiles (folder)", "", { multiLayer: true, fixedCrs: "EPSG:3857", dsco: ["MINZOOM=0", "MAXZOOM=14", "FORMAT=DIRECTORY"] }),
    V("PMTiles", "PMTiles", "PMTiles vector tiles", "pmtiles", { multiLayer: true, fixedCrs: "EPSG:3857" }),
    V("MBTilesV", "MBTiles", "MBTiles (vector tiles)", "mbtiles", { multiLayer: true, fixedCrs: "EPSG:3857" }),
  ];
  const RASTER_FORMATS = [
    R("GTiff", "GTiff", "GeoTIFF", "tif", { co: ["COMPRESS=DEFLATE", "TILED=YES"] }),
    R("COG", "COG", "Cloud Optimized GeoTIFF", "tif", { co: ["COMPRESS=DEFLATE"] }),
    R("GPKG", "GPKG", "GeoPackage raster", "gpkg", { byteOnly: true }),
    R("MBTiles", "MBTiles", "MBTiles", "mbtiles", { fixedCrs: "EPSG:3857", byteOnly: true }),
    R("KMLSuperoverlay", "KMLSUPEROVERLAY", "KML Super-Overlay (KMZ)", "kmz", { fixedCrs: "EPSG:4326", byteOnly: true }),
    R("JPEG", "JPEG", "JPEG (+ world file)", "jpg", { byteOnly: true, maxBands: 3, co: ["WORLDFILE=YES"] }),
    R("PNG", "PNG", "PNG (+ world file)", "png", { byteOnly: true, maxBands: 4, co: ["WORLDFILE=YES"] }),
    R("WEBP", "WEBP", "WebP", "webp", { byteOnly: true, maxBands: 4 }),
    R("AAIGrid", "AAIGrid", "Arc/Info ASCII Grid", "asc", { maxBands: 1 }),
    R("XYZ", "XYZ", "ASCII Gridded XYZ", "xyz", { maxBands: 1 }),
    R("EHdr", "EHdr", "ESRI .hdr Labelled", "bil"),
    R("ENVI", "ENVI", "ENVI .hdr Labelled", "dat"),
    R("ERS", "ERS", "ERMapper .ers", "ers"),
    R("GS7BG", "GS7BG", "Golden Software Surfer 7 Binary Grid", "grd", { maxBands: 1 }),
    R("HFA", "HFA", "Erdas Imagine (.img)", "img"),
    R("SAGA", "SAGA", "SAGA GIS Binary Grid", "sdat", { maxBands: 1 }),
    R("RST", "RST", "Idrisi Raster", "rst", { maxBands: 1 }),
    R("PDF", "PDF", "Geospatial PDF", "pdf", { byteOnly: true }),
  ];

  function findFormat(code, kind) {
    const pool = kind === "raster" ? RASTER_FORMATS : VECTOR_FORMATS;
    const c = String(code || "").toLowerCase();
    return pool.find((f) => f.code.toLowerCase() === c) || null;
  }

  // ------------------------------------------------------------------ CRS list (searchable; any EPSG code is accepted too)
  const CRS = [
    ["EPSG:4326", "WGS 84"], ["EPSG:3857", "WGS 84 / Pseudo-Mercator"], ["EPSG:4258", "ETRS89"], ["EPSG:3035", "ETRS89 / LAEA Europe"],
    ["EPSG:4269", "NAD83"], ["EPSG:4267", "NAD27"], ["EPSG:6318", "NAD83(2011)"], ["EPSG:5070", "NAD83 / Conus Albers"],
    ["EPSG:6668", "JGD2011"], ["EPSG:4612", "JGD2000"], ["EPSG:4301", "Tokyo"], ["EPSG:4283", "GDA94"], ["EPSG:7844", "GDA2020"],
    ["EPSG:2193", "NZGD2000 / New Zealand Transverse Mercator 2000"], ["EPSG:27700", "OSGB36 / British National Grid"],
    ["EPSG:28992", "Amersfoort / RD New"], ["EPSG:2154", "RGF93 v1 / Lambert-93"], ["EPSG:5514", "S-JTSK / Krovak East North"],
    ["EPSG:31370", "BD72 / Belgian Lambert 72"], ["EPSG:2056", "CH1903+ / LV95"], ["EPSG:3006", "SWEREF99 TM"], ["EPSG:25832", "ETRS89 / UTM zone 32N"],
    ["EPSG:25833", "ETRS89 / UTM zone 33N"], ["EPSG:4674", "SIRGAS 2000"], ["EPSG:4490", "China Geodetic Coordinate System 2000"],
    ["EPSG:7755", "WGS 84 / India NSF LCC"], ["EPSG:24378", "Kalianpur 1975 / India zone I"], ["EPSG:3395", "WGS 84 / World Mercator"],
    ["EPSG:54009", "World Mollweide (ESRI:54009)"], ["EPSG:2263", "NAD83 / New York Long Island (ftUS)"], ["EPSG:2229", "NAD83 / California zone 5 (ftUS)"],
  ];
  const ROMAN = ["I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX", "X", "XI", "XII", "XIII", "XIV", "XV", "XVI", "XVII", "XVIII", "XIX"];
  ROMAN.forEach((r, i) => CRS.push([`EPSG:${6669 + i}`, `JGD2011 / Japan Plane Rectangular CS ${r}`]));
  ROMAN.forEach((r, i) => CRS.push([`EPSG:${2443 + i}`, `JGD2000 / Japan Plane Rectangular CS ${r}`]));
  for (let z = 1; z <= 60; z++) CRS.push([`EPSG:${32600 + z}`, `WGS 84 / UTM zone ${z}N`]);
  for (let z = 1; z <= 60; z++) CRS.push([`EPSG:${32700 + z}`, `WGS 84 / UTM zone ${z}S`]);
  for (let z = 51; z <= 56; z++) CRS.push([`EPSG:${6639 + z}`, `JGD2011 / UTM zone ${z}N`]);
  for (let z = 1; z <= 23; z++) CRS.push([`EPSG:${26900 + z}`, `NAD83 / UTM zone ${z}N`]);

  function searchCrs(q, limit = 40) {
    q = String(q || "").trim().toLowerCase();
    if (!q) return CRS.slice(0, limit).map(([code, name]) => ({ code, name }));
    const terms = q.split(/\s+/);
    const hits = CRS.filter(([c, n]) => terms.every((t) => `${c} ${n}`.toLowerCase().includes(t)));
    hits.sort((a, b) => (a[0].toLowerCase() === q || a[0].split(":")[1] === q ? -1 : 0) - (b[0].toLowerCase() === q || b[0].split(":")[1] === q ? -1 : 0) || a[1].length - b[1].length);
    const out = hits.slice(0, limit).map(([code, name]) => ({ code, name }));
    if (/^\d{4,6}$/.test(q) && !out.some((o) => o.code === `EPSG:${q}`)) out.unshift({ code: `EPSG:${q}`, name: "(any EPSG code)" });
    return out;
  }

  const CRS_RE = /^[\w:.+\-=/ ,[\]"()]{1,4000}$/;
  function validateCrs(crs) {
    if (crs == null) return null;
    crs = String(crs).trim();
    if (!crs) return null;
    if (/^\d+$/.test(crs)) crs = `EPSG:${crs}`;
    if (crs.startsWith("-") || crs.startsWith("@") || !CRS_RE.test(crs) || /\/vsi/i.test(crs)) throw new Error(`Invalid coordinate system: ${crs.slice(0, 80)}`);
    return crs;
  }
  const OPT_RE = /^[A-Za-z0-9_]{1,64}=[^\s;|&`$<>]{0,256}$/;
  function validateOpts(list) {
    return (list || []).map((o) => { if (!OPT_RE.test(o)) throw new Error(`Invalid creation option: ${o.slice(0, 60)}`); return o; });
  }

  function crsLabel(cs) {
    if (!cs) return null;
    const wkt = typeof cs === "string" ? cs : cs.wkt || "";
    if (!wkt && !(cs && cs.projjson)) return null;
    let code = null, name = null;
    const pj = cs && cs.projjson;
    if (pj && typeof pj === "object") {
      name = pj.name || null;
      if (pj.id && pj.id.authority && pj.id.code) code = `${pj.id.authority}:${pj.id.code}`;
    }
    if (!name && wkt) { const m = wkt.match(/^\s*\w+\["([^"]+)"/); if (m) name = m[1]; }
    if (!code && wkt) {
      const ids = [...wkt.trim().matchAll(/(?:ID|AUTHORITY)\["(\w+)",\s*"?(\d+)"?\]/g)];
      if (ids.length) { const last = ids[ids.length - 1]; code = `${last[1]}:${last[2]}`; }
    }
    return { code, name };
  }

  // ------------------------------------------------------------------ input files
  const SIDECARS = new Set(["shx", "dbf", "prj", "cpg", "sbn", "sbx", "qix", "fix", "atx", "ain", "aih", "qmd", "xml", "ovr", "aux",
    "tfw", "tifw", "tiffw", "jgw", "jpgw", "pgw", "pngw", "gfw", "wld", "j2w", "mid", "id", "ind", "hdr", "rrd", "csvt", "msk", "cpt", "clr", "lock"]);
  const IGNORED = new Set(["readme", "readme.txt", "readme.md", "license", "license.txt", ".ds_store", "thumbs.db"]);
  const TABLE_EXT = new Set(["csv", "tsv", "xlsx", "xls", "ods"]);
  const X_NAMES = ["x", "lon", "long", "longitude", "lng", "easting", "east", "x_coord", "xcoord", "point_x", "coord_x"];
  const Y_NAMES = ["y", "lat", "latitude", "northing", "north", "y_coord", "ycoord", "point_y", "coord_y"];

  function extOf(name) {
    const n = name.toLowerCase();
    if (n.endsWith(".aux.xml")) return "aux";
    const i = n.lastIndexOf(".");
    return i < 0 ? "" : n.slice(i + 1);
  }
  const isArchive = (name) => name.toLowerCase().endsWith(".zip");
  const baseName = (p) => String(p || "").replace(/\\/g, "/").split("/").pop().toLowerCase();
  const isSidecar = (path) => SIDECARS.has(extOf(path));

  /** Flatten archive entries {path, data} into unique file names. Files of one folder get the same prefix,
   *  so shapefile parts (.shp/.shx/.dbf/.prj) keep a common stem. Returns {files:[{name,data}], gdbDirs:[...]} */
  function flattenEntries(entries) {
    const files = [], gdbDirs = new Set(), used = new Set();
    // A folder needs a prefix only if one of its file names also occurs in another folder.
    const byName = new Map();
    for (const e of entries) {
      const parts = e.path.replace(/\\/g, "/").split("/").filter(Boolean);
      if (parts.length < 2) continue;
      const k = parts[parts.length - 1].toLowerCase(), dir = parts.slice(0, -1).join("/");
      if (!byName.has(k)) byName.set(k, new Set());
      byName.get(k).add(dir);
    }
    const prefixDirs = new Set();
    for (const dirs of byName.values()) if (dirs.size > 1) dirs.forEach((d) => prefixDirs.add(d));
    for (const e of entries) {
      const parts = e.path.replace(/\\/g, "/").split("/").filter(Boolean);
      if (!parts.length || parts.some((p) => p === "..")) continue;
      if (parts.includes("__MACOSX") || parts[parts.length - 1].startsWith(".")) continue;
      const gi = parts.findIndex((p) => p.toLowerCase().endsWith(".gdb"));
      if (gi >= 0) { gdbDirs.add(parts.slice(0, gi + 1).join("/")); continue; }
      const base = parts[parts.length - 1];
      if (IGNORED.has(base.toLowerCase())) continue;
      const prefix = prefixDirs.has(parts.slice(0, -1).join("/")) ? parts.slice(0, -1).join("__") : "";
      let name = safeName(prefix ? `${prefix}__${base}` : base);
      // keep uniqueness (rare: two archives with same paths)
      let k = 1; const orig = name;
      while (used.has(name.toLowerCase())) { const i = orig.lastIndexOf("."); name = i > 0 ? `${orig.slice(0, i)}_${++k}${orig.slice(i)}` : `${orig}_${++k}`; }
      used.add(name.toLowerCase());
      files.push({ name, data: e.data });
    }
    return { files, gdbDirs: [...gdbDirs] };
  }

  /** Order in which candidate main files are tried (lower = first). */
  const MAIN_ORDER = ["shp", "gpkg", "geojson", "json", "kml", "kmz", "gml", "gpx", "fgb", "tab", "mif", "dxf", "dgn", "sqlite", "csv", "xlsx", "ods", "tif", "tiff", "asc", "img"];
  function mainRank(name) { const i = MAIN_ORDER.indexOf(extOf(name)); return i < 0 ? MAIN_ORDER.length : i; }

  /** Reject if a GDAL call doesn't answer in time (a stuck worker would otherwise hang the page forever). */
  function timeout(p, ms, what) {
    let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} did not respond within ${Math.round(ms / 1000)} s`)), ms); })]).finally(() => clearTimeout(t));
  }

  /** gdal3.js reports errors as objects ({message, number, type} or similar) – make them readable. */
  function errText(e) {
    if (e == null) return "unknown error";
    if (typeof e === "string") return e;
    if (e instanceof Error) return e.message;
    if (typeof e === "object") {
      const msg = e.message || e.msg || e.error || e.description;
      const code = e.number != null ? e.number : e.no;
      const extra = [e.type && `type ${e.type}`, code != null && `code ${code}`, e.name && !msg ? e.name : null].filter(Boolean).join(", ");
      if (msg) return extra ? `${msg} (${extra})` : String(msg);
      if (code === 0 || code != null) return `GDAL could not recognise the file (no driver accepted it${code ? `, code ${code}` : ""})`;
      try { return JSON.stringify(e); } catch (_) { return String(e); }
    }
    return String(e);
  }

  function safeName(name) {
    const n = String(name).replace(/\\/g, "/").split("/").pop();
    return (n.replace(/[^\w.\-]/g, "_").replace(/^[_.]+|[_.]+$/g, "").slice(0, 200)) || "file";
  }

  function guessXY(fields) {
    const m = new Map(fields.map((f) => [String(f.name).toLowerCase(), f.name]));
    const x = X_NAMES.map((n) => m.get(n)).find(Boolean);
    const y = Y_NAMES.map((n) => m.get(n)).find(Boolean);
    return x && y ? { x, y } : null;
  }

  // ------------------------------------------------------------------ info normalisation
  function normVector(info, fallback, path) {
    const src = info && Array.isArray(info.layers) && info.layers.length ? info : fallback || {};
    const layers = (src.layers || []).map((l) => {
      const gf = Array.isArray(l.geometryFields) ? l.geometryFields[0] : undefined;
      const fields = (l.fields || []).map((f) => ({ name: f.name, type: f.type }));
      const hasGeomInfo = Array.isArray(l.geometryFields);
      const tabular = hasGeomInfo ? !gf : TABLE_EXT.has(extOf(path || ""));
      const lyr = {
        name: l.name, featureCount: l.featureCount ?? null, geometryType: gf ? gf.type : null,
        crs: gf ? crsLabel(gf.coordinateSystem) : null, extent: gf ? gf.extent || null : null, fields, tabular,
      };
      if (tabular) lyr.xyGuess = guessXY(fields);
      return lyr;
    });
    return { kind: "vector", driver: src.driverShortName || src.driverName || "", layers };
  }

  function normRaster(info, fallback) {
    if (info && info.size) {
      const gt = info.geoTransform;
      const wkt = info.coordinateSystem && info.coordinateSystem.wkt;
      let bbox = null;
      const w = info.wgs84Extent && info.wgs84Extent.coordinates;
      if (w) { const xs = w[0].map((c) => c[0]), ys = w[0].map((c) => c[1]); bbox = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]; }
      return {
        kind: "raster", driver: info.driverShortName || "", width: info.size[0], height: info.size[1],
        bands: (info.bands || []).map((b) => ({ band: b.band, type: b.type, nodata: b.noDataValue ?? null, color: b.colorInterpretation })),
        crs: wkt ? crsLabel(info.coordinateSystem) : null, pixelSize: gt ? [gt[1], gt[5]] : null, wgs84Bbox: bbox, georeferenced: !!(gt && wkt),
      };
    }
    const f = fallback || {};
    const gt = f.coordinateTransform ? Object.values(f.coordinateTransform) : null;
    return {
      kind: "raster", driver: f.driverName || "", width: f.width, height: f.height,
      bands: Array.from({ length: f.bandCount || 1 }, (_, i) => ({ band: i + 1, type: null, nodata: null })),
      crs: f.projectionWkt ? crsLabel(f.projectionWkt) : null, pixelSize: gt ? [gt[1], gt[5]] : null, wgs84Bbox: null,
      georeferenced: !!(gt && f.projectionWkt),
    };
  }

  // ------------------------------------------------------------------ argument builders (pure)
  function vectorArgs(fmt, o = {}) {
    const a = ["-f", fmt.driver];
    if (["GPX", "DGN", "DXF"].includes(fmt.driver)) a.push("-skipfailures");
    const target = o.reproject === false ? null : fmt.fixedCrs || o.tSrs || null;
    if (o.sSrs) a.push("-s_srs", o.sSrs);
    if (target) a.push("-t_srs", target);
    else if (o.sSrs) a.push("-a_srs", o.sSrs);
    for (const x of [...fmt.dsco, ...(o.dsco || [])]) a.push("-dsco", x);
    for (const x of [...fmt.lco, ...(o.lco || [])]) a.push("-lco", x);
    if (fmt.driver === "ESRI Shapefile") a.push("-nlt", "PROMOTE_TO_MULTI");
    if (o.clipBbox) a.push("-spat", ...o.clipBbox.map(String), "-spat_srs", "EPSG:4326", "-clipsrc", "spat_extent");
    if (o.simplify) a.push("-simplify", String(o.simplify));
    if (o.limit) a.push("-limit", String(o.limit | 0));
    if (o.nln) a.push("-nln", o.nln);
    if (o.sql) { a.push("-sql", o.sql); if (o.dialect) a.push("-dialect", o.dialect); }
    else if (o.layers && o.layers.length) a.push(...o.layers); // positional layer names
    return a;
  }

  function xySql(layer, x, y) {
    const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
    return `SELECT *, MakePoint(CAST(${q(x)} AS REAL), CAST(${q(y)} AS REAL)) AS geometry FROM ${q(layer)} WHERE ${q(x)} IS NOT NULL AND ${q(y)} IS NOT NULL`;
  }

  function warpArgs(tSrs, o = {}) {
    const a = ["-of", "GTiff", "-t_srs", tSrs, "-r", o.resampling || "near"];
    if (o.sSrs) a.push("-s_srs", o.sSrs);
    if (o.width) a.push("-ts", String(o.width | 0), "0");
    if (o.alpha) a.push("-dstalpha");
    return a;
  }

  function translateArgs(fmt, o) {
    const a = ["-of", fmt.driver];
    if (o.aSrs) a.push("-a_srs", o.aSrs);
    let bands = Array.from({ length: o.bandCount }, (_, i) => i + 1);
    if (fmt.maxBands && o.bandCount > fmt.maxBands) bands = bands.slice(0, fmt.maxBands >= 3 && o.bandCount >= 3 ? 3 : 1);
    if (bands.length !== o.bandCount) bands.forEach((b) => a.push("-b", String(b)));
    const scale = o.scaleToByte != null ? o.scaleToByte : fmt.byteOnly && String(o.dataType || "Byte").toLowerCase() !== "byte";
    if (scale) { a.push("-ot", "Byte"); bands.forEach((_, i) => a.push(`-scale_${i + 1}`)); }
    for (const x of [...fmt.co, ...(o.co || [])]) a.push("-co", x);
    return a;
  }

  const multi = (ds) => (ds.allLayerCount || ds.layers.length) > 1;
  const DATA_TYPES = new Set(["Byte", "Int8", "UInt16", "Int16", "UInt32", "Int32", "Float32", "Float64"]);

  /** Compile a raster-calculator expression safely: only numbers, band names (A–Z or b1…b99), operators and Math functions. */
  const EXPR_FN = new Set(["abs", "sqrt", "log", "log10", "log2", "exp", "min", "max", "round", "floor", "ceil", "pow", "sin", "cos", "tan", "asin", "acos", "atan", "atan2", "sign", "hypot", "trunc"]);
  function compileExpr(expr, nb) {
    const e = String(expr || "").trim();
    if (!e) throw new Error("Enter an expression, e.g. A * 3.28084");
    if (e.length > 500) throw new Error("Expression too long");
    const re = /\s*(\d+\.?\d*(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?|[A-Za-z_]\w*|\*\*|==|!=|<=|>=|&&|\|\||[-+*/%()<>?:,!^])/y;
    let i = 0, js = "";
    while (i < e.length) {
      re.lastIndex = i;
      const m = re.exec(e);
      if (!m) { if (/^\s*$/.test(e.slice(i))) break; throw new Error(`Unexpected character "${e[i]}" in expression`); }
      i = re.lastIndex;
      const t = m[1];
      if (/^[A-Za-z_]/.test(t)) {
        let b = null;
        if (/^[A-Z]$/.test(t)) b = t.charCodeAt(0) - 64; else if (/^b\d{1,2}$/i.test(t)) b = +t.slice(1);
        if (b != null) { if (b < 1 || b > nb) throw new Error(`Band ${t} does not exist (raster has ${nb} band(s))`); js += `v[${b - 1}]`; }
        else if (t === "pi") js += "Math.PI";
        else if (EXPR_FN.has(t)) js += `Math.${t}`;
        else throw new Error(`Unknown name "${t}" – use A, B, C… for bands and functions like abs, sqrt, min, max`);
      } else js += t === "^" ? "**" : t;
      js += " ";
    }
    let f;
    try { f = new Function("v", `"use strict"; return (${js});`); } catch (err) { throw new Error("Invalid expression: " + err.message); }
    f(new Array(nb).fill(1)); // throws early on structural problems
    return f;
  }

  const RESAMPLING = new Set(["near", "bilinear", "cubic", "cubicspline", "lanczos", "average", "mode", "max", "min", "med", "q1", "q3", "sum", "rms"]);

  // ------------------------------------------------------------------ engine
  class Engine {
    /** @param Gdal gdal3.js namespace  @param deps {zipSync(obj)->Uint8Array, unzipSync(u8, opts)->obj} */
    constructor(Gdal, deps = {}) {
      // Wrap every async GDAL call with a timeout so a stuck call surfaces as an error instead of hanging the UI.
      const T = deps.timeouts || { open: 180e3, ogrinfo: 120e3, gdalinfo: 120e3, getInfo: 120e3, getOutputFiles: 30e3, getFileBytes: 120e3,
        ogr2ogr: 900e3, gdal_translate: 900e3, gdalwarp: 900e3, gdaltransform: 60e3 };
      const w = { get drivers() { return Gdal.drivers; }, close: (...a) => Gdal.close(...a), raw: Gdal };
      for (const [name, ms] of Object.entries(T)) {
        w[name] = (...args) => { if (typeof Gdal[name] !== "function") return Promise.reject(new Error(`gdal3.js has no ${name}()`)); return timeout(Promise.resolve(Gdal[name](...args)), ms, `GDAL ${name}`); };
      }
      this.Gdal = w;
      this.zipSync = deps.zipSync;
      this.fetch = deps.fetch || null;
      this.kml = deps.kml || KML;
      this.shp = deps.shp || SHP;
      this.alias = new Map(); // GeoJSON file name produced from KML → {path, driver, name}
      this.unzipSync = deps.unzipSync;
      this.maxUnzippedBytes = deps.maxUnzippedBytes || 1.5 * 1024 ** 3;
      this.datasets = [];
      this.skipped = [];
      this.seq = 0;
    }

    version() {
      const d = this.Gdal && this.Gdal.drivers;
      return d ? `${Object.keys(d.vector || {}).length} vector / ${Object.keys(d.raster || {}).length} raster drivers` : "";
    }

    async _outputSet() {
      try { return new Set((await this.Gdal.getOutputFiles()).map((f) => f.path)); } catch (_) { return new Set(); }
    }

    async _newOutputs(before, result) {
      const after = await this._outputSet();
      let paths = [...after].filter((p) => !before.has(p));
      if (!paths.length && result) { // fallback: what gdal3.js reported
        const all = result.all || [result];
        paths = all.map((p) => (typeof p === "string" ? p : p.local)).filter(Boolean);
      }
      return paths;
    }

    async _bytes(path) { return new Uint8Array(await this.Gdal.getFileBytes(path)); }

    /** Expand archives and open everything. `inputs` = [{name, data(Uint8Array)}] */
    async load(inputs) {
      await this.reset();
      const flat = [], archives = [];
      for (const f of inputs) {
        if (isArchive(f.name)) {
          let total = 0, count = 0;
          const entries = this.unzipSync(f.data, {
            filter: (e) => {
              total += e.originalSize || 0; count++;
              if (total > this.maxUnzippedBytes || count > 20000) throw new Error("Archive too large to unpack in the browser");
              return !e.name.endsWith("/");
            },
          });
          const { files, gdbDirs } = flattenEntries(Object.entries(entries).map(([path, data]) => ({ path, data })));
          flat.push(...files);
          archives.push({ name: f.name, data: f.data, gdbDirs, hasFlat: files.length > 0 });
        } else if (extOf(f.name) === "kmz") { // KMZ = ZIP with doc.kml (+ images) → take the KML file(s)
          const entries = this.unzipSync(f.data, { filter: (e) => /\.kml$/i.test(e.name) });
          const kmls = Object.entries(entries);
          const stemK = safeName(f.name).replace(/\.kmz$/i, "");
          if (!kmls.length) this.skipped.push(`${f.name}: no .kml file inside the KMZ`);
          kmls.forEach(([p, data], i) => flat.push({ name: kmls.length === 1 ? `${stemK}.kml` : `${stemK}__${safeName(p).replace(/\.kml$/i, "")}.kml`, data, display: f.name }));
        } else {
          flat.push({ name: safeName(f.name), data: f.data, display: f.name });
        }
      }
      // KML → GeoJSON with the built-in reader (gdal3.js' KML driver failed on real files); raw KML is kept as fallback.
      if (this.kml) {
        for (let i = flat.length - 1; i >= 0; i--) {
          const f = flat[i];
          if (extOf(f.name) !== "kml") continue;
          try {
            let parsed;
            try { parsed = this.kml.kmlToGeoJSON(f.data); } catch (e) {
              if (!(e.networkLinks && e.networkLinks.length)) throw e;
              parsed = await this._followNetworkLink(e.networkLinks[0], e); // re-throws the helpful message if it can't
            }
            const { groups } = parsed;
            const stemK = f.name.replace(/\.kml$/i, "");
            const repl = groups.map((g) => {
              const name = g.key ? `${stemK}_${g.key}` : stemK;
              this.alias.set(`${name}.geojson`.toLowerCase(), { path: (f.display || f.name) + (g.key ? ` · ${g.key}` : ""), driver: "KML (built-in reader)", name });
              return { name: `${name}.geojson`, data: new TextEncoder().encode(JSON.stringify(g.featureCollection)) };
            });
            flat.splice(i, 1, ...repl);
          } catch (e) {
            if (e.networkLinks && e.networkLinks.length) { flat.splice(i, 1); this.skipped.push(`${f.display || f.name}: ${errText(e)}`); }
            else this.skipped.push(`${f.display || f.name}: built-in KML reader – ${errText(e)} (trying GDAL)`);
          }
        }
      }
      const toFile = (f) => (typeof File !== "undefined" ? new File([f.data], f.name) : { name: f.name, data: f.data });
      const opened = [], errs = [];
      const tryOpen = async (label, files, vfs) => {
        try {
          const res = await this.Gdal.open(files, [], vfs || []);
          (res.errors || []).forEach((e) => errs.push(`${label}: ${errText(e)}`));
          return res.datasets || [];
        } catch (e) { errs.push(`${label}: ${errText(e)}`); return []; }
      };
      // gdal3.js may only open the FIRST file it is given, so main files must come before sidecars.
      const mains = flat.filter((f) => !isSidecar(f.name)).sort((a, b) => mainRank(a.name) - mainRank(b.name));
      const sides = flat.filter((f) => isSidecar(f.name));
      const isOpened = (main) => opened.some((h) => baseName(h.path) === main.name.toLowerCase());
      // Strategy 1: one call, main files first, then all sidecars.
      if (mains.length) opened.push(...await tryOpen("open", [...mains, ...sides].map(toFile)));
      // Strategy 2: every main file not opened yet → its own call with ONLY its sidecars, main file first.
      const stem = (n) => n.toLowerCase().replace(/\.(aux|shp|tif)\.xml$/, "").replace(/\.[^.]+$/, "");
      for (const main of mains) {
        if (isOpened(main)) continue;
        const group = [main, ...sides.filter((f) => stem(f.name) === stem(main.name))];
        const got = await tryOpen(`open ${main.name}`, group.map(toFile));
        opened.push(...got.filter((h) => !isSidecar(h.path || "")));
      }
      // Strategy 2b: GeoJSON made from KML that GDAL still refused → retry under a plain name (and as .json).
      let kn = 0;
      for (const main of mains) {
        const al = this.alias.get(main.name.toLowerCase());
        if (!al || isOpened(main)) continue;
        let done = false;
        for (const ext of ["geojson", "json"]) {
          const alt = `ogc_kml_${kn++}.${ext}`;
          this.alias.set(alt, al);
          const got = await tryOpen(`open ${al.path} as ${alt}`, [toFile({ name: alt, data: main.data })]);
          if (got.length) { opened.push(...got); done = true; break; }
        }
        // Last resort: write the features as a Shapefile in JavaScript – the format gdal3.js reliably opens.
        if (!done && this.shp) {
          const alt = `ogc_kml_${kn++}`;
          const { files, renamed } = this.shp.geojsonToShapefile(JSON.parse(new TextDecoder().decode(main.data)), alt);
          files.filter((f) => f.name.endsWith(".shp")).forEach((f) => this.alias.set(f.name.toLowerCase(), { ...al, viaShp: true, renamed }));
          const got = await tryOpen(`open ${al.path} as Shapefile`, files.map(toFile));
          opened.push(...got.filter((h) => !isSidecar(h.path || "")));
        }
      }
      // Strategy 3: archives through GDAL's own /vsizip/ (always for File Geodatabases, otherwise as fallback).
      for (const a of archives) {
        if (!a.gdbDirs.length && opened.some((h) => !isSidecar(h.path || ""))) continue;
        const got = await tryOpen(`${a.name} (vsizip)`, toFile(a), ["vsizip"]);
        opened.push(...(a.gdbDirs.length && a.hasFlat ? got.filter((d) => /\.gdb/i.test(d.path || "")) : got));
      }
      if (!opened.some((h) => !isSidecar(h.path || ""))) this.skipped.push(...errs);
      else { // something opened: report only errors that aren't about sidecar files (.shx, .dbf, .prj…)
        const sideRe = new RegExp(`\\.(${[...SIDECARS].join("|")})\\b`, "i");
        this.skipped.push(...errs.filter((e) => !sideRe.test(e) && !/vsizip/.test(e)));
      }
      this.lastErrors = errs;
      const seen = new Set(); // gdal3.js can hand back the same file more than once → show it only once
      for (const h of opened) {
        const path = h.path || "";
        const key = `${h.type}|${/\/vsizip\//i.test(path) ? path.toLowerCase() : baseName(path)}`;
        if (isSidecar(path) || seen.has(key)) { try { this.Gdal.close(h); } catch (_) { /* ignore */ } continue; }
        seen.add(key);
        try {
          const meta = await this._describe(h);
          if (!meta || (meta.kind === "vector" && !meta.layers.length)) { this.skipped.push(path); continue; }
          const id = `d${this.seq++}`;
          const al = this.alias.get(baseName(path));
          const name = al ? al.name : safeName(path.split("/").pop().replace(/\.[^.]+$/, "")) || id;
          if (al) meta.driver = al.driver + (al.viaShp ? " → Shapefile" : "");
          this.datasets.push({ id, path: al ? al.path : path.split("/").pop(), name, handle: h, history: [], edited: false, ...meta });
        } catch (e) { this.skipped.push(`${path}: ${errText(e)}`); }
      }
      return this.summary();
    }

    /** A KML that only links to an online map: try to download the linked KML/KMZ (works only if CORS allows it). */
    async _followNetworkLink(href, original) {
      const f = this.fetch || (typeof fetch === "function" ? fetch : null);
      if (!f || !/^https?:\/\//i.test(href)) throw original;
      let bytes;
      try {
        const r = await timeout(f(href), 30000, "NetworkLink download");
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        bytes = new Uint8Array(await r.arrayBuffer());
      } catch (_) { throw original; } // usually blocked by CORS → explain how to download the data instead
      if (bytes[0] === 0x50 && bytes[1] === 0x4b) { // KMZ
        const kml = Object.values(this.unzipSync(bytes, { filter: (e) => /\.kml$/i.test(e.name) }))[0];
        if (!kml) throw original;
        bytes = kml;
      }
      return this.kml.kmlToGeoJSON(bytes);
    }

    async _describe(h) {
      const G = this.Gdal;
      if (h.type === "raster") {
        let info = h.info;
        if (!(info && info.size) && G.gdalinfo) { try { info = await G.gdalinfo(h); } catch (_) { /* ignore */ } }
        const fb = info && info.size ? null : await G.getInfo(h);
        return normRaster(info, fb);
      }
      let info = h.info;
      if (!(info && Array.isArray(info.layers)) && G.ogrinfo) { try { info = await G.ogrinfo(h, ["-so"]); } catch (_) { /* ignore */ } }
      const fb = info && Array.isArray(info.layers) ? null : await G.getInfo(h);
      return normVector(info, fb, h.path);
    }

    summary() {
      return { datasets: this.datasets.filter((d) => !d.hiddenEmpty).map(({ handle, history, ...d }) => ({ ...d, canUndo: history.length > 0 })), skipped: this.skipped };
    }

    async reset() {
      for (const d of this.datasets) for (const h of [d.handle, ...(d.history || []).map((x) => x.handle)]) { try { this.Gdal.close(h); } catch (_) { /* ignore */ } }
      this.datasets = []; this.skipped = []; this.alias = new Map();
    }

    _ds(id) { const d = this.datasets.find((x) => x.id === id); if (!d) throw new Error(`Unknown dataset ${id}`); return d; }

    // ---------------- previews
    async previewVector(id, layerName, o = {}) {
      const ds = this._ds(id);
      const lyr = ds.layers.find((l) => l.name === layerName);
      if (!lyr) throw new Error(`Unknown layer ${layerName}`);
      let sSrs = validateCrs(o.sSrs), sql = null, dialect = null;
      if (lyr.tabular) {
        const xy = o.x && o.y ? { x: o.x, y: o.y } : lyr.xyGuess;
        if (!xy) throw new Error("Table has no geometry: choose the X and Y columns");
        sql = xySql(lyr.name, xy.x, xy.y); dialect = "SQLite"; sSrs = sSrs || "EPSG:4326";
      } else if (!lyr.crs && !sSrs) sSrs = "EPSG:4326";
      const fmt = findFormat("GeoJSON", "vector");
      const args = vectorArgs({ ...fmt, lco: [] }, { sSrs, sql, dialect, limit: o.limit === 0 ? null : o.limit || 5000, layers: multi(ds) ? [lyr.name] : null, nln: sql ? lyr.name : null });
      const before = await this._outputSet();
      const res = await this.Gdal.ogr2ogr(ds.handle, args, `_preview_${id}_${this.seq++}`);
      const paths = await this._newOutputs(before, res);
      const p = paths.find((x) => /\.(geo)?json$/i.test(x)) || paths[0];
      return JSON.parse(new TextDecoder().decode(await this._bytes(p)));
    }

    async previewRaster(id, o = {}) {
      const ds = this._ds(id);
      const sSrs = validateCrs(o.sSrs);
      if (!ds.crs && !sSrs) throw new Error("Raster has no coordinate system: assign an input CRS to display it");
      const G = this.Gdal;
      const width = Math.min(o.maxWidth || 1600, ds.width || 1600);
      const warped = await G.gdalwarp(ds.handle, warpArgs("EPSG:4326", { sSrs, width, alpha: true }), `_pv_${id}_${this.seq++}`);
      const wPath = typeof warped === "string" ? warped : warped.local;
      const wds = (await G.open(wPath)).datasets[0];
      try {
        let info = wds.info && wds.info.size ? wds.info : null;
        if (!info) { try { info = await G.gdalinfo(wds); } catch (_) { info = null; } }
        const nb = info ? info.bands.length : (await G.getInfo(wds)).bandCount;
        const first = info ? info.bands[0] : {};
        const args = ["-of", "PNG"];
        if (first.colorInterpretation === "Palette") args.push("-expand", "rgba");
        else {
          let data = nb > 1 ? Array.from({ length: nb - 1 }, (_, i) => i + 1).slice(0, 3) : [1];
          if (data.length === 2) data = [1];
          data.forEach((b) => args.push("-b", String(b)));
          if (nb > 1) args.push("-b", String(nb));
          if ((first.type || "Byte") !== "Byte") { args.push("-ot", "Byte"); data.forEach((_, i) => args.push(`-scale_${i + 1}`)); }
        }
        const png = await G.gdal_translate(wds, args, `_pvpng_${id}_${this.seq++}`);
        const bytes = await this._bytes(typeof png === "string" ? png : png.local);
        let bounds;
        if (info && info.cornerCoordinates) {
          const cc = info.cornerCoordinates;
          bounds = [cc.upperLeft[0], cc.lowerRight[1], cc.lowerRight[0], cc.upperLeft[1]];
        } else {
          const c = (await G.getInfo(wds)).corners; const xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
          bounds = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        }
        return { png: bytes, bounds };
      } finally { try { G.close(wds); } catch (_) { /* ignore */ } }
    }

    // ---------------- conversion
    async convert(o) {
      const vfmt = findFormat(o.format, "vector");
      const rfmt = findFormat(o.rasterFormat || o.format, "raster");
      if (!vfmt && !rfmt) throw new Error(`Unknown output format: ${o.format}`);
      const tSrs = validateCrs(o.outCrs), sSrs = validateCrs(o.inCrs);
      const lco = validateOpts(o.lco), dsco = validateOpts(o.dsco);
      const resampling = o.resampling || "near";
      if (!RESAMPLING.has(resampling)) throw new Error("Invalid resampling method");
      const selected = this.datasets.filter((d) => !d.hiddenEmpty).filter((d) => !o.datasets || !o.datasets.length || o.datasets.includes(d.id));
      if (!selected.length) throw new Error("No datasets selected");
      const zipEntries = {}, results = [], log = [], used = new Set();
      for (const ds of selected) {
        let folder = ds.name, k = 1;
        while (used.has(folder)) folder = `${ds.name}_${++k}`;
        used.add(folder);
        try {
          const files = ds.kind === "vector"
            ? await this._convertVector(ds, vfmt, { tSrs: tSrs || (ds.edited ? ds.restoreCrs : null) || null, sSrs: ds.edited ? null : sSrs, lco, dsco, layerSel: (o.layers || {})[ds.id], xy: o.xy || {}, clipBbox: o.clipBbox, simplify: o.simplify }, log, o.format)
            : await this._convertRaster(ds, rfmt, { tSrs, sSrs, co: dsco, resampling, scaleToByte: o.scaleToByte }, log, o.rasterFormat || o.format);
          for (const f of files) zipEntries[`${folder}/${f.rel}`] = f.data;
          results.push({ dataset: ds.id, name: ds.name, ok: true, files: files.map((f) => f.rel) });
        } catch (e) {
          const msg = errText(e);
          log.push(`[ERROR] ${ds.name}: ${msg}`);
          results.push({ dataset: ds.id, name: ds.name, ok: false, error: msg });
        }
      }
      zipEntries["conversion_log.txt"] = new TextEncoder().encode("OpenGeoConvert (browser edition) – conversion log\n\n" + log.join("\n") + "\n");
      const zip = this.zipSync(zipEntries);
      return { ok: results.some((r) => r.ok), results, log, zip };
    }

    async _collect(before, res, stripPrefix) {
      const paths = await this._newOutputs(before, res);
      const out = [];
      for (const p of paths) {
        const rel = p.replace(/^\/output\//, "");
        out.push({ rel: stripPrefix ? rel.replace(stripPrefix, "") : rel, data: await this._bytes(p) });
      }
      return out;
    }

    async _convertVector(ds, fmt, o, log, code) {
      if (!fmt) throw new Error(`${code} is a raster-only format`);
      const layers = ds.layers.filter((l) => !o.layerSel || o.layerSel.includes(l.name));
      if (!layers.length) throw new Error("No layers selected");
      const tag = `j${this.seq++}`;
      const common = { tSrs: o.tSrs, lco: o.lco, dsco: o.dsco, clipBbox: o.clipBbox, simplify: o.simplify };
      const layerOpts = (l) => {
        if (!l.tabular) return { sSrs: o.sSrs, layers: multi(ds) ? [l.name] : null };
        const sel = o.xy[`${ds.id}:${l.name}`] || o.xy[l.name] || l.xyGuess;
        if (!sel || !sel.x || !sel.y) { log.push(`[WARN] ${l.name}: no geometry and no X/Y columns – attributes only`); return { layers: multi(ds) ? [l.name] : null, reproject: false }; }
        return { sql: xySql(l.name, sel.x, sel.y), dialect: "SQLite", sSrs: o.sSrs || "EPSG:4326", nln: l.name };
      };
      const files = [];
      const run = async (args, outName) => {
        log.push(`ogr2ogr ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(" ")}  →  ${outName}`);
        const before = await this._outputSet();
        const res = await this.Gdal.ogr2ogr(ds.handle, args, `${tag}_${outName}`);
        return this._collect(before, res, new RegExp(`^${tag}_`));
      };
      const anySql = layers.some((l) => l.tabular);
      if (fmt.multiLayer && !anySql) {
        const all = layers.length === (ds.allLayerCount || ds.layers.length) ? null : layers.map((l) => l.name);
        files.push(...await run(vectorArgs(fmt, { ...common, sSrs: o.sSrs, layers: all }), ds.name));
      } else {
        for (const l of layers) files.push(...await run(vectorArgs(fmt, { ...common, ...layerOpts(l) }), layers.length > 1 || multi(ds) ? `${ds.name}_${safeName(l.name)}` : ds.name));
      }
      if (fmt.zipAs === "kmz") { // KMZ = zipped KML (doc.kml)
        return files.map((f) => f.rel.endsWith(".kml") ? { rel: f.rel.replace(/\.kml$/, ".kmz"), data: this.zipSync({ "doc.kml": f.data }) } : f);
      }
      if (!files.length) throw new Error("GDAL produced no output (see log)");
      return files;
    }

    async _convertRaster(ds, fmt, o, log, code) {
      if (!fmt) throw new Error(`${code} is a vector-only format`);
      const G = this.Gdal, tag = `j${this.seq++}`;
      const target = fmt.fixedCrs || o.tSrs;
      let src = ds.handle, tmp = null;
      if (target) {
        if (!ds.crs && !o.sSrs) throw new Error("Raster has no coordinate system – assign an input CRS to reproject it");
        const wa = warpArgs(target, { sSrs: o.sSrs, resampling: o.resampling });
        log.push(`gdalwarp ${wa.join(" ")}`);
        const w = await G.gdalwarp(ds.handle, wa, `_tmp_${tag}`);
        tmp = (await G.open(typeof w === "string" ? w : w.local)).datasets[0];
        src = tmp;
      }
      try {
        const ta = translateArgs(fmt, { bandCount: ds.bands.length || 1, dataType: (ds.bands[0] || {}).type, aSrs: target ? null : o.sSrs, scaleToByte: o.scaleToByte, co: o.co });
        log.push(`gdal_translate ${ta.join(" ")}  →  ${ds.name}.${fmt.ext}`);
        const before = await this._outputSet();
        const res = await G.gdal_translate(src, ta, `${tag}_${ds.name}`);
        const files = await this._collect(before, res, new RegExp(`^${tag}_`));
        if (!files.length) throw new Error("GDAL produced no output (see log)");
        return files;
      } finally { if (tmp) { try { G.close(tmp); } catch (_) { /* ignore */ } } }
    }

    // ---------------- editing
    _file(name, data) { return typeof File !== "undefined" ? new File([data], name) : { name, data }; }

    async _openOne(files) {
      const res = await this.Gdal.open(files.map((f) => this._file(f.name, f.data)));
      let h = (res.datasets || []).find((d) => !isSidecar(d.path || ""));
      // GeoJSON refused by gdal3.js → hand the same features over as a Shapefile
      if (!h && files.length === 1 && /\.geojson$/i.test(files[0].name) && this.shp) {
        const { files: shpFiles } = this.shp.geojsonToShapefile(JSON.parse(new TextDecoder().decode(files[0].data)), files[0].name.replace(/\.geojson$/i, ""));
        const r2 = await this.Gdal.open(shpFiles.map((f) => this._file(f.name, f.data)));
        h = (r2.datasets || []).find((d) => !isSidecar(d.path || ""));
        if (!h) (res.errors = res.errors || []).push(...(r2.errors || []));
      }
      if (!h) throw new Error("GDAL could not open the edited data" + ((res.errors || []).length ? ": " + res.errors.map(errText).join("; ") : ""));
      return h;
    }

    _snapshot(ds) { const { history, id, ...rest } = ds; return { ...rest }; }

    /** The complete layer (no feature limit) as GeoJSON in WGS 84 – the editor works on this. */
    async editableVector(id, layerName, o = {}) {
      const ds = this._ds(id);
      const lyr = ds.layers.find((l) => l.name === layerName);
      const gj = await this.previewVector(id, layerName, { ...o, limit: 0 });
      return { geojson: gj, fields: lyr ? lyr.fields : [] };
    }

    /** Replace one layer with an edited FeatureCollection (WGS 84). The original CRS is restored on export
     *  unless another output CRS is chosen. Layers of multi-layer datasets become their own dataset. */
    async replaceVector(id, layerName, fc) {
      const ds = this._ds(id);
      const lyr = ds.layers.find((l) => l.name === layerName);
      if (!lyr) throw new Error(`Unknown layer ${layerName}`);
      const single = ds.layers.length === 1 && !ds.allLayerCount;
      const name = single ? ds.name : `${ds.name}_${safeName(layerName)}`;
      const body = { type: "FeatureCollection", name: layerName, features: (fc.features || []).map((f) => ({ type: "Feature", properties: f.properties || {}, geometry: f.geometry || null })) };
      const h = await this._openOne([{ name: `${name}__edit${this.seq++}.geojson`, data: new TextEncoder().encode(JSON.stringify(body)) }]);
      const meta = await this._describe(h);
      meta.driver = ds.driver;
      const restoreCrs = ds.edited ? ds.restoreCrs : (lyr.crs && lyr.crs.code) || null;
      if (single) {
        ds.history.push({ type: "swap", snap: this._snapshot(ds) });
        Object.assign(ds, meta, { handle: h, edited: true, restoreCrs });
        delete ds.allLayerCount;
        return { id: ds.id, ...this.summary() };
      }
      const nid = `d${this.seq++}`;
      const nds = { id: nid, path: `${ds.path} · ${layerName}`, name, handle: h, history: [{ type: "split", parent: ds.id, layer: lyr, index: ds.layers.indexOf(lyr) }], edited: true, restoreCrs, ...meta };
      ds.allLayerCount = ds.allLayerCount || ds.layers.length;
      ds.layers = ds.layers.filter((l) => l !== lyr);
      this.datasets.splice(this.datasets.indexOf(ds) + 1, 0, nds);
      if (!ds.layers.length) ds.hiddenEmpty = true;
      return { id: nid, ...this.summary() };
    }

    /** Raster edits via GDAL. op.type: crop | nodata | bands | type | resample | assignCrs | calc */
    async editRaster(id, op = {}) {
      const ds = this._ds(id);
      if (ds.kind !== "raster") throw new Error("Not a raster dataset");
      const G = this.Gdal, tag = `e${this.seq++}`, nb = ds.bands.length || 1;
      const num = (v, what) => { const n = Number(v); if (v === "" || v == null || !isFinite(n)) throw new Error(`${what} must be a number`); return n; };
      let args;
      switch (op.type) {
        case "crop": {
          const b = (op.bbox || []).map(Number);
          if (b.length !== 4 || b.some((x) => !isFinite(x)) || b[0] >= b[2] || b[1] >= b[3]) throw new Error("Crop needs minLon,minLat,maxLon,maxLat");
          args = ["-projwin", String(b[0]), String(b[3]), String(b[2]), String(b[1]), "-projwin_srs", "EPSG:4326"]; break;
        }
        case "nodata": args = ["-a_nodata", op.value === "" || op.value == null || op.value === "none" ? "none" : String(num(op.value, "NoData"))]; break;
        case "bands": {
          const list = (Array.isArray(op.bands) ? op.bands : String(op.bands || "").split(/[\s,]+/)).filter((x) => x !== "").map(Number);
          if (!list.length || list.some((b) => !Number.isInteger(b) || b < 1 || b > nb)) throw new Error(`Bands must be numbers between 1 and ${nb}`);
          args = list.flatMap((b) => ["-b", String(b)]); break;
        }
        case "type": {
          if (!DATA_TYPES.has(op.dataType)) throw new Error("Unknown data type");
          args = ["-ot", op.dataType]; if (op.scale) args.push("-scale"); break;
        }
        case "resample": {
          const s = num(op.size, "Pixel size"); if (s <= 0) throw new Error("Pixel size must be > 0");
          if (!RESAMPLING.has(op.method || "near")) throw new Error("Invalid resampling method");
          args = ["-tr", String(s), String(s), "-r", op.method || "near"]; break;
        }
        case "assignCrs": { const c = validateCrs(op.crs); if (!c) throw new Error("Enter a coordinate system"); args = ["-a_srs", c]; break; }
        case "calc": return this._rasterCalc(ds, op, tag);
        default: throw new Error(`Unknown raster edit: ${op.type}`);
      }
      const out = await G.gdal_translate(ds.handle, ["-of", "GTiff", ...args], `_edit_${tag}`);
      const h = (await G.open(typeof out === "string" ? out : out.local)).datasets[0];
      if (!h) throw new Error("GDAL produced no output");
      return this._swapRaster(ds, h, `gdal_translate ${args.join(" ")}`);
    }

    async _swapRaster(ds, h, label) {
      const meta = await this._describe(h);
      ds.history.push({ type: "swap", snap: this._snapshot(ds) });
      Object.assign(ds, meta, { handle: h, edited: true, lastEdit: label });
      return { id: ds.id, ...this.summary() };
    }

    /** Raster calculator: expression over bands A, B, C… (or b1, b2…) → one Float32 band. Runs in JS via an ENVI round-trip. */
    async _rasterCalc(ds, op, tag) {
      const G = this.Gdal, nb = ds.bands.length || 1;
      const fn = compileExpr(op.expr, nb);
      const outNd = op.nodata === "" || op.nodata == null ? -9999 : Number(op.nodata);
      if (!isFinite(outNd)) throw new Error("NoData must be a number");
      const outType = op.outType || "Float32";
      if (!DATA_TYPES.has(outType)) throw new Error("Unknown data type");
      const before = await this._outputSet();
      const r = await G.gdal_translate(ds.handle, ["-of", "ENVI", "-ot", "Float32", "-co", "INTERLEAVE=BSQ"], `_calc_${tag}`);
      const paths = await this._newOutputs(before, r);
      const hdrP = paths.find((p) => /\.hdr$/i.test(p)), datP = paths.find((p) => !/\.(hdr|xml)$/i.test(p));
      if (!hdrP || !datP) throw new Error("Raster export for the calculator failed");
      const hdr = new TextDecoder().decode(await this._bytes(hdrP));
      const raw = await this._bytes(datP);
      const hv = (k) => { const m = hdr.match(new RegExp(`^\\s*${k}\\s*=\\s*(\\S+)`, "im")); return m ? +m[1] : null; };
      const W = hv("samples"), H = hv("lines"), N = W * H;
      if (!W || !H || raw.length < N * 4 * nb) throw new Error("Unexpected raster export size");
      const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength), le = hv("byte order") !== 1;
      const nd = ds.bands.map((b) => (b.nodata == null || b.nodata === "" ? null : Number(b.nodata)));
      const out = new Float32Array(N), v = new Array(nb);
      for (let p = 0; p < N; p++) {
        let skip = false;
        for (let b = 0; b < nb; b++) { const x = dv.getFloat32((b * N + p) * 4, le); if (Number.isNaN(x) || (nd[b] != null && x === Math.fround(nd[b]))) { skip = true; break; } v[b] = x; }
        if (skip) { out[p] = outNd; continue; }
        const y = Number(fn(v));
        out[p] = Number.isFinite(y) ? y : outNd;
      }
      const newHdr = hdr.replace(/^\s*bands\s*=.*$/im, "bands = 1").replace(/^\s*data type\s*=.*$/im, "data type = 4").replace(/^\s*byte order\s*=.*$/im, "byte order = 0")
        .replace(/^\s*band names\s*=\s*\{[^}]*\}\s*$/im, "band names = { calc }").replace(/^\s*(data ignore value|wavelength|fwhm)\s*=.*$/gim, "")
        .replace(/^\s*interleave\s*=.*$/im, "interleave = bsq");
      const base = `calc_${tag}`;
      const h1 = await this._openOne([{ name: `${base}.dat`, data: new Uint8Array(out.buffer) }, { name: `${base}.hdr`, data: new TextEncoder().encode(newHdr) }]);
      try {
        const args = ["-of", "GTiff", "-a_nodata", String(outNd), "-ot", outType];
        const t = await G.gdal_translate(h1, args, `_edit_${tag}`);
        const h = (await G.open(typeof t === "string" ? t : t.local)).datasets[0];
        if (!h) throw new Error("GDAL produced no output");
        return await this._swapRaster(ds, h, `calc: ${op.expr}`);
      } finally { try { G.close(h1); } catch (_) { /* ignore */ } }
    }

    /** Undo the last edit of a dataset. */
    async undo(id) {
      const ds = this._ds(id);
      const last = ds.history.pop();
      if (!last) throw new Error("Nothing to undo");
      try { this.Gdal.close(ds.handle); } catch (_) { /* ignore */ }
      if (last.type === "split") {
        const parent = this.datasets.find((d) => d.id === last.parent);
        if (parent) { parent.layers.splice(Math.min(last.index, parent.layers.length), 0, last.layer); delete parent.hiddenEmpty; if (parent.layers.length === parent.allLayerCount) delete parent.allLayerCount; }
        this.datasets = this.datasets.filter((d) => d !== ds);
        return { id: parent ? parent.id : null, ...this.summary() };
      }
      for (const k of Object.keys(ds)) if (!["id", "history"].includes(k)) delete ds[k];
      Object.assign(ds, last.snap);
      return { id: ds.id, ...this.summary() };
    }

    /** Diagnostic: open an in-memory GeoJSON point and convert it to GeoPackage + Shapefile. */
    async selfTest() {
      const steps = [];
      const step = async (name, fn) => {
        try { const r = await fn(); steps.push(`✅ ${name}${r ? ": " + r : ""}`); return true; } catch (e) { steps.push(`❌ ${name}: ${errText(e)}`); return false; }
      };
      const gj = JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: { name: "Shizugawa" }, geometry: { type: "Point", coordinates: [141.4466, 38.6777] } }] });
      const file = typeof File !== "undefined" ? new File([gj], "selftest.geojson") : { name: "selftest.geojson", data: new TextEncoder().encode(gj) };
      let ds = null;
      await step("drivers", async () => this.version() || "(not listed)");
      const ok = await step("open GeoJSON", async () => {
        const res = await this.Gdal.open(file);
        if (res.errors && res.errors.length) throw new Error(res.errors.map(errText).join("; "));
        ds = (res.datasets || [])[0];
        if (!ds) throw new Error("no dataset returned");
        return `${ds.type} at ${ds.path}`;
      });
      if (ok) {
        await step("ogrinfo", async () => { const i = await this.Gdal.ogrinfo(ds, ["-so"]); return `${(i.layers || []).length} layer(s)`; });
        for (const f of ["GPKG", "ESRI Shapefile"]) {
          await step(`ogr2ogr → ${f}`, async () => {
            const out = await this.Gdal.ogr2ogr(ds, ["-f", f, "-t_srs", "EPSG:6677"], `_selftest_${this.seq++}`);
            const p = typeof out === "string" ? out : out.local;
            const b = await this.Gdal.getFileBytes(p);
            return `${p} (${b.length} bytes)`;
          });
        }
        try { this.Gdal.close(ds); } catch (_) { /* ignore */ }
      }
      if (this.kml && this.shp) {
        const kml = `<kml><Placemark><name>Shizugawa</name><Polygon><outerBoundaryIs><LinearRing><coordinates>141.43,38.67 141.46,38.67 141.46,38.69 141.43,38.67</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></kml>`;
        const fc = await (async () => { try { return this.kml.kmlToGeoJSON(kml).groups[0].featureCollection; } catch (e) { steps.push(`❌ KML reader: ${errText(e)}`); return null; } })();
        if (fc) {
          steps.push("✅ KML reader: 1 polygon");
          const tryOpen = async (label, files) => step(label, async () => {
            const res = await this.Gdal.open(files.map((f) => this._file(f.name, f.data)));
            const h = (res.datasets || []).find((d) => !isSidecar(d.path || ""));
            if (!h) throw new Error((res.errors || []).map(errText).join("; ") || "no dataset returned");
            try { this.Gdal.close(h); } catch (_) { /* ignore */ }
            return h.path;
          });
          await tryOpen("open KML data as GeoJSON", [{ name: "selftest_kml.geojson", data: new TextEncoder().encode(JSON.stringify(fc)) }]);
          await tryOpen("open KML data as Shapefile", this.shp.geojsonToShapefile(fc, "selftest_kml").files);
        }
      }
      await step("gdaltransform", async () => JSON.stringify(await this.Gdal.gdaltransform([[141.4466, 38.6777]], ["-s_srs", "EPSG:4326", "-t_srs", "EPSG:3857", "-output_xy"])));
      return steps;
    }

    async transform(coords, src, dst) {
      const s = validateCrs(src), d = validateCrs(dst);
      if (!s || !d) throw new Error("Both source and target CRS are required");
      const out = await this.Gdal.gdaltransform(coords, ["-s_srs", s, "-t_srs", d, "-output_xy"]);
      return out.map((c) => [c[0], c[1]]);
    }
  }

  return { errText, compileExpr, DATA_TYPES, VECTOR_FORMATS, RASTER_FORMATS, findFormat, searchCrs, validateCrs, validateOpts, crsLabel, flattenEntries, safeName, guessXY, normVector, normRaster, vectorArgs, warpArgs, translateArgs, xySql, extOf, isSidecar, Engine };
});
