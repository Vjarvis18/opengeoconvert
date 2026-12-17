# Security notes

OpenGeoConvert is a static web page. All processing happens in the visitor's browser with GDAL compiled to
WebAssembly (gdal3.js); files are never uploaded and there is no server-side code.

* Files are read into browser memory only, inside the browser's sandbox.
* "Load from URL" is a normal browser `fetch`; it only works when the remote server allows CORS.
* Third-party code: MapLibre GL and Google Fonts load from CDNs; gdal3.js and fflate are copied into
  `web/vendor/` by the Pages workflow (or loaded from jsDelivr when running without `vendor/`). Keep their
  pinned versions up to date.

Please report vulnerabilities privately via GitHub Security Advisories.
