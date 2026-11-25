// Mesh readers/writers and basic topology statistics for the research experiments.
// Plain Node, no dependencies. Meshes are { positions: Float32Array, indices: Uint32Array }.
import fs from 'node:fs'

/** Weld a triangle soup (9 floats per triangle) into an indexed mesh by exact position. */
export function weldSoup(soup) {
  const nCorners = soup.length / 3
  const bits = new Int32Array(soup.buffer, soup.byteOffset, soup.length)
  let cap = 1
  while (cap < nCorners) cap <<= 1 // load factor <= 0.5 once unique verts are ~1/6 of corners
  const mask = cap - 1
  const table = new Int32Array(cap).fill(-1)
  const indices = new Uint32Array(nCorners)
  const positions = new Float32Array(soup.length / 2) // generous; trimmed below
  let nVerts = 0
  for (let c = 0; c < nCorners; c++) {
    const a = bits[c * 3], b = bits[c * 3 + 1], d = bits[c * 3 + 2]
    let h = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(d, 83492791)) & mask
    for (;;) {
      const v = table[h]
      if (v === -1) {
        if (nVerts * 3 + 3 > positions.length) throw new Error('weld buffer too small')
        table[h] = nVerts
        positions[nVerts * 3] = soup[c * 3]
        positions[nVerts * 3 + 1] = soup[c * 3 + 1]
        positions[nVerts * 3 + 2] = soup[c * 3 + 2]
        indices[c] = nVerts++
        break
      }
      const pb = new Int32Array(positions.buffer, v * 12, 3)
      if (pb[0] === a && pb[1] === b && pb[2] === d) { indices[c] = v; break }
      h = (h + 1) & mask
    }
  }
  return { positions: positions.slice(0, nVerts * 3), indices }
}

export function loadStl(path) {
  const buf = fs.readFileSync(path)
  const nTris = buf.readUInt32LE(80)
  if (buf.length !== 84 + nTris * 50) throw new Error(`${path}: not a binary STL`)
  const soup = new Float32Array(nTris * 9)
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  let o = 84
  for (let t = 0; t < nTris; t++, o += 50) {
    for (let k = 0; k < 9; k++) soup[t * 9 + k] = dv.getFloat32(o + 12 + k * 4, true)
  }
  return weldSoup(soup)
}

export function loadPly(path) {
  const buf = fs.readFileSync(path)
  const headEnd = buf.indexOf('end_header\n') + 'end_header\n'.length
  const header = buf.toString('latin1', 0, headEnd).split('\n')
  if (!header.some((l) => l.startsWith('format binary_little_endian'))) throw new Error('PLY: only binary LE')
  let nV = 0, nF = 0, section = '', vStride = 0
  const sizes = { float: 4, float32: 4, uchar: 1, uint8: 1, int: 4, uint: 4, double: 8, short: 2, ushort: 2 }
  for (const l of header) {
    const p = l.trim().split(/\s+/)
    if (p[0] === 'element') { section = p[1]; if (section === 'vertex') nV = +p[2]; else if (section === 'face') nF = +p[2] }
    else if (p[0] === 'property' && section === 'vertex') vStride += sizes[p[1]]
  }
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  const positions = new Float32Array(nV * 3)
  let o = headEnd
  for (let v = 0; v < nV; v++, o += vStride) {
    positions[v * 3] = dv.getFloat32(o, true)
    positions[v * 3 + 1] = dv.getFloat32(o + 4, true)
    positions[v * 3 + 2] = dv.getFloat32(o + 8, true)
  }
  const indices = new Uint32Array(nF * 3)
  for (let f = 0; f < nF; f++) {
    const n = dv.getUint8(o); o += 1
    if (n !== 3) throw new Error('PLY: non-triangle face')
    indices[f * 3] = dv.getInt32(o, true)
    indices[f * 3 + 1] = dv.getInt32(o + 4, true)
    indices[f * 3 + 2] = dv.getInt32(o + 8, true)
    o += 12
  }
  return { positions, indices }
}

export function loadMesh(path) {
  return path.toLowerCase().endsWith('.ply') ? loadPly(path) : loadStl(path)
}

