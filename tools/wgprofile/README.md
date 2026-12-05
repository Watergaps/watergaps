# wgprofile: river profiles for watergaps.com

Precomputes an elevation profile for every river of the TD watersheds that crosses at least
one TD: from the dataset's `TD watersheds exorheic streams` and `endorheic streams` layers
(7,860 rivers), the 5,196 with a TD on them, source to mouth. Rivers without a TD are left out
so the list steps from TD to TD. The site's `profile.js` lists them (☰ Rivers) and shows a river in a tray along the
bottom of the map: its profile and a sea level to raise.

Optionally (`--lakes`) also the lake pass: the flood test of the earlier per-TD pipeline around
each TD's pour point, and the pour points it discovers, for the page's hidden lab view (see
"The lake pass" below). The review workflow and link previews of that pipeline stay on the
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
- **USGS 3DEP 1/3 arc-second** (~10 m, bare earth) where it covers a whole river (the US):
  `<data>/dem3dep/`, with its tile listing `tiles.txt` (made by the lake pass; without it, every
  river uses Copernicus). Gaps beyond the border are filled from Copernicus.

## Run (macOS / Linux)
```sh
cd tools/wgprofile
python3 -m pip install -e .
wgprofile --data /path/to/data rivers               # every river with a TD; --continent NA, --ids '70598017 - 1'
wgprofile push r2:<bucket>/rivers/v1                # rclone remote; see below
```

The data folder (DEM tiles, layers, run state): `--data`, else `$WGPROFILE_DATA`, else
`tools/wgprofile/data`. The full tile store is hundreds of GB, usually on an external drive:
set `WGPROFILE_DATA` in your shell profile. A run stops if the folder it was given doesn't
exist (a drive not mounted), and before computing it logs how many of the Copernicus tiles it
needs are on disk and how many it will read from AWS (with a warning when most aren't on disk).

`rivers` is safe to interrupt and run again: each profile records a hash of its inputs, the
settings and `rivers.CODE_REV` (bump it when a change to `compute()` changes its results), and is
redone only when one of them changes. `--force` redoes everything; `--refresh-layers` downloads
the dataset's layers again (otherwise the cached copies are used). Stopping a run (Ctrl-C, `kill`) also stops its workers. One run at
a time per data folder (`<data>/wgprofile.lock`); a lock left by a run that died is taken over.
Remote reads time out and retry, so a network drop doesn't hang a worker, and a river whose read
still fails on the network is tried twice more (after 15 s and 60 s). Workers: one per spare
core, at most one per 2 GB of memory and 6 in all (each peaks at about 0.4 GB; the reads are
network-bound). Failures go to `<data>/failures.jsonl`; the run exits with 2, so just run it again.

## Per river (`rivers.py`)
- **Line, traced along the valley floor**: the dataset's line is HydroSHEDS, a ~450 m staircase
  that cuts across meanders, so a profile drawn along it climbed valley walls and seemed to run
  uphill. The line is traced as the lake pass traces its windows (`refine.route_river`: the
  cheapest route along the valley floor on a 30 m grid within 1.5 km of the dataset's line,
  retraced 4 km wide where it climbs a sill), in 30 km pieces, on 3DEP where it covers the river,
  else Copernicus. The San Juan (Colorado, 578 km): the bed's total climb went from 6,260 m to
  117 m. A traced river is a few % longer or shorter than the dataset's line.
- **Gorges narrower than the DEM** (`refine.breach_river`): a slot a few metres wide reads as a
  wall across the valley (radar sees the rim, not the floor), so a sill is left that no route
  avoids. Where the water upstream can't reach the lower ground beyond within 4 km of the line,
  the cheapest cut through is made (least ground removed: a short tall plug before a long
  divide), if its wall (ground over 30 m above the water) is at most 1.5 km, and the river traced
  again; the cut is kept only if the sill drops. The profile bridges the bed across each cut
  (`plugs: [[from km, to km, metres cut]]`). The Shur tributary (20834656 - 3) now runs north
  through its slot instead of over a 286 m divide. About 3x the time on a river with sills.
- **Where the dataset's line falls on the traced one** (`line_src`, the dataset's line every km
  with the traced km of each point): the TDs and segments, given along the dataset's line, are
  placed by location (`tds.py`; segments get `seg_edges`).
- **River bed** every 200 m (coarser for long rivers, so none has more than 3,000 points): the
  lowest ground within 90 m of the line. Stored raw; the page smooths it (wgp-core `smoothBed`:
  the never-rising line along its lower quarter, then a 0.5 km blur) and draws only that. The summary's source and mouth (medians of the first and last km) hardly
  change; its `top` is the raw bed's.
- **Orientation**: source to mouth (a line drawn the other way is turned round, decided from a
  few points at each end before the river is read).
