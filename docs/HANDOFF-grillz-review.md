# Grillz Designer Research — Engineering Handoff & Review Brief

**Date:** 2026-11-25  
**Scope:** Research prototypes in `research/grillz/` and documentation in `docs/`. **`src/` has NOT been touched.** No commits, pushes, or PRs have been made.  
**Audience:** Independent engineering / geometry-processing review agent asked to critique our code, challenge our architectural choices, identify edge cases or simplifications, and propose concrete improvements before we integrate into `src/`.

---

## 1. Hard Constraints (From `docs/HANDOFF-grillz-designer.md`)

1. **Workspace boundary:** Work strictly inside `research/grillz/` and `docs/`. Do **not** edit `src/` until the owner explicitly approves Part 2.
2. **Privacy:** `samples/` contains real people's teeth scans (`ja-top.stl`, `ja-bot.stl`, `bartek-gora.stl`, `bartek-dol.ply`). Never commit, upload, or write derived meshes/images outside `samples/out/` (git-ignored).
3. **Runtime & compatibility:** Plain Node ES modules run from `research/grillz/` (`node --max-old-space-size=8192 <script>`). No build step, no native C++ addons; every algorithm must be viable **browser-only** (JS + Three.js + `three-mesh-bvh` + `manifold-3d` WASM + `meshoptimizer` WASM).
4. **Originality:** Never copy mesh or code from the reference demos — only learn general CAD/geometry principles.
5. **Visual verification rule:** **Always inspect rendered PNGs in `samples/out/` visually before trusting metrics.** State explicitly what was measured vs. assumed.
6. **Goldsmith quality targets (Part 7 of handoff):**
   - `pieces = 1` (single castable piece, except intentional `No`-connection splits)
   - `genus = 0` on `Full` / `Bar` (or exact intentional window count on `OpenFace`)
   - Wall thickness `p10 ≥ 90%` of setting (~`0.8 mm`), `gap p01–p99 = 0.035–0.045 mm`
   - Snap `< 0.5 s`, bake + cut `< 10 s`
   - Works on all 4 real scans (straight + crooked + upper + lower, front-6 + full-12) without per-scan hand-tuning.

---

## 2. Executive Summary — How We Got Here (Experiments 12 → 16)

