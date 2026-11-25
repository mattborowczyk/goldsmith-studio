# Grillz designer: handoff

Written 2026-11-25 for a model picking this task up cold. Part 1 is the prompt. Parts 2–9 are the
context and data it refers to. The longer lab notebook is `docs/RESEARCH-grillz-designer.md`; this
file is self-contained and supersedes it where they differ.

---

## Part 1. The prompt

```text
You are joining a research task in the repository `goldsmith-studio`: a browser tool for a
goldsmith who makes grillz (cast metal caps worn over the teeth). Read
docs/HANDOFF-grillz-designer.md in full before doing anything; it holds the goal, the decisions
already made, the data, everything that was tried, and what failed.

The problem. Given a 3D scan of a person's teeth, produce a grillz: a thin metal shell over
chosen teeth whose inside is the exact negative of those teeth with a 0.04 mm gap, whose outside
looks like a well-made piece of jewellery, and which is a closed solid that can be printed in
castable resin and cast. It must run entirely in the browser, on the user's own machine.

Where it stands. A working pipeline exists as Node scripts in research/grillz/ (not in the app
yet). It places a generated "blueprint" of tooth-shaped caps on the scan, snaps each cap to its
tooth, thickens it and cuts the scan out. Speed and gap accuracy are solved. Shape is not: the
front six teeth look right, premolars and molars do not, and no result is a printable solid yet
(138-450 pinholes). Part 6 lists the failures precisely.

What I want from you, in this order:
1. A short critique of the current approach: what is sound, what is a dead end.
2. One or two alternative approaches you would try instead, or a concrete fix for the current
   one. You are free to discard the blueprint-and-snap idea entirely if you can argue for
   something better (Part 8 lists directions that were never tried).
3. An experiment that implements your best idea as scripts in research/grillz/ and beats the
   current results on the checks in Part 7, on the scans in samples/.
4. A written result: a table of the Part 7 numbers for each run, the pictures you produced, and
   an honest list of what still fails. Append it to docs/RESEARCH-grillz-designer.md as a new
   section.

How to judge your own work. Look at the rendered pictures before reporting any number. The
owner is a goldsmith and judges by eye first: the rim must follow each tooth's gum line and stop
short of it, the gum between two teeth must stay uncovered, every tooth must read as its own
cap, and the wall must be thin and even. A closed solid with a perfect gap that looks like wax
poured over the teeth is a failure. Earlier in this project a result was reported as working on
the strength of timings and gap accuracy alone, and it was wrong.

Rules.
- The scans in samples/ are real people's teeth. Never commit them, never upload them, never
  write anything derived from them outside samples/out/ (git-ignored).
- Work only in research/grillz/ and docs/. Do not touch src/. Do not remove or edit the old
  grillz code in src/; that happens later, on the owner's explicit go-ahead.
- Do not commit, push or open pull requests unless asked.
- Plain Node scripts (ES modules), no build step, no new heavy dependencies without saying why.
  Anything you add must also be able to run in a browser later (JavaScript or WebAssembly, no
  server, no native binaries).
- Do not copy the mesh or code of the reference tool described in Part 2. Learning from how it
  behaves is fine.
- State what you measured and what you only assume. If something was not run, say so.

Start by looking at the reference frames in research/grillz/reference/ (README.md there says what
each shows) and at the current result pictures named in Part 6, so you have the target and the
present state in front of you before reading code.
```

---

## Part 2. What is being built, and the reference

**Owner.** A goldsmith who is also the developer. First version is for their own use; a paid
version for others is a possibility. Route: design, print in castable resin, cast in metal. Fine
sculpting is done afterwards in Nomad Sculpt and Blender. Works on a Mac in desktop Chrome or
Safari.

**Reference tool.** A browser app shown in a 30-second sped-up screen recording
(instagram.com/p/Dbc_3AxohPg, title bar "Grillz AI Designer - JS UI v21.5 - Browser-only CP"). It
is not publicly available. What the frames show:

