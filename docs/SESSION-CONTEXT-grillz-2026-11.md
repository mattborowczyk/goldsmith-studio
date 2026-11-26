# Grillz Designer Research — Session Context & Handoff Log (Nov 2026)

> **Purpose:** Durable single-source context for parking and resuming the browser-only grillz designer research across GitHub issues `#65`–`#71`. Any engineer or agent picking up an issue can read this document + `docs/REVIEW-grillz-research.md` and resume cold without repeating dead ends.

---

## 1. Hard Project Rules & Constraints

- **Scope:** Research lives strictly in `research/grillz/` and `docs/`. **`src/` has NOT been touched** (do not modify `src/` until porting into the interactive app under `#69`).
- **Privacy / Git hygiene:**
  - `samples/` contains real personal dental scans (`ja-top.stl`, `ja-bot.stl`, `bartek-gora.stl`, `bartek-dol.ply`) and derived renders in `samples/out/`. **Never commit or upload anything from `samples/`** (git-ignored).
  - `research/grillz/reference/*.jpg` contains local demo video analysis frames (git-ignored). Never commit third-party screenshots, mesh, or code.
- **Runtime target:** 100% browser/WASM compatible (plain ES modules, Three.js, `three-mesh-bvh`, `manifold-3d`, `meshoptimizer`). Run Node experiments from `research/grillz/`:
  ```bash
  cd research/grillz
  node --max-old-space-size=8192 16-solid-subd.mjs ja-top.stl full6,open4-fangs,semi-open,bar-fangs,full12
  ```
- **Visual truth first:** Always visually inspect generated PNG contact sheets (`samples/out/*-solid-*.png`) before trusting numbers.

---

## 2. Architecture Proven vs. Dead Ends Rejected

### Winning Architecture (`research/grillz/lib/solidSubd.mjs` + `16-solid-subd.mjs`)
Confirmed via frame-by-frame analysis of both reference demo videos and benchmarked across all 4 scans:
1. **Closed, solid tooth-shaped SubD blocks (`V - E + F = 2`, all quads):**
   - `Full` / `Fang` / `Back`: `54 verts / 52 quads` per tooth
   - `OpenFace`: `66 verts / 64 quads` per tooth (closed recessed front pocket tunnel tapered & clamped to labial half of tooth so thin lower incisors never punch through)
   - `Bar`: `30 verts / 28 quads` per tooth
   - Every tooth (`R-6 .. L-6`) is an **independent closed solid block** — hollowed out **only at final `Boolean`** (`Manifold.union(blocks) -> Manifold.subtract(scanM)`), taking **`0.77–2.08 s`** total (5–8× faster than voxel SDF!).
2. **Catmull-Clark Optimal Display & Creases (`lib/subdiv.mjs`):**
   - Cached two-stage CSR operators (`Level 0 -> Level 1 -> Level 3`, with limit projection).
   - Named creases: `Gap Crease` (interdental V-groove: `0` = smooth melt, `~1.45` = sharp V-groove), `Open Face Crease`, `Rim Crease`, `Edge Crease`.
   - Per-gap connection modes: `No` (separate single caps), `Full` + high `Gap Crease` (connected with crisp V-groove), `Full` + `Gap Crease = 0` + higher `Gap Push` (smooth continuous bridge), plus `Half` / `Semi`.
3. **Anatomical Blueprint Corridor (`buildCorridorTooth` in `lib/solidSubd.mjs`):**
   - Computes each tooth's frame from its uncontaminated upper crown core and strictly bounds each tooth by `ARCH_PRESETS` anatomical depth (`spec.neck * 1.08`), width (`spec.w * 0.64`), and height (`spec.h * 1.08`).
   - Permanently solved crooked/recessed lateral incisors (`bartek-gora` `R-2`/`L-2`) leaking onto palatal rugae while keeping full sloped palatal cingulum coverage on `ja-top`.
4. **Crown-only scan crop + skirt closure (`lib/undercut.mjs` + `lib/repair.mjs`):**
   - Crops tall plaster models to crowns + upper gingiva (`29–47%` triangle reduction) and closes the open base with `repairForBoolean`'s skirt + `Manifold.triangulate` — unifying open intraoral scans and closed plaster models in one path.
   - Explicit `.delete()` of every intermediate WASM `Manifold` eliminates WASM heap leaks.