export function writeStl(path, mesh) {
  const { positions: P, indices: I } = mesh
  const nT = I.length / 3
  const buf = Buffer.alloc(84 + nT * 50)
  buf.writeUInt32LE(nT, 80)
  let o = 84
  for (let t = 0; t < nT; t++, o += 50) {
    for (let k = 0; k < 3; k++) {
      const v = I[t * 3 + k] * 3
      buf.writeFloatLE(P[v], o + 12 + k * 12)
      buf.writeFloatLE(P[v + 1], o + 16 + k * 12)
      buf.writeFloatLE(P[v + 2], o + 20 + k * 12)
    }
  }
  fs.writeFileSync(path, buf)
}

export function bbox(P) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < P.length; i += 3) for (let k = 0; k < 3; k++) {
    const x = P[i + k]; if (x < min[k]) min[k] = x; if (x > max[k]) max[k] = x
  }
  return { min, max, size: max.map((m, k) => m - min[k]) }
}

/** Edge census: boundary / manifold / non-manifold edge counts, boundary loops, components. */
export function topology(mesh) {
  const { positions: P, indices: I } = mesh
  const nV = P.length / 3, nT = I.length / 3
  const keys = new Float64Array(nT * 3)
  for (let t = 0; t < nT; t++) for (let k = 0; k < 3; k++) {
    const a = I[t * 3 + k], b = I[t * 3 + (k + 1) % 3]
    keys[t * 3 + k] = a < b ? a * nV + b : b * nV + a
  }
  keys.sort()
  let boundary = 0, manifold = 0, nonManifold = 0
  const bNext = new Map()
  for (let i = 0; i < keys.length;) {
    let j = i + 1
    while (j < keys.length && keys[j] === keys[i]) j++
    const n = j - i
    if (n === 1) { boundary++; const a = Math.floor(keys[i] / nV), b = keys[i] - a * nV; pushAdj(bNext, a, b); pushAdj(bNext, b, a) }
    else if (n === 2) manifold++
    else nonManifold++
    i = j
  }
  // boundary loops: connected components of the boundary-edge graph
  const seen = new Set(); let loops = 0; const loopSizes = []
  for (const start of bNext.keys()) {
    if (seen.has(start)) continue
    loops++; let size = 0; const stack = [start]; seen.add(start)
    while (stack.length) { const v = stack.pop(); size++; for (const w of bNext.get(v)) if (!seen.has(w)) { seen.add(w); stack.push(w) } }
    loopSizes.push(size)
  }
  loopSizes.sort((a, b) => b - a)
  // components via union-find over triangles' vertices
  const parent = new Int32Array(nV); for (let i = 0; i < nV; i++) parent[i] = i
  const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x] } return x }
  for (let t = 0; t < nT; t++) {
    const a = find(I[t * 3]), b = find(I[t * 3 + 1]), c = find(I[t * 3 + 2])
    if (a !== b) parent[b] = a
    const a2 = find(a), c2 = find(c)
    if (a2 !== c2) parent[c2] = a2
  }
  const compTris = new Map()
  for (let t = 0; t < nT; t++) { const r = find(I[t * 3]); compTris.set(r, (compTris.get(r) || 0) + 1) }
  const comps = [...compTris.values()].sort((a, b) => b - a)
  return { vertices: nV, triangles: nT, boundary, manifold, nonManifold, loops, loopSizes: loopSizes.slice(0, 6), components: comps.length, componentTris: comps.slice(0, 6) }
}
function pushAdj(m, a, b) { const l = m.get(a); if (l) l.push(b); else m.set(a, [b]) }

export function edgeStats(mesh, sample = 200000) {
  const { positions: P, indices: I } = mesh
  const nT = I.length / 3, step = Math.max(1, Math.floor(nT / sample))
  const lens = []; let area = 0
  for (let t = 0; t < nT; t++) {
    const a = I[t * 3] * 3, b = I[t * 3 + 1] * 3, c = I[t * 3 + 2] * 3
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2]
    const vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2]
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx
    area += 0.5 * Math.hypot(cx, cy, cz)
    if (t % step === 0) lens.push(Math.hypot(ux, uy, uz), Math.hypot(vx, vy, vz))
  }
  lens.sort((x, y) => x - y)
  const q = (f) => lens[Math.floor(f * (lens.length - 1))]
  return { area, edgeP05: q(0.05), edgeMedian: q(0.5), edgeP95: q(0.95) }
}

export const time = (label, fn) => { const t = performance.now(); const r = fn(); const ms = performance.now() - t; console.log(`  ${label}: ${ms.toFixed(0)} ms`); return r }
