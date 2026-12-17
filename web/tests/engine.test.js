// Unit + pipeline tests for the browser engine, using a mock of the gdal3.js API.
// Run: node --test web/tests
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const OGC = require("../engine.js");

// ---------------------------------------------------------------- mock gdal3.js
const EXT = { "ESRI Shapefile": ["shp", "shx", "dbf", "prj"], GeoJSON: ["geojson"], GPKG: ["gpkg"], KML: ["kml"], CSV: ["csv"], GTiff: ["tif"], PNG: ["png", "png.aux.xml"], MBTiles: ["mbtiles"], AAIGrid: ["asc", "prj"], OpenFileGDB: ["gdb/a00000001.gdbtable", "gdb/gdb"] };
function mockGdal() {
  const fs = new Map(); const calls = [];
  const wgs = { wkt: 'GEOGCRS["WGS 84",ID["EPSG",4326]]', projjson: { name: "WGS 84", id: { authority: "EPSG", code: 4326 } } };
  const vinfo = (name, fields, geom) => ({ driverShortName: "X", layers: [{ name, featureCount: 2, fields, geometryFields: geom ? [{ type: geom, extent: [0, 0, 1, 1], coordinateSystem: wgs }] : [] }] });
  const rinfo = { driverShortName: "AAIGrid", size: [4, 3], geoTransform: [500000, 30, 0, 4280000, 0, -30], coordinateSystem: { wkt: 'PROJCRS["WGS 84 / UTM zone 54N",ID["EPSG",32654]]' },
    bands: [{ band: 1, type: "Float32", noDataValue: -9999 }], cornerCoordinates: { upperLeft: [141, 39], lowerRight: [142, 38] } };
  const G = {
    calls, fs,
    drivers: { vector: { GeoJSON: { longName: "GeoJSON" } }, raster: { GTiff: { longName: "GeoTIFF" } } },
    async open(files, oo, vfs) {
      calls.push(["open", vfs || []]);
      const list = Array.isArray(files) ? files : [files];
      const datasets = [], errors = [];
      for (const f of list) {
        const name = typeof f === "string" ? f : f.name, path = name.startsWith("/") ? name : `/input/${name}`;
        if (/\.(geojson)$/.test(name)) datasets.push({ path, type: "vector", info: vinfo(name.replace(/.*\/|\..*$/g, ""), [{ name: "name", type: "String" }], "Point") });
        else if (/\.shp$/.test(name) || /\.dbf$/.test(name)) datasets.push({ path, type: "vector", info: vinfo("roads", [{ name: "id", type: "Integer" }], /\.shp$/.test(name) ? "LineString" : null) });
        else if (/\.csv$/.test(name)) datasets.push({ path, type: "vector", info: vinfo("pts", [{ name: "id", type: "Integer" }, { name: "Lon", type: "Real" }, { name: "Lat", type: "Real" }], null) });
        else if (/\.(asc|tif)$/.test(name)) datasets.push({ path, type: "raster", info: rinfo });
        else if (/\.zip$/.test(name) && (vfs || []).includes("vsizip")) datasets.push({ path: "/vsizip//input/" + name + "/data.gdb", type: "vector", info: vinfo("parcels", [], "Polygon") });
        else errors.push(`${name}: not recognized`);
      }
      return { datasets, errors };
    },
    close() {},
    async getInfo() { throw new Error("getInfo should not be needed when info is present"); },
    async getOutputFiles() { return [...fs.keys()].map((path) => ({ path, size: fs.get(path).length })); },
    async getFileBytes(p) { const k = typeof p === "string" ? p : p.local; if (!fs.has(k)) throw new Error("no file " + k); return fs.get(k); },
    _write(driver, outName) {
      const exts = EXT[driver] || ["out"]; const all = exts.map((e) => (e.startsWith("gdb/") ? `/output/${outName}.${e}` : `/output/${outName}.${e}`));
      for (const p of all) fs.set(p, new TextEncoder().encode(driver === "GeoJSON" ? JSON.stringify({ type: "FeatureCollection", features: [{ type: "Feature", properties: { a: 1 }, geometry: { type: "Point", coordinates: [141, 38] } }] }) : driver));
      return { local: all[0], real: all[0], all: all.map((local) => ({ local, real: local })) };
    },
    async ogr2ogr(ds, args, outName) { calls.push(["ogr2ogr", ds.path, args, outName]); return G._write(args[args.indexOf("-f") + 1], outName); },
    async gdalwarp(ds, args, outName) { calls.push(["gdalwarp", ds.path, args, outName]); return G._write("GTiff", outName); },
    async gdal_translate(ds, args, outName) { calls.push(["gdal_translate", ds.path, args, outName]); return G._write(args[args.indexOf("-of") + 1], outName); },
    async gdaltransform(coords, args) { calls.push(["gdaltransform", args]); return coords.map(([x, y]) => [x * 2, y * 2, 0]); },
  };
  return G;
}
const zipSync = (o) => { const u = new TextEncoder().encode(JSON.stringify(Object.keys(o).sort())); u.entries = o; return u; };
const unzipSync = (u8, opts) => {
  const entries = JSON.parse(new TextDecoder().decode(u8));
  const out = {};
  for (const [name, txt] of Object.entries(entries)) if (!opts || !opts.filter || opts.filter({ name, originalSize: txt.length })) out[name] = new TextEncoder().encode(txt);
  return out;
};
const enc = (s) => new TextEncoder().encode(s);
const zipOf = (obj) => enc(JSON.stringify(obj)); // our fake "zip" for unzipSync

