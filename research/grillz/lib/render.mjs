// Tiny orthographic software rasteriser -> PNG, so experiment results can be looked at.
import fs from 'node:fs'
import zlib from 'node:zlib'

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l] }

/**
 * view: { from: [x,y,z] direction the camera sits in (looks back at the centre), up: [x,y,z] }
 * meshes: [{ positions, indices, color: [r,g,b] 0..255, vertexColors?: Uint8Array(3 per vertex) }]
 * lines: [{ segments: Float32Array (6 per segment), color }]
 * frame: { center: [x,y,z], halfSize: mm } - shared framing so pictures are comparable
 */
export function render({ meshes = [], lines = [], view, frame, width = 900, height = 900, background = [24, 26, 30] }, outPath) {
  const z = norm(view.from)
  const x = norm(cross(view.up, z))
  const y = cross(z, x)
  const scale = (Math.min(width, height) / 2) / frame.halfSize
  const c = frame.center
  const px = new Uint8Array(width * height * 3)
  for (let i = 0; i < width * height; i++) { px[i * 3] = background[0]; px[i * 3 + 1] = background[1]; px[i * 3 + 2] = background[2] }
  const zb = new Float32Array(width * height).fill(-Infinity)
  const light = norm([0.35, 0.45, 1])
  const light2 = norm([-0.65, 0.55, 0.55])
  const light3 = norm([0.1, -0.75, 0.65])

  for (const m of meshes) {
    const P = m.positions, I = m.indices, nV = P.length / 3
    const S = new Float32Array(nV * 3)
    for (let v = 0; v < nV; v++) {
      const dx = P[v * 3] - c[0], dy = P[v * 3 + 1] - c[1], dz = P[v * 3 + 2] - c[2]
      S[v * 3] = width / 2 + (dx * x[0] + dy * x[1] + dz * x[2]) * scale
      S[v * 3 + 1] = height / 2 - (dx * y[0] + dy * y[1] + dz * y[2]) * scale
      S[v * 3 + 2] = dx * z[0] + dy * z[1] + dz * z[2]
    }
    // Optional smooth per-vertex view-space normals for metallic / studio reflection shading
    const mat = m.material || 'matte' // 'matte' | 'chrome' | 'gold' | 'smooth'
    let VN = null
    if (mat !== 'matte') {
      VN = new Float32Array(nV * 3)
      for (let t = 0; t < I.length; t += 3) {
        const a = I[t] * 3, b = I[t + 1] * 3, d = I[t + 2] * 3
        const ux = S[b] - S[a], uy = -(S[b + 1] - S[a + 1]), uz = (S[b + 2] - S[a + 2]) * scale
        const vx = S[d] - S[a], vy = -(S[d + 1] - S[a + 1]), vz = (S[d + 2] - S[a + 2]) * scale
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
        VN[a] += nx; VN[a + 1] += ny; VN[a + 2] += nz
        VN[b] += nx; VN[b + 1] += ny; VN[b + 2] += nz
        VN[d] += nx; VN[d + 1] += ny; VN[d + 2] += nz
      }
      for (let v = 0; v < nV; v++) {
        const l = Math.hypot(VN[v * 3], VN[v * 3 + 1], VN[v * 3 + 2]) || 1
        VN[v * 3] /= l; VN[v * 3 + 1] /= l; VN[v * 3 + 2] /= l
      }
    }
    const col = m.color || [200, 200, 200], vc = m.vertexColors
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, d = I[t + 2] * 3
      const ax = S[a], ay = S[a + 1], az = S[a + 2], bx = S[b], by = S[b + 1], bz = S[b + 2], cx = S[d], cy = S[d + 1], cz = S[d + 2]
      const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(width - 1, Math.ceil(Math.max(ax, bx, cx)))
      const minY = Math.max(0, Math.floor(Math.min(ay, by, cy))), maxY = Math.min(height - 1, Math.ceil(Math.max(ay, by, cy)))
      if (minX > maxX || minY > maxY) continue
      const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
      if (Math.abs(den) < 1e-12) continue

      if (mat === 'matte') {
        // view-space normal for shading (two-sided)
        const ux = bx - ax, uy = -(by - ay), uz = (bz - az) * scale, vx = cx - ax, vy = -(cy - ay), vz = (cz - az) * scale
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx
        const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl
        const back = nz < 0
        if (back) { nx = -nx; ny = -ny; nz = -nz }
        let sh = 0.25 + 0.75 * Math.max(0, nx * light[0] + ny * light[1] + nz * light[2])
        if (back && m.dimBackfaces !== false) sh *= 0.55
        let r = col[0], g = col[1], bl = col[2]
        if (vc) { r = (vc[a] + vc[b] + vc[d]) / 3; g = (vc[a + 1] + vc[b + 1] + vc[d + 1]) / 3; bl = (vc[a + 2] + vc[b + 2] + vc[d + 2]) / 3 }
        r *= sh; g *= sh; bl *= sh
        for (let Y = minY; Y <= maxY; Y++) for (let X = minX; X <= maxX; X++) {
          const w0 = ((by - cy) * (X + 0.5 - cx) + (cx - bx) * (Y + 0.5 - cy)) / den
          const w1 = ((cy - ay) * (X + 0.5 - cx) + (ax - cx) * (Y + 0.5 - cy)) / den
          const w2 = 1 - w0 - w1
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue
          const zz = w0 * az + w1 * bz + w2 * cz, k = Y * width + X
          if (zz > zb[k]) { zb[k] = zz; px[k * 3] = r; px[k * 3 + 1] = g; px[k * 3 + 2] = bl }
        }
      } else {
        // Smooth per-pixel studio reflection / MatCap shading (chrome / gold / smooth clay)
        const nax = VN[a], nay = VN[a + 1], naz = VN[a + 2]
        const nbx = VN[b], nby = VN[b + 1], nbz = VN[b + 2]
        const ncx = VN[d], ncy = VN[d + 1], ncz = VN[d + 2]
        const isChrome = mat === 'chrome', isGold = mat === 'gold'
        const baseR = isChrome ? 215 : isGold ? 240 : col[0]
        const baseG = isChrome ? 220 : isGold ? 196 : col[1]
        const baseB = isChrome ? 228 : isGold ? 88 : col[2]
        for (let Y = minY; Y <= maxY; Y++) for (let X = minX; X <= maxX; X++) {
          const w0 = ((by - cy) * (X + 0.5 - cx) + (cx - bx) * (Y + 0.5 - cy)) / den
          const w1 = ((cy - ay) * (X + 0.5 - cx) + (ax - cx) * (Y + 0.5 - cy)) / den
          const w2 = 1 - w0 - w1
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue
          const zz = w0 * az + w1 * bz + w2 * cz, k = Y * width + X
          if (zz <= zb[k]) continue
          zb[k] = zz
          let nx = w0 * nax + w1 * nbx + w2 * ncx
          let ny = w0 * nay + w1 * nby + w2 * ncy
          let nz = w0 * naz + w1 * nbz + w2 * ncz
          const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl
          if (nz < 0) { nx = -nx; ny = -ny; nz = -nz }
          if (isChrome || isGold) {
            // View direction is (0, 0, 1) -> reflection vector R = (2*nz*nx, 2*nz*ny, 2*nz*nz - 1)
            const rx = 2 * nz * nx, ry = 2 * nz * ny, rz = 2 * nz * nz - 1
            // Studio environment: bright overhead softbox, dark horizon band, warm studio bounce
            const horizon = Math.exp(-Math.pow((ry + 0.08) * 3.8, 2))
            const topSoftbox = Math.max(0, ry * 0.7 + rz * 0.5 + 0.15)
            const keySpec = Math.pow(Math.max(0, nx * light[0] + ny * light[1] + nz * light[2]), 26)
            const fillSpec = Math.pow(Math.max(0, nx * light2[0] + ny * light2[1] + nz * light2[2]), 18)
            const rimSpec = Math.pow(Math.max(0, nx * light3[0] + ny * light3[1] + nz * light3[2]), 12)
            const fresnel = 0.25 + 0.75 * Math.pow(1 - nz, 2.2)
            const env = (0.30 + 0.65 * topSoftbox) * (1 - 0.55 * horizon) + 0.18 * Math.max(0, -ry) + 0.12 * Math.abs(rx)
            const spec = 0.85 * keySpec + 0.45 * fillSpec + 0.30 * rimSpec
            const sh = Math.min(1.25, env * (0.82 + 0.32 * fresnel))
            const r = Math.min(255, baseR * sh + (isChrome ? 255 : 255) * spec * 0.75)
            const g = Math.min(255, baseG * sh + (isChrome ? 255 : 240) * spec * 0.75)
            const bl = Math.min(255, baseB * sh + (isChrome ? 255 : 190) * spec * 0.75)
            px[k * 3] = r; px[k * 3 + 1] = g; px[k * 3 + 2] = bl
          } else {
            const diff = 0.28 + 0.62 * Math.max(0, nx * light[0] + ny * light[1] + nz * light[2]) + 0.16 * Math.max(0, nx * light2[0] + ny * light2[1] + nz * light2[2])
            px[k * 3] = Math.min(255, baseR * diff)
            px[k * 3 + 1] = Math.min(255, baseG * diff)
            px[k * 3 + 2] = Math.min(255, baseB * diff)
          }
        }
      }
    }
  }
  for (const l of lines) {
    const G = l.segments, col = l.color || [255, 255, 255], bias = l.bias ?? 0.15
    const proj = (i) => {
      const dx = G[i] - c[0], dy = G[i + 1] - c[1], dz = G[i + 2] - c[2]
      return [width / 2 + (dx * x[0] + dy * x[1] + dz * x[2]) * scale, height / 2 - (dx * y[0] + dy * y[1] + dz * y[2]) * scale, dx * z[0] + dy * z[1] + dz * z[2]]
    }
    for (let s = 0; s < G.length; s += 6) {
      const p = proj(s), q = proj(s + 3)
      const n = Math.max(1, Math.ceil(Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]))))
      for (let i = 0; i <= n; i++) {
        const f = i / n, X = Math.round(p[0] + (q[0] - p[0]) * f), Y = Math.round(p[1] + (q[1] - p[1]) * f), zz = p[2] + (q[2] - p[2]) * f
        if (X < 0 || Y < 0 || X >= width || Y >= height) continue
        const k = Y * width + X
        if (zz + bias >= zb[k]) { px[k * 3] = col[0]; px[k * 3 + 1] = col[1]; px[k * 3 + 2] = col[2] }
      }
    }
  }
  if (outPath) writePng(outPath, px, width, height)
  return px
}