5. **Undercut Blockout prototype (`UND`, `lib/undercut.mjs`):**
   - Scanline-rasterizes `grownScan` along insertion axis `+Z` (`0.08 mm` grid), erodes laterally by allowed snap retention (`0.08 mm`), extrudes a watertight prism, and unions with `scanM`. Verified on `bartek-gora` (`2.7 mm³` removed on `full6`, `5.0 mm³` on `full12`), currently `4.2–8.7 s` for union (optimization tracked in `#68`).

### Dead Ends Rejected (Do NOT Re-try)
- **Option A — Surface-mask styles (`13-styled-grillz.mjs`, deleted):** Open Face rings broke under mask smoothing, SDF cones had seams, outer edges copied enamel chips/imperfections.
- **Option B v1–v3 — Open shells + voxel capsule SDF (`14-optionB-subd.mjs`, deleted):** Too slow (`7–13.6 s`), residual interdental `genus = 3..12`, voxel faceting.
- **Fine-vertex pushing along scan normals (`h.nx`):** Caused 23–36 internal pockets and `genus = 50..181` because vertices in interdental grooves hit neighbouring teeth whose normals pointed backwards. **Rule:** Always push along each cap's own outward normal, and exclude interdental overlap strips from `fullScanBvh` queries.
- **Plane projection `dot(p - h, h.n)` instead of `h.sd`:** Under-read tilted triangles by ~36%, triggering ~40% wall bloat. Always use `h.sd` (`lib/scanIndex.mjs:28`).
- **Coarse Cusp Guard + thick `0.55 mm` square rim shelf (`rimCrease = 2.0`) + clamping `L2/R2` down onto papillae:** Made caps look like bloated painted lumps sitting on the gums (`10–17%` gum spill, `1.00–1.14 mm` wall). Rejected in favor of the tapered jeweller's profile + sulcus-trough limit solver.

---

## 3. Goldsmith Aesthetic & Fitting Rules (Owner Feedback)

These visual rules come directly from the owner (goldsmith) reviewing renders across sessions:
1. **Arrive all the way at the gingival sulcus** — no visible bare enamel collar above the gumline on labial, palatal, or molar necks.
2. **Never cover the pink interdental papillae** — corners (`L2/R2`) must scallop naturally up around papillae.
3. **Taper thickness thinner toward interdental spaces AND toward the gumline** — never a fat uniform sausage bar or chunky shelf at the gum; center crown `~0.80 mm`, tapering to `~0.35–0.43 mm` at sides and `~0.30–0.36 mm` at the gumline rim for crisp, dark jeweller's V-grooves between individual teeth.
4. **Idealized, crisp, mirror-smooth outer surfaces** — front incisor edges must be straight and crisp (never copying chipped enamel), canines need a natural anatomical ridge, molars/premolars need realistic occlusal valleys/cusps (not soap bars).
5. **Nomad Sculpt workflow (Owner uses Nomad Sculpt, not Blender low-poly):**
   - **Two-layer Cage + SubD Displacement (`#67`):** Keep the ~54-quad SubD skeleton in code for styles (`OpenFace`, `Fang`, `Bar`, `Back`), connections, and 60 fps brushes; bake the owner's 6 hand-sculpted high-poly crowns (`1..6`, mirrored left/right) as a millimeter displacement layer riding on top of the subdivided surface.
   - **Reverse-engineering / Dataset ladder (`#70`):** Do NOT manually fit 50 scans upfront. Start with **Stage 1 (2–3 scans)** to reverse-engineer base proportions/taper/margins; move to **Stage 2 (10–15 scans)** for a tiny browser gumline classifier + PCA cage predictor; grow to **Stage 3 (50+ scans)** organically via one-click training capture inside the live browser tool.

---

## 4. Current Baseline State (Commit `ee8cb02`, Nov 26 2026)

