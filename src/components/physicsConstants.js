// shared between physics core, renderer and facade
export const STEP_RATE = 90 // physics steps per second (fixed time step)
export const FRAME_STRIDE = 2 // record every n-th physics step
export const FRAME_RATE = STEP_RATE / FRAME_STRIDE // recorded frames per second (45)
export const FLOATS_PER_FRAME = 7 // px, py, pz, qx, qy, qz, qw
export const ARENA_SIZE = 9.5 // logical depth of the dice box

/** physics start step for the n-th die of a roll, aligned to the recording grid */
export function startStepFor(index, delayMs) {
	const raw = Math.round((index * delayMs / 1000) * STEP_RATE / FRAME_STRIDE) * FRAME_STRIDE
	// at least one recorded frame between dice so they never spawn inside each other
	return Math.max(raw, index * FRAME_STRIDE)
}
