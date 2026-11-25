// Blueprint v3: tooth-shaped caps modelled on the demo's blueprint.
// What was copied from studying the demo frames (the idea, not its mesh):
//  - every cap is a rounded "shield": domed face, arched rim at the gum, waist between teeth
//  - the quads along the rim form a ring that follows the outline, around an inner patch
//  - neighbours are joined only in a contact zone near the biting edge; towards the gum each cap
//    has its own sides, leaving a V-shaped notch so the gum between two teeth stays free
// Per tooth: (across+1) x R grid. Rows run lip-side rim -> contact level -> edge -> contact level
// -> tongue-side rim. The gum rows of the two boundary columns belong to one tooth only.
import { ARCH_PRESETS, archCurve } from './template.mjs'

export const SHAPE = { across: 6, gum: 3, contact: 2, edge: 2 }
export function layout(shape = SHAPE) {
  const R = 2 * (shape.gum + shape.contact) + shape.edge + 1
  return { ...shape, C: shape.across + 1, R, mid: (R - 1) / 2, lipContact: shape.gum, tongueContact: R - 1 - shape.gum, lipCorner: shape.gum + shape.contact, tongueCorner: R - 1 - shape.gum - shape.contact }
}

/**
 * Where a gum-row point sits inside the arched face, in normalised coordinates.
 * The rectangle (column, row) is mapped onto a half disc so that its left side, rim row and right
 * side together form the arch: that gives the ring of quads along the rim. `power` shapes the
 * arch: 2 = round, below 2 = pointed, above 2 = flatter U.
 * Returns xn in -1..1 across the tooth, yn in 0..1 from contact level to the top of the arch, and
 * h = yn relative to the arch height at that xn (1 = on the rim).
 */
export function facePoint(lc, k, L, power = 1.8) {
  const u = (2 * lc) / L.across - 1, g = 1 - k / L.gum
  const X = u * Math.sqrt(1 - (g * g) / 2), Y = g * Math.sqrt(1 - (u * u) / 2)
  const rho = Math.hypot(X, Y)
  if (rho < 1e-9) return { xn: 0, yn: 0, h: 0 }
  const c = X / rho, s = Y / rho
  const Rth = (Math.abs(c) ** power + Math.abs(s) ** power) ** (-1 / power)
  const xn = rho * Rth * c, yn = rho * Rth * s
  const arch = Math.max(0, 1 - Math.abs(xn) ** power) ** (1 / power)
  return { xn, yn, h: arch < 1e-6 ? 0 : Math.min(1, yn / arch) }
}

/**
 * opts: arch 'top'|'bot'; enabled[12]; archShape { halfWidth, depth, power } to override the preset
 * (this is the "variable arch"); contactFraction (how far down from the edge neighbours stay joined);
 * archPower (outline shape); bulge (how domed the faces are, 1 = as in the tooth table).
 */