/** Tile equally sized render() buffers into one picture. tiles: array of rows of Uint8Array. */
export function sheet(path, rows, w, h) {
  const W = w * rows[0].length, H = h * rows.length, out = new Uint8Array(W * H * 3)
  rows.forEach((row, r) => row.forEach((px, c) => {
    for (let y = 0; y < h; y++) out.set(px.subarray(y * w * 3, (y + 1) * w * 3), ((r * h + y) * W + c * w) * 3)
  }))
  writePng(path, out, W, H)
}

export function writePng(path, rgb, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let yy = 0; yy < h; yy++) { raw[yy * (w * 3 + 1)] = 0; Buffer.from(rgb.buffer, rgb.byteOffset + yy * w * 3, w * 3).copy(raw, yy * (w * 3 + 1) + 1) }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0)
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  fs.writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]))
}

/** Edges of a quad/poly cage as line segments. faces: array of vertex-index arrays. */
export function cageSegments(positions, faces) {
  const out = []
  for (const f of faces) for (let i = 0; i < f.length; i++) {
    const a = f[i] * 3, b = f[(i + 1) % f.length] * 3
    out.push(positions[a], positions[a + 1], positions[a + 2], positions[b], positions[b + 1], positions[b + 2])
  }
  return new Float32Array(out)
}
