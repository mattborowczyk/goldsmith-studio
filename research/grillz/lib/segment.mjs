// Surface-based tooth crown segmentation and smooth gingival rim extraction.
// Works identically for incisors, canines, premolars, molars, upper/lower, and crooked teeth.
//
// Two stages:
//   1. prepareAnalysisMesh(scanMesh) — one-off per scan (simplifies arch ROI to ~60k tris,
//      computes angle-weighted + smoothed normals, 2-ring concave curvature, CSR adjacency, BVH).
//   2. segmentTeeth(analysis, bp, opts) — runs at snap time (< 0.2 s): discovers tooth crown
//      islands bounded by the concave gingival sulcus and interproximal grooves, matches them
//      to the blueprint's 12 slots (+ flanking second molars), runs multi-label crease-weighted
//      geodesic competition, and produces a smooth signed geodesic rim mask `m[v]`.
import { MeshoptSimplifier } from 'meshoptimizer'
import { buildScanIndex } from './scanIndex.mjs'
import { angleWeightedNormals } from './repair.mjs'

// Fast binary min-heap for Dijkstra on typed arrays
class MinHeap {
  constructor() { this.k = []; this.v = [] }
  get size() { return this.k.length }
  push(key, val) {
    const K = this.k, V = this.v
    let i = K.length; K.push(key); V.push(val)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (K[p] <= key) break
      K[i] = K[p]; V[i] = V[p]; i = p
    }
    K[i] = key; V[i] = val
  }
  pop() {
    const K = this.k, V = this.v
    const rk = K[0], rv = V[0]
    const lk = K.pop(), lv = V.pop()
    const n = K.length
    if (n > 0) {
      let i = 0
      for (;;) {
        let l = (i << 1) + 1, r = l + 1, s = i
        if (l < n && K[l] < lk) s = l
        if (r < n && K[r] < (s === i ? lk : K[l])) s = r
        if (s === i) break
        K[i] = K[s]; V[i] = V[s]; i = s
      }
      K[i] = lk; V[i] = lv
    }
    return [rk, rv]
  }
}

/**
 * One-off scan analysis: crop to dental arch ROI, simplify to ~60k triangles,
 * build CSR adjacency + edge lengths, normals, 2-ring concave normal curvature, and BVH.
 */
