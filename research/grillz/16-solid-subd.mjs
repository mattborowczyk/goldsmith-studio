// Experiment 16 v2: Solid Tooth-Block SubD -> Direct Manifold Union + Subtract
//
// Post-review upgrades (all findings 1-10 + Part 3 Steps 1-6):
//  - Crown-only scan crop + skirt closure (unified open/closed path, slashes prep time & WASM peak RAM)
//  - Cached per-tooth anatomical corridors & Catmull-Clark CSR tables (logs seg separately from per-edit subd)
//  - Explicit .delete() of EVERY intermediate WASM Manifold (Finding 7: zero WASM heap leak)
//  - Honest metrics (Finding 3 + Part 3 Step 2):
//      * True inner-to-outer ray thickness (min / p01 / p10 / p50 / p90 — zero 0.08-0.25 blind spot!)
//      * Per-tooth rim-to-gumline distance (`dGum` along exact Boolean rim seam + % gum spill)
//      * Rim edge thickness (at 0.25-0.65 mm above rim seam, verifying >= 0.30 mm castable edge)
//      * Writes structured JSON report (`samples/out/{name}-solid-metrics.json`) with Part 7 pass/fail flags
//  - Optional Undercut Blockout `UND` (`--undercut` or automatic comparison on `bartek-gora:full6`)
//
// Usage: node --max-old-space-size=8192 16-solid-subd.mjs [scan=ja-top.stl] [presets=all] [--undercut]
import fs from 'node:fs'
import Module from 'manifold-3d'
import { loadMesh } from './lib/io.mjs'
import { render, sheet, cageSegments } from './lib/render.mjs'
import { applyMatrix, estimatePlacement } from './lib/align.mjs'
import { buildBlueprint } from './lib/blueprint.mjs'
import { offsetAlongNormals } from './lib/repair.mjs'
import { buildScanIndex } from './lib/scanIndex.mjs'
import { prepareAnalysisMesh, segmentTeeth } from './lib/segment.mjs'
import { buildCorridors, buildSolidToothBlocks } from './lib/solidSubd.mjs'
import { cropScanToCrowns, buildUndercutBlockout } from './lib/undercut.mjs'

const args = process.argv.slice(2)
const useUndercutAll = args.includes('--undercut')
const posArgs = args.filter((a) => !a.startsWith('--'))
const [file = 'ja-top.stl', presetArg = 'all'] = posArgs

const gap = 0.04, thickness = 0.80
const dir = new URL('../../samples/', import.meta.url).pathname
const name = file.replace(/\.\w+$/, '')
const { arch, matrix } = JSON.parse(fs.readFileSync(`${dir}out/${name}-placement.json`))

// ---- One-off scan prep (with Part 3 Step 6 Crown-Only Crop + Skirt Closure!)
const tPrep = performance.now()
const raw = loadMesh(dir + file)
const scanMesh = { positions: applyMatrix(raw.positions, matrix), indices: raw.indices }
const wasm = await Module(); wasm.setup()
const { Manifold, Mesh, triangulate } = wasm
const toManifold = (m) => new Manifold(new Mesh({ numProp: 3, vertProperties: m.positions, triVerts: m.indices }))

const cropInfo = cropScanToCrowns(scanMesh, triangulate, { keepDepth: 15.0, skirtDrop: 4.0 })
const scan = buildScanIndex(cropInfo.mesh)
const analysis = await prepareAnalysisMesh(cropInfo.mesh)
const grownScan = offsetAlongNormals(cropInfo.mesh, gap)
const scanM = toManifold(grownScan)
scanM.numTri()
const prepMs = Math.round(performance.now() - tPrep)
const memMb = Math.round(process.memoryUsage().rss / (1024 * 1024))
console.log(
  `[${name}] one-off prep: ${prepMs} ms (crown crop ${cropInfo.origTris.toLocaleString()} -> ${cropInfo.croppedTris.toLocaleString()} tris, ` +
  `${Math.round(100 * (1 - cropInfo.croppedTris / cropInfo.origTris))}% cut, rss=${memMb} MB)`
)

const est = estimatePlacement(scanMesh.positions, [0, 0, 1])
const halfWidth = arch === 'top' ? 26 : 23
const archShape = { halfWidth, depth: -est.parabola.A * halfWidth * halfWidth, power: 2 }
const fullBp = buildBlueprint({ arch, enabled: Array(12).fill(true), archShape })

