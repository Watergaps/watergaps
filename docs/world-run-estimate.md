# Whole-world run: compute time, data size and hosting cost (estimate)

Estimated on 2026-11-29 from a `wgprofile plan` over the whole world and from timings of the 48 profiles computed so far (California, Madagascar, central Appalachians).

## Scope

- **6,313 TDs** in the published layers; 6,311 usable. Two are skipped: the dataset gives no checkpoints to orient their reach.
- **Elevation data per TD:** Copernicus GLO-30 for 5,686; USGS 3DEP 10 m (US) for 625.

## Estimate

| | Estimate | Basis |
|---|---|---|
| **Elevation download** | **~650–800 GB** | Copernicus: 7,679 tiles ≈ 268 GB. 3DEP: 841 tiles ≈ 366 GB (`wgprofile plan`). The flood test's wider second pass adds tiles for some TDs: +27% of 3DEP tiles on the 48. |
| Download time | ~60–70 h at 25 Mbps; ~15–18 h at 100 Mbps | Resumable; can run over several nights |
| Local disk | ~0.65–0.8 TB | The downloaded tiles |
| **Compute** | **~7–12 h** on 6 cores (a recent MacBook) | 14 s per Copernicus TD, 33 s per 3DEP TD, plus 53 s / 114 s for each TD whose flood test needs the wider window. That was 15% of TDs in California and Madagascar, and 42% of all 48 (the Appalachian ridge-and-valley needs it most). |
| **Published output** | **~13–19 GB** | Profiles ~0.3 GB (~48 KB each). Terrain grids 1.3–1.9 MB each, or 4.4–5 MB for TDs with the wider window. River list ~1 MB. |
| **Hosting (R2)** | **under $0.15 a month** | See below |

The download is the bottleneck, and the US data is the worst part: 11% of the TDs account for 58% of the bytes.

## Hosting cost

On Cloudflare R2 ([pricing](https://developers.cloudflare.com/r2/pricing/), checked 2026-11-29), only storage costs anything at this scale:

- **Storage:** ~13–19 GB, plus the map's existing layers (~0.2 GB). At $0.015 per GB-month after the free 10 GB, that's **$0.05–0.14 a month**.
- **Uploads:** ~12,600 files per full push; 1 million are free each month.
- **Reads:** a visit that looks at three rivers makes about 14. With 10 million free a month, that's ~700,000 visits before reads cost anything (then ~$0.50 per 100,000 visits).
- **Downloads to visitors:** free.

The site itself stays on Cloudflare Pages' free plan. The map reads from R2's public `r2.dev` address, which is rate-limited and meant for development. A custom domain (e.g. `data.watergaps.com`) removes the limit, and Cloudflare's cache then serves repeat reads for free.

## Ways to cut the download

The download is the slowest step of a whole-world run: ~15–18 h at 100 Mbps and ~60–70 h at 25 Mbps, against ~7–12 h of compute. Cutting it is the way to speed up the whole run, and it also reduces the disk needed. It only has to happen once, because later runs reuse the downloaded tiles. On a fast connection with enough disk (or a cloud machine in AWS us-west-2, where both elevation sources are hosted), it may not be worth the extra work.

1. **Read only what's needed from the cloud files instead of whole tiles.** Both elevation sources are cloud-optimised GeoTIFFs with built-in lower-resolution overviews. The flood test only uses a 60 m grid, so it could read just that part over HTTP range requests. Expected to cut the download by roughly 5–10× (to perhaps 70–150 GB), at the cost of many small requests, which suit a reliable connection better than a flaky one. About a day of work.
2. **Use 3DEP only near the river.** Use it for the river line and bed within ~5 km, with Copernicus for the flood-test grid. Probably saves ~200 GB. Copernicus is a surface model (tree canopy counts as ground), so mixing it with the bare-earth bed would skew spill depths somewhat in forest.
3. **Skip 3DEP entirely** and use Copernicus everywhere. Saves 366 GB or more, but loses the 10 m bare-earth accuracy in the US.

## How these numbers were measured

- **Tiles:** `python -m wgprofile plan --dem auto` (no `--bbox`), plus the extra tiles logged by the second pass on the 48.
- **Compute times:** per-TD times logged by `wgprofile run` (6 workers).
- **Output sizes:** the files in `tools/wgprofile/out/`.
- **Hosting:** R2's published prices, and what `index.html` and `profile.js` request per visit.

The share of TDs needing the wider window is the least certain number; re-measure after a larger regional run.
