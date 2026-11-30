// Used when WebGL is not available: nothing is drawn, recordings "play" instantly
// (each die settles in order) so results and callbacks still work.
const noop = () => {}

class NullRenderer {
	constructor({ events = {} } = {}) {
		this.onDieSettled = events.onDieSettled || noop
		this.onPlaybackComplete = events.onPlaybackComplete || noop
	}
	async init() {}
	async loadTheme({ theme }) { return theme }
	updateConfig() {}
	resize() {}
	setArena() {}
	place() {}
	remove() {}
	clear() {}
	finish() {}
	async play(recording) {
		const order = [...recording.dice].sort((a, b) => a.startFrame - b.startFrame)
		for (const d of order) {
			await Promise.resolve()
			this.onDieSettled(d.dieId)
		}
		this.onPlaybackComplete(recording.id)
		return recording.id
	}
	dispose() {}
}

export default NullRenderer