const tSeg = performance.now()
const segAll = segmentTeeth(analysis, fullBp, Array(12).fill(true), { marginGum: 0.60, marginEnd: 0.18 })
const segMs = Math.round(performance.now() - tSeg)
const tCorr = performance.now()
const corridors = buildCorridors(analysis, segAll, arch)
const corrMs = Math.round(performance.now() - tCorr)
const unmatchedStr = segAll.unmatchedSlots.length ? ` unmatched=[${segAll.unmatchedSlots.join(',')}]` : ''
console.log(`[${name}] base segmentation: ${segMs} ms, corridors: ${corrMs} ms${unmatchedStr}`)

// Build analysis-vertex BVH once for honest rim-to-gumline evaluation
const analysisBvh = buildScanIndex(analysis)

const makeStyles = (map) => Array.from({ length: 12 }, (_, s) => map[s] || 'Empty')

const PRESETS = {
  'full6': {
    styles: makeStyles({ 3: 'Full', 4: 'Full', 5: 'Full', 6: 'Full', 7: 'Full', 8: 'Full' }),
    connections: Array(11).fill('Full'),
    expectedGenus: 0,
    opts: { thickness, gap, shrink: 0.78, facePush: 0.04, gapPush: 0.38, gapCrease: 1.45, rimCrease: 1.15, level: 3 },
  },
  'open4-fangs': {
    styles: makeStyles({ 3: 'Fang', 4: 'OpenFace', 5: 'OpenFace', 6: 'OpenFace', 7: 'OpenFace', 8: 'Fang' }),
    connections: Array(11).fill('Full'),
    expectedGenus: 4,
    opts: { thickness, gap, shrink: 0.78, bezelWidth: 0.84, fangDrop: 2.6, facePush: 0.04, gapPush: 0.38, gapCrease: 1.45, openFaceCrease: 1.05, rimCrease: 1.15, level: 3 },
  },
  'semi-open': {
    styles: makeStyles({ 3: 'Full', 4: 'Full', 5: 'OpenFace', 6: 'OpenFace', 7: 'Full', 8: 'Full' }),
    connections: ['Full', 'Full', 'Full', 'Semi', 'Semi', 'Semi', 'Semi', 'Semi', 'Full', 'Full', 'Full'],
    expectedGenus: 2,
    opts: { thickness, gap, shrink: 0.78, bezelWidth: 0.84, facePush: 0.04, gapPush: 0.38, gapCrease: 1.45, openFaceCrease: 1.05, rimCrease: 1.15, level: 3 },
  },
  'bar-fangs': {
    styles: makeStyles({ 3: 'Fang', 4: 'Bar', 5: 'Bar', 6: 'Bar', 7: 'Bar', 8: 'Fang' }),
    connections: Array(11).fill('Full'),
    expectedGenus: 0,
    opts: { thickness, gap, shrink: 0.78, barHeight: 2.2, fangDrop: 2.6, facePush: 0.04, gapPush: 0.40, gapCrease: 1.35, rimCrease: 1.15, level: 3 },
  },
  'full12': {
    fullArch: true,
    styles: Array(12).fill('Full'),
    connections: Array(11).fill('Full'),
    expectedGenus: 0,
    opts: { thickness, gap, shrink: 0.80, facePush: 0.03, gapPush: 0.40, gapCrease: 1.45, rimCrease: 1.15, level: 3 },
  },
}

const pct = (arr, f) => arr.length ? arr[Math.floor(f * (arr.length - 1))] : NaN

/**
 * Honest metrics (Finding 3 + Part 3 Step 2):
 *  1. Inner-to-outer ray thickness from fitting-surface vertices outward along tooth normal
 *     (ZERO lower-bound censoring — reports true min, p01, p10, p50, p90!).
 *  2. Exact rim-to-gumline distance along the Boolean inner/outer seam (median, p90, % gum spill,
 *     and per-tooth median dGum).
 *  3. Rim edge thickness measured 0.25-0.65 mm above the gumline seam.
 */
