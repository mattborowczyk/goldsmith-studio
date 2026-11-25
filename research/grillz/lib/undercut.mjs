// Crown-Only Scan Crop + Skirt Closure (Part 3 Step 6) &
// Insertion-Axis Heightfield Undercut Blockout (Part 3 Step 5)
//
// Browser/WASM-compatible pure JS + Manifold triangulate (no native dependencies).
import { repairForBoolean } from './repair.mjs'

/**
 * Crop a raw placed scan to the crowns + upper gingiva strip (`z >= zTop - keepDepth`),
 * compact its vertices, and close the open base with `repairForBoolean`'s straight vertical
 * skirt + triangulated bottom cap.
 *
 * Open intraoral scans and closed plaster models then share ONE fast, low-memory path!
 */
export function cropScanToCrowns(scanMesh, triangulate, { keepDepth = 15.0, skirtDrop = 4.0, log = () => {} } = {}) {
  const P0 = scanMesh.positions, I0 = scanMesh.indices, nV0 = P0.length / 3
  // Find crown crest Z (99.5th percentile avoids single stray outlier spikes)
  const zs = new Float32Array(nV0)
  for (let v = 0; v < nV0; v++) zs[v] = P0[v * 3 + 2]
  zs.sort()
  const zTop = zs[Math.floor(0.995 * (nV0 - 1))]
  const zMinRaw = zs[0]
  const zCrop = zTop - keepDepth

  // Keep triangles strictly above zCrop (if scan is already shallow/open, keeps all of it)
  let meshToClose
  if (zMinRaw < zCrop - 0.5) {
    const vMap = new Int32Array(nV0).fill(-1)
    const outP = [], outI = []
    let nv = 0
    for (let t = 0; t < I0.length; t += 3) {
      const a = I0[t], b = I0[t + 1], c = I0[t + 2]
      if (P0[a * 3 + 2] > zCrop && P0[b * 3 + 2] > zCrop && P0[c * 3 + 2] > zCrop) {
        for (const v of [a, b, c]) {
          if (vMap[v] === -1) { vMap[v] = nv++; outP.push(P0[v * 3], P0[v * 3 + 1], P0[v * 3 + 2]) }
          outI.push(vMap[v])
        }
      }
    }
    meshToClose = { positions: new Float32Array(outP), indices: new Uint32Array(outI) }
  } else {
    meshToClose = scanMesh
  }

  const skirtZ = Math.min(zCrop, zMinRaw) - skirtDrop
  const closed = repairForBoolean(meshToClose, { log, skirt: { z: skirtZ, triangulate, minEdges: 60 } })
  return {
    mesh: closed,
    zTop,
    zCrop,
    skirtZ,
    origTris: I0.length / 3,
    croppedTris: closed.indices.length / 3,
  }
}

/**
 * Build a closed watertight 2-manifold Undercut Blockout Prism along insertion axis `+Z`:
 *  1. Rasterize `scanMesh` triangles onto a 2D heightfield `H(x, y) = max Z` over `bbox`
 *     (exact scanline barycentric Z evaluation — fast in pure JS, zero raycasting!).
 *  2. Erode `H` laterally by `retention` (mm, e.g. 0.08 mm) with a circular disk kernel so the
 *     rigid grillz retains `retention` mm of gentle snap-fit undercut while blocking deep undercuts.
 *  3. Extrude the eroded heightfield down to `zFloor` into a closed watertight triangle mesh
 *     ready for `Manifold.union(scanM, blockoutM)`.
 */