- **Source and mouth**: the first / last km that has data (a river can start or end over open
  water or a tile Copernicus withholds: Armenia, Azerbaijan).
- **Summary** for the list: length, source and mouth elevation, drop, gradient, endorheic or not,
  trunk or tributary, TDs on it, and the highest point of its bed (the sea-level slider's top).

## Output (`out_rivers/`, published under `rivers/v1/`)
- `manifest.json`: a few bytes, read on every visit: `{version, count}`. The version is a hash of
  every profile's contents; the page puts it on each profile's URL, so a changed profile is
  never served from a cache.
- Each profile's `td` block (`tds.py`): its TD reaches (km range, from the `TD reach` lines
  placed on the river) with their pour points (from `pour points into the td`), and, for the
  rivers in `stream_profiles.json` (2,916 of them), each segment's relative elevation (Lee 2026:
  the average ground in a circle around the segment's point, 20 km across at 10 km spacing,
  minus the river's height there) and whether it is transverse. This needs no terrain: every
  run adds it to all profiles after computing, rewriting only those whose TDs changed, so an
  update to these files never recomputes a river.
- Each profile the dataset gives no relative elevation for (2,280 rivers, those under about
  200 km) gets our own `swath` block (`swath.py`): `{step_km: 1, d_km: 20, z: [m, …]}`, the
  average ground in a circle 20 km across around a point every km along the river, from
  Copernicus averaged to ~900 m cells (`dem_lowres/120`; open sea left out). Absolute heights,
  not relative to the bed. Checked against the dataset where it has numbers: 2.0 m median
  difference over 19,202 segments (a 40 km or 10 km circle is 16–19 m off, so 20 km is the
  diameter). Runs after the TDs on every `rivers` run, redone only where the line or the
  method changed; `wgprofile swath` runs it alone on the profiles already in `out_rivers/`.
- `rivers.json`: one summary row per river (~1.4 MB for 5,196), loaded only when the list is
  opened (or ◀ ▶ used). With each river's extent (`bb`, for "In map view"). Rows are rebuilt
  from the profiles on every run, so a new field needs no recompute.
- `td_rivers.json`: the river each TD is on (`{TD id: river id}`, ~290 KB), for the lab view's
  lake sorts (`lakes.json` is by TD, and a TD's ID doesn't always start with its river's).
- `rivers/<slug>.json`: one profile per river, named from its id (`"70598017 - 1"` →
  `r_70598017_1.json`; the page does the same). Format 2: stations evenly spaced (`station_m`,
  no distances stored), coordinates to 4 decimals (~11 m); `wgp-core.js expand()` restores the distances.
  (Profiles before the cross-section was dropped also carry `xsec`; the page ignores it.)
- `.index.json` (local, not published): what `out_rivers/` holds, so a run needn't read every
  profile. The index files always list every river with a profile, whatever a run selected:
  `--ids` or `--continent` runs, or a failed recompute, leave the others listed. Rebuilt from the
  profiles when missing; rivers no longer in the dataset are removed.

## The lake pass (`--lakes`, `lakewin.py`)
`wgprofile rivers --lakes [--lakes-out DIR]` runs, after the rivers, the flood test of the earlier
per-TD pipeline (`elevation_profile_lakes`) for every TD on the selected rivers, into `out_lakes/`
(needs Pillow: `pip install -e ".[lakes]"`). Per TD:
- **Window**: the TD's river (its whole-river profile's line) along its reach (and pour point)
  and 10 km beyond each end, at most 60 km above and 40 km below the pour point (as the earlier
  pipeline cut its reach lines), **traced along the valley floor** (`refine.py`, as the earlier
  pipeline: the dataset's HydroSHEDS line is a ~450 m staircase that cuts across meanders; the
  cheapest route on a 30 m grid within 1.5 km of it, retraced within 4 km where the trace climbs
  a sill over 10 m), then every 200 m. `river_i`: the nearest whole-river station to each point,
  where the lab view draws it; `trace`: the sill and whether it was retraced. The lab view draws
  the traced line on the map (purple). Windows under 8 km are skipped. Tracing is on a 30 m grid
  for 3DEP too (a 100 km window at 10 m would need several GB).
- **Terrain**: USGS 3DEP 10 m where it covers the whole search area (gaps filled from Copernicus),
  else Copernicus GLO-30 at 30 m, read remotely like the rivers (nothing downloaded whole). The bed
  is the lowest ground within 60 m, made to fall only (water runs downhill); cross-sections every km.
- **Flood test** (`spill.py`): every km, for plugs of 0.5-3 km radius, how high water would rise
  behind the plug before it found a way around (spill depth), and the area of the lake; on a 60 m
  grid, searching 30 km around. Pass 2: 60 km when a real lake reaches that edge. Pass 3
  (`biglake.py`): the top basin outlets whose lake still reaches the edge get a growing, coarser
  window (90-600 km), its grid saved as `terrain/<slug>_big.png`.