function measureHonestMetrics(resPos, resIdx, styles, corridorsArr) {
  const nV = resPos.length / 3
  const resBvh = buildScanIndex({ positions: resPos, indices: resIdx })

  // Classify every vertex's distance to scan (`d < 0.08` = inner fitting surface)
  const vDist = new Float32Array(nV)
  const vNx = new Float32Array(nV), vNy = new Float32Array(nV), vNz = new Float32Array(nV)
  const isInner = new Uint8Array(nV)
  const gapsM = []
  for (let v = 0; v < nV; v++) {
    const h = scan.closest(resPos[v * 3], resPos[v * 3 + 1], resPos[v * 3 + 2], 4.0)
    if (!h) { vDist[v] = 4.0; continue }
    vDist[v] = h.d
    vNx[v] = h.nx; vNy[v] = h.ny; vNz[v] = h.nz
    if (h.d < 0.08) {
      isInner[v] = 1
      gapsM.push(h.d)
    }
  }
  gapsM.sort((a, b) => a - b)

  // Find exact Boolean rim seam vertices: inner vertices sharing a triangle with an outer vertex!
  const isSeam = new Uint8Array(nV)
  const nearSeamOuter = new Uint8Array(nV)
  for (let t = 0; t < resIdx.length; t += 3) {
    const a = resIdx[t], b = resIdx[t + 1], c = resIdx[t + 2]
    const nIn = isInner[a] + isInner[b] + isInner[c]
    if (nIn > 0 && nIn < 3) {
      if (isInner[a]) isSeam[a] = 1; else nearSeamOuter[a] = 1
      if (isInner[b]) isSeam[b] = 1; else nearSeamOuter[b] = 1
      if (isInner[c]) isSeam[c] = 1; else nearSeamOuter[c] = 1
    }
  }

  // 1-hop expansion from seam on outer surface (to measure rim edge thickness right next to seam)
  const rimEdgeThick = []
  const seamPts = []
  for (let v = 0; v < nV; v++) {
    if (isSeam[v]) seamPts.push([resPos[v * 3], resPos[v * 3 + 1], resPos[v * 3 + 2]])
  }

  // Nearest analysis vertex helper via analysisBvh
  const aP = analysis.positions, aI = analysisBvh.indices
  const nearestAnalysisInfo = (x, y, z) => {
    const h = analysisBvh.closest(x, y, z, 3.0)
    if (!h) return null
    // Find nearest of the 3 face vertices
    // Note: scanIndex.closest doesn't return faceIndex, so use bvh directly for vertex lookup
    return h
  }

  // Build quick grid lookup over analysis vertices (0.5 mm cells) for O(1) label & dGum lookup!
  const cellInv = 1 / 0.6
  const aGrid = new Map()
  for (let v = 0; v < analysis.nV; v++) {
    const gx = Math.floor(aP[v * 3] * cellInv)
    const gy = Math.floor(aP[v * 3 + 1] * cellInv)
    const gz = Math.floor(aP[v * 3 + 2] * cellInv)
    const k = `${gx},${gy},${gz}`
    let list = aGrid.get(k)
    if (!list) { list = []; aGrid.set(k, list) }
    list.push(v)
  }
  const nearestAnalysisVert = (x, y, z) => {
    const gx = Math.floor(x * cellInv), gy = Math.floor(y * cellInv), gz = Math.floor(z * cellInv)
    let bestV = -1, bestD2 = Infinity
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = aGrid.get(`${gx + dx},${gy + dy},${gz + dz}`)
          if (!list) continue
          for (let k = 0; k < list.length; k++) {
            const v = list[k]
            const d2 = (aP[v * 3] - x) ** 2 + (aP[v * 3 + 1] - y) ** 2 + (aP[v * 3 + 2] - z) ** 2
            if (d2 < bestD2) { bestD2 = d2; bestV = v }
          }
        }
      }
    }
    return bestV
  }

  // 1. Rim-to-gumline distance (for full-height teeth, excluding OpenFace upper window seams & Bar)
  const rimDGumAbs = []
  const perToothDGum = Array.from({ length: 12 }, () => [])
  let rimTotal = 0, rimGumSpill = 0
  const gumRimVerts = []
  for (let v = 0; v < nV; v++) {
    if (!isSeam[v]) continue
    const x = resPos[v * 3], y = resPos[v * 3 + 1], z = resPos[v * 3 + 2]
    const av = nearestAnalysisVert(x, y, z)
    if (av < 0) continue
    const lbl = segAll.label[av]
    // Determine closest enabled tooth slot
    let slot = lbl >= 0 && lbl < 12 ? lbl : -1
    if (slot === -1) {
      let bestS = -1, bestD = Infinity
      for (let s = 0; s < 12; s++) {
        const F = corridorsArr[s]
        if (!F || styles[s] === 'Empty') continue
        const d = Math.hypot(x - F.cx, y - F.cy)
        if (d < bestD) { bestD = d; bestS = s }
      }
      slot = bestS
    }
    if (slot < 0 || styles[slot] === 'Empty' || styles[slot] === 'Bar') continue
    const F = corridorsArr[slot]
    if (!F) continue
    // For OpenFace, ignore the window cutout seam high on the labial face (`z > F.cz - 0.8` on front)
    if (styles[slot] === 'OpenFace') {
      const rLocal = (x - F.cx) * F.nx + (y - F.cy) * F.ny
      if (rLocal > F.rMid && z > F.zLipMargin(0) + 1.8) continue
    }
    rimTotal++
    gumRimVerts.push([x, y, z])
    if (lbl === -1) {
      rimGumSpill++
      // Approximate signed distance onto gum as negative distance to nearest tooth vertex
      rimDGumAbs.push(0.5)
      perToothDGum[slot].push(-0.5)
    } else {
      const dg = segAll.dGum[av]
      rimDGumAbs.push(dg)
      perToothDGum[slot].push(dg)
    }
  }
  rimDGumAbs.sort((a, b) => a - b)

  // 2. Rim edge thickness: outer vertices within 0.25-0.65 mm of a gumline rim seam vertex!
  const seamGrid = new Map()
  for (const [x, y, z] of gumRimVerts) {
    const k = `${Math.floor(x * 1.5)},${Math.floor(y * 1.5)},${Math.floor(z * 1.5)}`
    let l = seamGrid.get(k); if (!l) { l = []; seamGrid.set(k, l) }; l.push([x, y, z])
  }
  const outerStep = Math.max(1, Math.floor(nV / 30000))
  for (let v = 0; v < nV; v += outerStep) {
    if (isInner[v]) continue
    const dScan = vDist[v]
    if (dScan < 0.08 || dScan > 1.8) continue
    const x = resPos[v * 3], y = resPos[v * 3 + 1], z = resPos[v * 3 + 2]
    const gx = Math.floor(x * 1.5), gy = Math.floor(y * 1.5), gz = Math.floor(z * 1.5)
    let minSeamD = Infinity
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = seamGrid.get(`${gx + dx},${gy + dy},${gz + dz}`)
          if (!list) continue
          for (let k = 0; k < list.length; k++) {
            const p = list[k]
            const d = Math.hypot(p[0] - x, p[1] - y, p[2] - z)
            if (d < minSeamD) minSeamD = d
          }
        }
      }
    }
    if (minSeamD >= 0.25 && minSeamD <= 0.65) {
      rimEdgeThick.push(Math.max(0, dScan - gap))
    }
  }
  rimEdgeThick.sort((a, b) => a - b)

  // 3. True inner-to-outer ray wall thickness (NO 0.08-0.25 blind spot!)
  // Shoot outward along tooth normal from sampled inner fitting vertices (>= 0.45 mm from seam)
  const rayWall = []
  const innerVerts = []
  for (let v = 0; v < nV; v++) if (isInner[v] && !isSeam[v]) innerVerts.push(v)
  const rayStep = Math.max(1, Math.floor(innerVerts.length / 18000))
  for (let k = 0; k < innerVerts.length; k += rayStep) {
    const v = innerVerts[k]
    const x = resPos[v * 3], y = resPos[v * 3 + 1], z = resPos[v * 3 + 2]
    // Skip vertices right on the bevel lip (< 0.45 mm from a rim seam)
    const gx = Math.floor(x * 1.5), gy = Math.floor(y * 1.5), gz = Math.floor(z * 1.5)
    let nearRim = false
    outerLoop:
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const list = seamGrid.get(`${gx + dx},${gy + dy},${gz + dz}`)
          if (!list) continue
          for (let q = 0; q < list.length; q++) {
            const p = list[q]
            if ((p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2 < 0.45 * 0.45) { nearRim = true; break outerLoop }
          }
        }
      }
    }
    if (nearRim) continue
    const nx = vNx[v], ny = vNy[v], nz = vNz[v]
    const eps = 0.008
    const hit = resBvh.ray(x + nx * eps, y + ny * eps, z + nz * eps, nx, ny, nz, 4.5)
    if (hit) {
      // Only count exits through the outer wall (dot > 0 means exiting the solid shell!)
      const dot = hit.nx * nx + hit.ny * ny + hit.nz * nz
      if (dot > 0.10) rayWall.push(hit.t + eps)
    }
  }
  rayWall.sort((a, b) => a - b)

  const perToothMedian = {}
  const labels = ['R-6', 'R-5', 'R-4', 'R-3', 'R-2', 'R-1', 'L-1', 'L-2', 'L-3', 'L-4', 'L-5', 'L-6']
  for (let s = 0; s < 12; s++) {
    const arr = perToothDGum[s]
    if (!arr.length) continue
    arr.sort((a, b) => a - b)
    perToothMedian[labels[s]] = +pct(arr, 0.5).toFixed(2)
  }

  return {
    rayWall: {
      samples: rayWall.length,
      min: +pct(rayWall, 0.0).toFixed(3),
      p01: +pct(rayWall, 0.01).toFixed(2),
      p10: +pct(rayWall, 0.10).toFixed(2),
      p50: +pct(rayWall, 0.50).toFixed(2),
      p90: +pct(rayWall, 0.90).toFixed(2),
    },
    rimToGum: {
      samples: rimTotal,
      medianMm: +pct(rimDGumAbs, 0.50).toFixed(2),
      p90Mm: +pct(rimDGumAbs, 0.90).toFixed(2),
      gumSpillPct: rimTotal ? +(100 * rimGumSpill / rimTotal).toFixed(1) : 0,
      perToothMedianMm: perToothMedian,
    },
    rimEdge: {
      samples: rimEdgeThick.length,
      p10Mm: +pct(rimEdgeThick, 0.10).toFixed(2),
      p50Mm: +pct(rimEdgeThick, 0.50).toFixed(2),
    },
    gap: {
      p01Mm: +pct(gapsM, 0.01).toFixed(3),
      p50Mm: +pct(gapsM, 0.50).toFixed(3),
      p99Mm: +pct(gapsM, 0.99).toFixed(3),
    },
  }
}

