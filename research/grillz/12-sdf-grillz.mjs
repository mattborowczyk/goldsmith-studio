// Experiment 12: Surface-based tooth crown segmentation + guaranteed-manifold SDF outer solid
// + exact full-resolution Manifold boolean cut.
//
// Usage:
//   node --max-old-space-size=8192 12-sdf-grillz.mjs <scan> [teeth=3-8] [thickness=0.8] [tag]
import fs from 'node:fs'
import Module from 'manifold-3d'
import { loadMesh } from './lib/io.mjs'
import { render, sheet } from './lib/render.mjs'
import { applyMatrix, estimatePlacement } from './lib/align.mjs'
import { buildBlueprint } from './lib/blueprint.mjs'
import { repairForBoolean, offsetAlongNormals } from './lib/repair.mjs'
import { buildScanIndex } from './lib/scanIndex.mjs'
import { prepareAnalysisMesh, segmentTeeth } from './lib/segment.mjs'
import { bakeSdfOuter } from './lib/sdfBake.mjs'

const [file, teethArg, thickArg, tagArg] = process.argv.slice(2)
const thickness = +(thickArg ?? 0.8), gap = 0.04
const [t0, t1] = (teethArg || '3-8').split('-').map(Number)
const enabled = Array.from({ length: 12 }, (_, s) => s >= t0 && s <= t1)
const dir = new URL('../../samples/', import.meta.url).pathname
const name = file.replace(/\.\w+$/, '')
const tag = tagArg || `${name}-sdf-${t0}-${t1}`
const { arch, matrix } = JSON.parse(fs.readFileSync(`${dir}out/${name}-placement.json`))

// ---- One-off scan preparation (runs once per scan + gap)
let tPrep = performance.now()
const raw = loadMesh(dir + file)
const scanMesh = { positions: applyMatrix(raw.positions, matrix), indices: raw.indices }
const scan = buildScanIndex(scanMesh)
const analysis = await prepareAnalysisMesh(scanMesh)
const wasm = await Module(); wasm.setup()
const { Manifold, Mesh } = wasm
const toManifold = (m) => new Manifold(new Mesh({ numProp: 3, vertProperties: m.positions, triVerts: m.indices }))
const scanM = toManifold(offsetAlongNormals(repairForBoolean(scanMesh), gap))
scanM.numTri()
const prepMs = Math.round(performance.now() - tPrep)
console.log(`[${tag}] one-off scan prep (load+bvh+analysis+repair+offset+Manifold): ${prepMs} ms`)

// Build full 12-tooth blueprint arch guide (always fit arch curve from scan cusps)
const est = estimatePlacement(scanMesh.positions, [0, 0, 1])
const halfWidth = arch === 'top' ? 26 : 23
const archShape = { halfWidth, depth: -est.parabola.A * halfWidth * halfWidth, power: 2 }
const fullBp = buildBlueprint({ arch, enabled: Array(12).fill(true), archShape })

// ---- Snap (segmentation + smooth rim mask)
let tSnap = performance.now()
const seg = segmentTeeth(analysis, fullBp, enabled, {
  marginGum: +(process.env.MARGIN_GUM ?? 0.45),
  marginEnd: +(process.env.MARGIN_END ?? 0.15),
})
const snapMs = Math.round(performance.now() - tSnap)
console.log(`[${tag}] snap (segment + rim mask): ${snapMs} ms | discovered islands: ${seg.islandsCount}`)
console.table(seg.report.filter((r) => r.enabled))

// ---- Bake (sparse SDF outer solid) + Cut (full-res Manifold subtraction)
let tBake = performance.now()
const outer = bakeSdfOuter(analysis, seg.mask, {
  thickness,
  bevel: +(process.env.BEVEL ?? 0.11),
  voxelSize: +(process.env.VOXEL ?? 0.22),
  taubinIters: +(process.env.TAUBIN ?? 4),
})
const outerRawM = toManifold(outer)
// Drop any tiny isolated interior pockets in the outer solid (keep substantial solid pieces >= 5 mm3)
const outerParts = outerRawM.decompose().sort((a, b) => b.volume() - a.volume())
const outerM = outerParts.length === 1 ? outerRawM : Manifold.union(outerParts.filter((p) => p.volume() >= 5.0))
outerM.numTri()
const bakeMs = Math.round(performance.now() - tBake)

let tCut = performance.now()
const res = outerM.subtract(scanM)
res.numTri()
const cutMs = Math.round(performance.now() - tCut)

const pieces = res.decompose().sort((x, y) => y.volume() - x.volume())
const realPieces = pieces.filter((p) => p.volume() > 0.05) // note microscopic <= 0.05 mm3 slivers separately
const main = pieces[0]

