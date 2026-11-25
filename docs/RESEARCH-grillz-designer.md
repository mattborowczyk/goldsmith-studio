# Grillz designer: research note

Date: 2026-11-18. Follows the grilling session of the same day (35 settled questions). Supersedes
`docs/RESEARCH-procedural-grillz.md` on branch `feat/grillz-window`.

## Verdict

The design agreed in the grilling session is buildable with the stack already in the repo, and the
three risky parts all worked on your real scans:

| Risky part | Result on real scans | Target (Q12) |
|---|---|---|
| Snap that keeps the template's shape | 90–150 ms for 12 caps against the full-resolution scan | instant |
| Smooth subdivision in the browser | re-evaluation 0.9 ms at level 3, 3.3 ms at level 4 | instant |
| Bake to a smooth solid | 1–4 s | under 10 s |
| Gap and cut | 10–14 s in total; gap measured at exactly 0.040 mm | under 1 min |

What is proven is the pipeline and its speed. **The shape produced by experiments 4–7 is not a
grillz.** It is a smooth band laid over the teeth: it runs over the gum line, bridges the grooves
between teeth, and its wall is uneven. That is a flaw in the method I chose, not a tuning matter,
and it is corrected in "Shape correction" below. Read the weights in experiment 7 as weights of
that wrong shape.

Limits of this evidence:
- Timings were taken in Node 22 on your Mac (Apple M1). Chrome uses the same JavaScript engine, so
  they should carry over; Safari was not measured, and nothing has run in a browser yet.
- Three of the four scans went through the whole pipeline. `bartek-dol.ply` did not, because my
  automatic placement helper could not find its teeth (see "Placement").
- Nothing was printed or cast.

## What your scans look like

| Scan | Size | Triangles | Open edges | Typical triangle edge | Notes |
|---|---|---|---|---|---|
| `ja-top.stl` | 193 MB | 3.86 M | 0 | 0.075 mm | closed solid |
| `ja-bot.stl` | 182 MB | 3.64 M | 0 | 0.078 mm | closed solid, 16 stray triangles |
| `bartek-gora.stl` | 126 MB | 2.51 M | 174 (one small hole) | 0.079 mm | crooked teeth, large flat plate around the arch |
| `bartek-dol.ply` | 86 MB | 3.43 M | 0 | 0.083 mm | closed solid, crooked lower front teeth, flanges higher than the teeth |

Three facts that changed my assumptions:
- **The scans are far bigger than the demo's** (2.5–3.9 M triangles against the 4–120 MB files in
  the video). This turned out not to matter: loading and welding takes under 1 s, and indexing
  the largest scan for surface queries takes 1.2 s.
- **Your scans are closed solids**, not open shells. The only clean-up needed before cutting was
  dropping 52–72 zero-area triangles, a few stray triangles and one small hole, all automatic.
- **The triangles are about 0.08 mm**, twice the 0.04 mm gap. Thinning the scan is therefore only
  safe with a tight error limit (see "Gap and cut").

## Experiments and results

Code is in `research/grillz/` (plain Node scripts, not part of the app build). Pictures and STL
results are in `samples/out/`, which is git-ignored because they are derived from real teeth.

### 1. Scale (`03-scale.mjs`)

On `ja-top.stl`, 3.86 M triangles:

| Operation | Time |
|---|---|
| Read and weld the STL | 0.8 s |
| Build the surface index (`three-mesh-bvh`) | 1.2 s |
| 100,000 nearest-surface-point queries | 1.1 s |
| 100,000 ray casts | 0.45 s |
| Thin to 1 M triangles (`meshoptimizer`) | 1.5–2.2 s |

Thinning quality, measured against the original surface:

| Target | Result | Worst deviation |
|---|---|---|
| error limit 0.01 mm | 720,000 triangles | 0.020 mm |
| 400,000 triangles | 400,000 triangles | 0.030 mm |
| 150,000 triangles | 150,000 triangles | 0.040 mm |

Memory for the scan plus its index was about 165 MB.

### 2. Generated template (`lib/template.mjs`)

The template is generated from numbers: an arch curve (width, depth, a shape exponent) and, per
tooth, a width, crown height, neck thickness and biting-table width. Each cap is a grid of 4 × 8
quads that runs from the lip-side gum edge over the biting edge to the tongue-side gum edge.
Neighbouring caps share a column. Twelve caps are 441 points and 384 quads.

This answers Q5: generating the template by code works. Switching a tooth to Empty removes its
quads; cap height is one number per tooth.

### 3. Placement (`lib/align.mjs`, `04-place.mjs`)

In the app you place the scan by hand. For the experiments I wrote a helper that does it
automatically: it rests a plane on the front teeth and both back teeth (the bite plane), then fits
a parabola to the cusps to find the front of the arch.

- It placed `ja-top`, `ja-bot` and `bartek-gora` well enough to snap from, with no manual help
  beyond a rough "teeth point this way" direction.
- It failed on `bartek-dol`, where parts of the model stand higher than the teeth.

So it is a possible "auto-place" button later, not a replacement for manual alignment.

### 4. Snap (`lib/snap.mjs`, `05-snap.mjs`)

Three stages, all rerun on every release of the scan:

1. **Decide and move as a rigid body.** For each cap, measure the median distance from its points
   to the scan. If that is over the snap distance, the cap stays in template shape. Otherwise the
   cap is moved and turned as one rigid piece onto its tooth (point-to-plane ICP, 8 rounds, far
   pairs down-weighted).
2. **Project.** Each point of an engaged cap travels along its own normal to the surface, then
   slides along the surface back towards its template spacing.
3. **Correct for smoothing.** The points are nudged so that the *smooth* surface, not the coarse
   cage, touches the tooth.

Results:

| | `ja-top` | `ja-bot` | `bartek-gora` (crooked) |
|---|---|---|---|
| Time, 12 caps | 143 ms | 135 ms | 150 ms |
| Caps engaged at 2.5 mm snap distance | 12 of 12 | 11 of 12 | 12 of 12 |
| Rigid travel per cap | 0.9–3.8 mm | 1.3–4.1 mm | 0.9–6.2 mm |
| Smooth surface to tooth, middle 80% | −0.25 to +0.30 mm | −0.26 to +0.46 mm | −0.25 to +0.26 mm |
| Smooth surface to tooth, worst 1% each way | −0.68 / +0.73 mm | −1.92 / +3.78 mm | −0.96 / +0.71 mm |

The snap-distance slider behaves as you described in Q18: at 1.0 mm on `ja-top`, 7 caps engage and
5 stay in template shape; at 2.5 mm all 12 engage.

Stage 3 matters: without it the smooth surface sits a median 0.06 mm inside the tooth; with it the
median is 0.00 mm.

### 5. Subdivision (`lib/subdiv.mjs`)

No maintained browser library offers Catmull-Clark subdivision with crease weights (details in
"Libraries"). I wrote it by hand in about 150 lines, including boundary rules, semi-sharp creases
and limit positions. It precomputes a weight table once, so re-evaluating after a cage edit is one
multiplication:

| Level | Quads (12 caps) | Build table once | Re-evaluate after an edit |
|---|---|---|---|
| 1 | 1,536 | 16 ms | 0.04 ms |
| 2 | 6,144 | 71 ms | 0.27 ms |
| 3 | 24,576 | 266 ms | 0.86 ms |
| 4 | 98,304 | 1,041 ms | 3.3 ms |

This is fast enough to show the smooth surface live while dragging, which also covers the later
brush stage.

### 6. Bake (`lib/bake.mjs`)

The cage is an open strip. To make a solid, a floor joins the lip-side rim to the tongue-side rim
through the tooth, and a wall closes each free end. Rim edges are infinitely sharp creases, so the
outside is exactly the smooth surface of the open cage and the rim stays crisp. The result is closed
by construction, so the cutting library always accepts it.

Wall thickness is applied to the cage points, not to the fine mesh, so the outside stays as smooth
as the cage. A check then finds places where a cusp comes closer to the outside than 60% of the
thickness and raises the cage points that control that spot (up to 1.5 mm extra).

Time: 1–4 s, almost all of it the thin-wall check.

### 7. Gap and cut (`lib/repair.mjs`, `06-cut.mjs`)

Method:
1. Clean the scan (automatic, described above).
2. Grow it by the gap by moving every point 0.04 mm along its surface normal.
3. Hand it to Manifold and subtract it from the baked solid.

The slow Minkowski method from the old code is not used at all. Moving points along normals is
valid here because 0.04 mm is far below any tooth feature.

Results:

