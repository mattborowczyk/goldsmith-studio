# Grillz designer research: review report

**Date:** 2026-11-25
**Reviewed:** the uncommitted research code in `research/grillz/` (experiment 16 and what it depends on) and `docs/HANDOFF-grillz-review.md`.
**For:** the agent that wrote experiments 12–16, and the owner.

## How to read this report

Two reviews were done independently and are kept apart here:

- **Part 1, code review.** A line-by-line read of `lib/solidSubd.mjs`, `lib/segment.mjs`, `16-solid-subd.mjs`, `lib/scanIndex.mjs` and `lib/repair.mjs`. Every finding comes from reading the code. No script was run, so each finding is a reasoned claim, not a reproduced failure.
- **Part 2, design review.** A separate reviewer read the docs and code and looked at the result pictures in `samples/out/` and the demo frames in `research/grillz/reference/`. It also ran no scripts. Its picture readings have not been cross-checked by a second reviewer.

Part 3 lists what to do, in order. Part 4 lists questions for the implementing agent.

The owner's standard for a result is shape first, numbers second:

1. The rim follows each tooth's gum line and stops just short of the gum.
2. The gum between two teeth stays uncovered.
3. Each tooth reads as its own cap.
4. The wall is thin and even.

## Summary

Experiment 16 is fast (bake and cut in 0.9–2.4 s), holds the 0.04 mm gap, and gives one connected piece. Those claims hold.

The shape claims do not hold yet:

- The rim stops a quarter to a third of the crown height short of the gum on the front teeth. Experiments 12 and 14 reached the gum line; experiment 16 does not.
- The wall is about 40% thicker than set (median 1.2 mm for 0.85 mm) and still leaves pinholes at canine tips.
- The wall tapers to a feather edge at the rim.

Two code bugs probably explain most of the thick-wall-plus-pinholes problem (findings 1 and 2). One bug in the test runner means the reported wall figures cannot show thin spots (finding 3). These three should be fixed before any other change, because every later comparison depends on them.

---

## Part 1: code review findings

Ordered by importance. "Fix" is the suggested change.

### 1. Clearance is checked against the wrong mesh

- **Where:** `research/grillz/lib/solidSubd.mjs:893` and `:966`; the unused option is declared at `:325` and `:783`.
- **What happens:** sharp cusp tips poke through the finished piece even after both clearance passes.
- **Why:** the fitting loop and the Cusp Guard call `bvh.closest(...)`, where `bvh` is the per-tooth patch cut from the 60k-triangle simplified scan. The final cut uses the full-resolution scan. The runner passes the full-scan index as `fullScanBvh` (`16-solid-subd.mjs:101`), but nothing in `solidSubd.mjs` reads it. The corridor limits at `:123-125` also remove real enamel from the patch, for example the deep palatal side of a tall canine, so the cage is never tested there.
- **Likely effect:** the two pinholes on the `ja-top` canines (genus 2 in the results table).
- **Fix:** measure clearance against `fullScanBvh` in both passes. Keep the per-tooth patch only for placing the cage.

### 2. Wall distance is under-read at cusps and edges

- **Where:** `research/grillz/lib/solidSubd.mjs:895` and `:968`.
- **What happens:** walls come out much thicker than the setting.
- **Why:** the distance is computed as the offset vector projected onto the nearest triangle's normal. Where the nearest point lies on an edge or a vertex (cusp tips, incisal edges, the open border of the patch), that projection is smaller than the true distance. A fine vertex 0.85 mm above a canine tip whose nearest triangle is tilted 50° reads as 0.55 mm. That is below the 0.71 mm floor, so the Cusp Guard pushes a coarse vertex and lifts a patch of wall about 3 mm across.
- **Fix:** use the true distance the index already returns (`h.sd`, or `h.d` with the sign) instead of the projection.

### 3. The wall statistic discards thin spots

- **Where:** `research/grillz/16-solid-subd.mjs:130-133`.
- **What happens:** the reported wall p10 cannot show a near-hole.
- **Why:** samples closer than 0.08 mm count as gap, samples between 0.25 and 2.0 mm count as wall, and everything between 0.08 and 0.25 mm is dropped. So is anything above 2 mm. A piece with a 0.15 mm thin patch still prints "wall p10 0.79 mm". This is how p10 = 0.79 mm and genus 2 appear in the same row.
- **Fix:** see "Honest metrics" in Part 3.

