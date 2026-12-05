# River profiles: notes

The public view of the map's rivers: a list of the rivers that cross a TD, and for
the one you open, its elevation profile from source to mouth and a sea level you can raise.

The lake and pour-point tools (the flood test, candidate gaps, the review workflow, link
previews) were built first and are kept on the `elevation_profile_lakes` branch. Of those, the
flood test and the pour points it discovers are back behind a hidden lab view (`?lab=1`, below)
and an optional pipeline pass (`wgprofile rivers --lakes`, see tools/wgprofile/README.md).

This file describes the page; tools/wgprofile/README.md how its data is made and published.

## What the page shows (`profile.js`, `wgp-core.js`)
- **☰ Rivers**: the 5,196 rivers with at least one TD (of the 7,860 in the TD watersheds:
  the others are left out so ◀ ▶ steps from TD to TD), in a column on the left that ends at
  the tray's top (the tray keeps the whole width). Each row: the name and ⓘ, whose tip (hover,
  or a tap) gives the length, the drop, the TDs on it, the region (continent, basin), the source
  and mouth heights, the average gradient, whether it reaches the sea or ends inland, and trunk
  or tributary. Search by name, basin or id.
  - **Where**: one switch, either **In map view (N)** (only the rivers whose extent crosses what
    the map shows) or the area menu: Everywhere, your regions, ✏ Draw a region…, or a continent.
    Choosing an area turns In map view off, and the map zooms to the area (a continent: the extent
    of its rivers). In map view follows only your own panning and zooming, not the page's moves
    (opening a river, stepping with N / P), so stepping through the list doesn't change it.
  - **Regions**: drawn on the map (double-click to finish), used straight away and saved as
    "Region 1", "Region 2"…; ✎ beside the menu edits the chosen one: rename, ✥ Reshape (drag a
    corner; drag an edge's middle to add one; Alt+click removes one), 🔗 Share (copies a link with
    its name and shape), 🗑 Delete (with Undo for a few seconds).
  - Sort longest first (the default: the rivers people know open the
  list), by most watergaps, name (named rivers first, then tributaries, then those known only by
  a number), region, drop, gradient, north to south or west to east. Your choices are kept in the
  browser. Rows are drawn only as they scroll into
  view, so the full list stays quick.