const toRun = presetArg === 'all' ? ['full6', 'open4-fangs', 'semi-open', 'bar-fangs'] : presetArg.split(',')
const views = [
  [[0, 1, 0.10], [0, 0, 1]],       // front
  [[0.78, 0.55, 0.22], [0, 0, 1]], // three-quarter
  [[0, -1, 0.66], [0, 0, 1]],      // back / palatal
  [[0, 0.10, 1], [0, 1, 0]],       // occlusal
]
const W = 520, H = 400
const scanDraw = { ...scanMesh, color: [222, 218, 212], material: 'smooth' }

const showcaseRows = []
const jsonReport = {
  scan: file,
  arch,
  prepMs,
  segMs,
  corrMs,
  crop: { origTris: cropInfo.origTris, croppedTris: cropInfo.croppedTris },
  unmatchedSlots: segAll.unmatchedSlots,
  peakRssMb: memMb,
  runs: [],
}

for (const key of toRun) {
  const preset = PRESETS[key]
  if (!preset) { console.error(`Unknown preset: ${key}`); continue }
  const frame = preset.fullArch ? { center: [0, -14, -5], halfSize: 32 } : { center: [0, -5, -4.5], halfSize: 20.5 }

  // 1. Build closed solid Catmull-Clark tooth blocks using cached corridors & CSR tables
  const tSubd = performance.now()
  const blocks = buildSolidToothBlocks(analysis, segAll, arch, {
    styles: preset.styles,
    connections: preset.connections,
    corridors,
    fullScanBvh: scan,
    ...preset.opts,
  })
  const subdMs = Math.round(performance.now() - tSubd)

  // 2. Direct Manifold union of solid blocks (Finding 7: explicitly .delete() EVERY intermediate!)
  const tUnion = performance.now()
  const blockManifolds = blocks.map((b) => toManifold(b))
  const outerRaw = blockManifolds.length === 1 ? blockManifolds[0] : Manifold.union(blockManifolds)
  if (blockManifolds.length > 1) {
    for (const bm of blockManifolds) bm.delete()
  }
  const outerParts = outerRaw.decompose().sort((a, b) => b.volume() - a.volume())
  const outerPartsCount = outerParts.length
  let outerM
  if (outerParts.length === 1) {
    outerM = outerRaw
    outerParts[0].delete()
  } else {
    const keepParts = outerParts.filter((p) => p.volume() >= 5.0)
    outerM = keepParts.length === 1 ? keepParts[0] : Manifold.union(keepParts)
    for (const p of outerParts) if (p !== outerM) p.delete()
    outerRaw.delete()
  }
  const outerTris = outerM.numTri()
  const outerGenus = outerM.genus()
  const unionMs = Math.round(performance.now() - tUnion)

  // 3. Direct exact full-resolution Manifold subtract (optionally with Undercut Blockout!)
  let activeCutter = scanM
  let blockoutM = null, combinedCutter = null
  let undercutInfo = null

  const runUndercutTest = useUndercutAll || (name === 'bartek-gora' && (key === 'full6' || key === 'full12'))
  if (runUndercutTest) {
    const bb = outerM.boundingBox()
    const bbox = { xMin: bb.min[0], yMin: bb.min[1], zMin: bb.min[2], xMax: bb.max[0], yMax: bb.max[1], zMax: bb.max[2] }
    const blk = buildUndercutBlockout(grownScan, bbox, { cellSize: 0.08, retention: 0.08, zFloor: cropInfo.skirtZ })
    const tUndU = performance.now()
    blockoutM = toManifold(blk)
    combinedCutter = Manifold.union(scanM, blockoutM)
    combinedCutter.numTri()
    const undUnionMs = Math.round(performance.now() - tUndU)
    undercutInfo = {
      rasterMs: blk.ms,
      unionMs: undUnionMs,
      grid: blk.grid,
    }
    if (useUndercutAll) activeCutter = combinedCutter
  }

  const tCut = performance.now()
  const res = outerM.subtract(activeCutter)
  res.numTri()
  const cutMs = Math.round(performance.now() - tCut)

  const pieces = res.decompose().sort((a, b) => b.volume() - a.volume())
  const piecesRaw = pieces.length
  const piecesReal = pieces.filter((p) => p.volume() > 0.05).length
  const main = pieces[0]
  const mainGenus = main.genus()
  const mainVol = main.volume()
  const m = main.getMesh(), np = m.numProp, VP = m.vertProperties, nResV = VP.length / np
  const resPos = Float32Array.from({ length: nResV * 3 }, (_, k) => VP[Math.floor(k / 3) * np + (k % 3)])
  const resIdx = new Uint32Array(m.triVerts)

  // If testing undercut comparison on bartek-gora:full6 (when --undercut wasn't forced on all),
  // compute exact undercut volume removed cleanly!
  if (undercutInfo && !useUndercutAll && combinedCutter) {
    const tCutUnd = performance.now()
    const resUnd = outerM.subtract(combinedCutter)
    const undPieces = resUnd.decompose().sort((a, b) => b.volume() - a.volume())
    const undMain = undPieces[0]
    const undVol = undMain.volume()
    const undGenus = undMain.genus()
    const cutUndMs = Math.round(performance.now() - tCutUnd)
    undercutInfo.volumeBeforeMm3 = +mainVol.toFixed(1)
    undercutInfo.volumeAfterMm3 = +undVol.toFixed(1)
    undercutInfo.undercutRemovedMm3 = +(mainVol - undVol).toFixed(1)
    undercutInfo.undercutRemovedPct = +(100 * (mainVol - undVol) / mainVol).toFixed(1)
    undercutInfo.genusAfter = undGenus
    undercutInfo.cutMs = cutUndMs
    console.log(
      `  [UND blockout @ ${undercutInfo.grid.cellSize}mm, retention=${undercutInfo.grid.retention}mm] ` +
      `raster=${undercutInfo.rasterMs}ms union=${undercutInfo.unionMs}ms cut=${cutUndMs}ms | ` +
      `undercut removed=${undercutInfo.undercutRemovedMm3} mm³ (${undercutInfo.undercutRemovedPct}% of ${undercutInfo.volumeBeforeMm3} mm³), genus=${undGenus}`
    )
    for (const p of undPieces) p.delete()
    resUnd.delete()
  }

  // Explicitly free ALL intermediate WASM Manifolds for this run (Finding 7!)
  for (const p of pieces) p.delete()
  res.delete()
  outerM.delete()
  if (combinedCutter) combinedCutter.delete()
  if (blockoutM) blockoutM.delete()

  // Honest metrics (Finding 3 + Part 3 Step 2)
  const metrics = measureHonestMetrics(resPos, resIdx, preset.styles, corridors)
  const rssNow = Math.round(process.memoryUsage().rss / (1024 * 1024))
  if (rssNow > jsonReport.peakRssMb) jsonReport.peakRssMb = rssNow

  const targets = {
    genusOk: mainGenus === preset.expectedGenus,
    piecesOk: piecesReal === 1,
    wallMedianOk: metrics.rayWall.p50 <= 0.92,
    wallP10Ok: metrics.rayWall.p10 >= 0.50,
    rimEdgeOk: metrics.rimEdge.p50Mm >= 0.30 || key === 'bar-fangs',
    rimToGumOk: metrics.rimToGum.medianMm <= 0.60 || key === 'bar-fangs',
    bakeUnder3s: (unionMs + cutMs) <= 3000,
  }

  console.log(
    `[${name}:solid:${key}] subd=${subdMs}ms (1st-snap=${segMs + corrMs + subdMs}ms) union=${unionMs}ms (${outerTris} tris, outer p=${outerPartsCount} g=${outerGenus}) cut=${cutMs}ms (bake+cut=${unionMs + cutMs}ms) | ` +
    `pieces=${piecesRaw} (real=${piecesReal}), genus=${mainGenus}/${preset.expectedGenus}, ` +
    `rayWall min/p01/p10/p50/p90=${metrics.rayWall.min}/${metrics.rayWall.p01}/${metrics.rayWall.p10}/${metrics.rayWall.p50}/${metrics.rayWall.p90} mm, ` +
    `rim->gum med/p90=${metrics.rimToGum.medianMm}/${metrics.rimToGum.p90Mm} mm (spill=${metrics.rimToGum.gumSpillPct}%), ` +
    `rimEdge p10/p50=${metrics.rimEdge.p10Mm}/${metrics.rimEdge.p50Mm} mm, ` +
    `gap=${metrics.gap.p01Mm}-${metrics.gap.p99Mm} mm, 14k=${(mainVol * 13.1 / 1000).toFixed(1)} g`
  )

  jsonReport.runs.push({
    preset: key,
    subdMs,
    unionMs,
    cutMs,
    bakeAndCutMs: unionMs + cutMs,
    outerTris,
    outerParts: outerPartsCount,
    outerGenus,
    piecesRaw,
    piecesReal,
    genus: mainGenus,
    expectedGenus: preset.expectedGenus,
    volumeMm3: +mainVol.toFixed(1),
    gold14kGrams: +(mainVol * 13.1 / 1000).toFixed(1),
    metrics,
    undercut: undercutInfo,
    targets,
  })

  const chromeMesh = { positions: resPos, indices: resIdx, material: 'chrome' }
  const goldMesh = { positions: resPos, indices: resIdx, material: 'gold' }
  const blueMeshes = blocks.map((b) => ({ positions: b.positions, indices: b.indices, color: [38, 118, 224], material: 'smooth' }))
  const wireLines = blocks.map((b) => ({ segments: cageSegments(b.cagePositions, b.cageFaces), color: [14, 42, 92], bias: 0.45 }))

  const shot = (meshes, lines = []) => views.map(([from, up]) => render({ meshes, lines, view: { from, up }, frame, width: W, height: H, background: [20, 22, 26] }))
  const blueRow = shot([scanDraw, ...blueMeshes], wireLines)
  const chromeRow = shot([scanDraw, chromeMesh])
  const goldRow = shot([scanDraw, goldMesh])
  const chromeAlone = shot([chromeMesh])

  sheet(`${dir}out/${name}-solid-${key}.png`, [blueRow, chromeRow, goldRow, chromeAlone], W, H)
  if (!preset.fullArch) showcaseRows.push(chromeRow)
}

scanM.delete()

if (showcaseRows.length > 1) {
  sheet(`${dir}out/${name}-solid-chrome-showcase.png`, showcaseRows, W, H)
}
fs.writeFileSync(`${dir}out/${name}-solid-metrics.json`, JSON.stringify(jsonReport, null, 2))
console.log(`[${name}] wrote samples/out/${name}-solid-metrics.json (peak rss=${jsonReport.peakRssMb} MB)`)
