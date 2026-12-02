# Elevation profiles: feature notes

*As of 2026-11-28. Branch `elevation-profile`, not yet pushed.*

## Summary

Each transverse drainage (TD) on watergaps.com can show an elevation profile:
- the river bed;
- the flood test: how high water would rise behind a plug at each point before it found a way around, and the lake it would make;
- candidate pour points (basin outlets), with buttons to record which one is right.

Earlier algorithms (v1 cross-lines, v2 circular point buffers) were removed; they are in git at tag `algos-v1-v2-v3`.

The pipeline works end to end on a MacBook for the 13 TDs around San Francisco. Windows support, the global run and publishing to R2 are not done yet.

- **On the map:** a "📈 Elevation profile" button in the TD popup opens a drawer under the map.
- **Deep links:** a "🔗 Copy link" button in every TD popup copies a `?td=<TD_INDEX_NO>` link. The link centres the map on that TD's pour point and opens its popup, plus its profile when there is one. The map had no deep links before.
- **Behind it:** a batch tool, `tools/wgprofile`, precomputes one JSON file per TD. The files are published to the existing R2 bucket, so the site stays static: no database, no server code.

## How it works

### Inputs
| Input | Source | Notes |
|---|---|---|
| TD reach, pour points, checkpoints | the `.fgb` layers the map already loads from R2 | joined on `TD_INDEX_NO` (6,313 TDs, 1:1) |
| Elevation, US | USGS 3DEP 1/3 arc-second, ~10 m bare earth | 1°×1° tiles from the public `prd-tnm` S3 bucket, ~460 MB each |
| Elevation, elsewhere | Copernicus GLO-30, 30 m | 1°×1° tiles from the public `copernicus-dem-30m` S3 bucket, ~35 MB each. A surface model: tree canopy and buildings count as ground |
| River names | OpenStreetMap (Overpass) | only when the TD data has no `RIVER_NAME` |

`--dem auto` (the default) uses 3DEP wherever it covers a TD's corridor and Copernicus elsewhere.

### River line
1. **Start from the TD reach line.** It is the whole stream the TD sits on, sometimes thousands of km long.
2. **Orient it.** Checkpoint numbering (`SGMT_INDEX`) increases downstream, which gives the flow direction.
3. **Clip it** to 60 km upstream and 40 km downstream of the pour point.
4. **Trace it along the valley floor** (`refine.py`). HydroSHEDS lines are ~450 m staircases that cut across meanders, so the line is redrawn on the DEM:
   - search a band within 1.5 km of the original line, on a 10 m grid with 3DEP and 30 m with Copernicus;
   - each step costs its length, multiplied up by the ground's height above the local valley floor (lowest ground within 450 m) and by distance from the original line beyond 300 m;
   - the cheapest route from the top of the line to the bottom (Dijkstra) is the river. A shortest path cannot loop, a short bump such as trees or a bridge costs little, and a detour over a ridge or into the next valley costs a lot.
   - It replaced a row-by-row snap across the original line, which looped where the line turned sharply and could jump into a lower valley next door.
   - **Sill check and retrace.** A river never flows uphill. If the ground along the traced line rises more than 10 m above the lowest ground upstream of it, the trace may have left the river. Example: Amguema (TD 80061063 - 1 - 16), where the river loops 3 km north round a plateau, beyond the 1.5 km band. The trace instead cut across through a side channel over a 25 m sill. The #1 prediction sat on that sill, and its lake showed as open because the water went round it.
     - Such a river is traced again: 4 km either side, free to stray 1.5 km from the line, and with climbing costed (each metre the route climbs counts as 300 m more length).
     - The retrace is kept only if it halves the sill or brings it under 10 m. Trees and gorges narrower than the DEM's cells also read as sills, and on an alluvial fan neither route means much.
     - Of 6,287 profiles, about 2,100 had a sill over 10 m and 313 were retraced; Amguema's sill went from 25 to 8 m. `trace` in each profile records the sill and whether it was retraced.
