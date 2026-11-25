// Rough automatic placement of a scan in the template frame (stands in for the user's manual
// alignment in the experiments; a candidate for a later "auto-align" helper).
// Idea: the highest points along the biting direction are the cusps and incisal edges. Fit a plane
// to them (the bite plane), then fit a parabola to their footprint to find the front of the arch.

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l) }

function smallestEigenvector(C) {
  // inverse-free: power iteration on (trace*I - C) gives the smallest eigenvector of symmetric PSD C
  const tr = C[0][0] + C[1][1] + C[2][2]
  const M = C.map((row, i) => row.map((x, j) => (i === j ? tr : 0) - x))
  let v = [0.3, 0.5, 0.8]
  for (let it = 0; it < 200; it++) v = norm([dot(M[0], v), dot(M[1], v), dot(M[2], v)])
  return v
}

/**
 * positions: Float32Array of the scan; guessUp: rough biting direction in scan space.
 * Returns a 4x4 row-major matrix (scan -> template frame) plus diagnostics.
 */
export function estimatePlacement(positions, guessUp, { slice = 2.5, stride = 7, edgeOffset = 0, frontHint = null } = {}) {
  let up = norm(guessUp)
  const nV = positions.length / 3
  const sample = []
  for (let v = 0; v < nV; v += stride) sample.push([positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]])
  const topSlice = (thick) => {
    const hs = sample.map((p) => dot(p, up))
    const hi = Float64Array.from(hs).sort()[Math.floor(hs.length * 0.9995)]
    return sample.filter((_, i) => hs[i] > hi - thick)
  }
  // pass 1: plane through the highest slice (mostly the front teeth) to get a first bite direction
  let top = []
  for (let it = 0; it < 4; it++) {
    top = topSlice(slice)
    const c = [0, 0, 0]; for (const p of top) { c[0] += p[0]; c[1] += p[1]; c[2] += p[2] } c.forEach((_, k) => (c[k] /= top.length))
    const C = [[0, 0, 0], [0, 0, 0], [0, 0, 0]]
    for (const p of top) { const d = [p[0] - c[0], p[1] - c[1], p[2] - c[2]]; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) C[i][j] += d[i] * d[j] }
    let n = smallestEigenvector(C)
    if (dot(n, up) < 0) n = n.map((x) => -x)
    up = norm([up[0] + n[0], up[1] + n[1], up[2] + n[2]])
  }
  let fit = fitArch(top, up, frontHint)
  // pass 2: rest a plane on three supports (front teeth, back left, back right) like a table top,
  // which is the dental "occlusal plane"; then refit the arch from a thicker slice under it.
  for (let it = 0; it < 4; it++) {
    const supports = [
      (a, b) => Math.abs(a) < 8 && b > -8,
      (a, b) => a > 14 && a < 36 && b < -16 && b > -40,
      (a, b) => a < -14 && a > -36 && b < -16 && b > -40,
    ].map((inside) => {
      const hs = []
      for (const p of sample) { const a = dot(p, fit.side) - fit.aApex, b = dot(p, fit.front) - fit.bApex; if (inside(a, b)) hs.push([dot(p, up), p]) }
      if (hs.length < 3) return null
      hs.sort((x, y) => y[0] - x[0])
      const n = Math.max(3, Math.floor(hs.length * 0.002)), c = [0, 0, 0]
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) c[k] += hs[i][1][k] / n
      return c
    })
    if (supports.includes(null)) break // first guess was too far off; leave the rest to manual nudging
    let n = norm(cross([0, 1, 2].map((k) => supports[1][k] - supports[0][k]), [0, 1, 2].map((k) => supports[2][k] - supports[0][k])))
    if (dot(n, up) < 0) n = n.map((x) => -x)
    up = n
    top = topSlice(3.5)
    fit = fitArch(top, up, frontHint)
  }
  const { side, front, aApex, bApex } = fit
  // height of the incisal edge: top of the slice near the apex
  let zTop = -Infinity
  for (const p of top) { const a = dot(p, side), b = dot(p, front); if (Math.abs(a - aApex) < 6 && b > bApex - 6) zTop = Math.max(zTop, dot(p, up)) }
  // rows = template axes expressed in scan space; x' = side, y' = front, z' = up. Keep it right-handed.
  let X = side; if (dot(cross(X, front), up) < 0) X = X.map((x) => -x)
  const aApexSigned = dot(X, side) * aApex
  const m = [
    X[0], X[1], X[2], -aApexSigned,
    front[0], front[1], front[2], -bApex + edgeOffset,
    up[0], up[1], up[2], -zTop,
    0, 0, 0, 1,
  ]
  // arch form measured from the cusp footprint: half width where the arch is 12 / 20 / 28 mm deep
  const widthAt = (d) => Math.sqrt(d / -fit.parabola.A)
  return { matrix: m, up, front, side: X, parabola: fit.parabola, topCount: top.length, halfWidthAtDepth: { 12: widthAt(12), 20: widthAt(20), 28: widthAt(28) } }
}