- **The tray** (a river from the list, or a click on the map; there is no info popup):
  - a click (a tap) on a TD reach or pour point opens its river on the Profile tab with that TD
    chosen: a chip in the header names it, its pour point is marked on the profile (the profile keeps the whole river; the map stays where it is).
    Several TDs under the click: a list to choose from first (only TD reaches and pour points
    are listed). Another feature (a watershed stream, a point up/downstream) opens its river if
    it has a profile, else the Details tab alone. A click on empty map leaves the tray open;
  - tabs: Profile | Details | Notes; everything opens on Profile until you choose a tab (then that
    tab, remembered). Details has the
    "Comment / Suggest correction / Report error" link (a prefilled GitHub issue) and the
    attributes of the chosen TD's reach and pour point, else of the river or the feature clicked;
  - a search that lands within 1.5 km of a TD reach opens it the same way; the place found is
    named in a short notice;
  - links carry the chosen TD (`&td=`);
  - the profile, source (left) to mouth; drag across it to zoom in (a zoom cursor and a hint
    beside the zoom buttons say so), double-click or ⤢ for the whole river, 🔍+ / 🔍− twice / half
    as close around the middle;
  - the map's own zooming and panning leave the profile alone (close up it is too coarse to
    add anything); hovering the river on the map moves the profile's crosshair and card there;
  - each river opens with the tray at its full height, so the key shows (a height you drag
    lasts while the tray stays open);
  - **two layouts, A / B**, to compare (the Layout toggle beside the key, a letter in the chart's
    corner; ⋯ on a phone; remembered, and `&ab=` in a link): **A** one chart with two y axes,
    the relative elevation as bars on the left axis and the river's elevation as a line on the
    right (as the dataset's own site draws them), the two axes' zeros on one line (the river's
    axis reaches down to sea level, so a river high above it sits in the chart's upper part); **B** two charts side by side (stacked on a
    phone, in a taller tray): the river's elevation, with the transverse segments shaded, and
    the relative elevation, their zeros at one height (side by side). One zoom and one crosshair and card for both;
  - the river's elevation: a blue line, red along each TD reach (its ID above the chart), its
    pour point a small solid red dot ("Pour point (approx.)": the dataset's pour points can be
    10 km or more off);
  - the **relative elevation**, bars per 10 km segment: the average ground in a 20 km circle
    around the river minus the river's elevation. Where the dataset has it (2,916 rivers, about
    200 km and longer), its own, red where it classifies the segment as transverse, grey where
    not. The other 2,280 rivers have none: the key says so, layout A shows only the river's
    axis, and B's second chart is empty with a note. (The pipeline's own swath line for them,
    `swath.py`, is still in the profile files, but the page doesn't draw it: computed bars in a
    third colour were too easily confused with the dataset's grey ones.);
  - a **Notes** tab: the data's quirks in plain words (HydroSHEDS lines, the elevation data,
    gorges narrower than it, the smoothed bed, negative relative elevation, approximate pour
    points, segment positions on a traced river). The same text for every river;
  - **Sea level**: a slider from today's level to a little above the highest ground along the
    river, and − / + or the ↑ / ↓ keys by 10 m (Shift: 1 m). The level you set stays as you go from river to river (the
    map, the list, ◀ ▶); closing the profile (or opening a feature without one) takes it back to
    today's level, where the next river opens (unless its link gives one). The profile shows the sea over the river; the map shades everything lower than the level.
  - ⌨ ? (or the ? key): the keys and mouse tips. Each button's tip names its key.
  - ] or N / [ or P: the next / previous river in the list (as ▶ ◀).
  - ← / →: the next pour point upstream / downstream (in the lab view, the discovered ones too,
    each flooding its lake): the profile pans to it at the same zoom, the map centres on it.
  - m / ft (miles in feet), Copy link (the river, sea level, zoom, list), the tray's height
    remembered.
- **The map's sea** is drawn in the browser from the public AWS Terrain Tiles (credited in the
  map's attribution), so it follows the slider live everywhere. It is a "bathtub": low ground
  inland (the Caspian, the Dead Sea, Death Valley) turns blue too, whether or not the sea could
  reach it. The readout's tooltip says so.

## Lab view (hidden: `?lab=1`)
On while it is in the address (◀ ▶ and the list keep it; Copy link leaves it out). Its lake data
comes from the pipeline's lake pass (`wgprofile rivers --lakes`); first found: `?lakes=<url>`; on
localhost `tools/wgprofile/out_lakes/`, then `tools/wgprofile/out/` (the earlier pipeline's
output); `<meta name="wgp-lakes">`; the test bucket's `lakes/v1/`, then its `profiles/v1/` (the
earlier pipeline's, placed on the river by position: their line was traced on its own).
- For each TD on the open river, the flood test from its lake profile (a light band: the water
  level behind a plug at each km; orange where it ponds into a wide basin) and the pour points it
  discovers (numbered diamonds, #1 the best: spill depth x lake area). Click a diamond for its
  lake on the map (from the terrain grid, at the fullest level that stays behind the plug), with
  its area, depth and volume; Esc clears it.
- A click anywhere else on the profile within a TD's window plugs the river there (the nearest
  flood-test point, every km), and the profile shows the plug and the lake behind it.
- Lakes: shown / hidden (or L) hides all of it, to compare with the plain profile.
- **Water above the river** (a slider under the sea level): the sea level's view measured from
  the river instead: water that high above the river all along it, on the profile and the map
  (the ground lower than it within 30 km, each spot against the nearest point of the river, from
  the same AWS terrain tiles as the sea). At a TD the valleys on both sides of the ridge fill
  while the ridge stays dry; in a canyon the water stays one ribbon. The river's water line is its
  bed made to fall all the way from the source (Copernicus beds in narrow canyons catch the rims,
  so there it can sit tens of metres high).
- The river list gains lake sorts (area, depth, volume: each river's biggest lake, discovered or
  at the dataset's pour point) and a filter for bounded lakes (closed all round) or unbounded
  ones (reaching the edge of the area searched: their numbers are minimums, shown with ≥).
- ← / → also step through the discovered pour points, each flooding its lake.

## Data (`tools/wgprofile`, `wgprofile rivers`)
See `tools/wgprofile/README.md`. In short: the dataset's stream lines traced along the valley
floor, USGS 3DEP 10 m where it covers the river, else Copernicus GLO-30 (30 m where the TDs are,
about 120 m elsewhere), a river bed every 200 m or so, and a summary per river.

## Links
`?river=<STREAM_INDEX_NO>` opens a river; `&sea=<m>` the sea level, `&x=<from>,<to>` the
profile zoom (km), `&list=1` the list (`&area=`, `&rg=` a drawn region's shape, `&sort=`),
`&h=` the tray's height, `&u=ft` feet, `&ab=a|b` the layout. Links from the lakes version (`?td=`) open the map
without a river.

## Changes to the page beyond the river view (for the PR)
- The description strip sits between the title box and the search / layers buttons. On screens
  narrower than 900 px there is no room for it: the description is hidden there, and the "Work in
  progress / Leave feedback" note shows under the title box (beside the zoom buttons) instead.
- The layers panel starts open on a desktop or tablet, so the map's symbols are explained (a
  click elsewhere or Esc folds it); on a phone it starts folded, as does the search box (the ≡
  and 🔍 buttons, or the / key, open them).
- Zoomed far out (coarser than 10 km a pixel, about zoom 4: where the pour-point dots grow to full
  size) only the pour points show; the
  lines and the points up/downstream of the pour points (160 MB of the 175 MB) show, and are
  downloaded, only from there in ("(zoom in to see)" beside them in the layers panel). The root
  page went from 175 MB and ~13 s to 2.7 MB and ~2 s, and panning there from ~320 to ~14 ms a frame.
- The layers are fetched without a `?v=<time>` on the URL, which made every visit download all of
  them again: the browser now checks with R2 (ETag) and reuses its copy when the file hasn't
  changed. Each layer's styles are built once instead of for every feature on every frame.
- A search from far out opens the reach's info box once the reach layer has loaded after the
  zoom in (before, it looked in the layer straight away).

## Open items
- **Gorges the elevation data doesn't resolve.** Where a gorge is narrower than Copernicus can
  see, the data shows no floor through it at all, so no trace or breach finds one and the traced
  line can cross a ridge (e.g. the Firuzabad gorge on Shur-e Dehram, 20818816 - 3: even the
  lowest ground within 500 m of OpenStreetMap's river line climbs 135 m). Each profile records its
  worst leftover climb (`trace.max_sill_m`): over 50 m on 414 rivers, over 150 m on 93. Options:
  follow OpenStreetMap's river line where it has one (fixes the map line, not the heights), and
  mark such stretches as uncertain on the profile.
- Rivers that cross the tiles Copernicus withholds (Armenia, Azerbaijan) have no elevation there:
  the Kura's "mouth" is the last point with data (595 m), not the Caspian (-28 m). Such ends
  should be marked as missing and the drop left blank.
- Link previews (images and share pages for pasted links) were removed for now; they could
  come back designed for rivers.
- A sea level below today's (other than for a river that ends below it, which starts at its
  lowest point) and a sea that floods only what is connected to the ocean were left out.
- **TODO: lake floors (GLOBathy).** Copernicus records lakes and reservoirs as flat water
  surfaces, so where a TD's river runs through one (e.g. Lake Oahe on the Missouri, behind
  Oahe Dam) the profile and the flood test see the surface, not the valley under it: the rise
  and fall of the TD is hidden, and the lab view's water level can't show it. Investigate
  GLOBathy (Khazaei et al. 2022, Scientific Data; ~30 m depth rasters for the 1.4 million
  HydroLAKES lakes and reservoirs, modelled from an estimated maximum depth, free on figshare
  and Earth Engine): subtract its depth from the lake surface to get an approximate lake floor,
  for the river bed and the lake pass's terrain. Check it against measured
  bathymetry first (US reservoir surveys; NOAA's Great Lakes). Related: 3D-LAKES / GRBD (Texas
  A&M) for reservoirs; SRTM (Feb 2000) shows the valley under reservoirs filled since.
- **TODO: plug both sides (lab).** When the river is plugged, also fill downstream of the plug
  to the same level, in a second colour: at a TD, two pools meeting only at the plug with the
  ridge between them; in a canyon (Glen Canyon), one ribbon. Mark where the water first gets
  around the plug (the pass it must cross). Reuses floodLake from a downstream seed.
