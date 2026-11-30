// Determine which face of a resting die points up (or down for d4) - without a renderer.
// Mirrors what Babylon's scene.pickWithRay did before: cast a ray from the die center straight up
// and look up the hit triangle index ("faceId") in the theme's colliderFaceMap.

/** rotate vector v by the conjugate (inverse) of unit quaternion q */
function rotateByInverse(v, q) {
	// conjugate
	const x = -q[0], y = -q[1], z = -q[2], w = q[3]
	// t = 2 * cross(u, v)
	const tx = 2 * (y * v[2] - z * v[1])
	const ty = 2 * (z * v[0] - x * v[2])
	const tz = 2 * (x * v[1] - y * v[0])
	// v' = v + w * t + cross(u, t)
	return [
		v[0] + w * tx + (y * tz - z * ty),
		v[1] + w * ty + (z * tx - x * tz),
		v[2] + w * tz + (x * ty - y * tx),
	]
}

/**
 * Möller–Trumbore, no back face culling (same as Babylon Ray.intersectsTriangle)
 * ray origin is (0,0,0) in local space
 */
function intersect(dir, p, i0, i1, i2) {
	const ax = p[i0], ay = p[i0 + 1], az = p[i0 + 2]
	const e1x = p[i1] - ax, e1y = p[i1 + 1] - ay, e1z = p[i1 + 2] - az
	const e2x = p[i2] - ax, e2y = p[i2 + 1] - ay, e2z = p[i2 + 2] - az
	const px = dir[1] * e2z - dir[2] * e2y
	const py = dir[2] * e2x - dir[0] * e2z
	const pz = dir[0] * e2y - dir[1] * e2x
	const det = e1x * px + e1y * py + e1z * pz
	if (det === 0) return -1
	const inv = 1 / det
	const tx = -ax, ty = -ay, tz = -az
	const u = (tx * px + ty * py + tz * pz) * inv
	if (u < 0 || u > 1) return -1
	const qx = ty * e1z - tz * e1y
	const qy = tz * e1x - tx * e1z
	const qz = tx * e1y - ty * e1x
	const v = (dir[0] * qx + dir[1] * qy + dir[2] * qz) * inv
	if (v < 0 || u + v > 1) return -1
	return (e2x * qx + e2y * qy + e2z * qz) * inv
}

/**
 * @param {{positions:number[], indices:number[], scaling?:number[]}} collider raw collider mesh data from the theme mesh file
 * @param {number[]} q die rotation quaternion [x,y,z,w]
 * @param {boolean} faceDown cast downwards instead of upwards (d4)
 * @returns {number} triangle index (faceId) or -1
 */
export function pickFaceId(collider, q, faceDown = false) {
	const { positions, indices, scaling = [1, 1, 1] } = collider
	const local = rotateByInverse([0, faceDown ? -1 : 1, 0], q)
	const dir = [local[0] / scaling[0], local[1] / scaling[1], local[2] / scaling[2]]
	let best = Infinity
	let faceId = -1
	for (let i = 0, f = 0; i + 2 < indices.length; i += 3, f++) {
		const t = intersect(dir, positions, indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3)
		if (t >= 0 && t < best) {
			best = t
			faceId = f
		}
	}
	return faceId
}

/** rotate vector v by unit quaternion q */
function rotate(v, q) {
	return rotateByInverse(v, [-q[0], -q[1], -q[2], q[3]])
}

/**
 * Angle (degrees) between the picked face and the horizontal plane.
 * ~0 when the die lies flat on a face, large when it rests on an edge or leans on something.
 */
export function faceTilt(collider, q, faceId) {
	if (faceId < 0) return 90
	const { positions: p, indices: i, scaling = [1, 1, 1] } = collider
	const a = i[faceId * 3] * 3, b = i[faceId * 3 + 1] * 3, c = i[faceId * 3 + 2] * 3
	const e1 = [p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]]
	const e2 = [p[c] - p[a], p[c + 1] - p[a + 1], p[c + 2] - p[a + 2]]
	// normal (inverse-transpose of a diagonal scale = divide)
	let n = [
		(e1[1] * e2[2] - e1[2] * e2[1]) / scaling[0],
		(e1[2] * e2[0] - e1[0] * e2[2]) / scaling[1],
		(e1[0] * e2[1] - e1[1] * e2[0]) / scaling[2],
	]
	const len = Math.hypot(n[0], n[1], n[2]) || 1
	n = rotate([n[0] / len, n[1] / len, n[2] / len], q)
	return Math.acos(Math.min(1, Math.abs(n[1]))) * 180 / Math.PI
}

/**
 * The d100 face map is derived from the d10 map when a theme ships no dedicated d100 model
 * (this was done in Dice.loadModels before)
 */
export function completeFaceMap(colliderFaceMap, meshNames) {
	const map = { ...colliderFaceMap }
	if (!meshNames.includes('d100') && meshNames.includes('d10') && map.d10) {
		map.d100 = {}
		Object.entries(map.d10).forEach(([faceId, val]) => {
			map.d100[faceId] = val * (val === 10 ? 0 : 10)
		})
	}
	return map
}