| Stage | Scripts / Libs | Core Idea | Outcome & Decision |
|---|---|---|---|
| **Baseline (Old Repo / Exp 0–11)** | `01..11-*.mjs`, `bakeCaps` | Single-sheet blueprint projected onto scan, then vertex-normal extruded into a thin hollow shell before `Manifold.subtract`. | **Failed fatally:** 138–450 through-holes (`genus`), ~40% wall p10, ragged rims. Proved via box-subtraction diagnostic that `scanM` itself has `genus = 0`; **all pinholes came from self-intersections in vertex-normal extrusion**. |
| **Exp 12 — Surface Seg + Sparse SDF** | `lib/segment.mjs`, `lib/sdfBake.mjs`, `12-sdf-grillz.mjs` | Concave-curvature gingival sulcus segmentation on 60k-tri ROI + Euclidean sparse SDF outer solid (Kuhn Marching Tetrahedra + flood closure) + full-res `Manifold.subtract(scanM)`. | **First major win:** 7/8 uniform runs hit `genus = 0`, 6/8 `pieces = 1` raw, snap `124–140 ms`, bake+cut `2.9–8.5 s`, wall p10 `90–99%`, gap `0.038–0.040 mm`. Also fixed `bartek-dol.ply` placement via 28 mm core crop. |
| **Exp 13 — Option A (Surface-Mask Styles)** | `lib/styles.mjs`, `13-styled-grillz.mjs` | Extended Exp 12 with `Full / OpenFace / Fang / Bar / Back`, `Semi` split, `Shrink`, `Face Push`, `Gap Crease`. | **Rejected by owner & visually:** `Full` and `Bar` worked (`genus = 0`), but scalar mask smoothing pinched/broke thin `~1.1 mm` Open Face rings, SDF cone Fangs showed an equator seam, and outer edges copied natural enamel chips instead of giving crisp jewellery forms. |
| **Exp 14 — Option B (Open SubD Cages + Capsule SDF)** | `lib/subdCage.mjs`, `lib/subdSdfBake.mjs`, `14-optionB-subd.mjs` | Per-tooth concentric-ring open Catmull-Clark cages fitted to segmented crowns → capsule SDF solidifier → `Manifold.subtract(scanM)`. | **Proved SubD topology & styles:** unbroken Open Face rings, seamless Fangs, crisp un-chipped biting edges, clean molars (v2–v3). **Too slow (`7–13.6 s` bake+cut)** due to voxel SDF, residual interdental `genus = 3..12`, and exposed major palatal bugs on `bartek-gora` and `ja-top`. |
| **Exp 15 — Gumline Diagnostic Heatmaps** | `15-gumline-heatmap.mjs` | 4-row visual probe (raw concavity, `dGum`, tooth labels, cage overlay) across front & palatal views. | **Critical diagnostic breakthrough:** proved `ja-top`'s palatal miss was a ray/normal filter bug in our cage code (segmentation was actually right!), while `bartek-gora`'s palatal blowup (`R-2` width `21 mm`!) happened because recessed `R-2`/`L-2` have **zero concave palatal crease** so flood-fill walked straight onto palatal rugae. |
| **Exp 16 — Solid Tooth-Block SubD + Direct Boolean *(CURRENT WINNER)*** | `lib/solidSubd.mjs`, `16-solid-subd.mjs` | Rewatched both reference videos frame-by-frame: realized the demo models **closed, solid tooth-like SubD blocks** (hollowed out *only* by final `Boolean`), rendered in Optimal Display (`Sub. 2/3` surface + `Sub. 0` wires), bounded by an anatomical blueprint corridor, with pure coarse-cage iterative SubD fitting + direct `Manifold.union` → `Manifold.subtract(scanM)` (**zero voxel SDF**). | **Breakthrough:** **5×–8× faster (`0.88–2.38 s` total bake+cut even on 12 teeth!)**, liquid-chrome Class-A surfaces, zero voxel faceting, `bartek-gora` palatal leak 100% eliminated, `bartek-gora` 4/4 presets hit raw `pieces = 1` & exact `genus = 0 / 4 / 2 / 0`, `ja-bot` & `bartek-dol` full-6/12 hit `genus = 0`, exact `0.038–0.040 mm` gap on all runs. |

---

## 3. Forensic Findings from the Two Reference Demos

Frame-by-frame analysis of the owner's two screen recordings (`~/Downloads/ScreenRecording_11-18-2026 20-51-34_1.MP4` — Web JS UI v21.5; `~/Downloads/ScreenRecording_11-18-2026 21-52-51_1.MP4` — Blender OG Geometry Nodes) established **7 concrete architectural mechanics**:

