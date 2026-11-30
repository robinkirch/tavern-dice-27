import { DirectionalLight } from '@babylonjs/core/Lights/directionalLight'
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight'
import { ShadowGenerator } from '@babylonjs/core/Lights/Shadows/shadowGenerator'
import { Vector3 } from '@babylonjs/core/Maths/math.vector'
import '@babylonjs/core/Lights/Shadows/shadowGeneratorSceneComponent'

function createLights({ enableShadows = true, shadowTransparency = .8, intensity = 1, shadowMapSize = 2048, scene }) {
  const d_light = new DirectionalLight("DirectionalLight", new Vector3(-0.3, -1, 0.4), scene)
  d_light.position = new Vector3(-50,65,-50)
  d_light.intensity = .65 * intensity

  const h_light = new HemisphericLight("HemisphericLight", new Vector3(1, 1, 0), scene)
  h_light.intensity = .4 * intensity

  if(enableShadows){
    d_light.shadowMinZ = 1
    d_light.shadowMaxZ = 70
    d_light.shadowGenerator = new ShadowGenerator(shadowMapSize, d_light);
    d_light.shadowGenerator.useCloseExponentialShadowMap = true;
    d_light.shadowGenerator.darkness = shadowTransparency
  }

  return {directional: d_light, hemispheric: h_light}
}

export { createLights }
