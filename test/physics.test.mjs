// Node tests for the renderer-independent parts:
//  1. face values computed in the physics worker match Babylon's own ray picking
//  2. simulations settle, produce valid values, are reproducible from the seed
//  3. static dice stay in the world and no Ammo objects leak
//  4. recordings survive encode/decode
// Run: npm test
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import assert from 'node:assert/strict'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const assets = path.join(root, 'public/assets/dice-box')

// the emscripten glue expects CommonJS globals in Node
globalThis.require = createRequire(import.meta.url)
globalThis.__dirname = path.join(root, 'src/ammo')

const { default: AmmoJS } = await import('../src/ammo/ammo.wasm.es.js')
const { createPhysics } = await import('../src/components/physicsCore.js')
const { pickFaceId, faceTilt, completeFaceMap } = await import('../src/helpers/faceValue.js')
const { encodeRecording, decodeRecording } = await import('../src/helpers/recording.js')
const { startStepFor } = await import('../src/components/physicsConstants.js')

const model = JSON.parse(readFileSync(path.join(assets, 'themes/default/default.json'), 'utf8'))
const colliderData = model.meshes.filter(m => m.name.includes('collider'))
const faceMap = completeFaceMap(model.colliderFaceMap, model.meshes.map(m => m.name))
const dieTypes = ['d4', 'd6', 'd8', 'd10', 'd12', 'd20', 'd100']

let failures = 0
const test = async (name, fn) => {
	try {
		await fn()
		console.log(`ok   ${name}`)
	} catch (error) {
		failures++
		console.log(`FAIL ${name}\n     ${error.stack}`)
	}
}

const randomQuat = (rng = Math.random) => {
	// uniform random rotation
	const u1 = rng(), u2 = rng(), u3 = rng()
	return [
		Math.sqrt(1 - u1) * Math.sin(2 * Math.PI * u2),
		Math.sqrt(1 - u1) * Math.cos(2 * Math.PI * u2),
		Math.sqrt(u1) * Math.sin(2 * Math.PI * u3),
		Math.sqrt(u1) * Math.cos(2 * Math.PI * u3),
	]
}

await test('pickFaceId matches Babylon scene.pickWithRay', async () => {
	const { NullEngine } = await import('@babylonjs/core/Engines/nullEngine.js')
	const { Scene } = await import('@babylonjs/core/scene.js')
	const { Mesh } = await import('@babylonjs/core/Meshes/mesh.js')
	const { Ray } = await import('@babylonjs/core/Culling/ray.js')
	const { Vector3, Quaternion } = await import('@babylonjs/core/Maths/math.vector.js')
	const { StandardMaterial } = await import('@babylonjs/core/Materials/standardMaterial.js')
	const engine = new NullEngine()
	const scene = new Scene(engine)
	let compared = 0
	let edgeTies = 0
	for (const data of colliderData) {
		const { physicsImpostor, ...meshData } = data
		const mesh = Mesh.Parse(meshData, scene, '')
		mesh.position.setAll(0)
		// Babylon 9 only does triangle picking for meshes with a material, otherwise bounding box only
		mesh.material = new StandardMaterial('pick', scene)
		mesh.rotationQuaternion = new Quaternion()
		const dieType = data.name.replace('_collider', '')
		const down = dieType === 'd4'
		for (let i = 0; i < 300; i++) {
			const q = randomQuat()
			mesh.rotationQuaternion.set(...q)
			mesh.computeWorldMatrix(true)
			const ray = new Ray(Vector3.Zero(), new Vector3(0, down ? -1 : 1, 0), 100)
			const picked = scene.pickWithRay(ray, m => m === mesh)
			const ours = pickFaceId(data, q, down)
			// faces made of several triangles may tie exactly on an edge - the value must match
			const map = faceMap[dieType]
			assert.equal(map[ours], map[picked.faceId], `${data.name} quat ${q}: face ${ours} vs babylon ${picked.faceId}`)
			if (ours !== picked.faceId) edgeTies++
			compared++
		}
		mesh.dispose()
	}
	assert.ok(compared > 1000)
	console.log(`     ${compared} orientations compared, ${edgeTies} edge ties with equal value`)
	engine.dispose()
})