- Two fixed blue blueprints, TOP and BOT, each 12 caps labelled R-6…R-1, L-1…L-6.
- The user imports an STL scan and moves the *scan* onto the fixed blueprint (top view to match the
  arch, front view for height). On release the blueprint snaps onto the teeth in one frame, with no
  button press. The owner observed that it only snaps within a certain distance.
- Each cap is a rounded shield: domed face, pointed arch at the gum, straight sides to the biting
  edge. Caps touch only in the half near the biting edge; at the gum there is a V-shaped notch
  between caps, so the gum between two teeth stays free. Seen from above the row is a chain of
  rounded blobs with a waist between teeth.
- Mesh: about 4 quads across the lip face and 5–6 rows from edge to arch top; the quads along the
  rim form a ring around an inner patch (Open Face removes the patch and leaves the ring).
- Controls: per tooth Full / Open Face / Bar / Back / Empty; between teeth Full / Half / Semi / No;
  sliders Gap Push, Face Push, Gap Crease, Open Face Crease, Rim Crease; buttons Import, Generate,
  Apply, Boolean; Sub. (0, 2, 4); Shrink (65, never changed); Heatmap; tabs TOP / BOT / UND.
- Brushes with radius and strength; rim edges slide along the tooth surface when dragged.
- Apply turns the wireframe into a smooth solid before Boolean is ever pressed. Never shown:
  Boolean, export, thickness control, insertion axis, undercuts.

Eleven frames from the video are in `research/grillz/reference/`, with a table of what each one
shows in its `README.md`. Look at them yourself: the descriptions here and there are one reader's
interpretation of small, compressed images. The frames are git-ignored.

Likely mechanism (inference, not confirmed): a control cage, subdivision, a shrinkwrap step onto
the scan, thickness, then a boolean cut. This matches the Blender modifier order Subdivision →
Shrinkwrap → Solidify → Boolean.

---

## Part 3. Decisions already made with the owner

First version, in order: import and manual alignment; automatic snap; switching teeth off; thickness
and bake to a smooth solid; cut with gap; export. Later: insertion axis and undercut blockout; drag
and smooth brushes; connections between teeth; Open Face, Bar, Fang, Back styles.

| Topic | Decision |
|---|---|
| Thickness | about 1 mm to start; variable thickness later |
| Gap | default 0.04 mm, adjustable in 0.01 mm steps. The owner's manual practice was 0.05 mm, which fit "almost perfectly" but needed slight squeezing |
| Inside surface | always the scan plus gap; thickness measured outward from the tooth |
| Scans | both scanned plaster models and intraoral scans; one arch at first |
| Alignment | as in the reference: choose TOP or BOT, import, move the scan onto the fixed blueprint, snap on release |
| Snap distance | a slider, acting per tooth; caps further away keep their shape |
| Teeth | 12 per arch; R/L named from the wearer's side; full cover on the back |
| Cap height | one setting for all caps plus one per tooth |
| Bake | reversible, always recomputed from scan position and settings |
| Export | STL, OBJ, PLY; grillz only or grillz plus scan; optional zip with one file per object; written in the original scan's coordinates so files line up in Nomad Sculpt and Blender |
| Checks | closed-solid warning, piece count, volume, metal weight for a chosen alloy |
| Extras | undo/redo from day one; small project file with settings and scan position, not the scan |
| Platform | separate page in the same repo with its own viewport; everything on-device |
| Stack | React 19, three.js 0.184 used imperatively, Vite, Manifold (WASM), unless research says otherwise |
| Old code | all existing grillz code is to be removed and kept under a git tag, in its own commit, only on the owner's go-ahead |
| Speed | snap and brush feel instant; bake under 10 s; cut under 1 min |
| Done | on two scans: import to cut grillz in a few minutes in-app; export is a closed solid aligned with the scan in Nomad and Blender; one cast piece fits without squeezing or grinding |

