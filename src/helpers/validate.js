// Validation for data received from other players (recordings, operations, snapshots).
// Everything coming over the network is untrusted: it is whitelisted, bounded and type checked
// before it touches internal state, fetch URLs or the workers.
import { FLOATS_PER_FRAME, FRAME_RATE } from '../components/physicsConstants.js'

export const LIMITS = {
	maxDice: 300,
	maxSecondsPerDie: 60,
	maxCollisions: 10000,
	maxIdLength: 100,
	maxOpIds: 1000,
}

const NAME = /^[A-Za-z0-9_-]{1,64}$/ // theme / mesh names end up in URLs and mesh names
const ID = /^[A-Za-z0-9_.:~-]{1,100}$/
const COLOR = /^#?[0-9a-fA-F]{3,8}$/
const SIDES = /^[A-Za-z0-9]{1,16}$/
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const COLOR_SUFFIXES = new Set(['', '_light', '_dark'])

class ValidationError extends Error {
	constructor(message) {
		super(`dice-box: rejected remote data - ${message}`)
		this.name = 'DiceBoxValidationError'
	}
}

const fail = (message) => { throw new ValidationError(message) }
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const finite = (v) => typeof v === 'number' && Number.isFinite(v)

const id = (v, what) => {
	if (typeof v !== 'string' || !ID.test(v) || FORBIDDEN_KEYS.has(v)) fail(`invalid ${what}`)
	return v
}
const name = (v, what) => {
	if (typeof v !== 'string' || !NAME.test(v)) fail(`invalid ${what}`)
	return v
}
const optionalName = (v, what) => v === undefined ? undefined : name(v, what)
const color = (v) => (typeof v === 'string' && COLOR.test(v) ? v : undefined)
const sides = (v) => {
	if (Number.isInteger(v) && v > 0 && v <= 10000) return v
	if (typeof v === 'string' && SIDES.test(v)) return v
	fail('invalid sides')
}
const number = (v, what, { min = -1e9, max = 1e9 } = {}) => {
	if (!finite(v) || v < min || v > max) fail(`invalid ${what}`)
	return v
}
const optionalNumber = (v, what, range) => v === undefined || v === null ? undefined : number(v, what, range)

// rollIds become object keys - only plain numbers or short safe strings
export const safeRollId = (v) => {
	if (Number.isInteger(v) && v >= 0 && v < 1e9) return v
	if (typeof v === 'string' && ID.test(v) && !FORBIDDEN_KEYS.has(v)) return v
	return undefined
}

const transform = (v, what) => {
	if (!Array.isArray(v) || v.length !== FLOATS_PER_FRAME || !v.every(finite)) fail(`invalid ${what}`)
	return v.slice()
}

const frames = (v, frameRate) => {
	const maxLength = LIMITS.maxSecondsPerDie * frameRate * FLOATS_PER_FRAME
	let out
	if (v instanceof Float32Array) out = v
	else if (Array.isArray(v)) out = Float32Array.from(v)
	else if (v === undefined || v === null) out = new Float32Array(0)
	else fail('invalid frames')
	if (out.length % FLOATS_PER_FRAME !== 0 || out.length > maxLength) fail('invalid frame count')
	for (let i = 0; i < out.length; i++) if (!Number.isFinite(out[i])) fail('non-finite frame data')
	return out
}

const die = (d, frameRate) => {
	if (!isObject(d)) fail('invalid die')
	const virtual = d.virtual === true
	const out = {
		dieId: id(d.dieId, 'dieId'),
		value: number(d.value, 'value', { min: -1e6, max: 1e6 }),
		startFrame: number(d.startFrame, 'startFrame', { min: 0, max: LIMITS.maxSecondsPerDie * frameRate * LIMITS.maxDice }),
	}
	if (virtual) {
		out.virtual = true
		out.frames = new Float32Array(0)
		out.final = null
		return out
	}
	out.sides = sides(d.sides)
	out.dieType = typeof d.dieType === 'string' && SIDES.test(d.dieType) ? d.dieType : fail('invalid dieType')
	out.theme = name(d.theme, 'theme')
	out.meshName = name(d.meshName, 'meshName')
	out.themeColor = color(d.themeColor) || '#ffffff'
	out.colorSuffix = COLOR_SUFFIXES.has(d.colorSuffix ?? '') ? (d.colorSuffix ?? '') : fail('invalid colorSuffix')
	if (d.partnerOf !== undefined) out.partnerOf = id(d.partnerOf, 'partnerOf')
	out.final = transform(d.final, 'final transform')
	if (d.frames !== undefined) out.frames = frames(d.frames, frameRate)
	return out
}

const roll = (r) => {
	if (!isObject(r)) fail('invalid roll')
	const out = {
		sides: sides(r.sides),
		dieType: typeof r.dieType === 'string' && SIDES.test(r.dieType) ? r.dieType : fail('invalid dieType'),
		dieId: id(r.dieId, 'dieId'),
		groupUid: id(r.groupUid, 'groupUid'),
		theme: optionalName(r.theme, 'theme'),
		themeColor: color(r.themeColor),
		meshName: optionalName(r.meshName, 'meshName'),
		value: optionalNumber(r.value, 'value', { min: -1e6, max: 1e6 }),
	}
	const rollId = safeRollId(r.rollId)
	if (rollId !== undefined) out.rollId = rollId
	if (r.partnerDieId !== undefined) out.partnerDieId = id(r.partnerDieId, 'partnerDieId')
	if (typeof r.data === 'string' && r.data.length <= 32) out.data = r.data
	return out
}

