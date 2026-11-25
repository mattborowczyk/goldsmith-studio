// Code-generated grillz template: a quad cage of 12 caps on a parametric arch.
// Template frame: +Y = front of the mouth, +Z = towards the biting edge (away from the gum),
// X = side to side. Units are millimetres. The incisal edge of the front teeth sits at z = 0.

// Average crown sizes (mm): width along the arch, crown height, thickness at the neck, width of
// the biting table. Index 0 = central incisor ... 5 = first molar.
export const ARCH_PRESETS = {
  top: {
    halfWidth: 26, depth: 31, power: 2.0,
    teeth: [
      { w: 8.6, h: 10.5, neck: 7.0, table: 1.6 },
      { w: 6.6, h: 9.0, neck: 6.2, table: 1.6 },
      { w: 7.6, h: 10.0, neck: 8.0, table: 2.4 },
      { w: 7.0, h: 8.0, neck: 9.0, table: 5.5 },
      { w: 6.6, h: 7.5, neck: 9.0, table: 5.5 },
      { w: 10.2, h: 7.0, neck: 11.0, table: 7.5 },
    ],
  },
  bot: {
    halfWidth: 23, depth: 27, power: 2.0,
    teeth: [
      { w: 5.2, h: 9.0, neck: 6.0, table: 1.2 },
      { w: 5.8, h: 9.5, neck: 6.3, table: 1.2 },
      { w: 6.9, h: 11.0, neck: 7.5, table: 2.2 },
      { w: 7.0, h: 8.5, neck: 7.8, table: 4.5 },
      { w: 7.2, h: 8.0, neck: 8.2, table: 5.0 },
      { w: 11.0, h: 7.5, neck: 10.2, table: 7.0 },
    ],
  },
}

const COLS_PER_TOOTH = 4 // quads across one tooth; neighbours share their boundary column
// Cross-section of a cap, from the lip-side gum edge, over the biting edge, to the tongue-side gum edge.
// Each entry: [side (+1 lip, -1 tongue), fraction of half-thickness blend neck->table, height fraction below the edge]
const PROFILE = [
  [+1, 1.00, 1.00], [+1, 1.06, 0.62], [+1, 0.80, 0.28], [+1, 0.25, 0.06],
  [0, 0, 0],
  [-1, 0.25, 0.06], [-1, 0.80, 0.28], [-1, 1.06, 0.62], [-1, 1.00, 1.00],
]
export const ROWS = PROFILE.length

/** Sample the arch centreline: returns a function arcLength -> { p:[x,y], t:[tx,ty], n:[nx,ny] } (n points outward). */
export function archCurve({ halfWidth, depth, power }) {
  const N = 4000, xs = new Float64Array(N + 1), ys = new Float64Array(N + 1), ss = new Float64Array(N + 1)
  const xMax = halfWidth * 1.25
  for (let i = 0; i <= N; i++) {
    const x = (i / N) * xMax
    xs[i] = x; ys[i] = -depth * Math.pow(x / halfWidth, power)
    if (i) ss[i] = ss[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1])
  }
  return (s) => {
    const sign = s < 0 ? -1 : 1, a = Math.min(Math.abs(s), ss[N] - 1e-6)
    let lo = 0, hi = N
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ss[mid] <= a) lo = mid; else hi = mid }
    const f = (a - ss[lo]) / (ss[hi] - ss[lo])
    const x = xs[lo] + (xs[hi] - xs[lo]) * f, y = ys[lo] + (ys[hi] - ys[lo]) * f
    let tx = xs[hi] - xs[lo], ty = ys[hi] - ys[lo]; const tl = Math.hypot(tx, ty); tx /= tl; ty /= tl
    // outward normal of the right half is (-ty, tx) rotated to point away from the arch inside
    return { p: [sign * x, y], t: [tx, sign * ty], n: [sign * -ty, tx] }
  }
}

/**
 * Build the cage.
 * opts: { arch: 'top'|'bot', capHeight: 0..1 (all caps), capHeights?: number[12], enabled?: boolean[12] }
 * Returns { positions: Float64Array, faces: number[][] (quads), toothOfFace: Int8Array,
 *           vertTeeth: [a,b][] (one or two tooth slots per vertex), grid: {cols, rows}, teeth: [...] }
 * Tooth slots run 0..11 from the far right-hand end of the arch to the far left-hand end.
 */