5. **Fill 3DEP's gaps.** 3DEP stops at the US border. A 3DEP river with land that has no 3DEP data is recomputed with Copernicus filling those cells; the sea, which Copernicus records as 0 m, stays sea. Of North America's 622 3DEP rivers, 55 needed it: 44 had gaps, and 11 were otherwise failing with "no DEM data". `dem_gaps` and `dem_fill` in each profile record it.
6. **Re-place the points.** The pour point and checkpoints are projected onto the traced line.

### Profile (per TD)
- **Stations** every 200 m along the traced line.
- **River bed:** the lowest ground within 30 m (3DEP) or 60 m (Copernicus) of the line. A running minimum downstream then removes bridge decks and other spikes.
- **Cross-sections** ±4 km, perpendicular to a smoothed valley axis, every 1 km plus one at the pour point.
- **Flood test** every 1 km (`spill.py`): plug the valley with a disc (0.5–3 km radius) and find the lowest water level at which the river upstream connects to the river downstream around the plug, on a 60 m grid within 30 km. Spill depth = that level minus the river bed. The lake area just below the spill level is saved too, and the grid is written as a 16-bit terrain PNG so the page can draw the lake.
- **Wider search window, only where needed:** the flood test also records whether each lake touched the edge of its 30 km search window. Such a lake may be bigger than measured, and the water might find a lower way around outside the window. When a lake at the river's auto plug size (see the front end) reaches the edge with spill ≥ 20 m, the river gets a second pass with a 60 km window (same 60 m grid). The run fetches the extra DEM tiles for those rivers first; if that fails, the 30 km profile stays and the second pass is retried next run.
- **Very large lakes (`biglake.py`, third pass):** for the river's top three basin outlets (ranked as on the page) whose lake still reaches the edge of the 60 km window, the window keeps growing (±90 km up to ±600 km) on a coarser grid (90 m up to a few hundred m, at most 4,000 cells a side) until the lake just below the spill level is bounded. Same rule as the flood test, except that water reaching the sea has also escaped. Elevation comes from Copernicus GLO-30 overviews (a few MB per tile, cached under `data/dem_lowres`), also in the US. If a coarser grid lets the water straight around the plug (cells too big for the plug), the last window's result is kept. The page uses this grid (`terrain/<slug>_big.png`, about 5–10 MB) for those outlets at the auto plug size, with the water-level slider; other plug sizes keep the 60 km result. Examples: the Potomac at Harpers Ferry spills over the Cumberland Valley divide near Shippensburg into the Susquehanna (+131 m, 3,544 km², 132 km³; 15 s); Lake Tanganyika's outlet, the Lukuga, holds +55 m (35,698 km², 1,659 km³; 93 s, ±350 km at 210 m).

### Front end (`profile.js`)
- **Hooks:** two lines in `index.html` (a script tag and one call in `renderFeaturePopup`). No libraries; vanilla JS + SVG.
- **Profile chart:** river bed, spill level, basin outlets (orange) with the predicted pour point and other outlets as diamonds, the dataset's checkpoints as dots, and the pour point. Strips below show spill depth and lake area.
- **Basin outlet** rule: spill ≥ 20 m, lake ≥ 3 km², lake area per metre of spill ≥ 0.10 km²/m (all adjustable). "High spill" mode flags any high-spill stretch instead.
- **Lake:** clicking the chart plugs the river there and draws the lake behind the plug on the map, with a water-level slider.
- **Candidate pour points:** the top 3 outlets by spill × lake area, numbered on the map, with Lake and Pick buttons. Picks are kept in the browser and downloaded as JSON.
- **Map:** the pour point, candidates and pick sit on their own layer above the river and lake, with a halo ring so they stay visible when zoomed out.
- **Hover:** a tooltip, a cross-section that follows the cursor, and a dot plus cross-line on the map.
- **Toggles:** m / ft.
- **Zoom:** drag on the chart to zoom in, double-click to reset.
- **Data location:** reads `profiles/v1/manifest.json` and `profiles/v1/profiles/<slug>.json` from R2. On localhost it reads `tools/wgprofile/out/` instead; `?profiles=<url>` overrides.