**The owner's latest thinking (not yet implemented):** treat the blueprint as the actual grillz.
Align, snap, then push the outer surface about 1 mm above the scan while keeping each cap's outline.
The grillz then only reaches the gum if its outline goes there. Caps stay independent pieces, so
they can be split into separate parts, and a cut between two teeth can run so that the fronts are
not joined while the backs are. The owner is also modelling a better blueprint by hand in Blender;
its requirements are in Part 5.

---

## Part 4. The data

Four scans in `samples/` (git-ignored). All are closed or nearly closed solids, not open shells.

| File | Arch | Size | Triangles | Open edges | Typical edge | Notes |
|---|---|---|---|---|---|---|
| `ja-top.stl` | upper | 193 MB | 3.86 M | 0 | 0.075 mm | cleanest; used for most runs |
| `ja-bot.stl` | lower | 182 MB | 3.64 M | 0 | 0.078 mm | 16 stray triangles |
| `bartek-gora.stl` | upper | 126 MB | 2.51 M | 174 (one hole) | 0.079 mm | crooked teeth; large flat plate around the arch |
| `bartek-dol.ply` | lower | 86 MB | 3.43 M | 0 | 0.083 mm | crooked front teeth; flanges higher than the teeth; never run through the pipeline |

Facts measured on these scans:
- Crowns on `ja-top` are short: read off a marked close-up, the gum margin is about 6.7–7.8 mm
  below the biting edge on the front teeth, and the tip of gum between teeth reaches to about
  3.5–4 mm below the edge.
- Read from the biting edge towards the gum, the lip-side surface shows the gum margin as a sharp
  outward step of 0.3–0.5 mm within about 0.5 mm of height.
- Grooves between teeth show as sharp dips when the lip-side surface is sampled along the arch
  2–3 mm below the edge.
- Triangle edges (0.08 mm) are twice the gap, so thinning the scan before cutting costs accuracy.

**Coordinate frame used by all scripts ("template frame"):** millimetres; +Y is the front of the
mouth; +Z points towards the biting edge, away from the gum, for both arches; X is side to side;
the incisal edge of the front teeth is near z = 0. A scan's placement into this frame is stored as
a 4×4 row-major matrix in `samples/out/<scan>-placement.json`. Placements exist for `ja-top`,
`ja-bot` and `bartek-gora`.

---

## Part 5. The code as it stands

Everything is in `research/grillz/` (own `package.json`: `three-mesh-bvh` 0.9.18, `meshoptimizer`
1.3.0; `manifold-3d` 3.5.1 and `three` come from the repo root). Run scripts from that folder with
`node --max-old-space-size=8192 <script>`. Outputs go to `samples/out/`.

| File | What it is |
|---|---|
| `lib/io.mjs` | STL/PLY readers, weld, STL writer, topology census |
| `lib/render.mjs` | software renderer to PNG, so results can be looked at |
| `lib/scanIndex.mjs` | nearest-point and ray queries on a scan (`three-mesh-bvh`) |
| `lib/align.mjs` | automatic placement helper (stand-in for manual alignment) |
| `lib/subdiv.mjs` | Catmull-Clark with boundaries and creases, as a precomputed weight table |
| `lib/repair.mjs` | scan clean-up for booleans, closing open scans, growing by the gap |
| `lib/blueprint.mjs` | **current** generated blueprint (tooth-shaped caps, 72 quads per tooth) |
| `lib/fit.mjs` | **current** snap: grooves, gum line, laying caps on teeth |
| `lib/bake.mjs` | `bakeCaps` is **current** (one thick shell per cap); `bakeSolids` and `bakeBlueprint` are earlier versions |
| `lib/template.mjs`, `lib/snap.mjs` | first-generation strip template and rigid-fit snap; `fit.mjs` still uses the rigid stage of `snap.mjs` |
| `09-blueprint.mjs` | **current end-to-end run**: blueprint → snap → bake → cut → pictures and numbers |
| `11-diagnose-holes.mjs` | cuts each cap alone, tries bake settings, renders close-ups |
| `10-export-blueprint.mjs` | writes the blueprint as quad OBJ to `blueprints/` |
| `01`–`08` | earlier experiments; `05`–`08` belong to the first-generation pipeline and were not re-run after the blueprint rewrite |