// ---------------------------------------------------------------- pure helpers
test("format lookup", () => {
  assert.equal(OGC.findFormat("shp", "vector").driver, "ESRI Shapefile");
  assert.equal(OGC.findFormat("GPKG", "raster").kind, "raster");
  assert.equal(OGC.findFormat("nope", "vector"), null);
});
test("vector args: fixed CRS wins, assign-only, shapefile multi, positional layers", () => {
  const kml = OGC.vectorArgs(OGC.findFormat("KML", "vector"), { tSrs: "EPSG:3857" });
  assert.equal(kml[kml.indexOf("-t_srs") + 1], "EPSG:4326");
  const gp = OGC.vectorArgs(OGC.findFormat("GPKG", "vector"), { sSrs: "EPSG:6677", layers: ["a", "b"] });
  assert.ok(gp.includes("-a_srs") && !gp.includes("-t_srs"));
  assert.deepEqual(gp.slice(-2), ["a", "b"]);
  assert.ok(OGC.vectorArgs(OGC.findFormat("SHP", "vector")).includes("PROMOTE_TO_MULTI"));
});
test("raster args: PNG scaling, JPEG band subset", () => {
  const png = OGC.translateArgs(OGC.findFormat("PNG", "raster"), { bandCount: 1, dataType: "Float32" });
  assert.ok(png.includes("-scale_1") && png.includes("Byte"));
  const jpg = OGC.translateArgs(OGC.findFormat("JPEG", "raster"), { bandCount: 4, dataType: "Byte" });
  assert.equal(jpg.filter((x) => x === "-b").length, 3);
});
test("CRS validation and search", () => {
  assert.equal(OGC.validateCrs("6677"), "EPSG:6677");
  assert.equal(OGC.validateCrs(" "), null);
  for (const bad of ["-oo X", "/vsicurl/http://x", "a;b"]) assert.throws(() => OGC.validateCrs(bad));
  assert.ok(OGC.searchCrs("JGD2011 IX").some((c) => c.code === "EPSG:6677"));
  assert.ok(OGC.searchCrs("utm 54N").some((c) => c.code === "EPSG:32654"));
  assert.equal(OGC.searchCrs("2056")[0].code, "EPSG:2056");
  assert.equal(OGC.searchCrs("99999")[0].code, "EPSG:99999");
  assert.throws(() => OGC.validateOpts(["A=1;rm"]));
});
test("crsLabel from WKT and PROJJSON", () => {
  assert.equal(OGC.crsLabel('PROJCRS["JGD2011 / Japan Plane Rectangular CS IX",ID["EPSG",6677]]').code, "EPSG:6677");
  assert.equal(OGC.crsLabel({ projjson: { name: "WGS 84", id: { authority: "EPSG", code: 4326 } } }).name, "WGS 84");
});
test("flattenEntries keeps shapefile stems, drops junk and traversal, detects gdb", () => {
  const r = OGC.flattenEntries([
    { path: "a/roads.shp", data: 1 }, { path: "a/roads.dbf", data: 1 }, { path: "b/roads.shp", data: 1 },
    { path: "__MACOSX/a/._roads.shp", data: 1 }, { path: "../evil.shp", data: 1 }, { path: "x/parcels.gdb/a0001.gdbtable", data: 1 }, { path: "README.txt", data: 1 },
  ]);
  assert.deepEqual(r.files.map((f) => f.name), ["a__roads.shp", "a__roads.dbf", "b__roads.shp"]);
  assert.deepEqual(r.gdbDirs, ["x/parcels.gdb"]);
});
test("guessXY is case-insensitive", () => assert.deepEqual(OGC.guessXY([{ name: "Lon" }, { name: "Lat" }]), { x: "Lon", y: "Lat" }));

