// Main thread stand-in for a Renderer that lives in an OffscreenCanvas worker. Same interface as Renderer.
import RendererWorker from './renderer.worker.js?worker&inline'
import { createRpc } from '../helpers/rpc'

const noop = () => {}

class RendererProxy {
	#rpc
	#offscreen

	constructor({ canvas, width, height, options, events = {} }) {
		this.width = width
		this.height = height
		this.options = options
		this.events = events
		this.#offscreen = canvas.transferControlToOffscreen()
	}

	async init() {
		const { onDieSettled = noop, onCollision = noop, onPlaybackComplete = noop } = this.events
		this.#rpc = createRpc(new RendererWorker(), (msg) => {
			switch (msg.event) {
				case 'dieSettled': onDieSettled(msg.dieId); break
				case 'collision': onCollision(msg.collision); break
				case 'playbackComplete': onPlaybackComplete(msg.recordingId); break
			}
		})
		await this.#rpc.call('init', {
			canvas: this.#offscreen,
			width: this.width,
			height: this.height,
			options: this.options,
		}, [this.#offscreen])
	}

	loadTheme(options) { return this.#rpc.call('loadTheme', options) }
	updateConfig(options) { return this.#rpc.call('updateConfig', options) }
	resize(options) { return this.#rpc.call('resize', options) }
	setArena(aspect) { return this.#rpc.call('setArena', aspect) }
	place(list) { return this.#rpc.call('place', list) }
	remove(ids) { return this.#rpc.call('remove', ids) }
	clear() { return this.#rpc.call('clear') }
	play(recording) { return this.#rpc.call('play', recording) }
	finish() { return this.#rpc.call('finish') }
	async dispose() {
		try { await this.#rpc.call('dispose') } catch (e) { /* worker may be gone */ }
		this.#rpc.terminate()
	}
}

export default RendererProxy