- **Plug size** (`auto_plug_m`): 1.5x the valley floor's half-width, from the cross-sections.

Output (`out_lakes/`, the earlier pipeline's format, so its published data reads the same way):
`profiles/<slug>.json` (`"70814357 - 18 - 15 - Poss TD"` → `70814357_18_15_poss_td`),
`terrain/<slug>.png` (elevation + 1000 m, red the high byte, green the low), `manifest.json`
(`{profiles: {TD id: {f, h}}}`), `lakes.json` (`lakes.py`: each TD's top candidates and its
published pour point, with area, depth, volume and quality flags) and `.index.json` (local).
Resumable like the rivers: a TD whose window and settings are unchanged is skipped
(`lakewin.LAKES_REV`: bump it when the results change); a TD gone from the dataset loses its files.

Time: the earlier pipeline's estimate was 7-12 hours for the world's ~6,300 TDs on 6 cores
(15-60 s per TD, more with the wider or the large-lake pass), and its output ~30 GB, nearly all
terrain grids. Workers: at most one per 3 GB of memory. Publish to the **test** bucket only:
`wgprofile --out out_lakes push r2:<test-bucket>/lakes/v1` (the terrain grids go up first,
uncompressed, and are pruned on their own, at most `--max-delete`).

## Tests
```
pip install -e ".[test]"
pytest
```
Offline, on small synthetic terrains and layers (the lake pass with a small, coarse flood test);
about 8 seconds. GitHub Actions
(`.github/workflows/tests.yml`) runs them with coverage, plus the page's unit and browser tests.

## Previewing locally
Serve the repo root (`python3 -m http.server 8770`) and open `http://127.0.0.1:8770/`. On
localhost, `profile.js` reads `tools/wgprofile/out_rivers/`; `?rivers=<url>` points it anywhere
else.

**Lab view** (hidden): add `?lab=1` (on while it is in the address: ◀ ▶ and the list keep it, Copy
link leaves it out). For each TD
on the open river, the flood test from its lake profile (a light band: the water level behind a
plug at each km; orange where it ponds into a wide basin) and the pour points it discovers (numbered
diamonds, #1 the best: spill depth x lake area). Click a diamond for its lake on the map (from the
terrain grid, at the fullest level that stays behind the plug), with its area, depth and volume;
Esc clears it. A click anywhere else on the profile within a TD's window plugs the river there (the
nearest flood-test point, every km), and the profile shows the plug and the lake behind it. Lakes:
shown / hidden (or L) hides all of it, to compare with the plain profile. Water above the river (a slider
under the sea level): water that high above the river all along it, on the profile and the map (the ground lower than it within 30 km, each spot against the nearest
point of the river, from the same AWS terrain tiles as the sea). At a TD the valleys on both
sides of the ridge fill while the ridge stays dry; in a canyon the water stays one ribbon. The
river's water line is its bed made to fall all the way from the source (Copernicus beds in
narrow canyons catch the rims, so there it can sit tens of metres high). The river list gains
lake sorts (area, depth, volume: each river's biggest lake, discovered or at the dataset's pour
point) and a filter for bounded lakes (closed all round) or unbounded ones (reaching the edge of
the area searched: their numbers are minimums, shown with ≥). Lake data, first found: `?lakes=<url>`; on localhost `tools/wgprofile/out_lakes/`,
then `tools/wgprofile/out/` (the earlier pipeline's output); `<meta name="wgp-lakes">`; the test
bucket's `lakes/v1/`, then its `profiles/v1/` (the earlier pipeline's). Profiles from the earlier
pipeline are placed on the river by position (their line was traced on its own).

## Publishing (needs the bucket owner)
1. An R2 API token with write access to the bucket; `rclone config` → remote `r2`, type S3 / Cloudflare.
2. `wgprofile push r2:<bucket>/rivers/v1`: the profiles first, then the index files the page reads
   first (`manifest.json`, `rivers.json`), then removing what `out_rivers/` no longer has (at most
   `--max-delete`, default 100). It refuses if `out_rivers/` lists under 90% of the published
   rivers (`--allow-shrink` to override). `--dry-run` shows what it would do.
   Everything is published gzip-compressed (`Content-Encoding: gzip`, which R2 serves and browsers
   undo): a local copy in `out_rivers/.gz/` is kept up to date and uploaded, so only changed files
   go up. A profile is ~3-4x smaller on the wire, the list ~5x.

## Releasing a change to profile.js
`index.html` loads `profile.js?v=<version>` (and `wgp-core.js`): bump the version whenever they
change, or browsers can keep running the cached script.
