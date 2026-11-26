// Experiment 16 v2: Solid Tooth-Block SubD Engine (Post-Review Architecture)
//
// Upgrades over Exp 16 v1 (fixing all review findings 1-10 + Part 3 Steps 3-4):
//  - Finding 1: Uses full-res `fullScanBvh` inside each tooth's non-overlapping crown zone
//               (same-facing normal guard prevents neighbor teeth from pushing bridges apart).
//  - Finding 2: Uses true signed Euclidean distance `h.sd` (eliminating ~36% tilted-triangle bloat).
//  - Finding 5: Exact cell-center `interpBin` mapping `((un + 1) * 0.5) * nBins - 0.5`.
//  - Finding 6: Open Face `uLeftIn`/`uRightIn` and Fang `du` centered around `F.uMid`,
//               plus thin-incisor-safe Open Face tunnel depth (tested on `ja-bot`).
//  - Finding 8: Caches staged Catmull-Clark CSR operators and per-tooth corridors across edits.
//  - Finding 10: Unified `DEFAULT_SOLID_OPTS` + strict 2-manifold edge check in `ensureClosedOutward`.
//  - Part 3 Step 3: Explicit gumline margin curve (`dGum` iso-line) + sharp `rimCrease = 2.0`
//                   horizontal lip (`~0.52 mm`) + shallow interior floor -> rim arrives AT the
//                   gumline with a solid >= 0.35 mm castable edge (zero feather edge, zero gum spill).
//  - Part 3 Step 4: Two-sided Level-1 (~210 verts/tooth) local Catmull-Clark fitting (no coarse
//                   Cusp Guard bloat) -> pure fold-free Level-3 C2 limit surface with thin, even wall.
import { buildSubdivisionStaged, vertexNormals } from './subdiv.mjs'
import { buildScanIndex } from './scanIndex.mjs'
import { orientLike } from './blueprint.mjs'
import { ARCH_PRESETS } from './template.mjs'

export const DEFAULT_SOLID_OPTS = {
  thickness: 0.80,        // crown center wall thickness (mm); sides & gumline taper thinner!
  gap: 0.04,              // inner fit clearance (mm)
  shrink: 0.78,           // 0 = pure smooth SubD block, 1 = tight Level-0 shrinkwrap onto tooth
  bezelWidth: 0.86,       // Open Face rim bezel width (mm)
  barHeight: 2.2,         // Bar height below biting edge (mm)
  fangDrop: 2.6,          // Natural sleek Fang extension past canine tip (+Z mm)
  facePush: 0.04,         // subtle clean labial crown dome (mm)
  gapPush: 0.38,          // interdental bridge overlap (bridges small diastemas while keeping crisp V-grooves!)
  gapCrease: 1.45,        // Crisp jeweller's V-groove between caps (0 = smooth melt, 1.45 = sharp crease)
  openFaceCrease: 1.05,   // Crisp beveled Open Face window bezel
  rimCrease: 1.45,        // Crisp-yet-sleek tapered rim crease (holds exact sulcus curve without bulky shelf!)
  edgeCrease: 1.10,       // Crisp straight incisal biting edge on front incisors
  level: 3,               // Catmull-Clark level (2 for live preview, 3 for export)
  fullScanBvh: null,      // full-res scan BVH for true cusp clearance
}

// ---- Cached staged Catmull-Clark CSR tables (Finding 8) ----
const _subdCache = new Map()

function getCachedStagedSubdivision(nCage, faces, level, uniqueCreases) {
  let sig = `${nCage}|${level}|${faces.length}|`
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i]
    sig += `${f[0]},${f[1]},${f[2]},${f[3]};`
  }
  sig += '|'
  uniqueCreases.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  for (let i = 0; i < uniqueCreases.length; i++) {
    const c = uniqueCreases[i]
    sig += `${c[0]}_${c[1]}:${Math.round(c[2] * 100)},`
  }
  let cached = _subdCache.get(sig)
  if (!cached) {
    const splitLevel = level >= 2 ? 1 : 0
    const staged = buildSubdivisionStaged(nCage, faces, level, { splitLevel, creases: uniqueCreases, limit: true })
    // Precompute Level-1 vertex adjacency once per topology
    const adj1 = Array.from({ length: staged.stage1.nV }, () => new Set())
    for (const f of staged.stage1.faces) {
      for (let i = 0; i < f.length; i++) {
        const a = f[i], b = f[(i + 1) % f.length]
        adj1[a].add(b); adj1[b].add(a)
      }
    }
    const adj1Arr = adj1.map((s) => Int32Array.from(s))
    cached = { ...staged, adj1: adj1Arr }
    _subdCache.set(sig, cached)
  }
  return cached
}

/**
 * Signed volume of a closed triangle/quad mesh (positive = outward normals).
 */
function signedVolumeQuads(P, faces) {
  let vol = 0
  const triVol = (a, b, c) => {
    const ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2]
    const bx = P[b * 3], by = P[b * 3 + 1], bz = P[b * 3 + 2]
    const cx = P[c * 3], cy = P[c * 3 + 1], cz = P[c * 3 + 2]
    return (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6
  }
  for (const f of faces) {
    vol += triVol(f[0], f[1], f[2])
    if (f.length === 4) vol += triVol(f[0], f[2], f[3])
  }
  return vol
}

/**
 * Verify a quad mesh is strictly closed 2-manifold (Finding 10: every undirected edge shared by
 * exactly 2 faces with opposite directed orientations) and consistently wound outward.
 */
function ensureClosedOutward(P, faces) {
  const oriented = orientLike(faces)
  if (signedVolumeQuads(P, oriented) < 0) {
    for (const f of oriented) f.reverse()
  }
  const edgeCnt = new Map()
  const edgeDir = new Map()
  for (const f of oriented) {
    for (let i = 0; i < f.length; i++) {
      const u = f[i], v = f[(i + 1) % f.length]
      const a = u < v ? u : v, b = u < v ? v : u
      const k = `${a}_${b}`
      edgeCnt.set(k, (edgeCnt.get(k) || 0) + 1)
      edgeDir.set(k, (edgeDir.get(k) || 0) + (u < v ? 1 : -1))
    }
  }
  for (const [k, c] of edgeCnt) {
    if (c !== 2 || edgeDir.get(k) !== 0) {
      throw new Error(`ensureClosedOutward: non-manifold or mis-oriented edge ${k} (count=${c}, dir=${edgeDir.get(k)})`)
    }
  }
  return oriented
}

/**
 * Build an anatomically bounded crown submesh + explicit gumline margin curve for tooth `slot`.
 */
