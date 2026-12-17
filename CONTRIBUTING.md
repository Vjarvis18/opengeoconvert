# Contributing

1. Fork the repository and create a feature branch.
2. Run the app locally:
   ```bash
   cd web
   python3 -m http.server 8080   # open http://localhost:8080
   ```
3. Add or extend tests in `web/tests/engine.test.js` and run `node --test web/tests/engine.test.js`.
4. Open a pull request that describes the change. CI runs a syntax check and the tests.

- **Add an output format:** extend the format list in `web/engine.js` (it appears in step 3 automatically).
- **Add a language:** copy the `en` block in `web/i18n.js`, translate the values, and add an `<option>` to the language selector in `web/index.html`.