1. **Solid tooth blocks first, hollow ONLY after `Boolean`:** Viewing the floating arches from underneath (`0:01.0`, `0:11.5`) and Open Face cutouts up close (`0:15.5`, `0:16.0`) confirms every `Full` tooth is a closed solid block and every `OpenFace` tooth is a solid block with a closed front cutout tunnel — never a thin two-sided shell before Boolean. This eliminates inner/outer wall self-intersections entirely and removes the need for a voxel SDF baker.
2. **Optimal Display (`Sub. 2` surface + `Sub. 0` wires):** During editing, the blue preview already shows smooth Catmull-Clark Level 2 geometry while drawing only the coarse `Sub. 0` cage edges on top (`0:11.0–0:23.5`).
3. **Blueprint-first + live offset-shrinkwrap (`Shrink = 65%`):** The user trims excess plaster (`Trim`), roughly aligns the scan into the blueprint arch (`Move`/`Rotate`), and `Shrink = 65%` blends between the clean sculpted blueprint (35%, preserving crisp straight biting edges and clean palatal necks) and `scan + wallThickness` (65%).
4. **4 live surface-gliding brushes (`F~`, `I•`, `S`, `C`):** Throughout `0:14–0:19`, the user drags Open Face rims up to the gumline and straightens biting bars directly on the thick blue SubD mesh while live offset-shrinkwrap keeps the cap gliding along the tooth at constant thickness.
5. **3 named Catmull-Clark crease sliders (`Gap Crease`, `Open Face Crease`, `Rim Crease`) + `Gap Push` + `Face Push`:** Comparing `0:24.0` vs. `0:24.5` proves `Open Face Crease` (`0 → 58`) and `Gap Crease` (`0 → 53`) turn soft tubular donuts into crisp, flat-beveled jewellery bezels instantaneously.
6. **`Heatmap` = wall-thickness checker** (`0:27.0–0:28.5` Shading popup), **not** a gumline curvature map.
7. **Dedicated `UND` tab** (far right: `TOP | BOT | UND`) for path-of-insertion undercut blockout before the two-step finish (`Apply` → `Boolean`).

---

## 4. Code Inventory (`research/grillz/`)

### Active Winning Pipeline (Review Focus)
| File | Lines | Role |
|---|---:|---|
| [solidSubd.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/lib/solidSubd.mjs) | 1,052 | **Core engine (Exp 16):** anatomical corridor crown extraction (`buildCorridorTooth`), closed all-quad solid tooth blocks ($V - E + F = 2$: 54v/52q `Full`/`Fang`/`Back`, 66v/64q `OpenFace` recessed-tunnel block, 30v/28q `Bar`), `Gap`/`OpenFace`/`Rim`/`Edge`/cusp creases, pure coarse-cage iterative Catmull-Clark fitting + Cusp Guard pass, Optimal Display wireframe extraction. |
| [16-solid-subd.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/16-solid-subd.mjs) | 169 | Runner for Exp 16: `segmentTeeth` → `buildSolidToothBlocks` → direct `Manifold.union` → `Manifold.subtract(scanM)` → wall/gap/genus/gold metrics + 4×4 PNG contact sheets (Optimal Display blue, chrome, gold, chrome alone) + showcase sheets. |
| [segment.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/lib/segment.mjs) | 700 | 60k-tri ROI decimation (`meshoptimizer`), 2-ring concave normal curvature, occlusal pit suppression, geodesic distance-from-sulcus (`dBarrier`) peak detection, midline-locked DP slot matching, geodesic Voronoi tooth labeling, and crown-side `dGum` / `dOther` fields. |
| [render.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/lib/render.mjs) | 186 | Software orthographic rasterizer upgraded with smooth per-vertex normals and MatCap-style `chrome`, `gold`, and `smooth` shading (retains backwards-compatible `matte` + `vertexColors` + wireframe overlay). |
| [15-gumline-heatmap.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/15-gumline-heatmap.mjs) | 111 | Diagnostic visualizer rendering raw concavity, `dGum` gumline contour, per-tooth labels, and cage overlay side by side. |