const group = (g) => {
	if (!isObject(g)) fail('invalid group')
	const out = {
		uid: id(g.uid, 'group uid'),
		sides: sides(g.sides),
		qty: number(g.qty, 'qty', { min: 0, max: LIMITS.maxDice }),
		modifier: optionalNumber(g.modifier, 'modifier', { min: -1e6, max: 1e6 }) ?? 0,
	}
	if (g.theme !== undefined) out.theme = name(g.theme, 'theme')
	if (color(g.themeColor)) out.themeColor = g.themeColor
	if (typeof g.data === 'string' && g.data.length <= 32) out.data = g.data
	return out
}

const list = (v, what, max, fn) => {
	if (!Array.isArray(v)) fail(`${what} must be an array`)
	if (v.length > max) fail(`too many ${what}`)
	return v.map(fn)
}

// every roll must point at a die and a group that are part of the same payload
const checkReferences = (dice, rolls, groups) => {
	const dieIds = new Set(dice.map(d => d.dieId))
	const groupUids = new Set(groups.map(g => g.uid))
	if (dieIds.size !== dice.length) fail('duplicate dieId')
	rolls.forEach(r => {
		if (!dieIds.has(r.dieId)) fail(`roll references unknown die ${r.dieId}`)
		if (r.partnerDieId && !dieIds.has(r.partnerDieId)) fail(`roll references unknown partner die ${r.partnerDieId}`)
		if (!groupUids.has(r.groupUid)) fail(`roll references unknown group ${r.groupUid}`)
	})
}

const arena = (a) => isObject(a) ? { size: number(a.size, 'arena size', { min: 0, max: 1000 }), aspect: number(a.aspect, 'arena aspect', { min: .05, max: 50 }) } : undefined

export function sanitizeRecording(rec) {
	if (!isObject(rec)) fail('recording must be an object')
	const frameRate = finite(rec.frameRate) && rec.frameRate >= 1 && rec.frameRate <= 240 ? rec.frameRate : FRAME_RATE
	const dice = list(rec.dice, 'dice', LIMITS.maxDice, d => die(d, frameRate))
	if (dice.some(d => !d.virtual && !d.frames)) fail('die without frames')
	const rolls = list(rec.rolls, 'rolls', LIMITS.maxDice, roll)
	const groups = list(rec.groups, 'groups', LIMITS.maxDice, group)
	const collisions = list(rec.collisions || [], 'collisions', LIMITS.maxCollisions, c => {
		if (!isObject(c)) fail('invalid collision')
		return { frame: number(c.frame, 'collision frame', { min: 0, max: 1e7 }), a: String(c.a).slice(0, LIMITS.maxIdLength), b: String(c.b).slice(0, LIMITS.maxIdLength), force: number(c.force, 'collision force', { min: 0, max: 1e9 }) }
	}).sort((x, y) => x.frame - y.frame)
	checkReferences(dice, rolls, groups)
	// never trust the claimed duration - it drives the safety timer
	const endFrame = dice.reduce((max, d) => Math.max(max, d.startFrame + Math.max((d.frames?.length || 0) / FLOATS_PER_FRAME - 1, 0)), 0)
	return {
		format: rec.format,
		version: rec.version,
		id: id(rec.id, 'recording id'),
		clientId: typeof rec.clientId === 'string' ? rec.clientId.slice(0, LIMITS.maxIdLength) : undefined,
		createdAt: optionalNumber(rec.createdAt, 'createdAt', { min: 0, max: 1e14 }),
		mode: rec.mode === 'roll' ? 'roll' : rec.mode === 'add' ? 'add' : fail('invalid mode'),
		seed: optionalNumber(rec.seed, 'seed', { min: 0, max: 2 ** 32 }),
		notation: typeof rec.notation === 'string' ? rec.notation.slice(0, 500) : undefined,
		theme: optionalName(rec.theme, 'theme'),
		themeColor: color(rec.themeColor),
		baseRevision: optionalNumber(rec.baseRevision, 'baseRevision', { min: 0, max: 1e12 }),
		arena: arena(rec.arena),
		frameRate,
		duration: Math.ceil(endFrame / frameRate * 1000),
		dice,
		rolls,
		groups,
		collisions,
	}
}

export function sanitizeRemove(op) {
	return {
		type: 'remove',
		id: id(op.id, 'operation id'),
		baseRevision: optionalNumber(op.baseRevision, 'baseRevision', { min: 0, max: 1e12 }),
		dieIds: list(op.dieIds, 'dieIds', LIMITS.maxDice, v => id(v, 'dieId')),
	}
}

export function sanitizeClear(op) {
	return {
		type: 'clear',
		id: id(op.id, 'operation id'),
		baseRevision: optionalNumber(op.baseRevision, 'baseRevision', { min: 0, max: 1e12 }),
	}
}

export function sanitizeSnapshot(snap) {
	if (!isObject(snap)) fail('snapshot must be an object')
	const dice = list(snap.dice, 'dice', LIMITS.maxDice, d => die({ ...d, frames: undefined }, FRAME_RATE))
	const rolls = list(snap.rolls, 'rolls', LIMITS.maxDice, roll)
	const groups = list(snap.groups, 'groups', LIMITS.maxDice, group)
	checkReferences(dice, rolls, groups)
	return {
		format: snap.format,
		version: snap.version,
		revision: number(snap.revision, 'revision', { min: 0, max: 1e12 }),
		arena: arena(snap.arena),
		opIds: list(snap.opIds || [], 'opIds', LIMITS.maxOpIds, v => id(v, 'op id')),
		dice,
		rolls,
		groups,
	}
}
