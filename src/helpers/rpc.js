/**
 * Promise based request/response on top of postMessage.
 * Replies look like { id, result } or { id, error }. Messages with an `event` field are forwarded to onEvent.
 */
export function createRpc(worker, onEvent = () => {}) {
	let seq = 0
	const pending = new Map()

	worker.onmessage = (e) => {
		const data = e.data
		if (data && data.id !== undefined && pending.has(data.id)) {
			const { resolve, reject } = pending.get(data.id)
			pending.delete(data.id)
			if (data.error !== undefined) reject(new Error(data.error))
			else resolve(data.result)
		} else if (data && data.event) {
			onEvent(data)
		}
	}

	worker.onerror = (e) => {
		const error = new Error(e.message || 'Worker error')
		pending.forEach(({ reject }) => reject(error))
		pending.clear()
		console.error(e)
	}

	return {
		call(action, payload, transfer = []) {
			const id = ++seq
			return new Promise((resolve, reject) => {
				pending.set(id, { resolve, reject })
				worker.postMessage({ id, action, payload }, transfer)
			})
		},
		terminate() {
			pending.forEach(({ reject }) => reject(new Error('Worker terminated')))
			pending.clear()
			worker.terminate()
		}
	}
}