## Pipeline and reliability

```sh
cd tools/wgprofile
wgprofile plan --bbox=-123.5,36.5,-120.5,39.5   # TDs, tiles, GB, hours
wgprofile run  --bbox=-123.5,36.5,-120.5,39.5   # omit --bbox for the world
wgprofile status
wgprofile push r2:<bucket>/profiles/v1           # rclone; needs an R2 token
```

`run` is safe to interrupt (Ctrl-C, sleep, crash) and to run again. It picks up where it stopped.
- **Downloads:** stream to `.part`, resume with HTTP Range, and are verified before being kept. Copernicus tiles are checked against S3's MD5; 3DEP tiles by size plus a test read.
- **Writes:** atomic, so a crash never leaves a half-written file.
- **Recomputes:** each profile records a hash of its inputs and is recomputed only when they change.
- **Failures:** logged to `data/failures.jsonl`, never stopping the batch. A failed recompute keeps serving the last good profile.
- **Sleep:** the computer is kept awake while `run` works (`caffeinate` on macOS; `SetThreadExecutionState` on Windows, untested).
- **Run state:** kept in `<out>/.state/` and excluded from `push`.

Tested on the Mac:
- killing a download mid-file (it resumed);
- a corrupted partial file (caught by the checksum and re-downloaded);
- killing the run mid-compute (no half-written files);
- a push to a local stand-in for R2 (`rclone check`: 0 differences).

Not yet tested: pulling the network mid-run, Windows, and a real R2 push.

## Findings so far (SF pilot, 13 TDs)

- **Line snapping was the big improvement.** The dataset's pour points now land 0–180 m from the snapped channel. The river bed matches the dataset's checkpoint elevations within a median of 2–36 m per TD.
- **3DEP vs Copernicus**, compared at matching locations on the river (2,840 stations):

  | | Copernicus minus 3DEP |
  |---|---|
  | River bed, median | +1 m |
  | River bed, 90% of stations within | 11 m |
  | River bed, worst 1% | 37 m or more |
  | Land on the sides, median | +2 m |
  | Land on the sides, 90% within | 12 m |
  | Station-to-station noise in the raw river bed | 3.1 m vs 2.2 m per 200 m |

  The two snapped lines are a median 13 m apart, but 50 m apart at the 90th percentile and up to 370 m in a few places. The 3DEP line follows more meanders, so profiles are 1–3% longer.

  3DEP is the better data and is now the default for US TDs. It doesn't change the shape of any of these 13 profiles.
- **Names:** 7 of 10 unnamed TDs got OSM names (e.g. Stony Creek, Coyote Creek, Bear River). The other 3 lookups timed out on the public OSM servers and retry on the next run.
- **Open question on Stony Creek (`Poss TD - 70617856 - 18 - 0`):** the pour point sits where the creek leaves its canyon, where the land on both sides falls away. Either the barrier is wider than our ±4 km cross-lines, or the pour point is defined differently than "the barrier crest". On the Salinas, the pour point matched our barrier crest.

## Issue: checkpoint and pour-point elevations read high where HydroSHEDS cuts across bends

The dataset's checkpoints and pour points sit on vertices of the HydroSHEDS reach line. Where that line cuts across a meander, a point lands on the valley wall instead of in the river. The `ELEVATION` read there measures the hillside.

Example: on Stony Creek, an upstream checkpoint near Blue Slides Ridge sits on the hillside. Three independent sources put the channel elsewhere: the OSM creek, the topo map's contours, and our snapped line.

Across all 120 checkpoints and pour points in the SF pilot, the further a point is from the snapped channel, the higher its elevation reads above our river bed (3DEP):

| Distance from the channel | Points | Dataset `ELEVATION` minus our river bed (median) |
|---|---|---|
| 0–50 m | 51 | +7 m |
| 50–100 m | 32 | +18 m |
| 100–200 m | 28 | +31 m |
| over 200 m | 9 | +5 m (mostly in flat valleys and reservoirs, where offset costs little height) |