export function buildBlueprint({ arch = 'top', enabled = null, archShape = null, contactFraction = 0.4, archPower = 1.8, bulge = 1, dome = 0.03, shape = SHAPE } = {}) {
  const preset = ARCH_PRESETS[arch], L = layout(shape)
  const curve = archCurve({ ...preset, ...(archShape || {}) })
  const spec = (slot) => preset.teeth[slot < 6 ? 5 - slot : slot - 6]
  const bounds = [-preset.teeth.reduce((a, t) => a + t.w, 0)]
  for (let s = 0; s < 12; s++) bounds.push(bounds[s] + spec(s).w)
  const on = (s) => (s >= 0 && s < 12 ? (enabled ? !!enabled[s] : true) : false)
  const index = new Map(), acc = [], cnt = [], vertTeeth = []
  const vert = (slot, lc, r, p) => {
    const boundary = lc === 0 || lc === L.across, c = slot * L.across + lc
    const shared = boundary && r >= L.lipContact && r <= L.tongueContact
    const key = shared || !boundary ? `${c}:${r}` : `${c}:${r}:${slot}`
    let i = index.get(key)
    if (i === undefined) { i = cnt.length; index.set(key, i); acc.push(0, 0, 0); cnt.push(0); vertTeeth.push([]) }
    acc[i * 3] += p[0]; acc[i * 3 + 1] += p[1]; acc[i * 3 + 2] += p[2]; cnt[i]++
    if (!vertTeeth[i].includes(slot)) vertTeeth[i].push(slot)
    return i
  }
  const teeth = [], outer = [], closure = []
  for (let s = 0; s < 12; s++) {
    if (!on(s)) continue
    const T = spec(s), w = T.w, a = w / 2 - 0.15, sMid = (bounds[s] + bounds[s + 1]) / 2
    const half = (d) => (T.table / 2 + (T.neck / 2 - T.table / 2) * Math.min(1, d / T.h) ** 0.6) * bulge
    const waist = (u) => 0.5 + 0.5 * Math.sqrt(Math.max(0, 1 - u * u)) // caps are slimmer where they meet: a chain of rounded blobs seen from above
    const at = (x, off, depth) => { const f = curve(sMid + x); return [f.p[0] + f.n[0] * off, f.p[1] + f.n[1] * off, -depth] }
    const Dc = Math.max(1.8, contactFraction * T.h)
    const v = [], params = []
    for (let lc = 0; lc <= L.across; lc++) {
      v.push([]); params.push([])
      const u = (2 * lc) / L.across - 1
      for (let r = 0; r < L.R; r++) {
        const side = r < L.mid ? 1 : r > L.mid ? -1 : 0, k = side > 0 ? r : L.R - 1 - r // k = rows away from this side's rim
        let p, par = null
        if (side !== 0 && k <= L.gum) { // arched gum part of a face
          par = facePoint(lc, k, L, archPower)
          const boundaryContact = k === L.gum && (lc === 0 || lc === L.across)
          const x = boundaryContact ? u * (w / 2) : par.xn * a, depth = Dc + par.yn * (T.h * (side > 0 ? 0.95 : 0.85) - Dc)
          // dome: the face swells in the middle and falls away towards its rim, like a pillow
          const swell = dome * w * Math.max(0, 1 - par.xn * par.xn) * Math.sin(Math.PI * Math.min(1, depth / T.h)) ** 0.7
          p = at(x, side * (half(depth) * waist(boundaryContact ? u : par.xn) + swell), depth)
        } else if (side !== 0) { // between contact level and the edge corner
          const j = k - L.gum, depth = Dc + (0.35 - Dc) * (j / L.contact)
          p = at(u * (w / 2), side * half(depth) * waist(u) * (j === L.contact ? 0.85 : 1), depth)
        } else p = at(u * (w / 2), 0, 0.25 * u * u) // the biting edge itself, gently rounded
        params[lc].push(par)
        v[lc].push(vert(s, lc, r, p))
      }
    }
    for (let lc = 0; lc < L.across; lc++) for (let r = 0; r < L.R - 1; r++) outer.push([v[lc][r], v[lc][r + 1], v[lc + 1][r + 1], v[lc + 1][r]])
    for (let lc = 0; lc < L.across; lc++) closure.push([v[lc][L.R - 1], v[lc][0], v[lc + 1][0], v[lc + 1][L.R - 1]]) // floor through the tooth
    for (const [lc, neighbour] of [[0, s - 1], [L.across, s + 1]]) { // the cap's own sides below the contact zone
      for (let k = 0; k < L.gum; k++) closure.push([v[lc][k], v[lc][k + 1], v[lc][L.R - 2 - k], v[lc][L.R - 1 - k]])
      if (!on(neighbour)) { const poly = []; for (let r = L.lipContact; r <= L.tongueContact; r++) poly.push(v[lc][r]); closure.push(poly) } // free end
    }
    teeth.push({ slot: s, label: s < 6 ? `R-${6 - s}` : `L-${s - 5}`, spec: T, v, params })
  }
  const positions = new Float64Array(acc.length)
  for (let i = 0; i < cnt.length; i++) for (let k = 0; k < 3; k++) positions[i * 3 + k] = acc[i * 3 + k] / cnt[i]
  return { arch, positions, faces: outer, closure, vertTeeth, teeth, layout: L, contactFraction }
}

/** Make all faces of a closed mesh wind the same way as face 0. */
export function orientLike(faces) {
  const key = (a, b) => (a < b ? `${a}_${b}` : `${b}_${a}`)
  const byEdge = new Map()
  faces.forEach((f, fi) => f.forEach((a, i) => { const k = key(a, f[(i + 1) % f.length]); (byEdge.get(k) || byEdge.set(k, []).get(k)).push(fi) }))
  const out = faces.map((f) => f.slice()), seen = new Uint8Array(faces.length), queue = [0]; seen[0] = 1
  const hasDirected = (f, a, b) => f.some((x, i) => x === a && f[(i + 1) % f.length] === b)
  while (queue.length) {
    const fi = queue.pop(), f = out[fi]
    for (let i = 0; i < f.length; i++) {
      const a = f[i], b = f[(i + 1) % f.length]
      for (const gi of byEdge.get(key(a, b))) {
        if (seen[gi]) continue
        if (hasDirected(out[gi], a, b)) out[gi].reverse() // neighbour must run the shared edge the other way
        seen[gi] = 1; queue.push(gi)
      }
    }
  }
  return out
}