// ---------------------------------------------------------------- pipeline with mock GDAL
test("load: sidecars dropped, tabular detected, raster described", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync });
  const m = await e.load([{ name: "roads.shp", data: enc("x") }, { name: "roads.dbf", data: enc("x") }, { name: "pts.csv", data: enc("x") }, { name: "dem.asc", data: enc("x") }, { name: "notes.foo", data: enc("x") }]);
  assert.deepEqual(m.datasets.map((d) => [d.name, d.kind]), [["roads", "vector"], ["pts", "vector"], ["dem", "raster"]]);
  assert.equal(m.datasets[0].layers[0].crs.code, "EPSG:4326");
  assert.deepEqual(m.datasets[1].layers[0].xyGuess, { x: "Lon", y: "Lat" });
  assert.equal(m.datasets[2].crs.code, "EPSG:32654");
  assert.ok(m.skipped.some((s) => s.includes("notes.foo")));
});

test("zip with two datasets + gdb → all opened (gdb via vsizip)", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync });
  const z = zipOf({ "a/one.geojson": "{}", "b/two.csv": "id,lon,lat", "c/p.gdb/a1.gdbtable": "x" });
  const m = await e.load([{ name: "bundle.zip", data: z }]);
  assert.deepEqual(m.datasets.map((d) => d.name).sort(), ["data", "one", "two"]);
  assert.ok(G.calls.some((c) => c[0] === "open" && c[1].includes("vsizip")));
});

test("errText makes gdal3.js error objects readable", () => {
  assert.equal(OGC.errText({ message: "not recognized as a supported file format", number: 4, type: 3 }), "not recognized as a supported file format (type 3, code 4)");
  assert.equal(OGC.errText("x"), "x");
  assert.match(OGC.errText({ foo: 1 }), /foo/);
});

test("fallbacks: batch open fails → per-file open, then vsizip; readable errors", async () => {
  const G = mockGdal(); const orig = G.open.bind(G); let n = 0;
  G.open = async (files, oo, vfs) => { n++; if (n === 1) return { datasets: [], errors: [{ message: "batch failed", number: 1 }] }; return orig(files, oo, vfs); };
  const e = new OGC.Engine(G, { zipSync, unzipSync });
  const m = await e.load([{ name: "roads.shp", data: enc("x") }, { name: "roads.dbf", data: enc("x") }]);
  assert.deepEqual(m.datasets.map((d) => d.name), ["roads"]);
  const G2 = mockGdal(); G2.open = async () => ({ datasets: [], errors: [{ message: "nope" }] });
  const m2 = await new OGC.Engine(G2, { zipSync, unzipSync }).load([{ name: "a.kml", data: enc("x") }]);
  assert.equal(m2.datasets.length, 0);
  assert.ok(m2.skipped.some((s) => s.includes("nope")) && !m2.skipped.some((s) => s.includes("[object Object]")));
});

test("gdal3.js that opens only the FIRST file: main file is passed first", async () => {
  const G = mockGdal(); const orig = G.open.bind(G);
  G.open = async (files, oo, vfs) => orig(Array.isArray(files) ? files.slice(0, 1) : files, oo, vfs); // simulate first-file-only
  const e = new OGC.Engine(G, { zipSync, unzipSync });
  const z = zipOf({ "Road_Network/Road_Network.cpg": "UTF-8", "Road_Network/Road_Network.dbf": "x", "Road_Network/Road_Network.shp": "x", "Road_Network/Road_Network.shx": "x", "Road_Network/Road_Network.shp.xml": "<x/>" });
  const m = await e.load([{ name: "Road_Network.zip", data: z }]);
  assert.deepEqual(m.datasets.map((d) => d.name), ["Road_Network"]);
  assert.equal(m.datasets[0].layers[0].geometryType, "LineString");
});

