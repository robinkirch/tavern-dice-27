// Thin message wrapper around physicsCore. Every request carries an id and gets exactly one reply.
import AmmoJS from '../ammo/ammo.wasm.es.js'
import { createPhysics } from './physicsCore.js'

let physics

const handlers = {
	async init({ options, aspect }) {
		const Ammo = await new AmmoJS({
			locateFile: () => `${options.origin + options.assetPath}ammo/ammo.wasm.wasm`
		})
		physics = createPhysics(Ammo, { options, aspect })
	},
	loadModels: (payload) => physics.loadModels(payload),
	simulate: (payload) => physics.simulate(payload),
	place: (payload) => physics.place(payload),
	remove: (payload) => physics.remove(payload),
	clear: () => physics.clear(),
	updateConfig: (payload) => physics.updateConfig(payload),
	setArena: (payload) => physics.setArena(payload),
}

self.onmessage = async (e) => {
	const { id, action, payload } = e.data
	try {
		const handler = handlers[action]
		if (!handler) throw new Error(`Unknown physics action: ${action}`)
		const result = await handler(payload)
		const transfer = action === 'simulate' ? result.dice.map(d => d.frames.buffer) : []
		self.postMessage({ id, result }, transfer)
	} catch (error) {
		self.postMessage({ id, error: error?.message || String(error) })
	}
}