export function buildUndercutBlockout(scanMesh, bbox, {
  cellSize = 0.06,      // grid resolution (mm)
  retention = 0.08,     // allowed horizontal undercut for snap retention (mm)
  zInset = 0.02,        // slight -Z inset so non-undercut crown faces stay owned by scanM
  padXY = 1.5,          // extra XY margin around grillz bbox (mm)
  zFloor = null,        // bottom plane Z (default: bbox.zMin - 4.0)
} = {}) {
  const t0 = performance.now()
  const x0 = bbox.xMin - padXY, x1 = bbox.xMax + padXY
  const y0 = bbox.yMin - padXY, y1 = bbox.yMax + padXY
  const nx = Math.max(8, Math.ceil((x1 - x0) / cellSize) + 1)
  const ny = Math.max(8, Math.ceil((y1 - y0) / cellSize) + 1)
  const floorZ = zFloor !== null ? zFloor : bbox.zMin - 4.0

  const H = new Float32Array(nx * ny).fill(floorZ)
  const P = scanMesh.positions, I = scanMesh.indices
  const invCell = 1 / cellSize

  // 1. Exact barycentric scanline rasterization of all triangles overlapping [x0, x1] x [y0, y1]
  for (let t = 0; t < I.length; t += 3) {
    const ia = I[t] * 3, ib = I[t + 1] * 3, ic = I[t + 2] * 3
    const ax = P[ia], ay = P[ia + 1], az = P[ia + 2]
    const bx = P[ib], by = P[ib + 1], bz = P[ib + 2]
    const cx = P[ic], cy = P[ic + 1], cz = P[ic + 2]

    const minX = Math.min(ax, bx, cx), maxX = Math.max(ax, bx, cx)
    if (maxX < x0 || minX > x1) continue
    const minY = Math.min(ay, by, cy), maxY = Math.max(ay, by, cy)
    if (maxY < y0 || minY > y1) continue

    const det = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
    if (Math.abs(det) < 1e-10) continue
    const invDet = 1 / det

    const i0 = Math.max(0, Math.floor((minX - x0) * invCell))
    const i1 = Math.min(nx - 1, Math.ceil((maxX - x0) * invCell))
    const j0 = Math.max(0, Math.floor((minY - y0) * invCell))
    const j1 = Math.min(ny - 1, Math.ceil((maxY - y0) * invCell))

    for (let j = j0; j <= j1; j++) {
      const py = y0 + j * cellSize
      const row = j * nx
      for (let i = i0; i <= i1; i++) {
        const px = x0 + i * cellSize
        const w1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) * invDet
        if (w1 < -1e-4) continue
        const w2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) * invDet
        if (w2 < -1e-4) continue
        const w3 = 1 - w1 - w2
        if (w3 < -1e-4) continue
        const z = w1 * az + w2 * bz + w3 * cz
        if (z > H[row + i]) H[row + i] = z
      }
    }
  }

  // 2. Lateral circular morphological erosion by `retention` mm
  const HE = new Float32Array(nx * ny)
  const rad = Math.max(0, Math.round(retention / cellSize))
  if (rad > 0) {
    const offsets = []
    const r2 = (retention / cellSize + 0.25) ** 2
    for (let dy = -rad; dy <= rad; dy++) {
      for (let dx = -rad; dx <= rad; dx++) {
        if (dx * dx + dy * dy <= r2) offsets.push([dx, dy])
      }
    }
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        let minZ = H[j * nx + i]
        for (let k = 0; k < offsets.length; k++) {
          const ni = i + offsets[k][0], nj = j + offsets[k][1]
          if (ni < 0 || ni >= nx || nj < 0 || nj >= ny) { minZ = floorZ; break }
          const v = H[nj * nx + ni]
          if (v < minZ) minZ = v
        }
        HE[j * nx + i] = Math.max(floorZ + 0.05, minZ - zInset)
      }
    }
  } else {
    for (let k = 0; k < H.length; k++) HE[k] = Math.max(floorZ + 0.05, H[k] - zInset)
  }

  // Clamp outer 1-cell border to floorZ + 0.05 so prism walls are always strictly positive height
  const nTop = nx * ny
  // Build closed 2-manifold mesh:
  //   - Top grid: indices [0 .. nx*ny - 1]
  //   - Perimeter bottom ring: 2*(nx - 1) + 2*(ny - 1) vertices in CCW order around bottom
  //   - Single bottom center vertex at (xMid, yMid, floorZ)
  const perimTop = []
  for (let i = 0; i < nx - 1; i++) perimTop.push(i)                                // bottom edge y=0 (x increasing)
  for (let j = 0; j < ny - 1; j++) perimTop.push(j * nx + (nx - 1))                // right edge x=nx-1 (y increasing)
  for (let i = nx - 1; i > 0; i--) perimTop.push((ny - 1) * nx + i)                // top edge y=ny-1 (x decreasing)
  for (let j = ny - 1; j > 0; j--) perimTop.push(j * nx)                           // left edge x=0 (y decreasing)

  const nPerim = perimTop.length
  const totalV = nTop + nPerim + 1
  const outP = new Float32Array(totalV * 3)

  for (let j = 0; j < ny; j++) {
    const py = y0 + j * cellSize
    for (let i = 0; i < nx; i++) {
      const idx = j * nx + i
      outP[idx * 3] = x0 + i * cellSize
      outP[idx * 3 + 1] = py
      outP[idx * 3 + 2] = HE[idx]
    }
  }
  for (let k = 0; k < nPerim; k++) {
    const tv = perimTop[k]
    const bv = nTop + k
    outP[bv * 3] = outP[tv * 3]
    outP[bv * 3 + 1] = outP[tv * 3 + 1]
    outP[bv * 3 + 2] = floorZ
  }
  const botCenter = nTop + nPerim
  outP[botCenter * 3] = 0.5 * (x0 + x1)
  outP[botCenter * 3 + 1] = 0.5 * (y0 + y1)
  outP[botCenter * 3 + 2] = floorZ

  const nTopTris = (nx - 1) * (ny - 1) * 2
  const nSideTris = nPerim * 2
  const nBotTris = nPerim
  const outI = new Uint32Array((nTopTris + nSideTris + nBotTris) * 3)
  let ptr = 0

  // Top surface (CCW looking from +Z -> outward normal +Z)
  for (let j = 0; j < ny - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      const v00 = j * nx + i, v10 = v00 + 1, v01 = v00 + nx, v11 = v01 + 1
      outI[ptr++] = v00; outI[ptr++] = v10; outI[ptr++] = v11
      outI[ptr++] = v00; outI[ptr++] = v11; outI[ptr++] = v01
    }
  }
  // Outer vertical walls (match top perimeter edge direction reversed -> outward normal!)
  for (let k = 0; k < nPerim; k++) {
    const kn = (k + 1) % nPerim
    const t0v = perimTop[k], t1v = perimTop[kn]
    const b0v = nTop + k, b1v = nTop + kn
    // Top grid traverses perimeter CCW (t0v -> t1v), so side quad runs t1v -> t0v -> b0v -> b1v
    outI[ptr++] = t1v; outI[ptr++] = t0v; outI[ptr++] = b0v
    outI[ptr++] = t1v; outI[ptr++] = b0v; outI[ptr++] = b1v
  }
  // Bottom cap (CW looking from +Z -> outward normal -Z)
  for (let k = 0; k < nPerim; k++) {
    const kn = (k + 1) % nPerim
    const b0v = nTop + k, b1v = nTop + kn
    outI[ptr++] = botCenter; outI[ptr++] = b1v; outI[ptr++] = b0v
  }

  return {
    positions: outP,
    indices: outI,
    grid: { nx, ny, cellSize, retention },
    ms: Math.round(performance.now() - t0),
  }
}

