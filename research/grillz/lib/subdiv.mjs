// Catmull-Clark subdivision with boundary rules and semi-sharp creases (DeRose/Kass/Truong 1998),
// expressed as sparse weight rows so that re-evaluating after a cage edit is one sparse multiply.

const edgeKey = (a, b, n) => (a < b ? a * n + b : b * n + a)

/** One refinement step. Returns rows (weights over the input vertices), new faces and new crease map. */
function refineOnce(nV, faces, sharp) {
  const edges = new Map() // key -> { id, a, b, faces: [] }
  const vEdges = Array.from({ length: nV }, () => []), vFaces = Array.from({ length: nV }, () => [])
  faces.forEach((f, fi) => {
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length], k = edgeKey(a, b, nV)
      let e = edges.get(k)
      if (!e) { e = { id: edges.size, a: Math.min(a, b), b: Math.max(a, b), faces: [], s: sharp.get(k) || 0 }; edges.set(k, e); vEdges[a].push(e); vEdges[b].push(e) }
      e.faces.push(fi); vFaces[a].push(fi)
    }
  })
  const nE = edges.size, nF = faces.length
  const rows = new Array(nV + nE + nF)
  const add = (m, i, w) => m.set(i, (m.get(i) || 0) + w)
  const facePoint = (m, fi, w) => { const f = faces[fi]; for (const v of f) add(m, v, w / f.length) }
  const isSharp = (e) => e.faces.length < 2 || e.s > 0
  const sharpness = (e) => (e.faces.length < 2 ? Infinity : e.s)

  for (let fi = 0; fi < nF; fi++) { const m = new Map(); facePoint(m, fi, 1); rows[nV + nE + fi] = m }
  for (const e of edges.values()) {
    const m = new Map(), s = Math.min(1, sharpness(e))
    add(m, e.a, 0.5 * s + 0.25 * (1 - s)); add(m, e.b, 0.5 * s + 0.25 * (1 - s))
    if (s < 1) for (const fi of e.faces) facePoint(m, fi, 0.25 * (1 - s))
    rows[nV + e.id] = m
  }
  for (let v = 0; v < nV; v++) {
    const m = new Map(), es = vEdges[v], n = es.length
    if (n === 0) { rows[v] = m; continue } // unused vertex
    const sharpEdges = es.filter(isSharp)
    const smooth = (w) => {
      add(m, v, (w * (n - 2)) / n)
      for (const e of es) add(m, e.a === v ? e.b : e.a, w / (n * n))
      for (const fi of vFaces[v]) facePoint(m, fi, w / (n * n))
    }
    if (sharpEdges.length < 2) smooth(1)
    else if (sharpEdges.length > 2) add(m, v, 1)
    else {
      const s = Math.min(1, (sharpness(sharpEdges[0]) + sharpness(sharpEdges[1])) / 2)
      add(m, v, 0.75 * s)
      for (const e of sharpEdges) add(m, e.a === v ? e.b : e.a, 0.125 * s)
      if (s < 1) smooth(1 - s)
    }
    rows[v] = m
  }
  const newFaces = [], newSharp = new Map(), nNew = nV + nE + nF
  faces.forEach((f, fi) => {
    const L = f.length, fp = nV + nE + fi
    for (let i = 0; i < L; i++) {
      const v = f[i], eNext = edges.get(edgeKey(v, f[(i + 1) % L], nV)), ePrev = edges.get(edgeKey(f[(i + L - 1) % L], v, nV))
      newFaces.push([v, nV + eNext.id, fp, nV + ePrev.id])
    }
  })
  for (const e of edges.values()) if (e.faces.length === 2 && e.s > 1) {
    newSharp.set(edgeKey(e.a, nV + e.id, nNew), e.s - 1); newSharp.set(edgeKey(e.b, nV + e.id, nNew), e.s - 1)
  }
  return { rows, faces: newFaces, sharp: newSharp, nV: nNew }
}

/** Rows that move every vertex of an all-quad mesh to its limit-surface position. */
function limitRows(nV, faces) {
  const vEdges = Array.from({ length: nV }, () => new Map()), diag = Array.from({ length: nV }, () => [])
  const count = new Map()
  for (const f of faces) for (let i = 0; i < 4; i++) { const k = edgeKey(f[i], f[(i + 1) % 4], nV); count.set(k, (count.get(k) || 0) + 1) }
  for (const f of faces) for (let i = 0; i < 4; i++) {
    const v = f[i], a = f[(i + 1) % 4], b = f[(i + 3) % 4]
    vEdges[v].set(a, count.get(edgeKey(v, a, nV))); vEdges[v].set(b, count.get(edgeKey(v, b, nV)))
    diag[v].push(f[(i + 2) % 4])
  }
  const rows = new Array(nV)
  for (let v = 0; v < nV; v++) {
    const m = new Map(), nb = [...vEdges[v]], n = nb.length
    const border = nb.filter(([, c]) => c === 1).map(([w]) => w)
    if (n === 0) { rows[v] = m; continue }
    if (border.length === 2) { m.set(v, 4 / 6); m.set(border[0], 1 / 6); m.set(border[1], (m.get(border[1]) || 0) + 1 / 6) }
    else if (border.length > 2) m.set(v, 1)
    else {
      const d = n * (n + 5)
      m.set(v, (n * n) / d)
      for (const [w] of nb) m.set(w, (m.get(w) || 0) + 4 / d)
      for (const w of diag[v]) m.set(w, (m.get(w) || 0) + 1 / d)
    }
    rows[v] = m
  }
  return rows
}

