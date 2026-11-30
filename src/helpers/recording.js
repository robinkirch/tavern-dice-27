// Recording / snapshot formats and compact (de)serialization for network transport

export const RECORDING_FORMAT = 'dice-box-recording'
export const SNAPSHOT_FORMAT = 'dice-box-snapshot'
export const FORMAT_VERSION = 1

const toBase64 = (bytes) => {
	let bin = ''
	const chunk = 0x8000
	for (let i = 0; i < bytes.length; i += chunk) {
		bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk))
	}
	return btoa(bin)
}

const fromBase64 = (str) => {
	const bin = atob(str)
	const bytes = new Uint8Array(bin.length)
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
	return bytes
}

const POS_SCALE = 1000 // 1/1000 unit precision, range +-32 units (arena is ~17 x 9.5, height 18)
const QUAT_SCALE = 32767

const quantize = (frames, out, offset) => {
	for (let i = 0; i < frames.length; i++) {
		const isPos = i % 7 < 3
		const v = Math.round(frames[i] * (isPos ? POS_SCALE : QUAT_SCALE))
		out[offset + i] = Math.max(-32768, Math.min(32767, v))
	}
}

const dequantize = (data, offset, length) => {
	const out = new Float32Array(length)
	for (let i = 0; i < length; i++) {
		out[i] = data[offset + i] / (i % 7 < 3 ? POS_SCALE : QUAT_SCALE)
	}
	return out
}

/**
 * Pack a recording into a JSON string for the network. Frame data is quantized to Int16
 * and stored as one base64 buffer (~6x smaller than plain JSON). The exact resting pose
 * (`final`) and the values are kept at full precision, so boards stay identical.
 * @param {object} recording
 * @returns {string}
 */
export function encodeRecording(recording) {
	let total = 0
	recording.dice.forEach(d => { total += d.frames ? d.frames.length : 0 })
	const buffer = new Int16Array(total)
	let offset = 0
	const dice = recording.dice.map(({ frames, ...rest }) => {
		const len = frames ? frames.length : 0
		if (len) quantize(frames, buffer, offset)
		const out = { ...rest, f: [offset, len] }
		offset += len
		return out
	})
	return JSON.stringify({ ...recording, dice, frameEncoding: 'i16', frameData: toBase64(new Uint8Array(buffer.buffer)) })
}

/**
 * Reverse of encodeRecording. Accepts the encoded string or an already parsed object.
 * Plain (un-encoded) recordings are returned as they are.
 * @param {string|object} data
 */
export function decodeRecording(data) {
	const obj = typeof data === 'string' ? JSON.parse(data) : data
	if (!obj.frameData) return obj
	const bytes = fromBase64(obj.frameData)
	const { frameData, frameEncoding, ...rest } = obj
	const ints = frameEncoding === 'i16'
		? new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
		: null
	const floats = ints ? null : new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4)
	rest.dice = obj.dice.map(({ f, ...d }) => {
		const [start, len] = f || [0, 0]
		let frames = new Float32Array(0)
		if (len) frames = ints ? dequantize(ints, start, len) : floats.slice(start, start + len)
		// the last frame is the resting pose - restore it exactly
		if (len && d.final) frames.set(d.final, len - 7)
		return { ...d, frames }
	})
	return rest
}

export function assertFormat(obj, format) {
	if (!obj || obj.format !== format) {
		throw new Error(`Expected a '${format}' object`)
	}
	if (obj.version > FORMAT_VERSION) {
		throw new Error(`${format} version ${obj.version} is newer than supported version ${FORMAT_VERSION}. Update the dice-box package.`)
	}
}