Commands for the current pipeline:

```bash
cd research/grillz && npm install
```

```bash
node --max-old-space-size=8192 09-blueprint.mjs ja-top.stl 3-8 0.8
```

```bash
FIT_ARCH=1 node --max-old-space-size=8192 09-blueprint.mjs ja-top.stl 0-11 0.8
```

```bash
node --max-old-space-size=8192 11-diagnose-holes.mjs
```

Arguments of `09-blueprint.mjs`: scan file, tooth slots (0–11 from R-6 to L-6; `3-8` is the front
six), wall thickness in mm. `FIT_ARCH=1` takes the blueprint's arch from the scan. A new scan needs
`04-place.mjs <scan> <top|bot> <rough biting direction>` first.

**The current pipeline, step by step:**

1. **Blueprint** (`buildBlueprint`). Per tooth a 7 × 13 grid of points (6 quads across, 12 from
   lip-side rim over the biting edge to tongue-side rim). The gum part of each face is mapped onto
   a half disc so the outer quads form a ring along an arched rim. Neighbouring caps share points
   only in a contact zone near the edge. Tooth sizes are textbook averages; the arch is a power
   curve with adjustable width, depth and exponent.
2. **Rigid stage** (`snapCage`). A cap engages if its median distance to the scan is under the snap
   distance (2.5 mm), then moves as a rigid body by point-to-plane ICP.
3. **Grooves** (`findGrooves`). The lip-side surface is sampled along the row of biting-edge
   points; each cap border moves to the nearest dip.
4. **Gum line** (`gumDepth`). Nine vertical profiles across each face; the gum margin is the first
   sharp inward corner followed by an outward rise. The rim is placed 0.3 mm short of it; the caps
   stay joined down to 0.5 mm above the gum tip between teeth.
5. **Laying** (`fitBlueprint`). Every cap point is placed by a horizontal ray onto the tooth at its
   planned position and height. Rays must start in free air (`entryHit`); hits further from the
   cap's own line than a tooth can be are discarded.
6. **Bake** (`bakeCaps`). Subdivide (level 3), move each fine point onto the tooth along its normal,
   smooth lightly. Outside = that surface plus the wall; inside = the same surface 0.4 mm into the
   tooth; a band joins them along the outline. One closed shell per cap; shells are unioned.
7. **Cut.** Scan cleaned, grown by the gap by moving points along angle-weighted normals, converted
   to Manifold once, subtracted.

---

## Part 6. What was tried, and the results

Timings are Node 22 on an Apple M1; nothing has run in a browser. Weights use 13.1 g/cm³ (14k).

**Solved:**

| Thing | Result |
|---|---|
| Load and weld a 3.9 M-triangle STL | 0.8 s |
| Build the query index on the full scan | 1.2 s; 100k nearest-point queries 1.1 s; 100k rays 0.45 s |
| Subdivision re-evaluation after an edit | 0.9 ms at level 3, 3.3 ms at level 4 |
| Snap, 12 caps, current version | 354 ms |
| Scan clean-up + grow by gap + convert to Manifold | 4.7–7.6 s, once per scan and gap |
| Subtract | 1.7–3.8 s |
| Gap in the result | 0.039–0.040 mm (1st–99th percentile) for a 0.04 mm setting |
| Open scans | one artificial test (a scan cut open, closed again with a straight wall and a triangulated cap) cut correctly; no real intraoral scan tested |
| Old slow offset | not used; Manifold's Minkowski offset took about 7 minutes in the old code |

**History of the shape, with the owner's verdict each time:**

1. *Strip template, cage snapped, smoothed, thickened.* A closed solid with an exact gap, but one
   band over all teeth. Verdict: "looks like plaster or wax on top of the teeth", no shape at the
   gums. The weight (36 g for a full arch at 1 mm) was a symptom of that.