export function buildTemplate(opts = {}) {
  const preset = ARCH_PRESETS[opts.arch || 'top']
  const curve = archCurve(preset)
  const nTeeth = 12, half = nTeeth / 2
  const spec = (slot) => preset.teeth[slot < half ? half - 1 - slot : slot - half]
  // arc-length boundaries between teeth, slot 0 at the most negative s
  const bounds = new Float64Array(nTeeth + 1)
  let total = 0; for (let k = 0; k < half; k++) total += preset.teeth[k].w
  bounds[0] = -total
  for (let s = 0; s < nTeeth; s++) bounds[s + 1] = bounds[s] + spec(s).w
  const capH = (slot) => (opts.capHeights?.[slot] ?? opts.capHeight ?? 0.85)
  const enabled = (slot) => opts.enabled?.[slot] ?? true

  const cols = nTeeth * COLS_PER_TOOTH + 1
  const positions = new Float64Array(cols * ROWS * 3)
  const vertTeeth = new Array(cols * ROWS)
  for (let c = 0; c < cols; c++) {
    const slot = Math.min(nTeeth - 1, Math.floor(c / COLS_PER_TOOTH)), local = c - slot * COLS_PER_TOOTH
    const onBoundary = local === 0 && c > 0 && c < cols - 1
    const s = bounds[slot] + (local / COLS_PER_TOOTH) * spec(slot).w
    const fr = curve(s)
    // tooth dimensions at this column: blend with the neighbour on a shared boundary column
    const A = spec(slot), B = onBoundary ? spec(slot - 1) : A
    const hA = A.h * capH(slot), hB = onBoundary ? B.h * capH(slot - 1) : hA
    const neck = (A.neck + B.neck) / 2, table = (A.table + B.table) / 2, h = (hA + hB) / 2
    // caps are a little slimmer and lower where two teeth meet, and at the two free ends
    const atEdge = local === 0 || c === cols - 1
    const slim = atEdge ? 0.88 : 1, drop = atEdge ? 0.6 : (local === 2 ? 0 : 0.15)
    for (let r = 0; r < ROWS; r++) {
      const [side, blend, down] = PROFILE[r]
      const halfThick = side === 0 ? 0 : ((table / 2) + (neck / 2 - table / 2) * Math.min(1, blend)) * (blend > 1 ? blend : 1) * slim
      const out = side * halfThick
      const v = (c * ROWS + r) * 3
      positions[v] = fr.p[0] + fr.n[0] * out
      positions[v + 1] = fr.p[1] + fr.n[1] * out
      positions[v + 2] = -drop - down * h
      vertTeeth[c * ROWS + r] = onBoundary ? [slot - 1, slot] : [slot]
    }
  }
  const faces = [], toothOfFace = []
  for (let slot = 0; slot < nTeeth; slot++) {
    if (!enabled(slot)) continue
    for (let lc = 0; lc < COLS_PER_TOOTH; lc++) {
      const c = slot * COLS_PER_TOOTH + lc
      for (let r = 0; r < ROWS - 1; r++) {
        const a = c * ROWS + r, b = (c + 1) * ROWS + r
        faces.push([a, a + 1, b + 1, b]); toothOfFace.push(slot) // wound so normals point away from the tooth
      }
    }
  }
  const teeth = []
  for (let slot = 0; slot < nTeeth; slot++) {
    const fr = curve((bounds[slot] + bounds[slot + 1]) / 2)
    teeth.push({ slot, label: slot < half ? `R-${half - slot}` : `L-${slot - half + 1}`, enabled: enabled(slot), center: [fr.p[0], fr.p[1], -spec(slot).h * 0.4], tangent: [fr.t[0], fr.t[1], 0], outward: [fr.n[0], fr.n[1], 0], spec: spec(slot) })
  }
  return { positions, faces, toothOfFace: Int8Array.from(toothOfFace), vertTeeth, grid: { cols, rows: ROWS, colsPerTooth: COLS_PER_TOOTH }, teeth }
}

/** Drop vertices no face uses (after teeth are switched off) and renumber. */
export function compactCage(cage) {
  const used = new Int32Array(cage.positions.length / 3).fill(-1); let n = 0
  for (const f of cage.faces) for (const v of f) if (used[v] === -1) used[v] = n++
  const positions = new Float64Array(n * 3), vertTeeth = new Array(n), origIndex = new Int32Array(n)
  used.forEach((nv, ov) => { if (nv >= 0) { positions.set(cage.positions.subarray(ov * 3, ov * 3 + 3), nv * 3); vertTeeth[nv] = cage.vertTeeth[ov]; origIndex[nv] = ov } })
  return { ...cage, positions, vertTeeth, origIndex, faces: cage.faces.map((f) => f.map((v) => used[v])) }
}
