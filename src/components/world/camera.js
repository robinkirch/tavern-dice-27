import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import { TargetCamera } from '@babylonjs/core/Cameras/targetCamera'

export const BASE_FOV = .25
const cameraDistance = 36.5
const ARENA_DEPTH = 9.5
const MARGIN = 1.03 // a little air around the arena walls

function createCamera(options) {
  const { scene } = options
  const camera = new TargetCamera("TargetCamera1", new Vector3(0, cameraDistance, 0), scene)
  camera.fov = BASE_FOV
  camera.minZ = 5
  camera.maxZ = cameraDistance + 1
  camera.setTarget(Vector3.Zero())
  return camera
}

/**
 * Fit the camera so the whole arena is visible: the vertical field of view must cover the arena depth,
 * and - when the arena is wider than the canvas (landscape arena on a portrait phone) - its width.
 */
function fitCamera(camera, arenaAspect, canvasAspect) {
  if (!canvasAspect || !arenaAspect) return
  const halfDepth = ARENA_DEPTH / 2
  const needHalfV = Math.max(halfDepth, halfDepth * arenaAspect / canvasAspect) * MARGIN
  // never zoom in further than the classic look
  camera.fov = Math.max(BASE_FOV, 2 * Math.atan(needHalfV / cameraDistance))
}

export { createCamera, fitCamera }
