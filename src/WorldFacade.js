import { createCanvas } from './components/world/canvas'
import PhysicsWorker from './components/physics.worker.js?worker&inline'
import { createRpc } from './helpers/rpc'
import { completeFaceMap } from './helpers/faceValue'
import { createSerialQueue, Random, hexToRGB, webgl_support, randomSeed, createUUID } from './helpers'
import {
	encodeRecording, decodeRecording, assertFormat,
	RECORDING_FORMAT, SNAPSHOT_FORMAT, FORMAT_VERSION
} from './helpers/recording'
import { FRAME_RATE, FRAME_STRIDE, ARENA_SIZE, startStepFor } from './components/physicsConstants'
import { sanitizeRecording, sanitizeRemove, sanitizeClear, sanitizeSnapshot } from './helpers/validate'

const isCoarsePointer = () => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
const windowDpr = () => (typeof window !== 'undefined' && window.devicePixelRatio) || 1
const MAX_REMEMBERED_OPS = 500

const defaultOptions = {
	id: undefined, // canvas id - generated per instance when not set
	container: null,
	enableShadows: true, // do dice cast shadows onto DiceBox mesh?
	shadowTransparency: .8,
	shadowMapSize: undefined, // default: 1024 on touch devices, 2048 otherwise
	lightIntensity: 1,
	delay: 10, // ms between dice of one roll
	scale: 5, // scale the dice
	theme: 'default', // can be a hex color or a pre-defined theme such as 'purpleRock'
	preloadThemes: [],
	externalThemes: {}, // point to CDN paths
	themeColor: '#2e8555', // used for color values or named theme variants
	offscreen: true, // use OffscreenCanvas (rendering in a worker) when the browser supports it
	assetPath: '/assets/dice-box/', // path to 'ammo' and 'themes' folders
	origin: typeof window !== "undefined" ? window.location.origin : "",
	suspendSimulation: false,
	arenaAspect: null, // fixed width/depth ratio of the dice box. REQUIRED for multiplayer (same value on every client). null = follow canvas
	devicePixelRatio: undefined, // render resolution multiplier. default: window.devicePixelRatio capped at maxDevicePixelRatio
	maxDevicePixelRatio: 2,
	preserveDrawingBuffer: false, // set true if you need canvas.toDataURL() screenshots
	collisionThreshold: .1, // minimum impact force reported to onCollision
	clientId: undefined, // identifies this box in recordings - generated when not set
}

const CALLBACKS = ['onCollision', 'onBeforeRoll', 'onDieComplete', 'onRollComplete', 'onRemoveComplete', 'onThemeConfigLoaded', 'onThemeLoaded', 'onRollRecorded', 'onOperation', 'onDesync']

// strip internal fields before handing roll objects to user callbacks
const publicRoll = ({ collectionId, meshName, groupUid, ...rest }) => rest

class WorldFacade {
	rollCollectionData = {}
	rollGroupData = {}
	rollDiceData = {}
	themeData = []
	themesLoadedData = {}
	isVisible = false
	#collectionIndex = 0
	#groupIndex = 0
	#rollIndex = 0
	#dieIndex = 0
	#groupUidIndex = 0
	#renderer
	#physics
	#physicsReady = Promise.resolve()
	#webgl_support = true
	#opQueue = createSerialQueue()
	#themeQueue = createSerialQueue()
	#loadedMeshes = {}
	#board = new Map() // dieId -> resting die (what a snapshot contains)
	#groupUids = new Map() // group uid -> local group id
	#pendingValues = new Map() // rollId -> final value of a roll that is still animating
	#appliedOps = [] // ids of applied operations (recordings, removals, clears) for de-duplication
	#revision = 0
	#playbackHandlers = null
	#playing = false
	#resizeObserver
	#visibilityHandler
	#windowResizeHandler
	#lastSize = { width: 0, height: 0 }
	noop = () => {}

	constructor(options = {}) {
		// allow for deprecated (selector, config) signature with a warning
		if (arguments.length === 2 && typeof arguments[0] === 'string' && typeof arguments[1] === 'object') {
			console.warn(`You are using the old API. Dicebox constructor accepts a config object as it's only argument. Please read the v1.1.0 docs at https://fantasticdice.games/docs/usage/config`)
			options = { ...arguments[1], container: arguments[0] }
		}

		if (typeof options !== 'object' || options === null) {
			throw new Error('Config options should be an object. Config reference: https://fantasticdice.games/docs/usage/config#configuration-options')
		}

		const boxOptions = { ...options }
		CALLBACKS.forEach(name => {
			this[name] = options[name] || this.noop
			delete boxOptions[name]
		})

		this.config = { ...defaultOptions, ...boxOptions }
		this.config.id = this.config.id || `dice-canvas-${createUUID().slice(0, 8)}`
		this.config.clientId = this.config.clientId || createUUID()
		if (this.config.shadowMapSize === undefined) this.config.shadowMapSize = isCoarsePointer() ? 1024 : 2048
		if (this.config.devicePixelRatio === undefined) this.config.devicePixelRatio = Math.min(windowDpr(), this.config.maxDevicePixelRatio)

		if (webgl_support()) {
			this.canvas = createCanvas({
				selector: this.config.container,
				id: this.config.id
			})
			this.isVisible = true
		} else {
			this.#webgl_support = false
		}

		// kept for backwards compatibility
		this.loadThemeQueue = this.#themeQueue
	}