console.log(`[${tag}] outer solid: status=${outerM.status()}, pieces=${outerM.decompose().length}, genus=${outerM.genus()}, tris=${outer.stats.tris}, queries=${outer.stats.totalQueries}, bake=${bakeMs} ms (eval=${outer.stats.evalMs} ms, extract=${outer.stats.extractMs} ms)`)
console.log(`[${tag}] cut: ${cutMs} ms | bake+cut=${bakeMs + cutMs} ms`)

// Measure wall thickness and exact fitting gap on the main piece
const m = main.getMesh(), np = m.numProp, VP = m.vertProperties, nResV = VP.length / np
const wall = [], gaps = []
const step = Math.max(1, Math.floor(nResV / 40000))
for (let v = 0; v < nResV; v += step) {
  const x = VP[v * np], y = VP[v * np + 1], z = VP[v * np + 2]
  const h = scan.closest(x, y, z, 6)
  if (!h) continue
  if (h.d < 0.08) gaps.push(h.d)
  else if (h.d > 0.25) wall.push(h.d)
}
wall.sort((a, b) => a - b)
gaps.sort((a, b) => a - b)
const q = (arr, f) => arr.length ? arr[Math.floor(f * (arr.length - 1))] : NaN

console.log(
  `[${tag}] RESULT: pieces=${pieces.length} (real=${realPieces.length}, vols: ${pieces.slice(0, 5).map((p) => p.volume().toFixed(2)).join(', ')}), ` +
  `genus=${main.genus()}, ` +
  `wall p10/p50/p90=${q(wall, 0.1).toFixed(2)}/${q(wall, 0.5).toFixed(2)}/${q(wall, 0.9).toFixed(2)} mm (${(100 * q(wall, 0.1) / thickness).toFixed(0)}%), ` +
  `gap p01/p50/p99=${q(gaps, 0.01).toFixed(3)}/${q(gaps, 0.5).toFixed(3)}/${q(gaps, 0.99).toFixed(3)} mm, ` +
  `vol=${(main.volume() / 1000).toFixed(2)} cm3, 14k=${(main.volume() * 13.1 / 1000).toFixed(1)} g`
)

// ---- Render visual inspection sheet (4 rows x 4 angles: front, 3/4, back/palatal, occlusal)
// Row 1: segmentation labels (each tooth a distinct color, gum beige) + rim contour highlighted
// Row 2: selected mask on scan (blue)
// Row 3: cut gold grillz on scan
// Row 4: cut gold grillz alone
const PALETTE = [
  [220, 90, 90], [230, 150, 70], [220, 210, 70], [110, 200, 90], [70, 190, 180], [80, 140, 230],
  [140, 100, 230], [220, 100, 200], [230, 120, 130], [180, 210, 80], [90, 200, 150], [110, 170, 240],
]
const vcSeg = new Uint8Array(analysis.nV * 3)
const vcMask = new Uint8Array(analysis.nV * 3)
for (let v = 0; v < analysis.nV; v++) {
  const lbl = seg.label[v]
  let c = [215, 205, 190]
  if (lbl >= 0 && lbl < 12) c = PALETTE[lbl]
  else if (lbl >= 100) c = [145, 140, 135]
  vcSeg[v * 3] = c[0]; vcSeg[v * 3 + 1] = c[1]; vcSeg[v * 3 + 2] = c[2]

  const inM = seg.mask[v] >= 0
  const nearRim = Math.abs(seg.mask[v]) < 0.22
  const cm = nearRim ? [20, 50, 130] : inM ? [60, 135, 235] : [215, 205, 190]
  vcMask[v * 3] = cm[0]; vcMask[v * 3 + 1] = cm[1]; vcMask[v * 3 + 2] = cm[2]
}

const gold = {
  positions: Float32Array.from({ length: nResV * 3 }, (_, k) => VP[Math.floor(k / 3) * np + (k % 3)]),
  indices: m.triVerts,
  color: [225, 185, 70],
  dimBackfaces: false,
}
const scanDraw = { ...scanMesh, color: [215, 205, 190] }
const segMesh = { positions: analysis.positions, indices: analysis.indices, vertexColors: vcSeg }
const maskMesh = { positions: analysis.positions, indices: analysis.indices, vertexColors: vcMask }

const fullArch = t1 - t0 >= 8
const frame = fullArch ? { center: [0, -14, -5], halfSize: 32 } : { center: [0, -5, -5], halfSize: 21 }
const views = [
  [[0, 1, 0.12], [0, 0, 1]],      // front
  [[0.82, 0.52, 0.25], [0, 0, 1]], // three-quarter
  [[0, -1, 0.72], [0, 0, 1]],     // back / palatal
  [[0, 0.08, 1], [0, 1, 0]],      // occlusal / biting edge
]
const W = 500, H = 380
const shot = (meshes) => views.map(([from, up]) => render({ meshes, view: { from, up }, frame, width: W, height: H }))
sheet(`${dir}out/${tag}.png`, [
  shot([segMesh]),
  shot([maskMesh]),
  shot([scanDraw, gold]),
  shot([gold]),
], W, H)
console.log(`wrote samples/out/${tag}.png`)

