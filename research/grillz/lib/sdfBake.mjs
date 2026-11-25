// Guaranteed-manifold, zero-self-intersection outer solid baker via sparse narrow-band
// Signed Distance Field (SDF) + Kuhn Marching Tetrahedra + Taubin surface smoothing.
//
// Supports:
//  - `shrink` (0..1): smoothly blends the outer wall reference surface between the raw tooth
//    (shrink=1) and a Taubin-smoothed pillowed surface (shrink=0.65) to remove plaster ripples
//    while NEVER touching the full-resolution `scanM` used for the 0.04 mm interior cut.
//  - Per-vertex `thickVert` (optional): enables `Face Push` pillow domes and `Gap Crease` V-grooves.
//  - `rimRoll`: plump quarter-circle D-profile rim roll (0.65 mm) so rims and Open Face bezels
//    roll smoothly onto bare tooth enamel without thick overhanging shelves.
//  - `fangs` (optional): smooth-unioned parametric fang SDF lobes extending from canine tips.
import * as THREE from 'three'
import { buildScanIndex } from './scanIndex.mjs'
import { angleWeightedNormals } from './repair.mjs'

const smax = (a, b, r) => {
  const h = Math.max(r - Math.abs(a - b), 0)
  return Math.max(a, b) + (h * h) / (4 * r)
}

const smin = (a, b, r) => -smax(-a, -b, r)

// 6 positively-oriented Kuhn tetrahedra of the unit cube (bit0=x, bit1=y, bit2=z)
const KUHN_TETS = [
  [0, 1, 3, 7],
  [0, 5, 1, 7],
  [0, 3, 2, 7],
  [0, 2, 6, 7],
  [0, 4, 5, 7],
  [0, 6, 4, 7],
]
const CUBE_OFFS = [
  [0, 0, 0], [1, 0, 0], [0, 1, 0], [1, 1, 0],
  [0, 0, 1], [1, 0, 1], [0, 1, 1], [1, 1, 1],
]

/**
 * Smooth a copy of the analysis mesh positions for the outer-wall reference (`shrink < 1`),
 * clamping any inward shift relative to the true scan so wall thickness never thins over cusps!
 */
function smoothOuterReference(analysis, shrink) {
  if (shrink >= 0.99) return { positions: analysis.positions, normals: analysis.normals }
  const { positions: P0, normals: N0, indices: I0, nV, adjPtr, adjIdx } = analysis
  const P = Float32Array.from(P0)
  const tmp = new Float32Array(P.length)
  // shrink=0.65 -> ~14 gentle Taubin passes; shrink=0.4 -> ~24 passes
  const iters = Math.round((1 - Math.max(0.1, Math.min(1, shrink))) * 40)
  const step = (lambda) => {
    for (let v = 0; v < nV; v++) {
      const s = adjPtr[v], e = adjPtr[v + 1], deg = e - s
      if (deg === 0) continue
      let ax = 0, ay = 0, az = 0
      for (let k = s; k < e; k++) { const u = adjIdx[k] * 3; ax += P[u]; ay += P[u + 1]; az += P[u + 2] }
      ax /= deg; ay /= deg; az /= deg
      tmp[v * 3] = P[v * 3] + lambda * (ax - P[v * 3])
      tmp[v * 3 + 1] = P[v * 3 + 1] + lambda * (ay - P[v * 3 + 1])
      tmp[v * 3 + 2] = P[v * 3 + 2] + lambda * (az - P[v * 3 + 2])
    }
    P.set(tmp)
  }
  for (let it = 0; it < iters; it++) { step(0.42); step(-0.43) }
  // Prevent smoothing from sinking inward on sharp cusps/incisal edges (keep outward envelope!)
  for (let v = 0; v < nV; v++) {
    const dx = P[v * 3] - P0[v * 3], dy = P[v * 3 + 1] - P0[v * 3 + 1], dz = P[v * 3 + 2] - P0[v * 3 + 2]
    const proj = dx * N0[v * 3] + dy * N0[v * 3 + 1] + dz * N0[v * 3 + 2]
    if (proj < -0.02) {
      const lift = -0.02 - proj
      P[v * 3] += N0[v * 3] * lift
      P[v * 3 + 1] += N0[v * 3 + 1] * lift
      P[v * 3 + 2] += N0[v * 3 + 2] * lift
    }
  }
  const normals = angleWeightedNormals({ positions: P, indices: I0 })
  return { positions: P, normals }
}