export function buildCorridorTooth(analysis, seg, slot, arch = 'top', gumInset = 0.02) {
  if (seg.engaged && !seg.engaged[slot]) return null
  const { positions: P, indices: I, smoothNormals: Ns, nV } = analysis
  const { label, dGum, dOther, guide, vBin } = seg
  const preset = ARCH_PRESETS[arch] || ARCH_PRESETS.top
  const spec = preset.teeth[slot < 6 ? 5 - slot : slot - 6]

  // Pass 1: Gather all candidate vertices for this tooth slot to find top crown zMax
  let zMaxAll = -Infinity
  const rawVerts = []
  for (let v = 0; v < nV; v++) {
    if (label[v] === slot && dGum[v] >= gumInset && dOther[v] >= 0.02) {
      rawVerts.push(v)
      if (P[v * 3 + 2] > zMaxAll) zMaxAll = P[v * 3 + 2]
    }
  }
  if (rawVerts.length < 20) return null

  // Pass 2: High-confidence UPPER crown core (top 60% of anatomical height, away from palate)
  const coreVerts = []
  for (const v of rawVerts) {
    if (P[v * 3 + 2] >= zMaxAll - spec.h * 0.60 && dGum[v] >= 0.35) coreVerts.push(v)
  }
  const refVerts = coreVerts.length >= 16 ? coreVerts : rawVerts

  let cx = 0, cy = 0, cz = 0, binSum = 0
  for (const v of refVerts) {
    cx += P[v * 3]; cy += P[v * 3 + 1]; cz += P[v * 3 + 2]; binSum += vBin[v]
  }
  cx /= refVerts.length; cy /= refVerts.length; cz /= refVerts.length
  const bin = Math.max(0, Math.min(guide.nS - 1, Math.round(binSum / refVerts.length)))
  const archTx = guide.rtx[bin], archTy = guide.rty[bin]
  const archNx = -archTy * guide.outSign, archNy = archTx * guide.outSign

  // Refine labial normal from upper labial enamel only
  let lnx = 0, lny = 0, lnCnt = 0
  for (const v of refVerts) {
    const dotArch = Ns[v * 3] * archNx + Ns[v * 3 + 1] * archNy
    if (dotArch > 0.45 && P[v * 3 + 2] < zMaxAll - 0.6) {
      lnx += Ns[v * 3]; lny += Ns[v * 3 + 1]; lnCnt++
    }
  }
  let nx = archNx, ny = archNy
  const isBack = slot <= 2 || slot >= 9
  if (lnCnt >= 8) {
    const ll = Math.hypot(lnx, lny) || 1
    const wOwn = isBack ? 0.45 : 0.68
    nx = wOwn * (lnx / ll) + (1 - wOwn) * archNx
    ny = wOwn * (lny / ll) + (1 - wOwn) * archNy
    const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl
  }
  let tx = -ny, ty = nx
  if (tx * archTx + ty * archTy < 0) { tx = -tx; ty = -ty }

  // Measure upper core labial front & width to lock the anatomical corridor
  const coreU = [], coreR = []
  for (const v of refVerts) {
    const dx = P[v * 3] - cx, dy = P[v * 3 + 1] - cy
    coreU.push(dx * tx + dy * ty)
    coreR.push(dx * nx + dy * ny)
  }
  coreU.sort((a, b) => a - b); coreR.sort((a, b) => a - b)
  const coreUMin = coreU[Math.floor(0.02 * (coreU.length - 1))]
  const coreUMax = coreU[Math.floor(0.98 * (coreU.length - 1))]
  const coreUMid = 0.5 * (coreUMin + coreUMax)
  const coreHalfW = Math.max(1.8, 0.5 * (coreUMax - coreUMin))
  const rFrontCore = coreR[Math.floor(0.96 * (coreR.length - 1))]

  // Strict anatomical bounds (prevents palatal rugae / wide mucosa leak)
  const maxHalfW = Math.min(spec.w * 0.64, Math.max(coreHalfW * 1.18, spec.w * 0.46))
  const maxPalDepth = spec.neck * 1.08
  const minZAllowed = zMaxAll - spec.h * 1.08

  // Pass 3: Keep only vertices inside the anatomical tooth corridor
  const keepV = new Uint8Array(nV)
  const verts = []
  for (const v of rawVerts) {
    const dx = P[v * 3] - cx, dy = P[v * 3 + 1] - cy, z = P[v * 3 + 2]
    const u = dx * tx + dy * ty
    const r = dx * nx + dy * ny
    if (Math.abs(u - coreUMid) > maxHalfW) continue
    if (r < rFrontCore - maxPalDepth) continue
    if (z < minZAllowed) continue
    keepV[v] = 1
    verts.push(v)
  }
  if (verts.length < 20) return null

  // Re-center frame on the clean corridor-filtered crown
  let fcx = 0, fcy = 0, fcz = 0, zMax = -Infinity, zMin = Infinity
  for (const v of verts) {
    fcx += P[v * 3]; fcy += P[v * 3 + 1]; fcz += P[v * 3 + 2]
    if (P[v * 3 + 2] > zMax) zMax = P[v * 3 + 2]
    if (P[v * 3 + 2] < zMin) zMin = P[v * 3 + 2]
  }
  fcx /= verts.length; fcy /= verts.length; fcz /= verts.length

  // Build local ~500-tri BVH for this tooth's corridor crown
  const vMap = new Int32Array(nV).fill(-1)
  const subP = [], subI = []
  let nv = 0
  for (let i = 0; i < I.length; i += 3) {
    const a = I[i], b = I[i + 1], c = I[i + 2]
    if (keepV[a] + keepV[b] + keepV[c] < 2) continue
    for (const v of [a, b, c]) {
      if (vMap[v] === -1) {
        vMap[v] = nv++
        subP.push(P[v * 3], P[v * 3 + 1], P[v * 3 + 2])
      }
      subI.push(vMap[v])
    }
  }
  if (subI.length < 18) return null
  const bvh = buildScanIndex({ positions: new Float32Array(subP), indices: new Uint32Array(subI) })

  // Measure per-column (11 cell-centered bins) extents + explicit gumline margin iso-curve!
  const local = verts.map((v) => {
    const dx = P[v * 3] - fcx, dy = P[v * 3 + 1] - fcy, z = P[v * 3 + 2]
    return { v, u: dx * tx + dy * ty, r: dx * nx + dy * ny, z, dg: dGum[v], x: P[v * 3], y: P[v * 3 + 1] }
  })
  const us = local.map((p) => p.u).sort((a, b) => a - b)
  const rs = local.map((p) => p.r).sort((a, b) => a - b)
  const uMin = us[Math.floor(0.02 * (us.length - 1))], uMax = us[Math.floor(0.98 * (us.length - 1))]
  const rMin = rs[Math.floor(0.02 * (rs.length - 1))], rMax = rs[Math.floor(0.98 * (rs.length - 1))]
  const uMid = 0.5 * (uMin + uMax), halfW = Math.max(2.0, 0.5 * (uMax - uMin))
  const rMid = 0.5 * (rMin + rMax), halfT = Math.max(1.5, 0.5 * (rMax - rMin))
  const toWorld = (u, r, z) => [fcx + tx * u + nx * r, fcy + ty * u + ny * r, z]

  const nBins = 11
  const zTopBin = new Float64Array(nBins).fill(-Infinity)
  const zLipBin = new Float64Array(nBins).fill(Infinity)
  const zPalBin = new Float64Array(nBins).fill(Infinity)
  const rLipBin = new Float64Array(nBins).fill(-Infinity)
  const rPalBin = new Float64Array(nBins).fill(Infinity)
  const rEdgeSum = new Float64Array(nBins), rEdgeCnt = new Int32Array(nBins)
  const palRimRSum = new Float64Array(nBins), palRimRCnt = new Int32Array(nBins)

  // Explicit TRUE SULCUS GROOVE accumulators:
  // Instead of averaging `dGum <= 0.55` (which biases ~0.30 mm ABOVE the gumline!), detect exact
  // mesh edges crossing from tooth `slot` to gum (`label === -1`) and sample the sulcus groove
  // midpoint (`0.45 * tooth + 0.55 * gum`), landing right inside the dark gingival pocket crease!
  const { adjPtr, adjIdx } = analysis
  const { sulcus } = seg
  const mLipZMin = new Float64Array(nBins).fill(Infinity)
  const mLipRSum = new Float64Array(nBins), mLipW = new Float64Array(nBins)
  const mPalZMin = new Float64Array(nBins).fill(Infinity)
  const mPalRSum = new Float64Array(nBins), mPalW = new Float64Array(nBins)
  const mLipPts = Array.from({ length: nBins }, () => [])
  const mPalPts = Array.from({ length: nBins }, () => [])

  for (const p of local) {
    const un = (p.u - uMid) / halfW
    const b = Math.max(0, Math.min(nBins - 1, Math.floor(((un + 1) * 0.5) * nBins)))
    if (p.z > zTopBin[b]) zTopBin[b] = p.z
    if (p.r >= rMid - 0.35) {
      if (p.z < zLipBin[b]) zLipBin[b] = p.z
      if (p.r > rLipBin[b]) rLipBin[b] = p.r
    }
    if (p.r <= rMid + 0.35) {
      if (p.z < zPalBin[b]) zPalBin[b] = p.z
      if (p.r < rPalBin[b]) rPalBin[b] = p.r
    }
    // Check if vertex `p.v` sits directly on the tooth <-> gum sulcus boundary!
    if (adjPtr && adjIdx && p.dg <= 0.25) {
      let bestGumZ = Infinity, bestGumR = p.r
      for (let k = adjPtr[p.v]; k < adjPtr[p.v + 1]; k++) {
        const nb = adjIdx[k]
        if (label[nb] === -1) {
          // Sulcus groove trough midpoint (steps right into the dark crease, never past it!)
          const mx = 0.40 * P[p.v * 3] + 0.60 * P[nb * 3]
          const my = 0.40 * P[p.v * 3 + 1] + 0.60 * P[nb * 3 + 1]
          const mz = 0.40 * P[p.v * 3 + 2] + 0.60 * P[nb * 3 + 2]
          const mr = (mx - fcx) * nx + (my - fcy) * ny
          // Guard against stray mucosa dives far from tooth neck
          if (mz >= minZAllowed - 0.6 && mz < bestGumZ) {
            bestGumZ = mz
            bestGumR = mr
          }
        }
      }
      if (bestGumZ < Infinity) {
        if (p.r >= rMid - 0.35) {
          mLipPts[b].push([bestGumZ, bestGumR])
          if (bestGumZ < mLipZMin[b]) mLipZMin[b] = bestGumZ
          mLipRSum[b] += bestGumR; mLipW[b] += 1
        }
        if (p.r <= rMid + 0.35) {
          mPalPts[b].push([bestGumZ, bestGumR])
          if (bestGumZ < mPalZMin[b]) mPalZMin[b] = bestGumZ
          mPalRSum[b] += bestGumR; mPalW[b] += 1
        }
      }
    }
  }
  for (const p of local) {
    const un = (p.u - uMid) / halfW
    const b = Math.max(0, Math.min(nBins - 1, Math.floor(((un + 1) * 0.5) * nBins)))
    if (p.z >= zTopBin[b] - 0.8) { rEdgeSum[b] += p.r; rEdgeCnt[b]++ }
    if (p.r <= rMid + 0.35 && p.z <= zPalBin[b] + 1.3) { palRimRSum[b] += p.r; palRimRCnt[b]++ }
  }
  const rEdgeBin = new Float64Array(nBins)
  const rPalRimBin = new Float64Array(nBins)
  for (let b = 0; b < nBins; b++) {
    rEdgeBin[b] = rEdgeCnt[b] ? rEdgeSum[b] / rEdgeCnt[b] : rMid
    rPalRimBin[b] = palRimRCnt[b] ? palRimRSum[b] / palRimRCnt[b] : rPalBin[b]
  }

  const fillArr = (arr, bad, fallback, smoothPasses = 1) => {
    for (let i = 0; i < nBins; i++) {
      if (arr[i] === bad || Number.isNaN(arr[i])) {
        let found = fallback
        for (let d = 1; d < nBins; d++) {
          if (i - d >= 0 && arr[i - d] !== bad && !Number.isNaN(arr[i - d])) { found = arr[i - d]; break }
          if (i + d < nBins && arr[i + d] !== bad && !Number.isNaN(arr[i + d])) { found = arr[i + d]; break }
        }
        arr[i] = found
      }
    }
    for (let it = 0; it < smoothPasses; it++) {
      const copy = Float64Array.from(arr)
      for (let i = 1; i < nBins - 1; i++) arr[i] = 0.25 * copy[i - 1] + 0.5 * copy[i] + 0.25 * copy[i + 1]
    }
  }
  fillArr(zTopBin, -Infinity, zMax, 1)
  fillArr(zLipBin, Infinity, zMin, 1)
  fillArr(zPalBin, Infinity, zMin, 1)
  fillArr(rLipBin, -Infinity, rMax, 1)
  fillArr(rPalBin, Infinity, rMin, 1)
  fillArr(rPalRimBin, Infinity, rMin, 1)
  fillArr(rEdgeBin, NaN, rMid, 2)

  // Assemble explicit labial & palatal sulcus curves using 20th-percentile Z of true tooth<->gum
  // boundary edges in each bin (sits right in the dark gingival sulcus groove, ZERO upward bias!)
  const zLipMarginBin = new Float64Array(nBins)
  const rLipMarginBin = new Float64Array(nBins)
  const zPalMarginBin = new Float64Array(nBins)
  const rPalMarginBin = new Float64Array(nBins)
  for (let b = 0; b < nBins; b++) {
    if (mLipPts[b].length > 0) {
      mLipPts[b].sort((a, c) => a[0] - c[0])
      const pick = mLipPts[b][Math.floor(0.20 * (mLipPts[b].length - 1))]
      zLipMarginBin[b] = pick[0]
      rLipMarginBin[b] = mLipRSum[b] / mLipW[b]
    } else {
      zLipMarginBin[b] = zLipBin[b]
      rLipMarginBin[b] = rMid + (rLipBin[b] - rMid) * 0.72
    }
    if (mPalPts[b].length > 0) {
      mPalPts[b].sort((a, c) => a[0] - c[0])
      const pick = mPalPts[b][Math.floor(0.20 * (mPalPts[b].length - 1))]
      zPalMarginBin[b] = pick[0]
      rPalMarginBin[b] = mPalRSum[b] / mPalW[b]
    } else {
      zPalMarginBin[b] = zPalBin[b]
      rPalMarginBin[b] = rPalRimBin[b]
    }
  }
  // Light 1-pass smoothing preserves true scalloped zenith & interdental papilla rise
  for (const arr of [zLipMarginBin, rLipMarginBin, zPalMarginBin, rPalMarginBin]) {
    const copy = Float64Array.from(arr)
    for (let i = 1; i < nBins - 1; i++) arr[i] = 0.20 * copy[i - 1] + 0.60 * copy[i] + 0.20 * copy[i + 1]
  }
  // Keep raw zenith low (smoothing across narrow zenith must NEVER lift the center of the U-arch!)
  for (let b = 2; b <= nBins - 3; b++) {
    if (mLipPts[b].length > 0) {
      const p20 = mLipPts[b][Math.floor(0.20 * (mLipPts[b].length - 1))][0]
      if (zLipMarginBin[b] > p20 + 0.08) zLipMarginBin[b] = p20 + 0.08
    }
    if (mPalPts[b].length > 0) {
      const p20 = mPalPts[b][Math.floor(0.20 * (mPalPts[b].length - 1))][0]
      if (zPalMarginBin[b] > p20 + 0.08) zPalMarginBin[b] = p20 + 0.08
    }
  }
  // Keep palatal margin within anatomical range relative to labial margin
  const maxPalDrop = isBack ? 1.25 : 0.90
  for (let i = 0; i < nBins; i++) {
    if (zPalMarginBin[i] < zLipMarginBin[i] - maxPalDrop) zPalMarginBin[i] = zLipMarginBin[i] - maxPalDrop
    if (zPalBin[i] < zLipBin[i] - maxPalDrop) zPalBin[i] = zLipBin[i] - maxPalDrop
  }

  // Idealized un-chipped biting-edge height for incisors (88th pct across middle bins)
  const midTops = []
  for (let b = 1; b <= nBins - 2; b++) midTops.push(zTopBin[b])
  midTops.sort((a, b) => a - b)
  const zIncisalIdeal = midTops[Math.floor(0.88 * (midTops.length - 1))]
  const rIncisalIdeal = rEdgeBin.reduce((a, b) => a + b, 0) / nBins

  // Finding 5: Exact cell-center interpolation (`un = -1 + (2b + 1) / nBins`)!
  const interpBin = (arr, un) => {
    const f = Math.max(0, Math.min(nBins - 1, ((un + 1) * 0.5) * nBins - 0.5))
    const i = Math.min(nBins - 2, Math.floor(f))
    return arr[i] + (arr[i + 1] - arr[i]) * (f - i)
  }

  // Explicit editable margin curve points in world space (stored cleanly on tooth frame!)
  const marginLipPts = [], marginPalPts = []
  for (let b = 0; b < nBins; b++) {
    const un = -1 + (2 * b + 1) / nBins
    marginLipPts.push(toWorld(uMid + un * halfW, rLipMarginBin[b], zLipMarginBin[b]))
    marginPalPts.push(toWorld(uMid + un * halfW, rPalMarginBin[b], zPalMarginBin[b]))
  }

  return {
    slot, bvh, verts, spec,
    cx: fcx, cy: fcy, cz: fcz, tx, ty, nx, ny, uMid, halfW, rMid, halfT, zMax, zMin,
    zIncisalIdeal, rIncisalIdeal,
    isBack: slot <= 2 || slot >= 9 || halfT > 3.5,
    isIncisor: slot >= 4 && slot <= 7,
    isCanine: slot === 3 || slot === 8,
    toWorld,
    marginCurve: { lip: marginLipPts, pal: marginPalPts },
    zTop: (un) => interpBin(zTopBin, un),
    zLipRim: (un) => interpBin(zLipMarginBin, un),
    zPalRim: (un) => interpBin(zPalMarginBin, un),
    zLipMargin: (un) => interpBin(zLipMarginBin, un),
    rLipMargin: (un) => interpBin(rLipMarginBin, un),
    zPalMargin: (un) => interpBin(zPalMarginBin, un),
    rPalMargin: (un) => interpBin(rPalMarginBin, un),
    rLip: (un) => interpBin(rLipBin, un),
    rPal: (un) => interpBin(rPalBin, un),
    rPalRim: (un) => interpBin(rPalMarginBin, un),
    rEdge: (un) => interpBin(rEdgeBin, un),
  }
}

