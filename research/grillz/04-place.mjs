// Experiment 04: generate the template and place a scan under it (stand-in for manual alignment).
// Writes samples/out/<scan>-placed.png (top, front, right views) and caches the placement matrix.
// Usage: node --max-old-space-size=8192 research/grillz/04-place.mjs <scan> <top|bot> <upx,upy,upz> [nudge json]
import fs from 'node:fs'
import { loadMesh } from './lib/io.mjs'
import { render, sheet, cageSegments } from './lib/render.mjs'
import { buildTemplate } from './lib/template.mjs'
import { estimatePlacement, applyMatrix, nudge } from './lib/align.mjs'

const [file, arch, upStr, nudgeStr, frontStr] = process.argv.slice(2)
const dir = new URL('../../samples/', import.meta.url).pathname
const name = file.replace(/\.\w+$/, '')
const mesh = loadMesh(dir + file)
const est = estimatePlacement(mesh.positions, upStr.split(',').map(Number), { edgeOffset: 0.8, frontHint: frontStr ? frontStr.split(',').map(Number) : null })
const matrix = nudge(est.matrix, nudgeStr ? JSON.parse(nudgeStr) : {})
console.log('up', est.up.map((x) => x.toFixed(3)), 'front', est.front.map((x) => x.toFixed(3)), 'top pts', est.topCount, 'parabola A', est.parabola.A.toFixed(4), 'half width at depth', JSON.stringify(est.halfWidthAtDepth))
fs.writeFileSync(`${dir}out/${name}-placement.json`, JSON.stringify({ file, arch, matrix }))

const placed = { positions: applyMatrix(mesh.positions, matrix), indices: mesh.indices }
const cage = buildTemplate({ arch })
const lines = [{ segments: cageSegments(cage.positions, cage.faces), color: [70, 160, 255] }]
const frame = { center: [0, -18, -6], halfSize: 36 }
const views = [[[0, 0, 1], [0, 1, 0]], [[0, 1, 0.15], [0, 0, 1]], [[1, 0.2, 0.1], [0, 0, 1]]]
const tiles = views.map(([from, up]) => render({ meshes: [{ ...placed, color: [215, 205, 190] }], lines, view: { from, up }, frame, width: 560, height: 560 }))
sheet(`${dir}out/${name}-placed.png`, [tiles], 560, 560)
console.log('wrote', `${name}-placed.png`)
