// Spatial index over a scan (three-mesh-bvh) with the three queries the experiments need.
import * as THREE from 'three'
import { MeshBVH } from 'three-mesh-bvh'

export function buildScanIndex(mesh) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3))
  g.setIndex(new THREE.BufferAttribute(mesh.indices.slice(), 1)) // the BVH reorders the index buffer
  const bvh = new MeshBVH(g, { targetLeafSize: 8 })
  const I = g.index.array, P = mesh.positions
  const p = new THREE.Vector3(), hit = { point: new THREE.Vector3(), distance: 0, faceIndex: 0 }
  const ray = new THREE.Ray()
  const faceNormal = (f, out) => {
    const a = I[f * 3] * 3, b = I[f * 3 + 1] * 3, c = I[f * 3 + 2] * 3
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2]
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx; const l = Math.hypot(nx, ny, nz) || 1
    out[0] = nx / l; out[1] = ny / l; out[2] = nz / l; return out
  }
  const n = [0, 0, 0]
  return {
    bvh, indices: I,
    /** Nearest surface point. Returns { x, y, z, d, sd (signed: + outside), nx, ny, nz } or null beyond maxDist. */
    closest(x, y, z, maxDist = Infinity) {
      p.set(x, y, z)
      const r = bvh.closestPointToPoint(p, hit, 0, maxDist)
      if (!r) return null
      faceNormal(hit.faceIndex, n)
      const sd = (x - hit.point.x) * n[0] + (y - hit.point.y) * n[1] + (z - hit.point.z) * n[2] >= 0 ? hit.distance : -hit.distance
      return { x: hit.point.x, y: hit.point.y, z: hit.point.z, d: hit.distance, sd, nx: n[0], ny: n[1], nz: n[2] }
    },
    /** First hit of a ray (either side). Returns { x, y, z, t, nx, ny, nz } or null. */
    ray(ox, oy, oz, dx, dy, dz, far = Infinity) {
      ray.origin.set(ox, oy, oz); ray.direction.set(dx, dy, dz)
      const r = bvh.raycastFirst(ray, THREE.DoubleSide, 0, far)
      if (!r) return null
      faceNormal(r.faceIndex, n)
      return { x: r.point.x, y: r.point.y, z: r.point.z, t: r.distance, nx: n[0], ny: n[1], nz: n[2] }
    },
  }
}