2. *Fine surface wrapped onto each tooth before the wall.* Teeth became individually defined and
   the wall even (0.91 / 0.99 / 1.00 mm at 10th / median / 90th percentile for a 1 mm setting).
   Verdict: better outside, still way off; back spilled onto the gum; gum between teeth covered.
3. *Tooth-shaped blueprint with arched rims and notches, rim on the measured gum line.* Verdict:
   asked for more polygons and curvature like the reference.
4. *Blueprint with 72 quads per tooth, rim ring, variable arch.* All 12 caps engage.
5. *Grooves, free-air rays, per-cap shells (current).* Results below.

**Current results, 0.8 mm wall:**

| Run | Snap | Shape, by eye | Pieces | Through-holes | Wall 10th / median / 90th | Weight |
|---|---|---|---|---|---|---|
| `ja-top`, front six | 198 ms | each cap on its own tooth, rim along each gum, gum between teeth free | 14 (one real, rest slivers) | 195 | 0.72 / 0.80 / 0.80 mm | 7.0 g |
| `bartek-gora`, front six | 218 ms | four incisors good; both canines ragged where they overlap a neighbour | 4 | 138 | 0.70 / 0.79 / 0.80 mm | 7.9 g |
| `ja-top`, all twelve | 354 ms | front six good; premolars and molars bad | 30 | 450 | 0.58 / 0.79 / 0.80 mm | 14.7 g |

Pictures: `samples/out/ja-top-blueprint-front6.png`, `ja-top-blueprint-full.png`,
`bartek-gora-blueprint.png`, `ja-top-caps.png` (close-up of each fitted cap), `ja-top-onecap.png`,
`ja-top-closeup.png` (front teeth with height markers every 2 mm).

**Open failures:**

1. **Not a printable solid.** Cutting each cap alone gives 4 through-holes on the best cap and
   17–73 on the others, most on the end caps. No bake setting removes them (wrap on or off, more
   smoothing, shallower inside, lower subdivision). The cause was not found. Suspects: fold-overs
   in the fine surface where cage quads are small or skewed; self-intersection of the inside sheet
   at the thin biting edge; walls of neighbouring caps crossing in the notch.
2. **Premolars and molars.** Rims spike down onto the gum and cusps poke through the wall. The
   gum-line reading, the per-tooth frame (a straight chord between two grooves) and the three-row
   biting edge were all tuned on incisors and do not suit a wide biting table.
3. **Canines at a free end.** Ragged where the cap overlaps the neighbouring tooth; the outer
   groove is sometimes not found.
4. **Tongue-side gum.** Found on all 9 lines on front teeth after the free-air fix, but the values
   (4.6–5.2 mm) are shorter than the lip side (6–8 mm) and may be the first ridge of the tooth, not
   the gum. On back teeth it was found on 4–6 of 9 lines before that fix; not re-measured.
5. **Rim height.** Reads up to about 1 mm short of the visible gum line on the lateral incisors.
6. **Blueprint alone.** From the biting edge it looks like a chain of balls, rounder than the
   reference.
7. **Coverage.** Lower arches not run with the current pipeline. The placement helper failed on
   `bartek-dol.ply`.

**Lessons that cost time:**

- A ray "from outside" on the tongue side of an upper jaw must not start 12 mm away: that point is
  inside the palate of a closed scan, and the first hit is the palate seen from within.
- Generic tooth widths never match; cap borders must be found on the scan, not taken from the
  blueprint.
- Thickness added per fine vertex along normals folds over in the grooves between teeth; so does a
  "top up the thin spots" pass, which made things worse.
- Manifold needs a closed, consistently oriented surface. The scans' "non-manifold edges" were
  zero-area triangles. Manifold evaluates lazily; time a result only after calling `numTri()`.
- Manifold does not resolve self-intersections in its inputs. A self-intersecting solid passes
  `status()` and still yields a result full of handles and slivers.