function compose(rows, prev) {
  if (!prev) return rows
  return rows.map((row) => {
    const m = new Map()
    for (const [i, w] of row) for (const [j, u] of prev[i]) m.set(j, (m.get(j) || 0) + w * u)
    return m
  })
}

function packCsr(nV, rows, faces) {
  let nnz = 0; for (const r of rows) nnz += r.size
  const ptr = new Uint32Array(nV + 1), idx = new Uint32Array(nnz), val = new Float64Array(nnz)
  let k = 0
  rows.forEach((r, i) => { for (const [j, w] of r) { idx[k] = j; val[k++] = w } ptr[i + 1] = k })
  const apply = (P, out = new Float64Array(nV * 3)) => {
    for (let i = 0; i < nV; i++) {
      let x = 0, y = 0, z = 0
      for (let q = ptr[i]; q < ptr[i + 1]; q++) { const j = idx[q] * 3, w = val[q]; x += w * P[j]; y += w * P[j + 1]; z += w * P[j + 2] }
      out[i * 3] = x; out[i * 3 + 1] = y; out[i * 3 + 2] = z
    }
    return out
  }
  const applyScalar = (S, out = new Float32Array(nV)) => {
    for (let i = 0; i < nV; i++) {
      let s = 0
      for (let q = ptr[i]; q < ptr[i + 1]; q++) s += val[q] * S[idx[q]]
      out[i] = s
    }
    return out
  }
  const tris = () => { const t = new Uint32Array(faces.length * 6); faces.forEach((f, i) => t.set([f[0], f[1], f[2], f[0], f[2], f[3]], i * 6)); return t }
  return { faces, nV, nnz, apply, applyScalar, tris, csr: { ptr, idx, val } }
}

/**
 * Precompute a subdivision operator for a cage.
 * creases: array of [a, b, sharpness]. Returns { faces (quads), nV, apply(cagePositions) -> Float64Array,
 * tris() -> Uint32Array }. With limit=true the refined vertices are pushed to the limit surface.
 */
export function buildSubdivision(nCageVerts, cageFaces, levels, { creases = [], limit = true } = {}) {
  let sharp = new Map(creases.map(([a, b, s]) => [edgeKey(a, b, nCageVerts), s]))
  let faces = cageFaces, nV = nCageVerts, rows = null
  for (let l = 0; l < levels; l++) {
    const r = refineOnce(nV, faces, sharp)
    rows = compose(r.rows, rows); faces = r.faces; sharp = r.sharp; nV = r.nV
  }
  if (limit && levels > 0) rows = compose(limitRows(nV, faces), rows)
  else if (limit) rows = limitRows(nV, faces)
  if (!rows) rows = Array.from({ length: nV }, (_, i) => new Map([[i, 1]]))
  return packCsr(nV, rows, faces)
}

/**
 * Precompute a two-stage subdivision operator: Level 0 -> Level `splitLevel` (e.g. 1), and
 * Level `splitLevel` -> Level `totalLevels` (with limit projection).
 */
export function buildSubdivisionStaged(nCageVerts, cageFaces, totalLevels, { splitLevel = 1, creases = [], limit = true } = {}) {
  const split = Math.max(0, Math.min(totalLevels, splitLevel))
  let sharp = new Map(creases.map(([a, b, s]) => [edgeKey(a, b, nCageVerts), s]))
  let faces = cageFaces, nV = nCageVerts, rowsA = null
  for (let l = 0; l < split; l++) {
    const r = refineOnce(nV, faces, sharp)
    rowsA = compose(r.rows, rowsA); faces = r.faces; sharp = r.sharp; nV = r.nV
  }
  if (!rowsA) rowsA = Array.from({ length: nV }, (_, i) => new Map([[i, 1]]))
  const stage1 = packCsr(nV, rowsA, faces)

  let rowsB = null
  for (let l = split; l < totalLevels; l++) {
    const r = refineOnce(nV, faces, sharp)
    rowsB = compose(r.rows, rowsB); faces = r.faces; sharp = r.sharp; nV = r.nV
  }
  if (limit && totalLevels > 0) rowsB = compose(limitRows(nV, faces), rowsB)
  else if (limit) rowsB = limitRows(nV, faces)
  if (!rowsB) rowsB = Array.from({ length: nV }, (_, i) => new Map([[i, 1]]))
  const stage2 = packCsr(nV, rowsB, faces)
  return { stage1, stage2 }
}

/** Area-weighted vertex normals of a polygon mesh (faces: arrays of indices). */
export function vertexNormals(P, faces) {
  const N = new Float64Array(P.length)
  for (const f of faces) {
    let nx = 0, ny = 0, nz = 0
    for (let i = 0; i < f.length; i++) { // Newell's method
      const a = f[i] * 3, b = f[(i + 1) % f.length] * 3
      nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]); ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]); nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1])
    }
    for (const v of f) { N[v * 3] += nx; N[v * 3 + 1] += ny; N[v * 3 + 2] += nz }
  }
  for (let i = 0; i < N.length; i += 3) { const l = Math.hypot(N[i], N[i + 1], N[i + 2]) || 1; N[i] /= l; N[i + 1] /= l; N[i + 2] /= l }
  return N
}
