# 🌍 OpenGeoConvert

**Free, open-source GIS / CAD converter, viewer and editor that runs entirely in your browser.**
Upload data, look at it on a map, edit it, choose an output format and coordinate system, and download a ZIP.
Nothing is uploaded to a server – all processing happens on your computer with [GDAL](https://gdal.org) compiled to WebAssembly ([gdal3.js](https://github.com/bugra9/gdal3.js)).

**Live app:** https://vjarvis18.github.io/opengeoconvert/

Developed by **Vinod More** · GitHub [@vjarvis18](https://github.com/vjarvis18)

---

## Workflow

**1 · Upload → 2 · Review, display & edit → 3 · Options → 4 · Download**

Each step tab is clickable. Steps that need data (or a finished conversion) are greyed out until it's available.
New data can be loaded at any time: use the **⬆ Upload new data** button or drop files anywhere on the page. You don't need to refresh.

## Features

| | |
|---|---|
| **Private** | Files are processed in your browser's memory and never leave your computer |
| **Upload** | Drag & drop or pick several files, ZIP archives (every dataset inside is converted together), or load from a URL (the server must allow CORS) |
| **Auto-detect** | Layers, geometry type, feature count, fields, CRS, extent; raster size, bands, data type, NoData |
| **Review & display** | Map preview (MapLibre + OpenStreetMap) of vectors (first 5,000 features) and rasters, click a feature to see its attributes, attribute table |
| **Vector editing** | Edit attribute values; add / rename / fill / delete fields; select, move and reshape features (drag vertices, drag a midpoint to add a vertex, right-click a vertex to delete it); draw new points, lines and polygons; delete features; search; undo (Ctrl+Z) |
| **Raster editing** | Band calculator (e.g. `A * 3.28084`, `(B - A) / (B + A)`, `A > 10 ? 1 : 0`), crop to an extent or the current map view, set / remove NoData, select or reorder bands, change data type (with optional rescaling), resample, assign a CRS. Every operation can be undone |
| **KML / KMZ** | Built-in KML reader: folders, names, descriptions, ExtendedData / SchemaData, polygon holes, MultiGeometry and gx:Track. Files with mixed geometry types are split into points / lines / polygons |
| **Coordinate systems** | Searchable EPSG list (any EPSG code accepted), reproject, or *assign* a CRS when it is missing. Format-mandated CRS (KML / GeoJSON / GPX → WGS 84, tiles → Web Mercator) is applied automatically |
| **Tables → points** | CSV / XLSX / ODS with X/Y or lon/lat columns (auto-detected, selectable) |
| **Advanced** | Clip to bbox, simplify, raster resampling, custom GDAL `-lco` / `-dsco` / `-co` options, layer selection |
| **Coordinates tool** | Transform lists of coordinate pairs between any two CRS |
| **Languages** | English and मराठी (Marathi) – switch with 🌐 in the top bar |
| **Look** | Light and dark mode (🌙 / ☀️) |
| **Result** | One ZIP with a folder per dataset plus `conversion_log.txt` listing the exact GDAL commands |

## Formats

**Vector output:** ESRI Shapefile, GeoJSON, GeoJSON Sequence, KML, KMZ, GeoPackage, CSV (WKT geometry), MS Excel (XLSX), OpenDocument Spreadsheet (ODS), GML, GPX, AutoCAD DXF, Microstation DGN (v7), MapInfo TAB, MapInfo MIF/MID, SQLite / SpatiaLite, FlatGeobuf, ESRI File Geodatabase, GMT, Geospatial PDF, Mapbox Vector Tiles, PMTiles, MBTiles (vector).

**Raster output:** GeoTIFF, Cloud Optimized GeoTIFF, GeoPackage, MBTiles, KML Super-Overlay (KMZ), JPEG, PNG, WebP, Arc/Info ASCII Grid, ASCII Gridded XYZ, ESRI .hdr (EHdr), ENVI, ERMapper .ers, Surfer 7 Binary Grid, Erdas Imagine (.img), SAGA Grid, Idrisi Raster, Geospatial PDF.

**Input:** every driver in the bundled GDAL build, plus the built-in KML/KMZ reader. The **Formats** tab in the app lists them all.

## Use it

Open https://vjarvis18.github.io/opengeoconvert/ in a recent Chrome, Edge, Firefox or Safari.
On the first visit the GDAL engine (≈ 30 MB) is downloaded once; after that your browser caches it.

**Tips**
- For a Shapefile, upload all its parts together (`.shp .shx .dbf .prj …`) or a ZIP that contains them.
- A KML exported from Google My Maps with "Keep data up to date with network link KML" ticked contains only a link and no data. Download the KML again **with that option unticked**.
- Edited vector layers are written back in their original coordinate system unless you choose another one in step 3.
- After a new version is deployed, press **Ctrl + F5** once to load the latest files.

## Publish your own copy (GitHub Pages)

If you find this tool useful, please consider giving the repository a ⭐ **Star** before deploying your own copy!

1. **Fork** this repository to your GitHub account (click the **Fork** button at the top right so your version stays linked to upstream updates).
2. Go to **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. Push to `main`, or run the *Deploy browser edition to GitHub Pages* workflow by hand.
   The workflow runs the tests, copies `gdal3.js` and `fflate` into `web/vendor/` (same origin, so GDAL can run in a Web Worker) and publishes `web/`.
4. Open `https://<your-user>.github.io/<repo-name>/`.


## Run locally

```bash
cd web
python3 -m http.server 8080
# open http://localhost:8080
```

Without `web/vendor/`, the page loads gdal3.js from the jsDelivr CDN and runs it on the main thread.

## Tests

```bash
node --test web/tests/engine.test.js
```

The tests use a mocked gdal3.js and cover format and CRS handling, archive unpacking, duplicate detection, the KML reader, the Shapefile writer, conversion, editing and the raster calculator.

## Project layout

```
web/
  index.html      page structure
  styles.css      styles (light / dark)
  app.js          UI: upload, steps, map, conversion
  editor.js       vector and raster editor
  engine.js       wrapper around gdal3.js (inspect, preview, convert, edit)
  kml.js          built-in KML / KMZ reader
  shp.js          GeoJSON → Shapefile writer (hands data to GDAL in a format it opens reliably)
  i18n.js         translations (English, Marathi)
  tests/          engine tests (node --test)
.github/workflows/pages.yml   builds and deploys web/ to GitHub Pages
.github/workflows/ci.yml      syntax check + tests on every push / pull request
docs/workflow.txt             workflow diagram
```

**Add a language:** copy the `en` block in `web/i18n.js`, translate the values, and add an `<option>` to the language selector in `index.html`.

## Troubleshooting

- **The engine doesn't load:** reload the page. You can force an engine mode with `?engine=worker`, `?engine=main` or `?engine=cdn`.
- **A file won't open:** go to **About → Run engine self-test** and check which step fails. The error popup also lists the reason for each file.

## Limits

- File size is limited by browser memory (WebAssembly ≈ 2 GB). Files up to a few hundred MB usually work.
- The browser build has no DWG, Parquet, netCDF/HDF or JPEG 2000 support – convert those with desktop GDAL or QGIS first.
- Loading from a URL only works if the remote server sends CORS headers.
- KML styles (colours, icons), overlays and network links are not imported.
- The raster calculator produces a single band.

## License

MIT. The app loads gdal3.js (GDAL + PROJ + GEOS, LGPL-2.1) unmodified as a separate file; its licence is copied to `web/vendor/gdal3/`. Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors.
