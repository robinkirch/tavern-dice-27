// Ammo physics world. Renderer-agnostic and worker-agnostic so it can be unit tested in Node.
//
// A roll is simulated completely in one go with a fixed time step. The result is a recording
// (transforms per frame + final transform + face value per die) that any client can play back.
// Settled dice stay in the world as static bodies so following rolls collide with them.
import { lerp, createRNG } from '../helpers/index.js'
import { pickFaceId, faceTilt } from '../helpers/faceValue.js'
import { STEP_RATE, FRAME_STRIDE, ARENA_SIZE } from './physicsConstants.js'

const STATIC_FLAG = 1 // btCollisionObject::CF_STATIC_OBJECT
const DISABLE_DEACTIVATION = 4
const COLLISION_COOLDOWN_STEPS = 6
const CALM_SPEED = .06
const CALM_TILT = .12
const CALM_STEPS = 30 // 1/3 s
const MAX_FLAT_TILT = 12 // degrees - more than that means "on an edge" unless something supports the die

export const defaultPhysicsOptions = {
	size: ARENA_SIZE,
	startingHeight: 8,
	spinForce: 6,
	throwForce: 5,
	gravity: 1,
	mass: 1,
	friction: .8,
	restitution: .1,
	linearDamping: .5,
	angularDamping: .4,
	settleTimeout: 5000,
	scale: 5,
	collisionThreshold: .1,
}

const PHYSICS_KEYS = Object.keys(defaultPhysicsOptions)

const pickPhysicsOptions = (options = {}) => {
	const out = {}
	PHYSICS_KEYS.forEach(key => {
		if (options[key] !== undefined && options[key] !== null) out[key] = options[key]
	})
	return out
}

// convert friendly integer config values into the values the simulation works with
export const computeConfig = (raw) => {
	const mass = 1 + raw.mass / 3 // never zero, high values flattened
	return {
		...raw,
		mass,
		// heavier objects get slightly stronger gravity so they feel heavier
		gravity: raw.gravity === 0 ? 0 : raw.gravity + raw.mass / 3,
		spinForce: raw.spinForce / 40,
		throwForce: raw.throwForce / 2 / mass * (1 + raw.scale / 6),
		startingHeight: raw.startingHeight < 1 ? 1 : raw.startingHeight,
	}
}