### 4. A missing tooth gets a cap on the gum

- **Where:** `research/grillz/lib/segment.mjs:495-508`.
- **What happens:** when no tooth island matches a slot, the fallback collects whatever surface lies at the blueprint position for that slot, seeds it as a tooth and sets `engaged[slot] = true`. In a gap the local crest height is the gum itself, so the height test passes.
- **Fix:** leave unmatched slots un-engaged, report them, and let the user enable a slot by hand.

### 5. Per-column profiles are binned as cells but read as nodes

- **Where:** `research/grillz/lib/solidSubd.mjs:261-265` (`interpBin`), against the binning at `:192-193`.
- **What happens:** measurements are collected into 9 cells whose centres sit at −0.89…0.89 across the tooth, but `interpBin` treats the 9 values as nodes at −1…1. The profile is stretched by 12%. Near the sides of a tooth, gum-line height and width are read about 0.5 mm closer to the middle than intended.
- **Possible effect:** towards the papilla the gum line rises quickly, so a reading taken further in is deeper, and the rim can cover the gum between two teeth.
- **Fix:** interpolate with cell centres: `f = (un + 1) / 2 * nBins - 0.5`, clamped to `0…nBins - 1`.

### 6. Open Face window and Fang tip are centred on the wrong point

- **Where:** `research/grillz/lib/solidSubd.mjs:538-539` and `:712`.
- **What happens:** `uOf` measures from the centroid, while the rest of the cage is laid out around `F.uMid` (the middle of the extents). The window bounds are clamped against 0, and the Fang taper pulls towards `u = 0`. On a rotated tooth where the two differ, one bezel is wider than the other and the fang leans.
- **Fix:** clamp against and pull towards `F.uMid`.

### 7. Manifold objects are never released

- **Where:** `research/grillz/16-solid-subd.mjs:108-121`.
- **What happens:** block solids, the union, decomposed parts, the cut result and its pieces are never freed with `.delete()`. WASM memory is not garbage-collected, so memory grows with each preset. In a browser, repeated bakes against a 3.9 M-triangle scan will exhaust the heap.
- **Fix:** delete every intermediate Manifold after use. In the app, keep only the scan cutter alive.

### 8. Work that never changes is redone on every call

- **Where:** `research/grillz/lib/solidSubd.mjs:860` (subdivision table), `:55-283` (corridor patch), `16-solid-subd.mjs:139` (timing).
- **What happens:** `buildSubdivision` rebuilds the weight table for every tooth on every build although the cage topology is fixed per style. The corridor patch and its index are rebuilt too. The runner also adds the one-off segmentation time to each "snap" figure, which hides the real per-edit cost.
- **Fix:** cache the subdivision per style and crease set, cache the corridor per tooth, and report segmentation separately from the per-edit time.

### 9. The analysis crop uses fixed limits and one vertex per triangle

- **Where:** `research/grillz/lib/segment.mjs:63-65`.
- **What happens:** triangles are dropped if `|x| > 45`, `y` is outside −54…15 or `z` is below −18, and only the first vertex is tested. A wide or long arch, or a scan placed a few millimetres off, loses its end molars or most forward incisors from the analysis mesh. Those slots then go unmatched and hit finding 4.
- **Fix:** derive the crop from the placed scan's own extents or the arch guide, and test all three vertices.

### 10. The results table mixes two versions of the code

- **Where:** `docs/HANDOFF-grillz-review.md`, section 5, footnote at line 105.
- **What happens:** nine of the fourteen rows were measured before the last change to the canine shape and were not re-run. Several rows also miss the document's own targets (wall p10 at least 90% of the setting, one piece, snap under 0.5 s) while the summary calls the result a breakthrough.
- **Fix:** re-run all fourteen rows on the current code and mark each target as met or missed.

### Smaller notes

- `buildSolidToothBlocks` and `buildSolidToothBlock` have different defaults for the same options (`bezelWidth` 1.25 vs 0.92, `fangDrop` 3.2 vs 2.6, `gapCrease` 0.55 vs 0.95). Keep one set.
- `ensureClosedOutward` (`solidSubd.mjs:35`) says it verifies a closed mesh but only fixes the winding. Add the edge check or change the comment.
- The Open Face tunnel depth (`solidSubd.mjs:633`) is fixed at 0.75–1.25 mm into the tooth. On thin lower incisors near the biting edge this may reach the tongue-side wall. Not verified; worth one test on `ja-bot`.