test("a hanging GDAL call becomes an error instead of freezing", async () => {
  const G = mockGdal(); G.open = () => new Promise(() => {});
  const e = new OGC.Engine(G, { zipSync, unzipSync, timeouts: { open: 50 } });
  const m = await e.load([{ name: "a.kml", data: enc("x") }]);
  assert.ok(m.skipped.some((s) => /did not respond/.test(s)), m.skipped.join("\n"));
});

test("errText for gdal3.js {no, message} objects", () => {
  assert.match(OGC.errText({ no: 0, message: "" }), /could not recognise/);
  assert.match(OGC.errText({ no: 4, message: "bad header" }), /bad header \(code 4\)/);
});

test("selfTest reports each step", async () => {
  const G = mockGdal(); G.ogrinfo = async () => ({ layers: [{}] });
  const steps = await new OGC.Engine(G, { zipSync, unzipSync }).selfTest();
  assert.ok(steps.every((s) => s.startsWith("✅")), steps.join("\n"));
});

test("zip bomb limit", async () => {
  const e = new OGC.Engine(mockGdal(), { zipSync, unzipSync, maxUnzippedBytes: 10 });
  await assert.rejects(e.load([{ name: "big.zip", data: zipOf({ "a.geojson": "x".repeat(50) }) }]), /too large/);
});

test("convert vector to SHP / GPKG / KMZ with reprojection; CSV uses MakePoint SQL", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync });
  await e.load([{ name: "roads.shp", data: enc("x") }, { name: "pts.csv", data: enc("x") }]);
  const shp = await e.convert({ format: "SHP", outCrs: "EPSG:6677" });
  assert.ok(shp.ok, JSON.stringify(shp.results));
  const keys = Object.keys(shp.zip.entries);
  for (const k of ["roads/roads.shp", "roads/roads.shx", "roads/roads.dbf", "roads/roads.prj", "pts/pts.shp", "conversion_log.txt"]) assert.ok(keys.includes(k), k + " in " + keys);
  const csvCall = G.calls.find((c) => c[0] === "ogr2ogr" && c[2].includes("-sql"));
  assert.match(csvCall[2][csvCall[2].indexOf("-sql") + 1], /MakePoint\(CAST\("Lon"/);
  assert.equal(csvCall[2][csvCall[2].indexOf("-s_srs") + 1], "EPSG:4326");
  assert.equal(csvCall[2][csvCall[2].indexOf("-t_srs") + 1], "EPSG:6677");

  const gpkg = await e.convert({ format: "GPKG", datasets: [e.datasets[0].id] });
  assert.deepEqual(Object.keys(gpkg.zip.entries).sort(), ["conversion_log.txt", "roads/roads.gpkg"]);

  const kmz = await e.convert({ format: "KMZ", datasets: [e.datasets[0].id] });
  assert.ok(Object.keys(kmz.zip.entries).includes("roads/roads.kmz"));
  assert.deepEqual(Object.keys(kmz.zip.entries["roads/roads.kmz"].entries), ["doc.kml"]);
});

test("convert: wrong kind of format reports per-dataset error but keeps others", async () => {
  const e = new OGC.Engine(mockGdal(), { zipSync, unzipSync });
  await e.load([{ name: "roads.shp", data: enc("x") }, { name: "dem.asc", data: enc("x") }]);
  const r = await e.convert({ format: "GeoJSON", rasterFormat: "NOPE" });
  assert.equal(r.results.find((x) => x.name === "roads").ok, true);
  assert.equal(r.results.find((x) => x.name === "dem").ok, false);
});

test("raster: reprojection via warp then translate; MBTiles forces 3857 & byte scaling", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync });
  await e.load([{ name: "dem.asc", data: enc("x") }]);
  const r = await e.convert({ format: "MBTiles", rasterFormat: "MBTiles" });
  assert.ok(r.ok, JSON.stringify(r.results));
  const warp = G.calls.find((c) => c[0] === "gdalwarp");
  assert.equal(warp[2][warp[2].indexOf("-t_srs") + 1], "EPSG:3857");
  const tr = G.calls.filter((c) => c[0] === "gdal_translate").pop();
  assert.ok(tr[2].includes("-scale_1"));
  assert.deepEqual(Object.keys(r.zip.entries).sort(), ["conversion_log.txt", "dem/dem.mbtiles"]); // temp warp file excluded
  const tif = await e.convert({ format: "GTiff", rasterFormat: "GTiff" }); // no CRS change → no warp, no -a_srs
  assert.ok(Object.keys(tif.zip.entries).includes("dem/dem.tif"));
});

