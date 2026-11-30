import { Mesh } from '@babylonjs/core/Meshes/mesh'
import { Vector3, Quaternion } from '@babylonjs/core/Maths/math.vector'
import { Color3 } from '@babylonjs/core/Maths/math.color'
import '@babylonjs/core/Meshes/instancedMesh'

const defaultOptions = {
  enableShadows: false,
  lights: {},
  colorSuffix: '',
  scale: 1,
}

// A rendered die: an instance of the theme's die mesh. Physics and results live elsewhere.
class Dice {
  constructor(options, scene) {
    this.config = {...defaultOptions, ...options}
    this.id = this.config.id
    this.dieType = this.config.dieType
    this.scene = scene
    this.createInstance()
  }

  createInstance() {
    const targetDieName = `${this.config.meshName}_${this.dieType}_${this.config.theme}${this.config.colorSuffix}`
    const targetDie = this.scene.getMeshByName(targetDieName)
    if (!targetDie) {
      throw new Error(`Die mesh '${targetDieName}' is not loaded`)
    }
    const dieInstance = targetDie.createInstance(`${targetDieName}-instance-${this.id}`)

    if(this.config.colorSuffix.length > 0){
      dieInstance.instancedBuffers.customColor = Color3.FromHexString(this.config.themeColor)
    }

    dieInstance.metadata = targetDie.metadata
    // start out of view until playback reaches this die
    dieInstance.position.y = -100
    dieInstance.rotationQuaternion = dieInstance.rotationQuaternion || new Quaternion()
    const baseScale = targetDie.metadata?.baseScale || { x: 1, y: 1, z: 1 }
    dieInstance.scaling = new Vector3(
      baseScale.x * this.config.scale,
      baseScale.y * this.config.scale,
      baseScale.z * this.config.scale
    )

    if(this.config.enableShadows && this.config.lights.directional?.shadowGenerator){
      this.config.lights.directional.shadowGenerator.addShadowCaster(dieInstance)
    }

    this.mesh = dieInstance
  }

  setTransform(t) {
    this.mesh.position.set(t[0], t[1], t[2])
    this.mesh.rotationQuaternion.set(t[3], t[4], t[5], t[6])
  }

  dispose() {
    this.mesh?.dispose()
    this.mesh = null
  }

  // prepare the material specific source mesh that instances are created from
  static loadDie(options, scene) {
    const { sides, theme = 'default', meshName, colorSuffix = '' } = options
    const dieType = options.dieType || (Number.isInteger(sides) ? `d${sides}` : sides)

    const dieMeshName = meshName + '_' + dieType
    const dieMaterialName = dieMeshName + '_' + theme + colorSuffix
    let die = scene.getMeshByName(dieMaterialName)

    if (!die) {
      const source = scene.getMeshByName(dieMeshName)
      if (!source) {
        throw new Error(`Mesh '${dieMeshName}' not found. Is the theme loaded?`)
      }
      die = source.clone(dieMaterialName)
    }

    if(!die.material) {
      die.material = scene.getMaterialByName(theme + colorSuffix)
      if(colorSuffix.length > 0){
        die.registerInstancedBuffer("customColor", 3)
      }
    }

    return die
  }

  // load the visual dice models from the theme mesh file data (colliders are handled by the physics worker)
  static loadModels({ modelData, meshName }, scene) {
    let has_d100 = false
    let has_d10 = false

    modelData.meshes.forEach(parsed => {
      if (parsed.name.includes('collider')) return
      // physics is handled by our own worker - never let Babylon create impostors
      const { physicsImpostor, physicsMass, physicsFriction, physicsRestitution, ...meshData } = parsed
      const model = Mesh.Parse(meshData, scene, '')
      if (model.name === 'd100') has_d100 = true
      if (model.name === 'd10') has_d10 = true
      model.setEnabled(false)
      model.freezeNormals()
      model.isPickable = false
      model.doNotSyncBoundingInfo = true
      model.name = meshName + '_' + model.name
      model.metadata = {
        baseScale: model.scaling.clone()
      }
    })

    if(!has_d100 && has_d10) {
      scene.getMeshByName(meshName + '_d10').clone(meshName + '_d100')
    }
  }
}

export default Dice