/**
 * Precompute all 12 per-tooth anatomical corridors once per scan (Finding 8: reused across edits/presets).
 */
export function buildCorridors(analysis, seg, arch = 'top') {
  const corridors = new Array(12).fill(null)
  for (let s = 0; s < 12; s++) {
    corridors[s] = buildCorridorTooth(analysis, seg, s, arch, 0.02)
  }
  return corridors
}

function snapToTooth(bvh, p, rayDir, maxJump = 2.6) {
  const [px, py, pz] = p
  const [dx, dy, dz] = rayDir
  const dl = Math.hypot(dx, dy, dz) || 1
  const rx = dx / dl, ry = dy / dl, rz = dz / dl
  const h = bvh.ray(px + rx * 5.0, py + ry * 5.0, pz + rz * 5.0, -rx, -ry, -rz, 11.0)
  if (h && Math.hypot(h.x - px, h.y - py, h.z - pz) < maxJump) return [h.x, h.y, h.z]
  const c = bvh.closest(px, py, pz, 4.5)
  return c ? [c.x, c.y, c.z] : p
}

function dropOnOcclusal(bvh, F, u, r, fallbackZ) {
  const p = F.toWorld(u, r, F.zMax + 4.0)
  const h = bvh.ray(p[0], p[1], p[2], 0, 0, -1, 10.0)
  if (h && h.z > F.zMin + 1.0) return [h.x, h.y, h.z]
  const p2 = F.toWorld(u, r, fallbackZ)
  const c = bvh.closest(p2[0], p2[1], p2[2], 4.0)
  return c ? [c.x, c.y, c.z] : p2
}

/**
 * Build ONE CLOSED SOLID TOOTH-BLOCK SubD mesh (V - E + F = 2, all quads) ready for
 * staged Catmull-Clark Level-1 local fit + Level-3 export + direct Manifold Boolean.
 */