/**
 * Build a compact local sub-mesh BVH covering only triangles near the selected crowns (mask > -3.5 mm).
 */
function buildLocalSubmesh(analysis, ref, mask, thickVert, baseThick, maskFloor = -3.5) {
  const { indices: I0, nV } = analysis
  const P0 = ref.positions, N0 = ref.normals
  const vMap = new Int32Array(nV).fill(-1)
  const subP = [], subN = [], subM = [], subT = [], subI = []
  let nv = 0
  for (let i = 0; i < I0.length; i += 3) {
    const a = I0[i], b = I0[i + 1], c = I0[i + 2]
    if (mask[a] < maskFloor && mask[b] < maskFloor && mask[c] < maskFloor) continue
    for (const v of [a, b, c]) {
      if (vMap[v] === -1) {
        vMap[v] = nv++
        subP.push(P0[v * 3], P0[v * 3 + 1], P0[v * 3 + 2])
        subN.push(N0[v * 3], N0[v * 3 + 1], N0[v * 3 + 2])
        subM.push(mask[v])
        subT.push(thickVert ? thickVert[v] : baseThick)
      }
      subI.push(vMap[v])
    }
  }
  const positions = new Float32Array(subP)
  const indices = new Uint32Array(subI)
  const normals = new Float32Array(subN)
  const localMask = new Float32Array(subM)
  const localThick = new Float32Array(subT)
  const index = buildScanIndex({ positions, indices })
  return { positions, normals, mask: localMask, thick: localThick, index }
}

/** Smooth elliptical-cross-section tapered fang lobe SDF (negative inside fang). */
function fangSdf(x, y, z, f) {
  const bx = f.base[0], by = f.base[1], bz = f.base[2]
  const tx = f.tip[0] - bx, ty = f.tip[1] - by, tz = f.tip[2] - bz
  const len2 = tx * tx + ty * ty + tz * tz || 1
  const s = Math.max(0, Math.min(1, ((x - bx) * tx + (y - by) * ty + (z - bz) * tz) / len2))
  // Axis point at parameter s
  const ax = bx + tx * s, ay = by + ty * s, az = bz + tz * s
  const dx = x - ax, dy = y - ay, dz = z - az
  // Project lateral offset onto tooth tangent & outward normal
  const u = dx * f.tang[0] + dy * f.tang[1]
  const r = dx * f.out[0] + dy * f.out[1]
  // Slight convex gothic curve taper (plump near base, crisp point at tip)
  const taper = Math.pow(1 - s, 0.85)
  const rx = f.tipRadius + (f.rxBase - f.tipRadius) * taper
  const ry = f.tipRadius + (f.ryBase - f.tipRadius) * taper
  // Elliptical radial distance scaled to approximate Euclidean mm
  const eNorm = Math.hypot(u / rx, r / ry)
  const rAvg = Math.sqrt(rx * ry)
  const radialD = (eNorm - 1) * rAvg
  // Cap smoothly at tip (s >= 1) and fade smoothly behind base (s <= 0)
  const axLen = Math.sqrt(len2)
  const capTip = ((x - f.tip[0]) * tx + (y - f.tip[1]) * ty + (z - f.tip[2]) * tz) / axLen - f.tipRadius
  const capBase = -((x - bx) * tx + (y - by) * ty + (z - bz) * tz) / axLen
  // Combine radial cone with smooth tip sphere & flat base cutoff
  const coneD = smax(radialD, capBase, 0.4)
  if (s >= 0.999) return Math.hypot(x - f.tip[0], y - f.tip[1], z - f.tip[2]) - f.tipRadius
  return smax(coneD, capTip, 0.45)
}