### Active Files in `research/grillz/`
- Runners: `04-place.mjs` (placement JSON), `12-sdf-grillz.mjs` (SDF offset-band baseline), `15-gumline-heatmap.mjs` (diagnostic visualizer), `16-solid-subd.mjs` (main Solid SubD + Crown Crop + Undercut + Honest Metrics runner).
- Core libs (`research/grillz/lib/`): `io.mjs`, `align.mjs`, `repair.mjs`, `scanIndex.mjs`, `template.mjs`, `blueprint.mjs`, `subdiv.mjs`, `render.mjs`, `segment.mjs`, `sdfBake.mjs`, `solidSubd.mjs`, `undercut.mjs`.
- Docs (`docs/`): `RESEARCH-grillz-designer.md`, `REVIEW-grillz-research.md`, `HANDOFF-grillz-designer.md`, `HANDOFF-grillz-review.md`, and this file.

### Latest Honest Scorecard (15 presets across 4 scans, single unified build)
| Metric | Current Result | Target | Status |
|---|---|---|---|
| Bake + Cut time | `0.77–2.08 s` | `<= 3.0 s` | **15 / 15 MET** |
| Honest ray wall median (`p50`) | `0.80–0.90 mm` (`bartek-dol full12` `0.95`) | `<= 0.92 mm` | **14 / 15 MET** |
| Rim edge thickness (`p50`) | `0.29–0.36 mm` | `>= 0.30 mm` | **13 / 15 MET** |
| Rim-to-gumline distance (`med`) | `0.31–0.56 mm` (except `bartek-gora` front-6 `0.63–0.82 mm`) | `<= 0.60 mm` | **11 / 15 MET** |
| Single clean piece (`piecesReal = 1`) | `12 / 15` (`ja-bot` split `L-3` across ~0.6 mm physical diastema) | `1` | **12 / 15 MET** |
| Exact genus (zero pinholes) | `8 / 15` (`ja-top` 4/4 front-6, `ja-bot` 3/3, `bartek-dol full6`) | exact (`0`/`2`/`4`) | **8 / 15 MET** |

*(Full per-preset tables live in `docs/RESEARCH-grillz-designer.md` and `samples/out/*-solid-metrics.json`.)*

---

## 5. GitHub Issues Map (Pick Up Anywhere)

| Issue | Scope & Key Starting Point |
|---|---|
| **#65** | **Local minimum-thickness offset-band union** (`0.50–0.55 mm` strictly inside margin via `Manifold.levelSet` or `lib/sdfBake.mjs`) to guarantee `genus = 0` on crooked teeth (`bartek-gora`, `full12`) WITHOUT bloating the sleek `0.84 mm` tapered outer caps. |
| **#66** | **Diastema auto-bridging + per-gap Separate / Creased / Smooth toggle** — auto-bridge real tooth gaps (`ja-bot` `L-2`/`L-3`) when connected while keeping tight V-grooves everywhere else. |
| **#67** | **Custom Nomad Sculpt / Blender tooth anatomy importer (SubD displacement)** — write 6-tooth export spec (`1..6`) + offline displacement baker so owner's sculpted crowns ride on top of the ~54-quad SubD skeleton. |
| **#68** | **Optimize undercut blockout (`UND`), retention tuning & casting scale calibration** — speed up `lib/undercut.mjs` union (`4.2–8.7 s` -> `< 2–3 s`), add insertion-axis tilt + retention slider + resin/casting shrinkage scale factor, validate with real cast test. |
| **#69** | **Interactive browser SubD designer prototype & open typodont test scan** — split `solidSubd.mjs` into modular files, move heavy scan/Boolean ops to Web Worker, measure Safari WASM memory, wire live brushes (`F~`, `I•`, `S`, `C`), editable margin curve, live thickness heatmap, STL unit check, opposing bite check, and add an open typodont scan for CI regression tests. |
| **#70** | **Reverse-engineer goldsmith aesthetic & learned gumline/shape model** — Stage 1: export current caps as `.obj` on 2–3 scans, let owner hand-adjust to 80–90%, reverse-engineer proportions/taper/margins; Stage 2: 10–15 scans browser gumline classifier + PCA cage predictor; Stage 3: 50+ scans collected organically in-app. |
| **#71** | **Finalize gumline sulcus precision & castable rim edge on crooked/recessed teeth** — close remaining `0.63–0.82 mm` rim gap on `bartek-gora` recessed `L-2`/`L-3`, raise `ja-top full6/semi-open` rim edge from `0.29 mm` to `>= 0.32 mm`, and tighten `full12` molar gingival spill (`7–11%` -> `< 3%`). |