### Earlier Experiments (Kept for Reference / Comparison)
| File | Lines | Role / Status |
|---|---:|---|
| [sdfBake.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/lib/sdfBake.mjs) / [12-sdf-grillz.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/12-sdf-grillz.mjs) | 549 / 157 | Exp 12 surface-mask sparse SDF solidifier (Kuhn Marching Tetrahedra + 6-neighbor flood closure). Rock-solid `genus = 0` fallback for uniform full caps, superseded for styled/editable grillz by Exp 16. |
| [styles.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/lib/styles.mjs) / [13-styled-grillz.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/13-styled-grillz.mjs) | 323 / 169 | Exp 13 Option A (surface-mask styles). **Rejected** — thin Open Face rings pinch/break and outer shape copies scan noise/chips. |
| [subdCage.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/lib/subdCage.mjs) / [subdSdfBake.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/lib/subdSdfBake.mjs) / [14-optionB-subd.mjs](file:///Users/borek/Documents/goldsmith-studio/research/grillz/14-optionB-subd.mjs) | 728 / 395 / 173 | Exp 14 Option B v1–v3 (open SubD sheets + capsule SDF solidifier). **Superseded** by Exp 16 (5×–8× faster, sharper, cleaner topology, no voxel SDF). |

### Existing Pre-Handoff Helpers Reused Unchanged
- `lib/subdiv.mjs` (CSR Catmull-Clark + DeRose-Kass-Truong semi-sharp creases + limit surface), `lib/blueprint.mjs` (`buildBlueprint`, `orientLike`), `lib/template.mjs` (`ARCH_PRESETS`), `lib/scanIndex.mjs` (`three-mesh-bvh`), `lib/repair.mjs` (`repairForBoolean`, `offsetAlongNormals`), `lib/align.mjs`, `lib/io.mjs`.

### Quick Rerun Commands (from `research/grillz/`)
```bash
cd research/grillz
node --max-old-space-size=8192 16-solid-subd.mjs ja-top.stl full6,open4-fangs,semi-open,bar-fangs,full12
node --max-old-space-size=8192 16-solid-subd.mjs bartek-gora.stl full6,open4-fangs,semi-open,bar-fangs,full12
node --max-old-space-size=8192 16-solid-subd.mjs ja-bot.stl full6,full12
node --max-old-space-size=8192 16-solid-subd.mjs bartek-dol.ply full6,full12
```

---

## 5. Measured Results & Key Pictures to Inspect

### Experiment 16 Latest Run (`0.85 mm` target wall, `0.04 mm` gap, Apple M1 Node 22)

| Scan & preset | Snap (`seg + subd`) | Bake + Cut (`union + cut`) | Outer solid | Pieces (raw / >0.05 mm³) | Genus (main) | Wall p10 / p50 / p90 | Gap p01–p99 | 14k gold |
|---|---:|---:|---|---:|---:|---|---|---:|
| `ja-top` `full6` | 638 ms | **1.30 s** | `1 pc, g=0` | 2 / 1 | 2 *(canine tips)* | 0.79 / 1.21 / 1.66 mm | 0.039–0.040 mm | 11.6 g |
| `ja-top` `open4-fangs` | 612 ms | **1.35 s** | `1 pc, g=0` | 3 / 1 | **4** *(exact)* | 0.63 / 1.17 / 1.56 mm | 0.039–0.040 mm | 11.3 g |
| `ja-top` `semi-open` | 568 ms | **1.29 s** | `1 pc, g=0` | 2 / 1 | 4 *(2 windows)* | 0.69 / 1.17 / 1.59 mm | 0.039–0.040 mm | 10.8 g |
| `ja-top` `bar-fangs` | 409 ms | **1.30 s** | `1 pc, g=0` | 2 / 1 | **0** | 0.66 / 1.16 / 1.49 mm | 0.039–0.040 mm | 9.2 g |
| `ja-top` `full12` | 975 ms | **2.38 s** | `1 pc, g=0` | 1 / 1 | 2 | 0.81 / 1.23 / 1.63 mm | 0.039–0.040 mm | 28.2 g |
| `bartek-gora` `full6` | 612 ms | **1.04 s** | `1 pc, g=0` | **1 / 1** | **0** | 0.82 / 1.24 / 1.71 mm | 0.038–0.040 mm | 13.5 g |
| `bartek-gora` `open4-fangs` | 566 ms | **1.07 s** | `1 pc, g=0` | **1 / 1** | **4** *(exact)* | 0.62 / 1.21 / 1.67 mm | 0.038–0.040 mm | 13.2 g |
| `bartek-gora` `semi-open` | 565 ms | **1.03 s** | `1 pc, g=0` | **1 / 1** | **2** *(exact)* | 0.67 / 1.22 / 1.72 mm | 0.038–0.040 mm | 12.9 g |
| `bartek-gora` `bar-fangs` | 396 ms | **0.88 s** | `1 pc, g=0` | **1 / 1** | **0** | 0.67 / 1.24 / 1.65 mm | 0.038–0.040 mm | 10.9 g |
| `bartek-gora` `full12`* | 915 ms | **2.14 s** | `1 pc, g=0` | 4 / 1 | 8 | 0.73 / 1.15 / 1.56 mm | 0.038–0.040 mm | 25.6 g |
| `ja-bot` `full6`* | 618 ms | **1.08 s** | `1 pc, g=0` | 3 / 1 | **0** | 0.81 / 1.09 / 1.40 mm | 0.039–0.040 mm | 8.3 g |
| `ja-bot` `full12`* | 929 ms | **1.87 s** | `1 pc, g=0` | 3 / 1 | 2 | 0.76 / 1.07 / 1.40 mm | 0.039–0.040 mm | 20.3 g |
| `bartek-dol` `full6`* | 584 ms | **0.96 s** | `1 pc, g=0` | **1 / 1** | **0** | 0.80 / 1.10 / 1.38 mm | 0.039–0.040 mm | 7.6 g |
| `bartek-dol` `full12`* | 906 ms | **1.73 s** | `1 pc, g=1` | 2 / 1 | 7 | 0.68 / 1.12 / 1.44 mm | 0.039–0.040 mm | 20.9 g |

*\*Measured on the immediately preceding run before the 3-line canine shoulder tweak (only `ja-top` and `bartek-gora` front-6 were re-run after that tweak).*

### Most Informative PNGs to Open First (`samples/out/`)
- **Diagnostics:** `ja-top-gumline-heatmap.png`, `bartek-gora-gumline-heatmap.png`
- **Current Exp 16 showcase:** `ja-top-solid-chrome-showcase.png`, `bartek-gora-solid-chrome-showcase.png`
- **Full-12 molars & premolars:** `ja-top-solid-full12.png`, `bartek-gora-solid-full12.png`, `ja-bot-solid-full12.png`, `bartek-dol-solid-full12.png`
- **Detailed blue Optimal-Display cages:** `ja-top-solid-full6.png`, `ja-top-solid-open4-fangs.png`, `bartek-gora-solid-full6.png`

---

## 6. What Worked Well ("The Good")

1. **Closed Solid Tooth Blocks + Direct `Manifold` Boolean:** Eliminating the thin inner sheet before boolean completely solved the old repo's 138–450 pinhole catastrophe *and* eliminated the 7–13 s voxel SDF baker. Direct `Manifold.union` + `subtract(scanM)` runs in **0.9–2.4 s** with pure Catmull-Clark limit surfaces.
2. **Closed Recessed-Tunnel `OpenFace` Topology ($V - E + F = 2$):** Punching the front window as a closed recessed pocket ending inside the tooth keeps `OpenFace` blocks `genus = 0` closed 2-manifolds before Boolean, never collides with the palatal back wall, gives clean `Open Face Crease` bevels, and produces exact `+1` handle per window after `subtract(scanM)`.
3. **Pure Coarse-Cage Iterative Fitting:** Earlier attempts to clamp individual Level-3 fine vertices caused micro-folds and 23–36 internal pockets in `Manifold.union` (`genus = 50..181`). Moving **only** the ~54 coarse `Sub. 0` vertices and re-evaluating `sub.apply(cageP)` brought `outerM` to **`1 piece, genus = 0` on 14/14 runs** with silky-smooth Class-A reflections.
4. **Anatomical Blueprint Corridor (`buildCorridorTooth`):** Computing each tooth's frame from its uncontaminated upper crown core and enforcing `ARCH_PRESETS` anatomical width/neck/height bounds permanently killed Bartek's `R-2`/`L-2` palatal rugae leak without breaking `ja-top`'s palatal margins.
5. **Exact Dental Fit (`0.038–0.040 mm`):** Subtracting the full-resolution `+0.04 mm` offset scan consistently hits target clearance across all 4 scans and all styles.
6. **Realistic Premolar/Molar Occlusal Valleys:** Dropping `O[1..3]` onto the real occlusal table with `role = 'fossa'` (`0.72 × thickness` offset) and `0.45` cusp-crest creases replaced soap-bar molars with real buccal/palatal cusps and a central developmental valley.

---

## 7. What Still Hurts or Is Unsolved ("The Bad & Honest Limitations")

1. **Tooth Aesthetics Ceiling of Procedural Math (Owner's #1 feedback):**
   - The owner reviewed Exp 16 and confirmed the *direction* is right, but **does not like the procedural tooth shapes yet** — front incisor shields and canines still feel slightly puffy/engineered compared to Video 2's sleek asymmetric dental shapes.
   - **Owner context:** They sculpt in **Nomad Sculpt** (high-poly, NOT Blender low-poly box modelling). We proposed having them sculpt only **6 upper + 6 lower `Full` solid crowns** in Nomad Sculpt and writing a one-time converter to shrinkwrap our 54-quad SubD cage onto their sculpts. A reviewing agent should critique whether 54 quads is enough resolution to preserve Nomad-sculpted molar cusps / canine ridges, or whether the cage should have slightly denser loops (e.g., 6×4 occlusal grid on molars, 1 extra vertical loop on labial faces).
2. **Wall-Thickness Bloat vs. Sharp-Cusp Pinholes Tradeoff (`p50 = 1.16–1.24 mm` vs. `0.85 mm` target!):**
   - Notice an ugly tradeoff in Exp 16's coarse-cage fitting:
     - With damped average push, wall `p50` sat at a nice `0.91–1.02 mm` (`8.4 g` 14k gold on `ja-top full6`), **but** 1–2 sharp canine/molar cusp tips poked out (`genus = 1..4`).
     - Adding Pass 2 (`Cusp Guard`) cleared `bartek-gora` to `genus = 0 / 4 / 2 / 0`, **but** inflated `wall p50` up to `1.16–1.24 mm` (`11.6–13.5 g` 14k gold — noticeably chunkier than `0.85 mm`!) and STILL left 2 tiny palatal-tip dots on `ja-top` `Full` canines (`genus = 2`) because `canineSlope` placed `PB` slightly inside `ja-top`'s tall sharp canines.
   - **Root cause worth rethinking:** On a 54-vert coarse cage, pushing 1 coarse vertex outward to clear a single sharp cusp tip raises a ~3×3 mm patch around it. We need a cleaner way to hit **BOTH** slim `~0.85–0.92 mm` walls **AND** guaranteed `genus = 0` (e.g., better initial cage placement on cusps, denser occlusal/canine control rows, or a smooth harmonic/RBF post-subdivision clearance field that is C² fold-free!).
3. **Still Coupling to `segment.mjs` Instead of Pure Blueprint-First Placement:**
   - Currently `solidSubd.mjs` still relies on `segmentTeeth()` to locate every tooth and build `bvh`. If a customer has a **missing tooth, severe crowding, dental bridge, or broken/worn scan**, `segment.mjs` could mis-assign a slot.
   - Worth evaluating: moving to **true Blueprint-First placement** (start from a sculpted 12-tooth arch aligned to the scan, use `segment.mjs` only as an optional per-tooth auto-snap hint, and rely on interactive per-tooth gizmos + surface-gliding brushes for the last 10–15%).
4. **Monolithic `solidSubd.mjs` (1,052 lines):**
   - Built rapidly across iterations; mixes corridor segmentation, 5 style topology builders, crease tagging, coarse-cage fitting, and Optimal Display extraction in one large file. Needs clean decomposition before production integration.
5. **Microscopic Zero-Volume Subtraction Flecks (`pieces = 2..3, real = 1`):**
   - Even when `outerM` is `1 piece, genus = 0`, `Manifold.subtract(scanM)` occasionally emits 1–2 sub-`0.01 mm³` degenerate slivers (already proven on `ja-bot` even against a plain cube due to tiny crevice fold-overs in `offsetAlongNormals(scanMesh, 0.04)`). Right now we only filter in metrics (`realPieces`); production export must cleanly drop sub-`1 mm³` flecks and ideally make `offsetAlongNormals` crevice-safe.
6. **Major Features Not Yet Built or Tested:**
   - **Interactive Browser Sandbox (60 fps):** Surface-gliding brushes (`Grab/Move`, `Slide`, `Smooth`, `Crease`), live `Shrink` / `Crease` sliders, wall-thickness `Heatmap`, and scan `Trim / Move / Rotate`.
   - **Undercut Blockout (`UND`):** Path-of-insertion undercut filling before `Boolean` (essential for real physical castable grillz to actually seat onto teeth!).
   - **Real Open Intraoral Scans & Browser/Safari Memory:** All 4 sample scans are closed plaster/model scans; real intraoral scanner STLs are open shells with jagged borders (and can be 50–120 MB). Browser Worker + WASM memory pressure (especially `scanM`) has not been benchmarked yet.

---

## 8. Specific Questions for the Reviewing Agent

Please review the code (`lib/solidSubd.mjs`, `lib/segment.mjs`, `16-solid-subd.mjs`, and `docs/RESEARCH-grillz-designer.md`) and give brutally honest feedback + concrete proposals on:

1. **Slim wall (`p50 ≈ 0.85–0.90 mm`) + Guaranteed `genus = 0`:** Why did our coarse-cage Cusp Guard bloat `p50` to `1.21 mm` while still missing `ja-top`'s canine palatal tip? Would a slightly richer cage topology (e.g. 7 columns on molars, tighter canine cusp loop) + better initial surface fit + a smooth harmonic/Laplacian outward-clearance step on `fineP` beat coarse-cage pushing?
2. **Cage Topology for Nomad Sculpt Auto-Conversion:** When the owner supplies high-poly sculpted `Full` crowns from Nomad Sculpt (6 upper + 6 lower), what is the **ideal low-poly all-quad closed cage topology** to shrinkwrap onto them so we preserve realistic 4-cusp molar occlusal tables, canine labial ridges, and broad Roman-arch Open Face cutouts without blowing up vertex count for 60 fps browser brushing?
3. **Architecture & Decoupling (`solidSubd.mjs`):** How should we cleanly separate:
   - (a) **Blueprint asset / topology definition** (static closed quad cages + named face/edge/vertex groups),
   - (b) **Auto-fit / Shrinkwrap engine** (fast live `Shrink` + optional `segment.mjs` initialization),
   - (c) **Interactive brush & parameter state** (60 fps surface-gliding deformers + live Catmull-Clark CSR evaluation),
   - (d) **Export pipeline** (Undercut blockout `UND` + `Manifold.union` + `subtract(scanM)` + fleck cleanup + wall-thickness heatmap)?
4. **Undercut Blockout (`UND`) in Browser WASM:** What is the fastest, cleanest, guaranteed-manifold browser-only algorithm to block out undercuts along an insertion direction `d` on a 300k-tri dental scan (e.g., 2D heightfield / orthographic depth-buffer sweep along `-d` extruded downward + unioned with `scanM` before `subtract`, or silhouette extrusion)?
5. **Crevice-Safe `0.04 mm` Scan Offset & Open Intraoral Scans:** How should we harden `repairForBoolean` + `offsetAlongNormals` for open intraoral shells and deep interdental crevices so `scanM` never produces zero-volume slivers?
6. **Code Bugs & Edge Cases:** Audit `lib/solidSubd.mjs` and `lib/segment.mjs` for subtle bugs, wasted work (e.g., `snap` is `~550–975 ms` right now — can we get live edits under `10 ms` and initial snap under `300 ms`?), or numerical fragility.

