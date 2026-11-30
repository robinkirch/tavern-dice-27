import { Engine } from '@babylonjs/core/Engines/engine'

function createEngine(canvas, { preserveDrawingBuffer = false, devicePixelRatio = 1 } = {}) {
  const engine = new Engine(canvas, true, {
    preserveDrawingBuffer,
    stencil: true,
    // let the browser pick the power profile - matters on mobile batteries
    powerPreference: 'default',
  }, false)
  // render in device pixels for sharp dice on high-dpi screens (capped by the facade)
  engine.setHardwareScalingLevel(1 / devicePixelRatio)
  return engine
}

export { createEngine }