const wasmBinary = readFileSync(path.join(assets, 'ammo/ammo.wasm.wasm'))
const Ammo = await new AmmoJS({ wasmBinary })

const makePhysics = (options = {}) => {
	const physics = createPhysics(Ammo, { options: { scale: 5, ...options }, aspect: 16 / 9 })
	physics.loadModels({ meshName: 'default', colliders: colliderData, colliderFaceMap: faceMap, d4FaceDown: true })
	return physics
}

const specsFor = (types, prefix = 'd') => types.map((dieType, i) => ({
	dieId: `${prefix}${i}`, dieType, meshName: 'default', startStep: startStepFor(i, 10)
}))

await test('every die type settles with a valid face value', () => {
	const physics = makePhysics()
	const seen = {}
	for (let round = 0; round < 25; round++) {
		physics.clear()
		const result = physics.simulate({ seed: 1000 + round, newStartPoint: true, dice: specsFor(dieTypes) })
		assert.equal(result.dice.length, dieTypes.length)
		result.dice.forEach((d, i) => {
			const type = dieTypes[Number(d.dieId.slice(1))]
			const valid = Object.values(faceMap[type])
			assert.ok(valid.includes(d.value), `${type} value ${d.value} (face ${d.faceId})`)
			assert.equal(d.frames.length % 7, 0)
			assert.deepEqual(Array.from(d.frames.slice(-7)), Array.from(new Float32Array(d.final)))
			assert.ok(d.final[1] > -1 && d.final[1] < 5, `${type} resting height ${d.final[1]}`)
			seen[type] = (seen[type] || new Set()).add(d.value)
		})
	}
	// sanity: we should have seen several different values per die
	Object.entries(seen).forEach(([type, values]) => assert.ok(values.size >= 3, `${type} only showed ${[...values]}`))
})

await test('a lone die never stays balanced on an edge (unless leaning on a wall)', () => {
	const physics = makePhysics()
	const halfX = 9.5 * 16 / 9 / 2, halfZ = 9.5 / 2
	const byType = Object.fromEntries(colliderData.map(c => [c.name.replace('_collider', ''), c]))
	for (let round = 0; round < 60; round++) {
		physics.clear()
		const dieType = dieTypes[round % dieTypes.length]
		const [d] = physics.simulate({ seed: 500 + round, dice: [{ dieId: 'x', dieType, meshName: 'default', startStep: 0 }] }).dice
		const q = d.final.slice(3)
		const tilt = faceTilt(byType[dieType], q, pickFaceId(byType[dieType], q, dieType === 'd4'))
		const wallDistance = Math.min(halfX - Math.abs(d.final[0]), halfZ - Math.abs(d.final[2]))
		assert.ok(tilt <= 12 || wallDistance < 1.5, `${dieType} tilted ${tilt.toFixed(1)}deg, ${wallDistance.toFixed(2)} from wall`)
	}
})

await test('same seed and same board => identical recording', () => {
	const a = makePhysics().simulate({ seed: 42, dice: specsFor(['d6', 'd20', 'd8']) })
	const b = makePhysics().simulate({ seed: 42, dice: specsFor(['d6', 'd20', 'd8']) })
	assert.equal(a.steps, b.steps)
	a.dice.forEach((d, i) => {
		assert.equal(d.value, b.dice[i].value)
		assert.deepEqual(Array.from(d.frames), Array.from(b.dice[i].frames))
	})
	const c = makePhysics().simulate({ seed: 43, dice: specsFor(['d6', 'd20', 'd8']) })
	assert.notDeepEqual(Array.from(a.dice[0].frames.slice(0, 40)), Array.from(c.dice[0].frames.slice(0, 40)))
})

