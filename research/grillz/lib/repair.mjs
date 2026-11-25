// Minimal scan clean-up so a boolean library that insists on a closed, oriented surface accepts it:
// keep the largest piece, delete triangles around bad edges, close the holes that leaves (and any
// hole the scan already had) with a fan. Linear time, typed-array hash, fine for 4M triangles.

function edgeCensus(I, nT, alive) {
  let cap = 1; while (cap < nT * 3) cap <<= 1 // <= 0.75 load: one entry per undirected edge (~1.5 nT)
  const mask = cap - 1
  const ka = new Int32Array(cap).fill(-1), kb = new Int32Array(cap), cnt = new Uint8Array(cap), dir = new Int8Array(cap)
  const slotOf = new Int32Array(nT * 3)
  for (let t = 0; t < nT; t++) {
    if (!alive[t]) continue
    for (let k = 0; k < 3; k++) {
      const u = I[t * 3 + k], v = I[t * 3 + (k + 1) % 3], a = u < v ? u : v, b = u < v ? v : u
      let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663)) & mask
      while (ka[h] !== -1 && (ka[h] !== a || kb[h] !== b)) h = (h + 1) & mask
      ka[h] = a; kb[h] = b; if (cnt[h] < 255) cnt[h]++; dir[h] += u < v ? 1 : -1
      slotOf[t * 3 + k] = h
    }
  }
  return { cnt, dir, slotOf }
}

export function repairForBoolean(mesh, { log = () => {}, skirt = null } = {}) {
  const bigLoops = []
  const I = mesh.indices, P = mesh.positions, nT = I.length / 3, nV = P.length / 3
  const alive = new Uint8Array(nT).fill(1)
  let degenerate = 0
  for (let t = 0; t < nT; t++) if (I[t * 3] === I[t * 3 + 1] || I[t * 3 + 1] === I[t * 3 + 2] || I[t * 3] === I[t * 3 + 2]) { alive[t] = 0; degenerate++ }

  // largest connected piece (by shared vertices)
  const parent = new Int32Array(nV); for (let i = 0; i < nV; i++) parent[i] = i
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] } return x }
  for (let t = 0; t < nT; t++) if (alive[t]) { const a = find(I[t * 3]); const b = find(I[t * 3 + 1]); if (a !== b) parent[b] = a; const c = find(I[t * 3 + 2]), a2 = find(a); if (a2 !== c) parent[c] = a2 }
  const size = new Map(); for (let t = 0; t < nT; t++) if (alive[t]) { const r = find(I[t * 3]); size.set(r, (size.get(r) || 0) + 1) }
  let big = -1, bigN = 0; for (const [r, n] of size) if (n > bigN) { big = r; bigN = n }
  let stray = 0; for (let t = 0; t < nT; t++) if (alive[t] && find(I[t * 3]) !== big) { alive[t] = 0; stray++ }

  // delete triangles on edges shared by 3+ triangles or by 2 triangles facing opposite ways
  let removed = 0
  for (let pass = 0; pass < 3; pass++) {
    const { cnt, dir, slotOf } = edgeCensus(I, nT, alive)
    let n = 0
    for (let t = 0; t < nT; t++) {
      if (!alive[t]) continue
      for (let k = 0; k < 3; k++) { const h = slotOf[t * 3 + k]; if (cnt[h] > 2 || (cnt[h] === 2 && dir[h] !== 0)) { alive[t] = 0; n++; break } }
    }
    removed += n
    if (n === 0) break
  }

  // collect open edges (as directed half-edges of the hole, i.e. reversed) and close each loop with a fan
  const { cnt, slotOf } = edgeCensus(I, nT, alive)
  const next = new Map()
  for (let t = 0; t < nT; t++) {
    if (!alive[t]) continue
    for (let k = 0; k < 3; k++) if (cnt[slotOf[t * 3 + k]] === 1) {
      const u = I[t * 3 + k], v = I[t * 3 + (k + 1) % 3] // the fill triangle must run v -> u
      const l = next.get(v); if (l) l.push(u); else next.set(v, [u])
    }
  }
  const extraP = [], extraI = [], loops = []
  let newV = nV
  while (next.size) {
    const start = next.keys().next().value
    const loop = [start]; let cur = start
    for (;;) {
      const l = next.get(cur); if (!l) break
      const nx = l.pop(); if (!l.length) next.delete(cur)
      if (nx === start) break
      loop.push(nx); cur = nx
      if (loop.length > 5e6) throw new Error('hole tracing ran away')
    }
    if (loop.length < 3) continue
    if (skirt && loop.length > (skirt.minEdges ?? 60)) { bigLoops.push(loop); continue }
    const c = [0, 0, 0]; for (const v of loop) { c[0] += P[v * 3]; c[1] += P[v * 3 + 1]; c[2] += P[v * 3 + 2] }
    extraP.push(c[0] / loop.length, c[1] / loop.length, c[2] / loop.length)
    for (let i = 0; i < loop.length; i++) extraI.push(loop[i], loop[(i + 1) % loop.length], newV)
    loops.push(loop.length); newV++
  }
  // Large openings (the open base of an intraoral scan): drop a wall straight down from the edge to a
  // plane and close the plane with a triangulated polygon. Nested loops become holes automatically
  // because they run the opposite way round.
  if (bigLoops.length) {
    const rings = bigLoops.map((loop) => {
      const ring = []
      for (const v of loop) { ring.push(newV++); extraP.push(P[v * 3], P[v * 3 + 1], skirt.z) }
      for (let i = 0; i < loop.length; i++) {
        const j = (i + 1) % loop.length
        extraI.push(loop[i], loop[j], ring[j], loop[i], ring[j], ring[i])
      }
      return ring
    })
    const xy = (v) => [extraP[(v - nV) * 3], extraP[(v - nV) * 3 + 1]]
    let area = 0
    for (const ring of rings) for (let i = 0; i < ring.length; i++) { const a = xy(ring[i]), b = xy(ring[(i + 1) % ring.length]); area += a[0] * b[1] - b[0] * a[1] }
    const flip = area < 0
    const polys = rings.map((ring) => (flip ? [...ring].reverse() : ring))
    const flat = polys.flat()
    const tris = skirt.triangulate(polys.map((r) => r.map(xy)), 1e-4)
    for (const t of tris) { if (flip) extraI.push(flat[t[0]], flat[t[2]], flat[t[1]]); else extraI.push(flat[t[0]], flat[t[1]], flat[t[2]]) }
    loops.push(...bigLoops.map((l) => l.length))
  }
  // compact
  const keep = []; for (let t = 0; t < nT; t++) if (alive[t]) keep.push(t)
  const outI = new Uint32Array(keep.length * 3 + extraI.length)
  keep.forEach((t, i) => { outI[i * 3] = I[t * 3]; outI[i * 3 + 1] = I[t * 3 + 1]; outI[i * 3 + 2] = I[t * 3 + 2] })
  outI.set(extraI, keep.length * 3)
  const outP = new Float32Array(newV * 3); outP.set(P); outP.set(extraP, nV * 3)
  const report = { degenerate, strayTriangles: stray, badEdgeTriangles: removed, holesFilled: loops.length, largestHoleEdges: Math.max(0, ...loops), closedWithWall: bigLoops.length }
  log(report)
  return { positions: outP, indices: outI, report }
}