- **Effect on the dataset:** checkpoint and pour-point elevations are biased high, typically 10–30 m, wherever the reach line is off-channel. Any analysis that compares heights between checkpoints, or against the barrier, inherits that bias.
- **Effect on the profiles:** none. They use our own river bed; the dataset's checkpoints are only drawn on it as dots.
- **Possible fix:** the pipeline could output a CSV with, for each checkpoint and pour point:
  - its position moved onto the snapped channel;
  - its elevation re-read from 3DEP or Copernicus at that position;
  - a flag where it sat more than 100 m off the channel.

  Not built yet.

## What the dataset holds, and the unnumbered visual reaches

Counted from the published layers (`pour points into the td.fgb`, `TD reach.fgb`) on 2026-12-01:

| Kind | Count | ID form | Has a pour point and checkpoints | Profile |
|---|---|---|---|---|
| TDs found by the REM algorithm, then checked visually | 3,947 | `30069252 - 11 - 58 - Poss TD` | yes (10 km checkpoint spacing) | yes |
| TDs found visually on contour maps (`CONTOUR_VIEW` holds the contour interval; `ID_METHOD` is blank) | 2,366 | `Poss TD - 11271812 - 1 - 1` | yes (5 km spacing) | yes |
| **All TDs** | **6,313** | | | |
| Reach segments marked "Visual verification only" | 12,044 segments on 1,431 rivers | none | **no** | no |

- The 12,044 segments are drawn on the map like reaches but have no `TD_INDEX_NO`, no pour point and no checkpoints. A profile is built per TD ID, so they have none, and their info box has no profile button. What they represent (reaches checked and not kept as TDs, or parts of TD watersheds not numbered separately) is a question for the maintainer.
- 136 of the visual TDs (`Poss TD - 6…`, South America) have no `CONTINENT`, so runs made continent by continent skip them; they need a run of their own.

**Profiling the segments anyway** is possible: finding gaps needs only the river line, not a pour point. There would be no published pour point to compare against and no checkpoints for direction and extent (see the open item below). The batch would be about twice the size of the TD run.

**Effect on the page**, going from about 6,300 rivers to about 18,400:

| | Today (5,099) | With the segments (~18,400) | Effect |
|---|---|---|---|
| `manifest.json`, `rivers.json`, `lakes.json` | 2.2 MB (430 KB compressed) | ~8 MB (~1.5 MB compressed) | ~1–3 s more on a slow connection: the manifest at page load, the rest when the river list opens. Parsing stays under 0.1 s |
| River list | draws every row on each keystroke and filter change | ~18,400 rows each time | noticeable lag (half a second or more per change). Fix: draw only the rows on screen (list virtualization), worth doing once North America brings the list to ~6,300 |
| Opening a river | one profile and terrain grid, loaded on demand | same | none |
| R2 storage | ~23 GB | ~80 GB | ~$1 a month beyond the free 10 GB; downloads stay free |

If they are added, they should be marked as unnumbered visual reaches (or shown only behind a list filter, off by default), not mixed in with the TDs.

## Hosting

Profiles live in R2, not in the site, so the site stays a handful of files on Cloudflare Pages. Profiles should not go into the Pages site itself: one profile and one terrain grid per TD would crowd the Pages limit of 20,000 files per site and put gigabytes into git. On Pages, a request for a missing `profiles/v1/manifest.json` returns the HTML page; `profile.js` treats that as "not here" and falls back to R2.

Compute time, download and output sizes, and the monthly R2 cost for a whole-world run are in [world-run-estimate.md](world-run-estimate.md).

**Link previews carry two addresses**: where a share page sends people (the map) and where its image is published. They are not in the code: the first run that writes previews is given them (`--site https://watergaps.com/ --public-url <the bucket's public URL>/profiles/v1/`), and later runs reuse them from `out/og.json`. An `out/` used for a test site keeps the test site's addresses, so give the production ones on the first production run; changing them redraws every page. `push` prints both before uploading. A share page opened on a local server (localhost) opens the local map instead.