/** Fit b = A a^2 + B a + C to the footprint of points, over all in-plane rotations; A < 0 puts the apex at the front. */
function fitArch(top, up, frontHint = null) {
  const e1 = norm(cross(Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], up)), e2 = cross(up, e1)
  const pts = top.map((p) => [dot(p, e1), dot(p, e2)])
  let best = null
  for (let k = 0; k < 360; k++) {
    const th = (k * Math.PI) / 180, cs = Math.cos(th), sn = Math.sin(th)
    let s0 = 0, s1 = 0, s2 = 0, s3 = 0, s4 = 0, t0 = 0, t1 = 0, t2 = 0
    for (const [x, y] of pts) { const a = x * cs + y * sn, b = -x * sn + y * cs, a2 = a * a; s0++; s1 += a; s2 += a2; s3 += a2 * a; s4 += a2 * a2; t0 += b; t1 += a * b; t2 += a2 * b }
    const sol = solve3([[s4, s3, s2], [s3, s2, s1], [s2, s1, s0]], [t2, t1, t0])
    if (!sol || sol[0] >= 0) continue
    if (frontHint) { // only accept fronts within 60 degrees of the hint
      const f = [-e1[0] * sn + e2[0] * cs, -e1[1] * sn + e2[1] * cs, -e1[2] * sn + e2[2] * cs]
      if (dot(f, norm(frontHint)) < 0.5) continue
    }
    let res = 0
    for (const [x, y] of pts) { const a = x * cs + y * sn, b = -x * sn + y * cs; res += (b - (sol[0] * a * a + sol[1] * a + sol[2])) ** 2 }
    if (!best || res < best.res) best = { res, th, A: sol[0], B: sol[1], C: sol[2] }
  }
  const cs = Math.cos(best.th), sn = Math.sin(best.th)
  const side = [e1[0] * cs + e2[0] * sn, e1[1] * cs + e2[1] * sn, e1[2] * cs + e2[2] * sn]
  const front = [-e1[0] * sn + e2[0] * cs, -e1[1] * sn + e2[1] * cs, -e1[2] * sn + e2[2] * cs]
  return { side, front, aApex: -best.B / (2 * best.A), bApex: best.C - (best.B * best.B) / (4 * best.A), parabola: best }
}

function solve3(M, r) {
  const a = M.map((row, i) => [...row, r[i]])
  for (let i = 0; i < 3; i++) {
    let p = i; for (let k = i + 1; k < 3; k++) if (Math.abs(a[k][i]) > Math.abs(a[p][i])) p = k
    if (Math.abs(a[p][i]) < 1e-12) return null
    ;[a[i], a[p]] = [a[p], a[i]]
    for (let k = 0; k < 3; k++) if (k !== i) { const f = a[k][i] / a[i][i]; for (let j = i; j < 4; j++) a[k][j] -= f * a[i][j] }
  }
  return [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]]
}

export function applyMatrix(positions, m) {
  const out = new Float32Array(positions.length)
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i], y = positions[i + 1], z = positions[i + 2]
    out[i] = m[0] * x + m[1] * y + m[2] * z + m[3]
    out[i + 1] = m[4] * x + m[5] * y + m[6] * z + m[7]
    out[i + 2] = m[8] * x + m[9] * y + m[10] * z + m[11]
  }
  return out
}

/** Extra manual nudge on top of a placement: rotations in degrees about template x, y, z, then a shift in mm. */
export function nudge(m, { rx = 0, ry = 0, rz = 0, tx = 0, ty = 0, tz = 0 } = {}) {
  const r = (deg) => (deg * Math.PI) / 180
  const cx = Math.cos(r(rx)), sx = Math.sin(r(rx)), cy = Math.cos(r(ry)), sy = Math.sin(r(ry)), cz = Math.cos(r(rz)), sz = Math.sin(r(rz))
  const Rx = [1, 0, 0, 0, 0, cx, -sx, 0, 0, sx, cx, 0, 0, 0, 0, 1]
  const Ry = [cy, 0, sy, 0, 0, 1, 0, 0, -sy, 0, cy, 0, 0, 0, 0, 1]
  const Rz = [cz, -sz, 0, 0, sz, cz, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const T = [1, 0, 0, tx, 0, 1, 0, ty, 0, 0, 1, tz, 0, 0, 0, 1]
  return [Rx, Ry, Rz, T].reduce((acc, M) => mul(M, acc), m)
}
export function mul(a, b) {
  const o = new Array(16).fill(0)
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) o[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j]
  return o
}