---

## Part 2: design review

### What the pictures show

Looked at: `ja-top-solid-full6.png`, `ja-top-solid-chrome-showcase.png`, `bartek-gora-solid-chrome-showcase.png`, the `*-solid-full12.png` sheets, the gum-line heatmaps, `ja-top-sdf-front6.png`, and the demo frames.

| Owner's check | Experiment 16 |
|---|---|
| Rim at the gum line | **Fails.** A band of bare tooth, a quarter to a third of crown height, shows under every front cap. Experiments 12 and 14 reached the gum line. |
| Gum between teeth free | Mostly passes. |
| Each tooth its own cap | Mostly passes, though the caps look puffy. |
| Thin, even wall | **Fails.** Thick in the body, tapering to a feather edge at the rim, with thin torn flaps at the canines and at one free end on `bartek-gora`. |

Also visible: dots (holes) on both `ja-top` canines and a clear hole in the premolar area of `bartek-gora` full twelve. Open Face windows are small and uneven, and one lateral incisor has a slit; the demo frames show a thin ring with the window covering most of the face. The fangs do not read as fangs.

**Why the rim is short:** the margin is not an explicit curve. Rim control points sit 0.78 × thickness off the tooth and floor points 1.45 mm inside it (`solidSubd.mjs:608-617`, `:815-827`). The metal edge ends up wherever a rounded surface happens to cross the tooth.

### Claims about the demo that the frames do not support

The 11 frames in `research/grillz/reference/` support: a quad cage drawn on a smooth surface, rings for Open Face, V-shaped notches between caps, the rim on the gum, and a tab labelled UND.

They do not show any of the following, which `HANDOFF-grillz-review.md` section 3 states as established. Treat them as guesses until shown otherwise:

- closed solid blocks before the Boolean (the cited timestamps and the second video are not in the reference folder, and frame 10 fits a thickened shell equally well);
- what Shrink = 65% means (the first handoff notes the slider was never moved);
- Heatmap as a wall-thickness view;
- UND as undercut blockout.

### Why a coarse cage cannot give a thin wall and no holes

A smooth surface with 54 control points that must stay at least the wall thickness above a detailed tooth has to sit above the tooth's bumps. Its median height is the wall thickness plus the relief the cage cannot follow. Three things in the code add to that:

- Push beats pull at each cage point, and pull runs only in the first pass (`solidSubd.mjs:908`, `:922-927`).
- The Cusp Guard applies the largest deficit × 1.25, unsmoothed, to every cage point with weight above 0.14 (`:971-976`).
- Findings 1 and 2 above.

**Recommendation:** stop making the cage guarantee thickness. Fit the cage to the target offset from both sides, with no guard. Guarantee the minimum separately with a true offset of the scan (0.5–0.6 mm), unioned in only where the cage is too thin and only inside the tooth's margin. Experiment 12's distance field already does this; `Manifold.levelSet` is available in the installed package for building small patches (present in the typings, not run).

A cheaper first step: apply corrections at subdivision level 1 (about 210 points per tooth) instead of level 0. The footprint of each correction shrinks roughly fourfold.

### What is missing from the plan

- **An explicit, editable margin curve** per tooth that the rim is solved to follow. This is the owner's first check and currently has no representation in the data.
- **A minimum rim thickness** of 0.3–0.4 mm with a squared or rounded edge, as experiment 12 had.
- **Undercut blockout, now, not later.** Solid blocks fill the space under the contact points, so without blockout the piece cannot seat. Full blockout gives a loose piece, so it needs a retention setting and a cast test.
- **Scale calibration.** 1% shrinkage in resin or casting over a 40 mm arch is 0.4 mm, ten times the gap. Add an export scale factor and a calibration piece.
- **Bite.** A wall of 0.85–1.2 mm on biting surfaces opens the bite. The opposing arch is never considered.
- **Units and orientation.** STL has no units. Check the bounding box on import.
- **Missing teeth.** Slot matching assumes 12 teeth and a midline (see finding 4).
- **Browser memory.** A 193 MB STL plus a welded copy, an index and a Manifold copy inside 32-bit WASM has not been measured, especially in Safari.
- **Regression tests.** There are no stored reference numbers. A non-personal test scan (an openly licensed typodont, for example) is needed so tests can live in git.
- **Sprue placement and minimum bezel cross-section** for casting.