test("previews and coordinate transform", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync });
  await e.load([{ name: "pts.csv", data: enc("x") }, { name: "dem.asc", data: enc("x") }]);
  const gj = await e.previewVector(e.datasets[0].id, "pts");
  assert.equal(gj.type, "FeatureCollection");
  const p = await e.previewRaster(e.datasets[1].id);
  assert.deepEqual(p.bounds, [141, 38, 142, 39]);
  assert.ok(p.png.length > 0);
  assert.deepEqual(await e.transform([[1, 2]], "4326", "EPSG:3857"), [[2, 4]]);
  await assert.rejects(e.transform([[1, 2]], "", "EPSG:3857"));
});

// ---------------------------------------------------------------- v6: duplicates, KML/KMZ, editing
const KMLR = require("../kml.js");
const SAMPLE_KML = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><name>Shizugawa</name>
<Folder><name>Shelters</name>
 <Placemark><name>School &amp; hill</name><description><![CDATA[<b>Evacuation</b> site]]></description>
  <ExtendedData><Data name="capacity"><value>350</value></Data><SchemaData schemaUrl="#s"><SimpleData name="code">007</SimpleData></SchemaData></ExtendedData>
  <Point><coordinates>141.4466, 38.6777,0</coordinates></Point></Placemark>
</Folder>
<Placemark><name>Route</name><LineString><coordinates>141.44,38.67,0 141.45,38.68,0</coordinates></LineString></Placemark>
<Placemark><name>Zone</name><Polygon><outerBoundaryIs><LinearRing><coordinates>0,0 0,10 10,10 10,0</coordinates></LinearRing></outerBoundaryIs>
 <innerBoundaryIs><LinearRing><coordinates>2,2 2,3 3,3 3,2 2,2</coordinates></LinearRing></innerBoundaryIs></Polygon></Placemark>