export async function prepareAnalysisMesh(scanMesh, { targetTris = 60000, zMin = -18 } = {}) {
  await MeshoptSimplifier.ready
  const P0 = scanMesh.positions, I0 = scanMesh.indices, nV0 = P0.length / 3

  // Derive arch ROI bounds dynamically from the placed scan's upper crown region
  // (Finding 9: never hardcode fixed XY bounds or check only triangle vertex `a`).
  let zMaxAll = -Infinity
  for (let v = 0; v < nV0; v++) {
    const z = P0[v * 3 + 2]
    if (z > zMaxAll) zMaxAll = z
  }
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity
  const zCrownRef = zMaxAll - 14
  for (let v = 0; v < nV0; v++) {
    const z = P0[v * 3 + 2]
    if (z < zCrownRef) continue
    const x = P0[v * 3], y = P0[v * 3 + 1]
    if (x < xMin) xMin = x
    if (x > xMax) xMax = x
    if (y < yMin) yMin = y
    if (y > yMax) yMax = y
  }
  if (!Number.isFinite(xMin)) { xMin = -45; xMax = 45; yMin = -54; yMax = 15 }
  const padXY = 12
  const roiXMin = xMin - padXY, roiXMax = xMax + padXY
  const roiYMin = yMin - padXY, roiYMax = yMax + padXY
  const inRoiV = (v) => {
    const x = P0[v * 3], y = P0[v * 3 + 1], z = P0[v * 3 + 2]
    return z >= zMin && x >= roiXMin && x <= roiXMax && y >= roiYMin && y <= roiYMax
  }

  // Crop ROI near teeth+gums (keep triangle if ANY of its 3 vertices falls inside ROI)
  const vMap = new Int32Array(nV0).fill(-1)
  const roiP = [], roiI = []
  let nv = 0
  for (let i = 0; i < I0.length; i += 3) {
    const a = I0[i], b = I0[i + 1], c = I0[i + 2]
    if (!inRoiV(a) && !inRoiV(b) && !inRoiV(c)) continue
    for (const v of [a, b, c]) {
      if (vMap[v] === -1) { vMap[v] = nv++; roiP.push(P0[v * 3], P0[v * 3 + 1], P0[v * 3 + 2]) }
      roiI.push(vMap[v])
    }
  }
  const rP = new Float32Array(roiP), rI = new Uint32Array(roiI)
  const [sI] = MeshoptSimplifier.simplify(rI, rP, 3, Math.min(rI.length, targetTris * 3), 0.02)

  // Compact simplified mesh
  const cMap = new Int32Array(nv).fill(-1)
  const cP = [], cI = new Uint32Array(sI.length)
  let nV = 0
  for (let i = 0; i < sI.length; i++) {
    const v = sI[i]
    if (cMap[v] === -1) { cMap[v] = nV++; cP.push(rP[v * 3], rP[v * 3 + 1], rP[v * 3 + 2]) }
    cI[i] = cMap[v]
  }
  const positions = new Float32Array(cP), indices = cI

  // Build CSR vertex adjacency + edge lengths
  const adjSets = Array.from({ length: nV }, () => new Set())
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2]
    adjSets[a].add(b); adjSets[a].add(c)
    adjSets[b].add(a); adjSets[b].add(c)
    adjSets[c].add(a); adjSets[c].add(b)
  }
  const adjPtr = new Uint32Array(nV + 1)
  for (let v = 0; v < nV; v++) adjPtr[v + 1] = adjPtr[v] + adjSets[v].size
  const adjIdx = new Uint32Array(adjPtr[nV])
  const adjLen = new Float32Array(adjPtr[nV])
  for (let v = 0; v < nV; v++) {
    let k = adjPtr[v]
    const vx = positions[v * 3], vy = positions[v * 3 + 1], vz = positions[v * 3 + 2]
    for (const u of adjSets[v]) {
      adjIdx[k] = u
      adjLen[k] = Math.hypot(positions[u * 3] - vx, positions[u * 3 + 1] - vy, positions[u * 3 + 2] - vz)
      k++
    }
  }

  // Exact angle-weighted vertex normals (for reliable SDF sign) + 2-pass smoothed normals (for curvature)
  const normals = angleWeightedNormals({ positions, indices })
  const smoothNormals = new Float32Array(normals)
  for (let it = 0; it < 2; it++) {
    const N2 = new Float32Array(nV * 3)
    for (let v = 0; v < nV; v++) {
      let sx = smoothNormals[v * 3], sy = smoothNormals[v * 3 + 1], sz = smoothNormals[v * 3 + 2]
      for (let k = adjPtr[v]; k < adjPtr[v + 1]; k++) {
        const u = adjIdx[k] * 3
        sx += smoothNormals[u]; sy += smoothNormals[u + 1]; sz += smoothNormals[u + 2]
      }
      const l = Math.hypot(sx, sy, sz) || 1
      N2[v * 3] = sx / l; N2[v * 3 + 1] = sy / l; N2[v * 3 + 2] = sz / l
    }
    smoothNormals.set(N2)
  }

  // 2-ring max concave normal curvature: positive in gingival sulcus & interproximal grooves
  const conc = new Float32Array(nV)
  const mark = new Int32Array(nV).fill(-1)
  const ring = []
  for (let v = 0; v < nV; v++) {
    const vx = positions[v * 3], vy = positions[v * 3 + 1], vz = positions[v * 3 + 2]
    const nvx = smoothNormals[v * 3], nvy = smoothNormals[v * 3 + 1], nvz = smoothNormals[v * 3 + 2]
    ring.length = 0; mark[v] = v
    for (let k = adjPtr[v]; k < adjPtr[v + 1]; k++) { const u = adjIdx[k]; mark[u] = v; ring.push(u) }
    const n1 = ring.length
    for (let i = 0; i < n1; i++) {
      const u = ring[i]
      for (let k = adjPtr[u]; k < adjPtr[u + 1]; k++) {
        const w = adjIdx[k]
        if (mark[w] !== v) { mark[w] = v; ring.push(w) }
      }
    }
    let maxC = 0
    for (let i = 0; i < ring.length; i++) {
      const u = ring[i]
      const dx = positions[u * 3] - vx, dy = positions[u * 3 + 1] - vy, dz = positions[u * 3 + 2] - vz
      const d2 = dx * dx + dy * dy + dz * dz
      if (d2 < 0.0225 || d2 > 4.0) continue // 0.15 mm .. 2.0 mm
      const dn = dx * (nvx - smoothNormals[u * 3]) + dy * (nvy - smoothNormals[u * 3 + 1]) + dz * (nvz - smoothNormals[u * 3 + 2])
      const curv = dn / d2
      if (curv > maxC) maxC = curv
    }
    conc[v] = maxC
  }

  // Build BVH on the simplified analysis mesh (also keep per-triangle vertex indices after BVH reorder)
  const index = buildScanIndex({ positions, indices })
  return { positions, indices, nV, normals, smoothNormals, conc, adjPtr, adjIdx, adjLen, index }
}

/**
 * Sample the blueprint's arch centerline (extended by 12 mm at each end to capture second molars)
 * and project any (x, y) point onto it: returns { s (arc length), d (signed outward dist), zRef }.
 */