/** Angle-weighted vertex normals (Float32Array). */
export function angleWeightedNormals(mesh) {
  const { positions: P, indices: I } = mesh
  const N = new Float32Array(P.length)
  for (let t = 0; t < I.length; t += 3) {
    const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3
    const e = [[P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]], [P[c] - P[b], P[c + 1] - P[b + 1], P[c + 2] - P[b + 2]], [P[a] - P[c], P[a + 1] - P[c + 1], P[a + 2] - P[c + 2]]]
    let nx = e[0][1] * -e[2][2] - e[0][2] * -e[2][1], ny = e[0][2] * -e[2][0] - e[0][0] * -e[2][2], nz = e[0][0] * -e[2][1] - e[0][1] * -e[2][0]
    const nl = Math.hypot(nx, ny, nz); if (nl < 1e-20) continue
    nx /= nl; ny /= nl; nz /= nl
    const L = e.map((v) => Math.hypot(v[0], v[1], v[2]) || 1)
    const corner = [a, b, c]
    for (let k = 0; k < 3; k++) {
      const u = e[k], w = e[(k + 2) % 3] // edge leaving corner k, edge arriving at corner k
      const cs = -(u[0] * w[0] + u[1] * w[1] + u[2] * w[2]) / (L[k] * L[(k + 2) % 3])
      const ang = Math.acos(Math.max(-1, Math.min(1, cs)))
      N[corner[k]] += nx * ang; N[corner[k] + 1] += ny * ang; N[corner[k] + 2] += nz * ang
    }
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l }
  return N
}

/** Grow (or shrink) a surface by moving every vertex along its normal. Cheap; valid for offsets far below feature size. */
export function offsetAlongNormals(mesh, distance) {
  const N = angleWeightedNormals(mesh), P = mesh.positions, out = new Float32Array(P.length)
  for (let i = 0; i < P.length; i++) out[i] = P[i] + N[i] * distance
  return { positions: out, indices: mesh.indices }
}