<Placemark><name>Two pts</name><MultiGeometry><Point><coordinates>1,1</coordinates></Point><Point><coordinates>2,2</coordinates></Point></MultiGeometry></Placemark>
<Placemark><name>Track</name><gx:Track><when>2026-01-01</when><gx:coord>1 2 0</gx:coord><gx:coord>3 4 0</gx:coord></gx:Track></Placemark>
</Document></kml>`;

test("KML reader: folders, CDATA, entities, ExtendedData, holes, MultiGeometry, gx:Track, split by geometry type", () => {
  const r = KMLR.kmlToGeoJSON(SAMPLE_KML);
  assert.equal(r.features.length, 5);
  const p = r.features[0];
  assert.deepEqual(p.geometry, { type: "Point", coordinates: [141.4466, 38.6777] });
  assert.equal(p.properties.name, "School & hill");
  assert.equal(p.properties.description, "<b>Evacuation</b> site");
  assert.equal(p.properties.folder, "Shelters");
  assert.equal(p.properties.capacity, 350);
  assert.equal(p.properties.code, "007"); // leading zero kept as text
  const zone = r.features.find((f) => f.properties.name === "Zone").geometry;
  assert.equal(zone.coordinates.length, 2);
  assert.deepEqual(zone.coordinates[0][0], zone.coordinates[0][4]); // ring closed
  assert.equal(r.features.find((f) => f.properties.name === "Two pts").geometry.type, "MultiPoint");
  assert.equal(r.features.find((f) => f.properties.name === "Track").geometry.type, "LineString");
  assert.deepEqual(r.groups.map((g) => g.key).sort(), ["lines", "points", "polygons"]);
  assert.throws(() => KMLR.kmlToGeoJSON("<html><body>nope</body></html>"), /Placemark/);
});

test("KML and KMZ uploads are opened via the built-in reader and shown with their own name", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync, kml: KMLR });
  const one = `<kml><Placemark><name>a</name><Point><coordinates>1,2</coordinates></Point></Placemark></kml>`;
  const m = await e.load([{ name: "pts.kml", data: enc(one) }, { name: "trip.kmz", data: zipOf({ "doc.kml": one, "files/icon.png": "x" }) }, { name: "mixed.kml", data: enc(SAMPLE_KML) }]);
  const names = m.datasets.map((d) => d.path);
  assert.ok(names.includes("pts.kml") && names.includes("trip.kmz"), names.join());
  assert.ok(names.includes("mixed.kml · points") && names.includes("mixed.kml · polygons"), names.join());
  assert.ok(m.datasets.every((d) => d.driver === "KML (built-in reader)"));
  assert.deepEqual(m.datasets.map((d) => d.name).sort(), ["mixed_lines", "mixed_points", "mixed_polygons", "pts", "trip"]);
});

test("duplicate datasets returned by gdal3.js are shown once (paths without folder too)", async () => {
  const G = mockGdal(); const orig = G.open.bind(G);
  G.open = async (files, oo, vfs) => { const r = await orig(files, oo, vfs); r.datasets = r.datasets.flatMap((d) => [{ ...d, path: d.path.split("/").pop() }, d]); return r; };
  const e = new OGC.Engine(G, { zipSync, unzipSync });
  const m = await e.load([{ name: "New_Lidar_data.tif", data: enc("x") }]);
  assert.deepEqual(m.datasets.map((d) => d.path), ["New_Lidar_data.tif"]);
  assert.equal(G.calls.filter((c) => c[0] === "open").length, 1); // no second open of an already opened file
});

test("vector editing: replace layer, CRS restored on export, undo", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync });
  await e.load([{ name: "roads.shp", data: enc("x") }]);
  const id = e.datasets[0].id;
  e.datasets[0].layers[0].crs = { code: "EPSG:6677", name: "JGD2011 IX" };
  const { geojson } = await e.editableVector(id, "roads");
  assert.ok(!G.calls.find((c) => c[0] === "ogr2ogr").at(2).includes("-limit"), "full layer, no limit");
  geojson.features[0].properties.a = 2;
  const r = await e.replaceVector(id, "roads", geojson);
  assert.equal(r.datasets[0].edited, true);
  assert.equal(r.datasets[0].canUndo, true);
  const out = await e.convert({ format: "SHP" });
  assert.ok(out.ok);
  const call = G.calls.filter((c) => c[0] === "ogr2ogr").pop();
  assert.equal(call[2][call[2].indexOf("-t_srs") + 1], "EPSG:6677");
  await e.undo(id);
  assert.equal(e.summary().datasets[0].edited, false);
  await assert.rejects(e.undo(id), /Nothing to undo/);
});

test("raster editing: nodata / crop / bands args, bad input rejected, undo", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync });
  await e.load([{ name: "dem.tif", data: enc("x") }]);
  const id = e.datasets[0].id;
  await e.editRaster(id, { type: "nodata", value: "0" });
  let tr = G.calls.filter((c) => c[0] === "gdal_translate").pop()[2];
  assert.deepEqual(tr.slice(0, 4), ["-of", "GTiff", "-a_nodata", "0"]);
  await e.editRaster(id, { type: "crop", bbox: [141, 38, 141.5, 38.5] });
  tr = G.calls.filter((c) => c[0] === "gdal_translate").pop()[2];
  assert.deepEqual(tr.slice(2), ["-projwin", "141", "38.5", "141.5", "38", "-projwin_srs", "EPSG:4326"]);
  await assert.rejects(e.editRaster(id, { type: "bands", bands: "1,2" }), /between 1 and 1/);
  await assert.rejects(e.editRaster(id, { type: "assignCrs", crs: "-oo X" }), /Invalid/);
  assert.equal(e.datasets[0].history.length, 2);
  await e.undo(id); await e.undo(id);
  assert.equal(e.summary().datasets[0].edited, false);
});

test("raster calculator: safe expression compiler", () => {
  const f = OGC.compileExpr("(B - A) / (B + A)", 2);
  assert.equal(f([1, 3]), 0.5);
  assert.equal(OGC.compileExpr("A > 10 ? 1 : 0", 1)([11]), 1);
  assert.equal(OGC.compileExpr("max(b1, 5) * 2 ^ 2", 1)([3]), 20);
  assert.equal(OGC.compileExpr("A * 1.5e2", 1)([2]), 300);
  for (const bad of ["alert(1)", "A.constructor", "this", "B", "A = 3", "`x`", "A; fetch()"]) assert.throws(() => OGC.compileExpr(bad, 1), bad);
});

test("raster calculator: ENVI round-trip computes one Float32 band and honours NoData", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync });
  await e.load([{ name: "dem.tif", data: enc("x") }]);
  const vals = new Float32Array([1, 2, -9999, 4, 5, 6, 7, 8, 9, 10, 11, 12]); // 4×3, band nodata -9999
  const origT = G.gdal_translate;
  let openedCalc = null;
  G.gdal_translate = async (ds, args, outName) => {
    if (args[1] === "ENVI") {
      G.fs.set(`/output/${outName}`, new Uint8Array(vals.buffer));
      G.fs.set(`/output/${outName}.hdr`, enc("ENVI\nsamples = 4\nlines = 3\nbands = 1\nheader offset = 0\ndata type = 4\ninterleave = bsq\nbyte order = 0\nmap info = {UTM, 1, 1, 500000, 4280000, 30, 30, 54, North,WGS-84}\n"));
      return { local: `/output/${outName}` };
    }
    return origT(ds, args, outName);
  };
  const origOpen = G.open.bind(G);
  G.open = async (files, oo, vfs) => {
    const l = Array.isArray(files) ? files : [files];
    if (l[0] && l[0].name && /\.dat$/.test(l[0].name)) {
      openedCalc = await Promise.all(l.map(async (f) => ({ name: f.name, data: f.data || new Uint8Array(await f.arrayBuffer()) })));
      return { datasets: [{ path: "/input/" + l[0].name, type: "raster", info: { size: [4, 3], bands: [{ band: 1, type: "Float32" }] } }], errors: [] }; }
    return origOpen(files, oo, vfs);
  };
  await e.editRaster(e.datasets[0].id, { type: "calc", expr: "A * 2", nodata: "-1" });
  const out = new Float32Array(openedCalc[0].data.slice().buffer);
  assert.deepEqual([...out.slice(0, 4)], [2, 4, -1, 8]);
  assert.match(new TextDecoder().decode(openedCalc[1].data), /bands = 1/);
  const last = G.calls.filter((c) => c[0] === "gdal_translate").pop()[2];
  assert.deepEqual(last, ["-of", "GTiff", "-a_nodata", "-1", "-ot", "Float32"]);
});

test("multi-layer: editing one layer splits it into its own dataset; undo merges it back", async () => {
  const G = mockGdal(); const e = new OGC.Engine(G, { zipSync, unzipSync });
  await e.load([{ name: "roads.shp", data: enc("x") }]);
  const ds = e.datasets[0];
  ds.layers.push({ ...ds.layers[0], name: "rails" });
  const r = await e.replaceVector(ds.id, "rails", { type: "FeatureCollection", features: [] });
  assert.deepEqual(r.datasets.map((d) => d.name), ["roads", "roads_rails"]);
  await e.convert({ format: "SHP", datasets: [ds.id] });
  const call = G.calls.filter((c) => c[0] === "ogr2ogr").pop();
  assert.equal(call[2].at(-1), "roads"); // only the remaining layer, by name
  await e.undo(r.id);
  assert.deepEqual(e.summary().datasets.map((d) => d.name), ["roads"]);
  assert.equal(e.datasets[0].layers.length, 2);
});

// ---------------------------------------------------------------- v7: real-world KML files
const fsT = require("fs"), pathT = require("path");
test("Google Earth KML (styles, CascadingStyle, LookAt) with spaces in the file name opens", async () => {
  const G = mockGdal(); const orig = G.open.bind(G); const names = [];
  G.open = async (files, oo, vfs) => { const l = Array.isArray(files) ? files : [files]; l.forEach((f) => names.push(f.name)); return orig(files, oo, vfs); };
  const data = new Uint8Array(fsT.readFileSync(pathT.join(__dirname, "fixture_google_earth.kml")));
  const m = await new OGC.Engine(G, { zipSync, unzipSync, kml: KMLR }).load([{ name: "Untitled KML file (1).kml", data }]);
  assert.deepEqual(m.datasets.map((d) => d.path), ["Untitled KML file (1).kml"]);
  assert.equal(m.datasets[0].layers[0].geometryType, "Point"); // mock reports Point for every GeoJSON
  assert.ok(names.every((n) => !/[ ()]/.test(n)), names.join()); // GDAL only ever sees plain names
});
test("GDAL refusing the KML GeoJSON → retried under a plain name", async () => {
  const G = mockGdal(); const orig = G.open.bind(G);
  G.open = async (files, oo, vfs) => { const l = Array.isArray(files) ? files : [files]; if (l.some((f) => !/^ogc_kml_/.test(f.name))) return { datasets: [], errors: [{ no: 0, message: "" }] }; return orig(files, oo, vfs); };
  const one = `<kml><Placemark><name>a</name><Point><coordinates>1,2</coordinates></Point></Placemark></kml>`;
  const m = await new OGC.Engine(G, { zipSync, unzipSync, kml: KMLR }).load([{ name: "My places.kml", data: enc(one) }]);
  assert.deepEqual(m.datasets.map((d) => [d.path, d.name, d.driver]), [["My places.kml", "My_places", "KML (built-in reader)"]]);
});
test("NetworkLink-only KML: follows the link when allowed, otherwise explains what to download", async () => {
  const nl = `<kml><Document><name>x</name><NetworkLink><Link><href>https://example.com/map.kml</href></Link></NetworkLink></Document></kml>`;
  const blocked = await new OGC.Engine(mockGdal(), { zipSync, unzipSync, kml: KMLR, fetch: async () => { throw new TypeError("Failed to fetch"); } }).load([{ name: "link.kml", data: enc(nl) }]);
  assert.equal(blocked.datasets.length, 0);
  assert.match(blocked.skipped.join("\n"), /only a NetworkLink.*Download KML/s);
  const target = `<kml><Placemark><Point><coordinates>1,2</coordinates></Point></Placemark></kml>`;
  const ok = await new OGC.Engine(mockGdal(), { zipSync, unzipSync, kml: KMLR, fetch: async () => ({ ok: true, arrayBuffer: async () => enc(target).buffer }) }).load([{ name: "link.kml", data: enc(nl) }]);
  assert.deepEqual(ok.datasets.map((d) => d.path), ["link.kml"]);
});
test("GDAL refuses every GeoJSON (as on the live site) → KML is handed over as a JS-written Shapefile", async () => {
  const G = mockGdal(); const orig = G.open.bind(G); const seen = [];
  G.open = async (files, oo, vfs) => { const l = Array.isArray(files) ? files : [files]; seen.push(l.map((f) => f.name)); if (l.some((f) => /\.(geo)?json$/.test(f.name))) return { datasets: [], errors: [{ no: 0, message: "" }] }; return orig(files, oo, vfs); };
  const data = new Uint8Array(fsT.readFileSync(pathT.join(__dirname, "fixture_google_earth.kml")));
  const e = new OGC.Engine(G, { zipSync, unzipSync, kml: KMLR });
  const m = await e.load([{ name: "poly.kml", data }]);
  assert.deepEqual(m.datasets.map((d) => [d.path, d.name]), [["poly.kml", "poly"]]);
  assert.match(m.datasets[0].driver, /Shapefile/);
  const shpCall = seen.find((l) => l[0].endsWith(".shp"));
  assert.deepEqual(shpCall.map((n) => n.split(".").pop()), ["shp", "shx", "dbf", "prj", "cpg"]); // main file first
  // editing also falls back to Shapefile
  const r = await e.replaceVector(m.datasets[0].id, m.datasets[0].layers[0].name, { type: "FeatureCollection", features: [{ type: "Feature", properties: { name: "x" }, geometry: { type: "Point", coordinates: [1, 2] } }] });
  assert.equal(r.datasets[0].edited, true);
});
test("Shapefile writer: headers, ring orientation, UTF-8 dbf, field names", () => {
  const SHPW = require("../shp.js");
  const { files, renamed } = SHPW.geojsonToShapefile({ type: "FeatureCollection", features: [
    { type: "Feature", properties: { name: "Untitled polygon", 名前: "日本", value: 1.5 }, geometry: { type: "Polygon", coordinates: [[[0, 0], [0, 10], [10, 10], [10, 0], [0, 0]]] } }] }, "p");
  const by = Object.fromEntries(files.map((f) => [f.name.split(".").pop(), f.data]));
  const dv = new DataView(by.shp.buffer);
  assert.equal(dv.getInt32(0, false), 9994); assert.equal(dv.getInt32(24, false) * 2, by.shp.length); assert.equal(dv.getInt32(32, true), 5);
  assert.equal(by.shx.length, 108);
  const xs = [0, 1, 2, 3, 4].map((i) => [dv.getFloat64(100 + 8 + 48 + 16 * i, true), dv.getFloat64(100 + 8 + 56 + 16 * i, true)]);
  let a = 0; for (let i = 0; i < 4; i++) a += xs[i][0] * xs[i + 1][1] - xs[i + 1][0] * xs[i][1];
  assert.ok(a < 0, "outer ring clockwise");
  assert.match(new TextDecoder().decode(by.dbf), /Untitled polygon/);
  assert.match(new TextDecoder().decode(by.dbf), /日本/);
  assert.equal(new TextDecoder().decode(by.cpg), "UTF-8");
  assert.equal(renamed["名前"], "FIELD_2");
});