	// ---- setup ------------------------------------------------------------------
	#rendererOptions() {
		// only structured-clone friendly values go to the renderer
		const { container, ...rest } = this.config
		return rest
	}

	#arenaAspect() {
		if (this.config.arenaAspect) return this.config.arenaAspect
		const { clientWidth = 0, clientHeight = 0 } = this.canvas || {}
		return clientWidth && clientHeight ? clientWidth / clientHeight : 1
	}

	get arena() {
		return { size: ARENA_SIZE, aspect: this.#arenaAspect() }
	}

	#loadPhysics() {
		this.#physics = createRpc(new PhysicsWorker())
		this.#physicsReady = this.#physics.call('init', {
			options: this.config,
			aspect: this.#arenaAspect(),
		})
	}

	async #loadRenderer() {
		const events = {
			onDieSettled: (dieId) => this.#playbackHandlers?.onDieSettled(dieId),
			onCollision: (c) => this.#playbackHandlers?.onCollision(c),
		}
		const base = {
			canvas: this.canvas,
			width: this.canvas?.clientWidth || 300,
			height: this.canvas?.clientHeight || 150,
			options: this.#rendererOptions(),
			events,
		}
		if (!this.#webgl_support) {
			console.warn('This browser does not support WebGL which is required for 3D rendering. Falling back to random number generator')
			const { default: NullRenderer } = await import('./components/NullRenderer')
			this.#renderer = new NullRenderer(base)
		} else if (typeof OffscreenCanvas !== 'undefined' && 'transferControlToOffscreen' in this.canvas && this.config.offscreen) {
			const { default: RendererProxy } = await import('./components/RendererProxy')
			this.#renderer = new RendererProxy(base)
		} else {
			if (this.config.offscreen) {
				console.warn("This browser does not support OffscreenCanvas. Using standard canvas fallback.")
				this.config.offscreen = false
			}
			const { default: Renderer } = await import('./components/Renderer')
			this.#renderer = new Renderer(base)
		}
		await this.#renderer.init()
	}

	async init() {
		if (this.#webgl_support) {
			this.#loadPhysics()
		}
		await this.#loadRenderer()
		await this.#physicsReady
		this.#watchLayout()
		this.#watchVisibility()

		await this.#queueTheme(this.config.theme)
		this.config.preloadThemes.forEach(theme => {
			this.#queueTheme(theme).catch(error => console.error(error))
		})

		return this
	}

	// ---- layout / mobile -------------------------------------------------------------
	#applySize() {
		if (!this.canvas || !this.#renderer) return
		const width = this.canvas.clientWidth
		const height = this.canvas.clientHeight
		if (!width || !height) return // hidden
		const devicePixelRatio = Math.min(windowDpr(), this.config.maxDevicePixelRatio)
		if (width === this.#lastSize.width && height === this.#lastSize.height && devicePixelRatio === this.config.devicePixelRatio) return
		this.#lastSize = { width, height }
		this.config.devicePixelRatio = devicePixelRatio
		this.#renderer.resize({ width, height, devicePixelRatio })
		if (!this.config.arenaAspect) {
			const aspect = width / height
			this.#renderer.setArena(aspect)
			this.#physics?.call('setArena', aspect)
		}
	}

	#watchLayout() {
		if (!this.canvas || this.#resizeObserver || this.#windowResizeHandler) return
		let frame
		const schedule = () => {
			cancelAnimationFrame(frame)
			frame = requestAnimationFrame(() => this.#applySize())
		}
		if (typeof ResizeObserver !== 'undefined') {
			this.#resizeObserver = new ResizeObserver(schedule)
			this.#resizeObserver.observe(this.canvas)
		}
		// dpr changes (zoom, moving window between screens) don't trigger ResizeObserver
		this.#windowResizeHandler = schedule
		window.addEventListener('resize', schedule)
		this.#applySize()
	}

	#watchVisibility() {
		if (typeof document === 'undefined' || this.#visibilityHandler) return
		// requestAnimationFrame stops in background tabs - jump to the end so the queue keeps moving
		this.#visibilityHandler = () => {
			if (document.hidden && this.#playing) this.#renderer.finish()
		}
		document.addEventListener('visibilitychange', this.#visibilityHandler)
	}

	/** @deprecated resizing is automatic now (ResizeObserver). Kept for compatibility. */
	resizeWorld() {
		this.#lastSize = { width: 0, height: 0 }
		this.#applySize()
		return this
	}

	// ---- themes ---------------------------------------------------------------------
	#queueTheme(theme) {
		return this.#themeQueue.push(() => this.loadTheme(theme))
	}

	async #fetchJson(url, what) {
		const resp = await fetch(url)
		if (!resp.ok) {
			throw new Error(`Unable to fetch ${what}: '${url}'. Request rejected with status ${resp.status}: ${resp.statusText}`)
		}
		const contentType = resp.headers.get("content-type")
		if ((contentType && contentType.indexOf("application/json") !== -1) || resp.type === 'basic' || resp.type === 'cors') {
			return resp.json()
		}
		throw new Error(`Incorrect contentType: ${contentType}. Expected "application/json"`)
	}

	// fetch the theme config and return a themeData object
	async getThemeConfig(theme) {
		let basePath = `${this.config.origin}${this.config.assetPath}themes/${theme}`
		if (this.config.externalThemes[theme]) {
			basePath = this.config.externalThemes[theme]
		}

		const themeData = await this.#fetchJson(`${basePath}/theme.config.json`, `config file for theme '${theme}'`)

		let meshName = 'default'
		let meshFilePath = `${this.config.origin}${this.config.assetPath}themes/default/default.json`

		if (themeData.hasOwnProperty('meshFile')) {
			meshName = themeData.meshFile.replace(/(.*)\..{2,4}$/, '$1')
			meshFilePath = `${basePath}/${themeData.meshFile}`
		}

		if (!themeData.hasOwnProperty('diceAvailable')) {
			throw new Error('A theme must indicate which dice are available by defining "diceAvailable".')
		}

		// a theme that extends another theme adds its dice to the parent ("diceExtended")
		if (themeData.hasOwnProperty("extends")) {
			const target = await this.loadTheme(themeData.extends)
			if (!target) {
				throw new Error(`Theme '${theme}' extends '${themeData.extends}' which could not be loaded.`)
			}
			if (target.hasOwnProperty("extends")) {
				throw new Error('Cannot extend a theme that extends another theme.')
			}
			const newDice = {}
			themeData.diceAvailable.forEach(die => {
				newDice[die] = themeData.systemName
			})
			target.diceExtended = { ...target.diceExtended, ...newDice }
			this.config.theme = themeData.extends
		}

		Object.assign(themeData, { basePath, meshFilePath, meshName, theme })
		return themeData
	}

	async loadTheme(theme) {
		if (this.themesLoadedData[theme]) {
			return this.themesLoadedData[theme]
		}

		let themeConfig
		try {
			themeConfig = await this.getThemeConfig(theme)
		} catch (error) {
			console.error(error)
			return
		}
		this.themesLoadedData[theme] = themeConfig
		this.onThemeConfigLoaded(themeConfig)

		const { meshName, meshFilePath, basePath, material } = themeConfig
		let modelData
		if (!this.#loadedMeshes[meshName] && this.#webgl_support) {
			modelData = await this.#fetchJson(meshFilePath, '3D mesh file')
			if (!modelData.colliderFaceMap) {
				throw new Error(`'colliderFaceMap' data not found in ${meshFilePath}. Without the colliderFaceMap data dice values can not be resolved.`)
			}
			const colliders = modelData.meshes.filter(model => model.name.includes("collider"))
			if (!colliders.length) {
				throw new Error("No colliders found in the 3D mesh file. Low poly colliders are expected to be in the same file as the high poly dice and the mesh name contains the word 'collider'")
			}
			this.#loadedMeshes[meshName] = true
			await this.#physics.call('loadModels', {
				meshName,
				colliders: colliders.map(({ name, positions, indices, scaling, physicsMass }) => ({ name, positions, indices, scaling, physicsMass })),
				colliderFaceMap: completeFaceMap(modelData.colliderFaceMap, modelData.meshes.map(m => m.name)),
				d4FaceDown: themeConfig.d4FaceDown ?? true,
			})
		}

		await this.#renderer.loadTheme({ theme, basePath, material, meshName, modelData })
		this.onThemeLoaded(themeConfig)
		return themeConfig
	}

	async updateConfig(options) {
		const prevAspect = this.#arenaAspect()
		const newConfig = { ...this.config, ...options }
		this.config = newConfig

		if (options.theme) {
			const themeData = await this.#queueTheme(newConfig.theme)
			if (themeData?.hasOwnProperty("extends")) {
				this.config.theme = themeData.extends
			}
		}

		await this.#renderer.updateConfig(this.#rendererOptions())
		if (this.#physics) {
			await this.#physics.call('updateConfig', this.config)
		}
		const aspect = this.#arenaAspect()
		if (aspect !== prevAspect) {
			await this.#renderer.setArena(aspect)
			await this.#physics?.call('setArena', aspect)
		}
		return this
	}

	// ---- visibility -----------------------------------------------------------------
	hide(className) {
		if (className) {
			this.canvas.dataset.hideClass = className
			this.canvas.classList.add(className)
		} else {
			this.canvas.style.display = 'none'
		}
		this.isVisible = false
		return this
	}

	show() {
		const hideClass = this.canvas.dataset?.hideClass
		if (hideClass) {
			delete this.canvas.dataset.hideClass
			this.canvas.classList.remove(hideClass)
		} else {
			this.canvas.style.display = 'block'
		}
		this.isVisible = true
		this.resizeWorld()
		return this
	}

	// ---- public board operations (all queued) ----------------------------------------
	roll(notation, { theme = this.config.theme, themeColor = this.config.themeColor, newStartPoint = true } = {}) {
		return this.#opQueue.push(() => this.#localRoll('roll', notation, { theme, themeColor, newStartPoint }))
	}

	add(notation, { theme = this.config.theme, themeColor = this.config.themeColor, newStartPoint = true } = {}) {
		return this.#opQueue.push(() => this.#localRoll('add', notation, { theme, themeColor, newStartPoint }))
	}

	reroll(notation, { remove = false, hide = false, newStartPoint = true } = {}) {
		const rollArray = Array.isArray(notation) ? notation : [notation]
		const cleanNotation = rollArray.map(({ value, dieId, ...rest }) => rest)
		if (remove === true) {
			this.remove(cleanNotation, { hide })
		}
		return this.add(cleanNotation, { newStartPoint })
	}

	remove(notation, { hide = false } = {}) {
		const rollArray = Array.isArray(notation) ? notation : [notation]
		return this.#opQueue.push(() => {
			const dieIds = rollArray.map(die => {
				const roll = this.rollDiceData[die.rollId]
				if (!roll) throw new Error(`Roll ${die.rollId} not found`)
				return roll.dieId
			})
			return this.#removeDice(dieIds, { notation, emit: true })
		})
	}

	clear() {
		this.#opQueue.push(() => this.#clearOp({ emit: true }))
		return this
	}

	/**
	 * Play a recording produced by another client (onRollRecorded / onOperation).
	 * Queued: waits for running rolls and playbacks. Resolves with the roll results.
	 */
	playRecording(recording) {
		return this.#opQueue.push(() => {
			// remote data is untrusted: decode, check format, then whitelist and bound every field
			const decoded = decodeRecording(recording)
			assertFormat(decoded, RECORDING_FORMAT)
			return this.#remoteRecording(sanitizeRecording(decoded))
		})
	}

	/**
	 * Apply an operation emitted by onOperation on another client. Use this for complete board sync.
	 */
	applyOperation(operation) {
		let op
		try {
			op = typeof operation === 'string' ? JSON.parse(operation) : operation
			if (!op || typeof op !== 'object') throw new Error('operation must be an object')
		} catch (error) {
			return Promise.reject(error)
		}
		switch (op.type) {
			case 'recording':
				return this.playRecording(op.recording)
			case 'remove':
				return this.#opQueue.push(() => {
					op = sanitizeRemove(op)
					if (this.#alreadyApplied(op)) return []
					this.#checkRevision(op)
					return this.#removeDice(op.dieIds, { opId: op.id })
				})
			case 'clear':
				return this.#opQueue.push(() => {
					op = sanitizeClear(op)
					if (this.#alreadyApplied(op)) return
					return this.#clearOp({ opId: op.id })
				})
			default:
				return Promise.reject(new Error(`Unknown operation type: ${op.type}`))
		}
	}

	/** Board state for players joining late. Includes dice that are still animating (with their final position). */
	getSnapshot() {
		return {
			format: SNAPSHOT_FORMAT,
			version: FORMAT_VERSION,
			revision: this.#revision,
			arena: this.arena,
			clientId: this.config.clientId,
			opIds: [...this.#appliedOps],
			dice: [...this.#board.values()],
			rolls: Object.values(this.rollDiceData).map(roll => ({
				...publicRoll(roll),
				groupUid: roll.groupUid,
				value: roll.value ?? this.#pendingValues.get(roll.rollId),
			})),
			groups: Object.values(this.rollGroupData).map(group => this.#serializeGroup(group)),
		}
	}

	/** Replace the board with a snapshot from getSnapshot(). Queued. */
	loadSnapshot(snapshot) {
		return this.#opQueue.push(() => {
			const snap = typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot
			assertFormat(snap, SNAPSHOT_FORMAT)
			return this.#loadSnapshot(sanitizeSnapshot(snap))
		})
	}

	/** resolves when all queued operations are done */
	idle() {
		return this.#opQueue.idle()
	}

	get revision() {
		return this.#revision
	}

	async destroy() {
		this.#resizeObserver?.disconnect()
		if (this.#windowResizeHandler) window.removeEventListener('resize', this.#windowResizeHandler)
		if (this.#visibilityHandler) document.removeEventListener('visibilitychange', this.#visibilityHandler)
		await this.#renderer?.dispose()
		this.#physics?.terminate()
		this.canvas?.remove()
	}

	// ---- operation internals ------------------------------------------------------------
	#emit(name, ...args) {
		try {
			this[name](...args)
		} catch (error) {
			console.error(`Error in ${name} callback`, error)
		}
	}

	#rememberOp(id) {
		if (!id) return
		this.#appliedOps.push(id)
		if (this.#appliedOps.length > MAX_REMEMBERED_OPS) this.#appliedOps.shift()
	}

	#alreadyApplied(op) {
		return op.id && this.#appliedOps.includes(op.id)
	}

	#checkRevision(op) {
		if (op.baseRevision !== undefined && op.baseRevision !== this.#revision) {
			const info = { type: op.type, id: op.id, expected: op.baseRevision, actual: this.#revision }
			console.warn('dice-box: operation was created against a different board state', info)
			this.#emit('onDesync', info)
		}
	}

	#resetData() {
		this.#collectionIndex = 0
		this.#groupIndex = 0
		this.#rollIndex = 0
		this.rollCollectionData = {}
		this.rollGroupData = {}
		this.rollDiceData = {}
		this.#board.clear()
		this.#groupUids.clear()
		this.#pendingValues.clear()
	}

	async #clearBoard() {
		this.#resetData()
		await this.#renderer.clear()
		if (this.#physics) await this.#physics.call('clear')
	}

	async #clearOp({ emit = false, opId } = {}) {
		const id = opId || createUUID()
		const baseRevision = this.#revision
		await this.#clearBoard()
		this.#revision++
		this.#rememberOp(id)
		if (emit) this.#emit('onOperation', { type: 'clear', id, baseRevision, clientId: this.config.clientId })
	}

	#nextRollId() {
		while (this.rollDiceData.hasOwnProperty(this.#rollIndex)) this.#rollIndex++
		return this.#rollIndex++
	}

	#newDieId() {
		return `${this.config.clientId.slice(0, 8)}-${(this.#dieIndex++).toString(36)}`
	}

	#serializeGroup(group) {
		const { rolls, id, value, ...rest } = group
		return { ...rest }
	}

	// register a group from a recording or snapshot and return its local id
	#adoptGroup(serialized, { keepId } = {}) {
		const existing = this.#groupUids.get(serialized.uid)
		if (existing !== undefined && this.rollGroupData[existing]) return existing
		const id = keepId !== undefined ? keepId : this.#groupIndex++
		this.rollGroupData[id] = { ...serialized, id, rolls: {} }
		this.#groupUids.set(serialized.uid, id)
		return id
	}

	/**
	 * Local roll: parse -> simulate in the physics worker -> recording -> playback.
	 */
	async #localRoll(mode, notation, { theme, themeColor, newStartPoint }) {
		if (mode === 'roll') await this.#clearBoard()
		const baseRevision = this.#revision

		await this.#queueTheme(theme)
		const parsedNotation = this.createNotationArray(notation, this.themesLoadedData[theme]?.diceAvailable || [])
		this.#emit('onBeforeRoll', parsedNotation)

		const collection = new Collection({ id: this.#collectionIndex++, notation, theme, themeColor, newStartPoint })
		this.rollCollectionData[collection.id] = collection

		const dice = [] // recording dice: physical and virtual, in throw order
		const rolls = []
		const touchedGroups = new Set()

		for (const n of parsedNotation) {
			if (!n.sides) {
				throw new Error("Improper dice notation or unable to parse notation")
			}
			let dieTheme = n.theme || collection.theme || this.config.theme
			const dieThemeColor = n.themeColor || collection.themeColor || this.config.themeColor
			await this.#queueTheme(dieTheme)
			const themeData = this.themesLoadedData[dieTheme]
			if (!themeData) throw new Error(`Theme '${dieTheme}' could not be loaded`)
			let meshName = themeData.meshName
			let diceAvailable = themeData.diceAvailable || []
			const diceExtended = themeData.diceExtended || {}
			const diceExtra = Object.keys(diceExtended)
			let materialType = themeData.material?.type

			if (diceExtra.includes(n.sides)) {
				dieTheme = diceExtended[n.sides]
				await this.#queueTheme(dieTheme)
				const extended = this.themesLoadedData[dieTheme]
				meshName = extended.meshName
				diceAvailable = extended.diceAvailable
				materialType = extended.material?.type
			}

			let colorSuffix = ''
			if (materialType === "color") {
				const color = hexToRGB(dieThemeColor)
				colorSuffix = ((color.r * 0.299 + color.g * 0.587 + color.b * 0.114) > 175) ? '_dark' : '_light'
			}

			const hasGroupId = n.groupId !== undefined && this.rollGroupData[n.groupId]
			let groupId
			if (hasGroupId) {
				groupId = n.groupId
			} else {
				groupId = this.#groupIndex++
				const uid = `${this.config.clientId.slice(0, 8)}-g${(this.#groupUidIndex++).toString(36)}`
				n.uid = uid
				n.rolls = {}
				n.id = groupId
				this.rollGroupData[groupId] = n
				this.#groupUids.set(uid, groupId)
			}
			const group = this.rollGroupData[groupId]
			touchedGroups.add(group)

			for (let i = 0, len = n.qty; i < len; i++) {
				const rollId = n.rollId !== undefined && !this.rollDiceData[n.rollId] ? n.rollId : this.#nextRollId()
				const dieType = Number.isInteger(n.sides) ? `d${n.sides}` : n.sides
				if (typeof n.sides === 'string' && /^d[1-9]{1}[0-9]{0,1}0?$/.test(n.sides)) {
					n.sides = parseInt(n.sides.replace('d', ''))
				}

				const roll = {
					sides: n.sides,
					data: n.data,
					dieType,
					groupId,
					groupUid: group.uid,
					collectionId: collection.id,
					rollId,
					dieId: this.#newDieId(),
					theme: dieTheme,
					themeColor: dieThemeColor,
					meshName,
				}
				this.rollDiceData[rollId] = roll
				group.rolls[rollId] = roll
				collection.rolls.push(roll)
				rolls.push(roll)

				const unavailable = !diceAvailable.includes(dieType) && !diceExtra.includes(dieType)
				if (roll.sides === 'fate' && (unavailable || !this.#webgl_support)) {
					console.warn(`fate die unavailable in '${dieTheme}' theme. Using fallback.`)
					roll.virtualValue = Random.range(-1, 1)
					dice.push({ dieId: roll.dieId, virtual: true, value: roll.virtualValue })
				} else if (this.config.suspendSimulation || unavailable || !this.#webgl_support) {
					console.warn(
						!this.#webgl_support
							? `This browser does not support webGL. Using random number fallback.`
							: this.config.suspendSimulation
								? "3D simulation suspended. Using fallback."
								: `${roll.sides} die unavailable in '${dieTheme}' theme. Using fallback.`
					)
					const max = Number.isInteger(roll.sides) ? roll.sides : parseInt(String(roll.sides).replace(/\D/g, ''))
					roll.virtualValue = Random.range(1, max)
					dice.push({ dieId: roll.dieId, virtual: true, value: roll.virtualValue })
				} else {
					let extendedTheme
					if (diceExtra.includes(dieType)) {
						extendedTheme = this.themesLoadedData[diceExtended[dieType]]
					}
					const visual = {
						sides: roll.sides,
						dieType,
						theme: extendedTheme?.systemName || dieTheme,
						themeColor: dieThemeColor,
						meshName: extendedTheme?.meshName || meshName,
						colorSuffix,
					}
					dice.push({ dieId: roll.dieId, ...visual })
					// percentile: a d100 is paired with a d10 for the ones digit
					if (roll.sides === 100 && roll.data !== 'single') {
						roll.partnerDieId = `${roll.dieId}~d10`
						dice.push({ ...visual, dieId: roll.partnerDieId, sides: 10, dieType: 'd10', partnerOf: roll.dieId })
					}
				}
			}
		}

		// throw order / timing
		dice.forEach((d, i) => {
			const step = startStepFor(i, this.config.delay)
			d.startStep = step
			d.startFrame = step / FRAME_STRIDE
		})

		const physical = dice.filter(d => !d.virtual)
		const seed = randomSeed()
		let sim = { dice: [], collisions: [], frameCount: 0 }
		if (physical.length) {
			sim = await this.#physics.call('simulate', {
				seed,
				newStartPoint,
				dice: physical.map(({ dieId, dieType, meshName, startStep }) => ({ dieId, dieType, meshName, startStep })),
			})
		}
		const simById = new Map(sim.dice.map(d => [d.dieId, d]))
		const recordingDice = dice.map(({ startStep, ...d }) => {
			if (d.virtual) return { ...d, frames: new Float32Array(0), final: null }
			const s = simById.get(d.dieId)
			return { ...d, startFrame: s.startFrame, frames: s.frames, final: s.final, value: s.value }
		})

		// final roll values
		const rawValue = (dieId) => recordingDice.find(d => d.dieId === dieId)?.value
		rolls.forEach(roll => {
			roll.finalValue = roll.virtualValue !== undefined ? roll.virtualValue : this.#combineValue(roll, rawValue)
			delete roll.virtualValue
		})

		const frameCount = Math.max(sim.frameCount, ...recordingDice.map(d => d.startFrame + 1))
		const recording = {
			format: RECORDING_FORMAT,
			version: FORMAT_VERSION,
			id: createUUID(),
			clientId: this.config.clientId,
			createdAt: Date.now(),
			mode,
			seed,
			notation,
			theme,
			themeColor,
			baseRevision,
			arena: this.arena,
			frameRate: FRAME_RATE,
			duration: Math.ceil(frameCount / FRAME_RATE * 1000),
			dice: recordingDice,
			rolls: rolls.map(roll => {
				const { collectionId, finalValue, ...rest } = roll
				return { ...rest, value: finalValue }
			}),
			groups: [...touchedGroups].map(group => this.#serializeGroup(group)),
			collisions: sim.collisions,
		}

		this.#emit('onRollRecorded', recording)
		this.#emit('onOperation', { type: 'recording', id: recording.id, baseRevision, clientId: this.config.clientId, recording })

		return this.#play(recording, collection, rolls)
	}

	#combineValue(roll, rawValue) {
		const raw = rawValue(roll.dieId)
		if (roll.partnerDieId) {
			const tens = raw
			const ones = rawValue(roll.partnerDieId) % 10
			const total = tens + ones
			return total === 0 ? 100 : total // 00 + 0 = 100
		}
		if (roll.sides === 10 && raw === 0) return 10
		return raw
	}

	async #remoteRecording(recording) {
		assertFormat(recording, RECORDING_FORMAT)
		if (this.#alreadyApplied(recording)) return []
		if (recording.mode !== 'roll') this.#checkRevision({ ...recording, type: 'recording' })
		const arena = this.arena
		if (recording.arena && Math.abs(recording.arena.aspect - arena.aspect) > .01) {
			console.warn(`dice-box: recording arena aspect ${recording.arena.aspect.toFixed(3)} differs from local ${arena.aspect.toFixed(3)}. Set the same 'arenaAspect' on all clients.`)
		}
		if (recording.mode === 'roll') await this.#clearBoard()

		for (const theme of new Set(recording.dice.filter(d => !d.virtual).map(d => d.theme))) {
			await this.#queueTheme(theme)
		}

		const collection = new Collection({
			id: this.#collectionIndex++,
			notation: recording.notation,
			theme: recording.theme,
			themeColor: recording.themeColor,
			remote: true,
			clientId: recording.clientId,
		})
		this.rollCollectionData[collection.id] = collection

		recording.groups.forEach(group => this.#adoptGroup(group))
		const rolls = recording.rolls.map(r => {
			const { value, ...rest } = r
			const groupId = this.#groupUids.get(r.groupUid)
			// keep the sender's rollId when it is free so group order matches on every client
			const rollId = r.rollId !== undefined && !this.rollDiceData.hasOwnProperty(r.rollId) ? r.rollId : this.#nextRollId()
			const roll = { ...rest, rollId, groupId, collectionId: collection.id, finalValue: value }
			this.rollDiceData[roll.rollId] = roll
			this.rollGroupData[groupId].rolls[roll.rollId] = roll
			collection.rolls.push(roll)
			return roll
		})

		const physical = recording.dice.filter(d => !d.virtual)
		if (physical.length && this.#physics) {
			await this.#physics.call('place', physical.map(({ dieId, dieType, meshName, final }) => ({ dieId, dieType, meshName, final })))
		}
		return this.#play(recording, collection, rolls)
	}

	/**
	 * Commit a recording to the board and animate it. Shared by local and remote rolls.
	 */
	async #play(recording, collection, rolls) {
		// commit first: the board (and getSnapshot) already contains the final state while dice are flying
		recording.dice.forEach(({ frames, startStep, ...d }) => this.#board.set(d.dieId, d))
		rolls.forEach(roll => this.#pendingValues.set(roll.rollId, roll.finalValue))
		this.#revision++
		this.#rememberOp(recording.id)

		const waiting = new Map() // dieId -> roll
		const remaining = new Map() // roll -> number of dice still moving
		rolls.forEach(roll => {
			waiting.set(roll.dieId, roll)
			remaining.set(roll, 1)
			if (roll.partnerDieId) {
				waiting.set(roll.partnerDieId, roll)
				remaining.set(roll, 2)
			}
		})

		const completeRoll = (roll) => {
			roll.value = roll.finalValue
			delete roll.finalValue
			this.#pendingValues.delete(roll.rollId)
			collection.completedRolls++
			this.#emit('onDieComplete', publicRoll(roll))
		}

		this.#playbackHandlers = {
			onDieSettled: (dieId) => {
				const roll = waiting.get(dieId)
				if (!roll) return
				waiting.delete(dieId)
				const left = remaining.get(roll) - 1
				remaining.set(roll, left)
				if (left === 0) completeRoll(roll)
			},
			onCollision: (c) => this.#emit('onCollision', c.a, c.b, c.force),
		}

		this.#playing = true
		const safety = setTimeout(() => this.#renderer.finish(), (recording.duration || 0) + 2000)
		try {
			if (typeof document !== 'undefined' && document.hidden) {
				// nobody is watching - don't animate
				await this.#renderer.place(recording.dice)
				recording.dice.forEach(d => this.#playbackHandlers.onDieSettled(d.dieId))
			} else {
				await this.#renderer.play(recording)
			}
		} finally {
			clearTimeout(safety)
			this.#playing = false
			this.#playbackHandlers = null
		}

		// in case an event got lost, complete everything that is left
		remaining.forEach((left, roll) => { if (left > 0) completeRoll(roll) })

		const results = collection.rolls.map(publicRoll)
		collection.resolve(results)
		this.#emit('onRollComplete', this.getRollResults())
		return results
	}

	async #removeDice(dieIds, { notation, emit = false, opId } = {}) {
		const id = opId || createUUID()
		const baseRevision = this.#revision
		const rollsByDie = new Map(Object.values(this.rollDiceData).map(roll => [roll.dieId, roll]))
		const removed = []
		const physicalIds = []

		const collection = new Collection({ id: this.#collectionIndex++, notation: notation || dieIds })
		this.rollCollectionData[collection.id] = collection

		dieIds.forEach(dieId => {
			const roll = rollsByDie.get(dieId)
			if (!roll) return
			physicalIds.push(roll.dieId)
			if (roll.partnerDieId) physicalIds.push(roll.partnerDieId)
			removed.push(roll)
		})
		await this.#renderer.remove(physicalIds)
		if (this.#physics) await this.#physics.call('remove', physicalIds)

		removed.forEach(roll => {
			physicalIds.forEach(pid => this.#board.delete(pid))
			delete this.rollDiceData[roll.rollId]
			const group = this.rollGroupData[roll.groupId]
			if (group) {
				delete group.rolls[roll.rollId]
				const groupData = this.#parseGroup(roll.groupId)
				group.value = groupData.value
				group.qty = groupData.rollsArray.length
			}
			this.#emit('onRemoveComplete', publicRoll(roll))
		})

		this.#revision++
		this.#rememberOp(id)
		if (emit) this.#emit('onOperation', { type: 'remove', id, baseRevision, clientId: this.config.clientId, dieIds })

		const results = removed.map(publicRoll)
		collection.rolls = results
		collection.completedRolls = results.length
		collection.resolve(results)
		return results
	}

	async #loadSnapshot(snap) {
		await this.#clearBoard()
		for (const theme of new Set(snap.dice.filter(d => !d.virtual).map(d => d.theme))) {
			await this.#queueTheme(theme)
		}
		snap.groups.forEach(group => this.#adoptGroup(group))
		const collection = new Collection({ id: this.#collectionIndex++, notation: 'snapshot', snapshot: true })
		this.rollCollectionData[collection.id] = collection
		snap.rolls.forEach(r => {
			const groupId = this.#groupUids.get(r.groupUid)
			const rollId = r.rollId !== undefined && !this.rollDiceData.hasOwnProperty(r.rollId) ? r.rollId : this.#nextRollId()
			const roll = { ...r, rollId, groupId, collectionId: collection.id }
			this.rollDiceData[roll.rollId] = roll
			this.rollGroupData[groupId].rolls[roll.rollId] = roll
			collection.rolls.push(roll)
		})
		snap.dice.forEach(d => this.#board.set(d.dieId, d))
		const physical = snap.dice.filter(d => !d.virtual)
		if (this.#physics && physical.length) {
			await this.#physics.call('place', physical.map(({ dieId, dieType, meshName, final }) => ({ dieId, dieType, meshName, final })))
		}
		await this.#renderer.place(physical)
		this.#revision = snap.revision
		this.#appliedOps = [...(snap.opIds || [])]
		collection.completedRolls = collection.rolls.length
		collection.resolve(collection.rolls.map(publicRoll))
		return this.getRollResults()
	}

	// ---- notation ---------------------------------------------------------------------
	// accepts simple notations eg: 4d6
	// accepts array of notations eg: ['4d6','2d10']
	// accepts object {sides:int, qty:int}
	// accepts array of objects eg: [{sides:int, qty:int, mods:[]}]
	createNotationArray(input, diceAvailable) {
		const notation = Array.isArray(input) ? input : [input]
		const parsedNotation = []

		const verifyObject = (object) => {
			if (!object.hasOwnProperty('qty')) {
				object.qty = 1
			}
			if (object.hasOwnProperty('sides')) {
				if (object.sides === '100') {
					object.sides = 100
					object.data = 'single'
				}
				return true
			}
			throw new Error("Roll notation is missing sides")
		}

		const incrementId = (key) => {
			key = key.toString()
			const splitKey = key.split(".")
			if (splitKey[1]) {
				splitKey[1] = parseInt(splitKey[1]) + 1
			} else {
				splitKey[1] = 1
			}
			return splitKey[0] + "." + splitKey[1]
		}

		// rollIds become keys in the rollDiceData object, so they must be unique
		const verifyRollId = (object) => {
			if (object.hasOwnProperty('rollId')) {
				while (this.rollDiceData.hasOwnProperty(object.rollId)) {
					object.rollId = incrementId(object.rollId)
				}
			}
			if (!object.hasOwnProperty('modifier')) {
				object.modifier = 0
			}
		}

		notation.forEach(roll => {
			if (typeof roll === 'string') {
				parsedNotation.push(this.parse(roll, diceAvailable))
			} else if (typeof roll === 'object') {
				const copy = { ...roll }
				verifyRollId(copy)
				verifyObject(copy) && parsedNotation.push(copy)
			}
		})

		return parsedNotation
	}

	// parse text die notation such as 2d10+3 => {qty:2, sides:10, modifier:3}
	// taken from https://github.com/ChapelR/dice-notation
	parse(notation, diceAvailable) {
		const diceNotation = /(\d+)([dD]{1}\d+)(.*)$/i
		const percentNotation = /(\d+)[dD](00|%)(.*)$/i
		const fudgeNotation = /(\d+)[dD](f+[ate]*)(.*)$/i
		const customNotation = /(\d+)[dD]([\d\w]+)([+-]{0,1}\d+)?/i
		const modifier = /([+-])(\d+)/
		const cleanNotation = notation.trim().replace(/\s+/g, '')
		const validNumber = (n, err) => {
			n = Number(n)
			if (Number.isNaN(n) || !Number.isInteger(n) || n < 1) {
				throw new Error(err);
			}
			return n
		}

		const roll = cleanNotation.match(percentNotation) || cleanNotation.match(diceNotation) || cleanNotation.match(fudgeNotation) || cleanNotation.match(customNotation);

		let mod = 0;
		const msg = 'Invalid notation: ' + notation + '';

		if (!roll || !roll.length || roll.length < 3) {
			throw new Error(msg);
		}
		if (roll[3] && modifier.test(roll[3])) {
			const modParts = roll[3].match(modifier);
			let basicMod = validNumber(modParts[2], msg);
			if (modParts[1].trim() === '-') {
				basicMod *= -1;
			}
			mod = basicMod;
		}

		const returnObj = {
			qty: validNumber(roll[1], msg),
			modifier: mod,
		}

		if (cleanNotation.match(percentNotation)) {
			returnObj.sides = 'd100'
			returnObj.data = 'single'
		} else if (cleanNotation.match(fudgeNotation)) {
			returnObj.sides = 'fate'
		} else if (diceAvailable.includes(cleanNotation.match(customNotation)[2])) {
			returnObj.sides = roll[2]
		} else {
			returnObj.sides = roll[2];
		}

		return returnObj
	}

	#parseGroup(groupId) {
		const rollGroup = this.rollGroupData[groupId]
		const rollsArray = Object.values(rollGroup.rolls).map(publicRoll)
		// dice still rolling have no value yet
		let value = rollsArray.reduce((val, roll) => {
			const rollVal = isNaN(roll.value) ? 0 : roll.value
			return val + rollVal
		}, 0)
		value += rollGroup.modifier ? rollGroup.modifier : 0
		return { value, rollsArray }
	}

	getRollResults() {
		return Object.entries(this.rollGroupData).map(([key, val]) => {
			const groupData = this.#parseGroup(key)
			val.value = groupData.value
			val.qty = groupData.rollsArray.length
			const { uid, ...groupCopy } = val
			groupCopy.rolls = groupData.rollsArray
			return groupCopy
		})
	}

	// ---- serialization helpers --------------------------------------------------------------
	static encodeRecording(recording) {
		return encodeRecording(recording)
	}

	static decodeRecording(data) {
		return decodeRecording(data)
	}

	static encodeOperation(op) {
		if (op.type === 'recording') {
			return JSON.stringify({ ...op, recording: encodeRecording(op.recording) })
		}
		return JSON.stringify(op)
	}

	static decodeOperation(data) {
		const op = typeof data === 'string' ? JSON.parse(data) : data
		if (op.type === 'recording') {
			return { ...op, recording: decodeRecording(op.recording) }
		}
		return op
	}
}

class Collection {
	constructor(options) {
		Object.assign(this, options)
		this.rolls = options.rolls || []
		this.completedRolls = 0
		this.promise = new Promise((resolve, reject) => {
			this.resolve = resolve
			this.reject = reject
		})
	}
}

export default WorldFacade
