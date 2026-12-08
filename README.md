# Global Transverse Drainages

The site behind [watergaps.com](https://watergaps.com): a map of the world's transverse
drainages (TDs), where rivers cut across ridges instead of flowing around them, from the
Global Transverse Drainage dataset (Lee 2026).

- `index.html`, `styles/`, `resources/`: the map (OpenLayers; the dataset's layers are
  FlatGeobuf files on Cloudflare R2).
- `profile.js`, `wgp-core.js`: the river list and each river's elevation profile, with a sea
  level to raise. What the page shows and why: [docs/river-profiles-notes.md](docs/river-profiles-notes.md).
- `tools/wgprofile/`: the pipeline that makes the river profiles and publishes them to R2:
  [tools/wgprofile/README.md](tools/wgprofile/README.md).
- `tests/`: the page's unit tests (`node --test tests/js/core.test.js tests/js/inline.test.js`)
  and browser tests (Playwright, `tests/e2e/`).

To preview locally, serve the repo root (`python3 -m http.server 8770`) and open
http://127.0.0.1:8770/.