function buildArchGuide(bp) {
  const L = bp.layout, P = bp.positions
  // Use the full 12-tooth blueprint positions (caller should pass full 12-tooth blueprint or we build from teeth)
  const pts = []
  const slotBounds = [] // [sMin, sMax, slot, center, spec]
  // Build ordered centerline points along the biting edge of all teeth in bp
  const teeth = bp.teeth.slice().sort((a, b) => a.slot - b.slot)
  let sAcc = 0
  for (let ti = 0; ti < teeth.length; ti++) {
    const t = teeth[ti]
    const s0 = sAcc
    for (let lc = ti === 0 ? 0 : 1; lc <= L.across; lc++) {
      const vi = t.v[lc][L.mid] * 3
      const p = [P[vi], P[vi + 1], P[vi + 2]]
      if (pts.length) sAcc += Math.hypot(p[0] - pts.at(-1)[0], p[1] - pts.at(-1)[1])
      pts.push(p)
    }
    slotBounds.push({ slot: t.slot, label: t.label, s0, s1: sAcc, sMid: 0.5 * (s0 + sAcc), w: sAcc - s0, spec: t.spec })
  }
  // Extend both ends by 14 mm along the end tangents to cover flanking teeth (R-7, L-7)
  const extend = (a, b, dist) => {
    const dx = a[0] - b[0], dy = a[1] - b[1], l = Math.hypot(dx, dy) || 1
    return [a[0] + (dx / l) * dist, a[1] + (dy / l) * dist, a[2]]
  }
  const pStart = extend(pts[0], pts[Math.min(3, pts.length - 1)], 14)
  const pEnd = extend(pts.at(-1), pts[Math.max(0, pts.length - 4)], 14)
  const allPts = [pStart, ...pts, pEnd]
  const cum = new Float64Array(allPts.length)
  cum[0] = -14
  for (let i = 1; i < allPts.length; i++) cum[i] = cum[i - 1] + Math.hypot(allPts[i][0] - allPts[i - 1][0], allPts[i][1] - allPts[i - 1][1])
  const sMin = cum[0], sMax = cum[cum.length - 1]

  // Resample uniformly every 0.5 mm for O(1)/fast projection
  const step = 0.5
  const nS = Math.floor((sMax - sMin) / step) + 1
  const rx = new Float64Array(nS), ry = new Float64Array(nS), rtx = new Float64Array(nS), rty = new Float64Array(nS)
  let seg = 0
  for (let i = 0; i < nS; i++) {
    const s = sMin + i * step
    while (seg + 2 < allPts.length && cum[seg + 1] < s) seg++
    const denom = cum[seg + 1] - cum[seg] || 1
    const f = Math.max(0, Math.min(1, (s - cum[seg]) / denom))
    rx[i] = allPts[seg][0] + (allPts[seg + 1][0] - allPts[seg][0]) * f
    ry[i] = allPts[seg][1] + (allPts[seg + 1][1] - allPts[seg][1]) * f
    const dx = allPts[seg + 1][0] - allPts[seg][0], dy = allPts[seg + 1][1] - allPts[seg][1], l = Math.hypot(dx, dy) || 1
    rtx[i] = dx / l; rty[i] = dy / l
  }
  // Check outward normal sign using front midpoint (y > 0 points outward/lip)
  const mid = nS >> 1
  const outSign = rtx[mid] >= 0 ? 1 : -1 // (-ty, tx) points +Y when tx > 0

  function project(x, y) {
    let bestI = 0, bestD2 = Infinity
    // Coarse stride 4 then refine locally
    for (let i = 0; i < nS; i += 4) {
      const dx = x - rx[i], dy = y - ry[i], d2 = dx * dx + dy * dy
      if (d2 < bestD2) { bestD2 = d2; bestI = i }
    }
    const lo = Math.max(0, bestI - 4), hi = Math.min(nS - 1, bestI + 4)
    for (let i = lo; i <= hi; i++) {
      const dx = x - rx[i], dy = y - ry[i], d2 = dx * dx + dy * dy
      if (d2 < bestD2) { bestD2 = d2; bestI = i }
    }
    const nx = -rty[bestI] * outSign, ny = rtx[bestI] * outSign
    const signed = (x - rx[bestI]) * nx + (y - ry[bestI]) * ny
    return { s: sMin + bestI * step, d: Math.sqrt(bestD2), signed, bin: bestI }
  }
  return { sMin, sMax, step, nS, rx, ry, rtx, rty, outSign, slotBounds, project }
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)))
  return t * t * (3 - 2 * t)
}

/**
 * Segment all teeth on the scan and compute the smooth signed rim mask `mask[v]` plus per-vertex
 * fields (`dGum`, `dInter`, `dToothBorder`, `vSigned`, `zCrest`, `guide`) for styling & dome shaping.
 */