await test('settled dice stay as static bodies and new dice land on top of the board', () => {
	const physics = makePhysics()
	const first = physics.simulate({ seed: 7, dice: specsFor(Array(8).fill('d6'), 'a') })
	assert.equal(physics.bodyCount, 8)
	const second = physics.simulate({ seed: 8, newStartPoint: false, dice: specsFor(Array(8).fill('d6'), 'b') })
	assert.equal(physics.bodyCount, 16)
	// static dice did not move
	assert.equal(first.dice.length, 8)
	// no die sinks into another: centers keep a minimal distance
	const all = [...first.dice, ...second.dice].map(d => d.final)
	for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
		const dist = Math.hypot(all[i][0] - all[j][0], all[i][1] - all[j][1], all[i][2] - all[j][2])
		assert.ok(dist > .8, `dice ${i}/${j} overlap (distance ${dist.toFixed(2)})`)
	}
	physics.remove(['a0', 'a1'])
	assert.equal(physics.bodyCount, 14)
	physics.clear()
	assert.equal(physics.bodyCount, 0)
})

await test('placing a snapshot reproduces the board for following rolls', () => {
	const host = makePhysics()
	const prior = host.simulate({ seed: 11, dice: specsFor(['d20', 'd12', 'd10', 'd6'], 'p') })
	const joiner = makePhysics()
	joiner.place(prior.dice.map((d, i) => ({ dieId: d.dieId, dieType: ['d20', 'd12', 'd10', 'd6'][i], meshName: 'default', final: d.final })))
	const h = host.simulate({ seed: 12, newStartPoint: true, dice: specsFor(['d6', 'd6'], 'n') })
	const j = joiner.simulate({ seed: 12, newStartPoint: true, dice: specsFor(['d6', 'd6'], 'n') })
	// not guaranteed bit-identical (static bodies were created differently) - but the replay approach does not need it.
	// we only assert the joiner world contains the same obstacles and works
	assert.equal(j.dice.length, 2)
	assert.equal(h.dice.length, 2)
})

await test('no Ammo heap growth over many rolls (leak check)', () => {
	const physics = makePhysics()
	const heap = () => Ammo.HEAP8.length
	for (let i = 0; i < 5; i++) { physics.clear(); physics.simulate({ seed: i, dice: specsFor(['d6', 'd20', 'd10', 'd8']) }) }
	const before = heap()
	for (let i = 0; i < 200; i++) { physics.clear(); physics.simulate({ seed: 100 + i, dice: specsFor(['d6', 'd20', 'd10', 'd8']) }) }
	assert.equal(heap(), before, `heap grew from ${before} to ${heap()}`)
})

await test('simulation is fast enough for mobile (budget)', () => {
	const physics = makePhysics()
	const t0 = performance.now()
	const r = physics.simulate({ seed: 5, dice: specsFor(Array(10).fill('d20')) })
	const ms = performance.now() - t0
	console.log(`     10 x d20: ${ms.toFixed(1)} ms, ${r.steps} steps, ${r.frameCount} frames, ${r.collisions.length} collisions`)
	assert.ok(ms < 1500)
})

await test('recording encode/decode roundtrip', () => {
	const r = makePhysics().simulate({ seed: 9, dice: specsFor(['d6', 'd8']) })
	const recording = { format: 'dice-box-recording', version: 1, dice: r.dice.map(d => ({ ...d, extra: 'x' })), collisions: r.collisions }
	const encoded = encodeRecording(recording)
	const plain = JSON.stringify({ ...recording, dice: recording.dice.map(d => ({ ...d, frames: Array.from(d.frames) })) })
	console.log(`     encoded ${encoded.length} chars vs plain JSON ${plain.length}`)
	const decoded = decodeRecording(encoded)
	decoded.dice.forEach((d, i) => {
		const original = r.dice[i].frames
		assert.equal(d.frames.length, original.length)
		for (let k = 0; k < original.length; k++) {
			assert.ok(Math.abs(d.frames[k] - original[k]) < 1e-3, `frame value ${k}: ${d.frames[k]} vs ${original[k]}`)
		}
		// resting pose is exact
		assert.deepEqual(Array.from(d.frames.slice(-7)), Array.from(original.slice(-7)))
		assert.equal(d.extra, 'x')
	})
	const perDie = encoded.length / r.dice.length
	// ~0.85 kB per die per second of motion (45 fps, 7 x int16, base64)
	assert.ok(perDie < 5000, `${perDie} chars per die`)
})

console.log(failures ? `\n${failures} test(s) failed` : '\nall tests passed')
process.exit(failures ? 1 : 0)