- Gap by moving scan points 0.04 mm along normals is exact enough and takes about 1 s.

---

## Part 7. How to judge a result

Look first, then measure. Runs to report: `ja-top` front six, `ja-top` all twelve, `bartek-gora`
front six, and at least one lower arch.

By eye, on the rendered pictures:
- the rim follows each tooth's gum line and stops a little short of it, front and back
- the gum between two teeth is uncovered
- every tooth reads as its own cap, with a groove between neighbours
- no metal on the gum, no spikes, no flaps, nothing ragged at the free ends
- the wall looks thin and even; molar cusps are covered

By number, on the cut result:

| Check | Target | Best so far |
|---|---|---|
| Pieces | 1 | 4–30 |
| Through-holes (genus of the main piece) | 0 | 138–450 |
| Wall thickness, 10th percentile | at least 90% of the setting | 88–90% on front six, 73% on full arch |
| Gap, 1st–99th percentile of fitting vertices | 0.035–0.045 mm | 0.039–0.040 mm |
| Snap | under 0.5 s | 0.2–0.35 s |
| Bake plus cut, after the one-off scan preparation | under 10 s | about 2.5–5 s |

---

## Part 8. Directions never tried

Offered as starting points, not as instructions.

- **Build the inside directly, no boolean.** The inside is the fine snapped surface lifted off the
  tooth by the gap. Closed by construction and instant; the fit is only as exact as the fine mesh.
  Not measured.
- **Segment the teeth on the scan first.** Find each tooth's region (curvature, watershed, or
  region growing from the cusps) and use its border as the cap outline, instead of fitting a
  blueprint's outline to a measured gum line. The old code had a curvature region-grow picker; it
  was slow and is slated for removal, but the idea was not tested here.
- **No blueprint at all.** Take the selected tooth regions of the scan, offset them outward by the
  wall, and close the rim. The reference clearly uses a cage, but a cage is not required for a
  first version with full caps only.
- **A signed-distance or voxel route** for the union of caps and the cut, which cannot produce
  slivers or handles from near-coincident surfaces. Cost and accuracy at a 0.04 mm gap unknown.
- **Per-type blueprints and frames** for molars and premolars: a wider biting table with its own
  rows, and a frame taken from the tooth's own shape instead of a chord between grooves.
- **The gum line as a curve on the mesh** (a crease traced around each tooth) instead of nine
  independent vertical profiles.
- **The owner's hand-modelled blueprint**, when it arrives. Requirements given to the owner:
  OBJ or `.blend`, millimetres, quads only; +Y front, +Z biting edge; one open cap per tooth with no
  thickness, wrapping front over edge to back; each cap a face group named R-6…L-6; the open edge
  one continuous loop (the rim); the same topology on every cap if possible; caps either fully
  separate or sharing points only where they should be joined.
- **Later stages, untested:** insertion axis (default the bite-plane normal; suggestion by scoring
  directions in a cone by undercut area) and undercut blockout (keep the scan faces that face the
  insertion direction, wall them off straight down along the axis, cut with that). Published
  splint values: 0.04 mm offset with 0.05 mm retention for retainers; no source found for grillz.

---

## Part 9. Constraints and housekeeping

- Nothing from this work is committed. Untracked: `research/`, `docs/RESEARCH-grillz-designer.md`,
  this file. Modified: `.gitignore` (adds `samples/` and the reference frames).
- `samples/` holds real teeth scans. Rendered pictures of them are personal data too.
- Repo rules from the README that will apply once this moves into the app: client-side only,
  `src/core/` must not import React, three.js only in `core/engine` and `core/io`, heavy geometry
  as pure TypeScript under `core/geometry` run in a worker.
- Libraries considered and rejected: `three-subdivide` (triangles only, no creases),
  `gl-catmull-clark` (no creases or boundary rule, abandoned), an OpenSubdiv WASM build (no crease
  control), `three-bvh-csg` (same input demands as Manifold, self-described experimental), MeshLib
  and Trueform (paid licence for commercial use).