### Suggested structure for the app

Split `solidSubd.mjs` (1,052 lines) into:

| Module | Holds |
|---|---|
| `cageTopology` | Static data per tooth class and style: faces, roles, creases, named groups |
| `toothFrame` | The measured frame as plain numeric arrays (no closures, no index inside) |
| `cageFit` | Initial placement; positions as a `Float32Array` |
| `subdEval` | Cached weight tables |
| `clearance` | The two-sided fit |
| `bake` | Union, blockout, cut, clean-up, metrics |

- **Workers:** one worker owns the full scan, its index, the analysis mesh and the scan cutter. The main thread keeps only the 60k-triangle analysis index (for brushes) and the level-2 evaluation.
- **Saved state:** the scan transform; per tooth, the style, connections, parameters and user edits in the tooth's own frame; the margin curve. Never the scan.

| Edit | What reruns |
|---|---|
| Brush stroke | One tooth's evaluation (under 1 ms) |
| Style change | One tooth's topology |
| Thickness | The fit |
| Scan moved | Segmentation labels only |
| Gap or insertion axis | Scan cutter or blockout, in the worker (seconds) |
| Boolean | Worker only |

---

## Part 3: what to do, in order

Each step is about a day in `research/grillz/`. Judge every step by the pictures first.

1. **Fix findings 1, 2 and 3, then re-run all fourteen cases.**
   This gives a trustworthy baseline. Expect the median wall to drop and the canine pinholes to change; record what happens either way.

2. **Honest metrics.** Replace the wall statistic with:
   - thickness measured by rays from inner-surface vertices outward (minimum, p01, p10, p50);
   - distance from the rim to the detected gum line, per tooth;
   - edge thickness at the rim;
   - all results written to one JSON file per run, so runs can be compared.

3. **Explicit margin.** Make the rim a fully sharp crease and solve the rim points so the crease follows the detected gum line (`dGum` iso-line), with the floor directly beneath it. Fix finding 5 in the same step. Judge by the front view against the owner's checks 1 and 2.

4. **Thin wall without holes.** Remove the Cusp Guard, fit from both sides, and add the offset-band union. Target: median wall at most 0.92 mm and genus 0 on all four scans, with a rim edge of at least 0.3 mm.

5. **Undercut blockout.** Build a height field along the insertion axis at 0.05 mm, turn it into a closed prism, erode it by the allowed retention (0.05–0.1 mm), and cut with the union of scan and prism. Report the undercut volume removed on `bartek-gora`.

6. **Crop the scan to the crowns** before building the cutter, and close the crop with the existing skirt (`repair.mjs:80-102`). Open and closed scans then share one path. Measure prep time and peak memory.

Smaller fixes (findings 4, 6, 7, 8, 9) can go in alongside any step.

## Part 4: questions for the implementing agent

1. Findings 1 and 2: do you agree with the diagnosis? If `fullScanBvh` was left unused on purpose (speed, or a problem with neighbouring teeth), what was the reason?
2. The rim reached the gum in experiments 12 and 14 and does not in 16. Was that a known trade, and what did you plan to do about it?
3. Which of the four demo claims in Part 2 can you point to in a frame we have? If the evidence is in the second video, add those frames to `research/grillz/reference/` with timestamps.
4. Is there a reason not to bring back experiment 12's offset band as the thickness guarantee, with the cage carrying only the outer shape?
5. The owner plans to sculpt crowns in Nomad Sculpt. The design review suggests storing the sculpt as a displacement over the subdivided surface, not as cage detail. Does that fit how you planned to bring the sculpts in?

## Constraints that still apply

- Real teeth scans live only in the git-ignored `samples/` folder. Nothing derived from them leaves `samples/out/`.
- Work stays in `research/grillz/` and `docs/`. `src/` is not touched without the owner's go-ahead.
- No commits unless the owner asks.
- Do not copy the demo tool's mesh or code.