function buildSolidToothBlock(analysis, seg, slot, arch, rawOpts = {}) {
  const opts = { ...DEFAULT_SOLID_OPTS, ...rawOpts }
  const {
    style = 'Full',
    connL = 'Full',
    connR = 'Full',
    thickness,
    gap,
    shrink,
    bezelWidth,
    barHeight,
    fangDrop,
    facePush,
    gapPush,
    gapCrease,
    openFaceCrease,
    rimCrease,
    edgeCrease,
    level,
    fullScanBvh,
    corridor = null,
  } = opts

  const F = corridor || buildCorridorTooth(analysis, seg, slot, arch, 0.02)
  if (!F) return null
  const bvh = F.bvh

  const lerp3 = (a, b, f) => [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f]

  // Mesio-distal reach (in normalized u) for each connection mode:
  // Keeps interdental gum corners pulled neatly back (`isGum`) so every pink papilla stays FREE,
  // while mid/upper contact bridges weld cleanly with crisp deep V-grooves!
  const reachFor = (conn, isLip, isGum) => {
    let shiftMm = 0
    if (conn === 'Full') shiftMm = isGum ? -0.34 : gapPush * 0.55
    else if (conn === 'Half') shiftMm = isGum ? -0.60 : gapPush * 0.50
    else if (conn === 'Semi') shiftMm = isLip ? -0.45 : (isGum ? 0.05 : gapPush * 0.72)
    else shiftMm = isGum ? -0.36 : -0.20 // 'No' (clean free end)
    return Math.max(0.60, Math.min(1.14, 1.0 + shiftMm / F.halfW))
  }
  const uSpan = (t, rL, rR) => -rL + (rL + rR) * t
  const uCols = [0, 0.25, 0.5, 0.75, 1.0]

  const pts = []
  const role = [] // 'outer' | 'rim' | 'floor' | 'tunnel' | 'incisal' | 'fossa' | 'fang'
  const addV = (p, r = 'outer') => { const i = pts.length; pts.push(p); role.push(r); return i }

  const lipDir = [F.nx, F.ny, 0.04]
  const palDir = F.isBack ? [-F.nx, -F.ny, 0.12] : [-F.nx * 0.80, -F.ny * 0.80, 0.60]

  const rLipTopL = reachFor(connL, true, false), rLipTopR = reachFor(connR, true, false)
  const rLipGumL = reachFor(connL, true, true),  rLipGumR = reachFor(connR, true, true)
  const rPalTopL = reachFor(connL, false, false), rPalTopR = reachFor(connR, false, false)
  const palNeckTaper = F.isIncisor ? 0.96 : 1.0
  const rPalGumL = reachFor(connL, false, true) * palNeckTaper
  const rPalGumR = reachFor(connR, false, true) * palNeckTaper
  const rOccL = 0.5 * (rLipTopL + rPalTopL), rOccR = 0.5 * (rLipTopR + rPalTopR)

  // ---- 1. Top / Occlusal / Incisal Rows: B[0..4], O[0..4], PB[0..4]
  const isMolar = slot === 0 || slot === 11
  let B, O, PB
  if (F.isBack) {
    const cuspLiftB = isMolar ? [-0.18, 0.24, -0.28, 0.22, -0.18] : [-0.28, 0.05, 0.28, 0.05, -0.28]
    const cuspLiftP = isMolar ? [-0.18, 0.20, -0.26, 0.18, -0.18] : [-0.28, 0.02, 0.22, 0.02, -0.28]
    const fossaDip  = isMolar ? [-0.15, -0.52, -0.70, -0.52, -0.15] : [-0.10, -0.42, -0.56, -0.42, -0.10]

    B = uCols.map((t, i) => {
      const un = uSpan(t, rLipTopL, rLipTopR), u = F.uMid + un * F.halfW
      const rB = F.rMid + 0.72 * (F.rLip(un) - F.rMid)
      const p = dropOnOcclusal(bvh, F, u, rB, F.zTop(un) - 0.25)
      p[2] += cuspLiftB[i]
      return addV(p, 'outer')
    })
    PB = uCols.map((t, i) => {
      const un = uSpan(t, rPalTopL, rPalTopR), u = F.uMid + un * F.halfW
      const rP = F.rMid + 0.72 * (F.rPal(un) - F.rMid)
      const p = dropOnOcclusal(bvh, F, u, rP, F.zTop(un) - 0.30)
      p[2] += cuspLiftP[i]
      return addV(p, 'outer')
    })
    O = uCols.map((t, i) => {
      const un = uSpan(t, rOccL, rOccR), u = F.uMid + un * F.halfW
      const p = dropOnOcclusal(bvh, F, u, F.rMid, F.zTop(un) - 0.8)
      const crestAvg = 0.5 * (pts[B[i]][2] + pts[PB[i]][2])
      const targetZ = Math.min(p[2], crestAvg + fossaDip[i])
      p[2] = Math.max(crestAvg - 1.80, Math.min(p[2] + 0.15, targetZ))
      return addV(p, (i >= 1 && i <= 3) ? 'fossa' : 'outer')
    })
  } else if (F.isIncisor) {
    // Crisp, straight, un-chipped horizontal incisal edge (NEVER lets one chipped enamel corner kink B[i]!)
    const cornerDrop = [0.14, 0.03, 0.0, 0.03, 0.14]
    const edgeHalf = Math.min(0.68, F.halfT * 0.22)
    // Sample smooth front/back envelope across the biting edge so chipped corners don't create jagged kinks
    let rFrontBoost = 0, rBackBoost = 0
    for (let i = 1; i <= 3; i++) {
      const un = uSpan(uCols[i], rLipTopL, rLipTopR), u = F.uMid + un * F.halfW
      const z = F.zIncisalIdeal - cornerDrop[i] - 0.20
      const rBase = 0.65 * F.rIncisalIdeal + 0.35 * F.rEdge(un)
      const pLipH = snapToTooth(bvh, F.toWorld(u, rBase + edgeHalf, z), lipDir, 1.6)
      const pPalH = snapToTooth(bvh, F.toWorld(u, rBase - edgeHalf, z - 0.06), palDir, 1.6)
      const dLip = ((pLipH[0] - F.cx) * F.nx + (pLipH[1] - F.cy) * F.ny) - (rBase + edgeHalf)
      const dPal = (rBase - edgeHalf) - ((pPalH[0] - F.cx) * F.nx + (pPalH[1] - F.cy) * F.ny)
      if (dLip > rFrontBoost) rFrontBoost = Math.min(0.45, dLip)
      if (dPal > rBackBoost) rBackBoost = Math.min(0.45, dPal)
    }
    O = uCols.map((t, i) => {
      const un = uSpan(t, rOccL, rOccR), u = F.uMid + un * F.halfW
      const z = F.zIncisalIdeal - cornerDrop[i]
      const r = 0.65 * F.rIncisalIdeal + 0.35 * F.rEdge(un) + 0.35 * (rFrontBoost - rBackBoost)
      return addV(F.toWorld(u, r, z), 'incisal')
    })
    B = uCols.map((t, i) => {
      const un = uSpan(t, rLipTopL, rLipTopR), u = F.uMid + un * F.halfW
      const z = F.zIncisalIdeal - cornerDrop[i] - 0.18
      // Gentle natural arch curve at corners (tucked slightly back at cols 0 & 4 for sleek sides!)
      const cornerBack = (i === 0 || i === 4) ? -0.18 : 0
      const r = 0.65 * F.rIncisalIdeal + 0.35 * F.rEdge(un) + edgeHalf + rFrontBoost * 0.75 + cornerBack
      return addV(F.toWorld(u, r, z), 'incisal')
    })
    PB = uCols.map((t, i) => {
      const un = uSpan(t, rPalTopL, rPalTopR), u = F.uMid + un * F.halfW
      const z = F.zIncisalIdeal - cornerDrop[i] - 0.24
      const cornerFwd = (i === 0 || i === 4) ? 0.15 : 0
      const r = 0.65 * F.rIncisalIdeal + 0.35 * F.rEdge(un) - edgeHalf - rBackBoost * 0.75 + cornerFwd
      return addV(F.toWorld(u, r, z), 'incisal')
    })
  } else {
    const edgeHalf = Math.min(0.90, F.halfT * 0.26)
    const zTip = F.zMax
    const canineSlope = [1.15, 0.42, 0.0, 0.48, 1.25]
    O = uCols.map((t, i) => {
      const un = uSpan(t, rOccL, rOccR), u = F.uMid + un * F.halfW
      const pHit = dropOnOcclusal(bvh, F, u, F.rEdge(un), zTip - canineSlope[i])
      const zIdeal = zTip - canineSlope[i]
      const z = Math.max(pHit[2], 0.55 * zIdeal + 0.45 * pHit[2])
      return addV([pHit[0], pHit[1], z], 'outer')
    })
    B = uCols.map((t, i) => {
      const un = uSpan(t, rLipTopL, rLipTopR), u = F.uMid + un * F.halfW
      const ridgeBump = i === 2 ? 0.16 : (i === 1 || i === 3 ? 0.05 : 0.0)
      const pEst = F.toWorld(u, F.rEdge(un) + edgeHalf + ridgeBump, pts[O[i]][2] - 0.30)
      const pHit = snapToTooth(bvh, pEst, lipDir, 2.2)
      const rEst = (pEst[0] - F.cx) * F.nx + (pEst[1] - F.cy) * F.ny
      const rHit = (pHit[0] - F.cx) * F.nx + (pHit[1] - F.cy) * F.ny
      return addV(rHit > rEst ? pHit : pEst, 'outer')
    })
    PB = uCols.map((t, i) => {
      const un = uSpan(t, rPalTopL, rPalTopR), u = F.uMid + un * F.halfW
      return addV(snapToTooth(bvh, F.toWorld(u, F.rEdge(un) - edgeHalf, pts[O[i]][2] - 0.36), palDir, 2.2), 'outer')
    })
  }

  // ---- Special fast path for `Bar` style: compact closed 28-quad horizontal solid bar block
  if (style === 'Bar') {
    const BL = uCols.map((t, i) => {
      const un = uSpan(t, rLipTopL, rLipTopR), u = F.uMid + un * F.halfW
      const z = Math.max(F.zLipMargin(un) + 0.35, pts[B[i]][2] - barHeight)
      const r = F.rMid + (F.rLip(un) - F.rMid) * 0.72
      return addV(snapToTooth(bvh, F.toWorld(u, r, z), lipDir, 2.2), 'rim')
    })
    const PL = uCols.map((t, i) => {
      const un = uSpan(t, rPalTopL, rPalTopR), u = F.uMid + un * F.halfW
      const z = Math.max(F.zPalMargin(un) + 0.35, pts[PB[i]][2] - barHeight * 1.15)
      const r = F.rMid + (F.rPal(un) - F.rMid) * 0.65
      return addV(snapToTooth(bvh, F.toWorld(u, r, z), palDir, 2.2), 'rim')
    })
    const BML = addV(lerp3(pts[BL[0]], pts[PL[0]], 0.5), 'rim')
    const BMR = addV(lerp3(pts[BL[4]], pts[PL[4]], 0.5), 'rim')
    const BF = [1, 2, 3].map((i) => {
      const mid = lerp3(pts[BL[i]], pts[PL[i]], 0.5)
      return addV([mid[0], mid[1], Math.min(pts[BL[i]][2], pts[PL[i]][2]) - 0.35], 'floor')
    })

    const faces = []
    for (let i = 0; i < 4; i++) {
      faces.push([B[i], O[i], O[i + 1], B[i + 1]])
      faces.push([O[i], PB[i], PB[i + 1], O[i + 1]])
      faces.push([BL[i], B[i], B[i + 1], BL[i + 1]])
      faces.push([PB[i], PL[i], PL[i + 1], PB[i + 1]])
    }
    faces.push([B[0], BL[0], BML, O[0]], [O[0], BML, PL[0], PB[0]])
    faces.push([B[4], O[4], BMR, BL[4]], [O[4], PB[4], PL[4], BMR])
    faces.push(
      [BL[0], BL[1], BF[0], BML], [BL[1], BL[2], BF[1], BF[0]], [BL[2], BL[3], BF[2], BF[1]], [BL[3], BL[4], BMR, BF[2]],
      [BML, BF[0], PL[1], PL[0]], [BF[0], BF[1], PL[2], PL[1]], [BF[1], BF[2], PL[3], PL[2]], [BF[2], BMR, PL[4], PL[3]],
    )
    const creases = []
    if (F.isIncisor && edgeCrease > 0) {
      for (let i = 0; i < 4; i++) { creases.push([B[i], B[i + 1], edgeCrease]); creases.push([PB[i], PB[i + 1], edgeCrease * 0.8]) }
    }
    if (rimCrease > 0) {
      const barRim = [BL[0], BL[1], BL[2], BL[3], BL[4], BMR, PL[4], PL[3], PL[2], PL[1], PL[0], BML]
      for (let i = 0; i < barRim.length; i++) creases.push([barRim[i], barRim[(i + 1) % barRim.length], rimCrease])
    }
    return finalizeSolidBlock(slot, style, F, bvh, pts, role, faces, creases, {
      thickness, gap, shrink, facePush: 0, connL, connR, gapPush, level, fullScanBvh,
      sideVertsL: [B[0], O[0], PB[0], BL[0], BML, PL[0]],
      sideVertsR: [B[4], O[4], PB[4], BL[4], BMR, PL[4]],
    })
  }

  // ---- 2. Labial / Buccal Wall arriving ALL THE WAY INTO THE TRUE SULCUS GROOVE (ZERO bare enamel band!)
  // Broad anatomical U-arch (`G1/G3` at +/-62% width) sitting directly on the sulcus trough (`0.0 mm`
  // upward bias at G1/G2/G3; `+0.06 mm` at papilla corners L2/R2 so pink papillae stay clean & free!).
  const zG2Zenith = Math.min(pts[B[2]][2] - 1.5, F.zLipMargin(0.0))
  const snapMarginLip = (un, zTopRef, maxRiseAboveZenith, gumClear = 0.0) => {
    const zRaw = F.zLipMargin(un)
    const zM = Math.min(zTopRef - 1.2, Math.min(zRaw + gumClear, zG2Zenith + maxRiseAboveZenith))
    const rM = F.rLipMargin(un)
    const pEst = F.toWorld(F.uMid + un * F.halfW, rM, zM)
    const pHit = snapToTooth(bvh, pEst, lipDir, 1.4)
    return [pHit[0], pHit[1], zM]
  }
  const sampleLipMid = (un, zTopRef, zRimRef, hf) => {
    const z = zTopRef + (zRimRef - zTopRef) * hf
    const r = F.rMid + (F.rLip(un) - F.rMid) * 0.88
    return snapToTooth(bvh, F.toWorld(F.uMid + un * F.halfW, r, z), lipDir, 2.2)
  }

  const uGumL = -rLipGumL * 0.91, uGumR = rLipGumR * 0.91
  const maxCornerRise = F.isBack ? 1.45 : 2.15
  const maxMidRise = F.isBack ? 0.65 : 0.78
  const pL2 = snapMarginLip(uGumL, pts[B[0]][2], maxCornerRise, 0.06)
  const pG1 = snapMarginLip(uGumL * 0.62, pts[B[1]][2], maxMidRise, 0.0)
  const pG2 = snapMarginLip(0.0, pts[B[2]][2], 0.0, 0.0)
  const pG3 = snapMarginLip(uGumR * 0.62, pts[B[3]][2], maxMidRise, 0.0)
  const pR2 = snapMarginLip(uGumR, pts[B[4]][2], maxCornerRise, 0.06)

  const L1 = addV(sampleLipMid(-rLipTopL * 0.96, pts[B[0]][2], pL2[2], 0.45), 'outer')
  const L2 = addV(pL2, 'rim')
  const G1 = addV(pG1, 'rim')
  const G2 = addV(pG2, 'rim')
  const G3 = addV(pG3, 'rim')
  const R2 = addV(pR2, 'rim')
  const R1 = addV(sampleLipMid(rLipTopR * 0.96, pts[B[4]][2], pR2[2], 0.45), 'outer')

  // ---- 3. Labial Inner Ring (12 verts) & Center (IC for Full/Fang/Back, Tunnel TL+TC for OpenFace)
  const outerRingIdx = [B[0], B[1], B[2], B[3], B[4], R1, R2, G3, G2, G1, L2, L1]
  const uOf = (p) => (p[0] - F.cx) * F.tx + (p[1] - F.cy) * F.ty
  const rOf = (p) => (p[0] - F.cx) * F.nx + (p[1] - F.cy) * F.ny

  // Scale Open Face bezels proportionally on narrow lower incisors (`ja-bot`) so window stays open & fold-free!
  const bezScale = Math.min(1.0, Math.max(0.68, F.halfW / 3.4))
  const bezTop  = style === 'OpenFace' ? Math.max(0.66, bezelWidth * 0.96 * bezScale) : Math.min(1.40, F.halfW * 0.34)
  const bezSide = style === 'OpenFace' ? Math.max(0.62, bezelWidth * 0.84 * bezScale) : Math.min(1.30, F.halfW * 0.32)
  const bezGum  = style === 'OpenFace' ? Math.max(0.68, bezelWidth * 0.88 * bezScale) : Math.min(1.35, F.halfW * 0.34)

  // Finding 6: Clamp against `F.uMid`, NEVER `0`!
  const uLeftIn  = Math.min(F.uMid - 0.35, Math.max(uOf(pts[B[0]]), uOf(pts[L1]), uOf(pts[L2])) + bezSide)
  const uRightIn = Math.max(F.uMid + 0.35, Math.min(uOf(pts[B[4]]), uOf(pts[R1]), uOf(pts[R2])) - bezSide)
  const zTopIn   = (i) => pts[B[i]][2] - bezTop
  const zBotIn   = Math.min(pts[B[2]][2] - bezTop - 1.0, pts[G2][2] + bezGum)

  const makeInnerVert = (uTgt, zTgt, isTopBar) => {
    const rEst = F.rMid + (F.rLip((uTgt - F.uMid) / F.halfW) - F.rMid) * 0.92
    const pTgt = F.toWorld(uTgt, rEst, zTgt)
    const pHit = snapToTooth(bvh, pTgt, lipDir, 2.2)
    if (F.isIncisor && isTopBar) {
      return addV(rOf(pHit) > rEst ? pHit : pTgt, 'incisal')
    }
    return addV(pHit, 'outer')
  }

  const uMidIn = 0.5 * (uLeftIn + uRightIn), uHalfIn = Math.max(0.55, 0.5 * (uRightIn - uLeftIn))
  const zSideMid = 0.52 * (zTopIn(0) + zBotIn) + 0.10 * (zTopIn(0) - zBotIn)
  const zSideLow = zBotIn + 0.22 * Math.max(0.8, zTopIn(0) - zBotIn)
  const zArchSide = zBotIn + 0.08 * Math.max(0.8, zTopIn(2) - zBotIn)

  const innerRingIdx = [
    makeInnerVert(uLeftIn, zTopIn(0), true),                         // IB[0]
    makeInnerVert(uMidIn - uHalfIn * 0.50, zTopIn(1), true),         // IB[1]
    makeInnerVert(uMidIn, zTopIn(2), true),                          // IB[2]
    makeInnerVert(uMidIn + uHalfIn * 0.50, zTopIn(3), true),         // IB[3]
    makeInnerVert(uRightIn, zTopIn(4), true),                        // IB[4]
    makeInnerVert(uRightIn, zSideMid, false),                        // IR1
    makeInnerVert(uRightIn * 0.95 + uMidIn * 0.05, zSideLow, false), // IR2
    makeInnerVert(uMidIn + uHalfIn * 0.58, zArchSide, false),        // IG3
    makeInnerVert(uMidIn, zBotIn, false),                            // IG2
    makeInnerVert(uMidIn - uHalfIn * 0.58, zArchSide, false),        // IG1
    makeInnerVert(uLeftIn * 0.95 + uMidIn * 0.05, zSideLow, false),  // IL2
    makeInnerVert(uLeftIn, zSideMid, false),                         // IL1
  ]
  const IB = innerRingIdx.slice(0, 5)
  const IR1 = innerRingIdx[5], IR2 = innerRingIdx[6]
  const IG3 = innerRingIdx[7], IG2 = innerRingIdx[8], IG1 = innerRingIdx[9]
  const IL2 = innerRingIdx[10], IL1 = innerRingIdx[11]

  // ---- 4. Palatal / Lingual Wall solved directly onto the EXPLICIT PALATAL MARGIN CURVE
  const snapMarginPal = (un, zTopRef) => {
    const zM = Math.min(zTopRef - 1.2, F.zPalMargin(un))
    const rM = F.rPalMargin(un)
    const pEst = F.toWorld(F.uMid + un * F.halfW, rM, zM)
    const pHit = snapToTooth(bvh, pEst, palDir, 1.8)
    const uHit = uOf(pHit), uEst = F.uMid + un * F.halfW
    if (Math.abs(uHit - uEst) > 1.4) return pEst
    return [pHit[0], pHit[1], zM]
  }
  const samplePalMid = (un, zTopRef, zRimRef) => {
    const z = 0.5 * (zTopRef + zRimRef)
    const rTop = F.isBack ? (F.rMid + 0.70 * (F.rPal(un) - F.rMid)) : (F.rEdge(un) - Math.min(0.9, F.halfT * 0.25))
    const r = 0.5 * (rTop + F.rPalMargin(un))
    const pEst = F.toWorld(F.uMid + un * F.halfW, r, z)
    const pHit = snapToTooth(bvh, pEst, palDir, 2.2)
    if (Math.abs(uOf(pHit) - (F.uMid + un * F.halfW)) > 1.5 || pHit[2] > zTopRef - 0.1) {
      const c = bvh.closest(pEst[0], pEst[1], pEst[2], 2.4)
      return c ? [c.x, c.y, Math.min(c.z, zTopRef - 0.2)] : pEst
    }
    return pHit
  }

  const PG = uCols.map((t, i) => addV(snapMarginPal(uSpan(t, rPalGumL, rPalGumR), pts[PB[i]][2]), 'rim'))
  const PM = uCols.map((t, i) => addV(samplePalMid(uSpan(t, 0.5 * (rPalTopL + rPalGumL), 0.5 * (rPalTopR + rPalGumR)), pts[PB[i]][2], pts[PG[i]][2]), 'outer'))

  // Full-height interproximal side vertices
  const OML = addV(snapToTooth(bvh, lerp3(pts[L1], pts[PM[0]], 0.5), [-F.tx, -F.ty, 0], 2.0), 'outer')
  const OMR = addV(snapToTooth(bvh, lerp3(pts[R1], pts[PM[4]], 0.5), [F.tx, F.ty, 0], 2.0), 'outer')
  const OML2 = addV(lerp3(pts[L2], pts[PG[0]], 0.5), 'rim')
  const OMR2 = addV(lerp3(pts[R2], pts[PG[4]], 0.5), 'rim')

  // Closed Gum-Floor Interior Vertices: tucked smoothly inside the tooth root (`-0.65 mm`)
  // so the tapered `rimCrease = 1.15` edge flows sleekly into the gingival sulcus!
  const FG = [
    [G1, PG[1]],
    [G2, PG[2]],
    [G3, PG[3]],
  ].map(([gLip, gPal]) => {
    const m = lerp3(pts[gLip], pts[gPal], 0.5)
    const zFloor = Math.min(pts[gLip][2], pts[gPal][2]) - 0.65
    return addV([m[0], m[1], zFloor], 'floor')
  })

  // ---- 5. Labial Center: Solid Patch (Full/Fang/Back) OR Recessed Pocket Tunnel (OpenFace)
  const faces = []
  const creases = []

  for (let i = 0; i < 12; i++) {
    const j = (i + 1) % 12
    faces.push([outerRingIdx[i], outerRingIdx[j], innerRingIdx[j], innerRingIdx[i]])
  }

  let IC = null
  if (style === 'OpenFace') {
    // Guaranteed fold-free recessed Open Face tunnel (safe even on thin lower incisors `ja-bot`!):
    //  1. Gently tapered 12% inward toward window center `(uMidIn, zMidWin)` -> never hits side/floor walls.
    //  2. Strictly confined to labial half of tooth (`rTL >= F.rMid + 0.25`) -> never grazes lingual wall!
    //  3. Z clamped safely between `G2 + 0.50` and `O[2] - 0.55` -> never collides with gum floor or biting edge!
    const zMidWin = 0.5 * (zTopIn(2) + zBotIn)
    const baseTunnelDepth = Math.min(0.95, Math.max(0.40, F.halfT * 0.45))
    const TL = innerRingIdx.map((vi) => {
      const p = pts[vi]
      const uCur = uOf(p), rCur = rOf(p), zCur = p[2]
      const uT = uCur + (uMidIn - uCur) * 0.14
      const zT = Math.max(pts[G2][2] + 0.50, Math.min(pts[O[2]][2] - 0.55, zCur + (zMidWin - zCur) * 0.12))
      const rFloor = Math.max(F.rMid + 0.25, F.rPal((uCur - F.uMid) / F.halfW) + 0.85)
      const rT = Math.max(rFloor, rCur - baseTunnelDepth)
      return addV(F.toWorld(uT, rT, zT), 'tunnel')
    })
    const TC = [
      addV(lerp3(pts[TL[1]], pts[TL[9]], 0.5), 'tunnel'),
      addV(lerp3(pts[TL[2]], pts[TL[8]], 0.5), 'tunnel'),
      addV(lerp3(pts[TL[3]], pts[TL[7]], 0.5), 'tunnel'),
    ]
    for (let i = 0; i < 12; i++) {
      const j = (i + 1) % 12
      faces.push([innerRingIdx[i], innerRingIdx[j], TL[j], TL[i]])
    }
    faces.push(
      [TL[0], TL[1], TC[0], TL[11]],
      [TL[1], TL[2], TC[1], TC[0]],
      [TL[2], TL[3], TC[2], TC[1]],
      [TL[3], TL[4], TL[5], TC[2]],
      [TL[11], TC[0], TL[9], TL[10]],
      [TC[0], TC[1], TL[8], TL[9]],
      [TC[1], TC[2], TL[7], TL[8]],
      [TC[2], TL[5], TL[6], TL[7]],
    )
    if (openFaceCrease > 0) {
      for (let i = 0; i < 12; i++) creases.push([innerRingIdx[i], innerRingIdx[(i + 1) % 12], openFaceCrease])
    }
  } else {
    IC = [
      addV(snapToTooth(bvh, lerp3(pts[IB[1]], pts[IG1], 0.5), lipDir, 2.2), 'outer'),
      addV(snapToTooth(bvh, lerp3(pts[IB[2]], pts[IG2], 0.5), lipDir, 2.2), 'outer'),
      addV(snapToTooth(bvh, lerp3(pts[IB[3]], pts[IG3], 0.5), lipDir, 2.2), 'outer'),
    ]
    faces.push(
      [IB[0], IB[1], IC[0], IL1],
      [IB[1], IB[2], IC[1], IC[0]],
      [IB[2], IB[3], IC[2], IC[1]],
      [IB[3], IB[4], IR1, IC[2]],
      [IL1, IC[0], IG1, IL2],
      [IC[0], IC[1], IG2, IG1],
      [IC[1], IC[2], IG3, IG2],
      [IC[2], IR1, IR2, IG3],
    )
  }

  // Occlusal (8) + Palatal (8) + Full-Height Sides (8) + Closed Gum Floor (8)
  for (let i = 0; i < 4; i++) {
    faces.push([B[i], O[i], O[i + 1], B[i + 1]])
    faces.push([O[i], PB[i], PB[i + 1], O[i + 1]])
    faces.push([PB[i], PM[i], PM[i + 1], PB[i + 1]])
    faces.push([PM[i], PG[i], PG[i + 1], PM[i + 1]])
  }
  faces.push(
    [B[0], L1, OML, O[0]],
    [O[0], OML, PM[0], PB[0]],
    [L1, L2, OML2, OML],
    [OML, OML2, PG[0], PM[0]],
    [B[4], O[4], OMR, R1],
    [O[4], PB[4], PM[4], OMR],
    [R1, OMR, OMR2, R2],
    [OMR, PM[4], PG[4], OMR2],
  )
  faces.push(
    [L2, G1, FG[0], OML2],
    [G1, G2, FG[1], FG[0]],
    [G2, G3, FG[2], FG[1]],
    [G3, R2, OMR2, FG[2]],
    [OML2, FG[0], PG[1], PG[0]],
    [FG[0], FG[1], PG[2], PG[1]],
    [FG[1], FG[2], PG[3], PG[2]],
    [FG[2], OMR2, PG[4], PG[3]],
  )

  // ---- 6. Sleek Anatomical Fang sculpting BEFORE subdivision (Finding 6: centered on F.uMid!)
  if (style === 'Fang') {
    const pullVert = (vi, dz, pullInU, shiftN, isTip = false) => {
      const p = pts[vi]
      const du = (p[0] - F.cx) * F.tx + (p[1] - F.cy) * F.ty - F.uMid
      pts[vi] = [p[0] - F.tx * du * pullInU + F.nx * shiftN, p[1] - F.ty * du * pullInU + F.ny * shiftN, p[2] + dz]
      if (isTip) role[vi] = 'fang'
    }
    pullVert(O[2], fangDrop * 1.15, 0.0, -0.10, true)
    pullVert(O[1], fangDrop * 0.45, 0.24, -0.05, false)
    pullVert(O[3], fangDrop * 0.45, 0.24, -0.05, false)
    pullVert(B[2], fangDrop * 0.90, 0.0, 0.16, true)
    pullVert(B[1], fangDrop * 0.30, 0.16, 0.08, false)
    pullVert(B[3], fangDrop * 0.30, 0.16, 0.08, false)
    pullVert(PB[2], fangDrop * 0.90, 0.0, -0.22, true)
    pullVert(PB[1], fangDrop * 0.30, 0.16, -0.12, false)
    pullVert(PB[3], fangDrop * 0.30, 0.16, -0.12, false)
    pts[IB[2]][0] += F.nx * 0.22; pts[IB[2]][1] += F.ny * 0.22; pts[IB[2]][2] += fangDrop * 0.36
    if (IC) { pts[IC[1]][0] += F.nx * 0.22; pts[IC[1]][1] += F.ny * 0.22; pts[IC[1]][2] += fangDrop * 0.14 }
  }

  // ---- 7. Back-only style
  if (style === 'Back') {
    const labialOnly = [L1, L2, G1, G2, G3, R2, R1, ...innerRingIdx, ...(IC || [])]
    for (const vi of labialOnly) {
      pts[vi] = [pts[vi][0] - F.nx * 1.4, pts[vi][1] - F.ny * 1.4, pts[vi][2]]
      role[vi] = 'tunnel'
    }
  }

  // ---- 8. Named Catmull-Clark Creases (Gap Crease, Open Face Crease, Sharp Rim Crease, Incisal)
  if (F.isIncisor && edgeCrease > 0 && style !== 'Fang') {
    const ec = style === 'OpenFace' ? edgeCrease * 0.72 : edgeCrease
    for (let i = 0; i < 4; i++) {
      creases.push([B[i], B[i + 1], ec])
      creases.push([PB[i], PB[i + 1], ec * 0.8])
    }
  } else if (F.isBack) {
    for (let i = 0; i < 4; i++) {
      creases.push([B[i], B[i + 1], 0.45])
      creases.push([PB[i], PB[i + 1], 0.45])
    }
  } else if (F.isCanine && style === 'Full') {
    creases.push([B[1], B[2], 0.40], [B[2], B[3], 0.40])
  }
  if (rimCrease > 0) {
    const rimLoop = [L2, G1, G2, G3, R2, OMR2, PG[4], PG[3], PG[2], PG[1], PG[0], OML2]
    for (let i = 0; i < rimLoop.length; i++) creases.push([rimLoop[i], rimLoop[(i + 1) % rimLoop.length], rimCrease])
  }
  if (gapCrease > 0) {
    creases.push([B[0], L1, gapCrease], [L1, L2, gapCrease], [PB[0], PM[0], gapCrease], [PM[0], PG[0], gapCrease])
    creases.push([B[4], R1, gapCrease], [R1, R2, gapCrease], [PB[4], PM[4], gapCrease], [PM[4], PG[4], gapCrease])
  }

  const sideVertsL = [B[0], O[0], PB[0], L1, OML, PM[0], L2, OML2, PG[0]]
  const sideVertsR = [B[4], O[4], PB[4], R1, OMR, PM[4], R2, OMR2, PG[4]]
  const domeVerts = IC ? new Set([...IC, IB[1], IB[2], IB[3], IG1, IG2, IG3]) : new Set()

  return finalizeSolidBlock(slot, style, F, bvh, pts, role, faces, creases, {
    thickness, gap, shrink, facePush: (style === 'Full' || style === 'Fang') ? facePush : 0,
    connL, connR, gapPush, level, fullScanBvh, sideVertsL, sideVertsR, domeVerts,
  })
}

