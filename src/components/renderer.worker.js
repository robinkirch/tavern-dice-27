// OffscreenCanvas worker: hosts the same Renderer that runs onscreen and exposes it via messages
import Renderer from './Renderer'

let renderer

const post = (message) => self.postMessage(message)

const ACTIONS = ['loadTheme', 'updateConfig', 'resize', 'setArena', 'place', 'remove', 'clear', 'play', 'finish', 'dispose']

self.onmessage = async (e) => {
	const { id, action, payload } = e.data
	try {
		let result
		if (action === 'init') {
			renderer = new Renderer({
				...payload,
				events: {
					onDieSettled: (dieId) => post({ event: 'dieSettled', dieId }),
					onCollision: (collision) => post({ event: 'collision', collision }),
					onPlaybackComplete: (recordingId) => post({ event: 'playbackComplete', recordingId }),
				}
			})
			await renderer.init()
		} else if (ACTIONS.includes(action)) {
			result = await renderer[action](payload)
		} else {
			throw new Error(`Unknown renderer action: ${action}`)
		}
		post({ id, result })
	} catch (error) {
		post({ id, error: error?.message || String(error) })
	}
}
