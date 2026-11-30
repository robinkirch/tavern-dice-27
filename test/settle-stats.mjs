// Diagnostic (not part of npm test): how dice come to rest over many simulated rolls.
// Run: node test/settle-stats.mjs
import { createRequire } from 'node:module'; import { readFileSync } from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url'
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
globalThis.require = createRequire(import.meta.url); globalThis.__dirname = path.join(root, 'src/ammo')
const { default: AmmoJS } = await import('../src/ammo/ammo.wasm.es.js')
const { createPhysics } = await import('../src/components/physicsCore.js')
const { pickFaceId, faceTilt, completeFaceMap } = await import('../src/helpers/faceValue.js')
const { startStepFor, FRAME_RATE } = await import('../src/components/physicsConstants.js')
const model = JSON.parse(readFileSync(path.join(root, 'public/assets/dice-box/themes/default/default.json'), 'utf8'))
const cols = model.meshes.filter(m => m.name.includes('collider'))
const byType = Object.fromEntries(cols.map(c => [c.name.replace('_collider', ''), c]))
const Ammo = await new AmmoJS({ wasmBinary: readFileSync(path.join(root, 'public/assets/dice-box/ammo/ammo.wasm.wasm')) })
const physics = createPhysics(Ammo, { options: { scale: 5 }, aspect: 16 / 9 })
physics.loadModels({ meshName: 'default', colliders: cols, colliderFaceMap: completeFaceMap(model.colliderFaceMap, model.meshes.map(m => m.name)) })
const q = (arr, p) => arr[Math.floor(p * (arr.length - 1))].toFixed(1)
for (const n of [1, 5, 10]) {
	const tilts = [], ground = [], durations = []
	let timeouts = 0
	for (let r = 0; r < 80; r++) {
		physics.clear()
		const types = Array.from({ length: n }, (_, i) => ['d6', 'd20', 'd8', 'd10', 'd12', 'd4'][i % 6])
		const res = physics.simulate({ seed: r * 7 + 1, dice: types.map((t, i) => ({ dieId: 'x' + i, dieType: t, meshName: 'default', startStep: startStepFor(i, 10) })) })
		durations.push(res.frameCount / FRAME_RATE)
		res.dice.forEach(d => {
			const t = types[+d.dieId.slice(1)]
			const quat = d.final.slice(3)
			const tilt = faceTilt(byType[t], quat, pickFaceId(byType[t], quat, t === 'd4'))
			tilts.push(tilt)
			if (d.final[1] < 1.1) ground.push(tilt)
			if (d.frames.length / 7 >= 5 * FRAME_RATE - 2) timeouts++
		})
	}
	;[tilts, ground, durations].forEach(a => a.sort((x, y) => x - y))
	console.log(`${String(n).padStart(2)} dice/roll | duration s p50 ${q(durations, .5)} max ${q(durations, 1)} | face tilt p50 ${q(tilts, .5)} p99 ${q(tilts, .99)} | on floor max ${q(ground, 1)} | >12deg ${tilts.filter(t => t > 12).length}/${tilts.length} | settle timeouts ${timeouts}`)
}
physics.destroy()