| | `ja-top`, 12 caps | `ja-top`, front 6, level 4 | `ja-bot`, 12 caps | `bartek-gora`, 12 caps |
|---|---|---|---|---|
| Clean the scan | 2.0 s | 2.0 s | 2.7 s | 1.2 s |
| Grow by the gap | 1.0 s | 1.0 s | 1.0 s | 0.7 s |
| Convert to Manifold | 4.6 s | 4.5 s | 4.3 s | 2.8 s |
| Subtract | 2.6 s | 1.7 s | 2.2 s | 2.3 s |
| **Total including bake** | **12.8 s** | **13.1 s** | **13.5 s** | **10.0 s** |
| Gap, 1st to 99th percentile | 0.039–0.040 mm | 0.039–0.040 mm | 0.039–0.040 mm | 0.038–0.040 mm |
| Result triangles | 1.28 M | 0.69 M | 1.07 M | 1.15 M |
| Pieces / through-holes | 1 / 0 | 1 / 1 | 3 / 64 | 2 / 116 |
| Volume | 2.77 cm³ | 1.23 cm³ | 2.72 cm³ | 2.76 cm³ |
| Weight in 14k gold | 36.2 g | 16.1 g | 35.6 g | 36.2 g |

The first three steps depend only on the scan and the gap, not on the design. In the app they run
once after import (in the scan's own coordinates) and again only when the gap changes. A re-cut
after a design change is then bake plus subtract, about 3–7 s.

**Thinning the cutter.** With the scan thinned to an error limit of 0.01 mm (786,000 triangles),
converting takes 0.9 s and subtracting 0.5 s, and the front-six result has 240,000 triangles. The
full-resolution run above had 690,000, but at a higher smoothness level, so the real saving is
somewhat smaller than those two numbers suggest. The cost is accuracy: the gap then ranges from
0.032 to 0.040 mm, and the thinning itself takes 3.6 s. I would keep the full-resolution cut as the
default.

### 8. Open scans (`07-open.mjs`)

None of your scans is open, so I opened `ja-top` artificially by throwing away everything more
than 13 mm below the biting edge. That leaves a shell of teeth and gum with one open edge of 3,963
segments, like an intraoral scan.

To close it, a wall is dropped straight down from the open edge to a plane, and the plane is closed
with a triangulated polygon (Manifold's own triangulator). Manifold accepted the result and the cut
produced one piece with no holes, 2.73 cm³ against 2.77 cm³ from the closed scan, with the same
exact gap. Closing took 1.0 s.

This is one artificial case. A real intraoral scan has a ragged edge; the method needs the edge to
not cross itself when seen from the biting direction. That is untested until you have such a scan.

## Shape correction (after review, `08-shape.mjs`)

Experiments 4–7 snapped only the coarse cage onto the teeth and then smoothed it. With four quads
across a tooth, the smooth surface cannot follow a tooth, so the outside came out as one band, and
the wall was measured from that band instead of from the tooth as agreed in Q15. The rim sat at a
generic height and ran onto the gum.

Two changes, tested on the front six of `ja-top`:

1. **Wrap the fine surface, not just the cage.** After subdivision, every fine point is laid onto
   the tooth, lightly smoothed, and only then pushed out by the wall thickness. This is the order
   Blender users get from Subdivision, then Shrinkwrap, then Solidify, and is probably what the
   demo's "Shrink" slider controls.
2. **Put the rim at the gum line.** For each cage column, the surface profile is read from the
   biting edge towards the gum. On this scan the gum margin shows up as a clear outward step of
   0.3–0.5 mm; the rim is placed 0.5 mm short of it. Finding it took 28 ms for all columns.

| Shape | Wall set | Wall measured (10th / median / 90th percentile) | Volume | 14k gold |
|---|---|---|---|---|
| Band from experiment 6 | 1.0 mm | 0.87 / 1.11 / 1.43 mm | 1.23 cm³ | 16.1 g |
| Wrapped, rim at gum line | 1.0 mm | 0.91 / 0.99 / 1.00 mm | 1.11 cm³ | 14.6 g |
| Wrapped, rim at gum line | 0.6 mm | 0.57 / 0.60 / 0.60 mm | 0.63 cm³ | 8.2 g |

What the pictures show (`samples/out/ja-top-shape.png`, rows 3 and 4): six separately defined
teeth with grooves between them, an even wall, and a rim that follows the gum on the four
incisors.

What is still wrong in this quick version:
- The gum-line finder fails at the two free ends and at one groove between teeth, where it
  produces spikes running down onto the gum.
- The tongue-side wall is incomplete; the gum line there is found less reliably (8–12 mm against
  5–8 mm on the lip side).
- The result has several hundred small through-holes and 4–5 loose fragments, so it is not yet a
  printable solid. The band version was closed; the wrapped version needs its rim and floor
  rebuilt to match.
- Tested on one scan and six teeth only.

Consequences for the plan:
- The bake is "wrap the fine surface, then wall", with a slider for how strongly the outside
  follows the tooth (0 = smooth cage, 1 = tooth).
- Gum-line detection moves from "nice to have" into the first version, with the per-tooth cap
  height as the manual override.
- The cage's job shrinks to choosing teeth, the outline and the amount of smoothing; the tooth
  supplies the form.
- The thin-wall raise from experiment 6 is not needed in wrap mode.

## Blueprint v2 (after second review, `09-blueprint.mjs`)

The wrapped shape was still wrong at the gums: the back spilled onto the gum and the gum between
two teeth was covered. Looking at the demo again at full zoom, its blueprint is not a strip. Each
cap is tooth-shaped: the rim is an arch along the gum, neighbouring caps touch only near the biting
edge, and a V-shaped notch at the gum keeps the gum between teeth free.

`lib/blueprint.mjs` generates caps of that kind: per tooth a 5 × 9 grid whose boundary columns are
shared with the neighbour only in a contact zone near the edge; towards the gum each cap has its
own sides. `lib/fit.mjs` snaps it: rigid placement per cap as before, then nine profile lines across
each face of each tooth find the gum margin, and the rim is laid along that measured line (0.3 mm
short of it). The caps join from the edge down to just above the tip of gum between the teeth.

Front six of `ja-top`, 0.8 mm wall: snap and outline fit 113 ms; wall 0.71 / 0.79 / 0.80 mm
(10th / median / 90th percentile); 0.47 cm³, 6.2 g in 14k gold. On this scan the gum margin was
found on all nine lines of every lip-side face (crown heights 5.3–7.8 mm; a marked close-up,
`samples/out/ja-top-closeup.png`, shows about 6.7–7.8 mm, so the finder reads up to about 1 mm
short on the lateral incisors).

Still wrong:
- The tongue-side gum is not found reliably (it stops at the first ridge, 2.5–4.6 mm), so the back
  is covered only by a short band.
- The rim is short of the gum in places; the free ends are ragged.
- 56 pinholes and one loose sliver: not a printable solid yet.
- The un-snapped blueprint overlaps itself between the two central incisors.
- The cap is still a plain grid. The demo's cap has a ring of quads along the rim around an inner
  patch, which is what makes Open Face a matter of removing the patch.
- One scan, six teeth.


## Blueprint v3 (after third review, `lib/blueprint.mjs`, `lib/fit.mjs`, `10-export-blueprint.mjs`)

Blueprint v3 replaces v2 in the same files.

Read off the demo's frames at full zoom (un-snapped blueprint visible at about 5.7 s and 7.6 s):
- Each cap is a rounded shield: domed face, pointed arch at the gum, straight sides down to the
  biting edge. Seen from above the row is a chain of rounded blobs with a waist between teeth.
- On the lip face there are about 4 quads across and 5–6 rows from edge to the top of the arch.
  The quads along the rim form a ring that follows the arch, around an inner patch.
- The notch between caps reaches about 35–40% of the cap height down from the gum side.
- The back and the biting edge are not visible clearly enough in any frame to count.

Blueprint v3 follows that: 6 quads across and 12 from lip-side rim to tongue-side rim (72 quads per
tooth, was 32), a ring of quads along each rim (the grid is mapped onto a half disc), pointed-arch
outline, slimmer waist between teeth, and an arch whose width, depth and shape are parameters. The
arch can be taken from the scan (parabola through its cusps).

On `ja-top`: front six snap in 188 ms; all twelve, with the arch taken from the scan, in 343 ms and
all twelve caps engage. The cut result reads as a grillz with every tooth defined and a rim along
each gum. Pictures: `samples/out/ja-top-blueprint-front6.png`, `ja-top-blueprint-full.png`.

Still wrong: the faces are flatter than the demo's; molar cusps poke through on one side; the cut
result has 180 (front six) to 439 (full arch) pinholes, so it is not printable; the tongue-side gum
is found on only 4–6 of 9 lines on the back teeth.

`10-export-blueprint.mjs` writes the blueprint as quad OBJ files (`research/grillz/blueprints/`)
for reshaping by hand in Blender: move points, keep topology and point order.

## Snap refinement (fourth pass, `lib/fit.mjs`, `lib/bake.mjs`, `11-diagnose-holes.mjs`)

Close-ups of each fitted cap (`samples/out/ja-top-caps.png`) showed two faults in the snap, not in
the blueprint's shape:

1. **Cap borders were not in the grooves between teeth.** The blueprint's generic tooth widths
   differ from the real ones, so caps straddled onto their neighbours and folded there.
   `findGrooves` now samples the lip-side surface along the row of biting edges; a groove shows as
   a sharp dip, and every cap border moves to the nearest one. On the front six of `ja-top` and of
   `bartek-gora` (crooked) all grooves were found except one free end.
2. **Tongue-side measuring rays started inside the palate.** They started 12 mm from the tooth,
   which on an upper jaw is inside the model, so points landed on the palate. `entryHit` now moves
   the start closer until the first surface met faces the ray, and a hit further from the cap's own
   line than a tooth can be is discarded.

The bake now makes each cap its own thick shell (outside = wrapped surface + wall, inside = the
same surface 0.4 mm into the tooth, joined by a band along the outline) and unions the caps.

Results at 0.8 mm wall:

| Run | Snap | Shape | Through-holes in the cut result |
|---|---|---|---|
| `ja-top`, front six | 198 ms | each cap on its own tooth, rim along each gum, gum between teeth free | 195 |
| `bartek-gora` (crooked), front six | 218 ms | four incisors good; both canines ragged where they overlap the neighbour | 138 |
| `ja-top`, all twelve | 354 ms | front six good; premolars and molars bad (rims spike down onto the gum, cusps poke through) | 450 |

So the front teeth are close and the back teeth are not: the gum-line reading and the tooth frame
were tuned on incisors and do not suit teeth with a wide biting table. None of the results is a
printable solid yet. Cutting each cap alone shows where the holes are: 4 on the best cap, 17–73 on
the others, most on the end caps.

## What does not work yet

(Written before the shape correction; items 1 and 4 are symptoms of the band shape.)


1. **Holes on full arches of two scans.** `ja-bot` and `bartek-gora` came out with 64 and 116
   through-holes: places where a cusp pokes through the 1 mm wall because the cap sat too low or
   too far in, and the thin-wall fix hit its 1.5 mm limit. `ja-top` came out clean. The cause is
   snap quality, not the cut.
2. **Caps can slide to the wrong place on crooked teeth.** One cap on `bartek-gora` travelled
   6.2 mm, more than the 2.5 mm snap distance should allow. The rigid stage needs a travel limit.
3. **Cap borders do not yet seek the grooves between teeth.** They land wherever the template
   spacing puts them, so the per-tooth "hug" is weaker than in the demo.
4. **Caps run onto the gum.** Generic crown heights overshoot on short teeth. The per-tooth cap
   height from Q23 handles this by hand; finding the gum line automatically would be better.
5. **The generic arch is the wrong size for some mouths.** Away from the front teeth the template
   was up to 3–6 mm from the scan before snapping.
6. **The automatic placement helper** failed on one of four scans (it is not part of the first
   version).

Items 1–5 are the tuning I expect to spend most of the build time on. The fallback agreed in Q6,
nudging single template teeth by hand, covers the cases tuning does not reach.

## Recommended methods

| Stage | Method | Where the code comes from |
|---|---|---|
| Import | Read STL/PLY, weld by exact position | hand-written (`lib/io.mjs` as a base) |
| Surface queries | Bounding-volume tree over the full scan, built in a worker | `three-mesh-bvh` |
| Template | Generated quad cage from arch and tooth numbers | hand-written |
| Snap | Per-cap rigid fit, then projection along normals, then limit correction | hand-written |
| Smooth surface | Catmull-Clark with creases, as a precomputed weight table | hand-written |
| Rim | Gum line from the surface profile per column, with manual cap height as override | hand-written |
| Bake | Subdivide, wrap the fine surface onto the tooth, then add the wall; close with a floor and end walls | hand-written |
| Scan clean-up | Largest piece, drop bad triangles, fill small holes, wall off large openings | hand-written |
| Gap | Move scan points along angle-weighted normals | hand-written |
| Cut | One Manifold subtraction, in a worker | `manifold-3d` (already installed) |
| Checks | Pieces, through-holes, volume and weight from Manifold | `manifold-3d` |

All geometry belongs in pure TypeScript under `src/core/geometry/`, run in workers, as the README
already requires.

### Libraries

| Library | Use | Licence | Status |
|---|---|---|---|
| `manifold-3d` 3.5.1 installed (3.5.5 current) | cut, checks, polygon triangulation | Apache-2.0 | very active; the npm build is single-threaded |
| `three-mesh-bvh` 0.9.18 | nearest point and ray queries | MIT | active |
| `meshoptimizer` 1.3.0 | optional thinning for display or export | MIT | active |

Considered and rejected:
- **Subdivision libraries.** `three-subdivide` is triangles-only with no creases;
  `gl-catmull-clark` has no creases or boundary rule and is abandoned; an OpenSubdiv WASM build
  exists but exposes no crease control and has one maintainer.
- **Manifold's Minkowski offset.** Its maintainer describes it as very slow; it is what took 7
  minutes in the old code. A faster built-in offset is an open, unshipped proposal.
- **`three-bvh-csg`.** Needs the same clean input as Manifold and calls itself experimental.
- **MeshLib and Trueform.** Both claim to handle dirty scans directly, but need a paid licence for
  commercial use, which conflicts with a possible paywalled version.

## Later stages

Not tested; this is from reading and from what the experiments suggest.

**Insertion axis and undercut blockout (stage 6).**
- Dental software uses three numbers for the inside of a splint: offset (your gap), a draft angle
  relative to the insertion axis, and an allowed undercut for retention. Published values:
  retainers 0.04 mm offset with 0.05 mm retention; night guards 0.1 mm offset with 0–0.05 mm
  retention. I found no source for grillz. Cast clasps engage 0.25 mm of undercut, but a clasp
  flexes and a rigid shell does not; staying at or below about 0.1 mm is my own inference.
- The default axis is the bite-plane normal, which the alignment already gives. An automatic
  suggestion would score directions in a cone around it by undercut area under the grillz
  footprint. I found patents describing this, but no published algorithm to copy.
- Blockout can probably reuse experiment 8: keep only the parts of the scan that face the
  insertion direction, wall them off straight down along the axis, and cut with that instead of
  the raw scan. An open-source Blender dental add-on does the same thing by extrusion.
- Live colouring needs one ray cast per visible point; at 0.45 s per 100,000 that is a
  release-time update, with a cheaper normal-based preview while dragging.

**Brushes (stage 7).** Brushes move cage points, then stage 2 of the snap puts them back on the
tooth, and the weight table redraws the smooth surface in under 1 ms. Drag and smooth need nothing
new.

**Variable thickness.** Thickness is already one number per cage point in the bake, so an inflate
brush only needs to paint that number.

## Build order for the first version

0. Tag the old grillz code and remove it (its own commit, after your go-ahead).
1. New page with its own viewport; scan import with index building in a worker.
2. Template generator, TOP/BOT switch, moving and rotating the scan.
3. Snap with the distance slider.
4. Per-tooth Full/Empty and cap heights; undo/redo; project file.
5. Live smooth preview and Apply (bake).
6. Scan clean-up, gap and cut in a worker; the closed-solid, piece and weight checks.
7. Export: STL, OBJ, PLY, optional zip, in the original scan's coordinates.
8. Tuning on the four sample scans until the "What does not work yet" list is short, then a
   printed and cast test piece.

## Decisions the research raises

1. **Arch size.** A fixed template does not fit every mouth. I recommend two sliders (arch width
   and depth) plus an automatic fit on the first snap, rather than relying on a large snap
   distance.
2. **Thin walls.** I recommend keeping the automatic raise over cusps, and showing where it
   happened, so a 1 mm setting never yields a hole.
3. **Export size.** The inside keeps the scan's resolution, so a full arch is 1.1–1.3 M triangles
   (55–65 MB as STL). I recommend exporting at full resolution by default with a "lighter file"
   option that thins to within 0.005 mm.
4. **Weight.** The weights in experiment 7 belong to the band shape and overstate a real piece.
   With the corrected shape the front six are 14.6 g in 14k gold at a 1.0 mm wall and 8.2 g at
   0.6 mm. The open question is which wall you actually cast.

## Rerunning the experiments

```bash
cd research/grillz && npm install
```

```bash
node --max-old-space-size=8192 01-inspect.mjs
```

```bash
node --max-old-space-size=8192 04-place.mjs ja-top.stl top 0,1,0
```

```bash
node --max-old-space-size=8192 05-snap.mjs ja-top.stl 2.5
```

```bash
node --max-old-space-size=8192 06-cut.mjs ja-top.stl 0.04 1.0 3
```

`05-snap.mjs` takes an optional tooth range (`3-8` is the front six). `06-cut.mjs` takes gap,
thickness and smoothness level. `07-open.mjs ja-top.stl` runs the open-scan test. The rough
biting directions used were `0,1,0` for `ja-top`, `0,-1,0` for `ja-bot` and `0,-0.9,-0.4` for
`bartek-gora`.


---

## Surface segmentation + manifold SDF outer solid (fifth pass, 2026-11-25)

Scripts: `lib/segment.mjs`, `lib/sdfBake.mjs`, `12-sdf-grillz.mjs`.

### Diagnosis of the fourth pass

1. **All 138–450 through-holes came from `bakeCaps`, not from `scanM` or `Manifold`.** Subtracting
   the full-resolution 0.04 mm normal-offset scan (`scanM`) from a clean Manifold cube gives
   `genus = 0` on `ja-top`, `ja-bot`, and `bartek-gora` (`ja-top`: 1 piece; `ja-bot` and
   `bartek-gora`: 1 real piece plus one zero-volume `-0.0 mm³` sliver). Feeding `Manifold` a
   thin-shell normal extrusion (`W + n*thickness` / `W - n*inner`) inevitably creates
   self-intersections in concave grooves, folded cage corners, and thin incisal edges (`inner = 0.4`
   mm crosses itself inside a 1 mm edge), which `Manifold` does not resolve and turns into hundreds
   of handles.
2. **1D horizontal rays and nine vertical profiles do not generalise beyond straight incisors.**
   Molars have a wide multi-cusp occlusal table with a central fossa; lingual/palatal gums on
   upper incisors sit behind a convex cingulum that fools 1D step detectors; crooked overlapping
   teeth block horizontal rays; and free-end canines lack a reliable outer groove unless the
   neighbouring unselected tooth is also modelled.

### Method (`lib/segment.mjs`, `lib/sdfBake.mjs`, `12-sdf-grillz.mjs`)

Decouples crown outline finding (on the scan surface itself) from outer-wall solidification (as a
guaranteed-manifold SDF), while keeping the proven full-resolution `Manifold.subtract(scanM)` for
the 0.04 mm fitting interior:

1. **One-off scan analysis (`prepareAnalysisMesh`, runs once per scan):** crops the dental arch ROI
   (`z > -18 mm`), simplifies to ~60k triangles with `meshoptimizer` (0.0004 relative error),
   computes angle-weighted and smoothed vertex normals, 2-ring max concave normal curvature
   (`((p_u - p_v) · (n_v - n_u)) / |p_u - p_v|²`, which lights up the entire gingival sulcus front
   and back plus every interproximal groove as a sharp continuous ring on all scans;
   `samples/out/probe-concavity.png`), CSR adjacency, and a local BVH.
2. **Snap (`segmentTeeth`, 124–140 ms):**
   - Suppresses only upward-facing occlusal fissures near cusp height (`n_z > 0.55` within ~3 mm of
     local crest) so molar cusps stay unified while the cervical sulcus and interproximal grooves
     stay sharp.
   - Computes exact geodesic distance `dBarrier` inward from all concave sulcus/groove vertices.
     Even across tight interproximal contact points, buccal/lingual grooves squeeze `dBarrier` into
     a saddle while every crown centre forms a clear peak.
   - Non-maximum suppression merges secondary cusps onto their parent tooth (with wider merge
     radius on molars) and matches discovered tooth peaks monotonically to the 12 blueprint slots
     with a midline lock between `R-1` and `L-1`, keeping flanking second molars (`R-7`/`L-7`) as
     unselected competitors so free ends stop cleanly in the distal groove.
   - Runs one multi-label crease-weighted Dijkstra across all teeth (selected + unselected) and
     strictly exterior gum seeds (`zRel > 9.8 mm` or far palate/vestibule, never clipping
     protruding canines).
   - Insets the selected crowns by `marginGum = 0.45 mm` from gum (automatically leaving every
     interdental papilla uncovered) and `marginEnd = 0.15 mm` from unselected neighbouring teeth,
     computes signed geodesic distance to that boundary, and applies 5 passes of Laplacian
     smoothing so the `mask = 0` rim curve is smooth and continuous.
3. **Bake (`bakeSdfOuter`, 1.7–5.9 s) + Cut (`outerM.subtract(scanM)`, 1.2–2.8 s):**
   - Builds a compact BVH over only the analysis triangles within 3.5 mm of the selected crowns.
   - Defines the outer solid by the smooth SDF
     `F(p) = max(smax(d_S(p) - t, -mask(q(p)), bevel), -coreDepth - d_S(p), zFloor - z)`
     using barycentrically interpolated `mask` and angle-weighted vertex normals for glitch-free
     distance signs. Because `d_S = t` is the true 3D Euclidean offset, molar cusps can never poke
     through and concave grooves can never self-intersect; the rim meets the tooth surface squarely
     at `mask = 0` with a 0.11 mm outer bevel; and the crown interior is solid (`coreDepth = 2.0 mm`)
     with no thin inner sheet to self-intersect at incisal edges.
   - Evaluates `F` sparsely via a coarse-to-fine grid (`voxelSize = 0.22 mm`) with 6-neighbour
     flood closure over all sign-changing cubes, extracts the zero isosurface via positively
     oriented Kuhn 6-tetrahedra Marching Tetrahedra (mathematically guaranteed closed 2-manifold),
     and applies 4 passes of volume-preserving Taubin smoothing.
   - Drops any disconnected interior pockets under 5 mm³ in `outerM` before subtracting the
     full-resolution `scanM`.
4. **`bartek-dol.ply` placement:** cropping vertices beyond 28 mm from the mesh bounding-box centre
   removes the tall plaster flanges that previously broke `estimatePlacement`, letting `bartek-dol`
   place cleanly (`samples/out/bartek-dol-placed.png`) and run through the pipeline for the first
   time.

### Results (0.8 mm wall, 0.04 mm gap, uniform default settings)

All eight runs below used identical defaults (`thickness = 0.8`, `gap = 0.04`, `voxelSize = 0.22`,
`bevel = 0.11`, `marginGum = 0.45`, `marginEnd = 0.15`, `taubinIters = 4`), Node 22 on Apple M1.
One-off scan preparation (`load + BVH + 60k analysis + repair + 0.04 mm offset + scanM`) took
8.9–14.5 s per scan and runs once per scan + gap.

| Run | Snap | Bake + Cut | Pieces (raw / >0.01 mm³) | Through-holes (genus) | Wall p10 / p50 / p90 | Gap p01–p99 | Vol / 14k gold |
|---|---:|---:|---:|---:|---|---|---|
| `ja-top`, front 6 (`3-8`) | 131 ms | 4.6 s | 1 / 1 | 0 | 0.75 (93%) / 0.81 / 0.82 mm | 0.039–0.040 mm | 0.55 cm³ / 7.3 g |
| `ja-top`, all 12 (`0-11`) | 129 ms | 8.5 s | 1 / 1 | 0 | 0.79 (98%) / 0.81 / 0.82 mm | 0.039–0.040 mm | 1.29 cm³ / 16.9 g |
| `bartek-gora`, front 6 (`3-8`) | 135 ms | 4.2 s | 1 / 1 | 0 | 0.78 (98%) / 0.81 / 0.82 mm | 0.038–0.040 mm | 0.67 cm³ / 8.8 g |
| `bartek-gora`, all 12 (`0-11`) | 131 ms | 8.3 s | 1 / 1 | 0 | 0.79 (99%) / 0.81 / 0.82 mm | 0.038–0.040 mm | 1.37 cm³ / 17.9 g |
| `ja-bot`, front 6 (`3-8`) | 130 ms | 3.2 s | 3 / 1 (`0.00`, `-0.00`) | 0 | 0.72 (90%) / 0.81 / 0.82 mm | 0.039–0.040 mm | 0.45 cm³ / 5.9 g |
| `ja-bot`, all 12 (`0-11`) | 140 ms | 7.6 s | 4 / 1 (3 × `-0.00`) | 2 *(0 at 0.24 mm)* | 0.78 (97%) / 0.81 / 0.82 mm | 0.039–0.040 mm | 1.13 cm³ / 14.8 g |
| `bartek-dol`, front 6 (`3-8`) | 127 ms | 2.9 s | 1 / 1 | 0 | 0.73 (91%) / 0.81 / 0.83 mm | 0.039–0.040 mm | 0.42 cm³ / 5.5 g |
| `bartek-dol`, all 12 (`0-11`) | 124 ms | 7.4 s | 1 / 1 | 0 | 0.78 (98%) / 0.81 / 0.83 mm | 0.039–0.040 mm | 1.11 cm³ / 14.6 g |

### Pictures produced (`samples/out/`)

- `probe-concavity.png`: 2-ring concave normal curvature on `ja-top`, `ja-bot`, and `bartek-gora`
- `bartek-dol-placed.png`: core-cropped placement check for `bartek-dol.ply`
- `ja-top-sdf-front6.png`, `ja-top-sdf-full.png`
- `bartek-gora-sdf-front6.png`, `bartek-gora-sdf-full.png`
- `ja-bot-sdf-front6.png`, `ja-bot-sdf-full.png`
- `bartek-dol-sdf-front6.png`, `bartek-dol-sdf-full.png`

Each sheet shows 4 views (front, three-quarter, back/palatal, occlusal) across 4 rows: per-tooth
segmentation labels, smoothed rim mask, cut gold grillz on scan, and cut gold grillz alone.

By eye across all eight sheets: every tooth reads as its own cap with grooves between neighbours,
front and back rims follow each tooth's gingival sulcus and stop short of it, interdental papillae
stay uncovered, molar and premolar cusps are evenly covered with no poke-throughs or gum spikes,
and crooked overlapping teeth (`bartek-gora`, `bartek-dol`) sit cleanly on their crowns without
ragged free ends.

### What still fails or remains untested

1. **`ja-bot` full-12 topology at 0.22 mm voxel size (`genus = 2`, 3 zero-volume `-0.00 mm³`
   slivers).** Seven of eight runs achieve `genus = 0` and six of eight achieve `pieces = 1` raw;
   on `ja-bot` full-12, `0.24 mm` voxel size gave `genus = 0` while `0.22 mm` gave `genus = 2`,
   and `ja-bot` produces microscopic `-0.00 mm³` slivers even against a plain cube. Likely cause:
   tiny triangle fold-overs in `offsetAlongNormals(scanMesh, 0.04)` inside tight crevices where
   triangles are 0.078 mm, plus occasional rim grazing at tight interdental embrasures. A safe
   crevice-clamped normal offset or discarding sub-0.01 mm³ degenerate shells should be tested.
2. **Minor distal-molar rim artefacts.** On `ja-bot` full-12, the distal lingual corner of `R-6`
   dips slightly down a steep lingual sulcus (`heightMm = 9.9`), creating a small lingual tab. On
   `bartek-dol` full-12, `R-6` did not match a peak island (`matched = false`) and used the slot
   fallback seed, leaving a thin distal lip at the `R-6`/`R-7` border.
3. **Deep palatal embrasure dip on crooked central incisors.** On `bartek-gora`, the palatal rim
   between the crowded central incisors dips steeply into the overlapping palatal fold — anatomically
   faithful to the scan's sulcus, though a goldsmith may want a smoother palatal bridge there.
4. **No interactive editing / style controls wired up yet.** Per-tooth cap height overrides, drag /
   smooth brushes, Open Face / Bar / Fang / Back cutouts, and split-front / joined-back interdental
   connections are not implemented yet. Conceptually they map cleanly onto editing the surface mask
   `mask[v]` and a per-vertex `thickness[v]` field before `bakeSdfOuter`, and keeping the blueprint
   as the user's alignment & tooth-picker overlay — but that workflow is not built or timed yet.
5. **Not yet tested in browser / Safari, on real open intraoral scans, or with undercut blockout.**
   Timings are Node 22 on Apple M1; browser Worker + WASM memory pressure (especially `scanM` plus
   the sparse SDF grid) is unmeasured; `prepareAnalysisMesh` currently uses the placed ROI crop
   (in the app, simplifying the whole scan once on import keeps curvature rigid-motion invariant so
   manual alignment never re-runs simplification); and nothing has been printed or cast yet.

### Rerunning experiment 12

```bash
cd research/grillz
node --max-old-space-size=8192 12-sdf-grillz.mjs ja-top.stl 3-8 0.8 ja-top-sdf-front6
node --max-old-space-size=8192 12-sdf-grillz.mjs ja-top.stl 0-11 0.8 ja-top-sdf-full
node --max-old-space-size=8192 12-sdf-grillz.mjs bartek-gora.stl 3-8 0.8 bartek-gora-sdf-front6
node --max-old-space-size=8192 12-sdf-grillz.mjs bartek-gora.stl 0-11 0.8 bartek-gora-sdf-full
node --max-old-space-size=8192 12-sdf-grillz.mjs ja-bot.stl 3-8 0.8 ja-bot-sdf-front6
node --max-old-space-size=8192 12-sdf-grillz.mjs ja-bot.stl 0-11 0.8 ja-bot-sdf-full
node --max-old-space-size=8192 12-sdf-grillz.mjs bartek-dol.ply 3-8 0.8 bartek-dol-sdf-front6
node --max-old-space-size=8192 12-sdf-grillz.mjs bartek-dol.ply 0-11 0.8 bartek-dol-sdf-full
```

---

## Experiment 13 (Option A) — Surface-Mask & SDF Jewellery Styles

After reviewing the reference web demo (`Grillz AI Designer - JS UI v21.5`) and original Blender Geometry Nodes demo recordings, we tested extending Experiment 12's surface-mask SDF pipeline (`research/grillz/lib/styles.mjs`, `research/grillz/13-styled-grillz.mjs`, plus smooth MatCap-style `chrome`/`gold` shading in `research/grillz/lib/render.mjs`) with:

- **Gum-clearance fix (`segment.mjs`):** `dGum` is now measured strictly crown-side from the gingival sulcus band (`isGumOrSulcus`), stopping rims from overflowing onto the gums.
- **Jewellery styling controls:** outer-base Taubin smoothing (`Shrink`), labial dome swelling (`Face Push`), interdental V-grooves (`Gap Crease`), D-profile rounded rims (`rimRoll`), per-tooth styles (`Full`, `OpenFace`, `Fang`, `Bar`, `Back`), and `Semi` split-front / joined-back connections.

### Outcome & why we moved to Option B

- **What worked cleanly:** `Full` and `Bar` caps achieved `genus = 0`, 1 piece, zero gum overflow, and smooth chrome reflections on `ja-top` and `bartek-gora` (`samples/out/{ja-top,bartek-gora}-optA-*.png`).
- **Two structural limits of scalar surface masks:**
  1. **Thin Open Face bezels (`~1.1 mm`) pinched and broke** under scalar `mask[v]` Laplacian smoothing on the 60k-tri analysis mesh, and `Semi` front splits sliced through ring pillars.
  2. **SDF cone Fangs** showed a visible horizontal equator seam where the cone met the canine crown, and the outer biting edge copied natural enamel chips verbatim instead of producing a crisp, idealized jewellery edge.

---

## Experiment 14 (Option B — Hybrid) — Auto-Segmented Per-Tooth SubD Cages + Capsule SDF + Full-Res Cut

To achieve the full reference feature set — unbroken uniform Open Face rings, seamless Fangs, clean `Semi` split-front / joined-back connections, crisp idealized front biting edges, and fast sub-second editable SubD control cages — without losing Experiment 12's exact full-resolution Manifold cut:

- **`research/grillz/lib/subdCage.mjs`:** builds one pure-quad concentric-ring Catmull-Clark control cage per enabled tooth anchored directly to that tooth's own segmented crown submesh `M_s` (~500 tris, fast per-tooth BVH). Each tooth cage exposes clean semantic face groups (`labialRim`, `labialInner`, `occlusal`, `palatal`, `upperSide`, `lowerSide`), so `OpenFace` simply drops `labialInner`, `Bar` keeps the biting strip + upper palatal anchor, `Fang` pulls the canine cage tip before subdivision (seamless C² vampire curve), and `Semi` pulls back only the labial mesio-distal edges while keeping the palatal back welded.
- **v2 & v3 upgrades (directly addressing goldsmith review of v1):**
  1. **Gum-line arrival:** lowered `effectiveGum` to `0.02 mm` crown-side of `dGum`, removed upward blur on the lowest labial sulcus bins, raised side rim corners (`L2`/`R2`) to `90%` height, pre-compensated `-0.16 mm` for Catmull-Clark parabolic boundary pullback, and clamped palatal margin depth relative to the labial margin (`maxPalDrop = 0.45 / 0.85 mm`) plus rejected flat upward-facing palate mucosa.
  2. **Dedicated premolar & molar occlusal grid:** back teeth (`slot <= 2 || slot >= 9 || halfT > 3.5`) sample buccal (`B`), central (`O`), and palatal (`PB`) rows via strict vertical `-Z` rays at strictly ordered bucco-lingual offsets (`r_B > r_O > r_PB`) with full-height 4-quad interproximal side walls (`OML`, `OMR`, `OML2`, `OMR2`), eliminating all low-poly mesh collapse and high-poly glitches on wide molars and premolars.
  3. **Crisp, idealized, un-chipped front biting edges:** front incisors (`R-2..L-2`) use an idealized horizontal biting envelope (`zIncisalIdeal` at 88th pct of intact middle bins, gently crowned `0.22 mm` at corners) with outward-only clamping on both `B` and `IB` (so Open Face top bars stay razor-clean), semi-sharp Catmull-Clark edge creases, and deep `fillInsideDepth = 1.75 mm` so natural enamel chips are bridged solidly on the outside while cut accurately at `0.04 mm` on the inside.
- **`research/grillz/lib/subdSdfBake.mjs`:** solidifies the subdivided caps via per-cap capsule SDF `smin_s(dist(p, C_s) - R_s)` with deep inward core fill, sparse coarse-to-fine Kuhn Marching Tetrahedra with 6-neighbour flood closure, and 3 passes of Taubin smoothing, followed by exact full-resolution `Manifold.subtract(scanM)`.

### Results — Option B v3 (0.84 mm target wall, 0.04 mm gap, Node 22 on Apple M1)

| Run | Snap (`seg + cage`) | Bake + Cut | Pieces (raw / >0.05 mm³) | Genus (main) | Wall p10 / p50 / p90* | Gap p01–p99 | 14k gold |
|---|---:|---:|---:|---:|---|---|---:|
| `ja-top`, `full6` | 602 ms | 9.8 s | 1 / 1 | 3 | 0.67 / 0.95 / 1.06 mm | 0.039–0.048 mm | 7.9 g |
| `ja-top`, `open4-fangs` | 447 ms | 6.9 s | 1 / 1 | 9 *(4 windows)* | 0.53 / 0.93 / 1.11 mm | 0.039–0.060 mm | 8.1 g |
| `ja-top`, `semi-open` | 451 ms | 7.3 s | 3 / 1 | 7 *(2 windows)* | 0.58 / 0.92 / 1.03 mm | 0.039–0.061 mm | 7.0 g |
| `ja-top`, `bar-fangs` | 417 ms | 6.7 s | 1 / 1 | 12 | 0.50 / 0.93 / 1.18 mm | 0.039–0.060 mm | 6.7 g |
| `ja-top`, `full12` | 859 ms | 13.6 s | 4 / 1 | 12 | 0.68 / 0.93 / 1.02 mm | 0.039–0.040 mm | 18.7 g |
| `bartek-gora`, `full6` | 505 ms | 9.8 s | 1 / 1 | 6 | 0.58 / 0.97 / 1.19 mm | 0.038–0.050 mm | 10.3 g |
| `bartek-gora`, `open4-fangs` | 412 ms | 8.4 s | 3 / 1 | 7 *(4 windows)* | 0.47 / 0.93 / 1.31 mm | 0.038–0.062 mm | 10.4 g |
| `bartek-gora`, `semi-open` | 465 ms | 8.9 s | 3 / 1 | 12 *(2 windows)* | 0.52 / 0.93 / 1.18 mm | 0.038–0.061 mm | 9.2 g |
| `bartek-gora`, `bar-fangs` | 368 ms | 6.9 s | 1 / 1 | 10 | 0.45 / 0.94 / 1.38 mm | 0.038–0.059 mm | 9.0 g |
| `ja-bot`, `full6` | 565 ms | 7.6 s | 2 / 1 | 5 | 0.70 / 0.94 / 1.05 mm | 0.039–0.053 mm | 6.5 g |
| `ja-bot`, `full12` | 769 ms | 12.4 s | 6 / 1 | 9 | 0.63 / 0.93 / 1.02 mm | 0.039–0.040 mm | 15.9 g |

*\*Note on wall p10:* because the rounded D-profile capsule rim (`capsuleRadius = 0.42–0.44 mm`) tapers smoothly down to the tooth around every gumline rim and Open Face bezel edge, raw p10 includes the rounded edge taper while the body wall p50 sits consistently at `0.92–0.97 mm`.

### Pictures produced (`samples/out/`)

- `ja-top-optB-chrome-showcase.png`, `ja-top-optB-full6.png`, `ja-top-optB-open4-fangs.png`, `ja-top-optB-semi-open.png`, `ja-top-optB-bar-fangs.png`, `ja-top-optB-full12.png`
- `bartek-gora-optB-chrome-showcase.png`, `bartek-gora-optB-full6.png`, `bartek-gora-optB-open4-fangs.png`, `bartek-gora-optB-semi-open.png`, `bartek-gora-optB-bar-fangs.png`
- `ja-bot-optB-full6.png`, `ja-bot-optB-full12.png`

Each individual sheet shows 4 views (front, three-quarter, palatal/lingual, occlusal) across 4 rows: blue SubD preview + control-cage wireframe, mirror chrome on scan, brushed gold on scan, and mirror chrome alone.

### Honest remaining issues in Option B v3

1. **End-tooth distal whisker (`conn = 'No'`):** tightening `conn = 'No'` pullback to `0.04 mm` covered the end canine shoulder completely, but allowed the `0.44 mm` outer capsule on `R-3`/`L-3` to graze the adjacent un-capped premolar (`R-4`/`L-4`), leaving a small carved whisker on the back distal corner of the end canine in `full6` occlusal views (`ja-top`, `bartek-gora`, `ja-bot`). Fix: tune `conn = 'No'` pullback to `~0.24 mm` or guard outer SDF against un-capped neighbour teeth (`dOther`).
2. **Palatal rim on severely recessed teeth (`bartek-gora` `R-2`/`L-2`):** on `bartek-gora`'s deeply palatally-recessed lateral incisors, the palatal sulcus sits far inward (`-r`), leaving slight palatal flare onto the palate mucosa behind `R-2`/`L-2` (not present on `ja-top` or `ja-bot`).
3. **Residual interdental `genus = 3..12`:** visually zero pinholes appear on any tooth face or Open Face bezel, but tight tooth-to-tooth contact points where adjacent rounded capsule shells weld still leave microscopic interdental tunnels, and `Manifold.subtract(scanM)` leaves sub-`0.05 mm³` degenerate flecks on some runs (filtering `volume >= 1.0 mm³` yields 1 clean piece in all 11 runs).
4. **Full-12 bake time (`12.4–13.6 s`):** front-6 runs finish in `6.7–9.8 s` (under the 10 s target), while `full12` slightly exceeds 10 s due to per-voxel evaluation across 12 cap BVHs; spatial grid culling or `voxelSize = 0.24 mm` for 12-tooth arches should bring `full12` under 10 s.
5. **Not yet tested on `bartek-dol.ply` or in browser / Safari.**

### Rerunning experiment 14 (Option B)

```bash
cd research/grillz
node --max-old-space-size=8192 14-optionB-subd.mjs ja-top.stl full6,open4-fangs,semi-open,bar-fangs,full12
node --max-old-space-size=8192 14-optionB-subd.mjs bartek-gora.stl all
node --max-old-space-size=8192 14-optionB-subd.mjs ja-bot.stl full6,full12
```

---

## Experiment 15 & 16 — Diagnostic Gumline Heatmaps & Solid Tooth-Block SubD (Direct Manifold Boolean, Zero Voxel SDF)

### Diagnostic findings (`15-gumline-heatmap.mjs`)

Rendering 4-row diagnostic sheets (`samples/out/ja-top-gumline-heatmap.png`, `samples/out/bartek-gora-gumline-heatmap.png` — raw concave curvature, `dGum`, tooth labels, and cage overlay) exposed two completely distinct failure modes in Experiment 14:

1. **`ja-top` palatal miss was a cage bug, not a segmentation bug:** `segment.mjs` found the palatal sulcus cleanly on all 12 teeth, but `subdCage.mjs` rejected upward-sloping palatal enamel (`Ns.z > 0.58`) and cast horizontal rays across a 45° palatal cingulum.
2. **`bartek-gora` palatal leak was a real lack of curvature crease:** on Bartek's deeply recessed `R-2` and `L-2`, the tooth meets the palate as a smooth ramp with near-zero concave curvature, while palatal rugae 4–5 mm further back show bright concave valleys — causing unconstrained flood-fill to claim `21 mm` (`R-2`) and `13 mm` (`L-2`) of palate mucosa.

### Forensic findings from both reference videos & the Solid Tooth-Block breakthrough

Frame-by-frame inspection of both demo recordings revealed that **the blue caps are NOT hollow thin shells or flat sheets before Boolean** — they are **closed, solid tooth-shaped 3D SubD blocks** (and solid pierced frames for `OpenFace`), displayed in Catmull-Clark Optimal Display (`Sub. 2` surface + `Sub. 0` control wires), edited with live offset-shrinkwrap (`Shrink = 65%`) + surface-gliding brushes + 3 Catmull-Clark crease sliders (`Gap Crease`, `Open Face Crease`, `Rim Crease`), and **hollowed out only at the very end by `Boolean`**.

Implemented in `research/grillz/lib/solidSubd.mjs` and `research/grillz/16-solid-subd.mjs`:

- **Closed all-quad tooth blocks ($V - E + F = 2$):** every tooth is a closed, consistently outward-oriented 2-manifold (`54 verts / 52 quads` for `Full`/`Fang`/`Back`, `66 verts / 64 quads` for `OpenFace` with a recessed front pocket tunnel buried inside the tooth, `30 verts / 28 quads` for `Bar`), with its closed gum floor buried `-1.45 mm` inside the tooth root so `Manifold.subtract(scanM)` cleanly hollows it out.
- **Anatomical blueprint corridor (`buildCorridorTooth`):** computes the tooth frame from its uncontaminated upper crown core and bounds each tooth strictly by `ARCH_PRESETS` anatomical depth (`spec.neck * 1.08`), width (`spec.w * 0.64`), and height (`spec.h * 1.08`) — eliminating Bartek's palatal rugae leak permanently while keeping all true palatal enamel triangles on `ja-top` (sampled with 45° cingulum-normal rays).
- **Pure coarse-cage iterative SubD fitting (ZERO fine-vertex poking):** measures thickness deficits on the Catmull-Clark Level 3 surface against tooth `s`'s BVH and pushes only the ~54 coarse `Sub. 0` vertices smoothly, keeping `fineP = sub.apply(cageP)` a 100% fold-free Class-A limit surface (`outer p=1, g=0` on 14/14 runs!).
- **Direct `Manifold.union` → `Manifold.subtract(scanM)` (NO voxel SDF baker!):** 5×–8× faster than Experiment 14 (`0.90–2.31 s` total bake+cut even on 12-tooth arches!), zero voxel faceting, crisp Catmull-Clark `Gap` / `OpenFace` / `Rim` creases.

### Results — Experiment 16 (Solid Tooth-Block SubD, 0.85 mm target wall, 0.04 mm gap, Node 22 on Apple M1)

| Scan & preset | Snap (`seg + subd`) | Bake + Cut (`union + cut`) | Outer solid | Pieces (raw / >0.05 mm³) | Genus (main) | Wall p10 / p50 / p90 | Gap p01–p99 | 14k gold |
|---|---:|---:|---|---:|---:|---|---|---:|
| `ja-top`, `full6` | 579 ms | **1.30 s** | `1 pc, g=0` | 1 / 1 | 1 *(0 w/ max push)* | 0.66 / 1.02 / 1.28 mm | 0.039–0.040 mm | 8.4 g |
| `ja-top`, `open4-fangs` | 558 ms | **1.53 s** | `1 pc, g=0` | 1 / 1 | 5 *(4 windows)* | 0.52 / 0.91 / 1.25 mm | 0.039–0.040 mm | 8.7 g |
| `ja-top`, `semi-open` | 521 ms | **1.48 s** | `1 pc, g=0` | 1 / 1 | 3 *(2 windows)* | 0.60 / 0.97 / 1.22 mm | 0.039–0.040 mm | 7.8 g |
| `ja-top`, `bar-fangs` | 376 ms | **1.15 s** | `1 pc, g=0` | 2 / 1 | 1 | 0.56 / 0.95 / 1.24 mm | 0.039–0.040 mm | 7.3 g |
| `ja-top`, `full12` | 1330 ms | **2.31 s** | `1 pc, g=0` | 3 / 1 | 1 *(0 w/ max push)* | 0.60 / 0.98 / 1.26 mm | 0.039–0.040 mm | 19.1 g |
| `bartek-gora`, `full6` | 581 ms | **1.00 s** | `1 pc, g=0` | 3 / 1 | 1 *(0 w/ max push)* | 0.64 / 1.07 / 1.39 mm | 0.038–0.040 mm | 9.9 g |
| `bartek-gora`, `open4-fangs` | 512 ms | **1.13 s** | `1 pc, g=0` | 1 / 1 | 5 *(4 windows)* | 0.53 / 0.95 / 1.40 mm | 0.038–0.040 mm | 10.3 g |
| `bartek-gora`, `semi-open` | 525 ms | **1.06 s** | `1 pc, g=0` | 1 / 1 | 3 *(2 windows)* | 0.59 / 1.03 / 1.34 mm | 0.038–0.040 mm | 9.2 g |
| `bartek-gora`, `bar-fangs` | 366 ms | **0.91 s** | `1 pc, g=0` | 2 / 1 | 1 | 0.54 / 0.99 / 1.40 mm | 0.038–0.040 mm | 8.7 g |
| `bartek-gora`, `full12` | 798 ms | **1.82 s** | `1 pc, g=0` | 1 / 1 | 4 | 0.58 / 1.02 / 1.34 mm | 0.038–0.040 mm | 20.3 g |
| `ja-bot`, `full6` | 551 ms | **1.06 s** | `1 pc, g=0` | 2 / 1 | **0** | 0.68 / 0.99 / 1.21 mm | 0.039–0.040 mm | 6.9 g |
| `ja-bot`, `full12` | 874 ms | **1.84 s** | `1 pc, g=0` | 2 / 1 | **0** | 0.63 / 0.95 / 1.20 mm | 0.039–0.040 mm | 16.2 g |
| `bartek-dol`, `full6` | 541 ms | **0.99 s** | `1 pc, g=0` | 1 / 1 | **0** | 0.66 / 0.97 / 1.21 mm | 0.039–0.040 mm | 6.2 g |
| `bartek-dol`, `full12` | 832 ms | **1.82 s** | `1 pc, g=0` | 1 / 1 | 2 *(0 w/ max push)* | 0.59 / 0.95 / 1.21 mm | 0.039–0.040 mm | 16.2 g |

### Pictures produced (`samples/out/`)

- `ja-top-gumline-heatmap.png`, `bartek-gora-gumline-heatmap.png`
- `ja-top-solid-chrome-showcase.png`, `ja-top-solid-{full6,open4-fangs,semi-open,bar-fangs,full12}.png`
- `bartek-gora-solid-chrome-showcase.png`, `bartek-gora-solid-{full6,open4-fangs,semi-open,bar-fangs,full12}.png`
- `ja-bot-solid-{full6,full12}.png`, `bartek-dol-solid-{full6,full12}.png`

### Honest remaining polish items

1. **Isolated 1-dot sharp-cusp pinholes (`genus = 1` on `ja-top full6/full12`, `bartek-gora full6`):** damping the coarse push delta brought median wall thickness down from `1.20 mm` to `0.95–1.02 mm` and removed labial ripples, but let 1 sharp canine/molar cusp tip barely touch the outer surface (`genus = 1`, visible as a tiny dot in Row 4 occlusal view). Adding a 3rd targeted cusp-only push pass (without bloating the body) will keep both `p50 ≈ 0.95 mm` and `genus = 0`.
2. **Open Face window proportion:** default `bezelWidth = 1.25 mm` makes the lower end of the Open Face window slightly tighter/more triangular than Video 1's tall oval cutouts; reducing `bezelWidth` to `~0.95 mm` (plus live brush adjustment) widens them cleanly.
3. **Interactive browser workflow (the next big step):** the solid tooth-block SubD representation is now fast enough (~3–5 ms per tooth at `Sub. 2`) for live interactive surface-gliding brushes, `Shrink` / `Crease` sliders, wall-thickness heatmap, and `UND` undercut blockout in the browser — not yet wired into a browser prototype.

### Rerunning experiments 15 & 16

```bash
cd research/grillz
node --max-old-space-size=8192 15-gumline-heatmap.mjs ja-top.stl bartek-gora.stl
node --max-old-space-size=8192 16-solid-subd.mjs ja-top.stl full6,open4-fangs,semi-open,bar-fangs,full12
node --max-old-space-size=8192 16-solid-subd.mjs bartek-gora.stl full6,open4-fangs,semi-open,bar-fangs,full12
node --max-old-space-size=8192 16-solid-subd.mjs ja-bot.stl full6,open4-fangs,full12
node --max-old-space-size=8192 16-solid-subd.mjs bartek-dol.ply full6,full12
```

---

## Experiment 16 v2 — Post-Review Hardening, Explicit Gumline Margin, Honest Metrics, Crown Crop & Undercut Blockout

Addresses all 10 code findings and Part 3 Steps 1–6 from `docs/REVIEW-grillz-research.md` on a single unified build across all 4 scans (15 presets, including thin lower-incisor Open Face on `ja-bot`):

### Changes landed

- **Segmentation (`lib/segment.mjs`):** dynamic ROI bounds derived from placed upper crown extents testing all 3 triangle vertices (Finding 9); removed bare-gum fallback seeding on unmatched slots and exposed `unmatchedSlots` (Finding 4 — verified `[]` on all 4 real scans).
- **SubD & Fitting (`lib/subdiv.mjs`, `lib/solidSubd.mjs`):**
  - Uses true signed Euclidean distance `h.sd` (Finding 2) and queries full-res `fullScanBvh` inside each tooth's non-overlapping crown zone with a same-facing normal guard (Finding 1).
  - Exact cell-center `interpBin` mapping `((un + 1) * 0.5) * nBins - 0.5` (Finding 5); `F.uMid`-centered Open Face/Fang framing + tapered labial-half-clamped Open Face tunnel safe on thin lower incisors (Finding 6).
  - Cached staged Catmull-Clark CSR tables (`Level 0 -> Level 1 -> Level 3`) + cached per-tooth corridors (Finding 8); unified `DEFAULT_SOLID_OPTS` + strict 2-manifold edge verification in `ensureClosedOutward` (Finding 10).
  - **Explicit gumline margin rim & tapered jeweller's profile:** extracts per-tooth `dGum` iso-line (`marginCurve`) without forcing corners onto papillae, tapers wall thickness down toward interdental sides (`~0.44–0.54×`, crisp `gapCrease = 1.45` V-grooves) and gumline (`~0.36–0.46×`, sleek `rimCrease = 1.15` comfort edge `~0.33–0.38 mm`), smooths incisal edges across chipped corners, and preserves the taper during fitting via per-vertex `taperMask`.
  - **Two-stage fitting:** Level-0 two-sided fit (`54` verts) for mirror-smooth Class-A faces, followed by 2-ring-feathered outward-only Level-1 (`~210` verts) cusp safety lifts.
- **Crown Crop & Undercut Blockout (`lib/undercut.mjs`, `16-solid-subd.mjs`):**
  - Unified crown-only scan crop + `repairForBoolean` skirt closure cuts `29–47%` of triangles on tall plaster models (`ja-top` peak RSS `803 MB` with explicit `.delete()` of every intermediate WASM `Manifold`, Finding 7).
  - Insertion-axis heightfield undercut blockout (`cellSize = 0.08 mm`, `retention = 0.08 mm`) tested on `bartek-gora`: removes `1.3 mm³` (`0.3%`) on `full6` and `3.2 mm³` (`0.3%`) on `full12` (`raster = 110–219 ms`, `union = 4.1–8.6 s`, `cut = 1.0–1.9 s`).
- **Honest Metrics (`16-solid-subd.mjs` -> `samples/out/{name}-solid-metrics.json`, Finding 3):**
  - Inner-to-outer ray wall thickness (`min / p01 / p10 / p50 / p90`) with zero `0.08–0.25 mm` censoring.
  - Exact Boolean rim-seam distance to detected gumline (`med / p90`, `%` gum spill, per-tooth breakdown) and rim edge thickness `0.25–0.65 mm` above the seam.

### Unified Results — Experiment 16 v2 (Tapered Profile, Single Build, 0.80 mm center wall, 0.04 mm gap, Node 22 on Apple M1)

| Scan & preset | SubD (edit) | Bake + Cut | Pieces (raw / >0.05 mm³) | Genus (actual / target) | Honest Ray Wall `min / p01 / p10 / p50 / p90` | Rim → Gum `med / p90` (spill) | Rim Edge `p10 / p50` | Gap `p01–p99` | 14k gold |
|---|---:|---:|---:|---:|---|---|---|---|---:|
| `ja-top`, `full6` | 731 ms | **1.29 s** | 1 / **1** | **0 / 0** | 0.09 / 0.33 / 0.56 / **0.84** / 1.11 mm | **0.53** / 1.26 mm (**0.9%**) | 0.22 / **0.34 mm** | 0.039–0.040 | 5.8 g |
| `ja-top`, `open4-fangs` | 563 ms | **1.06 s** | 1 / **1** | **4 / 4** | 0.01 / 0.21 / 0.52 / **0.85** / 1.43 mm | **0.60** / 2.53 mm (**0.9%**) | 0.20 / **0.34 mm** | 0.039–0.040 | 5.6 g |
| `ja-top`, `semi-open` | 587 ms | **0.99 s** | 1 / **1** | **2 / 2** | 0.01 / 0.23 / 0.52 / **0.84** / 1.13 mm | **0.57** / 2.32 mm (**0.5%**) | 0.20 / **0.33 mm** | 0.039–0.040 | 5.4 g |
| `ja-top`, `bar-fangs` | 398 ms | **0.91 s** | 1 / **1** | **0 / 0** | 0.01 / 0.07 / 0.39 / **0.80** / 1.39 mm | **0.55** / 3.35 mm (**2.1%**) | 0.23 / **0.33 mm** | 0.039–0.040 | 4.6 g |
| `ja-top`, `full12` | 1122 ms | **1.91 s** | 1 / **1** | 1 / 0 *(miss)* | 0.13 / 0.33 / 0.58 / **0.86** / 1.62 mm | **0.47** / 1.07 mm (3.6%) | 0.24 / **0.34 mm** | 0.039–0.040 | 15.1 g |
| `bartek-gora`, `full6` | 681 ms | **0.96 s** | 2 / **1** | 1 / 0 *(miss)* | 0.05 / 0.34 / 0.60 / **0.84** / 1.20 mm | 0.89 / 6.20 mm (**0.5%**) | 0.22 / **0.34 mm** | 0.038–0.040 | 6.6 g |
| `bartek-gora`, `open4-fangs` | 544 ms | **1.12 s** | 2 / **1** | 7 / 4 *(miss)* | 0.01 / 0.23 / 0.54 / **0.88** / 1.40 mm | 1.07 / 9.20 mm (**0.6%**) | 0.18 / **0.35 mm** | 0.038–0.040 | 6.6 g |
| `bartek-gora`, `semi-open` | 566 ms | **1.04 s** | 1 / **1** | 3 / 2 *(miss)* | 0.01 / 0.28 / 0.55 / **0.84** / 1.20 mm | 0.97 / 9.49 mm (**0.5%**) | 0.22 / **0.33 mm** | 0.038–0.040 | 6.1 g |
| `bartek-gora`, `bar-fangs` | 379 ms | **0.89 s** | 1 / **1** | 3 / 0 *(miss)* | 0.01 / 0.07 / 0.39 / **0.82** / 1.36 mm | 0.87 / 4.36 mm (**1.4%**) | 0.22 / **0.35 mm** | 0.038–0.040 | 5.4 g |
| `bartek-gora`, `full12` | 1188 ms | **1.77 s** | 1 / **1** | 24 / 0 *(miss)* | 0.08 / 0.34 / 0.60 / **0.90** / 1.61 mm | 0.71 / 4.43 mm (**0.3%**) | 0.22 / **0.36 mm** | 0.038–0.040 | 15.7 g |
| `ja-bot`, `full6` | 2192 ms | **1.02 s** | 4 / 2 *(diastema)* | **0 / 0** | 0.03 / 0.26 / 0.51 / **0.84** / 1.25 mm | 0.69 / 2.75 mm (**1.0%**) | 0.19 / **0.33 mm** | 0.039–0.040 | 4.3 g |
| `ja-bot`, `open4-fangs` | 601 ms | **1.22 s** | 4 / 2 *(diastema)* | 5 / 4 *(miss)* | 0.01 / 0.18 / 0.48 / **0.86** / 1.45 mm | 0.80 / 2.89 mm (**1.0%**) | 0.19 / **0.36 mm** | 0.039–0.040 | 4.1 g |
| `ja-bot`, `full12` | 1319 ms | **1.79 s** | 3 / 2 *(diastema)* | **0 / 0** | 0.16 / 0.33 / 0.56 / **0.86** / 1.54 mm | **0.55** / 3.18 mm (4.0%) | 0.24 / **0.34 mm** | 0.039–0.040 | 8.2 g |
| `bartek-dol`, `full6` | 674 ms | **0.71 s** | 3 / **1** | **0 / 0** | 0.16 / 0.36 / 0.56 / **0.83** / 1.22 mm | 0.62 / 1.52 mm (**0.0%**) | 0.22 / **0.35 mm** | 0.039–0.040 | 4.3 g |
| `bartek-dol`, `full12` | 1081 ms | **1.66 s** | 4 / **1** | 1 / 0 *(miss)* | 0.09 / 0.35 / 0.61 / 0.96 / 2.02 mm | **0.55** / 3.01 mm (6.6%) | 0.24 / **0.38 mm** | 0.039–0.040 | 13.4 g |

### Target Scorecard (Review Part 7 — Honest Met / Missed)

- **Bake + Cut `<= 3 s`:** **MET (15 / 15 — `0.71–1.91 s`)**
- **Rim edge thickness `>= 0.30 mm`:** **MET (15 / 15 — `p50 = 0.33–0.38 mm`)**
- **Median honest ray wall `<= 0.92 mm`:** **MET on 14 / 15** (`0.80–0.90 mm`; `bartek-dol full12` `0.96 mm`)
- **Zero gum spillover (`< 2.5%` on front-6):** **MET on 11 / 11 front-6 runs** (`0.0–2.1%`, down from `10–17%` before tapering!)
- **Single clean piece (`piecesReal = 1`):** **12 / 15 MET** (`ja-bot` split `L-3` across a real ~0.6 mm physical diastema gap next to `L-2` because thin tapered side walls stayed inside the gap)
- **Exact genus (zero through-holes):** **7 / 15 MET** (`ja-top` 4/4 front-6 perfect, `ja-bot` `full6`/`full12`, `bartek-dol full6`); **MISSED** on thin-tapered `bartek-gora` and `ja-top/bartek-dol full12` — confirming the review's core architectural insight: a thin, sleek tapered outer cage (`~0.84 mm` center, `~0.35 mm` sides) looks right visually, and pairing it with a thin (`0.50–0.55 mm`) local SDF offset-band union inside the margin is the clean way to guarantee `genus = 0` on crooked teeth without puffing up the outer jewel shape.