function createSdfEvaluator(local, {
  thickComp = 0.02,
  bevel = 0.11,
  rimRoll = 0.0,        // if > 0, plump quarter-circle D-profile rim roll over [0..rimRoll] mm
  edgeMinThick = 0.28,  // castable rounded edge thickness at mask=0 when rimRoll > 0
  coreDepth = 2.0,
  zFloor = -14.0,
  fangs = [],
} = {}) {
  const { positions: P, normals: N, mask, thick, index } = local
  const I = index.indices // BVH-reordered index buffer!
  const bvh = index.bvh
  const pt = new THREE.Vector3()
  const hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  const maxQueryDist = Math.max(coreDepth, 2.0) + 1.5

  return function evalSdf(x, y, z) {
    let fVal = maxQueryDist
    if (z >= zFloor - 1.0) {
      pt.set(x, y, z)
      const r = bvh.closestPointToPoint(pt, hit, 0, maxQueryDist)
      if (r) {
        const f = hit.faceIndex * 3
        const ia = I[f], ib = I[f + 1], ic = I[f + 2]
        const ax = P[ia * 3], ay = P[ia * 3 + 1], az = P[ia * 3 + 2]
        const bx = P[ib * 3], by = P[ib * 3 + 1], bz = P[ib * 3 + 2]
        const cx = P[ic * 3], cy = P[ic * 3 + 1], cz = P[ic * 3 + 2]
        const qx = hit.point.x, qy = hit.point.y, qz = hit.point.z

        const v0x = bx - ax, v0y = by - ay, v0z = bz - az
        const v1x = cx - ax, v1y = cy - ay, v1z = cz - az
        const v2x = qx - ax, v2y = qy - ay, v2z = qz - az
        const d00 = v0x * v0x + v0y * v0y + v0z * v0z
        const d01 = v0x * v1x + v0y * v1y + v0z * v1z
        const d11 = v1x * v1x + v1y * v1y + v1z * v1z
        const d20 = v2x * v0x + v2y * v0y + v2z * v0z
        const d21 = v2x * v1x + v2y * v1y + v2z * v1z
        const denom = d00 * d11 - d01 * d01
        let wb = 0, wc = 0, wa = 1
        if (Math.abs(denom) > 1e-12) {
          wb = (d11 * d20 - d01 * d21) / denom
          wc = (d00 * d21 - d01 * d20) / denom
          wb = Math.max(0, Math.min(1, wb))
          wc = Math.max(0, Math.min(1 - wb, wc))
          wa = 1 - wb - wc
        }

        const nx = wa * N[ia * 3] + wb * N[ib * 3] + wc * N[ic * 3]
        const ny = wa * N[ia * 3 + 1] + wb * N[ib * 3 + 1] + wc * N[ic * 3 + 1]
        const nz = wa * N[ia * 3 + 2] + wb * N[ib * 3 + 2] + wc * N[ic * 3 + 2]
        const dotN = (x - qx) * nx + (y - qy) * ny + (z - qz) * nz
        const dS = dotN >= 0 ? hit.distance : -hit.distance

        const m = wa * mask[ia] + wb * mask[ib] + wc * mask[ic]
        let tLoc = wa * thick[ia] + wb * thick[ib] + wc * thick[ic] + thickComp

        // Quarter-circle D-profile rim roll: plump rounded bezel edge (no shelf overhanging gum!)
        if (rimRoll > 0 && m < rimRoll) {
          const u = Math.max(0, Math.min(1, m / rimRoll))
          const arc = Math.sqrt(Math.max(0, 1 - (1 - u) * (1 - u)))
          tLoc = edgeMinThick + (tLoc - edgeMinThick) * arc
        }

        fVal = smax(dS - tLoc, -m, bevel)
        if (coreDepth > 0) {
          const fCore = -coreDepth - dS
          if (fCore > fVal) fVal = fCore
        }
        const fFloor = zFloor - z
        if (fFloor > fVal) fVal = fFloor
      }
    }

    // Smooth-union any parametric Fang lobes
    for (let i = 0; i < fangs.length; i++) {
      const fd = fangSdf(x, y, z, fangs[i])
      fVal = smin(fVal, fd, fangs[i].blend)
    }
    return fVal
  }
}

