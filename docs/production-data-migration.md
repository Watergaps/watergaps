# Moving the profile data to the production bucket

Plan for the data the river view needs before the PR is merged into the dataset's repository
(December 2026). Nothing here has been done yet.

## Where things are

- **Production bucket**: `https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/`, owned by the
  dataset's author. It already serves the six map layers (`*.fgb`) and `stream_profiles.json`,
  with `Access-Control-Allow-Origin: *`. It has no `rivers/v1/` and no `lakes/v1/` yet.
- **Test bucket** (`watergaps-test`, rclone remote `watergaps-test-r2`):
  `https://pub-987a115438674a168a01b5bdf0030b09.r2.dev/`. Holds `rivers/v1/` and `lakes/v1/`;
  the staging site reads it through `<meta name="wgp-rivers">` in the staging branch's
  `index.html`.

With no settings the page reads the rivers from the production bucket's `rivers/v1/`
(`profile.js`, `R2`). Merged as things stand, the map would work, but the river profiles and the
river list would not load.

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

## Code changes before the copy

1. **Lab mode reads the site's own bucket.** Lab mode used to fall back to the test bucket,
   hard-wired in `labBases()`. It now looks in `lakes/v1/` beside the rivers (`R2`), the same
   rule as the rivers; `?lakes=<url>` and `<meta name="wgp-lakes">` still override it. *(done)*
2. **The staging site points lab mode at the test bucket.** Add
   `<meta name="wgp-lakes" content="https://pub-987a115438674a168a01b5bdf0030b09.r2.dev/lakes/v1/">`
   to the staging branch's `index.html`, beside its `wgp-rivers` tag. Otherwise staging's lab
   mode would look in the production bucket. *(done)*
3. **A plain message when a lake's terrain isn't published.** Today a click on a diamond shows
   "Could not load the terrain (terrain HTTP 404)". Say instead that the lake's terrain isn't
   published on this site, so the lake can't be drawn on the map.
4. **`wgprofile push --no-terrain`.** `push` always uploads `terrain/` when the output folder has
   one. Add a flag that skips it (no upload, no prune), for the lake push below.
5. **Docs.** Update the lab-mode paragraph in `river-profiles-notes.md` (where its data comes
   from; no lake on the map in production) and the publishing section of
   `tools/wgprofile/README.md`.

## Sequence

1. **Access to the production bucket.** The bucket's owner creates a Cloudflare R2 API token with
   read and write access to that bucket only, and says what the bucket is called (its public
   `r2.dev` address doesn't show the name). Add it to rclone yourself (`rclone config`, an S3
   remote with provider Cloudflare and the account's R2 endpoint), for example as
   `watergaps-r2`. The keys stay with you and rclone.
2. **Land the code changes** above, test them (unit and browser tests), and stage them.
3. **Dry run of the rivers:**
   `cd tools/wgprofile && python3 -m wgprofile --out out_rivers push watergaps-r2:<bucket>/rivers/v1 --dry-run`.
   Expect only uploads: the folder is empty, so the prune step has nothing to delete.
4. **Push the rivers** (same command without `--dry-run`): about 52 MB, a few minutes. The river
   profiles go up first and the index files last, so the set appears complete or not at all.
5. **Check the rivers:**
   - `curl --compressed https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/rivers/v1/manifest.json`
     shows `"count":5196`;
   - the staging site with
     `?rivers=https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/rivers/v1/` reads the production
     copy: open a few rivers, the list, and a river with TDs.
6. **Dry run, then push the lakes without the terrain:**
   `python3 -m wgprofile --out out_lakes push watergaps-r2:<bucket>/lakes/v1 --no-terrain --dry-run`,
   then without `--dry-run`: about 116 MB.
7. **Check lab mode against production:** the staging site with
   `?lab=1&lakes=https://pub-cd860c4a373e4093b459558baa5eb15f.r2.dev/lakes/v1/`: the flood band and
   diamonds on the profile, the lab sorts in the list, and the plain message when a diamond is
   clicked.
8. **The PR is merged.** Production reads both sets from its own bucket with no settings.
9. **Afterwards, for each data update:** push to the test bucket, check on staging, then push the
   same output folder to the production bucket (lakes with `--no-terrain`).

## Optional cleanup

The test bucket's lake terrain (29 GB) is then used only by staging's lab mode. Deleting it would
leave staging in the same state as production (no lake on the map). Deleting `lakes/v1/`
entirely would turn off staging's lab mode, unless the meta tag points elsewhere.
