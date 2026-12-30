import {
  DirectionalLight,
  AlwaysStencilFunc,
  Group,
  MathUtils,
  Mesh,
  ReplaceStencilOp,
  ShadowMaterial,
  ShapeGeometry,
  Vector3,
} from 'three'
import { room, sun } from './config'
import { FLOOR_STENCIL } from './contactShadow'
import { floorShape } from './floor'
import light from './light.json'

const DISTANCE = 10
/** 방 전체가 들어가는 그림자 카메라의 반폭 (카메라 높이에 대한 배수) */
const HALF_SIZE = 3.9

/**
 * 창으로 들어오는 햇빛과, 그 그림자만 받는 투명한 바닥.
 *
 * 태양은 파노라마에 찍히지 않아 환경광에 들어 있지 않다. 그래서 환경맵은 그대로 두고
 * 햇빛만 더한다.
 */
export class Sunlight extends Group {
  readonly light = new DirectionalLight(0xffffff, sun.intensity)
  /** 해를 향하는 단위 벡터 (월드) */
  readonly direction = new Vector3()

  private readonly material = new ShadowMaterial()
  private readonly floor = new Mesh(undefined, this.material)
  private floorHeight = 0

  constructor() {
    super()
    this.light.castShadow = true
    this.light.shadow.mapSize.set(2048, 2048)
    // 면이 자기 자신에게 그림자를 드리우는 얼룩을 막는다
    this.light.shadow.normalBias = 0.02
    this.add(this.light, this.light.target)

    this.material.depthWrite = false
    // 화면에서 바닥으로 보이는 픽셀을 표시해 접촉 그림자가 그 안에만 그려지게 한다
    this.material.stencilWrite = true
    this.material.stencilFunc = AlwaysStencilFunc
    this.material.stencilRef = FLOOR_STENCIL
    this.material.stencilZPass = ReplaceStencilOp
    this.floor.renderOrder = 1
    this.floor.receiveShadow = true
    this.add(this.floor)
  }

  /** config의 값을 반영한다. 방향은 파노라마와 같은 각도로 돌린다. */
  update() {
    const h = room.cameraHeight
    this.direction
      .fromArray(light.sun)
      .applyAxisAngle(new Vector3(0, 1, 0), MathUtils.degToRad(room.rotationDeg))
    this.light.position.copy(this.direction).multiplyScalar(DISTANCE)
    this.light.intensity = sun.intensity
    this.light.shadow.radius = sun.shadowRadius

    const shadowCamera = this.light.shadow.camera
    shadowCamera.left = shadowCamera.bottom = -HALF_SIZE * h
    shadowCamera.right = shadowCamera.top = HALF_SIZE * h
    shadowCamera.near = 0.5
    shadowCamera.far = DISTANCE * 2
    shadowCamera.updateProjectionMatrix()

    // 그림자 안에는 환경광만 남는다. 섞기는 sRGB로 바뀐 색에서 일어나므로 비율도 바꿔 준다
    const sunIrradiance = sun.intensity * this.direction.y
    const remaining = sun.skyIrradiance / (sun.skyIrradiance + sunIrradiance)
    this.material.opacity = 1 - remaining ** (1 / 2.2)

    if (this.floorHeight !== h) {
      this.floorHeight = h
      this.floor.geometry.dispose()
      this.floor.geometry = new ShapeGeometry(floorShape()).rotateX(-Math.PI / 2)
    }
  }
}