/**
 * Sparse 2-level narrow-band SDF evaluation + Kuhn Marching Tetrahedra + Taubin smoothing.
 * Returns { positions: Float32Array, indices: Uint32Array, stats }.
 */
export function bakeSdfOuter(analysis, mask, {
  thickness = 0.8,
  thickVert = null,
  shrink = 1.0,
  bevel = 0.11,
  rimRoll = 0.0,
  edgeMinThick = 0.28,
  voxelSize = 0.22,
  coreDepth = 2.0,
  taubinIters = 4,
  fangs = [],
} = {}) {
  const t0 = performance.now()
  const ref = smoothOuterReference(analysis, shrink)
  const P = ref.positions, nV = analysis.nV
  const thickComp = 0.02

  // 1. Tight bounding box around the active crown region (mask > -0.5 mm) + any fangs
  let minX = Infinity, minY = Infinity, minZ = Infinity
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity
  let minRimZ = Infinity
  for (let v = 0; v < nV; v++) {
    if (mask[v] < -0.5) continue
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2]
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (y < minY) minY = y; if (y > maxY) maxY = y
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
    if (mask[v] >= -0.15 && z < minRimZ) minRimZ = z
  }
  for (const fg of fangs) {
    for (const pt of [fg.base, fg.tip]) {
      if (pt[0] - fg.rxBase < minX) minX = pt[0] - fg.rxBase
      if (pt[0] + fg.rxBase > maxX) maxX = pt[0] + fg.rxBase
      if (pt[1] - fg.ryBase < minY) minY = pt[1] - fg.ryBase
      if (pt[1] + fg.ryBase > maxY) maxY = pt[1] + fg.ryBase
      if (pt[2] - 1.5 < minZ) minZ = pt[2] - 1.5
      if (pt[2] + 1.5 > maxZ) maxZ = pt[2] + 1.5
    }
  }
  const pad = thickness + 1.6
  minX -= pad; minY -= pad; minZ -= pad
  maxX += pad; maxY += pad; maxZ += pad
  const zFloor = minRimZ - 1.8

  // Build compact local BVH for faster SDF evaluation
  const local = buildLocalSubmesh(analysis, ref, mask, thickVert, thickness, -3.5)

  // Align grid to blocks of 4 fine voxels (coarse step = 4 * voxelSize)
  const h = voxelSize
  const B = 4
  const bSize = h * B
  const nbx = Math.ceil((maxX - minX) / bSize) + 1
  const nby = Math.ceil((maxY - minY) / bSize) + 1
  const nbz = Math.ceil((maxZ - minZ) / bSize) + 1
  const nx = nbx * B + 1, ny = nby * B + 1, nz = nbz * B + 1

  // 2. Mark candidate coarse blocks within `pad` of any active crown vertex or fang lobe
  const blockActive = new Uint8Array(nbx * nby * nbz)
  const radBlocks = Math.ceil((thickness + 1.2) / bSize)
  const coreBlocks = Math.ceil((coreDepth + 0.4) / bSize)
  const markBox = (x, y, z, rXY, rZ) => {
    const bx = Math.floor((x - minX) / bSize)
    const by = Math.floor((y - minY) / bSize)
    const bz = Math.floor((z - minZ) / bSize)
    const x0 = Math.max(0, bx - rXY), x1 = Math.min(nbx - 1, bx + rXY)
    const y0 = Math.max(0, by - rXY), y1 = Math.min(nby - 1, by + rXY)
    const z0 = Math.max(0, bz - rZ), z1 = Math.min(nbz - 1, bz + rZ)
    for (let k = z0; k <= z1; k++) {
      const ko = k * nby
      for (let j = y0; j <= y1; j++) {
        const jo = (ko + j) * nbx
        for (let i = x0; i <= x1; i++) blockActive[jo + i] = 1
      }
    }
  }
  const rXY = Math.max(radBlocks, Math.min(coreBlocks, 2))
  for (let v = 0; v < nV; v++) {
    if (mask[v] < -0.4) continue
    markBox(P[v * 3], P[v * 3 + 1], P[v * 3 + 2], rXY, radBlocks)
  }
  for (const fg of fangs) {
    const rf = Math.ceil((Math.max(fg.rxBase, fg.ryBase) + 1.2) / bSize)
    for (let step = 0; step <= 6; step++) {
      const u = step / 6
      markBox(
        fg.base[0] + (fg.tip[0] - fg.base[0]) * u,
        fg.base[1] + (fg.tip[1] - fg.base[1]) * u,
        fg.base[2] + (fg.tip[2] - fg.base[2]) * u,
        rf, rf
      )
    }
  }

  const evalSdf = createSdfEvaluator(local, { thickComp, bevel, rimRoll, edgeMinThick, coreDepth, zFloor, fangs })

  // 3. Coarse pass: evaluate SDF at all corners of active 4x4x4 blocks
  const cnx = nbx + 1, cny = nby + 1, cnz = nbz + 1
  const cVal = new Float32Array(cnx * cny * cnz).fill(NaN)
  const cIdx = (i, j, k) => (k * cny + j) * cnx + i
  let coarseQueries = 0
  for (let k = 0; k < nbz; k++) {
    for (let j = 0; j < nby; j++) {
      for (let i = 0; i < nbx; i++) {
        if (!blockActive[(k * nby + j) * nbx + i]) continue
        for (let dk = 0; dk <= 1; dk++) for (let dj = 0; dj <= 1; dj++) for (let di = 0; di <= 1; di++) {
          const ci = cIdx(i + di, j + dj, k + dk)
          if (Number.isNaN(cVal[ci])) {
            cVal[ci] = evalSdf(minX + (i + di) * bSize, minY + (j + dj) * bSize, minZ + (k + dk) * bSize)
            coarseQueries++
          }
        }
      }
    }
  }

  const blockDiag = bSize * Math.sqrt(3) * 1.15
  const surfaceBlocks = []
  for (let k = 0; k < nbz; k++) {
    for (let j = 0; j < nby; j++) {
      for (let i = 0; i < nbx; i++) {
        if (!blockActive[(k * nby + j) * nbx + i]) continue
        let lo = Infinity, hi = -Infinity
        for (let dk = 0; dk <= 1; dk++) for (let dj = 0; dj <= 1; dj++) for (let di = 0; di <= 1; di++) {
          const v = cVal[cIdx(i + di, j + dj, k + dk)]
          if (v < lo) lo = v; if (v > hi) hi = v
        }
        if (lo <= blockDiag && hi >= -blockDiag) surfaceBlocks.push([i, j, k])
      }
    }
  }

  // 4. Fine pass: seed from 2x2x2 sub-blocks near zero crossing, then 6-neighbour flood-expand
  const totalFine = nx * ny * nz
  const fVal = new Float32Array(totalFine).fill(NaN)
  const strideZ = nx * ny
  const fIdx = (i, j, k) => k * strideZ + j * nx + i
  for (let k = 0; k < cnz; k++) for (let j = 0; j < cny; j++) for (let i = 0; i < cnx; i++) {
    const v = cVal[cIdx(i, j, k)]
    if (!Number.isNaN(v)) fVal[fIdx(i * B, j * B, k * B)] = v === 0 ? 1e-7 : v
  }

  const subDiag = (2 * h) * Math.sqrt(3) * 1.15
  let fineQueries = 0
  const getF = (i, j, k) => {
    const idx = fIdx(i, j, k)
    let v = fVal[idx]
    if (Number.isNaN(v)) {
      v = evalSdf(minX + i * h, minY + j * h, minZ + k * h)
      if (v === 0) v = 1e-7
      fVal[idx] = v
      fineQueries++
    }
    return v
  }

  const cnxF = nx - 1, cnyF = ny - 1, cnzF = nz - 1
  const cStrideZ = cnxF * cnyF
  const cubeSeen = new Uint8Array(cnxF * cnyF * cnzF)
  const cubeQueue = []

  const enqueueCube = (ci, cj, ck) => {
    if (ci < 0 || cj < 0 || ck < 0 || ci >= cnxF || cj >= cnyF || ck >= cnzF) return
    const id = ck * cStrideZ + cj * cnxF + ci
    if (cubeSeen[id]) return
    cubeSeen[id] = 1
    cubeQueue.push(ci, cj, ck)
  }

  for (const [bi, bj, bk] of surfaceBlocks) {
    const iBase = bi * B, jBase = bj * B, kBase = bk * B
    for (let sk = 0; sk < B; sk += 2) {
      for (let sj = 0; sj < B; sj += 2) {
        for (let si = 0; si < B; si += 2) {
          const i0 = iBase + si, j0 = jBase + sj, k0 = kBase + sk
          let lo = Infinity, hi = -Infinity
          for (let dk = 0; dk <= 2; dk += 2) for (let dj = 0; dj <= 2; dj += 2) for (let di = 0; di <= 2; di += 2) {
            const v = getF(i0 + di, j0 + dj, k0 + dk)
            if (v < lo) lo = v; if (v > hi) hi = v
          }
          if (lo <= subDiag && hi >= -subDiag) {
            for (let dk = 0; dk < 2; dk++) for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
              enqueueCube(i0 + di, j0 + dj, k0 + dk)
            }
          }
        }
      }
    }
  }

  const surfaceCubes = []
  for (let head = 0; head < cubeQueue.length; head += 3) {
    const ci = cubeQueue[head], cj = cubeQueue[head + 1], ck = cubeQueue[head + 2]
    let hasNeg = false, hasPos = false
    for (let c = 0; c < 8; c++) {
      const o = CUBE_OFFS[c]
      const val = getF(ci + o[0], cj + o[1], ck + o[2])
      if (val < 0) hasNeg = true; else hasPos = true
    }
    if (hasNeg && hasPos) {
      surfaceCubes.push(ci, cj, ck)
      enqueueCube(ci - 1, cj, ck); enqueueCube(ci + 1, cj, ck)
      enqueueCube(ci, cj - 1, ck); enqueueCube(ci, cj + 1, ck)
      enqueueCube(ci, cj, ck - 1); enqueueCube(ci, cj, ck + 1)
    }
  }

  const evalMs = Math.round(performance.now() - t0)

  // 5. Extract exact watertight 2-manifold isosurface via Kuhn Marching Tetrahedra
  const tExtract = performance.now()
  const edgeVert = new Map()
  const outP = []
  const outI = []

  const getEdgeVert = (idxA, idxB, ax, ay, az, bx, by, bz, fa, fb) => {
    const lo = idxA < idxB ? idxA : idxB, hi = idxA < idxB ? idxB : idxA
    const key = lo * totalFine + hi
    let vid = edgeVert.get(key)
    if (vid !== undefined) return vid
    const t = Math.max(1e-4, Math.min(1 - 1e-4, fa / (fa - fb)))
    vid = outP.length / 3
    outP.push(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t)
    edgeVert.set(key, vid)
    return vid
  }

  const emitTri = (v0, v1, v2, ox, oy, oz) => {
    const p0x = outP[v0 * 3], p0y = outP[v0 * 3 + 1], p0z = outP[v0 * 3 + 2]
    const ux = outP[v1 * 3] - p0x, uy = outP[v1 * 3 + 1] - p0y, uz = outP[v1 * 3 + 2] - p0z
    const vx = outP[v2 * 3] - p0x, vy = outP[v2 * 3 + 1] - p0y, vz = outP[v2 * 3 + 2] - p0z
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
    if (nx * (ox - p0x) + ny * (oy - p0y) + nz * (oz - p0z) >= 0) outI.push(v0, v1, v2)
    else outI.push(v0, v2, v1)
  }

  const cv = new Float64Array(8)
  const ciArr = new Int32Array(8)
  const cxArr = new Float64Array(8), cyArr = new Float64Array(8), czArr = new Float64Array(8)

  for (let sc = 0; sc < surfaceCubes.length; sc += 3) {
    const ci = surfaceCubes[sc], cj = surfaceCubes[sc + 1], ck = surfaceCubes[sc + 2]
    for (let c = 0; c < 8; c++) {
      const o = CUBE_OFFS[c]
      const gi = ci + o[0], gj = cj + o[1], gk = ck + o[2]
      const id = fIdx(gi, gj, gk)
      cv[c] = fVal[id]; ciArr[c] = id
      cxArr[c] = minX + gi * h; cyArr[c] = minY + gj * h; czArr[c] = minZ + gk * h
    }

    for (let t = 0; t < 6; t++) {
      const tet = KUHN_TETS[t]
      const neg = [], pos = []
      for (let m = 0; m < 4; m++) {
        const c = tet[m]
        if (cv[c] < 0) neg.push(c); else pos.push(c)
      }
      if (neg.length === 0 || pos.length === 0) continue
      const ev = (a, b) => getEdgeVert(ciArr[a], ciArr[b], cxArr[a], cyArr[a], czArr[a], cxArr[b], cyArr[b], czArr[b], cv[a], cv[b])
      if (neg.length === 1) {
        const a = neg[0], [b, c, d] = pos
        emitTri(ev(a, b), ev(a, c), ev(a, d), cxArr[b], cyArr[b], czArr[b])
      } else if (pos.length === 1) {
        const a = pos[0], [b, c, d] = neg
        emitTri(ev(a, b), ev(a, c), ev(a, d), cxArr[a], cyArr[a], czArr[a])
      } else {
        const [a, b] = neg, [c, d] = pos
        const ac = ev(a, c), ad = ev(a, d), bc = ev(b, c), bd = ev(b, d)
        emitTri(ac, ad, bd, cxArr[c], cyArr[c], czArr[c])
        emitTri(ac, bd, bc, cxArr[c], cyArr[c], czArr[c])
      }
    }
  }

  let positions = new Float32Array(outP)
  const indices = new Uint32Array(outI)

  // 6. Volume-preserving Taubin smoothing (removes tetrahedral grid ripples -> mirror-chrome finish)
  if (taubinIters > 0 && positions.length > 0) {
    const nOutV = positions.length / 3
    const adj = Array.from({ length: nOutV }, () => new Set())
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2]
      adj[a].add(b); adj[a].add(c); adj[b].add(a); adj[b].add(c); adj[c].add(a); adj[c].add(b)
    }
    const ptr = new Uint32Array(nOutV + 1)
    for (let v = 0; v < nOutV; v++) ptr[v + 1] = ptr[v] + adj[v].size
    const nbr = new Uint32Array(ptr[nOutV])
    for (let v = 0; v < nOutV; v++) { let k = ptr[v]; for (const u of adj[v]) nbr[k++] = u }

    const tmp = new Float32Array(positions.length)
    const stepSmooth = (lambda) => {
      for (let v = 0; v < nOutV; v++) {
        const s = ptr[v], e = ptr[v + 1], deg = e - s
        if (deg === 0) continue
        let ax = 0, ay = 0, az = 0
        for (let k = s; k < e; k++) { const u = nbr[k] * 3; ax += positions[u]; ay += positions[u + 1]; az += positions[u + 2] }
        ax /= deg; ay /= deg; az /= deg
        tmp[v * 3] = positions[v * 3] + lambda * (ax - positions[v * 3])
        tmp[v * 3 + 1] = positions[v * 3 + 1] + lambda * (ay - positions[v * 3 + 1])
        tmp[v * 3 + 2] = positions[v * 3 + 2] + lambda * (az - positions[v * 3 + 2])
      }
      positions.set(tmp)
    }
    for (let it = 0; it < taubinIters; it++) {
      stepSmooth(0.40)
      stepSmooth(-0.42)
    }
  }

  const extractMs = Math.round(performance.now() - tExtract)
  return {
    positions,
    indices,
    stats: {
      coarseQueries,
      fineQueries,
      totalQueries: coarseQueries + fineQueries,
      evalMs,
      extractMs,
      totalMs: Math.round(performance.now() - t0),
      verts: positions.length / 3,
      tris: indices.length / 3,
    },
  }
}
