export function lerp(a, b, alpha) {
  return a * (1 - alpha) + b * alpha;
}

const getCrypto = () => globalThis.crypto || (typeof window !== 'undefined' ? window.msCrypto : undefined)

/**
 * Create UUIDs - works in window and worker scopes
 * @return {string} Unique UUID
 */
export const createUUID = () => {
  const crypto = getCrypto()
  if (crypto?.randomUUID) return crypto.randomUUID()
  return ([1e7]+-1e3+-4e3+-8e3+-1e11).replace(/[018]/g, c =>
    (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16)
  )
}

/** random unsigned 32bit integer from crypto */
export const randomSeed = () => getCrypto().getRandomValues(new Uint32Array(1))[0]

/**
 * Seedable PRNG (mulberry32). Returns a function producing floats in [0, 1).
 * Same seed => same sequence on every JS engine.
 * @param {number} seed
 */
export function createRNG(seed) {
  let a = seed >>> 0
  return function () {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export const recursiveSearch = (obj, searchKey, results = []) => {
	const r = results;
	Object.keys(obj).forEach(key => {
		const value = obj[key];
		if(key === searchKey){
			r.push(value);
		} else if(value && typeof value === 'object'){
			recursiveSearch(value, searchKey, r);
		}
	});
	return r;
};

/**
 * Debounce a function to the next animation frame
 * (c) 2021 Chris Ferdinandi, MIT License, https://gomakethings.com
 * @param  {Function} fn The function to debounce
 */
export const debounce = (fn) => {
	let timeout;
	return function () {
		const context = this;
		const args = arguments;
		if (timeout) {
			cancelAnimationFrame(timeout);
		}
		timeout = requestAnimationFrame(function () {
			fn.apply(context, args);
		});
	};
}

/**
 * Serial task queue. Each pushed task starts after the previous one settled (resolved or rejected).
 * push() returns the promise of that specific task.
 */
export const createSerialQueue = () => {
	let tail = Promise.resolve()
	let pending = 0
	return {
		push(task) {
			pending++
			const run = tail.then(() => task())
			tail = run.catch(() => {}).finally(() => { pending-- })
			return run
		},
		get size() { return pending },
		idle() { return tail },
	}
}

// deep copy objects and break references to original object
// Note: does not work with the 'scene' object or objects with circular references
export const deepCopy = obj => JSON.parse(JSON.stringify(obj))

// Sleeper function to delay execution for testing
export const sleeper = (ms) => {
  return new Promise(resolve => setTimeout(() => resolve(), ms));
}

export class Random {
  /**
   * Generate a random number between 0 (inclusive) and 1 (exclusive).
   * @return {number}
   */
  static value() {
    const buffer = new Uint32Array(1);
    return getCrypto().getRandomValues(buffer)[0] / 2**32
  }
  /**
   * Unbiased random integer between min and max (both inclusive) using rejection sampling.
   * @param  {number} min
   * @param  {number} max
   * @return {number}
   */
  static range(min, max) {
    const span = max - min + 1
    if (span <= 0) return min
    const limit = Math.floor(2**32 / span) * span
    const buffer = new Uint32Array(1)
    let x
    do {
      x = getCrypto().getRandomValues(buffer)[0]
    } while (x >= limit)
    return min + (x % span)
  }
}

// https://www.30secondsofcode.org/c/js-colors/p/1
export const hexToRGB = hex => {
  let alpha = false,
    h = hex.slice(hex.startsWith('#') ? 1 : 0);
  if (h.length === 3) h = [...h].map(x => x + x).join('');
  else if (h.length === 8) alpha = true;
  h = parseInt(h, 16);
  let val = {
    r: h >>> 16,
    g: (h & 0x00ff00) >>> 8,
    b: (h & 0x0000ff)
  }
  if(alpha) {
    val.r = h >>> 24
    val.g = (h & 0x00ff0000) >>> 16
    val.b = (h & 0x0000ff00) >>> 8
    val.a = (h & 0x000000ff)
  }
  return val
};

export const RGBToHSB = (r, g, b) => {
  r /= 255;
  g /= 255;
  b /= 255;
  const v = Math.max(r, g, b),
    n = v - Math.min(r, g, b);
  const h =
    n === 0 ? 0 : n && v === r ? (g - b) / n : v === g ? 2 + (b - r) / n : 4 + (r - g) / n;
  return [60 * (h < 0 ? h + 6 : h), v && (n / v) * 100, v * 100];
};

export const hexToHSB = (hex) => {
  const rgb = hexToRGB(hex)
  return RGBToHSB(rgb.r,rgb.g,rgb.b)
}

export function webgl_support () {
  try {
    const canvas = document.createElement('canvas');
    return !!window.WebGLRenderingContext && !!(canvas.getContext('webgl2') || canvas.getContext('webgl') || canvas.getContext('experimental-webgl'));
  } catch(e) {
    return false;
  }
}
