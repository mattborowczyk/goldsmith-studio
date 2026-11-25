// Experiment 15: Diagnostic Gumline & Segmentation Heatmap ("How the algorithm sees the scan")
// Produces 4-row x 4-view sheets (Front, 3/4, Back/Palatal, Occlusal) for ja-top and bartek-gora:
//   Row 1: Raw sulcus concave curvature heatmap (white=flat -> yellow -> orange -> red/magenta=deep crease)
//   Row 2: Gum vs Crown distance `dGum` (charcoal=gum/sulcus, BRIGHT RED=rim line 0..0.35mm, green->cyan=crown)
//   Row 3: Per-tooth segmentation labels (12 distinct colors; grey=gum/unlabelled)
//   Row 4: Solid Tooth-Block SubD blue preview + coarse cage wireframe overlaid on the scan
import fs from 'node:fs'
import { loadMesh } from './lib/io.mjs'
import { render, sheet, cageSegments } from './lib/render.mjs'
import { applyMatrix, estimatePlacement } from './lib/align.mjs'
import { buildBlueprint } from './lib/blueprint.mjs'
import { prepareAnalysisMesh, segmentTeeth } from './lib/segment.mjs'
import { buildSolidToothBlocks } from './lib/solidSubd.mjs'

const files = process.argv.slice(2)
const targets = files.length ? files : ['ja-top.stl', 'bartek-gora.stl']
const dir = new URL('../../samples/', import.meta.url).pathname

const TOOTH_PALETTE = [
  [230, 85, 85],   // R-6
  [240, 145, 60],  // R-5
  [235, 200, 60],  // R-4
  [125, 205, 85],  // R-3
  [65, 195, 175],  // R-2
  [70, 145, 240],  // R-1
  [125, 105, 240], // L-1
  [195, 95, 230],  // L-2
  [235, 95, 170],  // L-3
  [240, 130, 110], // L-4
  [185, 170, 85],  // L-5
  [110, 185, 145], // L-6
]

function lerpRgb(a, b, t) {
  const s = Math.max(0, Math.min(1, t))
  return [a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s, a[2] + (b[2] - a[2]) * s]
}

function heatConcav(v) {
  // 0.00 = off-white enamel, 0.20 = pale yellow, 0.34 (threshold!) = bright orange, 0.60 = crimson, 0.90+ = deep purple
  if (v < 0.12) return lerpRgb([238, 236, 230], [250, 240, 175], v / 0.12)
  if (v < 0.34) return lerpRgb([250, 240, 175], [255, 140, 20], (v - 0.12) / 0.22)
  if (v < 0.65) return lerpRgb([255, 140, 20], [220, 20, 40], (v - 0.34) / 0.31)
  return lerpRgb([220, 20, 40], [115, 0, 135], (v - 0.65) / 0.35)
}

function heatDGum(d, label) {
  if (label < 0 || d <= 0.001) return [72, 74, 80]       // charcoal: classified as GUM or SULCUS
  if (d <= 0.35) return [255, 45, 55]                    // BRIGHT RED contour: where the rim currently lands!
  if (d <= 1.2) return lerpRgb([255, 215, 60], [75, 210, 120], (d - 0.35) / 0.85) // yellow -> green
  return lerpRgb([75, 210, 120], [60, 155, 245], (d - 1.2) / 3.0)                 // green -> blue crown top
}

const views = [
  [[0, 1, 0.10], [0, 0, 1]],       // front
  [[0.78, 0.55, 0.22], [0, 0, 1]], // three-quarter
  [[0, -1, 0.62], [0, 0, 1]],      // back / palatal (slightly lower angle to inspect palatal gumline clearly!)
  [[0, 0.10, 1], [0, 1, 0]],       // occlusal / top
]
const W = 540, H = 420

for (const file of targets) {
  const name = file.replace(/\.\w+$/, '')
  const { arch, matrix } = JSON.parse(fs.readFileSync(`${dir}out/${name}-placement.json`))
  const raw = loadMesh(dir + file)
  const scanMesh = { positions: applyMatrix(raw.positions, matrix), indices: raw.indices }
  const analysis = await prepareAnalysisMesh(scanMesh)
  const est = estimatePlacement(scanMesh.positions, [0, 0, 1])
  const halfWidth = arch === 'top' ? 26 : 23
  const archShape = { halfWidth, depth: -est.parabola.A * halfWidth * halfWidth, power: 2 }
  const fullBp = buildBlueprint({ arch, enabled: Array(12).fill(true), archShape })
  const seg = segmentTeeth(analysis, fullBp, Array(12).fill(true), { marginGum: 0.60, marginEnd: 0.18 })

  const { positions: P, indices: I, nV } = analysis
  const vcConc = new Uint8Array(nV * 3)
  const vcDGum = new Uint8Array(nV * 3)
  const vcLab = new Uint8Array(nV * 3)

  for (let v = 0; v < nV; v++) {
    const c1 = heatConcav(seg.sulcus[v])
    vcConc[v * 3] = c1[0]; vcConc[v * 3 + 1] = c1[1]; vcConc[v * 3 + 2] = c1[2]

    const c2 = heatDGum(seg.dGum[v], seg.label[v])
    vcDGum[v * 3] = c2[0]; vcDGum[v * 3 + 1] = c2[1]; vcDGum[v * 3 + 2] = c2[2]

    const lv = seg.label[v]
    const c3 = (lv >= 0 && lv < 12) ? TOOTH_PALETTE[lv] : (lv >= 100 ? [150, 145, 140] : [210, 206, 200])
    vcLab[v * 3] = c3[0]; vcLab[v * 3 + 1] = c3[1]; vcLab[v * 3 + 2] = c3[2]
  }

  // Fit front-6 solid blocks for Row 4 visual comparison
  const styles6 = Array.from({ length: 12 }, (_, s) => (s >= 3 && s <= 8 ? 'Full' : 'Empty'))
  const blocks = buildSolidToothBlocks(analysis, seg, arch, { styles: styles6, connections: Array(11).fill('Full') })
  const blueMeshes = blocks.map((b) => ({ positions: b.positions, indices: b.indices, color: [52, 130, 232], material: 'smooth' }))
  const wireLines = blocks.map((b) => ({ segments: cageSegments(b.cagePositions, b.cageFaces), color: [15, 38, 88], bias: 0.45 }))
  const scanDraw = { ...scanMesh, color: [222, 218, 212], material: 'smooth' }

  const frame = { center: [0, -6.5, -4.5], halfSize: 22.0 }
  const shot = (meshes, lines = []) => views.map(([from, up]) => render({ meshes, lines, view: { from, up }, frame, width: W, height: H, background: [20, 22, 26] }))

  const row1 = shot([{ positions: P, indices: I, vertexColors: vcConc, material: 'matte' }])
  const row2 = shot([{ positions: P, indices: I, vertexColors: vcDGum, material: 'matte' }])
  const row3 = shot([{ positions: P, indices: I, vertexColors: vcLab, material: 'matte' }])
  const row4 = shot([scanDraw, ...blueMeshes], wireLines)

  const outPath = `${dir}out/${name}-gumline-heatmap.png`
  sheet(outPath, [row1, row2, row3, row4], W, H)
  console.log(`wrote ${outPath}`)
  console.log('  report:', seg.report.filter((r) => r.tooth.match(/[1-6]/)).map((r) => `${r.tooth}:${r.matched ? 'OK' : 'FALLBACK'}(w=${r.widthMm},h=${r.heightMm})`).join(' '))
}