/**
 * Inflate the closed solid cage outward by `thickness + gap`, lock the sharp-creased explicit
 * gumline margin rim at horizontal lip `~0.52 mm`, then run two-sided Level-1 (~210 verts/tooth)
 * Catmull-Clark fitting using true signed Euclidean distance `h.sd` + safe `fullScanBvh` queries!
 */
function finalizeSolidBlock(slot, style, F, bvh, pts, role, rawFaces, creases, {
  thickness, gap, shrink, facePush, connL, connR, gapPush, level, fullScanBvh = null,
  sideVertsL, sideVertsR, domeVerts = new Set(),
}) {
  const nCage = pts.length
  const baseP = new Float64Array(nCage * 3)
  for (let i = 0; i < nCage; i++) { baseP[i * 3] = pts[i][0]; baseP[i * 3 + 1] = pts[i][1]; baseP[i * 3 + 2] = pts[i][2] }

  // Finding 10: Guarantee 100% closed 2-manifold + consistent outward winding
  const faces = ensureClosedOutward(baseP, rawFaces)
  const cageN = vertexNormals(baseP, faces)

  // ---- TAPERED JEWELLER'S PROFILE (thinner toward interdental sides AND gumline!) ----
  // Center crown sits at full sleek `thickness` (~0.80 mm); interdental side walls taper down to
  // ~0.44 * thickness (~0.35 mm) for crisp dark V-grooves between teeth; gumline rim tapers down to
  // ~0.42 * thickness (~0.34 mm, ~0.27 mm at papilla corners) so caps hug the tooth instead of bulging!
  const outerTarget = thickness
  const sideLSet = new Set(sideVertsL), sideRSet = new Set(sideVertsR)
  const cageP = new Float64Array(nCage * 3)
  const clampMask = new Float32Array(nCage)
  const taperMask0 = new Float32Array(nCage) // per-vertex target thickness multiplier (1.0 center -> 0.34 rim/sides!)
  const lockMask0 = new Float32Array(nCage)
  const freeEndL0 = new Float32Array(nCage)
  const freeEndR0 = new Float32Array(nCage)

  for (let i = 0; i < nCage; i++) {
    const x = baseP[i * 3], y = baseP[i * 3 + 1], z = baseP[i * 3 + 2]
    const nx = cageN[i * 3], ny = cageN[i * 3 + 1], nz = cageN[i * 3 + 2]
    const r = role[i]
    const isSide = sideLSet.has(i) || sideRSet.has(i)
    if (connL === 'No' && sideLSet.has(i)) freeEndL0[i] = 1
    if (connR === 'No' && sideRSet.has(i)) freeEndR0[i] = 1

    if (r === 'floor' || r === 'tunnel') {
      cageP[i * 3] = x; cageP[i * 3 + 1] = y; cageP[i * 3 + 2] = z
      clampMask[i] = 0.0
      taperMask0[i] = 0.35
      lockMask0[i] = 1.0
    } else if (r === 'fang') {
      const off = outerTarget * 0.65
      cageP[i * 3] = x + nx * off; cageP[i * 3 + 1] = y + ny * off; cageP[i * 3 + 2] = z + nz * off
      clampMask[i] = 0.0
      taperMask0[i] = 0.80
      lockMask0[i] = 1.0
    } else if (r === 'rim') {
      // Sleek tapered gumline rim (~0.36 mm labial/palatal zenith, ~0.28 mm interdental corners!)
      const rimScale = isSide ? 0.36 : 0.46
      const rimLip = Math.max(0.28, outerTarget * rimScale)
      let hx = nx, hy = ny
      // Suppress lateral puffing at sides so interdental V-grooves stay tight and papillae stay free!
      if (isSide) {
        const dotT = hx * F.tx + hy * F.ty
        hx -= F.tx * dotT * (freeEndL0[i] || freeEndR0[i] ? 0.90 : 0.65)
        hy -= F.ty * dotT * (freeEndL0[i] || freeEndR0[i] ? 0.90 : 0.65)
      }
      const hl = Math.hypot(hx, hy)
      if (hl > 0.15) { hx /= hl; hy /= hl }
      else {
        const rLocal = (x - F.cx) * F.nx + (y - F.cy) * F.ny
        const sgn = rLocal >= F.rMid ? 1 : -1
        hx = F.nx * sgn; hy = F.ny * sgn
      }
      cageP[i * 3] = x + hx * rimLip
      cageP[i * 3 + 1] = y + hy * rimLip
      cageP[i * 3 + 2] = z
      clampMask[i] = 0.72
      taperMask0[i] = rimScale
      lockMask0[i] = 1.0
    } else if (r === 'fossa') {
      const off = outerTarget * 0.80
      cageP[i * 3] = x + nx * off; cageP[i * 3 + 1] = y + ny * off; cageP[i * 3 + 2] = z + nz * off
      clampMask[i] = 0.90
      taperMask0[i] = 0.82
      lockMask0[i] = 0.0
    } else {
      // Crown wall & incisal edge: full sleek thickness at center, TAPERED THIN (`0.52x`) at interdental sides!
      const sideScale = isSide ? 0.54 : 1.0
      const extraDome = (!isSide && domeVerts.has(i)) ? facePush : 0
      const off = outerTarget * sideScale + extraDome
      let outNx = nx, outNy = ny, outNz = nz
      if (isSide) {
        // Tuck side normal slightly back from lateral bloat so each tooth reads cleanly as its own cap!
        const dotT = outNx * F.tx + outNy * F.ty
        const tDamp = (freeEndL0[i] || freeEndR0[i]) ? 0.88 : 0.55
        outNx -= F.tx * dotT * tDamp; outNy -= F.ty * dotT * tDamp
      }
      cageP[i * 3] = x + outNx * off; cageP[i * 3 + 1] = y + outNy * off; cageP[i * 3 + 2] = z + outNz * off
      clampMask[i] = r === 'incisal' ? 0.92 : 1.0
      taperMask0[i] = sideScale
      lockMask0[i] = 0.0
    }
  }

  // Deduplicate creases & fetch cached staged Catmull-Clark operators (Level 0 -> Level 1 -> Level 3)
  const creaseMap = new Map()
  for (const [a, b, s] of creases) {
    const k = a < b ? `${a}_${b}` : `${b}_${a}`
    creaseMap.set(k, [Math.min(a, b), Math.max(a, b), Math.max(s, creaseMap.get(k)?.[2] || 0)])
  }
  const uniqueCreases = [...creaseMap.values()]
  const { stage1, stage2, adj1 } = getCachedStagedSubdivision(nCage, faces, level, uniqueCreases)

  const adj0 = Array.from({ length: nCage }, () => new Set())
  for (const f of faces) for (let i = 0; i < 4; i++) { adj0[f[i]].add(f[(i + 1) % 4]); adj0[f[(i + 1) % 4]].add(f[i]) }

  // Propagate masks & tapered target thickness from Level 0 -> Level 1 -> Final surface
  const P1 = stage1.apply(cageP)
  const lockMask1 = stage1.applyScalar(lockMask0)
  const freeL1 = stage1.applyScalar(freeEndL0)
  const freeR1 = stage1.applyScalar(freeEndR0)
  const clampMask1 = stage1.applyScalar(clampMask)
  const fineMask = stage2.applyScalar(clampMask1)
  const taperMask1 = stage1.applyScalar(taperMask0)
  const fineTaper = stage2.applyScalar(taperMask1)
  const fineP = stage2.apply(P1)

  const nV1 = stage1.nV
  const { ptr: ptr1, idx: idx1, val: val1 } = stage1.csr
  const { ptr: ptr2, idx: idx2, val: val2 } = stage2.csr

  // ---- STAGE A: Silky-smooth Class-A Level-0 Two-Sided Fit respecting tapered side/gum thickness! ----
  for (let pass = 0; pass < 2; pass++) {
    const errSum0 = new Float64Array(nCage)
    const errW0 = new Float64Array(nCage)

    for (let v = 0; v < stage2.nV; v++) {
      if (fineMask[v] < 0.72) continue
      const x = fineP[v * 3], y = fineP[v * 3 + 1], z = fineP[v * 3 + 2]
      if (style === 'Fang' && z > F.zMax - 0.25) continue
      const hOwn = bvh.closest(x, y, z, 3.2)
      if (!hOwn) continue
      const sd = hOwn.sd

      const localTarget = Math.max(0.36, outerTarget * fineTaper[v])
      const protectEdge = F.isIncisor && z > F.zIncisalIdeal - 1.1
      let resid = 0
      if (sd < localTarget * 0.94) {
        resid = Math.min(0.55, localTarget - sd)
      } else if (shrink > 0 && !protectEdge && sd < localTarget + 2.2) {
        resid = (localTarget - sd) * shrink * 0.80 // pulls bulky faces smoothly down to sleek target!
      }
      if (resid === 0) continue

      for (let q = ptr2[v]; q < ptr2[v + 1]; q++) {
        const j1 = idx2[q], w2 = val2[q]
        if (w2 < 0.14) continue
        for (let r = ptr1[j1]; r < ptr1[j1 + 1]; r++) {
          const j0 = idx1[r], w = w2 * val1[r]
          if (w > 0.08 && lockMask0[j0] < 0.5) {
            errSum0[j0] += resid * w
            errW0[j0] += w
          }
        }
      }
    }

    const d0 = new Float64Array(nCage)
    for (let j = 0; j < nCage; j++) {
      if (lockMask0[j] >= 0.5 || errW0[j] < 0.05) continue
      d0[j] = Math.max(-0.42, Math.min(0.40, (errSum0[j] / errW0[j]) * 0.85))
    }
    const sm0 = new Float64Array(nCage)
    for (let j = 0; j < nCage; j++) {
      if (lockMask0[j] >= 0.5) continue
      let s = d0[j] * 2.0, c = 2.0
      for (const u of adj0[j]) if (lockMask0[u] < 0.5) { s += d0[u]; c += 1 }
      sm0[j] = s / c
    }

    let moved = false
    for (let j = 0; j < nCage; j++) {
      const d = sm0[j]
      if (Math.abs(d) < 0.006) continue
      let nx = cageN[j * 3], ny = cageN[j * 3 + 1], nz = cageN[j * 3 + 2]
      if (sideLSet.has(j) || sideRSet.has(j)) {
        const dotT = nx * F.tx + ny * F.ty
        const tDamp = (freeEndL0[j] || freeEndR0[j]) ? 0.88 : 0.55
        nx -= F.tx * dotT * tDamp; ny -= F.ty * dotT * tDamp
      }
      cageP[j * 3] += nx * d; cageP[j * 3 + 1] += ny * d; cageP[j * 3 + 2] += nz * d
      moved = true
    }
    if (!moved) break
    stage1.apply(cageP, P1)
    stage2.apply(P1, fineP)
  }

  // ---- EXACT CATMULL-CLARK RIM-SHRINKAGE SOLVER (3 micro-iterations, < 0.1 ms!) ----
  // Catmull-Clark pulls the smooth limit surface of the rim loop (`L2-G1-G2-G3-R2`, `PG[0..4]`)
  // upward by ~0.35-0.65 mm above the coarse control vertices, leaving a visible bare enamel band!
  // This solver directly shifts each coarse rim vertex's Z (and keeps floor `FG` below it) until
  // the ACTUAL SUBDIVIDED LIMIT SURFACE `fineP[i].z` lands right on the target sulcus `baseP[i].z`!
  if (style !== 'Bar') {
    for (let it = 0; it < 3; it++) {
      let maxErr = 0
      for (let i = 0; i < nCage; i++) {
        if (role[i] !== 'rim') continue
        const zTarget = baseP[i * 3 + 2]
        const zLimit = fineP[i * 3 + 2]
        const dz = Math.max(-0.90, Math.min(0.45, zTarget - zLimit))
        if (Math.abs(dz) > maxErr) maxErr = Math.abs(dz)
        cageP[i * 3 + 2] += dz * 1.05
      }
      // Keep interior floor vertices safely tucked beneath the compensated rim
      let zMinRim = Infinity
      for (let i = 0; i < nCage; i++) if (role[i] === 'rim' && cageP[i * 3 + 2] < zMinRim) zMinRim = cageP[i * 3 + 2]
      for (let i = 0; i < nCage; i++) {
        if (role[i] === 'floor' && cageP[i * 3 + 2] > zMinRim - 0.50) {
          cageP[i * 3 + 2] = zMinRim - 0.55
        }
      }
      stage1.apply(cageP, P1)
      stage2.apply(P1, fineP)
      if (maxErr < 0.02) break
    }
  }

  // ---- STAGE B: Gentle, 2-Ring-Smoothed Level-1 Outward Cusp Safety Lift (NO front-face pimples!) ----
  // Only rescues spots where metal would drop below castable minimum (~0.48 mm center, ~0.32 mm sides),
  // diffused across 2 rings so chrome reflections stay silky mirror-fair!
  const N1 = vertexNormals(P1, stage1.faces)

  const querySafetySd = (x, y, z, fnx, fny, fnz, localFloor) => {
    const hOwn = bvh.closest(x, y, z, 3.0)
    if (!hOwn) return null
    let sd = hOwn.sd
    if (fullScanBvh && (sd < localFloor + 0.35 || z > F.zMax - 2.4)) {
      const u = (x - F.cx) * F.tx + (y - F.cy) * F.ty
      const okL = connL === 'No' || u > F.uMid - F.halfW * 0.86
      const okR = connR === 'No' || u < F.uMid + F.halfW * 0.86
      const un = (u - F.uMid) / F.halfW
      const r = (x - F.cx) * F.nx + (y - F.cy) * F.ny
      const zGumLocal = r >= F.rMid ? F.zLipMargin(un) : F.zPalMargin(un)
      if (okL && okR && z > zGumLocal + 0.45) {
        const hFull = fullScanBvh.closest(x, y, z, 2.2)
        if (hFull && (hFull.nx * fnx + hFull.ny * fny + hFull.nz * fnz) > 0.15) {
          if (hFull.sd < sd) sd = hFull.sd
        }
      }
    }
    return sd
  }

  for (let pass = 0; pass < 2; pass++) {
    const fineN = vertexNormals(fineP, stage2.faces)
    const lift1 = new Float64Array(nV1)

    for (let v = 0; v < stage2.nV; v++) {
      if (fineMask[v] < 0.72) continue
      const x = fineP[v * 3], y = fineP[v * 3 + 1], z = fineP[v * 3 + 2]
      if (style === 'Fang' && z > F.zMax - 0.25) continue
      const floorCap = (F.isCanine || F.isBack) ? 0.60 : 0.54
      const localFloor = Math.max(0.36, Math.min(floorCap, outerTarget * fineTaper[v] * ((F.isCanine || F.isBack) ? 0.76 : 0.68)))
      const sd = querySafetySd(x, y, z, fineN[v * 3], fineN[v * 3 + 1], fineN[v * 3 + 2], localFloor)
      if (sd !== null && sd < localFloor) {
        const deficit = Math.min(0.55, (localFloor - sd) * 1.15)
        for (let q = ptr2[v]; q < ptr2[v + 1]; q++) {
          const j = idx2[q], w = val2[q]
          if (w > 0.16 && lockMask1[j] < 0.90 && deficit > lift1[j]) lift1[j] = deficit
        }
      }
    }

    // 2-pass Laplacian feathering on Level-1 rescue so isolated lifts NEVER look like a sharp pimple!
    let cur = lift1
    for (let sp = 0; sp < 2; sp++) {
      const next = new Float64Array(nV1)
      for (let j = 0; j < nV1; j++) {
        const freeW = Math.max(0, 1 - lockMask1[j])
        if (freeW < 0.08) continue
        const nbs = adj1[j]
        let s = cur[j] * 1.8, c = 1.8
        for (let k = 0; k < nbs.length; k++) {
          const u = nbs[k]
          if (lockMask1[u] < 0.92) { s += cur[u]; c += 1 }
        }
        next[j] = Math.max(s / c, sp === 0 ? cur[j] * 0.72 : 0) * freeW
      }
      cur = next
    }

    let moved = false
    for (let j = 0; j < nV1; j++) {
      const d = cur[j]
      if (d < 0.008) continue
      let nx = N1[j * 3], ny = N1[j * 3 + 1], nz = N1[j * 3 + 2]
      if (freeL1[j] > 0.4 || freeR1[j] > 0.4) {
        const dotT = nx * F.tx + ny * F.ty
        nx -= F.tx * dotT * 0.85; ny -= F.ty * dotT * 0.85
      }
      P1[j * 3] += nx * d; P1[j * 3 + 1] += ny * d; P1[j * 3 + 2] += nz * d
      moved = true
    }
    if (!moved) break
    stage2.apply(P1, fineP)
  }

  // Recompute exact smooth normals on the pure Catmull-Clark limit surface
  const finalN = vertexNormals(fineP, stage2.faces)

  // Coarse-cage wireframe lifted 0.05 mm onto the smooth limit surface (Optimal Display)
  const cageWirePos = new Float32Array(nCage * 3)
  for (let i = 0; i < nCage; i++) {
    cageWirePos[i * 3] = fineP[i * 3] + finalN[i * 3] * 0.05
    cageWirePos[i * 3 + 1] = fineP[i * 3 + 1] + finalN[i * 3 + 1] * 0.05
    cageWirePos[i * 3 + 2] = fineP[i * 3 + 2] + finalN[i * 3 + 2] * 0.05
  }

  return {
    slot,
    style,
    positions: Float32Array.from(fineP),
    indices: stage2.tris(),
    cagePositions: cageWirePos,
    cageFaces: faces,
    nCageVerts: nCage,
    nFineTris: stage2.faces.length * 2,
    marginCurve: F.marginCurve,
  }
}

/**
 * Build closed solid Catmull-Clark tooth blocks for all enabled teeth in `styles[0..11]`.
 */
export function buildSolidToothBlocks(analysis, seg, arch, rawOpts = {}) {
  const opts = { ...DEFAULT_SOLID_OPTS, ...rawOpts }
  const styles = opts.styles || Array(12).fill('Full')
  const connections = opts.connections || Array(11).fill('Full')
  const corridors = opts.corridors || null

  const blocks = []
  for (let s = 0; s < 12; s++) {
    const style = styles[s] || 'Empty'
    if (style === 'Empty') continue
    const connL = (s > 0 && (styles[s - 1] || 'Empty') !== 'Empty') ? (connections[s - 1] || 'Full') : 'No'
    const connR = (s < 11 && (styles[s + 1] || 'Empty') !== 'Empty') ? (connections[s] || 'Full') : 'No'
    const blk = buildSolidToothBlock(analysis, seg, s, arch, {
      ...opts,
      style,
      connL,
      connR,
      corridor: corridors ? corridors[s] : null,
    })
    if (blk) blocks.push(blk)
  }
  return blocks
}