## Suggestion (separate from this feature): faster map loading

The red TD lines take about 8 s to appear on both watergaps.com (8.3 s) and the staging copy (7.9 s). This feature doesn't cause it; it comes from how `index.html` loads its layers:

- **Whole files:** `loadR2Layer` downloads each FlatGeobuf file in full before drawing it. That's about 175 MB for the six layers, including 85 MB for `TD watersheds exorheic streams.fgb`.
- **No caching:** every layer URL gets `?v=<current time>` (`"?v=" + Date.now()`). The browser can never reuse a copy, so every visit downloads all 175 MB again.

Two possible changes, best offered as their own pull request:

1. **Easy: cache between visits.** Replace `Date.now()` with a data version that changes only when new layers are uploaded, e.g. `?v=2026-11-27`. Repeat visits then load the layers from the browser cache in about a second. First visits are unchanged. The cost is remembering to bump the version with each data upload.
2. **Bigger: load only what's in view.** FlatGeobuf files carry a spatial index. With a bounding-box loader (the `flatgeobuf` library's `deserialize(url, rect)` and OpenLayers' `bbox` loading strategy), the map fetches just the features in the current view through HTTP range requests. R2 already supports these: it answered our range requests with `206 Partial Content`. First visits and slow connections would benefit most. The trade-off is a moderate rewrite of `loadR2Layer`, and the zoomed-out world view would still need either a simplified overview layer or a minimum zoom for detailed layers.

## Open items

- [x] "Zoom out" button on the profile chart
- [x] m/km threshold slider for the orange "rising downstream" shading
- [x] "🔗 Copy link" button in the TD popup; `?td=` opens any TD (popup, plus its profile when there is one)
- [ ] OSM waterway geometry as the river line where it matches the reach (half-written in `osm.py`, not wired in). It would mainly improve the km axis, not elevations.
- [ ] Store the snapped line at full resolution for the map (it's drawn from the 200 m stations today)
- [ ] Corrected checkpoint elevations CSV (see the issue above)
- [ ] Test ±8 km cross-lines on Stony Creek
- [ ] Windowed DEM reads, or an SSD, before the global run
- [ ] Windows: install via `uv`, a dry run, and a runbook for the maintainer
- [ ] Deferred: profiles for the 12,044 "Visual verification only" (dashed) reaches. They have no `TD_INDEX_NO`, no pour point and no checkpoints, and 6,078 have no `STREAM_INDEX_NO` either, so they need a stable ID (ideally added to the dataset). Lines appear to be drawn in the direction of flow (1,487 of 1,487 solid TDs checked), so orientation is solvable. Median length is 22 km, so they likely need extending along the dataset's stream layers. Page performance and storage at that size: see "What the dataset holds" above; virtualize the river list first.
- [ ] A run for the 136 visual TDs with no `CONTINENT`
- [ ] Virtualize the river list (draw only visible rows)
- [ ] Offer the map-loading suggestion above as a separate pull request
- [ ] Questions for the maintainer:
  - Hosting: watergaps.com is served by Netlify today (its DNS is already on Cloudflare). Is the site moving to Cloudflare Pages, and will Pages deploy from `main`?
  - Can the R2 bucket get a custom domain (e.g. `data.watergaps.com`)? The `r2.dev` URL is rate-limited and meant for development.
  - Can an R2 write token be created for `push`?
  - How is the pour point defined (barrier crest vs canyon entry/exit)?
  - Should profiles follow the dataset's `MAIN_RIV` trunk where it differs from OSM? On the Salinas the dataset's trunk follows a different upstream branch.
  - Is the elevation bias above worth correcting in the dataset?
  - What are the 12,044 "Visual verification only" reach segments (no TD ID or pour point): reaches checked and not kept as TDs, or parts of TD watersheds? Are they worth profiling?
