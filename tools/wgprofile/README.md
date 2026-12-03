# wgprofile: river profiles for watergaps.com

Precomputes an elevation profile for every river of the TD watersheds: the dataset's
`TD watersheds exorheic streams` and `endorheic streams` layers, 7,860 rivers, source to
mouth. The site's `profile.js` lists them (☰ Rivers) and shows a river in a tray along the
bottom of the map: its profile, a cross-section of the valley, and a sea level to raise.

The lake and pour-point tools (flood test, candidate gaps, review, link previews) are on the
`elevation_profile_lakes` branch.

## Inputs
- **The site's published layers**, the same `.fgb` files the map loads from R2: the two stream
  layers (each river appears in them twice, as identical lines: merged), and `TD reach` to count
  each river's TDs.
- **Copernicus GLO-30 DEM**, from the AWS Open Data bucket `copernicus-dem-30m` (no account). A
  surface model: forest canopy and buildings add a few metres. Tiles already on disk (the TDs'
  areas) are read at 30 m; the rest are read remotely, window by window, at about 120 m from the
  files' overviews (4-8x faster, the river bed within 2-4 m of 30 m for 95% of it). Nothing is
  downloaded whole.

## Run (macOS / Linux)
```sh
cd tools/wgprofile
python3 -m pip install -e .
wgprofile --data /path/to/data rivers               # every river; --continent NA, --ids '70598017 - 1'
wgprofile push r2:<bucket>/rivers/v1                # rclone remote; see below
```

`rivers` is safe to interrupt and run again: each profile records a hash of its inputs and is
redone only when they change. Stopping a run (Ctrl-C, `kill`) also stops its workers. One run at
a time per data folder (`<data>/wgprofile.lock`); a lock left by a run that died is taken over.
Remote reads time out and retry, so a network drop doesn't hang a worker. Workers: one per spare
core, at most one per 2 GB of memory and 6 in all (each peaks at about 0.4 GB; the reads are
network-bound). Failures go to `<data>/failures.jsonl`; the run exits with 2, so just run it again.

## Per river (`rivers.py`)
- **River bed** every 200 m (coarser for long rivers, so none has more than 3,000 points): the
  lowest ground within 90 m of the line.
- **Orientation**: source to mouth (a line drawn the other way is turned round by its elevation).
- **Cross-sections**, ±4 km in 100 m steps, at most 400 per river.
- **Summary** for the list: length, source and mouth elevation, drop, gradient, endorheic or not,
  trunk or tributary, TDs on it, and the highest ground seen (the sea-level slider's top).

## Output (`out_rivers/`, published under `rivers/v1/`)
- `manifest.json`: a few bytes, read on every visit: `{version, count}`. The version is a hash of
  every profile's contents; the page puts it on each profile's URL, so a changed profile is
  never served from a cache.
- `rivers.json`: one summary row per river (~2 MB for 7,860), loaded only when the list is
  opened (or ◀ ▶ used).
- `rivers/<slug>.json`: one profile per river (median ~145 KB), named from its id
  (`"70598017 - 1"` → `r_70598017_1.json`; the page does the same).
- `.index.json` (local, not published): what `out_rivers/` holds, so a run needn't read every
  profile. The index files always list every river with a profile, whatever a run selected:
  `--ids` or `--continent` runs, or a failed recompute, leave the others listed. Rebuilt from the
  profiles when missing; rivers no longer in the dataset are removed.

## Tests
```
pip install -e ".[test]"
pytest
```
Offline, on small synthetic terrains and layers; about 2 seconds. GitHub Actions
(`.github/workflows/tests.yml`) runs them with coverage, plus the page's unit and browser tests.

## Previewing locally
Serve the repo root (`python3 -m http.server 8770`) and open `http://127.0.0.1:8770/`. On
localhost, `profile.js` reads `tools/wgprofile/out_rivers/`; `?rivers=<url>` points it anywhere
else.

## Publishing (needs the bucket owner)
1. An R2 API token with write access to the bucket; `rclone config` → remote `r2`, type S3 / Cloudflare.
2. `wgprofile push r2:<bucket>/rivers/v1`: the profiles first, then the index files the page reads
   first (`manifest.json`, `rivers.json`), then removing what `out_rivers/` no longer has (at most
   `--max-delete`, default 100). It refuses if `out_rivers/` lists under 90% of the published
   rivers (`--allow-shrink` to override). `--dry-run` shows what it would do.

## Releasing a change to profile.js
`index.html` loads `profile.js?v=<version>` (and `wgp-core.js`): bump the version whenever they
change, or browsers can keep running the cached script.
