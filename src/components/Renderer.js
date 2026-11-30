// BabylonJS renderer. Runs on the main thread (onscreen) or inside renderer.worker.js (OffscreenCanvas).
// It never simulates anything: it only plays back recordings and shows resting dice.
import { Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector'
import { createEngine } from './world/engine'
import { createScene } from './world/scene'
import { createCamera, fitCamera } from './world/camera'
import { createLights } from './world/lights'
import Container from './Container'
import Dice from './Dice'
import ThemeLoader from './ThemeLoader'
import { FLOATS_PER_FRAME } from './physicsConstants'

const noop = () => {}

class Renderer {
	#canvas
	#engine
	#scene
	#camera
	#lights
	#container
	#themeLoader
	#meshList = {}
	#dice = new Map() // dieId -> Dice
	#playback = null
	#loopRunning = false
	#arenaAspect = 1
	#tmpQa = new Quaternion()
	#tmpQb = new Quaternion()
	#tmpV = new Vector3()

	constructor({ canvas, width, height, options, events = {} }) {
		this.#canvas = canvas
		this.width = width
		this.height = height
		this.config = options
		this.onDieSettled = events.onDieSettled || noop
		this.onCollision = events.onCollision || noop
		this.onPlaybackComplete = events.onPlaybackComplete || noop
	}

	async init() {
		const c = this.config
		this.#canvas.width = this.width
		this.#canvas.height = this.height
		this.#engine = createEngine(this.#canvas, {
			preserveDrawingBuffer: c.preserveDrawingBuffer,
			devicePixelRatio: c.devicePixelRatio,
		})
		this.#scene = createScene({ engine: this.#engine })
		this.#camera = createCamera({ engine: this.#engine, scene: this.#scene })
		this.#lights = this.#createLights()
		this.#arenaAspect = c.arenaAspect || (this.width / this.height) || 1
		this.#container = new Container({
			enableShadows: c.enableShadows,
			aspect: this.#arenaAspect,
			lights: this.#lights,
			scene: this.#scene
		})
		this.#themeLoader = new ThemeLoader({ scene: this.#scene })
		this.#engine.resize()
		fitCamera(this.#camera, this.#arenaAspect, this.width / this.height)
		// Babylon restores GL resources itself after a context loss (mobile background tabs) - just redraw
		this.#engine.onContextRestoredObservable.add(() => this.#renderOnce())
	}

	#createLights() {
		const c = this.config
		return createLights({
			enableShadows: c.enableShadows,
			shadowTransparency: c.shadowTransparency,
			intensity: c.lightIntensity,
			shadowMapSize: c.shadowMapSize,
			scene: this.#scene
		})
	}

	#renderOnce() {
		if (!this.#loopRunning) this.#scene.render()
	}

	// ---- themes -----------------------------------------------------------------
	async loadTheme({ theme, basePath, material, meshName, modelData }) {
		await this.#themeLoader.load({ theme, basePath, material })
		if (modelData && !this.#meshList[meshName]) {
			this.#meshList[meshName] = true
			Dice.loadModels({ modelData, meshName }, this.#scene)
		}
		return theme
	}

	// ---- config / layout ----------------------------------------------------------
	updateConfig(options) {
		const prev = this.config
		this.config = options
		if (prev.enableShadows !== options.enableShadows || prev.shadowMapSize !== options.shadowMapSize) {
			Object.values(this.#lights).forEach(light => {
				light.shadowGenerator?.dispose()
				light.dispose()
			})
			this.#lights = this.#createLights()
			this.#container.create({ enableShadows: options.enableShadows, lights: this.#lights })
			if (options.enableShadows) {
				this.#dice.forEach(die => this.#lights.directional.shadowGenerator.addShadowCaster(die.mesh))
			}
		}
		if (prev.scale !== options.scale) {
			this.#dice.forEach(({ mesh }) => {
				const { x = 1, y = 1, z = 1 } = mesh?.metadata?.baseScale || {}
				mesh.scaling.set(options.scale * x, options.scale * y, options.scale * z)
			})
		}
		if (prev.shadowTransparency !== options.shadowTransparency && this.#lights.directional.shadowGenerator) {
			this.#lights.directional.shadowGenerator.darkness = options.shadowTransparency
		}
		if (prev.lightIntensity !== options.lightIntensity) {
			this.#lights.directional.intensity = .65 * options.lightIntensity
			this.#lights.hemispheric.intensity = .4 * options.lightIntensity
		}
		if (prev.devicePixelRatio !== options.devicePixelRatio) {
			this.#engine.setHardwareScalingLevel(1 / options.devicePixelRatio)
			this.resize({ width: this.width, height: this.height })
			return
		}
		this.#renderOnce()
	}

	resize({ width, height, devicePixelRatio }) {
		this.width = width
		this.height = height
		if (devicePixelRatio && devicePixelRatio !== this.config.devicePixelRatio) {
			this.config = { ...this.config, devicePixelRatio }
			this.#engine.setHardwareScalingLevel(1 / devicePixelRatio)
		}
		// in a worker Babylon sizes from canvas.width - always reset it to css pixels first
		this.#canvas.width = width
		this.#canvas.height = height
		this.#engine.resize()
		fitCamera(this.#camera, this.#arenaAspect, width / height)
		this.#renderOnce()
	}

	setArena(aspect) {
		if (!aspect || aspect === this.#arenaAspect) return
		this.#arenaAspect = aspect
		this.#container.create({ aspect })
		fitCamera(this.#camera, aspect, this.width / this.height)
		this.#renderOnce()
	}

	// ---- dice -------------------------------------------------------------------
	#createDie(d) {
		if (this.#dice.has(d.dieId)) this.#disposeDie(d.dieId)
		Dice.loadDie(d, this.#scene)
		const die = new Dice({
			id: d.dieId,
			dieType: d.dieType,
			theme: d.theme,
			themeColor: d.themeColor,
			meshName: d.meshName,
			colorSuffix: d.colorSuffix || '',
			scale: this.config.scale,
			enableShadows: this.config.enableShadows,
			lights: this.#lights,
		}, this.#scene)
		this.#dice.set(d.dieId, die)
		return die
	}

	#disposeDie(id) {
		const die = this.#dice.get(id)
		if (die) {
			die.dispose()
			this.#dice.delete(id)
		}
	}

	/** show dice at rest without animation (snapshots) */
	place(list) {
		list.filter(d => !d.virtual).forEach(d => this.#createDie(d).setTransform(d.final))
		this.#renderOnce()
	}

	remove(ids) {
		ids.forEach(id => this.#disposeDie(id))
		this.#renderOnce()
	}

	clear() {
		this.#finishPlayback({ silent: true })
		this.#dice.forEach(die => die.dispose())
		this.#dice.clear()
		this.#renderOnce()
	}

	// ---- playback ---------------------------------------------------------------
	/**
	 * Play a recording. Resolves when every die is at rest (or finish() was called).
	 * Emits onDieSettled(dieId) and onCollision(collision) while playing.
	 */
	play(recording) {
		if (this.#playback) this.#finishPlayback()
		const entries = recording.dice.map(d => {
			const frameCount = d.frames ? d.frames.length / FLOATS_PER_FRAME : 0
			return {
				d,
				die: d.virtual ? null : this.#createDie(d),
				frameCount,
				endFrame: d.startFrame + Math.max(frameCount - 1, 0),
				settled: false,
			}
		})
		const totalFrames = entries.reduce((max, e) => Math.max(max, e.endFrame), 0)
		return new Promise(resolve => {
			this.#playback = {
				recording,
				entries,
				totalFrames,
				collisions: recording.collisions || [],
				collisionIndex: 0,
				startTime: performance.now(),
				resolve,
			}
			this.#advance()
			this.#startLoop()
		})
	}

	/** jump to the end of the current playback (hidden tab, safety timeout) */
	finish() {
		this.#finishPlayback()
		this.#renderOnce()
	}

	#settle(entry) {
		if (entry.settled) return
		entry.settled = true
		entry.die?.setTransform(entry.d.final)
		this.onDieSettled(entry.d.dieId)
	}

	#advance() {
		const pb = this.#playback
		if (!pb) return
		const frameRate = pb.recording.frameRate
		const frame = (performance.now() - pb.startTime) / 1000 * frameRate

		for (const entry of pb.entries) {
			if (entry.settled) continue
			const local = frame - entry.d.startFrame
			if (local < 0) continue
			if (local >= entry.frameCount - 1) {
				this.#settle(entry)
				continue
			}
			const f = entry.d.frames
			const i0 = Math.floor(local)
			const alpha = local - i0
			const a = i0 * FLOATS_PER_FRAME
			const b = a + FLOATS_PER_FRAME
			const mesh = entry.die.mesh
			Vector3.LerpToRef(
				this.#tmpV.set(f[a], f[a + 1], f[a + 2]),
				mesh.position.set(f[b], f[b + 1], f[b + 2]),
				alpha,
				mesh.position
			)
			this.#tmpQa.set(f[a + 3], f[a + 4], f[a + 5], f[a + 6])
			this.#tmpQb.set(f[b + 3], f[b + 4], f[b + 5], f[b + 6])
			Quaternion.SlerpToRef(this.#tmpQa, this.#tmpQb, alpha, mesh.rotationQuaternion)
		}

		while (pb.collisionIndex < pb.collisions.length && pb.collisions[pb.collisionIndex].frame <= frame) {
			this.onCollision(pb.collisions[pb.collisionIndex++])
		}

		if (frame >= pb.totalFrames && pb.entries.every(e => e.settled)) {
			this.#finishPlayback()
		}
	}

	#finishPlayback({ silent = false } = {}) {
		const pb = this.#playback
		if (!pb) return
		this.#playback = null
		// settle in chronological order so callbacks keep a sensible sequence
		pb.entries
			.filter(e => !e.settled)
			.sort((a, b) => a.endFrame - b.endFrame)
			.forEach(e => {
				if (silent) {
					e.settled = true
					e.die?.setTransform(e.d.final)
				} else {
					this.#settle(e)
				}
			})
		if (!silent) this.onPlaybackComplete(pb.recording.id)
		pb.resolve(pb.recording.id)
	}

	#startLoop() {
		if (this.#loopRunning) return
		this.#loopRunning = true
		this.#engine.runRenderLoop(() => {
			this.#advance()
			this.#scene.render()
			if (!this.#playback) {
				// last frame rendered - save battery
				this.#engine.stopRenderLoop()
				this.#loopRunning = false
			}
		})
	}

	dispose() {
		this.#finishPlayback({ silent: true })
		this.#engine.stopRenderLoop()
		this.#scene.dispose()
		this.#engine.dispose()
	}
}

export default Renderer