export function createPhysics(Ammo, { options = {}, aspect = 1 } = {}) {
	let raw = { ...defaultPhysicsOptions, ...pickPhysicsOptions(options) }
	let config = computeConfig(raw)
	let arenaAspect = aspect || 1
	let startPosition = null

	const colliders = {} // `${meshName}_${dieType}_collider` -> { hull, data }
	const faceMaps = {} // meshName -> { map, d4FaceDown }
	const dice = new Map() // dieId -> { body, motionState }
	const pointerIds = new Map() // Ammo pointer -> id (dice and box parts)
	let boxParts = []

	// reusable temporaries - never allocate Ammo objects inside loops
	const tmpVec = new Ammo.btVector3(0, 0, 0)
	const zeroVec = new Ammo.btVector3(0, 0, 0)
	const setVec = (x, y, z) => {
		tmpVec.setValue(x, y, z)
		return tmpVec
	}

	const collisionConfiguration = new Ammo.btDefaultCollisionConfiguration()
	const dispatcher = new Ammo.btCollisionDispatcher(collisionConfiguration)
	const broadphase = new Ammo.btDbvtBroadphase()
	const solver = new Ammo.btSequentialImpulseConstraintSolver()
	const world = new Ammo.btDiscreteDynamicsWorld(dispatcher, broadphase, solver, collisionConfiguration)
	world.setGravity(setVec(0, -9.81 * config.gravity, 0))

	const createBody = (shape, { mass = 0, pos = [0, 0, 0], quat = [0, 0, 0, 1], friction = config.friction, restitution = config.restitution } = {}) => {
		const transform = new Ammo.btTransform()
		transform.setIdentity()
		transform.setOrigin(setVec(pos[0], pos[1], pos[2]))
		const q = new Ammo.btQuaternion(quat[0], quat[1], quat[2], quat[3])
		transform.setRotation(q)
		Ammo.destroy(q)
		const motionState = new Ammo.btDefaultMotionState(transform)
		Ammo.destroy(transform)
		const inertia = new Ammo.btVector3(0, 0, 0)
		if (mass > 0) shape.calculateLocalInertia(mass, inertia)
		const info = new Ammo.btRigidBodyConstructionInfo(mass, motionState, shape, inertia)
		const body = new Ammo.btRigidBody(info)
		Ammo.destroy(info)
		Ammo.destroy(inertia)
		body.setFriction(friction)
		body.setRestitution(restitution)
		body.setDamping(config.linearDamping, config.angularDamping)
		return { body, motionState }
	}

	const destroyBody = ({ body, motionState, shape }) => {
		world.removeRigidBody(body)
		pointerIds.delete(Ammo.getPointer(body))
		Ammo.destroy(body)
		Ammo.destroy(motionState)
		if (shape) Ammo.destroy(shape)
	}

	const register = (id, entry) => {
		pointerIds.set(Ammo.getPointer(entry.body), id)
		world.addRigidBody(entry.body)
	}

	// ---- arena ------------------------------------------------------------
	const removeBox = () => {
		boxParts.forEach(destroyBody)
		boxParts = []
	}

	const buildBox = () => {
		removeBox()
		const size = config.size
		const width = size * arenaAspect
		const height = config.startingHeight + 10
		const parts = [
			// id, half extents, position
			['box_bottom', [width, 1, size], [0, -.5, 0]],
			['box_top', [width, 1, size], [0, height - .5, 0]],
			['box_wall_north', [width, height, 1], [0, 0, (size / -2) - .5]],
			['box_wall_south', [width, height, 1], [0, 0, (size / 2) + .5]],
			['box_wall_east', [1, height, size], [(width / -2) - .5, 0, 0]],
			['box_wall_west', [1, height, size], [(width / 2) + .5, 0, 0]],
		]
		parts.forEach(([id, half, pos]) => {
			const shape = new Ammo.btBoxShape(setVec(half[0], half[1], half[2]))
			const entry = createBody(shape, { pos })
			entry.shape = shape
			register(id, entry)
			boxParts.push(entry)
		})
	}

	const setStartPosition = (rng) => {
		const size = config.size
		const edgeOffset = .5
		const xMin = size * arenaAspect / 2 - edgeOffset
		const xMax = size * arenaAspect / -2 + edgeOffset
		const yMin = size / 2 - edgeOffset
		const yMax = size / -2 + edgeOffset
		const xEnvelope = lerp(xMin, xMax, rng())
		const yEnvelope = lerp(yMin, yMax, rng())
		const tossFromTop = Math.round(rng())
		const tossFromLeft = Math.round(rng())
		const tossX = Math.round(rng())
		startPosition = [
			// tossing on x axis then z is locked to top or bottom, otherwise x is locked to left or right
			tossX ? xEnvelope : tossFromLeft ? xMax : xMin,
			config.startingHeight,
			tossX ? tossFromTop ? yMax : yMin : yEnvelope
		]
	}

	// ---- models -------------------------------------------------------------
	const createConvexHull = (data) => {
		const hull = new Ammo.btConvexHullShape()
		const p = data.positions
		for (let i = 0; i < p.length; i += 3) {
			hull.addPoint(setVec(p[i], p[i + 1], p[i + 2]), i + 3 >= p.length)
		}
		const s = data.scaling || [1, 1, 1]
		hull.setLocalScaling(setVec(s[0] * config.scale, s[1] * config.scale, s[2] * config.scale))
		return hull
	}

	const loadModels = ({ meshName, colliders: modelData, colliderFaceMap, d4FaceDown = true }) => {
		modelData.forEach(model => {
			const key = `${meshName}_${model.name}`
			if (colliders[key]) return
			colliders[key] = {
				hull: createConvexHull(model),
				data: { positions: model.positions, indices: model.indices, scaling: model.scaling || [1, 1, 1], physicsMass: model.physicsMass },
			}
		})
		if (!colliders[`${meshName}_d100_collider`] && colliders[`${meshName}_d10_collider`]) {
			colliders[`${meshName}_d100_collider`] = colliders[`${meshName}_d10_collider`]
		}
		faceMaps[meshName] = { map: colliderFaceMap || {}, d4FaceDown }
	}

	const getCollider = (meshName, dieType) => {
		const collider = colliders[`${meshName}_${dieType}_collider`]
		if (!collider) throw new Error(`No collider loaded for ${meshName} ${dieType}`)
		return collider
	}

	const faceValue = (meshName, dieType, quat) => {
		const { data } = getCollider(meshName, dieType)
		const faces = faceMaps[meshName]
		const faceId = pickFaceId(data, quat, dieType === 'd4' && faces?.d4FaceDown)
		const value = faces?.map?.[dieType]?.[faceId]
		if (value === undefined) {
			console.error(`colliderFaceMap Error: No value found for ${dieType} mesh face ${faceId}`)
			return { value: 0, faceId }
		}
		return { value, faceId }
	}

	// ---- body state ---------------------------------------------------------
	const readTransform = (body) => {
		const t = body.getWorldTransform()
		const o = t.getOrigin()
		const r = t.getRotation()
		return [o.x(), o.y(), o.z(), r.x(), r.y(), r.z(), r.w()]
	}

	const makeStatic = (body) => {
		world.removeRigidBody(body)
		body.setLinearVelocity(zeroVec)
		body.setAngularVelocity(zeroVec)
		body.setMassProps(0, zeroVec)
		body.setCollisionFlags(body.getCollisionFlags() | STATIC_FLAG)
		world.addRigidBody(body)
	}

	const addStaticDie = ({ dieId, dieType, meshName, final }) => {
		if (dice.has(dieId)) removeDice([dieId])
		const { hull } = getCollider(meshName, dieType)
		const entry = createBody(hull, { mass: 0, pos: final.slice(0, 3), quat: final.slice(3, 7) })
		entry.body.setCollisionFlags(entry.body.getCollisionFlags() | STATIC_FLAG)
		register(dieId, entry)
		dice.set(dieId, entry)
	}

	const removeDice = (ids) => {
		ids.forEach(id => {
			const entry = dice.get(id)
			if (entry) {
				destroyBody(entry)
				dice.delete(id)
			}
		})
	}

	const clear = () => removeDice([...dice.keys()])

	// ---- simulation -----------------------------------------------------------
	/**
	 * @param {object} params
	 * @param {number} params.seed
	 * @param {boolean} params.newStartPoint
	 * @param {Array<{dieId:string, dieType:string, meshName:string, startStep:number}>} params.dice
	 */
	const simulate = ({ seed, newStartPoint = true, dice: specs }) => {
		const rng = createRNG(seed)
		if (newStartPoint || !startPosition) setStartPosition(rng)
		const sp = startPosition
		const queue = [...specs].sort((a, b) => a.startStep - b.startStep)
		const timeoutSteps = Math.ceil(raw.settleTimeout / 1000 * STEP_RATE)
		const lastStart = queue.length ? queue[queue.length - 1].startStep : 0
		const hardCap = lastStart + timeoutSteps + STEP_RATE
		const dt = 1 / STEP_RATE
		const threshold = raw.collisionThreshold

		const active = []
		const results = []
		const collisions = []
		const lastHit = new Map()
		let step = 0
		let next = 0

		const record = (die, transform = readTransform(die.body)) => {
			for (let i = 0; i < 7; i++) die.frames.push(transform[i])
		}

		const spawn = (spec) => {
			const { hull, data } = getCollider(spec.meshName, spec.dieType)
			const mass = (data.physicsMass || .1) * config.mass * config.scale
			const entry = createBody(hull, {
				mass,
				pos: sp,
				quat: [lerp(-1.5, 1.5, rng()), lerp(-1.5, 1.5, rng()), lerp(-1.5, 1.5, rng()), -1],
			})
			const body = entry.body
			body.setActivationState(DISABLE_DEACTIVATION)
			register(spec.dieId, entry)
			dice.set(spec.dieId, entry)

			// throw
			body.setLinearVelocity(setVec(
				lerp(-sp[0] * .5, -sp[0] * config.throwForce, rng()),
				lerp(-sp[1], -sp[1] * 2, rng()),
				lerp(-sp[2] * .5, -sp[2] * config.throwForce, rng()),
			))
			const flippy = rng() > .5 ? 1 : -1
			const spinny = lerp(config.spinForce * .5, config.spinForce, rng())
			// power curve envelope for the spin based on scale and mass
			const scale = Math.abs(config.scale - 1) + config.scale * config.scale * (mass / config.mass) * .75
			const impulse = new Ammo.btVector3(spinny * flippy, spinny * -flippy, spinny * flippy)
			body.applyImpulse(impulse, setVec(scale, scale, scale))
			Ammo.destroy(impulse)

			const die = { spec, body, age: 0, startFrame: step / FRAME_STRIDE, frames: [] }
			record(die)
			active.push(die)
		}

		// a die momentarily balanced on an edge must not be frozen there
		const isStable = (die) => {
			if (supported.has(die.spec.dieId)) return true
			const { data } = getCollider(die.spec.meshName, die.spec.dieType)
			const q = readTransform(die.body).slice(3, 7)
			const down = die.spec.dieType === 'd4' && faceMaps[die.spec.meshName]?.d4FaceDown
			return faceTilt(data, q, pickFaceId(data, q, down)) <= MAX_FLAT_TILT
		}

		const settle = (die) => {
			makeStatic(die.body)
			const final = readTransform(die.body)
			record(die, final)
			const { value, faceId } = faceValue(die.spec.meshName, die.spec.dieType, final.slice(3, 7))
			results.push({
				dieId: die.spec.dieId,
				startFrame: die.startFrame,
				frames: new Float32Array(die.frames),
				final,
				value,
				faceId,
			})
		}

		// ids of bodies that touch something other than the floor (another die or a wall) this step
		const supported = new Set()

		const detectCollisions = () => {
			supported.clear()
			const count = dispatcher.getNumManifolds()
			for (let i = 0; i < count; i++) {
				const manifold = dispatcher.getManifoldByIndexInternal(i)
				const contacts = manifold.getNumContacts()
				if (!contacts) continue
				const body0 = Ammo.castObject(manifold.getBody0(), Ammo.btRigidBody)
				const body1 = Ammo.castObject(manifold.getBody1(), Ammo.btRigidBody)
				const id0 = pointerIds.get(Ammo.getPointer(body0))
				const id1 = pointerIds.get(Ammo.getPointer(body1))
				if (id1 !== 'box_bottom') supported.add(id0)
				if (id0 !== 'box_bottom') supported.add(id1)
				const v0 = body0.getLinearVelocity()
				const v0x = v0.x(), v0y = v0.y(), v0z = v0.z()
				const v1 = body1.getLinearVelocity()
				const rx = v0x - v1.x(), ry = v0y - v1.y(), rz = v0z - v1.z()
				let force = 0
				for (let j = 0; j < contacts; j++) {
					const point = manifold.getContactPoint(j)
					if (point.getDistance() < 0) {
						const n = point.get_m_normalWorldOnB()
						force += Math.abs(n.x() * rx + n.y() * ry + n.z() * rz)
					}
				}
				if (force <= threshold) continue
				const a = id0
				const b = id1
				const key = a < b ? `${a}|${b}` : `${b}|${a}`
				const last = lastHit.get(key)
				if (last !== undefined && step - last < COLLISION_COOLDOWN_STEPS) continue
				lastHit.set(key, step)
				collisions.push({ frame: step / FRAME_STRIDE, a, b, force })
			}
		}

		while ((next < queue.length || active.length) && step <= hardCap) {
			while (next < queue.length && queue[next].startStep <= step) {
				spawn(queue[next++])
			}
			world.stepSimulation(dt, 0)
			step++
			detectCollisions()
			for (let i = active.length - 1; i >= 0; i--) {
				const die = active[i]
				die.age++
				const speed = die.body.getLinearVelocity().length()
				const tilt = die.body.getAngularVelocity().length()
				// rounder dice (d10, d12) keep rocking slightly forever - accept a calm period as rest too
				die.calmSteps = speed < CALM_SPEED && tilt < CALM_TILT ? (die.calmSteps || 0) + 1 : 0
				const resting = (speed < .01 && tilt < .005) || die.calmSteps >= CALM_STEPS
				if ((resting && isStable(die)) || die.age >= timeoutSteps) {
					settle(die)
					active.splice(i, 1)
				}
			}
			if (step % FRAME_STRIDE === 0) active.forEach(die => record(die))
		}
		// safety net, should never be needed thanks to timeoutSteps
		active.forEach(settle)

		const frameCount = results.reduce((max, r) => Math.max(max, r.startFrame + r.frames.length / 7), 0)
		return { seed, steps: step, frameCount, startPosition: sp, dice: results, collisions }
	}

	// ---- config -----------------------------------------------------------------
	const updateConfig = (options) => {
		raw = { ...raw, ...pickPhysicsOptions(options) }
		config = computeConfig(raw)
		world.setGravity(setVec(0, -9.81 * config.gravity, 0))
		Object.values(colliders).forEach(({ hull, data }) => {
			const s = data.scaling
			hull.setLocalScaling(setVec(s[0] * config.scale, s[1] * config.scale, s[2] * config.scale))
		})
		buildBox()
	}

	const setArena = (newAspect) => {
		if (!newAspect || newAspect === arenaAspect) return
		arenaAspect = newAspect
		startPosition = null
		buildBox()
	}

	// free every Ammo object owned by this world (the worker normally just terminates)
	const destroy = () => {
		clear()
		removeBox()
		const hulls = new Set(Object.values(colliders).map(c => c.hull))
		hulls.forEach(hull => Ammo.destroy(hull))
		Object.keys(colliders).forEach(key => delete colliders[key])
		;[world, solver, broadphase, dispatcher, collisionConfiguration, tmpVec, zeroVec].forEach(o => Ammo.destroy(o))
	}

	buildBox()

	return {
		destroy,
		loadModels,
		simulate,
		place: (list) => list.forEach(addStaticDie),
		remove: removeDice,
		clear,
		updateConfig,
		setArena,
		get arena() { return { size: config.size, aspect: arenaAspect } },
		get bodyCount() { return dice.size },
	}
}
