# Moving the profile data to the production bucket

Plan for the data the river view needs on the production bucket, around the merge of the PR
into the dataset's repository (Watergaps/watergaps#3, December 2026).

**Status (2026-12-08):** the river set is on the production bucket and checked (steps 1-5
below). Next: the PR is merged (step 6). The lakes follow after the merge (steps 7-9).

## Where things are

- **Production bucket**: `https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/`, owned by the
  dataset's author. It already serves the six map layers (`*.fgb`) and `stream_profiles.json`,
  with `Access-Control-Allow-Origin: *`. Bucket `watergapmapfiles`, rclone remote
  `watergaps-r2`. Has `rivers/v1/` (since 2026-12-08); no `lakes/v1/` yet.
- **Test bucket** (`watergaps-test`, rclone remote `watergaps-test-r2`):
  `https://pub-987a115438674a168a01b5bdf0030b09.r2.dev/`. Holds `rivers/v1/` and `lakes/v1/`;
  the staging site reads it through `<meta name="wgp-rivers">` in the staging branch's
  `index.html`.

With no settings the page reads the rivers from the production bucket's `rivers/v1/`
(`profile.js`, `R2`), and lab mode its `lakes/v1/`. Until the lakes are there, lab mode on
production finds no lake data and draws nothing of its own; `&lakes=` with the test bucket's
`lakes/v1/` address points it there meanwhile.

The river set copied is the one computed after the dataset's update of 2026-12-06/07 (its
`stream_profiles.json` now covers 5,192 of our 5,196 rivers), the same as the test bucket's.

## What goes to production

| Data | Source | Files | Size (compressed) | Used by |
|---|---|---|---|---|
| River set: `manifest.json`, `rivers.json`, `td_rivers.json`, `rivers/*.json` | `tools/wgprofile/out_rivers` | 5,199 | ~52 MB | the river view (required) |
| Lake profiles and `lakes.json`, `manifest.json` | `tools/wgprofile/out_lakes` | ~6,306 | ~116 MB | lab mode (`?lab=1`) |
| Lake terrain grids (`terrain/*.png`) | `tools/wgprofile/out_lakes/terrain` | 7,609 | 29 GB | **not copied** |

Nothing else needs moving: the sea-level shading uses the AWS elevation tiles and the place
search uses OpenStreetMap's Nominatim, both called directly by the page.

### Lab mode without the terrain

Lab mode keeps everything except the lake drawn on the map:

- the flood band and the discovered pour points (numbered diamonds) on the profile, and their
  readouts: from the lake profiles;
- the river list's lab sorts (lake area, depth, volume): from `lakes.json`;
- "Water above the river": from the AWS elevation tiles, nothing of ours.

Clicking a diamond would load its terrain grid to draw the lake on the map. Without the
terrain, that request fails and the info box says so (see the code changes below).

## Code changes

1. **Lab mode reads the site's own bucket.** Lab mode used to fall back to the test bucket,
   hard-wired in `labBases()`. It now looks in `lakes/v1/` beside the rivers (`R2`), the same
   rule as the rivers; `?lakes=<url>` and `<meta name="wgp-lakes">` still override it. *(done)*
2. **The staging site points lab mode at the test bucket.** Add
   `<meta name="wgp-lakes" content="https://pub-987a115438674a168a01b5bdf0030b09.r2.dev/lakes/v1/">`
   to the staging branch's `index.html`, beside its `wgp-rivers` tag. Otherwise staging's lab
   mode would look in the production bucket. *(done)*
3. **A plain message when a lake's terrain isn't published** (before the lake push). Today a click on a diamond shows
   "Could not load the terrain (terrain HTTP 404)". Say instead that the lake's terrain isn't
   published on this site, so the lake can't be drawn on the map.
4. **`wgprofile push --no-terrain`** (before the lake push). `push` always uploads `terrain/` when the output folder has
   one. Add a flag that skips it (no upload, no prune), for the lake push below.
5. **Docs** (with 3 and 4). Update the lab-mode paragraph in `river-profiles-notes.md` (where its data comes
   from; no lake on the map in production) and the publishing section of
   `tools/wgprofile/README.md`.

## Sequence

Before the merge: the rivers.

1. **Access to the production bucket.** *(done 2026-12-08)* The bucket's owner created a
   Cloudflare R2 API token with read and write access to the bucket; the rclone remote
   `watergaps-r2` holds it (set up by hand, the keys kept out of the repository and of any
   chat). Rolling the token later only needs `rclone config update watergaps-r2`.
2. **Code changes 1 and 2**, tested and staged. *(done)*
3. **Dry run of the rivers:** *(done)*
   `cd tools/wgprofile && python3 -m wgprofile --out out_rivers push watergaps-r2:watergapmapfiles/rivers/v1 --dry-run`.
   Only uploads: the folder was empty, so the prune step had nothing to delete.
4. **Push the rivers** (the same command without `--dry-run`). *(done 2026-12-08: 5,199 files,
   51 MB, about 5 minutes; the many small files take longer than the size suggests.)* The river
   profiles go up first and the index files last, so the set appears complete or not at all.
5. **Check the rivers:** *(done)*
   - `curl --compressed https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/rivers/v1/manifest.json`
     shows `"count":5196`; a profile is served with `Content-Encoding: gzip` and
     `Access-Control-Allow-Origin: *` (ask for gzip: a plain `curl -I` shows neither);
   - the staging site with
     `?rivers=https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/rivers/v1/` reads the production
     copy: a few rivers (with their bars and pour points), the list (5,196).

The merge.

6. **The PR is merged.** Production reads the rivers from its own bucket with no settings. Check
   watergaps.com: a river from the map, one from the list, and a link with `?river=`.

After the merge: the lakes, for lab mode.

7. **Code changes 3-5**, tested; a PR for them, or with the next one.
8. **Dry run, then push the lakes without the terrain:**
   `python3 -m wgprofile --out out_lakes push watergaps-r2:watergapmapfiles/lakes/v1 --no-terrain --dry-run`,
   then without `--dry-run`: about 116 MB in ~6,300 files, so allow 5-10 minutes.
9. **Check lab mode on production:** watergaps.com with `?lab=1`: the flood band and diamonds on
   the profile, the lab sorts in the list, and the plain message when a diamond is clicked.

Then, for each data update: push to the test bucket, check on staging, then push the same output
folder to the production bucket (lakes with `--no-terrain`).

## Optional cleanup

The test bucket's lake terrain (29 GB) is then used only by staging's lab mode. Deleting it would
leave staging in the same state as production (no lake on the map). Deleting `lakes/v1/`
entirely would turn off staging's lab mode, unless the meta tag points elsewhere.
