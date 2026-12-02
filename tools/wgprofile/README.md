# wgprofile: elevation profiles for watergaps.com

Precomputes an elevation profile for each transverse drainage (TD). The site's
`profile.js` shows it from the map popup ("📈 Elevation profile").

Each profile shows:
- the river bed along the TD reach (60 km upstream to 40 km downstream of the pour point);
- the flood test: at each km, how high water would rise behind a plug in the river before it found a way around (spill depth), and the area of the lake behind it;
- basin outlets (wide, shallow lakes behind the plug) as candidate pour points, and the lake on the map;
- a cross-section at any point.

Earlier algorithms (v1 cross-lines with side heights, v2 circular point buffers after Lee 2026) are in git at tag `algos-v1-v2-v3`.

## Inputs
- **The site's published layers**, the same `.fgb` files the map loads from R2. The river line for each TD is its `TD reach` geometry. The pour point and checkpoints (`SGMT_INDEX`) orient it.
- **Copernicus GLO-30 DEM**: 30 m, global, from the AWS Open Data bucket `copernicus-dem-30m`. No account needed. It is a surface model, so forest canopy and buildings add a few metres.

## Run (macOS / Linux; Windows instructions to come)
```sh
cd tools/wgprofile
python3 -m pip install -e .            # or: uv run wgprofile ...
wgprofile plan --bbox=-123.5,36.5,-120.5,39.5   # how many TDs / tiles / GB
wgprofile run  --bbox=-123.5,36.5,-120.5,39.5   # do it (omit --bbox for the whole world)
wgprofile status
wgprofile push r2:<bucket>/profiles/v1           # rclone remote; see below
```

`run` is safe to interrupt (Ctrl-C, sleep, crash, power cut) and to run again. It picks up where it stopped:
- **DEM tiles** download to `data/dem/*.part`, resume with HTTP Range after a drop, and are checked against S3's MD5 before being kept.
- **Profiles** are written atomically. Each records a hash of its inputs and is recomputed only when its inputs change.
- **Failures** go to `data/failures.jsonl`. `run` exits with code 2 if anything failed, so just run it again.
- **Sleep:** the computer is kept awake while `run` works (`caffeinate` on macOS, `SetThreadExecutionState` on Windows).
- **Network outages:** tile downloads that keep failing are retried with growing waits for about 48 minutes before the run moves on; each request also retries on its own.
- **One run at a time:** `run` holds `<data>/wgprofile.lock`. A second run on the same data refuses to start; a lock left by a run that died is taken over.
- **Permanent errors** (no DEM data along the river, e.g. where Copernicus withholds Armenia and Azerbaijan) are not retried until the TD's inputs change and don't make `run` exit with 2. `status` lists errors by kind, permanent and to retry, and the wider-window and large-lake passes.
- **Workers:** by default one per spare core, but at most one per 3 GB of memory; a worker that dies (out of memory) only costs its own TD.

Options:
- `--data DIR` puts the cache (DEM tiles, state) somewhere else, e.g. an external SSD.
- `--out DIR` sets where the publishable files go.
- `--refresh` re-downloads the layers after the dataset changes.
- `--site URL --public-url URL`: the map's address and where `out/` is published, for link previews. Give them once; they are remembered in `out/og.json`. Without them the preview step is skipped.

After the profiles, every `run` rebuilds `lakes.json` and draws link previews for rivers whose profile is newer than their image (`python3 -m wgprofile.ogimage [--force]` does just this step).

## Tests
```
pip install -e ".[test]"
pytest
```
They use small synthetic terrains (no downloads) and take about a second. GitHub Actions (`.github/workflows/tests.yml`) runs them, plus a syntax check of `profile.js`, on every push and pull request.

## Output (`out/`, published to R2 under `profiles/v1/`)
- `manifest.json`: `{TD_INDEX_NO: {f: <file stem>, h: <hash>}}`. The page shows the button only for listed TDs.
- `profiles/<slug>.json`: one per TD, about 40–80 KB.
- `lakes.json`: each river's top candidate lakes and published pour point (area, depth, volume, quality flags), for the river list's lake sorts.
- `og/<slug>.jpg`: a 1200×630 link-preview image per river (map with the lake behind the #1 prediction, over the profile), about 150 KB.
- `r/<slug>.html`: a share page per river with that image in its `og:` tags; it sends people on to the map with the link's parameters (link-preview crawlers stay to read the tags). `og.json` lists them, and Copy link on the page hands them out.

## Previewing locally
Serve the repo root (`python3 -m http.server 8770`) and open `http://127.0.0.1:8770/`. On localhost, `profile.js` reads profiles from `tools/wgprofile/out/` instead of R2. Add `?profiles=<url>` to point it anywhere else.

## Publishing (needs the bucket owner)
1. Create an R2 API token with write access to the bucket.
2. `rclone config` → new remote `r2`, type S3 / Cloudflare.
3. Run `wgprofile push r2:<bucket>/profiles/v1`. The bucket's CORS must allow GET from watergaps.com; it already does for the `.fgb` layers. `push` uploads in three steps: the data (profiles, terrain, previews), then the index files the page reads first (`manifest.json`, `rivers.json`, `lakes.json`, `og.json`), then removes what `out/` no longer has. That order keeps browsers from caching an old profile under a new version. `out/debug/` and `.state/` stay local. Add `--dry-run` to see what it would do.

## Releasing a change to profile.js
`index.html` loads `profile.js?v=<version>`. Bump that version whenever `profile.js` changes. Static hosts let browsers cache the file (GitHub Pages: 10 minutes), so without a new version, visitors can keep running the old script.