export function segmentTeeth(analysis, fullBp, enabled, {
  marginGum = 0.65,       // mm pulled back strictly inward from the crown-side edge of the gingival sulcus
  marginEnd = 0.18,       // mm pulled back from unselected adjacent tooth
  smoothMaskIters = 5,
  creaseWeight = 22,
  creasePower = 1.6,
  snapDistance = 3.5,
} = {}) {
  const { positions: P, nV, smoothNormals: Ns, conc, adjPtr, adjIdx, adjLen } = analysis
  const guide = buildArchGuide(fullBp)

  // 1. Project every analysis vertex onto the arch guide
  const vS = new Float32Array(nV)
  const vD = new Float32Array(nV)
  const vSigned = new Float32Array(nV)
  const vBin = new Int32Array(nV)
  for (let v = 0; v < nV; v++) {
    const pr = guide.project(P[v * 3], P[v * 3 + 1])
    vS[v] = pr.s; vD[v] = pr.d; vSigned[v] = pr.signed; vBin[v] = pr.bin
  }

  // 2. Measure the local biting-edge / occlusal crest height zCrest along the arch (ignoring far flanges)
  const binZs = Array.from({ length: guide.nS }, () => [])
  for (let v = 0; v < nV; v++) {
    if (vD[v] < 5.5 && P[v * 3 + 2] < 4.0 && P[v * 3 + 2] > -10.0) binZs[vBin[v]].push(P[v * 3 + 2])
  }
  const zCrest = new Float32Array(guide.nS)
  for (let i = 0; i < guide.nS; i++) {
    const arr = []
    for (let j = Math.max(0, i - 3); j <= Math.min(guide.nS - 1, i + 3); j++) {
      for (let k = 0; k < binZs[j].length; k++) arr.push(binZs[j][k])
    }
    if (arr.length >= 5) {
      arr.sort((a, b) => a - b)
      zCrest[i] = arr[Math.floor(arr.length * 0.96)]
    } else {
      zCrest[i] = 0
    }
  }
  // Smooth zCrest along arch
  for (let it = 0; it < 4; it++) {
    const tmp = Float32Array.from(zCrest)
    for (let i = 1; i < guide.nS - 1; i++) zCrest[i] = 0.25 * tmp[i - 1] + 0.5 * tmp[i] + 0.25 * tmp[i + 1]
  }

  // 3. Build the sulcus barrier field: suppresses ONLY upward-facing occlusal fissures near the top of molars/premolars
  const sulcus = new Float32Array(nV)
  for (let v = 0; v < nV; v++) {
    const zRel = zCrest[vBin[v]] - P[v * 3 + 2] // depth below local crest (0 at edge, +6..8 at gum)
    const nz = Ns[v * 3 + 2]
    // Suppress central occlusal pits/grooves (facing straight up within 3 mm of cusp tips)
    const occSuppress = smoothstep(0.55, 0.80, nz) * (1 - smoothstep(2.2, 3.8, zRel))
    sulcus[v] = conc[v] * (1 - 0.92 * occSuppress)
  }

  // 4. Discover individual tooth crown centers via Distance-Transform from Sulcus (`dBarrier`).
  //    Every tooth crown is surrounded by the concave gingival sulcus and interproximal grooves.
  //    Even across tight interproximal contact points, the buccal/lingual grooves squeeze `dBarrier`
  //    into a deep saddle (< 1.0 mm), while the center of every tooth crown (incisor, canine,
  //    premolar, molar) forms a clean peak of `dBarrier` (1.8 .. 4.5 mm)!
  const isBarrier = new Uint8Array(nV)
  for (let v = 0; v < nV; v++) {
    const zRel = zCrest[vBin[v]] - P[v * 3 + 2]
    if (sulcus[v] >= 0.34 || zRel > 7.5 || vD[v] > 9.0) isBarrier[v] = 1
  }

  // Exact geodesic distance inward from all barrier/sulcus vertices
  const dBarrier = new Float32Array(nV).fill(12.0)
  {
    const H = new MinHeap()
    for (let v = 0; v < nV; v++) if (isBarrier[v]) { dBarrier[v] = 0; H.push(0, v) }
    while (H.size > 0) {
      const [d, u] = H.pop()
      if (d > dBarrier[u]) continue
      for (let k = adjPtr[u]; k < adjPtr[u + 1]; k++) {
        const w = adjIdx[k], nd = d + adjLen[k]
        if (nd < dBarrier[w]) { dBarrier[w] = nd; H.push(nd, w) }
      }
    }
  }
  // Lightly smooth dBarrier (2 passes) so local triangulation jitter doesn't create spurious micro-peaks
  const dSmooth = Float32Array.from(dBarrier)
  for (let it = 0; it < 2; it++) {
    const tmp = new Float32Array(nV)
    for (let v = 0; v < nV; v++) {
      let s = dSmooth[v], c = 1
      for (let k = adjPtr[v]; k < adjPtr[v + 1]; k++) { s += dSmooth[adjIdx[k]]; c++ }
      tmp[v] = s / c
    }
    dSmooth.set(tmp)
  }

  // Find local maxima of dSmooth on real tooth crowns (within 2.5 mm of zCrest, inside arch corridor)
  // using 2-ring strict maximum + greedy non-maximum suppression by 3D distance & arch proximity.
  const candPeaks = []
  const pMark = new Int32Array(nV).fill(-1)
  for (let v = 0; v < nV; v++) {
    if (dSmooth[v] < 1.15 || vD[v] > 8.5) continue
    const zRel = zCrest[vBin[v]] - P[v * 3 + 2]
    if (zRel < -1.8 || zRel > 4.5) continue
    let isMax = true
    pMark[v] = v
    const ring1 = []
    for (let k = adjPtr[v]; k < adjPtr[v + 1]; k++) {
      const u = adjIdx[k]
      if (dSmooth[u] > dSmooth[v]) { isMax = false; break }
      pMark[u] = v; ring1.push(u)
    }
    if (!isMax) continue
    for (let i = 0; i < ring1.length && isMax; i++) {
      const u = ring1[i]
      for (let k = adjPtr[u]; k < adjPtr[u + 1]; k++) {
        const w = adjIdx[k]
        if (pMark[w] !== v) {
          pMark[w] = v
          if (dSmooth[w] > dSmooth[v]) { isMax = false; break }
        }
      }
    }
    if (isMax) candPeaks.push({ v, val: dSmooth[v], s: vS[v], signed: vSigned[v], x: P[v * 3], y: P[v * 3 + 1], z: P[v * 3 + 2] })
  }

  const expectedWidthAt = (sVal) => {
    let expW = 8.0, bestSd = Infinity
    for (const sb of guide.slotBounds) {
      const d = Math.abs(sb.sMid - sVal)
      if (d < bestSd) { bestSd = d; expW = sb.w }
    }
    return expW
  }

  // Non-maximum suppression: keep strongest peaks first, attaching any weaker secondary peak on the
  // SAME tooth (e.g. mesial + distal cusp of a molar, buccal + lingual cusp of a premolar, or
  // labial + palatal face of an upper incisor) to its parent tooth instead of creating a duplicate island!
  const sMidArch = 0.5 * (guide.slotBounds[5].s1 + guide.slotBounds[6].s0)
  candPeaks.sort((a, b) => b.val - a.val)
  const toothPeaks = [] // { ...primaryPeak, subs: [peak, ...] }
  for (const p of candPeaks) {
    const expW = expectedWidthAt(p.s)
    // Molars start ~29 mm from the midline on both upper and lower arches (even if slightly shifted)
    const isMolar = Math.abs(p.s - sMidArch) > 29
    const dsLim = isMolar ? 6.0 : Math.max(3.2, expW * 0.54)
    const d3Lim = isMolar ? 7.2 : expW * 0.62
    let parent = null, bestD = Infinity
    for (const q of toothPeaks) {
      const d3 = Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z)
      const ds = Math.abs(p.s - q.s)
      if ((d3 < d3Lim || ds < dsLim) && ds < bestD) { bestD = ds; parent = q }
    }
    if (parent) {
      // Attach as secondary cusp/face seed of the same tooth (capped at 5.8 mm on molars so R-7/L-7 never bleeds into R-6/L-6)
      const attachLim = isMolar ? 5.8 : expW * 0.60
      if (Math.abs(p.s - parent.s) < attachLim) parent.subs.push(p)
    } else {
      toothPeaks.push({ ...p, subs: [p] })
    }
  }
  toothPeaks.sort((a, b) => a.s - b.s)

  // Grow a compact, high-confidence seed core around each tooth's primary (+ secondary cusp) peaks,
  // bounded by expected tooth radius so adjacent teeth NEVER touch in their seed cores!
  const islands = toothPeaks.map((pk) => {
    const expW = expectedWidthAt(pk.s)
    const sCenter = pk.subs.reduce((acc, q) => acc + q.s * q.val, 0) / pk.subs.reduce((acc, q) => acc + q.val, 0)
    const maxR = Math.max(2.2, expW * 0.46)
    const verts = []
    const seen = new Set()
    const q = []
    for (const sub of pk.subs) {
      if (!seen.has(sub.v)) { seen.add(sub.v); verts.push(sub.v); q.push(sub.v) }
    }
    const minD = Math.max(0.85, pk.val * 0.48)
    for (let head = 0; head < q.length; head++) {
      const u = q[head]
      for (let k = adjPtr[u]; k < adjPtr[u + 1]; k++) {
        const w = adjIdx[k]
        if (seen.has(w)) continue
        if (dSmooth[w] < minD || sulcus[w] > 0.34) continue
        if (Math.abs(vS[w] - sCenter) > maxR) continue
        seen.add(w); verts.push(w); q.push(w)
      }
    }
    let sMinI = Infinity, sMaxI = -Infinity
    for (const u of verts) { if (vS[u] < sMinI) sMinI = vS[u]; if (vS[u] > sMaxI) sMaxI = vS[u] }
    return { verts, n: verts.length, sMean: sCenter, sMin: sMinI, sMax: sMaxI, span: sMaxI - sMinI, peakVal: pk.val }
  })
  const queue = []

  // 5. Match discovered tooth islands to the 12 blueprint slots (0..11) in monotonic order,
  //    anchoring the R-1 / L-1 midline near x=0 (`sMidArch`) so crooked arches (bartek-gora)
  //    never shift by one tooth slot!
  const slots = guide.slotBounds // length 12, slots 0..11
  const nSlots = slots.length, nIsl = islands.length
  let bestMatch = { cost: Infinity, slotToIsland: new Int32Array(nSlots).fill(-1), islandToSlot: new Int32Array(nIsl).fill(100) }

  if (nIsl > 0) {
    const SKIP_SLOT = 18.0
    for (let scaleS = 0.88; scaleS <= 1.121; scaleS += 0.03) {
      for (let deltaS = -3.0; deltaS <= 3.01; deltaS += 0.5) {
        const dp = Array.from({ length: nSlots + 1 }, () => new Float64Array(nIsl + 1).fill(Infinity))
        const back = Array.from({ length: nSlots + 1 }, () => new Int8Array(nIsl + 1))
        for (let j = 0; j <= nIsl; j++) dp[0][j] = 0
        for (let i = 1; i <= nSlots; i++) { dp[i][0] = i * SKIP_SLOT; back[i][0] = 2 }
        for (let i = 1; i <= nSlots; i++) {
          const targetS = sMidArch + (slots[i - 1].sMid - sMidArch) * scaleS + deltaS
          // Extra midline lock weight on the two central incisors (R-1 = index 5, L-1 = index 6)
          const midWeight = (i === 6 || i === 7) ? 2.2 : 1.0
          for (let j = 1; j <= nIsl; j++) {
            const v3 = dp[i][j - 1] + (i === nSlots ? 0 : 12.0)
            const v2 = dp[i - 1][j] + SKIP_SLOT
            const ds = Math.abs(targetS - islands[j - 1].sMean)
            const v1 = ds <= 6.5 ? dp[i - 1][j - 1] + midWeight * (ds * ds * 0.45 + ds) : Infinity
            if (v1 <= v2 && v1 <= v3) { dp[i][j] = v1; back[i][j] = 1 }
            else if (v3 <= v2) { dp[i][j] = v3; back[i][j] = 3 }
            else { dp[i][j] = v2; back[i][j] = 2 }
          }
        }
        let bestJ = 0, bestCost = Infinity
        for (let j = 0; j <= nIsl; j++) if (dp[nSlots][j] < bestCost) { bestCost = dp[nSlots][j]; bestJ = j }
        const totalCost = bestCost + 0.9 * Math.abs(deltaS) + 6.0 * Math.abs(scaleS - 1)
        if (totalCost < bestMatch.cost) {
          const s2i = new Int32Array(nSlots).fill(-1), i2s = new Int32Array(nIsl).fill(100)
          let i = nSlots, j = bestJ
          while (i > 0 && j > 0) {
            const b = back[i][j]
            if (b === 1) { s2i[i - 1] = j - 1; i2s[j - 1] = slots[i - 1].slot; i--; j-- }
            else if (b === 2) i--
            else j--
          }
          bestMatch = { cost: totalCost, slotToIsland: s2i, islandToSlot: i2s }
        }
      }
    }
  }
  const { slotToIsland, islandToSlot } = bestMatch

  // Build seed lists: matched islands get their slot label (0..11); ONLY unmatched islands PAST the
  // ends of the 12-tooth arch (R-7, L-7) become flanking teeth (100+j).
  const firstMatchedS = slotToIsland[0] !== -1 ? islands[slotToIsland[0]].sMin : slots[0].s0
  const lastMatchedS = slotToIsland[nSlots - 1] !== -1 ? islands[slotToIsland[nSlots - 1]].sMax : slots[nSlots - 1].s1
  const seedLists = new Map() // label -> vertex[]
  for (let j = 0; j < nIsl; j++) {
    if (islandToSlot[j] !== 100) {
      seedLists.set(islandToSlot[j], islands[j].verts)
    } else if (islands[j].sMean < firstMatchedS || islands[j].sMean > lastMatchedS) {
      seedLists.set(100 + j, islands[j].verts)
    }
  }
  const engaged = new Array(12).fill(false)
  const unmatchedSlots = []
  for (let s = 0; s < nSlots; s++) {
    const slot = slots[s].slot
    if (slotToIsland[s] !== -1) {
      engaged[slot] = true
    } else {
      // Finding 4: Do NOT seed bare gum in a missing-tooth gap; leave unmatched slots un-engaged.
      unmatchedSlots.push(slot)
    }
  }

  // 6. Multi-label crease-weighted geodesic competition (ALL teeth + flanking teeth + GUM)
  //    IMPORTANT: Gum seeds must stay strictly OUTSIDE every possible tooth crown (including
  //    protruding canines & crooked teeth!), relying on the concave sulcus barrier to stop
  //    both tooth and gum waves cleanly right at the real gingival sulcus!
  const label = new Int32Array(nV).fill(-2)
  const dist = new Float64Array(nV).fill(Infinity)
  const heap = new MinHeap()

  const isToothSeed = new Uint8Array(nV)
  for (const [lbl, verts] of seedLists) {
    for (const v of verts) {
      label[v] = lbl; dist[v] = 0; isToothSeed[v] = 1
      heap.push(0, v)
    }
  }

  for (let v = 0; v < nV; v++) {
    if (isToothSeed[v]) continue
    const zRel = zCrest[vBin[v]] - P[v * 3 + 2]
    const isBack = Math.abs(vS[v] - sMidArch) > 20
    // Strictly outside any tooth crown: deep below gum, or far onto palate/vestibule
    const deepBelow = zRel > 9.8
    const farOut = vD[v] > 10.5
    const farPalate = vSigned[v] < -(isBack ? 8.8 : 6.8) && zRel > 4.2
    const farVestibule = vSigned[v] > (isBack ? 9.5 : 8.5) && zRel > 5.5
    if (deepBelow || farOut || farPalate || farVestibule) {
      label[v] = -1; dist[v] = 0
      heap.push(0, v)
    }
  }

  // Run Dijkstra with strong concave-sulcus barrier (higher weight so gum wave stops dead at sulcus even from zRel > 9.8)
  while (heap.size > 0) {
    const [d, u] = heap.pop()
    if (d > dist[u]) continue
    const lbl = label[u], su = sulcus[u]
    for (let k = adjPtr[u]; k < adjPtr[u + 1]; k++) {
      const w = adjIdx[k]
      const sw = sulcus[w]
      const c = Math.max(0, 0.5 * (su + sw) - 0.12)
      const penalty = 1 + (creaseWeight * 1.6) * Math.pow(c, creasePower)
      const nd = d + adjLen[k] * penalty
      if (nd < dist[w]) {
        dist[w] = nd; label[w] = lbl
        heap.push(nd, w)
      }
    }
  }

  // 7. Build binary selection mask for enabled teeth + fill any enclosed occlusal islands
  const isSel = new Uint8Array(nV)
  for (let v = 0; v < nV; v++) if (label[v] >= 0 && label[v] < 12 && enabled[label[v]]) isSel[v] = 1

  // Fill any small non-selected islands completely enclosed inside isSel (e.g. a deep molar pit)
  const visited = new Uint8Array(nV)
  for (let v = 0; v < nV; v++) {
    if (isSel[v] || visited[v]) continue
    queue.length = 0; queue.push(v); visited[v] = 1
    let touchesGumBorder = false
    for (let head = 0; head < queue.length; head++) {
      const u = queue[head]
      if (vD[u] > 9.0 || zCrest[vBin[u]] - P[u * 3 + 2] > 10.0) touchesGumBorder = true
      for (let k = adjPtr[u]; k < adjPtr[u + 1]; k++) {
        const w = adjIdx[k]
        if (!isSel[w] && !visited[w]) { visited[w] = 1; queue.push(w) }
      }
    }
    if (!touchesGumBorder && queue.length < 300) {
      for (let i = 0; i < queue.length; i++) isSel[queue[i]] = 1
    }
  }

  // 8. Exact geodesic distance from GUM (strictly crown-side of the gingival sulcus!) and from UNSELECTED TEETH
  const geodesicFrom = (pred, maxD = 8.0) => {
    const D = new Float32Array(nV).fill(maxD)
    const H = new MinHeap()
    for (let v = 0; v < nV; v++) if (pred(v)) { D[v] = 0; H.push(0, v) }
    while (H.size > 0) {
      const [d, u] = H.pop()
      if (d > D[u]) continue
      for (let k = adjPtr[u]; k < adjPtr[u + 1]; k++) {
        const w = adjIdx[k], nd = d + adjLen[k]
        if (nd < D[w]) { D[w] = nd; H.push(nd, w) }
      }
    }
    return D
  }

  // Raw distance from definite gum vertices; any strong sulcus vertex within 1.5 mm of gum IS part
  // of the gingival sulcus collar itself (whereas interproximal grooves higher up are > 1.5 mm from gum).
  // Measuring `marginGum` strictly inward from the CROWN side of the gingival sulcus prevents metal
  // from overflowing onto the rounded gingival roll!
  const dRawGum = geodesicFrom((v) => !isSel[v] && label[v] === -1, 10.0)
  const isGumOrSulcus = new Uint8Array(nV)
  for (let v = 0; v < nV; v++) {
    const zRel = zCrest[vBin[v]] - P[v * 3 + 2]
    if ((!isSel[v] && label[v] === -1) || (dRawGum[v] <= 1.6 && sulcus[v] >= 0.34 && zRel >= 2.2)) {
      isGumOrSulcus[v] = 1
    }
  }
  const dGum = geodesicFrom((v) => !!isGumOrSulcus[v], 10.0)
  const dOther = geodesicFrom((v) => !isSel[v] && label[v] !== -1, 10.0)

  // Shrunk crown mask: stops `marginGum` short of crown-side gingival sulcus and `marginEnd` short of unselected neighbours
  const inMask = new Uint8Array(nV)
  for (let v = 0; v < nV; v++) {
    if (isSel[v] && dGum[v] >= marginGum && dOther[v] >= marginEnd) inMask[v] = 1
  }

  // Keep only substantial connected components of inMask (drop tiny stray specks)
  const mVis = new Uint8Array(nV)
  for (let v = 0; v < nV; v++) {
    if (!inMask[v] || mVis[v]) continue
    queue.length = 0; queue.push(v); mVis[v] = 1
    for (let head = 0; head < queue.length; head++) {
      const u = queue[head]
      for (let k = adjPtr[u]; k < adjPtr[u + 1]; k++) {
        const w = adjIdx[k]
        if (inMask[w] && !mVis[w]) { mVis[w] = 1; queue.push(w) }
      }
    }
    if (queue.length < 30) for (let i = 0; i < queue.length; i++) inMask[queue[i]] = 0
  }

  // Exact signed geodesic distance `mask[v]` to the boundary of `inMask` (+ inside, - outside)
  const dIn = geodesicFrom((v) => !inMask[v], 8.0)
  const dOut = geodesicFrom((v) => !!inMask[v], 8.0)
  const mask = new Float32Array(nV)
  for (let v = 0; v < nV; v++) mask[v] = inMask[v] ? dIn[v] : -dOut[v]

  // Laplacian-smooth the signed mask field on the mesh so the rim curve (mask == 0) is silky smooth
  const tmpM = new Float32Array(nV)
  for (let it = 0; it < smoothMaskIters; it++) {
    for (let v = 0; v < nV; v++) {
      let sum = 0, wSum = 0
      for (let k = adjPtr[v]; k < adjPtr[v + 1]; k++) {
        const w = 1 / (adjLen[k] + 0.05)
        sum += mask[adjIdx[k]] * w; wSum += w
      }
      tmpM[v] = wSum > 0 ? 0.45 * mask[v] + 0.55 * (sum / wSum) : mask[v]
    }
    mask.set(tmpM)
  }

  // Interdental seam distance `dInter` (distance to edges between two adjacent enabled teeth)
  // and per-tooth border distance `dToothBorder` (peaks in the middle of each tooth's crown face).
  const isSeam = new Uint8Array(nV)
  const isToothEdge = new Uint8Array(nV)
  for (let v = 0; v < nV; v++) {
    if (!inMask[v]) { isToothEdge[v] = 1; continue }
    const lv = label[v]
    for (let k = adjPtr[v]; k < adjPtr[v + 1]; k++) {
      const u = adjIdx[k]
      if (!inMask[u]) { isToothEdge[v] = 1 }
      else if (label[u] !== lv) { isSeam[v] = 1; isToothEdge[v] = 1 }
    }
  }
  const dInter = geodesicFrom((v) => !!isSeam[v], 8.0)
  const dToothBorder = geodesicFrom((v) => !!isToothEdge[v], 8.0)

  // Per-tooth summary report
  const report = slots.map((sb, idx) => {
    let count = 0, zMinT = Infinity, zMaxT = -Infinity, sMinT = Infinity, sMaxT = -Infinity
    for (let v = 0; v < nV; v++) {
      if (label[v] === sb.slot) {
        count++
        const z = P[v * 3 + 2]
        if (z < zMinT) zMinT = z
        if (z > zMaxT) zMaxT = z
        if (vS[v] < sMinT) sMinT = vS[v]
        if (vS[v] > sMaxT) sMaxT = vS[v]
      }
    }
    return {
      tooth: sb.label,
      enabled: !!enabled[sb.slot],
      matched: slotToIsland[idx] !== -1,
      verts: count,
      widthMm: count ? +(sMaxT - sMinT).toFixed(1) : 0,
      heightMm: count ? +(zMaxT - zMinT).toFixed(1) : 0,
    }
  })

  return {
    label, mask, isSel, inMask, sulcus, engaged, unmatchedSlots, report, islandsCount: islands.length,
    // Extra fields exposed for jewellery styles, connections, and dome shaping:
    dGum, dOther, dInter, dToothBorder, dBarrier, vS, vSigned, zCrest, vBin, guide,
  }
}

